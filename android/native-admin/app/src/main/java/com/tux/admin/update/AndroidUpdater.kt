package com.tux.admin.update

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.os.Build
import java.io.File
import java.net.URI
import javax.net.ssl.HttpsURLConnection
import java.security.PublicKey
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

enum class UpdateStage(val en:String,val ar:String) {
    CHECKING("Checking for updates","جاري التحقق من التحديثات"),
    CURRENT("Up to date","أحدث إصدار"),
    DOWNLOADING("Downloading update","جاري تنزيل التحديث"),
    READY("Update ready","التحديث جاهز"),
    DEFERRED("Finish your current action first","أنهِ العملية الحالية أولاً"),
    UNAVAILABLE("Update unavailable. You can continue working.","التحديث غير متاح. يمكنك متابعة العمل."),
    CANCELLED("Update cancelled","تم إلغاء التحديث"),
    PERMISSION("Allow app installation in Android settings","اسمح بتثبيت التطبيقات من إعدادات أندرويد"),
    CONFIRM("Confirm installation","أكد تثبيت التحديث"),
    INSTALLED("Update installed","تم تثبيت التحديث"),
    FAILED("Installation failed","لم ينجح التثبيت")
}
data class UpdateStatus(val stage:UpdateStage,val downloaded:Long=0,val total:Long=0)
data class ReleaseConfig(val manifestUrl: URI, val allowedHosts: Set<String>, val publicKey: PublicKey)

/** One instance per process; invoke blocking methods on IO dispatcher. No renderer or secret. */
class AndroidUpdater(context:Context, private val config:ReleaseConfig,
                     private val emit:(UpdateStatus)->Unit) {
    private val app=context.applicationContext
    private val policy=UpdatePolicy(app.packageName,config.allowedHosts,config.publicKey)
    private val cancelled=AtomicBoolean(false)
    private val running=AtomicBoolean(false)
    private var ready:Pair<UpdateManifest,File>?=null
    private fun report(stage:UpdateStage, bytes:Long=0,total:Long=0)=emit(UpdateStatus(stage,bytes,total))
    fun cancel(){ cancelled.set(true) }
    /** GitHub release assets use temporary HTTPS redirects. Every hop is pinned and there are no auth headers. */
    private fun connect(url:URI):HttpsURLConnection {
        var current=policy.checkUrl(url)
        val seen=mutableSetOf<URI>()
        repeat(5) {
            require(seen.add(current)) {"Redirect loop"}
            val conn=current.toURL().openConnection() as HttpsURLConnection
            conn.instanceFollowRedirects=false
            conn.connectTimeout=5000; conn.readTimeout=8000
            conn.useCaches=false
            try {
                check(!cancelled.get())
                val status=conn.responseCode
                if(status==200)return conn
                require(status in setOf(301,302,303,307,308))
                val next=requireNotNull(conn.getHeaderField("Location"))
                current=policy.checkUrl(current.resolve(next))
                conn.disconnect()
            } catch(e:Exception){conn.disconnect();throw e}
        }
        error("Too many redirects")
    }
    private fun ownInfo():PackageInfo = app.packageManager.getPackageInfo(app.packageName, flags())
    private fun version(info:PackageInfo):Long =
        if(Build.VERSION.SDK_INT>=28) info.longVersionCode else @Suppress("DEPRECATION") info.versionCode.toLong()
    private fun flags():Int = if(Build.VERSION.SDK_INT>=28) PackageManager.GET_SIGNING_CERTIFICATES else @Suppress("DEPRECATION") PackageManager.GET_SIGNATURES
    private fun signers(info:PackageInfo):Set<String> {
        val entries = if(Build.VERSION.SDK_INT>=28) info.signingInfo?.apkContentsSigners else @Suppress("DEPRECATION") info.signatures
        return entries.orEmpty().map { MessageDigest.getInstance("SHA-256").digest(it.toByteArray()).hex() }.toSet()
    }
    private fun archive(manifest:UpdateManifest, file:File) {
        val own=ownInfo()
        require(manifest.versionCode > version(own))
        val candidate=app.packageManager.getPackageArchiveInfo(file.absolutePath,flags()) ?: error("Invalid APK")
        policy.validateArchive(manifest,candidate.packageName,version(candidate),signers(candidate),signers(own))
    }
    fun checkAndDownload() {
        if(!running.compareAndSet(false,true)) return
        cancelled.set(false)
        var file:File?=null
        try {
            ready?.second?.delete(); ready=null
            report(UpdateStage.CHECKING)
            val conn=connect(config.manifestUrl)
            val envelope=try { conn.inputStream.use {
                val data=java.io.ByteArrayOutputStream()
                val buffer=ByteArray(4096)
                while(true){ check(!cancelled.get()); val n=it.read(buffer); if(n<0)break; require(data.size()+n<=8192);data.write(buffer,0,n) }
                data.toByteArray()
            } } finally { conn.disconnect() }
            val installed=version(ownInfo())
            val manifest=policy.verify(envelope,installed-1,System.currentTimeMillis()/1000)
            if(manifest.versionCode==installed){ report(UpdateStage.CURRENT);return }
            report(UpdateStage.DOWNLOADING,0,manifest.length)
            file=File.createTempFile("tux-update-", ".apk",app.cacheDir)
            val apk=connect(manifest.apkUrl)
            try { policy.writeVerified(manifest,apk.inputStream,file,{cancelled.get()}){n,t->report(UpdateStage.DOWNLOADING,n,t)} } finally { apk.disconnect() }
            archive(manifest,file)
            check(!cancelled.get())
            ready=manifest to file;file=null
            report(UpdateStage.READY)
        }catch(e:Exception){report(if(cancelled.get())UpdateStage.CANCELLED else UpdateStage.UNAVAILABLE)}
        finally{file?.delete();running.set(false)}
    }
    /**
     * Host must hold a business-action gate until OS installation completes or is cancelled.
     * Call ONLY after explicit user intent while the activity is foreground.
     */
    fun install(canInstallNow:()->Boolean):Int? {
        if(!running.compareAndSet(false,true))return null
        cancelled.set(false)
        var id:Int?=null
        val installer=app.packageManager.packageInstaller
        try {
            val (manifest,file)=ready ?: return null
            if(!canInstallNow()){report(UpdateStage.DEFERRED);return null}
            if(!app.packageManager.canRequestPackageInstalls()){report(UpdateStage.PERMISSION);return null}
            require(manifest.expiresAt > System.currentTimeMillis()/1000)
            archive(manifest,file)
            val params=PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
            params.setAppPackageName(app.packageName)
            params.setSize(manifest.length)
            if(Build.VERSION.SDK_INT>=31)params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED)
            id=installer.createSession(params)
            installer.openSession(id).use { session ->
                val digest=MessageDigest.getInstance("SHA-256")
                var bytes=0L
                session.openWrite("base.apk",0,manifest.length).use { output ->
                    file.inputStream().use { input ->
                        val buffer=ByteArray(32768)
                        while(true){check(!cancelled.get()); val n=input.read(buffer);if(n<0)break
                            bytes+=n;require(bytes<=manifest.length);digest.update(buffer,0,n);output.write(buffer,0,n)}
                    }
                    require(bytes==manifest.length && digest.digest().hex()==manifest.sha256)
                    session.fsync(output)
                }
                check(!cancelled.get() && canInstallNow())
                val intent=Intent(app,UpdateInstallReceiver::class.java).setAction("com.tux.admin.update.INSTALL_RESULT")
                val flags=PendingIntent.FLAG_UPDATE_CURRENT or if(Build.VERSION.SDK_INT>=31)PendingIntent.FLAG_MUTABLE else 0
                val result=PendingIntent.getBroadcast(app,id,intent,flags)
                session.commit(result.intentSender)
            }
            file.delete();ready=null
            report(UpdateStage.CONFIRM)
            return id
        }catch(e:Exception){
            id?.let { runCatching { installer.abandonSession(it) } }
            report(if(cancelled.get())UpdateStage.CANCELLED else UpdateStage.FAILED)
            return null
        }finally{running.set(false)}
    }
}

/** Explicit, nonexported receiver. Host sets listener only while resumed; no background launch. */
class UpdateInstallReceiver:BroadcastReceiver(){
    override fun onReceive(context:Context,intent:Intent){
        if(intent.action!="com.tux.admin.update.INSTALL_RESULT")return
        val status=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE)
        val session=intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID,-1)
        if(status==PackageInstaller.STATUS_PENDING_USER_ACTION){
            val confirmation=if(Build.VERSION.SDK_INT>=33) intent.getParcelableExtra(Intent.EXTRA_INTENT,Intent::class.java) else @Suppress("DEPRECATION") intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)
            if(confirmation!=null) listener?.invoke(session,UpdateStage.CONFIRM,confirmation)
        }else listener?.invoke(session,if(status==PackageInstaller.STATUS_SUCCESS)UpdateStage.INSTALLED else UpdateStage.FAILED,null)
    }
    companion object {
        @Volatile var listener:((Int,UpdateStage,Intent?)->Unit)?=null
    }
}

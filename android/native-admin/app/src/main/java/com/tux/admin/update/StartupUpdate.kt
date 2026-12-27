package com.tux.admin.update

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import com.tux.admin.BuildConfig
import com.tux.admin.ui.TuxCard
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.URI
import java.security.KeyFactory
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

private fun trustedConfig(): ReleaseConfig? = runCatching {
    val uri = URI(BuildConfig.UPDATE_MANIFEST_URL)
    val hosts = BuildConfig.UPDATE_HOSTS.split(',').map(String::trim).filter(String::isNotEmpty).toSet()
    val key = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(BuildConfig.UPDATE_PUBLIC_KEY))) as RSAPublicKey
    require(key.modulus.bitLength() >= 2048)
    UpdatePolicy("com.tux.admin",hosts,key).checkUrl(uri)
    ReleaseConfig(uri,hosts,key)
}.getOrNull()

/** Gate runs before business UI is created; install cannot interrupt a live form or payment. */
@Composable
fun StartupUpdateGate(activity:ComponentActivity,content:@Composable ()->Unit){
    val config=remember{trustedConfig()}
    if(config==null) {
        if(BuildConfig.DEBUG)content()
        else Surface(Modifier.fillMaxSize()){Box(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),contentAlignment=Alignment.Center){
            TuxCard{Text("Update configuration unavailable",style=MaterialTheme.typography.titleLarge);Text("Contact TUX support for a correctly signed installer.")}
        }}
        return
    }
    var finished by remember{mutableStateOf(false)}
    var status by remember{mutableStateOf(UpdateStatus(UpdateStage.CHECKING))}
    var held by remember{mutableStateOf(false)}
    var sessionId by remember{mutableStateOf<Int?>(null)}
    val scope=rememberCoroutineScope()
    val updater=remember(config){AndroidUpdater(activity,config){next->activity.runOnUiThread{status=next}}}
    DisposableEffect(updater){
        // No background confirmation. The startup gate is the only permitted installer surface.
        UpdateInstallReceiver.listener={id,stage,intent->
            activity.runOnUiThread {
                status=UpdateStatus(stage)
                sessionId=id.takeIf{it>=0}
                if(stage==UpdateStage.CONFIRM && intent!=null && held && activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)){
                    runCatching { activity.startActivity(intent) }.onFailure { held=false;status=UpdateStatus(UpdateStage.FAILED) }
                } else if(stage==UpdateStage.CONFIRM&&intent!=null){
                    runCatching{activity.packageManager.packageInstaller.abandonSession(id)}
                    held=false;status=UpdateStatus(UpdateStage.FAILED)
                } else if(stage in setOf(UpdateStage.FAILED,UpdateStage.INSTALLED)) {held=false;sessionId=null}
            }
        }
        onDispose{UpdateInstallReceiver.listener=null;updater.cancel()}
    }
    LaunchedEffect(updater){withContext(Dispatchers.IO){
        // Any interrupted session belongs to this package, never another app.
        activity.packageManager.packageInstaller.mySessions.forEach{session->
            runCatching{activity.packageManager.packageInstaller.abandonSession(session.sessionId)}
        }
        updater.checkAndDownload()
    }}
    LaunchedEffect(status.stage){if(status.stage==UpdateStage.CURRENT||status.stage==UpdateStage.INSTALLED){
        kotlinx.coroutines.delay(750);finished=true
    }}
    if(finished){ content();return }
    Surface(Modifier.fillMaxSize(),color=MaterialTheme.colorScheme.background){
        Box(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),contentAlignment=Alignment.Center){
            TuxCard(Modifier.widthIn(max=420.dp)){
                Text("TUX",style=MaterialTheme.typography.headlineLarge)
                val working=status.stage in setOf(UpdateStage.CHECKING,UpdateStage.DOWNLOADING)
                Text(if(working)"Please wait, the system is updating" else if(status.stage==UpdateStage.CURRENT||status.stage==UpdateStage.INSTALLED)"System is updated" else status.stage.en,style=MaterialTheme.typography.titleLarge)
                Text(if(working)"من فضلك انتظر، جاري تحديث النظام" else status.stage.ar,style=MaterialTheme.typography.bodyMedium)
                if(working){
                    if(status.total>0)LinearProgressIndicator(progress={ (status.downloaded.toFloat()/status.total).coerceIn(0f,1f) },modifier=Modifier.fillMaxWidth())
                    else LinearProgressIndicator(Modifier.fillMaxWidth())
                }
                if(status.stage==UpdateStage.READY||status.stage==UpdateStage.PERMISSION||status.stage==UpdateStage.DEFERRED){
                    Button(enabled=!held,onClick={
                        if(status.stage==UpdateStage.PERMISSION){
                            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+activity.packageName)))
                            status=UpdateStatus(UpdateStage.READY)
                        } else {
                            held=true
                            scope.launch{
                                val id=withContext(Dispatchers.IO){updater.install{activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)}}
                                if(id==null)held=false else sessionId=id
                            }
                        }
                    },modifier=Modifier.fillMaxWidth()){Text(if(status.stage==UpdateStage.PERMISSION)"Open Android settings" else "Install update")}
                }
                if(status.stage in setOf(UpdateStage.UNAVAILABLE,UpdateStage.FAILED,UpdateStage.CANCELLED)){
                    OutlinedButton(onClick={scope.launch{withContext(Dispatchers.IO){updater.checkAndDownload()}}},modifier=Modifier.fillMaxWidth()){Text("Retry update")}
                }
                if(held&&status.stage==UpdateStage.CONFIRM){
                    TextButton(onClick={
                        updater.cancel()
                        sessionId?.let{id->runCatching{activity.packageManager.packageInstaller.abandonSession(id)}}
                        held=false;sessionId=null;status=UpdateStatus(UpdateStage.CANCELLED)
                    }){Text("Cancel installation")}
                }
                if(!held&&status.stage !in setOf(UpdateStage.CURRENT,UpdateStage.INSTALLED)){
                    TextButton(onClick={updater.cancel();finished=true}){Text(if(working)"Continue without waiting" else "Continue to sign in")}
                }
            }
        }
    }
}

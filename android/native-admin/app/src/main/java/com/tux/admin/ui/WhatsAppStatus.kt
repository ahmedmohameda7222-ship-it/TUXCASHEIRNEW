package com.tux.admin.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.*

@Composable fun WhatsAppStatus(repo:AdminRepository,refreshVersion:Int=0){
    val session=requireNotNull(repo.api.session)
    val context=LocalContext.current
    var data by remember{mutableStateOf<JsonObject?>(null)}
    var error by remember{mutableStateOf<String?>(null)}
    var loading by remember{mutableStateOf(true)}
    var reading by remember{mutableStateOf(false)}
    var open by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    suspend fun refresh(){
        if(reading)return
        reading=true;loading=data==null;error=null
        try{
            val response=repo.api.read("/api/admin/whatsapp",mapOf("view" to "overview","shopId" to session.shopId))
            require(response.string("shopId")==session.shopId&&response.string("view")=="overview"){"Connection scope mismatch"}
            currentCoroutineContext().ensureActive()
            data=response
        }catch(e:CancellationException){throw e}catch(e:Exception){error=readableError(e)}finally{loading=false;reading=false}
    }
    LaunchedEffect(refreshVersion){refresh()}
    TuxCard{
        Text("TUX WhatsApp",style=MaterialTheme.typography.titleLarge)
        if(loading)LinearProgressIndicator()
        else if(data!=null)StatusPill(if(data!!.bool("configured")==true&&data!!.string("health")=="HEALTHY")"Connected" else if(data!!.bool("configured")==false)"Not connected" else "Connection unverified",data!!.bool("configured")==true&&data!!.string("health")=="HEALTHY")
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
        OutlinedButton(onClick={scope.launch{refresh()}},enabled=!reading){Text("Refresh connection")}
        if(session.isOwner&&session.permits("whatsapp.manage")){
            TextButton(onClick={open=!open}){Text(if(open)"Close setup" else "Manage connection")}
            if(open){
                Text("Connect the restaurant’s existing business number through Meta. Do not migrate or delete its current account if coexistence is unavailable.")
                OutlinedButton(onClick={context.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse("https://business.facebook.com/wa/manage/")))}){Text("Open WhatsApp Manager")}
            }
        }
    }
}

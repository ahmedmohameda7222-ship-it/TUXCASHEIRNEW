package com.tux.admin.data

import kotlinx.coroutines.isActive
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Same exact decimal-string revisions and shop fence as the Admin web client. */
internal object AdminRevisionSnapshot {
    val SCOPE_NAMES=setOf("configuration","orders","inventory","purchasing","finance","staff","customers","whatsapp")
    fun parse(result:JsonObject,shopId:String):Map<String,String> {
        require(result.string("shopId")==shopId){"Revision scope mismatch"}
        val scopes=requireNotNull(result.obj("scopes"))
        require(scopes.keys==SCOPE_NAMES){"Invalid revision response"}
        return SCOPE_NAMES.associateWith{scope->
            val value=scopes[scope] as? JsonPrimitive
            require(value!=null&&value.isString&&value.content.matches(Regex("^(0|[1-9][0-9]*)$"))){"Invalid revision response"}
            value.content
        }
    }
    fun forDestination(destination:Destination):Set<String> = when(destination){
        Destination.HOME,Destination.REPORTS->setOf("configuration","orders","inventory","purchasing","finance","staff")
        Destination.ORDERS->setOf("orders")
        Destination.CATALOG->setOf("configuration","inventory","purchasing")
        Destination.INVENTORY->setOf("inventory","purchasing")
        Destination.PURCHASING->setOf("purchasing","inventory")
        Destination.CUSTOMERS->setOf("customers","orders")
        Destination.STAFF->setOf("staff")
        Destination.DELIVERY->setOf("configuration")
        Destination.FINANCE->setOf("configuration","finance","orders","purchasing","staff")
        Destination.WHATSAPP->setOf("whatsapp")
        Destination.MORE->emptySet()
    }
}

/** A revision is only a hint: accept it only after the scoped authoritative read succeeds. */
internal class AdminRefreshPolicy(private val scopes:Set<String>){
    private var baseline:Map<String,String>?=null
    fun shouldRefresh(latest:Map<String,String>?):Boolean = latest==null || baseline==null || scopes.any{baseline?.get(it)!=latest[it]}
    fun completed(latest:Map<String,String>?){baseline=latest}
}

/** Manual refresh invalidates previously launched pagination, which may ignore cancellation. */
internal class WorkspaceReadGeneration {
    private var generation=0L
    fun begin():Long {generation++;return generation}
    fun current():Long=generation
    fun accepts(value:Long):Boolean=value==generation
}

/** Serial foreground loop with bounded fallback/backoff. The caller cancels on lifecycle
 * stop or when the active screen changes, so no background polling jobs stay alive. */
internal suspend fun runAdminRevisionPolling(
    scopes:Set<String>,
    signedIn:()->Boolean,
    blocked:()->Boolean,
    readRevision:suspend ()->Map<String,String>,
    refresh:suspend ()->Boolean,
) {
    val policy=AdminRefreshPolicy(scopes)
    var nextDelay=5000L
    var failureCount=0
    var successfulProbes=0
    while(kotlinx.coroutines.currentCoroutineContext().isActive&&signedIn()){
        kotlinx.coroutines.delay(nextDelay)
        if(!signedIn())break
        if(blocked()){nextDelay=5000L;continue}
        val latest=try{readRevision()}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){null}
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if(!signedIn())break
        if(blocked()){nextDelay=5000L;continue}
        // Force a periodic authoritative catch-up for a missing upstream revision.
        val shouldRefresh=policy.shouldRefresh(latest)||successfulProbes>=11
        val succeeded=if(shouldRefresh)try{refresh()}catch(e:kotlinx.coroutines.CancellationException){throw e}catch(_:Exception){false}else true
        kotlinx.coroutines.currentCoroutineContext().ensureActive()
        if(succeeded&&!blocked()){
            if(shouldRefresh){policy.completed(latest);successfulProbes=0}else successfulProbes++
            failureCount=0
        }else if(!blocked())failureCount++
        nextDelay=if(failureCount>0)minOf(60_000L,5000L*(1L shl minOf(failureCount,4))) else if(latest==null)15_000L else 5000L
    }
}

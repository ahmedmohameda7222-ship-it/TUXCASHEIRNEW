package com.tux.admin

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tux.admin.data.*
import com.tux.admin.ui.TuxTheme
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.atomic.AtomicInteger

/** Actual Compose journeys over a local fake transport: no production reads or writes. */
@RunWith(AndroidJUnit4::class)
class NativeRefreshUiTest {
    @get:Rule val compose=createComposeRule()
    private val session="""{"principal":{"employeeId":"qa-owner","businessId":"qa-business","displayName":"QA Owner","role":"OWNER","permissions":["orders.view","catalog.view","inventory.view","purchasing.manage"],"shopIds":["qa-shop"]},"csrfToken":"qa"}"""
    private fun response(json:String,cookie:Boolean=false)=NativeResponse(200,json.toByteArray(),"application/json",if(cookie)listOf("tux_admin_session="+"a".repeat(64)+"; Secure; HttpOnly")else emptyList())
    private fun revisions(version:Int):String=buildJsonObject{
        put("shopId","qa-shop");put("scopes",buildJsonObject{listOf("configuration","orders","inventory","purchasing","finance","staff","customers","whatsapp").forEach{put(it,version.toString())}})
    }.toString()
    private fun client(transport:NativeTransport)=NativeAdminClient(AdminOrigin("https://native-fixture.invalid"),object:TokenStorage{
        private var token:String?=null
        override fun read()=token
        override fun write(token:String){this.token=token}
        override fun clear(){token=null}
    },transport)
    private fun signIn(api:NativeAdminClient){
        compose.setContent{TuxTheme(false){NativeAdminRoot(api,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithTag("workspace-ready-HOME").fetchSemanticsNodes().isNotEmpty()}
    }
    @Test fun activeHomeUpdatesFromRemoteRevisionWithoutManualRefresh(){
        val version=AtomicInteger(0);val probes=AtomicInteger(0)
        val api=client(NativeTransport{uri,_,_,_->when(uri.path){
            "/api/admin/login"->response(session,true)
            "/api/admin/session"->{probes.incrementAndGet();response(revisions(version.get()))}
            "/api/admin/reports"->response("""{"shopId":"qa-shop","netSalesMinor":${if(version.get()==0)12500 else 25000},"staff":[],"paymentMethods":[]}""")
            else->error("Unexpected route")
        }})
        signIn(api)
        compose.onNodeWithText("EGP 125.00").assertExists()
        compose.waitUntil(15000){probes.get()>0}
        version.set(1)
        compose.waitUntil(20000){compose.onAllNodesWithText("EGP 250.00").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("EGP 250.00").assertExists()
        compose.onNodeWithTag("workspace-ready-HOME").assertExists()
    }
    @OptIn(ExperimentalTestApi::class)
    @Test fun oldPageCannotOverwriteResultsAfterSearchChanges(){
        val pageStarted=AtomicInteger(0);val searchReads=AtomicInteger(0);val oldPage=CompletableDeferred<Unit>()
        val api=client(NativeTransport{uri,_,_,_->when(uri.path){
            "/api/admin/login"->response(session,true)
            "/api/admin/session"->response(revisions(0))
            "/api/admin/reports"->response("""{"shopId":"qa-shop","netSalesMinor":12500,"staff":[],"paymentMethods":[]}""")
            "/api/admin/orders"->when{
                uri.query.contains("view=kpis")->response("""{"orderCount":1,"activeOrderCount":1,"netSalesMinor":1000}""")
                uri.query.contains("cursor=old-page")->{pageStarted.incrementAndGet();withContext(NonCancellable){oldPage.await()};response("""{"rows":[{"id":"stale","displayOrderLabel":"#STALE","totalMinor":1000,"status":"DONE"}]}""")}
                uri.query.contains("q=New")->{searchReads.incrementAndGet();response("""{"rows":[{"id":"new","displayOrderLabel":"#NEW","totalMinor":1000,"status":"DONE"}]}""")}
                else->response("""{"rows":[{"id":"old","displayOrderLabel":"#OLD","totalMinor":1000,"status":"ACTIVE"}],"nextCursor":"old-page"}""")
            }
            else->error("Unexpected route")
        }})
        try{
            signIn(api)
            compose.onNodeWithText("Orders").performClick()
            compose.waitUntil(10000){compose.onAllNodesWithTag("workspace-ready-ORDERS").fetchSemanticsNodes().isNotEmpty()}
            val list=compose.onNodeWithTag("workspace-ready-ORDERS")
            list.performScrollToNode(hasText("Load more"));compose.onNodeWithText("Load more").performClick()
            compose.waitUntil(10000){pageStarted.get()==1}
            list.performScrollToNode(hasSetTextAction())
            compose.onNode(hasSetTextAction()).performTextInput("New")
            compose.waitUntil(10000){searchReads.get()>0&&compose.onAllNodesWithTag("workspace-ready-ORDERS").fetchSemanticsNodes().isNotEmpty()}
            list.performScrollToNode(hasText("#NEW"))
            oldPage.complete(Unit);compose.waitForIdle()
            compose.onNodeWithText("#NEW").assertExists();compose.onNodeWithText("#STALE").assertDoesNotExist()
        }finally{oldPage.complete(Unit)}
    }
}

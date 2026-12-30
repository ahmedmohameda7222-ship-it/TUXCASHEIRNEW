package com.tux.admin.data

import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import org.junit.Assert.*
import org.junit.Test
import java.net.URI

class NativeRefreshTransportTest {
    private val sessionJson="""{"principal":{"employeeId":"owner","businessId":"business","displayName":"Owner","role":"OWNER","permissions":["finance.view"],"shopIds":["shop"]},"csrfToken":"csrf"}"""
    private val token="a".repeat(64)
    private class Storage:TokenStorage{
        var token:String?=null
        override fun read()=token
        override fun write(token:String){this.token=token}
        override fun clear(){token=null}
    }
    private fun response(json:String,cookie:String?=null)=NativeResponse(200,json.toByteArray(),"application/json",listOfNotNull(cookie))
    @Test fun delayedOldRevisionUnauthorizedDoesNotClearNewLogin()=runTest{
        val storage=Storage();val responseGate=CompletableDeferred<NativeResponse>();val started=CompletableDeferred<Unit>()
        var loginCount=0;var expired=0
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,NativeTransport{uri,_,_,_->
            when(uri.path){
                "/api/admin/login"->{loginCount++;response(sessionJson,"tux_admin_session=${if(loginCount==1)token else "b".repeat(64)}; Secure; HttpOnly")}
                else->{started.complete(Unit);responseGate.await()}
            }
        })
        client.login("1234");client.onSessionExpired={expired++}
        val read=launch{assertTrue(runCatching{client.read("/api/admin/session",mapOf("revisions" to "1"))}.isFailure)}
        started.await();client.login("1234")
        responseGate.complete(NativeResponse(401,"{}".toByteArray(),"application/json",emptyList()));read.join()
        assertEquals(0,expired);assertEquals("b".repeat(64),storage.read());assertNotNull(client.session)
    }
    @Test fun financePeriodUsesEachEndpointActualDateKeys()=runTest{
        val paths=mutableListOf<URI>()
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),Storage(),NativeTransport{uri,_,_,_->
            if(uri.path.endsWith("login")) response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")
            else { paths+=uri;response("""{"ok":true,"expenses":[],"days":[]}""") }
        })
        client.login("1234");val repo=AdminRepository(client)
        repo.workspace(Destination.FINANCE,tab="Expenses",from="2026-12-01",to="2026-12-09")
        repo.workspace(Destination.FINANCE,tab="Daily Close",from="2026-12-01",to="2026-12-09")
        repo.workspace(Destination.FINANCE,tab="Expenses")
        val expense=paths[0].query.split("&").toSet()
        assertEquals(setOf("shopId=shop","view=expenses","from=2026-12-01","to=2026-12-09"),expense)
        assertEquals(setOf("shopId=shop","view=daily-close","startDate=2026-12-01","endDate=2026-12-09"),paths[1].query.split("&").toSet())
        assertEquals(setOf("shopId=shop","view=expenses"),paths[2].query.split("&").toSet())
    }
}

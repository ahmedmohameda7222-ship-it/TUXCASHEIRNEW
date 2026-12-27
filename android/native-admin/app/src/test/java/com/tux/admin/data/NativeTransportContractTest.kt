package com.tux.admin.data

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.net.URI
import java.io.IOException
import com.tux.admin.ui.purchaseTotal

class NativeTransportContractTest {
    private val sessionJson="""{"principal":{"employeeId":"owner","businessId":"business","displayName":"Owner","role":"OWNER","permissions":["inventory.view","purchasing.view","purchasing.manage","catalog.view","catalog.edit","catalog.publish","staff.manage","reports.view","finance.view","whatsapp.view"],"shopIds":["shop"]},"csrfToken":"csrf"}"""
    private val token="a".repeat(64)
    private class Storage:TokenStorage{
        var token:String?=null
        override fun read()=token
        override fun write(token:String){this.token=token}
        override fun clear(){token=null}
    }
    private class Ledger:PendingCommandStore {
        val records=mutableMapOf<String,String>()
        override fun read(key:String)=records[key]
        override fun save(key:String,id:String){records[key]=id}
        override fun remove(key:String){records.remove(key)}
    }
    private fun response(json:String,cookie:String?=null)=NativeResponse(200,json.toByteArray(),"application/json",listOfNotNull(cookie))
    @Test fun loginUsesCanonicalEndpointSecureCookieAndScopedWrites()=runTest{
        val storage=Storage()
        val calls=mutableListOf<JsonObject>()
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,NativeTransport{uri,method,headers,body->
            when(uri.path){
                "/api/admin/login"->{assertEquals("POST",method);assertEquals("https://admin.example.test",headers["Origin"]);assertNull(headers["Cookie"]);response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")}
                else->{
                    assertEquals("tux_admin_session=$token",headers["Cookie"])
                    assertEquals("csrf",headers["X-Tux-Admin-Csrf"])
                    calls.add(Json.parseToJsonElement(body!!.decodeToString()).jsonObject);response("""{"ok":true}""")
                }
            }
        })
        client.login("1234")
        assertEquals(token,storage.read())
        client.command("/api/admin/inventory","item.create",buildJsonObject{put("entityId",JsonNull);put("expectedVersion",JsonNull);put("payload",buildJsonObject{put("name","Sauce")})})
        assertEquals("shop",calls.single().string("shopId"));assertNotNull(calls.single().string("commandId"))
        assertTrue(runCatching{client.command("/api/admin/inventory","item.create",buildJsonObject{put("shopId","other")})}.isFailure)
        assertTrue(runCatching{client.command("/api/admin/staff","employee.pin",buildJsonObject{put("newPin","1234")})}.isFailure)
    }
    @Test fun lostResponseRetriesSameIdAcrossAppRecreation()=runTest{
        val storage=Storage();val ledger=Ledger();val ids=mutableListOf<String>();var fail=true
        val transport=NativeTransport{uri,_,_,body->
            when(uri.path){
                "/api/admin/login"->response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")
                "/api/admin/session"->response(sessionJson)
                else->{ids+=requireNotNull(Json.parseToJsonElement(body!!.decodeToString()).jsonObject.string("commandId"));if(fail)throw IOException("Lost connection");response("""{"ok":true}""")}
            }
        }
        val origin=AdminOrigin("https://admin.example.test")
        val first=NativeAdminClient(origin,storage,transport,RetainedCommands(ledger));first.login("1234")
        val payload=buildJsonObject{put("inventoryItemId","item");put("quantityMicros",1000000);put("reason","waste")}
        assertTrue(runCatching{first.command("/api/admin/inventory","waste",payload)}.isFailure)
        fail=false
        val second=NativeAdminClient(origin,storage,transport,RetainedCommands(ledger));assertNotNull(second.bootstrap())
        second.command("/api/admin/inventory","waste",payload)
        assertEquals(ids[0],ids[1]);assertTrue(ledger.records.isEmpty())
        second.command("/api/admin/inventory","waste",payload);assertNotEquals(ids[1],ids[2])
    }
    @Test fun inventoryDetailsUseDirectoryAndPurchaseHistoryNeverMovementAsItem()=runTest{
        val storage=Storage()
        val paths=mutableListOf<String>()
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,NativeTransport{uri,_,_,_->
            paths+=uri.toString()
            when(uri.path){
                "/api/admin/login"->response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")
                "/api/admin/inventory"->response("""{"items":[{"id":"item","name":"Sauce","availableMicros":8000000}]}""")
                else->response("""{"purchases":[{"id":"purchase","lines":[{"inventoryItemId":"item"}]}]}""")
            }
        })
        client.login("1234")
        val result=AdminRepository(client).detail(Destination.INVENTORY,"item")
        assertEquals("Sauce",result.obj("item")?.string("name"))
        assertEquals(1,result.rows("purchases").size)
        assertTrue(paths.last().contains("inventoryItemId=item"))
    }
    @Test fun reportScopeMismatchIsRejected()=runTest{
        val storage=Storage()
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,NativeTransport{uri,_,_,_->
            if(uri.path.endsWith("login"))response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")
            else response("""{"ok":true,"shopId":"other","area":"sales","fromDate":"2026-12-27","toDate":"2026-12-27"}""")
        })
        client.login("1234")
        assertTrue(runCatching{AdminRepository(client).report("sales","2026-12-27","2026-12-27")}.isFailure)
    }
    @Test fun failedSetupCheckpointDoesNotReleaseCreateIntent()=runTest{
        val storage=Storage();val ledger=Ledger();val ids=mutableListOf<String>()
        val transport=NativeTransport{uri,_,_,body->
            when(uri.path){
                "/api/admin/login"->response(sessionJson,"tux_admin_session=$token; Secure; HttpOnly")
                else->{ids+=requireNotNull(Json.parseToJsonElement(body!!.decodeToString()).jsonObject.string("commandId"));response("""{"ok":true,"employeeId":"new-employee"}""")}
            }
        }
        val client=NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,transport,RetainedCommands(ledger))
        client.login("1234")
        val payload=buildJsonObject{put("displayName","QA employee");put("role","STAFF")}
        assertTrue(runCatching{client.command("/api/admin/staff","employee.create",payload,beforeComplete={throw IOException("Local checkpoint failure")})}.isFailure)
        assertEquals(1,ledger.records.size)
        var saved:String?=null
        client.command("/api/admin/staff","employee.create",payload,beforeComplete={saved=it.string("employeeId")})
        assertEquals(ids[0],ids[1]);assertEquals("new-employee",saved);assertTrue(ledger.records.isEmpty())
    }
    @Test fun purchaseRoundedExactlyAndOverflowRejected(){
        assertEquals(101L,purchaseTotal(listOf(1500000L to 67L)))
        assertEquals(0L,purchaseTotal(listOf(1000000L to 0L)))
        assertNull(purchaseTotal(listOf(Long.MAX_VALUE to Long.MAX_VALUE)))
        assertNull(purchaseTotal(listOf(0L to 100L)))
    }
}

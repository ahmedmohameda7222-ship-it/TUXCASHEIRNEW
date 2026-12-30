package com.tux.admin.data

import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class OnlineAccountsParityTest {
    private val a="10000000-0000-4000-8000-000000000001"
    private val b="10000000-0000-4000-8000-000000000002"
    private val token="a".repeat(64)
    private fun response(json:String,login:Boolean=false)=NativeResponse(200,json.toByteArray(),"application/json",if(login)listOf("tux_admin_session=$token; Secure; HttpOnly")else emptyList())
    private fun client(role:String,transport:NativeTransport):NativeAdminClient{
        val storage=object:TokenStorage{var value:String?=null;override fun read()=value;override fun write(token:String){value=token};override fun clear(){value=null}}
        return NativeAdminClient(AdminOrigin("https://admin.example.test"),storage,NativeTransport{uri,method,headers,body->
            if(uri.path.endsWith("login"))response("""{"principal":{"employeeId":"owner","businessId":"business","role":"$role","permissions":["customers.view","orders.view","delivery.view","delivery.manage"],"shopIds":["shop"]},"csrfToken":"csrf"}""",true)
            else transport.request(uri,method,headers,body)
        })
    }
    @Test fun onlineAccountsRemainIndependentByIdAndPaginate()=runTest{
        val paths=mutableListOf<String>()
        val client=client("OWNER",NativeTransport{uri,method,headers,body->
            assertEquals("GET",method);assertNull(body);assertEquals("tux_admin_session=$token",headers["Cookie"]);paths+=uri.toString()
            if(uri.query.contains("view=online-accounts"))response("""{"total":3,"matching":3,"accounts":[{"id":"$a","name":"Mona","contactNumber":"01012345678"},{"id":"$b","name":"Nour","contactNumber":"01012345678"}]}""")
            else response("""{"id":"$a","name":"Mona","contactNumber":"01012345678","addresses":[{"id":"a1","address":"First","buildingNumber":"1"},{"id":"a2","address":"Second","buildingNumber":"2"}],"orderCount":1,"orders":[{"id":"req","orderId":"pos","orderNumber":"ON-14","status":"COLLECTED","totalMinor":4200}]}""")
        })
        client.login("1234");val repo=AdminRepository(client)
        val list=repo.workspace(Destination.CUSTOMERS,"01012345678",tab=ONLINE_ACCOUNTS_TAB)
        assertEquals(2,list.rows.size);assertEquals(3L,list.summary.long("total"));assertEquals(2L,list.nextOffset)
        assertEquals(listOf(a,b),list.rows.map{it.string("id")})
        val detail=repo.detail(Destination.CUSTOMERS,onlineAccountDetailId(a))
        assertEquals(2,detail.rows("addresses").size);assertEquals("ON-14",detail.rows("orders").single().string("orderNumber"))
        assertTrue(paths.first().contains("shopId=shop")&&paths.first().contains("q=01012345678"));assertTrue(paths.last().contains("accountId=$a"))
        repo.onlineAccountDetail(a,1);assertTrue(paths.last().contains("offset=1"))
        assertTrue(runCatching{repo.detail(Destination.CUSTOMERS,onlineAccountDetailId(b))}.isFailure)
    }
    @Test fun nonOwnerCannotRequestOnlineDirectoryOrDirectDetail()=runTest{
        var calls=0
        val client=client("STAFF",NativeTransport{_,_,_,_->calls++;error("Should not call API")});client.login("1234")
        val repo=AdminRepository(client)
        assertTrue(runCatching{repo.workspace(Destination.CUSTOMERS,tab=ONLINE_ACCOUNTS_TAB)}.isFailure)
        assertTrue(runCatching{repo.detail(Destination.CUSTOMERS,onlineAccountDetailId(a))}.isFailure)
        assertEquals(0,calls)
    }
    @Test fun geographicZoneEditPreservesBoundaryAndOriginalVersion()=runTest{
        val calls=mutableListOf<JsonObject>()
        val client=client("OWNER",NativeTransport{_,method,_,body->assertEquals("POST",method);calls+=Json.parseToJsonElement(body!!.decodeToString()).jsonObject;response("""{"ok":true}""")});client.login("1234")
        val repo=AdminRepository(client)
        val zone=Json.parseToJsonElement("""{"id":"zone","version":4,"name":"North","boundary":{"kind":"POLYGON","points":[{"latitude":29.9,"longitude":31.2},{"latitude":29.91,"longitude":31.2},{"latitude":29.9,"longitude":31.21}]}}""").jsonObject
        repo.saveZone(zone,"North new",2500,true)
        assertEquals(zone["boundary"],calls.single()["boundary"]);assertEquals(4L,calls.single().long("expectedVersion"));assertEquals(2500L,calls.single().long("feeMinor"))
        repo.saveZone(null,"Manual",3500,true)
        assertFalse(calls.last().containsKey("boundary"))
        val points=listOf(requireNotNull(DeliveryZonePoint.parse("29.9","31.2")),requireNotNull(DeliveryZonePoint.parse("29.91","31.2")),requireNotNull(DeliveryZonePoint.parse("29.9","31.22")))
        val edited=deliveryPolygonJson(points)
        repo.saveZone(zone,"North new",2500,true,edited)
        assertEquals(edited,calls.last()["boundary"]);assertEquals(4L,calls.last().long("expectedVersion"))
        repo.saveZone(zone,"Manual North",2500,true,JsonNull)
        assertEquals(JsonNull,calls.last()["boundary"])
        val count=calls.size
        assertTrue(runCatching{repo.saveZone(zone,"Invalid",2500,true,deliveryPolygonJson(points.take(2)))}.isFailure)
        assertEquals(count,calls.size)
    }

    @Test fun customDeliveryIsExplicitBoundedAndVersionFenced()=runTest{
        val calls=mutableListOf<JsonObject>()
        val client=client("OWNER",NativeTransport{_,method,_,body->
            assertEquals("POST",method);calls+=Json.parseToJsonElement(body!!.decodeToString()).jsonObject;response("""{"ok":true}""")
        });client.login("1234")
        val repo=AdminRepository(client)
        val zone=Json.parseToJsonElement("""{"id":"zone","version":4,"name":"Outside coverage","boundary":null,"customFeeAllowed":true}""").jsonObject
        repo.saveZone(null,"Outside coverage",7500,true,JsonNull,true)
        assertEquals(true,calls.last().bool("customFeeAllowed"));assertEquals(JsonNull,calls.last()["boundary"]);assertEquals(7500L,calls.last().long("feeMinor"))
        repo.saveZone(zone,"Outside coverage",8000,false,JsonNull,true)
        assertEquals(4L,calls.last().long("expectedVersion"));assertEquals("zone",calls.last().string("zoneId"));assertEquals(false,calls.last().bool("active"))
        repo.saveZone(zone,"Fixed fee",2500,true,JsonNull,false)
        assertEquals(false,calls.last().bool("customFeeAllowed"));assertEquals(JsonNull,calls.last()["boundary"])
        val count=calls.size
        assertTrue(runCatching{repo.saveZone(zone,"Invalid",0,true,JsonNull,true)}.isFailure)
        assertTrue(runCatching{repo.saveZone(zone,"Invalid",2500,true,null,true)}.isFailure)
        val points=listOf(requireNotNull(DeliveryZonePoint.parse("29.9","31.2")),requireNotNull(DeliveryZonePoint.parse("29.91","31.2")),requireNotNull(DeliveryZonePoint.parse("29.9","31.22")))
        assertTrue(runCatching{repo.saveZone(zone,"Invalid",2500,true,deliveryPolygonJson(points),true)}.isFailure)
        assertEquals(count,calls.size)
        repo.saveZone(zone,"Mapped instead",2500,true,deliveryPolygonJson(points),false)
        assertEquals(false,calls.last().bool("customFeeAllowed"));assertEquals(deliveryPolygonJson(points),calls.last()["boundary"])
    }
    @Test fun unpermittedStaffCannotWriteCustomDelivery()=runTest{
        var calls=0
        val client=client("STAFF",NativeTransport{_,_,_,_->calls++;error("Should not call API")});client.login("1234")
        assertTrue(runCatching{AdminRepository(client).saveZone(null,"Custom",5000,true,JsonNull,true)}.isFailure)
        assertEquals(0,calls)
    }
}

package com.tux.admin.data

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AdminContractsTest {
    @Test fun exactAmountsNeverUseBinaryFloatingPoint() {
        assertEquals(123456L, minorFromText("1234.56"))
        assertEquals(0L, minorFromText("0"))
        assertNull(minorFromText("17.001"))
        assertNull(minorFromText("-1"))
        assertNull(minorFromText("NaN"))
        assertEquals("EGP 1,234.56", money(123456L))
        assertEquals("—", money(null))
        assertEquals(1250000L, microsFromText("1.25"))
    }

    @Test fun fixedOriginAndApiPathFailClosed() {
        val origin = AdminOrigin("https://tux-admin.vercel.app")
        assertEquals("https://tux-admin.vercel.app/api/admin/orders?shopId=one&q=a+b",
            origin.url("/api/admin/orders", mapOf("shopId" to "one", "q" to "a b")).toString())
        assertThrows(IllegalArgumentException::class.java) { AdminOrigin("http://example.com") }
        assertThrows(IllegalArgumentException::class.java) { AdminOrigin("https://example.com/path") }
        assertThrows(IllegalArgumentException::class.java) { origin.url("https://evil.example/api/admin/orders") }
        assertThrows(IllegalArgumentException::class.java) { origin.url("/api/admin/../../private") }
    }

    @Test fun singleAuthorizedRestaurantAndPermissionVisibility() {
        val session = parseAdminSession(Json.parseToJsonElement("""
            {"principal":{"businessId":"business","employeeId":"owner","displayName":"Karim","role":"OWNER",
            "permissions":["orders.view","catalog.view"],"shopIds":["shop"],"shopSummaries":[{"id":"shop","name":"TUX","active":true,"temporaryClosed":false}]},"csrfToken":"csrf"}
        """).jsonObject)
        assertEquals("shop", session.shopId)
        assertTrue(session.permits("orders.view"))
        assertFalse(session.permits("finance.view"))
        assertEquals("Karim", session.displayName)
        assertThrows(IllegalArgumentException::class.java) {
            parseAdminSession(Json.parseToJsonElement("""{"principal":{"businessId":"b","employeeId":"e","role":"OWNER","permissions":[],"shopIds":["one","two"]},"csrfToken":"c"}""").jsonObject)
        }
    }

    @Test fun retainedCommandMatchesSameIntentAndSeparatesNewChanges() {
        val ledger = RetainedCommands()
        val a = buildJsonObject { put("shopId","s"); put("type","item.create"); put("name","Sauce") }
        val aa = buildJsonObject { put("name","Sauce"); put("type","item.create"); put("shopId","s") }
        val b = buildJsonObject { put("shopId","s"); put("type","item.create"); put("name","Cheese") }
        val id = ledger.forIntent(a)
        assertEquals(id, ledger.forIntent(aa))
        assertNotEquals(id, ledger.forIntent(b))
        ledger.complete(a)
        assertNotEquals(id, ledger.forIntent(a))
    }

    @Test fun onlyServerCookieTokenAccepted() {
        val token = "a".repeat(64)
        assertEquals(token, parseAdminCookie(listOf("tux_admin_session=$token; Secure; HttpOnly; Path=/")))
        assertNull(parseAdminCookie(listOf("other=$token; Secure")))
        assertNull(parseAdminCookie(listOf("tux_admin_session=attacker; Secure")))
        assertNull(parseAdminCookie(listOf("tux_admin_session=$token; Path=/")))
    }
}

package com.tux.admin.data

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class OrderDisplayTest {
    private fun row(json: String) = Json.parseToJsonElement(json).jsonObject

    @Test fun canonicalOrderHistoryReferenceAndLegacyFallback() {
        assertEquals("ON-1234", historyOrderReference(row("""{"displayOrderNo":17,"displayOrderLabel":"ON-1234"}""")))
        assertEquals("POS-1", historyOrderReference(row("""{"displayOrderNo":99,"displayOrderLabel":"POS-1"}""")))
        assertEquals("ON-7", historyOrderReference(row("""{"displayOrderNo":99,"onlineOrderNumber":"ON-7"}""")))
        assertEquals("#42", historyOrderReference(row("""{"displayOrderNo":42,"displayOrderLabel":null}""")))
        assertEquals("POS-1", historyOrderReference(row("""{"orderNo":99,"displayOrderLabel":"POS-1"}"""),"orderNo"))
        assertEquals("Order", historyOrderReference(row("""{"displayOrderNo":null}""")))
    }

    @Test fun duplicateDailyReferencesShowDistinctCairoDatesAndCanonicalTime() {
        val old = row("""{"id":"old","displayOrderLabel":"ON-1","customerName":"QA Customer","createdAt":"2026-12-27T23:15:00Z"}""")
        val fresh = row("""{"id":"new","displayOrderLabel":"ON-1","customerName":"QA Customer","createdAt":"2026-12-28T23:15:00Z"}""")
        assertEquals(historyOrderReference(old), historyOrderReference(fresh))
        assertEquals("QA Customer\n28 Dec 2026, 01:15 Cairo", historyOrderSubtitle(old))
        assertEquals("QA Customer\n29 Dec 2026, 01:15 Cairo", historyOrderSubtitle(fresh))
        assertEquals("01 Jul 2026, 02:15 Cairo", orderCreatedAtLabel(row("""{"createdAt":"2026-06-30T23:15:00Z"}""")))
        assertNull(orderCreatedAtLabel(row("""{"createdAt":"invalid"}""")))
        assertNull(orderCreatedAtLabel(row("{}")))
    }

    @Test fun onlineNumberSearchIgnoresTechnicalId() {
        val request=row("""{"id":"internal-uuid","onlineOrderNumber":"ON-1234","customerName":"Ahmed","normalizedPhone":"01012345678","status":"REJECTED","customerRejectionReason":"Kitchen unavailable","rejectionReason":"internal code","resolvedAt":"2026-12-28T00:00:00Z"}""")
        assertEquals("ON-1234 · Ahmed",onlineRequestTitle(request))
        assertTrue(onlineRequestMatches(request,"on-1234"))
        assertTrue(onlineRequestMatches(request,"010123"))
        assertFalse(onlineRequestMatches(request,"internal-uuid"))
        assertTrue(onlineRequestSubtitle(request)!!.contains("Kitchen unavailable"))
        assertFalse(onlineRequestSubtitle(request)!!.contains("internal code"))
        assertTrue(onlineRequestSubtitle(request)!!.contains("01012345678"))
    }

    @Test fun rejectionReasonUsesOnlyCustomerFacingFieldForRejectedRows() {
        val legacy=row("""{"customerName":"Guest","status":"REJECTED","rejectionReason":"private diagnostic"}""")
        assertEquals("Guest",onlineRequestTitle(legacy))
        assertFalse(onlineRequestSubtitle(legacy).orEmpty().contains("private diagnostic"))
        assertTrue(onlineRequestSubtitle(legacy).orEmpty().contains("No customer-facing reason recorded"))
        val active=row("""{"status":"PROCESSING","customerRejectionReason":"stale reason","createdAt":"2026-12-28T00:00:00Z"}""")
        assertFalse(onlineRequestSubtitle(active).orEmpty().contains("stale reason"))
    }

    @Test fun dailyCloseUsesAuthoritativeNetNotGrossAndNeverFabricates() {
        assertEquals("EGP 70.00",dailyCloseOrderAmount(row("""{"allocatedMinor":10000,"refundMinor":3000,"netMinor":7000}""")))
        assertEquals("EGP 0.00",dailyCloseOrderAmount(row("""{"allocatedMinor":10000,"refundMinor":10000,"netMinor":0}""")))
        assertEquals("—",dailyCloseOrderAmount(row("""{"allocatedMinor":10000,"refundMinor":3000,"netMinor":null}""")))
        assertEquals("EGP -15.00",dailyCloseOrderAmount(row("""{"netMinor":-1500}""")))
    }
}

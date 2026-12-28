package com.tux.admin.data

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.YearMonth
import com.tux.admin.ui.purchaseReturnPreview

class PayrollAndReturnTest {
    private fun employee(attendance:String,payments:String="[]",rate:String="HOURLY")=Json.parseToJsonElement("""{"compensation":[{"compensationType":"$rate","rateMinor":12000,"effectiveFrom":"2026-12-01","version":1,"paydayOfMonth":31}],"attendanceSummaries":$attendance,"payments":$payments}""").jsonObject
    private val session="""{"shopId":"s","businessDayId":"d","businessDayStartedAt":"2026-12-27T15:00:00Z","actualStartsAt":"2026-12-27T15:00:00Z","actualEndsAt":"2026-12-27T17:00:00Z"}"""
    @Test fun hourlyDuplicateSessionsDoNotDoubleCount(){
        val e=estimatePayroll(employee("[$session,$session]"),"s",YearMonth.of(2026,12))
        assertEquals(120,e.workedMinutes);assertEquals(1,e.workedDays);assertEquals(24000L,e.estimatedMinor)
    }
    @Test fun perShiftCountsBusinessDayOnce(){
        val e=estimatePayroll(employee("[$session,$session]",rate="PER_SHIFT"),"s",YearMonth.of(2026,12))
        assertEquals(12000L,e.estimatedMinor)
    }
    @Test fun crossDayOverlapFailsClosed(){
        val e=estimatePayroll(employee("[$session,${session.replace("\"d\"","\"e\"")}]"),"s",YearMonth.of(2026,12))
        assertNull(e.estimatedMinor);assertEquals(120,e.workedMinutes)
    }
    @Test fun unknownLegacyDayDoesNotInventPay(){
        val e=estimatePayroll(employee("[${session.replace("\"businessDayId\":\"d\",","")}]"),"s",YearMonth.of(2026,12))
        assertNull(e.estimatedMinor)
    }
    @Test fun supplierReturnUsesOutstandingBeforeRefundAndExactRounding(){
        val p=Json.parseToJsonElement("""{"status":"RECORDED","paidMinor":100,"outstandingMinor":50,"lines":[{"id":"l","quantityMicros":3000000,"returnedQuantityMicros":1000000,"unitCostMinor":67,"baseMicrosPerPurchaseUnit":1000000}]}""").jsonObject
        assertEquals(67L to 17L,purchaseReturnPreview(p,mapOf("l" to 1000000L)))
        assertNull(purchaseReturnPreview(p,mapOf("l" to 3000000L)))
    }
}

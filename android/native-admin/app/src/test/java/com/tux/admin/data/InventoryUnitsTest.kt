package com.tux.admin.data
import org.junit.Assert.*
import org.junit.Test
class InventoryUnitsTest {
    @Test fun physicalUnitsAndCountBundlesConvertExactly(){
        assertEquals(1000000000L,inventoryUnitFactor("g","kg"))
        assertEquals(1000L,inventoryUnitFactor("L","ml"))
        assertEquals(12000000L,inventoryUnitFactor("piece","dozen"))
        assertEquals(6000000L,inventoryUnitFactor("piece","half dozen"))
        assertEquals(18000000L,convertToBaseMicros(1500000L,12000000L))
        assertNull(inventoryUnitFactor("can","L"))
        assertNull(inventoryUnitFactor("dozen","piece"))
        assertNull(convertToBaseMicros(1,1000))
    }
}

class CairoDateRangeTest {
    @org.junit.Test fun cairoDayPreservesLastMicrosecond(){
        val range=cairoOrderRange("2026-12-27","2026-12-27")
        org.junit.Assert.assertEquals("2026-12-26T22:00:00Z",range["from"])
        org.junit.Assert.assertEquals("2026-12-27T21:59:59.999999Z",range["to"])
    }
}

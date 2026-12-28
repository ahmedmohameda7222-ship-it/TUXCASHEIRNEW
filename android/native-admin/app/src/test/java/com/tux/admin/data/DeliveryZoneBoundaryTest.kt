package com.tux.admin.data

import org.junit.Assert.*
import org.junit.Test
import kotlinx.serialization.json.*

class DeliveryZoneBoundaryTest {
    private fun p(lat:String,lng:String)=requireNotNull(DeliveryZonePoint.parse(lat,lng))
    @Test fun exactPolygonRoundTripAndValidation(){
        val points=listOf(p("29.9","31.2"),p("29.91","31.2"),p("29.9","31.21"))
        assertTrue(validDeliveryPolygon(points));val encoded=deliveryPolygonJson(points)
        assertEquals(points,deliveryPolygonPoints(encoded))
        assertFalse(encoded.rows("points")[0]["latitude"]!!.jsonPrimitive.isString)
        assertNull(deliveryPolygonPoints(buildJsonObject{put("kind","POLYGON");put("points",JsonArray(emptyList()));put("extra",true)}))
    }
    @Test fun invalidShapesFailClosed(){
        assertFalse(validDeliveryPolygon(listOf(p("0","0"),p("0.00","-0"),p("1","1"))))
        assertFalse(validDeliveryPolygon(listOf(p("1","1"),p("2","2"),p("3","3"))))
        assertFalse(validDeliveryPolygon(listOf(p("0","0"),p("1","1"),p("0","1"),p("1","0"))))
        assertFalse(validDeliveryPolygon(listOf(p("0","-90"),p("1","90"),p("2","0"))))
        assertFalse(validDeliveryPolygon(listOf(p("0","0"),p("0.0000001","0"),p("0","0.0000001"))))
        assertFalse(validDeliveryPolygon((0..100).map{p("0",it.toString())}))
        assertNull(DeliveryZonePoint.parse("NaN","0"));assertNull(DeliveryZonePoint.parse("86","0"));assertNull(DeliveryZonePoint.parse("0","181"))
    }
}

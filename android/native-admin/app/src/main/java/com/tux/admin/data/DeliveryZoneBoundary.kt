package com.tux.admin.data

import java.math.BigDecimal
import kotlinx.serialization.json.*

/** Exact numeric geometry shared with the existing Admin SQL contract. */
data class DeliveryZonePoint private constructor(val latitude:BigDecimal,val longitude:BigDecimal) {
    companion object {
        fun parse(latitude:String,longitude:String):DeliveryZonePoint? {
            if(latitude.length>40||longitude.length>40)return null
            val lat=latitude.trim().toBigDecimalOrNull()?.stripTrailingZeros()?:return null
            val lng=longitude.trim().toBigDecimalOrNull()?.stripTrailingZeros()?:return null
            if(lat.abs()>BigDecimal(85)||lng.abs()>BigDecimal(180))return null
            // Avoid pathological exponents from hostile pasted input. Six or
            // more decimal places are sufficient at restaurant delivery scale.
            if(lat.scale() !in -3..64 || lng.scale() !in -3..64)return null
            return DeliveryZonePoint(lat,lng)
        }
        fun fromJson(value:JsonElement):DeliveryZonePoint? {
            val row=value as? JsonObject?:return null
            if(row.keys!=setOf("latitude","longitude"))return null
            val lat=(row["latitude"] as? JsonPrimitive)?.takeUnless{it.isString}?:return null
            val lng=(row["longitude"] as? JsonPrimitive)?.takeUnless{it.isString}?:return null
            return parse(lat.content,lng.content)
        }
    }
}

/** Reject duplicate points, zero-area polygons, wraparound and edge crossings. */
fun validDeliveryPolygon(points:List<DeliveryZonePoint>):Boolean {
    if(points.size !in 3..100||points.toSet().size!=points.size)return false
    if(points.maxOf{it.longitude}-points.minOf{it.longitude}>=BigDecimal(180))return false
    fun orientation(a:DeliveryZonePoint,b:DeliveryZonePoint,c:DeliveryZonePoint)=
        (b.longitude-a.longitude)*(c.latitude-a.latitude)-(b.latitude-a.latitude)*(c.longitude-a.longitude)
    var area=BigDecimal.ZERO
    for(i in points.indices){
        val a=points[i];val b=points[(i+1)%points.size]
        area+=a.longitude*b.latitude-a.latitude*b.longitude
        for(j in i+2 until points.size){
            if(i==0&&j==points.lastIndex)continue
            val c=points[j];val d=points[(j+1)%points.size]
            if(maxOf(a.latitude,b.latitude)<minOf(c.latitude,d.latitude)||maxOf(c.latitude,d.latitude)<minOf(a.latitude,b.latitude)||
                maxOf(a.longitude,b.longitude)<minOf(c.longitude,d.longitude)||maxOf(c.longitude,d.longitude)<minOf(a.longitude,b.longitude))continue
            if(orientation(a,b,c).signum()*orientation(a,b,d).signum()<=0&&orientation(c,d,a).signum()*orientation(c,d,b).signum()<=0)return false
        }
    }
    return area.abs()>BigDecimal("0.000000000001")
}
fun deliveryPolygonJson(points:List<DeliveryZonePoint>):JsonObject=buildJsonObject{
    put("kind","POLYGON");put("points",JsonArray(points.map{p->buildJsonObject{put("latitude",JsonPrimitive(p.latitude));put("longitude",JsonPrimitive(p.longitude))}}))
}
fun deliveryPolygonPoints(value:JsonElement?):List<DeliveryZonePoint>? {
    val polygon=value as? JsonObject?:return null
    if(polygon.keys!=setOf("kind","points")||polygon.string("kind")!="POLYGON")return null
    val raw=polygon["points"] as? JsonArray?:return null
    if(raw.size !in 3..100)return null
    val points=raw.map{DeliveryZonePoint.fromJson(it)?:return null}
    return points.takeIf(::validDeliveryPolygon)
}

/** Insert an exact midpoint on the selected edge, including the closing edge. */
fun insertDeliveryPointAfter(points:List<DeliveryZonePoint>,index:Int):List<DeliveryZonePoint>? {
    if(points.size !in 2..99||index !in points.indices)return null
    val a=points[index];val b=points[(index+1)%points.size]
    val two=BigDecimal(2)
    val midpoint=DeliveryZonePoint.parse((a.latitude+b.latitude).divide(two).toPlainString(),(a.longitude+b.longitude).divide(two).toPlainString())?:return null
    if(midpoint in points)return null
    return points.take(index+1)+midpoint+points.drop(index+1)
}

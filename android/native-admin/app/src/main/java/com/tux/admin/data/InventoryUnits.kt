package com.tux.admin.data

import java.math.BigInteger

data class InventoryUnit(val label:String,val baseMicrosPerUnit:Long)
val restaurantBaseUnits=listOf("g","kg","ml","L","piece","half dozen","dozen","bottle","can","box","carton","bag","pack","packet","sack","roll","tray","jar","container","bucket","barrel","pouch","sachet","cup","sheet","paper pack","bundle","bunch","loaf","slice","portion","patty")
private data class StandardUnit(val label:String,val family:String,val scale:Long,val aliases:Set<String>)
private val standardUnits=listOf(
    StandardUnit("g","mass",1,setOf("g","gram","grams")),
    StandardUnit("kg","mass",1000,setOf("kg","kilogram","kilograms")),
    StandardUnit("ml","volume",1,setOf("ml","milliliter","milliliters","millilitre","millilitres")),
    StandardUnit("L","volume",1000,setOf("l","liter","liters","litre","litres")),
    StandardUnit("piece","count",1,setOf("piece","pieces","pc","pcs")),
    StandardUnit("half dozen","count",6,setOf("half dozen","half-dozen")),
    StandardUnit("dozen","count",12,setOf("dozen","dz"))
)
private fun standard(raw:String)=standardUnits.find{raw.trim().lowercase() in it.aliases}
private fun identity(raw:String)=standard(raw)?.label?.lowercase()?:raw.trim().lowercase()
private val million=BigInteger.valueOf(1000000)
private fun exact(value:BigInteger,divisor:BigInteger):Long?=runCatching{
    require(divisor>BigInteger.ZERO&&value.mod(divisor)==BigInteger.ZERO)
    (value/divisor).longValueExact().also{require(it in 0..9007199254740991L)}
}.getOrNull()
fun inventoryUnitFactor(base:String,input:String):Long?{
    if(base.isBlank()||input.isBlank())return null
    if(identity(base)==identity(input))return 1000000
    val b=standard(base)?:return null;val i=standard(input)?:return null
    if(b.family!=i.family)return null
    return exact(BigInteger.valueOf(i.scale)*million,BigInteger.valueOf(b.scale))
}
fun convertToBaseMicros(quantity:Long,factor:Long)=exact(BigInteger.valueOf(quantity)*BigInteger.valueOf(factor),million)
fun inventoryUnitChoices(base:String):List<InventoryUnit>{
    if(base.isBlank())return emptyList()
    val values=linkedMapOf(identity(base) to InventoryUnit(base,1000000))
    standardUnits.forEach{u->inventoryUnitFactor(base,u.label)?.let{values.putIfAbsent(identity(u.label),InventoryUnit(u.label,it))}}
    return values.values.toList()
}

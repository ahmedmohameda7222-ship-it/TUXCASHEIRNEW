package com.tux.admin.data

import kotlinx.serialization.json.JsonObject
import java.time.*
import java.math.BigInteger

data class PayrollEstimate(val start:String,val end:String,val workedMinutes:Long,val workedDays:Int,val estimatedMinor:Long?,val paidMinor:Long,val remainingMinor:Long?,val payday:String?)
private fun cairoDay(raw:String?):String?=raw?.let{runCatching{Instant.parse(it).atZone(ZoneId.of("Africa/Cairo")).toLocalDate().toString()}.getOrNull()}
private fun instantMillis(raw:String?)=raw?.let{runCatching{Instant.parse(it).toEpochMilli()}.getOrNull()}
private fun safeMinor(n:Long):BigInteger{require(n in 0..9007199254740991L);return BigInteger.valueOf(n)}
private fun safeLong(n:BigInteger):Long=n.longValueExact().also{require(it in 0..9007199254740991L)}
private fun mergeIntervals(intervals:List<Pair<Long,Long>>):List<Pair<Long,Long>> {
    val result=mutableListOf<Pair<Long,Long>>()
    intervals.sortedWith(compareBy<Pair<Long,Long>>{it.first}.thenBy{it.second}).forEach{v->
        val last=result.lastOrNull()
        if(last!=null&&v.first<=last.second)result[result.lastIndex]=last.first to maxOf(last.second,v.second)
        else result.add(v)
    }
    return result
}
fun estimatePayroll(employee:JsonObject,shopId:String,month:YearMonth):PayrollEstimate {
    val start=month.atDay(1).toString();val end=month.atEndOfMonth().toString()
    val rates=employee.rows("compensation").sortedWith(compareByDescending<JsonObject>{it.string("effectiveFrom")}.thenByDescending{it.long("version")?:0})
    fun rate(day:String)=rates.firstOrNull{(it.string("effectiveFrom")?:"9999")<=day}
    val monthRate=rate(end)
    var ambiguous=false
    val groups=linkedMapOf<String,Pair<String,MutableList<Pair<Long,Long>>>>()
    employee.rows("attendanceSummaries").forEach{r->
        if(r.string("shopId")!=shopId)return@forEach
        val s=instantMillis(r.string("actualStartsAt"))?:return@forEach
        val e=instantMillis(r.string("actualEndsAt"))?:return@forEach
        if(e-s<60000)return@forEach
        val date=cairoDay(r.string("businessDayStartedAt"))
        val id=r.string("businessDayId")
        if(date==null||id==null){if(cairoDay(r.string("actualStartsAt"))?.startsWith(month.toString())==true)ambiguous=true;return@forEach}
        if(date !in start..end)return@forEach
        val previous=groups[id]
        if(previous!=null&&previous.first!=date){ambiguous=true;return@forEach}
        groups.getOrPut(id){date to mutableListOf()}.second.add(s to e)
    }
    var numerator=BigInteger.ZERO;var days=0;var minutes=0L;var duration=0L
    val all=mutableListOf<Pair<Long,Long>>()
    groups.values.forEach{(date,intervals)->
        val merged=mergeIntervals(intervals);val ms=merged.sumOf{it.second-it.first}
        duration+=ms;all+=merged;val min=ms/60000
        if(min==0L)return@forEach
        days++;minutes+=min
        val effective=rate(date);val type=effective?.string("compensationType")
        if(type !in listOf("HOURLY","PER_SHIFT")||effective==null){ambiguous=true;return@forEach}
        numerator+=safeMinor(requireNotNull(effective.long("rateMinor")))*BigInteger.valueOf(if(type=="HOURLY")min else 60)
    }
    val unique=mergeIntervals(all).sumOf{it.second-it.first}
    if(unique<duration){ambiguous=true;minutes=unique/60000}
    if(monthRate==null||days==0&&monthRate.string("compensationType")=="MONTHLY")ambiguous=true
    val estimate=if(ambiguous)null else safeLong((numerator+BigInteger.valueOf(30))/BigInteger.valueOf(60))
    var paid=BigInteger.ZERO;var unallocated=false
    employee.rows("payments").filter{it.string("shopId")==shopId}.forEach { p->
        val s=p.string("payPeriodStart")?:return@forEach;val e=p.string("payPeriodEnd")?:return@forEach
        if(s==start&&e==end)paid+=safeMinor(requireNotNull(p.long("paidAmountMinor")))
        else if(s<=end&&e>=start)unallocated=true
    }
    val paidLong=safeLong(paid)
    val payday=monthRate?.long("paydayOfMonth")?.takeIf{it in 1..31}?.let{month.atDay(minOf(it.toInt(),month.lengthOfMonth())).toString()}
    return PayrollEstimate(start,end,minutes,days,estimate,paidLong,if(estimate==null||unallocated)null else (estimate-paidLong).coerceAtLeast(0),payday)
}

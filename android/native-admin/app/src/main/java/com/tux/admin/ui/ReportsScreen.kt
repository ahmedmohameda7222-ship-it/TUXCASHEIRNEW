package com.tux.admin.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.time.ZoneId
import java.time.DayOfWeek
import java.time.temporal.TemporalAdjusters

@OptIn(ExperimentalLayoutApi::class)
@Composable fun ReportsContent(repo:AdminRepository,configuration:JsonObject){
    val areas=linkedMapOf("sales" to "Sales","products" to "Products","profit" to "Profit & Costs","inventory-consumption" to "Inventory & Purchasing")
    var area by remember{mutableStateOf("sales")}
    val today=remember{LocalDate.now(ZoneId.of("Africa/Cairo"))}
    var period by remember{mutableStateOf("Today")}
    var from by remember{mutableStateOf(today.toString())}
    var to by remember{mutableStateOf(today.toString())}
    val reportKey=Triple(area,from,to)
    var result by remember(reportKey){mutableStateOf<JsonObject?>(null)}
    var error by remember(reportKey){mutableStateOf<String?>(null)}
    var loading by remember(reportKey){mutableStateOf(true)}
    var backgroundWarning by remember(reportKey){mutableStateOf<String?>(null)}
    val latestReportKey by rememberUpdatedState(reportKey)
    var exporting by remember{mutableStateOf(false)}
    var file by remember{mutableStateOf<ByteArray?>(null)}
    val scope=rememberCoroutineScope()
    val context=LocalContext.current
    val launcher=rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")){uri->
        val bytes=file;file=null
        if(uri!=null&&bytes!=null){scope.launch{try{withContext(Dispatchers.IO){
            context.contentResolver.openOutputStream(uri,"w")?.use{it.write(bytes)}?:error("Unable to save report")
        }}catch(e:Exception){error=readableError(e)}finally{exporting=false}}}else exporting=false
    }
    val valid=runCatching{java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(from),LocalDate.parse(to)) in 0..730}.getOrDefault(false)
    suspend fun refreshReport(background:Boolean):Boolean {
        if(!valid)return false
        if(!background){loading=true;error=null}
        try{
            val next=repo.report(reportKey.first,reportKey.second,reportKey.third)
            currentCoroutineContext().ensureActive()
            if(latestReportKey!=reportKey||background&&exporting)return false
            result=next;error=null;backgroundWarning=null
            return true
        }catch(e:CancellationException){throw e}catch(e:Exception){
            if(latestReportKey==reportKey){if(background&&result!=null)backgroundWarning="Could not refresh. Showing last updated report." else error=readableError(e)}
            return false
        }finally{if(latestReportKey==reportKey&&!background)loading=false}
    }
    LaunchedEffect(reportKey){if(valid)refreshReport(false)else loading=false}
    ForegroundAdminRefresh(repo,reportKey,Destination.REPORTS,enabled=valid,blocked={loading||exporting},refresh={refreshReport(true)})
    Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        FlowRow(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalArrangement=Arrangement.spacedBy(2.dp)){areas.entries.forEach{entry->
            FilterChip(selected=area==entry.key,onClick={area=entry.key},label={Text(entry.value)})
        }}
        PeriodPicker(period,listOf("Today","Week","Month","Year","Custom")){p->
                period=p
                if(p!="Custom"){
                    to=today.toString()
                    from=when(p){"Week"->today.with(TemporalAdjusters.previousOrSame(DayOfWeek.SUNDAY));"Month"->today.withDayOfMonth(1);"Year"->today.withDayOfYear(1);else->today}.toString()
                }
        }
        if(period=="Custom"){
            OutlinedTextField(from,{from=it.take(10)},label={Text("From (YYYY-MM-DD)")},singleLine=true,modifier=Modifier.fillMaxWidth())
            OutlinedTextField(to,{to=it.take(10)},label={Text("To (YYYY-MM-DD)")},singleLine=true,modifier=Modifier.fillMaxWidth())
        }
        if(!valid)Text("Choose a valid date range.",color=MaterialTheme.colorScheme.error)
        Text("$from  ·  $to",style=MaterialTheme.typography.bodySmall)
        if(loading)LoadingCards()
        error?.let{EmptyState("Report unavailable",it)}
        backgroundWarning?.let{Text(it,style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)}
        result?.let{r->
            val metrics=when(area){
                "sales"->listOf("Net sales" to "netSalesMinor","Paid orders" to "paidOrderCount","Total orders" to "totalOrderCount","Average order" to "averageOrderMinor")
                "products"->listOf("Revenue" to "revenueMinor","Units sold" to "unitsSold")
                "profit"->listOf("Net sales" to "netSalesMinor","Cost of goods" to "cogsMinor","Salaries paid" to "salariesPaidMinor","Other expenses" to "otherExpensesMinor","Operating profit" to "operatingProfitMinor")
                else->listOf("Consumed cost" to "consumedCostMinor","Purchase value" to "purchaseValueMinor","Waste cost" to "wasteCostMinor")
            }
            TuxCard{
                metrics.forEachIndexed{index,(label,key)->
                    if(index>0)HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
                    Row(Modifier.fillMaxWidth().padding(vertical=6.dp),horizontalArrangement=Arrangement.spacedBy(10.dp),verticalAlignment=androidx.compose.ui.Alignment.CenterVertically){
                        Text(label,Modifier.weight(1f),style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
                        Text(if(key.endsWith("Minor"))money(r.long(key))else r.long(key)?.toString()?:"—",style=MaterialTheme.typography.titleMedium)
                    }
                }
                if((r.long("missingCostCount")?:0)>0)Text("Some costs are unknown. Totals may be incomplete.",color=MaterialTheme.colorScheme.error)
            }
            if(area=="sales")listOf("daily" to "Daily","hourly" to "Hourly","fulfillment" to "Fulfilment","sources" to "Sources").forEach{(key,label)->
                TuxCard{Text(label,style=MaterialTheme.typography.titleLarge);r.rows(key).forEach{g->ListRow(g.string("label")?:"",g.long("paidOrderCount")?.let{"$it paid orders"},money(g.long("netSalesMinor")))}}
            }else if(area=="profit")r.rows("expenseBreakdown").forEach{ListRow(it.string("label")?:"Expense",amount=money(it.long("amountMinor")))}
            else r.rows("rows").forEach{row->
                ListRow(row.string("name")?:"",if(area=="products")"${row.long("unitsSold")?:0} sold" else "Used "+quantity(row.long("usedMicros"))+" "+(row.string("unit")?:""),money(row.long("revenueMinor")?:row.long("purchaseValueMinor")))
            }
            Button(enabled=!exporting,onClick={exporting=true;error=null;scope.launch{
                try{file=repo.api.reportPdf(area,from,to);launcher.launch("TUX-$area-$from-$to.pdf")}catch(e:Exception){error=readableError(e);exporting=false}
            }},modifier=Modifier.fillMaxWidth()){Text(if(exporting)"Preparing PDF…" else "Download PDF")}
        }
    }
}

/** Compact, accessible period picker; preserves every preset and the existing date calculation. */
@Composable fun PeriodPicker(selected:String,periods:List<String>,onSelect:(String)->Unit){
    var expanded by remember{mutableStateOf(false)}
    Box {
        OutlinedButton(onClick={expanded=true}){
            Text("Period: $selected")
            Icon(Icons.Default.ArrowDropDown,contentDescription=null)
        }
        DropdownMenu(expanded=expanded,onDismissRequest={expanded=false}){
            periods.forEach{period->
                DropdownMenuItem(text={Text(period)},onClick={expanded=false;onSelect(period)})
            }
        }
    }
}

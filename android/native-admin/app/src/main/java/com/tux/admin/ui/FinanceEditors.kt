package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.time.ZoneId
import java.math.BigInteger

@Composable fun FinanceEditor(repo:AdminRepository,mode:String,onClose:()->Unit,onSaved:()->Unit){
    var workspace by remember{mutableStateOf<JsonObject?>(null)};var days by remember{mutableStateOf<JsonObject?>(null)};var categories by remember{mutableStateOf<JsonObject?>(null)};var distributions by remember{mutableStateOf<JsonObject?>(null)}
    var error by remember{mutableStateOf<String?>(null)};var busy by remember{mutableStateOf(false)}
    var loading by remember{mutableStateOf(true)}
    var name by remember{mutableStateOf("")};var amount by remember{mutableStateOf("")};var account by remember{mutableStateOf("")};var category by remember{mutableStateOf("")}
    var kind by remember{mutableStateOf("method")};var accountType by remember{mutableStateOf("BANK")};var logic by remember{mutableStateOf("DIGITAL")}
    val ownerAmounts=remember{mutableStateMapOf<String,String>()}
    val scope=rememberCoroutineScope()
    LaunchedEffect(mode){try{
        workspace=repo.workspace(Destination.FINANCE).summary
        if(mode=="Expenses"){days=repo.financeView("days");categories=repo.financeView("categories")}
        if(mode=="Distributions")distributions=repo.financeView("distributions")
    }catch(e:Exception){error=readableError(e)}finally{loading=false}}
    val accounts=workspace?.rows("accounts").orEmpty().filter{it.bool("active")==true}.mapNotNull{it.string("id")?.let{id->id to (it.string("name")?:"Account")}}
    val day=days?.rows("days")?.find{it.string("status")=="OPEN"}
    val owners=distributions?.rows("owners").orEmpty()
    val rate=minorFromText(amount)
    val allocations=owners.map{it.string("employeeId") to (if(ownerAmounts[it.string("employeeId")].isNullOrBlank())0L else minorFromText(ownerAmounts[it.string("employeeId")].orEmpty()))}
    val sum=runCatching{allocations.fold(BigInteger.ZERO){a,p->a+BigInteger.valueOf(requireNotNull(p.second))}.longValueExact()}.getOrNull()
    val ready=!busy&&!loading&&workspace!=null&&when(mode){
        "Expenses"->name.isNotBlank()&&(rate?:0)>0&&day!=null&&account.isNotBlank()
        "Distributions"->account.isNotBlank()&&owners.isNotEmpty()&&sum!=null&&sum>0
        else->name.isNotBlank()&&(kind=="method"||amount.isBlank()||rate!=null)
    }
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text(when(mode){"Expenses"->"Record expense";"Distributions"->"Distribute profit";else->"Add payment method or account"})},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        if(loading)LoadingCards()else when(mode){
            "Expenses"->{
                if(day==null)Text("No open business day.",color=MaterialTheme.colorScheme.error)
                Input(name,"Description / reason",{name=it},!busy)
                Input(amount,"Amount (EGP)",{amount=it},!busy,true)
                SelectChoice("Paid from",accounts,account,{account=it},!busy)
                SelectChoice("Category (optional)",listOf("" to "No category")+categories?.rows("categories").orEmpty().mapNotNull{it.string("id")?.let{id->id to (it.string("name")?:"Category")}},category,{category=it},!busy)
            }
            "Distributions"->{
                SelectChoice("Source account",accounts,account,{account=it},!busy)
                owners.forEach{owner->val id=owner.string("employeeId").orEmpty();Input(ownerAmounts[id].orEmpty(),(owner.string("displayName")?:"Owner")+" (EGP)",{ownerAmounts[id]=it},!busy,true)}
                Text("Total  "+money(sum),style=MaterialTheme.typography.titleLarge)
            }
            else->{
                SelectChoice("Type",listOf("method" to "Payment method","account" to "Money account"),kind,{kind=it},!busy)
                Input(name,"Name",{name=it},!busy)
                if(kind=="method")SelectChoice("Payment type",listOf("CASH","CARD","DIGITAL","OTHER").map{it to humanize(it)},logic,{logic=it},!busy)
                SelectChoice("Account type",listOf("CASH","BANK","WALLET","PENDING_SETTLEMENT").map{it to humanize(it)},accountType,{accountType=it},!busy)
                if(kind=="method")SelectChoice("Settlement account",listOf("" to "Create linked account")+accounts,account,{account=it},!busy)
                else Input(amount,"Opening balance (optional)",{amount=it},!busy,true)
            }
        }
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=ready,onClick={busy=true;scope.launch{
        try{
            val type=when(mode){"Expenses"->"finance.expense.post";"Distributions"->"finance.distribution.record";else->if(kind=="method")"finance.payment-method.create" else "finance.account.create"}
            repo.api.command("/api/admin/finance",type,buildJsonObject{
                when(mode){
                    "Expenses"->{put("businessDayId",requireNotNull(day?.string("id")));put("amountMinor",requireNotNull(rate));put("description",name.trim());put("reason",name.trim());put("accountId",account);put("categoryId",category.takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull);put("receiptReference",JsonNull);put("expenseDate",LocalDate.now(ZoneId.of("Africa/Cairo")).toString())}
                    "Distributions"->{put("accountId",account);put("allocations",buildJsonArray{allocations.filter{(it.second?:0)>0}.forEach{(id,value)->add(buildJsonObject{put("employeeId",requireNotNull(id));put("amountMinor",requireNotNull(value))})}})}
                    else->if(kind=="method"){
                        put("displayName",name.trim());put("logicType",logic);put("accountType",accountType);put("financeAccountId",account.takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
                    }else{put("name",name.trim());put("accountType",accountType);put("scope","SHOP");put("openingBalanceMinor",rate?:0)}
                }
            });onSaved()
        }catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}
@Composable fun DayCloseCard(day:JsonObject,onOpen:(String)->Unit){
    val id=day.string("businessDayId")?:return
    val variance=day.long("cashVarianceMinor")
    TuxCard{
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
            Text(day.string("localDate")?:"Business day",style=MaterialTheme.typography.titleLarge)
            StatusPill(humanize(day.string("businessDayStatus")),day.string("businessDayStatus")=="OPEN")
        }
        MetricTile("Net sales",money(day.long("netSalesMinor"))){onOpen("day:"+id)}
        ListRow("Total orders",amount=day.long("orderCount")?.toString()?:"—",onClick={onOpen("day:"+id)})
        day.rows("paymentMethods").forEach{m->ListRow(m.string("label")?:"Payment",m.long("orderCount")?.let{"$it orders"},money(m.long("netMinor")),onClick=m.string("id")?.let{mid->{onOpen("day:$id:$mid")}})}
        ListRow("Cash expected",amount=money(day.long("cashExpectedMinor")))
        ListRow("Cash counted",amount=money(day.long("cashActualMinor")))
        Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
            Text("Variance")
            Text(money(variance),color=if(variance==null||variance==0L)MaterialTheme.colorScheme.onSurface else if(variance<0)MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
    }
}

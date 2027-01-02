package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.math.BigInteger
import java.util.UUID

private data class PurchaseDraftLine(val key:String=UUID.randomUUID().toString(),val itemId:String="",val unit:String="",val qty:String="",val price:String="",val totalPrice:String="",val totalBasis:Boolean=false)
private val purchaseScale=BigInteger.valueOf(1000000)
private fun roundPurchase(n:BigInteger,d:BigInteger)=(n+d/BigInteger.valueOf(2))/d
private fun checkedPurchase(n:BigInteger):Long=n.longValueExact().also{require(it in 0..9007199254740991L)}
internal fun purchasePrice(q:Long,unit:Long,exactTotal:Long?=null):Long?=runCatching {
    require(q in 1..9007199254740991L&&unit in 0..9007199254740991L)
    if(exactTotal!=null){require(exactTotal in 0..9007199254740991L);require(purchaseUnitQuote(q,exactTotal)==unit);exactTotal}
    else checkedPurchase(roundPurchase(BigInteger.valueOf(q)*BigInteger.valueOf(unit),purchaseScale))
}.getOrNull()
internal fun purchaseUnitQuote(q:Long,total:Long):Long?=runCatching{
    require(q in 1..9007199254740991L&&total in 0..9007199254740991L)
    checkedPurchase(roundPurchase(BigInteger.valueOf(total)*purchaseScale,BigInteger.valueOf(q)))
}.getOrNull()
internal fun purchaseTotal(lines:List<Pair<Long,Long>>): Long?=runCatching {
    checkedPurchase(lines.fold(BigInteger.ZERO){a,p->a+BigInteger.valueOf(requireNotNull(purchasePrice(p.first,p.second)))})
}.getOrNull()
private data class PurchasePrice(val quantity:Long,val unitPrice:Long,val total:Long,val exactTotal:Long?)
private fun resolvePurchasePrice(line:PurchaseDraftLine):PurchasePrice? {
    val q=microsFromText(line.qty)?.takeIf{it>0}?:return null
    val entered=minorFromText(if(line.totalBasis)line.totalPrice else line.price)?:return null
    val unit=if(line.totalBasis)purchaseUnitQuote(q,entered)?:return null else entered
    val total=purchasePrice(q,unit,if(line.totalBasis)entered else null)?:return null
    return PurchasePrice(q,unit,total,if(line.totalBasis)entered else null)
}
private fun moneyInput(minor:Long)=java.math.BigDecimal.valueOf(minor,2).toPlainString()

@Composable internal fun SelectChoice(label:String,values:List<Pair<String,String>>,selected:String,onSelect:(String)->Unit,enabled:Boolean=true){
    var open by remember{mutableStateOf(false)}
    Box(Modifier.fillMaxWidth()){
        OutlinedButton(onClick={open=true},enabled=enabled,modifier=Modifier.fillMaxWidth()){Text(values.find{it.first==selected}?.second?:label)}
        DropdownMenu(expanded=open,onDismissRequest={open=false},modifier=Modifier.heightIn(max=300.dp)){
            values.forEach{(id,name)->DropdownMenuItem(text={Text(name)},onClick={onSelect(id);open=false})}
        }
    }
}

@Composable fun PurchaseEditor(repo:AdminRepository,workspace:JsonObject,onClose:()->Unit,onSaved:()->Unit){
    val owner=requireNotNull(repo.api.session).isOwner
    val items=workspace.rows("inventoryItems")
    val suppliers=workspace.rows("suppliers").filter{it.bool("active")==true}
    var lines by remember{mutableStateOf(listOf(PurchaseDraftLine()))}
    var supplier by remember{mutableStateOf("")};var note by remember{mutableStateOf("")}
    var mode by remember{mutableStateOf("full")};var amount by remember{mutableStateOf("")};var source by remember{mutableStateOf("")}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    val values=lines.map{resolvePurchasePrice(it)}
    val total=runCatching{checkedPurchase(values.fold(BigInteger.ZERO){a,p->a+BigInteger.valueOf(requireNotNull(p).total)})}.getOrNull()
    val paid=when(mode){"full"->total;"unpaid"->0;else->minorFromText(amount)}
    val valid=total!=null&&paid!=null&&paid in 0..total&&
        (paid==total||(owner&&supplier.isNotEmpty()))&&(paid==0L||source.isNotEmpty())&&
        lines.map{it.itemId}.distinct().size==lines.size&&lines.all{l->
            val unit=items.find{it.string("id")==l.itemId}?.rows("purchaseUnits")?.find{it.string("label")==l.unit}
            val conversion=unit?.long("baseMicrosPerPurchaseUnit")
            val quantity=microsFromText(l.qty)
            conversion!=null&&quantity!=null&&(BigInteger.valueOf(conversion)*BigInteger.valueOf(quantity)).mod(BigInteger.valueOf(1000000))==BigInteger.ZERO
        }
    fun set(line:PurchaseDraftLine){lines=lines.map{if(it.key==line.key)line else it}}
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("Record purchase")},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        SelectChoice("Supplier",listOf("" to "No supplier")+suppliers.mapNotNull{val id=it.string("id");if(id!=null)id to (it.string("name")?:"Supplier")else null},supplier,{supplier=it},!busy)
        lines.forEachIndexed{index,line->key(line.key){
            Text("Item ${index+1}",style=MaterialTheme.typography.titleMedium)
            SelectChoice("Select inventory item",items.mapNotNull{it.string("id")?.let{id->id to (it.string("name")?:"Item")}},line.itemId,{id->
                set(line.copy(itemId=id,unit=items.find{it.string("id")==id}?.rows("purchaseUnits")?.firstOrNull()?.string("label").orEmpty()))
            },!busy)
            SelectChoice("Select unit",items.find{it.string("id")==line.itemId}?.rows("purchaseUnits").orEmpty().mapNotNull{it.string("label")?.let{u->u to u}},line.unit,{set(line.copy(unit=it))},!busy)
            Input(line.qty,"Quantity",{set(line.copy(qty=it))},!busy,true)
            Input(if(line.totalBasis)values[index]?.let{moneyInput(it.unitPrice)}.orEmpty() else line.price,"Unit price (EGP)",{set(line.copy(price=it,totalPrice="",totalBasis=false))},!busy,true)
            Input(if(line.totalBasis)line.totalPrice else values[index]?.let{moneyInput(it.total)}.orEmpty(),"Total cost (EGP)",{set(line.copy(price="",totalPrice=it,totalBasis=true))},!busy,true)
            if(lines.size>1)TextButton(onClick={lines=lines.filter{it.key!=line.key}},enabled=!busy){Text("Remove item")}
        }}
        OutlinedButton(onClick={lines=lines+PurchaseDraftLine()},enabled=!busy&&lines.size<100){Text("Add another item")}
        Text("Total  "+money(total),style=MaterialTheme.typography.titleLarge)
        if(owner)SelectChoice("Payment status",listOf("full" to "Paid","partial" to "Partially paid","unpaid" to "On credit"),mode,{mode=it},!busy)
        if(mode=="partial")Input(amount,"Paid amount (EGP)",{amount=it},!busy,true)
        if(paid!=null&&paid>0)SelectChoice("Paid from",listOf("CASH" to "Cash","OTHER" to "Other account"),source,{source=it},!busy)
        Input(note,"Note (optional)",{note=it},!busy)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=valid&&!busy,onClick={
        busy=true;scope.launch{
            try{repo.api.command("/api/admin/purchasing","purchase.create",buildJsonObject{
                put("supplierId",supplier.takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
                put("note",note.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
                put("lines",buildJsonArray{lines.forEach{l->add(buildJsonObject{
                    val price=requireNotNull(resolvePurchasePrice(l));put("inventoryItemId",l.itemId);put("purchaseUnitLabel",l.unit);put("quantityMicros",price.quantity);put("unitCostMinor",price.unitPrice);price.exactTotal?.let{put("totalCostMinor",it)}
                })}})
                put("paidAmountMinor",requireNotNull(paid));put("paidFrom",if(paid>0)JsonPrimitive(source)else JsonNull)
            });onSaved()}catch(e:Exception){error=readableError(e)}finally{busy=false}
        }
    }){Text(if(busy)"Recording…" else "Record purchase")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}
@Composable fun SupplierEditor(repo:AdminRepository,supplier:JsonObject?,onClose:()->Unit,onSaved:()->Unit){
    var name by remember{mutableStateOf(supplier?.string("name")?:"")};var contact by remember{mutableStateOf(supplier?.string("contactName")?:"")};var phone by remember{mutableStateOf(supplier?.string("phone")?:"")};var email by remember{mutableStateOf(supplier?.string("email")?:"")}
    var error by remember{mutableStateOf<String?>(null)};var busy by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text(if(supplier==null)"New contact" else "Edit contact")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        Input(name,"Store / supplier",{name=it},!busy);Input(contact,"Contact name",{contact=it},!busy);Input(phone,"Phone",{phone=it},!busy);Input(email,"Email (optional)",{email=it},!busy)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&name.isNotBlank(),onClick={busy=true;scope.launch{
        try{
            val values=buildJsonObject{put("name",name.trim());put("contactName",contact.trim().takeIf{it.isNotEmpty()}?.let(::JsonPrimitive)?:JsonNull);put("phone",phone.trim().takeIf{it.isNotEmpty()}?.let(::JsonPrimitive)?:JsonNull);put("email",email.trim().takeIf{it.isNotEmpty()}?.let(::JsonPrimitive)?:JsonNull)}
            repo.api.command("/api/admin/purchasing",if(supplier==null)"supplier.create" else "supplier.update",if(supplier==null)values else buildJsonObject{put("supplierId",requireNotNull(supplier.string("id")));put("expectedVersion",requireNotNull(supplier.long("version")));put("payload",values)})
            onSaved()
        }catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

internal fun purchaseReturnPreview(purchase:JsonObject,quantities:Map<String,Long>):Pair<Long,Long>?=runCatching{
    require(purchase.string("status")=="RECORDED"&&purchase.bool("legacy")!=true&&purchase.long("paidMinor")!=null&&quantities.isNotEmpty())
    val owed=requireNotNull(purchase.long("outstandingMinor"))
    val million=BigInteger.valueOf(1000000)

    var returned=BigInteger.ZERO
    quantities.forEach{(id,q)->
        val l=purchase.rows("lines").single{it.string("id")==id}
        val prev=l.long("returnedQuantityMicros")?:0
        val cost=requireNotNull(l.long("unitCostMinor"));val conversion=requireNotNull(l.long("baseMicrosPerPurchaseUnit"))
        require(q>0&&q<=requireNotNull(l.long("quantityMicros"))-prev)
        require((BigInteger.valueOf(q)*BigInteger.valueOf(conversion)).mod(million)==BigInteger.ZERO)
        val originalQty=requireNotNull(l.long("quantityMicros"))
        val legacyTotal=roundPurchase(BigInteger.valueOf(originalQty)*BigInteger.valueOf(cost),million)
        // Older cached purchase lines did not always expose their total. Only an absent
        // key is legacy; malformed or null authoritative totals must not enable an estimate.
        val originalTotal=if(l.containsKey("totalMinor"))BigInteger.valueOf(requireNotNull(l.long("totalMinor")))else legacyTotal
        checkedPurchase(originalTotal)
        val historical=legacyTotal==originalTotal
        fun rounded(qty:Long)=if(historical)roundPurchase(BigInteger.valueOf(qty)*BigInteger.valueOf(cost),million)else roundPurchase(BigInteger.valueOf(qty)*originalTotal,BigInteger.valueOf(originalQty))
        returned+=rounded(prev+q)-rounded(prev)
    }
    val total=returned.longValueExact();require(total in 0..9007199254740991L)
    total to (total-owed).coerceAtLeast(0)
}.getOrNull()

@Composable fun PurchaseAction(repo:AdminRepository,purchase:JsonObject,action:String,onClose:()->Unit,onSaved:()->Unit){
    var reason by remember{mutableStateOf("")};var amount by remember{mutableStateOf("")};var source by remember{mutableStateOf("")}
    val quantities=remember{mutableStateMapOf<String,String>()}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    val paid=minorFromText(amount)
    val raw=quantities.filterValues{it.isNotBlank()}
    val picked=raw.mapNotNull{(id,value)->microsFromText(value)?.let{id to it}}.toMap()
    val preview=if(picked.size==raw.size)purchaseReturnPreview(purchase,picked)else null
    val enabled=!busy&&when(action){
        "pay"->paid!=null&&paid>0&&paid<=(purchase.long("outstandingMinor")?:0)&&source.isNotBlank()
        "return"->preview!=null&&(preview.second==0L||source.isNotBlank())&&reason.isNotBlank()
        else->reason.isNotBlank()
    }
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text(when(action){"pay"->"Pay supplier";"return"->"Return items";else->"Cancel purchase"})},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        when(action){
            "pay"->{Text("Outstanding  "+money(purchase.long("outstandingMinor")));Input(amount,"Payment amount (EGP)",{amount=it},!busy,true)}
            "return"->{
                purchase.rows("lines").forEach{line->
                    val id=line.string("id")?:return@forEach
                    val remaining=(line.long("quantityMicros")?:0)-(line.long("returnedQuantityMicros")?:0)
                    if(remaining>0)Input(quantities[id].orEmpty(),(line.string("itemName")?:"Item")+" · "+quantity(remaining)+" "+(line.string("purchaseUnitLabel")?:""),{quantities[id]=it},!busy,true)
                }
                preview?.let{Text("Return value: "+money(it.first));Text("Refund received: "+money(it.second))}
            }
            else->Text("This reverses eligible stock and financial effects. The cancelled purchase stays in history.")
        }
        if(action!="pay")Input(reason,"Reason",{reason=it},!busy)
        if(action=="pay"||action=="return"&&(preview?.second?:0)>0)SelectChoice(if(action=="pay")"Paid from" else "Refund received in",listOf("CASH" to "Cash","OTHER" to "Other"),source,{source=it},!busy)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=enabled,onClick={busy=true;scope.launch{
        try{
            repo.api.command("/api/admin/purchasing","purchase.$action",buildJsonObject{
                put("purchaseId",requireNotNull(purchase.string("id")))
                when(action){
                    "pay"->{put("amountMinor",requireNotNull(paid));put("paidFrom",source)}
                    "return"->{put("reason",reason.trim());put("refundFrom",if(requireNotNull(preview).second>0)JsonPrimitive(source)else JsonNull);put("lines",buildJsonArray{picked.forEach{(id,q)->add(buildJsonObject{put("lineId",id);put("quantityMicros",q)})}})}
                    else->put("reason",reason.trim())
                }
            });onSaved()
        }catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else if(action=="cancel")"Cancel purchase" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Close")}})
}

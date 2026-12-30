package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

@Composable private fun PinInput(pin:String, label:String, enabled:Boolean,change:(String)->Unit){
    OutlinedTextField(pin,{change(it.filter(Char::isDigit).take(12))},label={Text(label)},singleLine=true,enabled=enabled,
        keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.NumberPassword),visualTransformation=PasswordVisualTransformation(),modifier=Modifier.fillMaxWidth())
}
@Composable fun StaffEditor(repo:AdminRepository,employee:JsonObject?,createOwner:Boolean,onClose:()->Unit,onSaved:()->Unit,resumeSetup:Boolean=false){
    val api=repo.api
    var name by remember{mutableStateOf(employee?.string("displayName")?:"")}
    var phone by remember{mutableStateOf(employee?.string("phone")?:"")}
    var pin by remember{mutableStateOf("")};var repeat by remember{mutableStateOf("")}
    val currentComp=employee?.rows("compensation")?.maxByOrNull{it.string("effectiveFrom").orEmpty()}
    var rate by remember{mutableStateOf(currentComp?.long("rateMinor")?.let{java.math.BigDecimal.valueOf(it,2).toPlainString()}?:"")};var payDay by remember{mutableStateOf(currentComp?.long("paydayOfMonth")?.toString()?:"")};var payType by remember{mutableStateOf(currentComp?.string("compensationType")?:"HOURLY")}
    var pendingId by rememberSaveable{mutableStateOf<String?>(if(resumeSetup)employee?.string("id") else if(!createOwner&&employee==null)api.pendingEmployee() else null)}
    var restoring by remember{mutableStateOf(pendingId!=null&&employee==null)}
    var credentialId by remember{mutableStateOf(UUID.randomUUID().toString())}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    LaunchedEffect(Unit){
        if(restoring)try{
            val item=requireNotNull(repo.detail(Destination.STAFF,requireNotNull(pendingId)).obj("employee"))
            require(item.string("id")==pendingId&&item.string("role")!="OWNER"){"Pending employee scope mismatch"}
            name=item.string("displayName").orEmpty();phone=item.string("phone").orEmpty()
            item.rows("compensation").maxByOrNull{it.string("effectiveFrom").orEmpty()}?.let{c->
                rate=c.long("rateMinor")?.let{java.math.BigDecimal.valueOf(it,2).toPlainString()}?:""
                payDay=c.long("paydayOfMonth")?.toString()?:"";payType=c.string("compensationType")?:"HOURLY"
            }
        }catch(e:Exception){error=readableError(e)}finally{restoring=false}
    }
    val rateMinor=minorFromText(rate);val day=payDay.toIntOrNull()
    val valid=!restoring&&name.isNotBlank()&&((employee!=null&&!resumeSetup)||pin.length in 4..12&&pin==repeat&&
        (createOwner||(rateMinor?:0)>0&&day!=null&&day in 1..31))
    AlertDialog(onDismissRequest={if(!busy&&pendingId==null)onClose()},title={Text(if(createOwner)"Add owner" else if(pendingId!=null)"Finish employee setup" else if(employee!=null)"Edit employee" else "Add employee")},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        if(restoring)LinearProgressIndicator(Modifier.fillMaxWidth())
        Input(name,"Name",{name=it;credentialId=UUID.randomUUID().toString()},!busy&&pendingId==null)
        if(!createOwner)Input(phone,"Phone (optional)",{phone=it},!busy&&pendingId==null)
        if(employee==null||resumeSetup){
            PinInput(pin,"PIN",!busy){pin=it;credentialId=UUID.randomUUID().toString()}
            PinInput(repeat,"Confirm PIN",!busy){repeat=it}
            if(!createOwner){
                SelectChoice("Pay type",listOf("HOURLY" to "Hourly","PER_SHIFT" to "Per shift"),payType,{payType=it},!busy)
                Input(rate,"Rate (EGP)",{rate=it},!busy,true)
                Input(payDay,"Monthly payday (1–31)",{payDay=it.filter(Char::isDigit).take(2)},!busy)
            }
        }
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
        if(pendingId!=null)Text("Employee record already created. Retrying completes the same employee, not a new account.",style=MaterialTheme.typography.bodySmall)
    }},confirmButton={TextButton(enabled=valid&&!busy,onClick={
        busy=true;scope.launch{
            try{
                if(createOwner){
                    api.staffCredential("owner.create",buildJsonObject{put("displayName",name.trim());put("newPin",pin)},credentialId)
                }else if(employee!=null&&!resumeSetup){
                    api.command("/api/admin/staff","employee.update",buildJsonObject{
                        put("employeeId",requireNotNull(employee.string("id")));put("expectedVersion",requireNotNull(employee.long("profileVersion")))
                        put("displayName",name.trim());put("phone",phone.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
                        put("hireDate",employee["hireDate"]?:JsonNull);put("notes",employee["notes"]?:JsonNull)
                    })
                }else{
                    val id=pendingId?:requireNotNull(api.command("/api/admin/staff","employee.create",buildJsonObject{
                        put("displayName",name.trim());put("phone",phone.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
                        put("hireDate",JsonNull);put("notes",JsonNull);put("role","STAFF")
                    },beforeComplete={result->api.rememberPendingEmployee(requireNotNull(result.string("employeeId")))}).string("employeeId")).also{pendingId=it}
                    suspend fun load():JsonObject=requireNotNull(repo.detail(Destination.STAFF,id).obj("employee"))
                    var current=load()
                    val shop=requireNotNull(api.session).shopId
                    if(current.rows("compensation").none{it.long("rateMinor")==rateMinor&&it.string("compensationType")==payType&&it.long("paydayOfMonth")==day?.toLong()}){
                        api.command("/api/admin/staff","compensation.set",buildJsonObject{
                            put("employeeId",id);put("compensationType",payType);put("rateMinor",requireNotNull(rateMinor));put("effectiveFrom",LocalDate.now(ZoneId.of("Africa/Cairo")).toString());put("paydayOfMonth",requireNotNull(day))
                        })
                    }
                    if(current.bool("pinConfigured")!=true)api.staffCredential("employee.pin",buildJsonObject{put("employeeId",id);put("newPin",pin)},credentialId)
                    current=load()
                    require(current.bool("active")==true&&current.bool("pinConfigured")==true&&current.string("role")!="OWNER"){"Employee access is not ready"}
                    fun linked(c:JsonObject)=c.rows("operationsIdentities").find{it.string("shopId")==shop}
                    if(linked(current)?.string("kind")=="SETUP_REQUIRED"){
                        api.command("/api/admin/staff","employee.provision-worker",buildJsonObject{put("employeeId",id)})
                        current=load()
                    }
                    require(linked(current)?.string("kind")=="LINKED"&&linked(current)?.bool("workerActive")==true){"Operation access not confirmed"}
                    api.completePendingEmployee(id)
                }
                pin="";repeat="";onSaved()
            }catch(e:Exception){error=readableError(e)}finally{busy=false}
        }
    }){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text(if(pendingId==null)"Cancel" else "Finish later")}})
}
@Composable fun EmployeePinEditor(repo:AdminRepository,employee:JsonObject,onClose:()->Unit,onSaved:()->Unit){
    var pin by remember{mutableStateOf("")};var confirm by remember{mutableStateOf("")};var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    var commandId by remember{mutableStateOf(UUID.randomUUID().toString())}
    val scope=rememberCoroutineScope()
    require(employee.string("role")!="OWNER")
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("Reset employee PIN")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        PinInput(pin,"New PIN",!busy){pin=it;commandId=UUID.randomUUID().toString()}
        PinInput(confirm,"Confirm PIN",!busy){confirm=it};error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&pin.length in 4..12&&pin==confirm,onClick={busy=true;scope.launch{
        try{repo.api.staffCredential("employee.pin",buildJsonObject{put("employeeId",requireNotNull(employee.string("id")));put("newPin",pin)},commandId);onSaved()}catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

@Composable fun StaffPayroll(repo:AdminRepository,employee:JsonObject,onSaved:()->Unit,onEditingChange:(Boolean)->Unit={}){
    val session=requireNotNull(repo.api.session)
    var month by remember{mutableStateOf(java.time.YearMonth.now(ZoneId.of("Africa/Cairo")).toString())}
    var action by remember{mutableStateOf<String?>(null)}
    val estimate=runCatching{estimatePayroll(employee,session.shopId,java.time.YearMonth.parse(month))}.getOrNull()
    TuxCard{
        Text("Payroll",style=MaterialTheme.typography.titleLarge)
        Input(month,"Month (YYYY-MM)",{month=it.take(7)},true)
        if(estimate==null)Text("Choose a valid month.",color=MaterialTheme.colorScheme.error)
        else{
            ListRow("Estimated pay",amount=money(estimate.estimatedMinor))
            ListRow("Paid",amount=money(estimate.paidMinor))
            ListRow("Remaining",amount=money(estimate.remainingMinor))
            Text("${estimate.workedDays} worked days · ${estimate.workedMinutes/60}h ${estimate.workedMinutes%60}m")
            estimate.payday?.let{Text("Payday: $it")}
            if(estimate.estimatedMinor==null)Text("Pay estimate unavailable. Review attendance and rate.")
            if(session.permits("staff.payments"))OutlinedButton(onClick={action="pay";onEditingChange(true)}){Text("Record payment")}
        }
        if(session.permits("staff.manage"))OutlinedButton(onClick={action="rate";onEditingChange(true)}){Text("Edit pay rate")}
    }
    if(action!=null)PayrollEditor(repo,employee,estimate,action!!,{action=null;onEditingChange(false)},{action=null;onEditingChange(false);onSaved()})
}

@Composable fun PayrollEditor(repo:AdminRepository,employee:JsonObject,estimate:PayrollEstimate?,action:String,onClose:()->Unit,onSaved:()->Unit){
    val comp=employee.rows("compensation").maxByOrNull{it.string("effectiveFrom").orEmpty()}
    var amount by remember{mutableStateOf(if(action=="rate")comp?.long("rateMinor")?.let{java.math.BigDecimal.valueOf(it,2).toPlainString()}?:"" else "")}
    var type by remember{mutableStateOf(comp?.string("compensationType")?.takeIf{it in listOf("HOURLY","PER_SHIFT")}?:"HOURLY")}
    var payday by remember{mutableStateOf(comp?.long("paydayOfMonth")?.toString()?:"")}
    var date by remember{mutableStateOf(LocalDate.now(ZoneId.of("Africa/Cairo")).toString())}
    var account by remember{mutableStateOf("")}
    var accounts by remember{mutableStateOf<List<Pair<String,String>>>(emptyList())}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    LaunchedEffect(action){if(action=="pay")try{
        accounts=repo.workspace(Destination.STAFF).summary.rows("financeAccounts").mapNotNull{it.string("id")?.let{id->id to (it.string("name")?:"Account")}}
    }catch(e:Exception){error=readableError(e)}}
    val minor=minorFromText(amount)
    val valid=!busy&&(minor?:0)>0&&if(action=="pay")estimate!=null&&account.isNotBlank()&&runCatching{LocalDate.parse(date);true}.getOrDefault(false) else payday.toIntOrNull() in 1..31
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text(if(action=="pay")"Record salary payment" else "Edit pay rate")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        if(action=="rate"){
            SelectChoice("Pay type",listOf("HOURLY" to "Hourly","PER_SHIFT" to "Per shift"),type,{type=it},!busy)
            Input(payday,"Monthly payday",{payday=it.filter(Char::isDigit).take(2)},!busy)
        }else{
            Text((estimate?.start?:"")+" – "+(estimate?.end?:""))
            SelectChoice("Paid from",accounts,account,{account=it},!busy)
            Input(date,"Payment date (YYYY-MM-DD)",{date=it.take(10)},!busy)
        }
        Input(amount,if(action=="rate")"Rate (EGP)" else "Paid amount (EGP)",{amount=it},!busy,true)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=valid,onClick={busy=true;scope.launch{
        try{
            repo.api.command("/api/admin/staff",if(action=="rate")"compensation.set" else "payment.record",buildJsonObject{
                put("employeeId",requireNotNull(employee.string("id")))
                if(action=="rate"){
                    put("compensationType",type);put("rateMinor",requireNotNull(minor));put("effectiveFrom",LocalDate.now(ZoneId.of("Africa/Cairo")).toString());put("paydayOfMonth",requireNotNull(payday.toIntOrNull()))
                }else{
                    val e=requireNotNull(estimate);put("payPeriodStart",e.start);put("payPeriodEnd",e.end);put("expectedAmountMinor",e.estimatedMinor?:requireNotNull(minor));put("paidAmountMinor",requireNotNull(minor));put("financeAccountId",account);put("paymentDate",date);put("note",JsonNull);put("reference",JsonNull)
                }
            });onSaved()
        }catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

@Composable fun StaffAccessAction(repo:AdminRepository,employee:JsonObject,removeOwner:Boolean,onClose:()->Unit,onSaved:()->Unit){
    val active=employee.bool("active")==true
    var error by remember{mutableStateOf<String?>(null)};var busy by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    val verb=if(removeOwner)"Remove owner access" else if(active)"Suspend employee" else "Reactivate employee"
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("$verb?")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        Text(employee.string("displayName")?:"Employee")
        Text(if(removeOwner)"Past activity is retained. The final owner and your own owner account cannot be removed here." else "This changes Operations access without rewriting past attendance or orders.")
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy,onClick={busy=true;scope.launch{
        try{repo.api.command("/api/admin/staff",if(removeOwner)"owner.remove" else if(active)"employee.suspend" else "employee.reactivate",buildJsonObject{
            put("employeeId",requireNotNull(employee.string(if(removeOwner)"employeeId" else "id")));put("expectedVersion",requireNotNull(employee.long("profileVersion")))
        });onSaved()}catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else verb,color=if(active)MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

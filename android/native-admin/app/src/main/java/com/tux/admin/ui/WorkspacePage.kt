package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.*

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WorkspacePage(repo:AdminRepository,destination:Destination,tab:String?,onTab:(String)->Unit,
    onDetail:(String)->Unit,onNavigate:(Destination,String?)->Unit) {
    var query by rememberSaveable(destination){mutableStateOf("")}
    var searchTerm by remember{mutableStateOf("")}
    var stateFilter by rememberSaveable{mutableStateOf<String?>(null)}
    val today=remember{java.time.LocalDate.now(java.time.ZoneId.of("Africa/Cairo"))}
    var orderPeriod by rememberSaveable{mutableStateOf("Today")}
    var orderFrom by rememberSaveable{mutableStateOf(today.toString())}
    var orderTo by rememberSaveable{mutableStateOf(today.toString())}
    val orderValid=orderPeriod=="All"||runCatching{!java.time.LocalDate.parse(orderTo).isBefore(java.time.LocalDate.parse(orderFrom))}.getOrDefault(false)
    var financePeriod by rememberSaveable{mutableStateOf("Week")}
    var financeFrom by rememberSaveable{mutableStateOf(today.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.SUNDAY)).toString())}
    var financeTo by rememberSaveable{mutableStateOf(today.toString())}
    val financeRangeValid=runCatching{java.time.temporal.ChronoUnit.DAYS.between(java.time.LocalDate.parse(financeFrom),java.time.LocalDate.parse(financeTo)) in 0..730}.getOrDefault(false)
    var reload by remember{mutableIntStateOf(0)}
    var zoneEditor by remember{mutableStateOf<JsonObject?>(null)}
    var restaurantEditor by remember{mutableStateOf(false)}
    var financeEditor by remember{mutableStateOf(false)}
    var newStaff by remember{mutableStateOf(false)}
    var removeOwner by remember{mutableStateOf<JsonObject?>(null)}
    var newPurchase by remember{mutableStateOf(false)}
    var newSupplier by remember{mutableStateOf(false)}
    var supplierEditor by remember{mutableStateOf<JsonObject?>(null)}
    var newInventory by remember{mutableStateOf(false)}
    var catalogEditor by remember{mutableStateOf<JsonObject?>(null)}
    var newCatalog by remember{mutableStateOf(false)}
    var modifierBundle by remember{mutableStateOf<JsonObject?>(null)}
    var selectedModifier by remember{mutableStateOf<JsonObject?>(null)}
    var createModifier by remember{mutableStateOf(false)}
    var editCategory by remember{mutableStateOf(false)}
    var newZone by remember{mutableStateOf(false)}
    var chosenCategory by rememberSaveable{mutableStateOf<String?>(null)}
    val session=requireNotNull(repo.api.session)
    val scope=rememberCoroutineScope()
    val hasSearch=destination in listOf(Destination.ORDERS,Destination.CATALOG,Destination.INVENTORY,Destination.CUSTOMERS,Destination.STAFF,Destination.PURCHASING,Destination.DELIVERY)
    LaunchedEffect(query){delay(280);searchTerm=query}
    val fromArg=if(destination==Destination.ORDERS){if(orderPeriod=="All")null else orderFrom}else financeFrom
    val toArg=if(destination==Destination.ORDERS){if(orderPeriod=="All")null else orderTo}else financeTo
    // Key results and interaction states by the exact read identity. A late page from an
    // old filter cannot mutate the next filter's state, even if its transport ignores cancel.
    val readKey=listOf(destination,tab,searchTerm,stateFilter,fromArg,toArg)
    var data by remember(readKey){mutableStateOf<Workspace?>(null)}
    var error by remember(readKey){mutableStateOf<String?>(null)}
    var loading by remember(readKey){mutableStateOf(true)}
    var moreBusy by remember(readKey){mutableStateOf(false)}
    var refreshing by remember(readKey){mutableStateOf(false)}
    var backgroundWarning by remember(readKey){mutableStateOf<String?>(null)}
    var pagesLoaded by remember(readKey){mutableIntStateOf(1)}
    var snapshotRefreshVersion by remember(readKey){mutableIntStateOf(0)}
    var kpis by remember(readKey){mutableStateOf<JsonObject?>(null)}
    val generation=remember(readKey){WorkspaceReadGeneration()}
    var pageJob by remember{mutableStateOf<Job?>(null)}
    val latestReadKey by rememberUpdatedState(readKey)
    val validRange=!(destination==Destination.ORDERS&&!orderValid || destination==Destination.FINANCE&&tab in listOf("Daily Close","Expenses")&&!financeRangeValid)
    fun editing()=zoneEditor!=null||restaurantEditor||financeEditor||newStaff||removeOwner!=null||newPurchase||newSupplier||supplierEditor!=null||newInventory||catalogEditor!=null||newCatalog||selectedModifier!=null||createModifier||newZone
    fun current(ticket:Long,startedReload:Int)=generation.accepts(ticket)&&reload==startedReload&&latestReadKey==readKey
    suspend fun refreshWorkspace(background:Boolean):Boolean {
        if(!validRange || (background&&(editing()||query!=searchTerm||loading||moreBusy||refreshing)))return false
        val startedReload=reload
        val ticket=generation.begin()
        if(background)refreshing=true else { loading=true;error=null;moreBusy=false;refreshing=false }
        try{
            val desiredPages=if(background) minOf(pagesLoaded,10) else 1
            var snapshot=repo.workspace(destination,searchTerm,status=stateFilter,tab=tab,from=fromArg,to=toArg)
            var actualPages=1
            while(actualPages<desiredPages&&(snapshot.nextCursor!=null||snapshot.nextOffset!=null)){
                if(!current(ticket,startedReload)||editing())return false
                val next=repo.workspace(destination,searchTerm,snapshot.nextCursor,snapshot.nextOffset,stateFilter,tab,fromArg,toArg)
                if(next.nextCursor==snapshot.nextCursor&&next.nextOffset==snapshot.nextOffset&&(next.nextCursor!=null||next.nextOffset!=null))break
                snapshot=next.copy(rows=(snapshot.rows+next.rows).distinctBy{it.string("id")?:it.toString()})
                actualPages++
            }
            val nextKpis=if(destination==Destination.ORDERS)try{repo.orderKpis(fromArg,toArg)}catch(e:CancellationException){throw e}catch(_:Exception){null}else null
            currentCoroutineContext().ensureActive()
            if(!current(ticket,startedReload)||(background&&(editing()||query!=searchTerm)))return false
            val shortened=background&&pagesLoaded>desiredPages
            data=snapshot;pagesLoaded=actualPages;error=null;snapshotRefreshVersion++
            if(destination==Destination.ORDERS&&nextKpis!=null)kpis=nextKpis
            val missingKpis=destination==Destination.ORDERS&&nextKpis==null
            backgroundWarning=when{
                missingKpis->"Could not refresh order totals. Showing last updated records."
                shortened->"List updated. Load more to continue browsing older records."
                else->null
            }
            return !missingKpis
        }catch(e:CancellationException){throw e}catch(e:Exception){
            if(current(ticket,startedReload)){
                if(background&&data!=null)backgroundWarning="Could not refresh. Showing last updated records."
                else error=readableError(e)
            }
            return false
        }finally{
            if(current(ticket,startedReload)){if(background)refreshing=false else loading=false}
        }
    }
    LaunchedEffect(readKey,reload){
        pageJob?.cancel();pageJob=null
        if(!validRange){loading=false;return@LaunchedEffect}
        refreshWorkspace(false)
    }
    ForegroundAdminRefresh(repo,readKey+reload,destination,enabled=destination!=Destination.REPORTS&&validRange,
        blocked={editing()||loading||moreBusy||refreshing||query!=searchTerm},refresh={refreshWorkspace(true)})
    LaunchedEffect(chosenCategory,data?.summary?.long("currentPublishVersion")){
        if(destination==Destination.CATALOG&&chosenCategory=="__extras"){
            val version=data?.summary?.long("currentPublishVersion")?:return@LaunchedEffect
            try{
                val next=repo.catalogAdvanced(version)
                currentCoroutineContext().ensureActive()
                if(chosenCategory=="__extras"&&data?.summary?.long("currentPublishVersion")==version)modifierBundle=next
            }catch(e:CancellationException){throw e}catch(e:Exception){error=readableError(e)}
        }
    }
    val extrasReady=modifierBundle!=null&&modifierBundle?.long("currentPublishVersion")==data?.summary?.long("currentPublishVersion")
    val tabs=when(destination){
        Destination.ORDERS->listOf("Order history","Online orders")
        Destination.PURCHASING->listOf("Purchases","Contacts")
        Destination.CUSTOMERS->listOf("A–Z","Top spend")+(if(session.isOwner)listOf(ONLINE_ACCOUNTS_TAB)else emptyList())
        Destination.STAFF->if(session.isOwner)listOf("Employees","Owners")else listOf("Employees")
        Destination.FINANCE->listOf("Overview","Expenses","Daily Close","Distributions")
        else->emptyList()
    }
    val rows=data?.let{w->
        if(destination==Destination.CATALOG && chosenCategory=="__extras")modifierBundle?.obj("snapshot")?.rows("modifiers").orEmpty()
        else if(destination==Destination.CATALOG && chosenCategory!=null)
            w.summary.rows("products").filter{it.string("categoryId")==chosenCategory}
        else w.rows
    }.orEmpty().filter{
        if(destination==Destination.ORDERS&&tab=="Online orders") onlineRequestMatches(it,searchTerm) else
        (destination==Destination.ORDERS||destination==Destination.CUSTOMERS) || searchTerm.isBlank() ||
            listOf(it.string("name"),it.string("displayName"),it.string("supplierName"),it.string("customerName"),it.string("normalizedPhone"),it.string("id")).filterNotNull().any{s->s.contains(searchTerm,true)}
    }
    LazyColumn(Modifier.fillMaxSize().testTag(if(data!=null&&!loading&&error==null)"workspace-ready-${destination.name}" else "workspace-loading-${destination.name}"),contentPadding=PaddingValues(16.dp),verticalArrangement=Arrangement.spacedBy(12.dp)){
        item {
            Column(Modifier.fillMaxWidth(),verticalArrangement=Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                Column(Modifier.weight(1f)){Text(if(destination==Destination.CATALOG&&chosenCategory!=null)
                    if(chosenCategory=="__extras")"Extras" else data?.summary?.rows("categories")?.find{it.string("id")==chosenCategory}?.string("name")?:destination.label else destination.label,
                    style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold)
                    if(destination==Destination.HOME)Text(session.shopName,style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)}
                IconButton(onClick={reload++},enabled=!loading&&!refreshing&&!editing()){Icon(Icons.Default.Refresh,"Refresh")}

                }
                Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.End){
                    if(destination==Destination.DELIVERY&&session.isOwner&&session.permits("delivery.manage"))
                    Button(onClick={newZone=true}){Text("Add zone")}
                if(destination==Destination.FINANCE&&data!=null&&((tab in listOf("Expenses","Distributions")&&session.permits("finance.adjust")&&(tab!="Distributions"||session.isOwner))||((tab==null||tab=="Overview")&&session.permits("finance.manage_accounts"))))Button(onClick={financeEditor=true}){Text(when(tab){"Expenses"->"Add expense";"Distributions"->"Distribute";else->"Add account"})}
                if(destination==Destination.STAFF&&session.permits("staff.manage")&&(tab!="Owners"||session.isOwner))Button(onClick={newStaff=true}){Text(if(tab=="Owners")"Add owner" else "Add employee")}
                if(destination==Destination.PURCHASING&&session.permits("purchasing.manage")&&data!=null)Button(onClick={if(tab=="Contacts")newSupplier=true else newPurchase=true}){Text(if(tab=="Contacts")"Add contact" else "Record purchase")}
                if(destination==Destination.INVENTORY&&session.permits("purchasing.manage"))Button(onClick={newInventory=true}){Text("Add item")}
                if(destination==Destination.CATALOG&&session.permits("catalog.edit")&&session.permits("catalog.publish")&&data!=null)Button(onClick={if(chosenCategory=="__extras")createModifier=true else{editCategory=false;newCatalog=true}},enabled=chosenCategory!="__extras"||extrasReady){Text(if(chosenCategory==null)"Add category" else if(chosenCategory=="__extras")"Add extra" else "Add product")}
                }
            }
        }
        if(destination==Destination.CATALOG&&chosenCategory!=null)item{
            Row(horizontalArrangement=Arrangement.SpaceBetween,modifier=Modifier.fillMaxWidth()){
                TextButton(onClick={chosenCategory=null}){Text("‹ Categories")}
                if(chosenCategory!="__extras"&&session.permits("catalog.edit")&&session.permits("catalog.publish"))
                    TextButton(onClick={editCategory=true;catalogEditor=data?.summary?.rows("categories")?.find{it.string("id")==chosenCategory}}){Text("Edit category")}
            }
        }
        if(destination==Destination.CATALOG&&chosenCategory==null)item{ListRow("Extras",onClick={chosenCategory="__extras"})}
        if(tabs.isNotEmpty())item {
            FlowRow(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalArrangement=Arrangement.spacedBy(2.dp)){
                tabs.forEach{label->FilterChip(selected=(tab?:tabs[0])==label,onClick={onTab(label)},label={Text(label)})}
            }
        }
        if(destination==Destination.FINANCE&&tab in listOf("Daily Close","Expenses"))item{
            Column(verticalArrangement=Arrangement.spacedBy(8.dp)){
                FlowRow(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalArrangement=Arrangement.spacedBy(2.dp)){
                    listOf("Today","Week","Month","Year","Custom").forEach{p->FilterChip(selected=financePeriod==p,onClick={
                        financePeriod=p
                        if(p!="Custom"){
                            financeTo=today.toString()
                            financeFrom=when(p){"Week"->today.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.SUNDAY));"Month"->today.withDayOfMonth(1);"Year"->today.withDayOfYear(1);else->today}.toString()
                        }
                    },label={Text(p)})}
                }
                if(financePeriod=="Custom"){
                    Input(financeFrom,"From (YYYY-MM-DD)",{financeFrom=it.take(10)},true)
                    Input(financeTo,"To (YYYY-MM-DD)",{financeTo=it.take(10)},true)
                }
                if(!financeRangeValid)Text("Choose a valid date range.",color=MaterialTheme.colorScheme.error)
            }
        }
        if(destination==Destination.FINANCE&&tab=="Daily Close"&&data!=null)item{
            val variance=data!!.summary.obj("cashVariance")?:data!!.summary.obj("variance")
            TuxCard{
                Text("Variance",style=MaterialTheme.typography.titleLarge)
                listOf("Selected range" to "selectedRange","Lifetime" to "lifetime").forEach{(label,k)->
                    val v=variance?.obj(k)
                    ListRow(label,amount=money(v?.long("signedMinor")))
                }
            }
        }
        if(destination==Destination.FINANCE&&data!=null&&(tab==null||tab=="Overview"))item {
            MetricTile("Total money",money(data!!.summary.obj("moneyPosition")?.long("totalTrackedMoneyMinor")))
        }
        if(destination==Destination.WHATSAPP)item{WhatsAppStatus(repo,snapshotRefreshVersion)}
        if(destination==Destination.CUSTOMERS&&tab==ONLINE_ACCOUNTS_TAB&&data!=null&&!loading&&error==null)item{
            MetricTile("Registered accounts",data!!.summary.long("total")?.toString()?:"—")
        }
        if(destination==Destination.CUSTOMERS&&tab!=ONLINE_ACCOUNTS_TAB&&data?.summary?.obj("topCustomer")!=null)item{
            val top=data!!.summary.obj("topCustomer")!!
            TuxCard{Text("Top customer",style=MaterialTheme.typography.titleMedium);ListRow(top.string("displayName")?:top.string("normalizedPhone")?:"Customer",amount=money(top.long("lifetimeSpendMinor")),onClick={top.string("id")?.let(onDetail)})}
        }
        if(destination==Destination.ORDERS)item{
            Column(verticalArrangement=Arrangement.spacedBy(8.dp)){
              PeriodPicker(orderPeriod,listOf("Today","Yesterday","Week","Month","All","Custom")){p->
                    orderPeriod=p
                    if(p !in listOf("All","Custom")){
                        orderTo=(if(p=="Yesterday")today.minusDays(1)else today).toString()
                        orderFrom=when(p){"Yesterday"->today.minusDays(1);"Week"->today.with(java.time.temporal.TemporalAdjusters.previousOrSame(java.time.DayOfWeek.SUNDAY));"Month"->today.withDayOfMonth(1);else->today}.toString()
                    }
              }
              if(orderPeriod=="Custom"){Input(orderFrom,"From (YYYY-MM-DD)",{orderFrom=it.take(10)},true);Input(orderTo,"To (YYYY-MM-DD)",{orderTo=it.take(10)},true)}
              if(!orderValid)Text("Choose a valid date range.",color=MaterialTheme.colorScheme.error)
            }
        }
        if(destination==Destination.ORDERS)item{
            kpis?.let{
                Column(verticalArrangement=Arrangement.spacedBy(8.dp)){
                    Row(horizontalArrangement=Arrangement.spacedBy(8.dp)){
                        MetricTile("Total orders",it.long("orderCount")?.toString()?:"—",Modifier.weight(1f)){stateFilter=null}
                        MetricTile("Active orders",it.long("activeOrderCount")?.toString()?:"—",Modifier.weight(1f)){if(tab=="Online orders")onTab("Order history");stateFilter="ACTIVE";orderPeriod="All"}
                    }
                    MetricTile("Net revenue",money(it.long("netSalesMinor")))
                }
            }
        }
        if(hasSearch)item {
            OutlinedTextField(query,{query=it},modifier=Modifier.fillMaxWidth(),singleLine=true,shape=MaterialTheme.shapes.small,
                placeholder={Text(if(destination==Destination.ORDERS&&tab=="Online orders")"Search loaded online orders" else "Search "+destination.label.lowercase())},
                leadingIcon={Icon(Icons.Default.Search,null)},
                trailingIcon=if(query.isNotEmpty()){{TextButton(onClick={query=""}){Text("Clear")}}}else null)
        }
        if(destination==Destination.ORDERS)item{
            FlowRow(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalArrangement=Arrangement.spacedBy(2.dp)){
                (if(tab=="Online orders")listOf("All","Pending","Processing","Accepted","Rejected")else listOf("All","Active","Done","Cancelled","Returned")).forEach{ label->
                    FilterChip(selected=stateFilter==if(label=="All")null else label.uppercase(),
                        onClick={stateFilter=if(label=="All")null else label.uppercase()},label={Text(label)})
                }
            }
        }
        if(loading && data==null)item{LoadingCards()}
        if(error!=null)item{EmptyState("Could not load "+destination.label.lowercase(),error!!){reload++}}
        backgroundWarning?.let{message->item{Text(message,color=MaterialTheme.colorScheme.onSurfaceVariant,style=MaterialTheme.typography.bodySmall)}}
        if(data!=null && (!loading || destination!=Destination.CUSTOMERS) && (error==null || destination!=Destination.CUSTOMERS)) {
            when(destination) {
                Destination.HOME -> item { HomeContent(data!!.summary,onNavigate,if(session.permits("settings.manage")){{restaurantEditor=true}}else null) }
                Destination.REPORTS -> item { ReportsContent(repo,data!!.summary) }
                else -> {
                    if(rows.isEmpty()&&!loading&&destination!=Destination.WHATSAPP)item{EmptyState("No results",if(query.isNotBlank())"Try a different search." else "No records to display.")}
                    items(rows,key={it.string("id")?:it.string("employeeId")?:it.string("businessDayId")?:it.string("batchId")?:it.toString()}){row->
                        when(destination){
                            Destination.DELIVERY->ListRow(row.string("name")?:"Zone",when{row.bool("customFeeAllowed")==true->"Custom delivery · POS only";row.obj("boundary")!=null->"Geographic area";else->"Manual zone"},amount=if(row.bool("customFeeAllowed")==true)"Up to "+money(row.long("feeMinor")) else money(row.long("feeMinor")),
                                status=if(row.bool("active")==true)"Available" else "Unavailable",positive=row.bool("active"),
                                onClick=if(session.isOwner&&session.permits("delivery.manage")){{zoneEditor=row}}else null)
                            Destination.CATALOG->if(chosenCategory==null)
                                ListRow(row.string("name")?:"Category",
                                    "${data!!.summary.rows("products").count{it.string("categoryId")==row.string("id")}} products",onClick={chosenCategory=row.string("id")})
                                else if(chosenCategory=="__extras")ListRow(row.string("name")?:"Extra",amount=money(row.long("priceMinor")),status=if(row.bool("active")==true)"Available" else "Inactive",onClick=if(extrasReady&&session.permits("catalog.edit")&&session.permits("catalog.publish")&&session.permits("catalog.pricing")){{selectedModifier=row}}else null)
                                else ProductRow(repo,row,if(session.permits("catalog.edit")&&session.permits("catalog.publish")){{editCategory=false;catalogEditor=row}}else null)
                            Destination.ORDERS->if(tab=="Online orders")ListRow(onlineRequestTitle(row),onlineRequestSubtitle(row),money(row.long("itemsSubtotalMinor")),humanize(row.string("status")),positive=if(row.string("status")=="REJECTED")false else null,onClick=row.string("acceptedOrderId")?.let{oid->{onDetail(oid)}})else ListRow(historyOrderReference(row),
                                historyOrderSubtitle(row),
                                money(row.long("totalMinor")),humanize(row.string("status")),when(row.string("status")){"DONE"->true;"CANCELLED","RETURNED"->false;else->null},onClick={row.string("id")?.let(onDetail)})
                            Destination.INVENTORY->ListRow(row.string("name")?:"Item",row.string("trackingMode")?.let(::humanize),
                                quantity(row.long("availableMicros"))+" "+(row.string("unitLabel")?:""),
                                if(row.long("availableMicros")==0L)"Out of stock" else if((row.long("availableMicros")?:Long.MAX_VALUE)<= (row.long("lowStockThresholdMicros")?:-1L))"Low stock" else null,
                                if(row.long("availableMicros")?.let{it<=0}==true)false else null,onClick={row.string("id")?.let(onDetail)})
                            Destination.PURCHASING->if(tab=="Contacts")ListRow(row.string("name")?:"Contact",row.string("phone"),onClick=if(session.permits("purchasing.manage")){{supplierEditor=row}}else null) else
                                ListRow(row.string("supplierName")?:"Purchase",row.string("createdAt"),money(row.long("totalMinor")),
                                    row.string("status")?.let(::humanize),onClick={row.string("id")?.let(onDetail)})
                            Destination.CUSTOMERS->if(tab==ONLINE_ACCOUNTS_TAB)ListRow(row.string("name")?:"Online account",row.string("contactNumber"),onClick={row.string("id")?.let{onDetail(onlineAccountDetailId(it))}}) else ListRow(row.string("displayName")?:row.string("normalizedPhone")?:"Customer",row.string("normalizedPhone"),
                                money(row.long("lifetimeSpendMinor")),"${row.long("orderCount")?:0} ${if(row.long("orderCount")==1L) "order" else "orders"}",onClick={row.string("id")?.let(onDetail)})
                            Destination.STAFF->if(tab=="Owners")TuxCard{
                                Text(row.string("displayName")?:"Owner",style=MaterialTheme.typography.titleMedium)
                                StatusPill(if(row.bool("active")==true&&row.bool("loginConfigured")==true)"Active" else "Inactive",row.bool("active")==true&&row.bool("loginConfigured")==true)
                                if(session.isOwner&&row.bool("active")==true&&row.string("employeeId")!=session.employeeId&&rows.any{it.string("employeeId")!=row.string("employeeId")&&it.bool("active")==true&&it.bool("loginConfigured")==true})
                                    TextButton(onClick={removeOwner=row}){Text("Remove access",color=MaterialTheme.colorScheme.error)}
                            }else ListRow(row.string("displayName")?:row.string("name")?:"Employee",row.string("role")?.let(::humanize),status=if(row.bool("active")==false)"Inactive" else if(row.bool("pinConfigured")==false)"PIN required" else null,onClick={row.string("id")?.let(onDetail)})
                            Destination.FINANCE->if(tab=="Daily Close")DayCloseCard(row,onDetail) else if(tab=="Distributions")TuxCard{
                                Text(row.string("date")?:"Distribution",style=MaterialTheme.typography.titleMedium)
                                Text(money(row.long("totalMinor")),fontWeight=FontWeight.Bold)
                                row.rows("allocations").forEach{ListRow(it.string("displayName")?:"Owner",amount=money(it.long("amountMinor")))}
                            }else ListRow(row.string("label")?:row.string("name")?:row.string("localDate")?:row.string("description")?:"Record",
                                row.string("occurredAt")?:row.string("created_at")?:row.string("businessDayStatus"),money(row.long("balanceMinor")?:row.long("amountMinor")?:row.long("amount_minor")),
                                row.string("status")?.let(::humanize),onClick=if(tab==null||tab=="Overview"){{row.string("id")?.let(onDetail)}}else null)
                            Destination.WHATSAPP->ListRow(row.string("displayName")?:row.string("maskedPhone")?:row.string("normalizedPhone")?:"Conversation",
                                row.string("lastMessagePreview")?:row.string("lastMessageAt"),onClick={row.string("id")?.let(onDetail)})
                            else->Unit
                        }
                    }
                    if(data!!.nextCursor!=null||data!!.nextOffset!=null)item{
                        OutlinedButton(enabled=!moreBusy&&!loading&&!refreshing&&query==searchTerm&&validRange,onClick={
                            val prev=data?:return@OutlinedButton
                            val ticket=generation.current();val startedReload=reload
                            moreBusy=true
                            pageJob=scope.launch{
                                try{
                                    val next=repo.workspace(destination,searchTerm,prev.nextCursor,prev.nextOffset,stateFilter,tab,fromArg,toArg)
                                    currentCoroutineContext().ensureActive()
                                    if(current(ticket,startedReload)&&query==searchTerm&&!editing()){
                                        if(next.nextCursor==prev.nextCursor&&next.nextOffset==prev.nextOffset&&(next.nextCursor!=null||next.nextOffset!=null))throw IllegalStateException("Page did not advance")
                                        data=next.copy(rows=(prev.rows+next.rows).distinctBy{it.string("id")?:it.toString()})
                                        pagesLoaded++
                                    }
                                }catch(e:CancellationException){throw e}catch(e:Exception){if(current(ticket,startedReload)&&query==searchTerm&&!editing())error=readableError(e)}finally{if(current(ticket,startedReload))moreBusy=false}
                            }
                        }){Text(if(moreBusy)"Loading…" else "Load more")}
                    }
                }
            }
        }
        item{Spacer(Modifier.height(16.dp))}
    }
    if(restaurantEditor)RestaurantEditor(repo,{restaurantEditor=false},{restaurantEditor=false;reload++})
    if(financeEditor)FinanceEditor(repo,tab?:"Overview",{financeEditor=false},{financeEditor=false;reload++})
    removeOwner?.let{owner->StaffAccessAction(repo,owner,true,{removeOwner=null},{removeOwner=null;reload++})}
    if(newStaff)StaffEditor(repo,null,tab=="Owners",{newStaff=false},{newStaff=false;reload++})
    if(newPurchase&&data!=null)PurchaseEditor(repo,data!!.summary,{newPurchase=false},{newPurchase=false;reload++})
    if(newSupplier||supplierEditor!=null)SupplierEditor(repo,supplierEditor,{newSupplier=false;supplierEditor=null},{newSupplier=false;supplierEditor=null;reload++})
    if(newInventory)InventoryEditor(repo,null,{newInventory=false},{newInventory=false;reload++})
    if((createModifier||selectedModifier!=null)&&modifierBundle!=null)ModifierEditor(repo,requireNotNull(modifierBundle!!.long("currentPublishVersion")),selectedModifier,{createModifier=false;selectedModifier=null},{createModifier=false;selectedModifier=null;reload++})
    if((newCatalog||catalogEditor!=null)&&data!=null)CatalogEditor(repo,data!!.summary,catalogEditor,if(editCategory)null else chosenCategory,
        {newCatalog=false;catalogEditor=null;editCategory=false},{newCatalog=false;catalogEditor=null;editCategory=false;reload++})
    if(newZone||zoneEditor!=null) ZoneDialog(repo,zoneEditor,onClose={newZone=false;zoneEditor=null},onSaved={newZone=false;zoneEditor=null;reload++})
}

@Composable
private fun AttentionRow(label:String,value:String,critical:Boolean=false,onClick:()->Unit){
    Surface(onClick=onClick,color=MaterialTheme.colorScheme.surface,shape=MaterialTheme.shapes.small){
        Row(Modifier.fillMaxWidth().heightIn(min=48.dp).padding(horizontal=6.dp,vertical=8.dp),
            horizontalArrangement=Arrangement.spacedBy(10.dp),verticalAlignment=Alignment.CenterVertically){
            Text(label,Modifier.weight(1f),style=MaterialTheme.typography.bodyMedium)
            Text(value,color=if(critical)MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                fontWeight=FontWeight.Bold)
            Text("›",color=MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
fun HomeContent(data:JsonObject,onNavigate:(Destination,String?)->Unit,manage:(()->Unit)?=null){
    Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        TuxCard{
            Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
                Text("Sales today",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
                StatusPill(humanize(data.obj("day")?.string("status")),data.obj("day")?.string("status")=="OPEN")
            }
            Text(money(data.long("netSalesMinor")),style=MaterialTheme.typography.headlineMedium,fontWeight=FontWeight.Bold)
            Row(horizontalArrangement=Arrangement.spacedBy(8.dp)){
                MetricTile("Paid orders",data.long("paidOrderCount")?.toString()?:"—",Modifier.weight(1f)){onNavigate(Destination.ORDERS,null)}
                MetricTile("Active orders",data.long("activeOrderCount")?.toString()?:"—",Modifier.weight(1f)){onNavigate(Destination.ORDERS,null)}
            }
            data.rows("paymentMethods").forEach{m->Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){Text(m.string("label")?:"Payment");Text(money(m.long("netMinor")),fontWeight=FontWeight.SemiBold)}}
        }
        TuxCard{
            Text("Needs attention",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
            AttentionRow("Online orders",data.long("pendingOnlineCount")?.toString()?:"—"){onNavigate(Destination.ORDERS,"Online orders")}
            HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
            AttentionRow("Low stock",data.long("lowStockCount")?.toString()?:"—"){onNavigate(Destination.INVENTORY,null)}
            HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
            AttentionRow("Out of stock",data.long("outOfStockCount")?.toString()?:"—",critical=(data.long("outOfStockCount")?:0)>0){onNavigate(Destination.INVENTORY,null)}
        }
        TuxCard{
            Text("Restaurant",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
            if(data["staff"]==JsonNull)Text("Staff status unavailable")else if(data.rows("staff").isEmpty())Text("No staff on shift")
            else data.rows("staff").forEach{Text(it.string("name")?:"Employee")}
            OutlinedButton(onClick={onNavigate(Destination.STAFF,null)}){Text("Staff")}
            manage?.let{OutlinedButton(onClick=it){Text("Manage restaurant")}}
        }
    }
}

@Composable
private fun ZoneDialog(repo:AdminRepository,zone:JsonObject?,onClose:()->Unit,onSaved:()->Unit){
    var name by remember{mutableStateOf(zone?.string("name")?:"")}
    var fee by remember{mutableStateOf(zone?.long("feeMinor")?.let{java.math.BigDecimal.valueOf(it,2).toPlainString()}?:"")}
    var active by remember{mutableStateOf(zone?.bool("active")?:true)}
    var geographic by remember(zone){mutableStateOf(zone?.get("boundary")?.let{it!=JsonNull}?:false)}
    var changedCoverage by remember(zone){mutableStateOf(false)}
    var custom by remember(zone){mutableStateOf(zone?.bool("customFeeAllowed")?:false)}
    var editingBoundary by remember(zone){mutableStateOf(false)}
    var points by remember(zone){mutableStateOf(deliveryPolygonPoints(zone?.get("boundary")).orEmpty())}
    val customCommand=if(custom||zone?.bool("customFeeAllowed")==true)custom else null
    val boundary=if(geographic)deliveryPolygonJson(points) else if(changedCoverage||customCommand!=null||zone?.containsKey("boundary")==true)JsonNull else null
    val boundaryValid=(!geographic||validDeliveryPolygon(points))&&!editingBoundary
    val feeMinor=minorFromText(fee)
    val feeValid=feeMinor!=null&&feeMinor in (if(custom)1L else 0L)..9007199254740991L
    var error by remember{mutableStateOf<String?>(null)}
    var busy by remember{mutableStateOf(false)}
    var deleting by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    if(deleting&&zone!=null) AlertDialog(onDismissRequest={if(!busy)deleting=false},title={Text("Delete delivery zone?")},text={Text("Delete ${zone.string("name")}? This does not change order history.")},
        confirmButton={TextButton(enabled=!busy,onClick={busy=true;scope.launch{try{repo.deleteZone(zone);onSaved()}catch(e:Exception){error=readableError(e);deleting=false}finally{busy=false}}}){Text("Delete",color=MaterialTheme.colorScheme.error)}},
        dismissButton={TextButton(onClick={deleting=false},enabled=!busy){Text("Cancel")}})
    else AlertDialog(onDismissRequest={if(!busy)onClose()}, title={Text(if(zone==null)"New delivery zone" else "Edit delivery zone")},text={
        Column(Modifier.heightIn(max=480.dp).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
            OutlinedTextField(name,{name=it},label={Text("Zone name")},singleLine=true,enabled=!busy,modifier=Modifier.fillMaxWidth().testTag("zone-name"))
            OutlinedTextField(fee,{fee=it},label={Text(if(custom)"Maximum custom fee (EGP)" else "Delivery fee")},placeholder={Text("Amount (EGP)")},keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Decimal),singleLine=true,enabled=!busy,modifier=Modifier.fillMaxWidth().testTag("zone-fee"),isError=fee.isNotBlank()&&!feeValid)
            Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.SpaceBetween){Text("Available");Switch(active,{active=it},enabled=!busy)}
            if(!geographic){
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)){
                    Column(Modifier.weight(1f)){
                        Text("Custom delivery (POS only)",style=MaterialTheme.typography.titleSmall)
                        Text("Allow a cashier to enter an exceptional fee up to the maximum only for a confirmed location outside mapped coverage.",style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Switch(custom,{custom=it;changedCoverage=true},enabled=!busy,modifier=Modifier.testTag("zone-custom-fee"))
                }
            }
            if(custom&&(!feeValid))Text("Enter a positive maximum custom fee.",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
            if(!custom)DeliveryBoundaryEditor(geographic,points,!busy,editingBoundary,
                {next->if(next!=geographic){geographic=next;changedCoverage=true;editingBoundary=next}},
                {points=it;changedCoverage=true},{editingBoundary=it})
            if(zone?.obj("boundary")!=null&&!geographic)Text("Saving removes geographic coverage. The zone remains available for manual POS selection.",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
            error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
            if(zone!=null) TextButton(onClick={deleting=true},enabled=!busy){Text("Delete zone",color=MaterialTheme.colorScheme.error)}
        }
    },confirmButton={TextButton(enabled=!busy&&name.isNotBlank()&&name.length<=160&&feeValid&&boundaryValid&&(!custom||!geographic),onClick={busy=true;scope.launch{
        try{repo.saveZone(zone,name,requireNotNull(feeMinor),active,boundary,customCommand);onSaved()}catch(e:Exception){error=readableError(e)}finally{busy=false}
    }}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

@Composable fun DetailPage(repo:AdminRepository,destination:Destination,id:String,onBack:()->Unit,onOrder:(String)->Unit={}) {
    var openingStock by remember{mutableStateOf(false)};var staffAccess by remember{mutableStateOf(false)}
    var purchaseAction by remember{mutableStateOf<String?>(null)}
    var staffEditor by remember{mutableStateOf(false)};var resumeStaff by remember{mutableStateOf(false)};var resetPin by remember{mutableStateOf(false)};var payrollEditor by remember{mutableStateOf(false)}
    var inventoryEditor by remember{mutableStateOf(false)};var adjustment by remember{mutableStateOf(false)}
    var data by remember{mutableStateOf<JsonObject?>(null)};var error by remember{mutableStateOf<String?>(null)};var attempt by remember{mutableIntStateOf(0)}
    var detailBusy by remember{mutableStateOf(false)}
    var refreshWarning by remember{mutableStateOf<String?>(null)}
    fun editingDetail()=openingStock||staffAccess||purchaseAction!=null||staffEditor||resumeStaff||resetPin||payrollEditor||inventoryEditor||adjustment
    suspend fun refreshDetail(background:Boolean):Boolean{
        if(background&&(editingDetail()||detailBusy))return false
        val startedAttempt=attempt
        detailBusy=true
        try{
            val next=repo.detail(destination,id)
            currentCoroutineContext().ensureActive()
            if(attempt!=startedAttempt||background&&editingDetail())return false
            data=next;error=null;refreshWarning=null
            return true
        }catch(e:CancellationException){throw e}catch(e:Exception){
            if(attempt==startedAttempt){if(background&&data!=null)refreshWarning="Could not refresh. Showing last updated records." else error=readableError(e)}
            return false
        }finally{if(attempt==startedAttempt)detailBusy=false}
    }
    LaunchedEffect(id,attempt){refreshDetail(false)}
    ForegroundAdminRefresh(repo,id to attempt,destination,enabled=!(destination==Destination.CUSTOMERS&&id.startsWith(ONLINE_ACCOUNT_PREFIX)),
        blocked={editingDetail()||detailBusy},refresh={refreshDetail(true)})
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),verticalArrangement=Arrangement.spacedBy(12.dp)){
        SectionHeading(destination.label+" detail")
        refreshWarning?.let{Text(it,color=MaterialTheme.colorScheme.onSurfaceVariant,style=MaterialTheme.typography.bodySmall)}
        if(error!=null)EmptyState("Could not load detail",error!!){attempt++}
        else if(data==null)LoadingCards()
        else {
            val root=data!!
            when(destination){
                Destination.ORDERS->{
                    TuxCard{
                        Text(historyOrderReference(root),style=MaterialTheme.typography.headlineMedium,fontWeight=FontWeight.Bold)
                        StatusPill(humanize(root.string("status")),root.string("status")=="DONE")
                        Text(money(root.long("totalMinor")),style=MaterialTheme.typography.headlineSmall)
                        root.obj("customer")?.let{Text(it.string("name")?:"Guest");it.string("normalizedPhone")?.let{phone->Text(phone)}}
                        orderCreatedAtLabel(root)?.let{Text(it)}
                    }
                    Text("Items",style=MaterialTheme.typography.titleLarge)
                    root.rows("items").forEach{item->ListRow(item.string("productName")?:"Item","${item.long("quantity")?:1} × "+money(item.long("unitPriceMinor")))}
                    Text("Payment",style=MaterialTheme.typography.titleLarge)
                    root.rows("payments").forEach{ListRow(it.string("methodLabel")?:"Payment",amount=money(it.long("allocatedMinor")))}
                }
                Destination.CUSTOMERS->{
                    if(id.startsWith(ONLINE_ACCOUNT_PREFIX)) OnlineAccountDetail(repo,id.removePrefix(ONLINE_ACCOUNT_PREFIX),root,onOrder) else {
                    val customer=root.obj("customer")?:root
                    TuxCard{Text(customer.string("displayName")?:customer.string("normalizedPhone")?:"Customer",style=MaterialTheme.typography.headlineSmall);Text(customer.string("normalizedPhone")?:"");Text("Lifetime spend  "+money(customer.long("lifetimeSpendMinor")))}
                    customer.rows("addresses").forEach{ListRow(it.string("address")?:"Address")}
                    customer.rows("orders").forEach{ListRow(historyOrderReference(it),it.string("createdAt"),money(it.long("totalMinor")),humanize(it.string("status")))}
                    }
                }
                Destination.INVENTORY->{
                    val item=root.obj("item")?:root
                    TuxCard{Text(item.string("name")?:"Inventory item",style=MaterialTheme.typography.headlineSmall)
                        Text("Available  "+quantity(item.long("availableMicros"))+" "+(item.string("unitLabel")?:""),style=MaterialTheme.typography.titleLarge)
                        Text("Low stock threshold  "+quantity(item.long("lowStockThresholdMicros")))
                        if(repo.api.session?.permits("purchasing.manage")==true)OutlinedButton(onClick={inventoryEditor=true}){Text("Edit item")}
                        if(repo.api.session?.isOwner==true&&item.bool("openingStockEligible")==true)OutlinedButton(onClick={openingStock=true}){Text("Record opening stock")}
                        if(repo.api.session?.permits("inventory.adjust")==true)OutlinedButton(onClick={adjustment=true}){Text("Adjust stock")}
                    }
                    Text("Purchase history",style=MaterialTheme.typography.titleLarge)
                    root.rows("purchases").forEach{p->p.rows("lines").filter{it.string("inventoryItemId")==id}.forEach{l->
                        ListRow(p.string("supplierName")?:"Purchase",p.string("createdAt"),money(l.long("totalMinor")),humanize(p.string("status")))
                    }}
                }
                Destination.PURCHASING->{
                    val p=root.rows("purchases").firstOrNull{it.string("id")==id}?:root.obj("purchase")?:root
                    TuxCard{Text(p.string("supplierName")?:"Purchase",style=MaterialTheme.typography.headlineSmall);Text(money(p.long("totalMinor")));Text(humanize(p.string("status")))
                        Text("Recorded by: "+(p.string("actorName")?:"—"))
                        Text(p.string("createdAt")?:"")
                        ListRow("Paid",amount=money(p.long("paidMinor")));ListRow("Outstanding",amount=money(p.long("outstandingMinor")))
                        if(p.string("status")=="CANCELLED"){Text("Cancelled "+(p.string("cancelledAt")?:""));Text(p.string("cancelReason")?:"")}
                        else if(repo.api.session?.isOwner==true&&repo.api.session?.permits("purchasing.manage")==true&&p.bool("legacy")!=true){
                            if((p.long("outstandingMinor")?:0)>0)OutlinedButton(onClick={purchaseAction="pay"}){Text("Pay supplier")}
                            if(p.long("paidMinor")!=null&&p.long("outstandingMinor")!=null)OutlinedButton(onClick={purchaseAction="return"}){Text("Return items")}
                            OutlinedButton(onClick={purchaseAction="cancel"}){Text("Cancel purchase",color=MaterialTheme.colorScheme.error)}
                        }
                    }
                    p.rows("lines").forEach{ListRow(it.string("itemName")?:it.string("inventoryItemName")?:"Item",quantity(it.long("quantityMicros")),money(it.long("totalMinor")))}
                }
                Destination.STAFF->{
                    val employee=root.obj("employee")?:root
                    TuxCard{Text(employee.string("displayName")?:employee.string("name")?:"Employee",style=MaterialTheme.typography.headlineSmall);Text(humanize(employee.string("role")));employee.string("phone")?.let{Text(it)}
                        if(repo.api.session?.permits("staff.manage")==true&&employee.string("role")!="OWNER"){
                            OutlinedButton(onClick={staffEditor=true}){Text("Edit employee")}
                            OutlinedButton(onClick={resetPin=true}){Text("Reset employee PIN")}
                            OutlinedButton(onClick={staffAccess=true}){Text(if(employee.bool("active")==true)"Suspend employee" else "Reactivate employee")}
                            if(employee.bool("pinConfigured")!=true||employee.rows("operationsIdentities").any{it.string("kind")=="SETUP_REQUIRED"})
                                OutlinedButton(onClick={resumeStaff=true}){Text("Finish setup")}
                        }
                    }
                    StaffPayroll(repo,employee,{attempt++},{payrollEditor=it})
                    TuxCard{Text("Attendance",style=MaterialTheme.typography.titleLarge);employee.rows("attendanceSummaries").forEach{ListRow(it.string("businessDayStartedAt")?.take(10)?:"Attendance",it.string("actualStartsAt"),it.long("workedMinutes")?.let{"$it min"})}}
                    TuxCard{Text("Salary payments",style=MaterialTheme.typography.titleLarge);employee.rows("payments").forEach{ListRow(it.string("paymentDate")?:"Payment",amount=money(it.long("paidAmountMinor")))}}
                }
                Destination.FINANCE->{
                    if(id.startsWith("day:"))root.rows("orders").forEach{ListRow(historyOrderReference(it,"orderNo"),it.string("createdAt"),"Net "+dailyCloseOrderAmount(it),humanize(it.string("status")),onClick=it.string("orderId")?.let{oid->{onOrder(oid)}})}
                    else root.rows("movements").forEach{ListRow(it.string("label")?:"Transaction",it.string("occurredAt"),money(it.long("amountMinor")))}
                }
                Destination.WHATSAPP->{root.rows("messages").forEach{ListRow(it.string("text")?:it.string("body")?:"Message",it.string("createdAt"))}}
                else->Unit
            }
        }
        TextButton(onClick=onBack){Text("Back")}
    }
    if(destination==Destination.PURCHASING){
        val purchase=data?.rows("purchases")?.find{it.string("id")==id}
        if(purchase!=null&&purchaseAction!=null)PurchaseAction(repo,purchase,purchaseAction!!,{purchaseAction=null},{purchaseAction=null;attempt++})
    }
    data?.obj("employee")?.let{employee->
        if(staffAccess)StaffAccessAction(repo,employee,false,{staffAccess=false},{staffAccess=false;attempt++})
        if(staffEditor)StaffEditor(repo,employee,false,{staffEditor=false},{staffEditor=false;attempt++})
        if(resumeStaff)StaffEditor(repo,employee,false,{resumeStaff=false},{resumeStaff=false;attempt++},resumeSetup=true)
        if(resetPin)EmployeePinEditor(repo,employee,{resetPin=false},{resetPin=false;attempt++})
    }
    data?.obj("item")?.let{item->
        if(openingStock)OpeningStockEditor(repo,item,{openingStock=false},{openingStock=false;attempt++})
        if(inventoryEditor)InventoryEditor(repo,item,{inventoryEditor=false},{inventoryEditor=false;attempt++})
        if(adjustment)StockAdjustment(repo,item,{adjustment=false},{adjustment=false;attempt++})
    }
}


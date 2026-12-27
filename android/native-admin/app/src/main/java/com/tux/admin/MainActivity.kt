package com.tux.admin

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.background
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tux.admin.data.*
import com.tux.admin.ui.*
import com.tux.admin.update.StartupUpdateGate
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState:Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val nativeApi = runCatching { NativeAdminClient(AdminOrigin(BuildConfig.ADMIN_ORIGIN),KeystoreTokenStorage(this),commands=RetainedCommands(AndroidPendingCommandStore(this)),pendingStaffStore=AndroidPendingStaffSetupStore(this)) }.getOrNull()
        setContent {
            var dark by rememberSaveable { mutableStateOf<Boolean?>(null) }
            TuxTheme(dark ?: androidx.compose.foundation.isSystemInDarkTheme()) {
                StartupUpdateGate(this@MainActivity) {
                if(nativeApi==null) Surface(Modifier.fillMaxSize()) {
                    Box(Modifier.fillMaxSize().safeDrawingPadding().padding(24.dp),contentAlignment=Alignment.Center) {
                        EmptyState("Connection not configured","A trusted TUX Admin URL must be configured for this signed build.")
                    }
                } else NativeAdminRoot(nativeApi, dark ?: androidx.compose.foundation.isSystemInDarkTheme()){dark=it}
                }
            }
        }
    }
}

@Composable
internal fun NativeAdminRoot(api:NativeAdminClient,dark:Boolean,onThemeChange:(Boolean)->Unit) {
    var session by remember { mutableStateOf<AdminSession?>(null) }
    var initializing by remember { mutableStateOf(true) }
    var bootstrapError by remember { mutableStateOf<String?>(null) }
    val scope=rememberCoroutineScope()
    suspend fun refreshSession() {
        initializing=true;bootstrapError=null
        try { session=api.bootstrap() } catch(e:Exception) {
            bootstrapError=readableError(e)
        } finally {initializing=false}
    }
    DisposableEffect(api){api.onSessionExpired={session=null};onDispose{api.onSessionExpired=null}}
    LaunchedEffect(Unit){refreshSession()}
    when {
        initializing -> Box(Modifier.fillMaxSize().safeDrawingPadding(),contentAlignment=Alignment.Center){CircularProgressIndicator()}
        bootstrapError!=null -> Box(Modifier.fillMaxSize().safeDrawingPadding().padding(20.dp),contentAlignment=Alignment.Center){
            EmptyState("Could not verify session",bootstrapError!!){scope.launch{refreshSession()}}
        }
        session==null -> LoginScreen(api){ session=it }
        else -> key(session!!.employeeId,session!!.businessId){
            AdminShell(api,session!!,dark,onThemeChange){ session=null }
        }
    }
}

@Composable private fun LoginScreen(api:NativeAdminClient,onLogin:(AdminSession)->Unit){
    var pin by remember{mutableStateOf("")}
    var pending by remember{mutableStateOf(false)}
    var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    Surface(Modifier.fillMaxSize(),color=MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center) {
            TuxBrandLogo(72.dp)
            Spacer(Modifier.height(12.dp))
            Text("TUX Admin",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
            Spacer(Modifier.height(20.dp))
            TuxCard(Modifier.widthIn(max=450.dp)){
                Text("Sign in",style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold)
                Text("Enter your Admin PIN",color=MaterialTheme.colorScheme.onSurfaceVariant)
                OutlinedTextField(pin,{pin=it.filter(Char::isDigit).take(12);error=null},label={Text("PIN")},modifier=Modifier.fillMaxWidth(),
                    singleLine=true,visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.NumberPassword),enabled=!pending)
                error?.let{Text(it,color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodyMedium)}
                Button(enabled=!pending&&pin.length in 4..12,modifier=Modifier.fillMaxWidth().height(52.dp),onClick={
                    pending=true;error=null
                    scope.launch{try{onLogin(api.login(pin));pin=""}catch(e:Exception){error=readableError(e)}finally{pending=false}}
                }) {if(pending){CircularProgressIndicator(Modifier.size(20.dp),strokeWidth=2.dp);Spacer(Modifier.width(10.dp))};Text(if(pending)"Checking PIN…" else "Sign in")}
            }
        }
    }
}

private fun icon(d:Destination): ImageVector=when(d){
    Destination.HOME->Icons.Default.Home;Destination.ORDERS->Icons.Default.List;Destination.CATALOG->Icons.Default.ShoppingCart
    Destination.INVENTORY->Icons.Default.List;Destination.MORE->Icons.Default.MoreVert;Destination.CUSTOMERS,Destination.STAFF->Icons.Default.Person
    Destination.PURCHASING->Icons.Default.Add;Destination.DELIVERY->Icons.Default.Place;Destination.FINANCE->Icons.Default.Settings
    Destination.REPORTS->Icons.Default.Info;Destination.WHATSAPP->Icons.Default.Email
}
@Composable private fun DestinationIcon(destination:Destination,description:String?=null){
    val resource=when(destination){
        Destination.HOME->R.drawable.nav_home
        Destination.ORDERS->R.drawable.nav_orders
        Destination.CATALOG->R.drawable.nav_catalog
        Destination.INVENTORY->R.drawable.nav_inventory
        Destination.MORE->R.drawable.nav_more
        else->null
    }
    if(resource!=null)Icon(painterResource(resource),description,Modifier.size(22.dp))
    else Icon(icon(destination),description,Modifier.size(22.dp))
}
@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun AdminShell(api:NativeAdminClient, session:AdminSession,dark:Boolean,onThemeChange:(Boolean)->Unit,onLogout:()->Unit){
    val repository=remember(api,session.employeeId){AdminRepository(api)}
    var destination by rememberSaveable{mutableStateOf(Destination.HOME)}
    var profile by remember{mutableStateOf(false)}
    var changePin by remember{mutableStateOf(false)}
    var shellError by remember{mutableStateOf<String?>(null)}
    var chosenDetail by rememberSaveable{mutableStateOf<String?>(null)}
    var tab by rememberSaveable{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    val nav=Destination.entries.filter{session.permits(it.permission)&&it!=Destination.MORE}
    val bottom=nav.filter{it in listOf(Destination.HOME,Destination.ORDERS,Destination.CATALOG,Destination.INVENTORY)}+Destination.MORE
    fun go(page:Destination, requestedTab:String?=null){if(session.permits(page.permission)){destination=page;chosenDetail=null;tab=requestedTab}}
    BackHandler(enabled=destination!=Destination.HOME || chosenDetail!=null){
        if(chosenDetail!=null) chosenDetail=null else go(Destination.HOME)
    }
    BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
        val wide=maxWidth>=700.dp
        Scaffold(containerColor=MaterialTheme.colorScheme.background,topBar={
            Surface(color=MaterialTheme.colorScheme.surface){
                Row(Modifier.fillMaxWidth().heightIn(min=56.dp).padding(horizontal=12.dp),verticalAlignment=Alignment.CenterVertically){
                    if(chosenDetail!=null)IconButton(onClick={chosenDetail=null}){Icon(Icons.Default.ArrowBack,"Back")}
                    TuxBrandLogo(44.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("TUX Admin",style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.Bold,modifier=Modifier.weight(1f))
                    Box {
                        IconButton(onClick={profile=true}){Icon(Icons.Default.AccountCircle,"My profile")}
                        DropdownMenu(expanded=profile,onDismissRequest={profile=false}){
                            DropdownMenuItem(text={Text(session.displayName)},onClick={},enabled=false)
                            if(session.isOwner) DropdownMenuItem(text={Text("Change PIN")},onClick={profile=false;changePin=true})
                            DropdownMenuItem(text={Text(if(dark)"Light mode" else "Dark mode")},onClick={onThemeChange(!dark);profile=false})
                            DropdownMenuItem(text={Text("Sign out")},onClick={profile=false;scope.launch{
                                try{api.logout()}catch(e:Exception){shellError=readableError(e)}finally{onLogout()}
                            }})
                        }
                    }
                }
            }
        },bottomBar={
            if(!wide) Surface(color=MaterialTheme.colorScheme.surfaceContainer){
                Row(Modifier.fillMaxWidth().selectableGroup().padding(horizontal=6.dp,vertical=5.dp),horizontalArrangement=Arrangement.spacedBy(3.dp)){
                    bottom.forEach { page ->
                        val selected=if(destination in bottom)destination==page else page==Destination.MORE
                        val fg=if(selected)MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
                        Column(Modifier.weight(1f).heightIn(min=56.dp).clip(MaterialTheme.shapes.medium)
                            .background(if(selected)MaterialTheme.colorScheme.secondaryContainer else Color.Transparent)
                            .selectable(selected=selected,role=Role.Tab,onClick={go(page)}).padding(vertical=7.dp),
                            horizontalAlignment=Alignment.CenterHorizontally,verticalArrangement=Arrangement.Center){
                            CompositionLocalProvider(LocalContentColor provides fg){DestinationIcon(page)}
                            Spacer(Modifier.height(3.dp))
                            Text(page.label,maxLines=1,fontSize=11.sp,color=fg,fontWeight=if(selected)FontWeight.SemiBold else FontWeight.Medium)
                        }
                    }
                }
            }
        }) { contentPadding ->
            Row(Modifier.fillMaxSize().padding(contentPadding)) {
                if(wide) NavigationRail {
                    Column(Modifier.verticalScroll(rememberScrollState())){nav.forEach{page->NavigationRailItem(selected=destination==page,onClick={go(page)},icon={DestinationIcon(page,page.label)},label={Text(page.label,fontSize=10.sp)})}}
                }
                Box(Modifier.weight(1f).fillMaxHeight()){
                    if(destination==Destination.MORE) MorePage(nav.filter{it !in bottom},::go)
                    else key(destination,chosenDetail,tab){
                        if(chosenDetail!=null) DetailPage(repository,destination,chosenDetail!!,onBack={chosenDetail=null},onOrder={id->go(Destination.ORDERS);chosenDetail=id})
                        else WorkspacePage(repository,destination,tab,{tab=it},{chosenDetail=it},::go)
                    }
                }
            }
        }
    }
    if(changePin) ChangePinDialog(api,onClose={changePin=false},onDone={changePin=false;onLogout()})
}
@Composable private fun MorePage(pages:List<Destination>,go:(Destination,String?)->Unit){
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),verticalArrangement=Arrangement.spacedBy(12.dp)){
        SectionHeading("More")
        pages.forEach{page->ListRow(page.label,onClick={go(page,null)})}
    }
}
@Composable private fun ChangePinDialog(api:NativeAdminClient,onClose:()->Unit,onDone:()->Unit){
    var pin by remember{mutableStateOf("")};var confirm by remember{mutableStateOf("")};var error by remember{mutableStateOf<String?>(null)};var busy by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("Change your PIN")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        OutlinedTextField(pin,{pin=it.filter(Char::isDigit).take(12)},label={Text("New PIN")},visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.NumberPassword),enabled=!busy)
        OutlinedTextField(confirm,{confirm=it.filter(Char::isDigit).take(12)},label={Text("Confirm new PIN")},visualTransformation=PasswordVisualTransformation(),keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.NumberPassword),enabled=!busy)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&pin.length>=4&&pin==confirm,onClick={busy=true;scope.launch{try{api.changeOwnPin(pin);onDone()}catch(e:Exception){error=readableError(e)}finally{busy=false}}}){Text(if(busy)"Saving…" else "Save")}},
        dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
}

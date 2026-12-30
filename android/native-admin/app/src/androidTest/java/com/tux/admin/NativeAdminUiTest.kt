package com.tux.admin

import androidx.compose.ui.test.*
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import android.graphics.Bitmap
import android.graphics.Rect
import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.os.ParcelFileDescriptor
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tux.admin.data.*
import com.tux.admin.ui.*
import kotlinx.serialization.json.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Real Compose instrumentation, test-only in-memory transport, never production network. */
@RunWith(AndroidJUnit4::class)
class NativeAdminUiTest {
    @get:Rule val compose=createComposeRule()
    private val session="""{"principal":{"employeeId":"qa-owner","businessId":"qa-business","displayName":"QA Owner","role":"OWNER","permissions":["orders.view","catalog.view","inventory.view","purchasing.view","purchasing.manage","staff.view","finance.view","reports.view","customers.view","delivery.view","delivery.manage","whatsapp.view"],"shopIds":["qa-shop"]},"csrfToken":"qa"}"""
    private fun api(homeSalesMinor:Long=125000L,onZoneSave:((JsonObject)->Unit)?=null):NativeAdminClient{
        val storage=object:TokenStorage{
            private var value:String?=null
            override fun read()=value
            override fun write(token:String){value=token}
            override fun clear(){value=null}
        }
        return NativeAdminClient(AdminOrigin("https://native-fixture.invalid"),storage,NativeTransport{uri,method,_,body->
            android.util.Log.i("TUX_NATIVE_QA","fixture request: ${uri.path}")
            val result=when(uri.path){
                "/api/admin/login","/api/admin/session"->session
                "/api/admin/reports"->if(uri.query.contains("view=home"))"""{"ok":true,"shopId":"qa-shop","netSalesMinor":${homeSalesMinor},"paidOrderCount":4,"activeOrderCount":2,"pendingOnlineCount":1,"lowStockCount":1,"outOfStockCount":0,"staff":[{"id":"worker","name":"QA Worker"}],"paymentMethods":[],"day":{"status":"OPEN"}}"""else if(uri.query.contains("view=simple")){
                    val query=uri.query.split("&").associate{it.substringBefore("=") to it.substringAfter("=")}
                    buildJsonObject {
                        put("ok",true);put("area",requireNotNull(query["area"]));put("shopId","qa-shop")
                        put("fromDate",requireNotNull(query["from"]));put("toDate",requireNotNull(query["to"]))
                        put("netSalesMinor",125000);put("paidOrderCount",4);put("totalOrderCount",4);put("averageOrderMinor",31250)
                    }.toString()
                }else """{"reports":[]}"""
                "/api/admin/orders"->if(uri.query.contains("kpis"))"""{"orderCount":4,"activeOrderCount":2,"netSalesMinor":125000}"""else """{"rows":[{"id":"order","displayOrderLabel":"#12","customerName":"QA Customer","totalMinor":12500,"status":"ACTIVE"}]}"""
                "/api/admin/inventory"->"""{"items":[{"id":"item","name":"QA Beef","unitLabel":"kg","trackingMode":"RECIPE_TRACKED","availableMicros":1250000,"lowStockThresholdMicros":1000000,"definitionVersion":1}]}"""
                "/api/admin/catalog"->"""{"currentPublishVersion":1,"categories":[{"id":"cat","name":"Burgers"}],"products":[{"id":"product","name":"QA Smash","categoryId":"cat","priceMinor":9500,"active":true,"soldOut":false}]}"""
                "/api/admin/customers"->if(uri.query.contains("view=online-accounts"))"""{"total":2,"matching":2,"accounts":[{"id":"10000000-0000-4000-8000-000000000001","name":"Online Mona","contactNumber":"01012345678"},{"id":"10000000-0000-4000-8000-000000000002","name":"Online Nour","contactNumber":"01012345678"}]}"""
                    else if(uri.query.contains("view=online-account"))"""{"id":"10000000-0000-4000-8000-000000000001","name":"Online Mona","contactNumber":"01012345678","addresses":[{"id":"address1","address":"First street","buildingNumber":"12","apartmentNumber":"5"},{"id":"address2","address":"Second street","buildingNumber":"14","landmark":"Near hospital"}],"orderCount":1,"orders":[{"id":"request","orderId":"order","orderNumber":"ON-14","status":"COLLECTED","totalMinor":4200,"createdAt":"2026-12-28T15:00:00Z"}]}"""
                    else """{"customers":[{"id":"customer","displayName":"QA Customer","normalizedPhone":"01000000000","orderCount":1,"lifetimeSpendMinor":12500}],"matchingCustomers":1}"""
                "/api/admin/purchasing"->"""{"purchases":[{"id":"purchase","supplierName":"QA Supplier","totalMinor":25000,"status":"RECORDED"}],"suppliers":[],"inventoryItems":[]}"""
                "/api/admin/finance"->"""{"accounts":[{"id":"cash","name":"Cash","balanceMinor":125000}],"moneyPosition":{"totalTrackedMoneyMinor":125000}}"""
                "/api/admin/staff"->"""{"employees":{"rows":[{"id":"employee","displayName":"QA Worker","role":"STAFF","active":true}]}}"""
                "/api/admin/delivery"->if(method=="POST"){
                    onZoneSave?.invoke(Json.parseToJsonElement(requireNotNull(body).decodeToString()).jsonObject)
                    """{"ok":true,"zoneId":"zone","version":5,"configurationVersion":10}"""
                }else """{"zones":[{"id":"zone","name":"QA Zone","feeMinor":2500,"active":true,"version":4,"boundary":{"kind":"POLYGON","points":[{"latitude":29.9,"longitude":31.2},{"latitude":29.91,"longitude":31.2},{"latitude":29.9,"longitude":31.21}]}},{"id":"outside","name":"QA Outside","feeMinor":7500,"active":true,"version":6,"boundary":null,"customFeeAllowed":true}]}"""
                "/api/admin/whatsapp"->"""{"view":"overview","shopId":"qa-shop","configured":false,"health":"UNKNOWN","rows":[]}"""
                else->"""{"ok":true}"""
            }
            NativeResponse(200,result.toByteArray(),"application/json",if(uri.path.endsWith("login"))listOf("tux_admin_session="+"a".repeat(64)+"; Secure; HttpOnly")else emptyList())
        })
    }
    @OptIn(ExperimentalTestApi::class)
    @Test fun restaurantDeliveryPauseDoesNotPausePickup()=withDiagnostics("restaurant-delivery"){
        val storage=object:TokenStorage{
            private var value:String?=null
            override fun read()=value
            override fun write(token:String){value=token}
            override fun clear(){value=null}
        }
        val release=java.util.concurrent.atomic.AtomicReference<JsonObject?>(null)
        val calls=java.util.concurrent.atomic.AtomicInteger(0)
        val client=NativeAdminClient(AdminOrigin("https://native-fixture.invalid"),storage,NativeTransport{uri,method,_,body->
            val result=when(uri.path){
                "/api/admin/login"->session.replace("\"delivery.manage\"","\"delivery.manage\",\"settings.manage\"")
                "/api/admin/reports"->"""{"shopId":"qa-shop","netSalesMinor":125000,"staff":[],"paymentMethods":[]}"""
                "/api/admin/settings"->if(method=="POST"){
                    calls.incrementAndGet();release.set(Json.parseToJsonElement(requireNotNull(body).decodeToString()).jsonObject)
                    """{"ok":true,"enabled":false,"version":8}"""
                }else if(uri.query.contains("view=public-delivery-release"))"""{"enabled":true,"version":7}"""
                else """{"settingsVersion":4,"shop":{"id":"qa-shop","name":"QA Restaurant","address":"QA restaurant address","contactPhone":null,"latitude":29.9,"longitude":31.2,"active":true,"temporaryClosed":false,"onlineOrdersPaused":false},"weeklyHours":[]}"""
                else->"""{"ok":true}"""
            }
            NativeResponse(200,result.toByteArray(),"application/json",if(uri.path.endsWith("login"))listOf("tux_admin_session="+"a".repeat(64)+"; Secure; HttpOnly")else emptyList())
        })
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("workspace-ready-HOME").performScrollToNode(hasText("Manage restaurant"))
        compose.onNodeWithText("Manage restaurant").performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("QA restaurant address").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("QA restaurant address").assertExists()
        // The switch has an adjacent label but is not merged with that label.
        compose.waitUntil(10000){compose.onAllNodesWithTag("public-delivery-pause").filter(isEnabled()).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("public-delivery-pause").performScrollTo().assertIsEnabled().assertIsOff().performClick()
        compose.waitUntil(10000){release.get()!=null&&compose.onAllNodesWithTag("public-delivery-pause").filter(isEnabled() and isOn()).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("public-delivery-pause").assertIsOn()
        compose.onNodeWithText("Emergency online controls").performScrollTo().performClick()
        compose.onNodeWithTag("all-online-pause").performScrollTo().assertIsOff()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        check(calls.get()==1)
        check(release.get()?.keys==setOf("type","shopId","expectedVersion","enabled"))
        capture("restaurant-delivery-separate-pause")
    }
    @OptIn(ExperimentalTestApi::class)
    private fun scrollToLoadedWorkspace(destination:Destination, text:String){
        val tag="workspace-ready-${destination.name}"
        compose.waitUntil(10000){compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag(tag).performScrollToNode(hasText(text))
        compose.onNodeWithText(text).assertIsDisplayed()
    }
    /** Observe the actual OS input-method window rather than assuming text injection opens it. */
    private fun awaitVisibleIme(label:String,previousLayout:Rect?=null):Rect{
        val automation=InstrumentationRegistry.getInstrumentation().uiAutomation
        val info=requireNotNull(automation.serviceInfo)
        info.flags=info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        automation.serviceInfo=info
        fun currentImeBounds():Rect?=automation.windows.firstOrNull{
            it.type==AccessibilityWindowInfo.TYPE_INPUT_METHOD
        }?.let{window->Rect().also(window::getBoundsInScreen)}
            ?.takeIf{!it.isEmpty&&it.height()>40}

        // For this fixture's explicit Gboard text → number transition, an already
        // visible IME may still be the old text window. Wait for fresh geometry
        // from the OS, not the app's footer position or a fixed sleep.
        compose.waitUntil(12000){
            val observed=currentImeBounds()
            observed!=null&&(previousLayout==null||observed!=previousLayout)
        }
        // Once the new layout exists, preserve the original OS-event and Compose
        // synchronization before the strict bounds, pixel, and physical-tap checks.
        automation.waitForIdle(400,8000)
        compose.waitForIdle()
        val bounds=currentImeBounds()
        check(bounds!=null){"Actual software keyboard disappeared for $label"}
        check(previousLayout==null||bounds!=previousLayout){"IME did not transition from the old text layout for $label: $previousLayout"}
        if(previousLayout!=null)android.util.Log.i("TUX_NATIVE_QA","real IME geometry transition: $previousLayout -> $bounds")
        android.util.Log.i("TUX_NATIVE_QA","real IME visible: $label $bounds")
        return bounds
    }
    // Compare the actual Compose layout's screen coordinates with the OS IME rectangle.
    // positionOnScreen is a physical-screen coordinate, unlike assertIsDisplayed/boundsInRoot.
    private fun footerBoundsAboveIme(label:String,ime:Rect):Rect{
        val node=compose.onNodeWithText(label).assertIsDisplayed().fetchSemanticsNode()
        val bounds=compose.runOnIdle{
            val p=node.positionOnScreen
            check(p.x.isFinite()&&p.y.isFinite()){"Missing actual screen coordinates for $label"}
            Rect(kotlin.math.floor(p.x).toInt(),kotlin.math.floor(p.y).toInt(),
                kotlin.math.ceil(p.x+node.size.width).toInt(),kotlin.math.ceil(p.y+node.size.height).toInt())
        }
        check(!bounds.isEmpty&&bounds.top>=0&&bounds.left>=0&&bounds.right<=ime.right&&bounds.bottom<=ime.top){
            "$label screen bounds $bounds overlap software keyboard $ime"
        }
        android.util.Log.i("TUX_NATIVE_QA","real footer above IME: $label $bounds vs $ime")
        return bounds
    }
    // Independently verify the real screenshot has visible rendered content in both measured
    // button rectangles; a blank / fully occluded uniform region cannot satisfy this check.
    private fun captureImeFooter(name:String,vararg buttons:Rect){
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val directory=File(context.filesDir,"native-qa").apply{mkdirs()}
        val bitmap=requireNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        buttons.forEach{bounds->
            check(bounds.left>=0&&bounds.top>=0&&bounds.right<=bitmap.width&&bounds.bottom<=bitmap.height)
            val colors=mutableMapOf<Int,Int>()
            for(y in bounds.top until bounds.bottom)for(x in bounds.left until bounds.right){
                val color=bitmap.getPixel(x,y)
                colors[color]=(colors[color]?:0)+1
            }
            val area=bounds.width()*bounds.height()
            val foreground=area-(colors.values.maxOrNull()?:area)
            check(foreground>=maxOf(8,area/400)){"Rendered footer missing at $bounds in $name"}
            android.util.Log.i("TUX_NATIVE_QA","real footer screenshot pixels: $name $bounds non-background=$foreground")
        }
        File(directory,name+".png").outputStream().use{out->check(bitmap.compress(Bitmap.CompressFormat.PNG,100,out))}
    }
    private fun tapScreen(bounds:Rect){
        val automation=InstrumentationRegistry.getInstrumentation().uiAutomation
        val x=bounds.centerX();val y=bounds.centerY()
        // The Android input command produces an actual touch stream in screen coordinates,
        // including the display override. It does not invoke Compose semantics.
        val command="input tap $x $y"
        val output=ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand(command))
            .bufferedReader().use{it.readText()}
        check(output.isBlank()){"Actual screen tap error: $output"}
        android.util.Log.i("TUX_NATIVE_QA","real screen tap: $x,$y")
    }
    private fun capture(name:String){
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val directory=File(context.filesDir,"native-qa").apply{mkdirs()}
        val bitmap=requireNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot())
        if(name in setOf("01-home-light","02-orders","05-inventory-form"))checkBrandPixels(bitmap,name)
        File(directory,name+".png").outputStream().use{out->check(bitmap.compress(Bitmap.CompressFormat.PNG,100,out))}
    }
    private fun checkBrandPixels(bitmap:Bitmap,name:String){
        val oldMaterialPurple=setOf(0xFFF3EDF7.toInt(),0xFFE8DEF8.toInt(),0xFFECE6F0.toInt(),0xFF211F26.toInt(),0xFF4A4458.toInt())
        var oldPixels=0;var errorPixels=0
        for(y in 0 until bitmap.height step 3)for(x in 0 until bitmap.width step 3){
            val color=bitmap.getPixel(x,y)
            if(color in oldMaterialPurple)oldPixels++
            if(color==0xFFFFF0F1.toInt())errorPixels++
        }
        check(oldPixels<10){"Default purple Material tint visible on $name"}
        if(name=="02-orders")check(errorPixels<10){"Active order shown with error-color background"}
    }
    @OptIn(ExperimentalTestApi::class)
    private fun captureDarkHome(){
        // Compose captureToImage synchronizes with actual rendered output, not merely semantics.
        compose.waitForIdle()
        val bitmap=compose.onRoot().captureToImage().asAndroidBitmap()
        checkBrandPixels(bitmap,"06-home-dark")
        var dark=0;var light=0;var samples=0
        val colors=mutableSetOf<Int>()
        for(y in 0 until bitmap.height step 3)for(x in 0 until bitmap.width step 3){
            val color=bitmap.getPixel(x,y)
            val luminance=(android.graphics.Color.red(color)*299+android.graphics.Color.green(color)*587+android.graphics.Color.blue(color)*114)/1000
            samples++;colors.add(color)
            if(luminance<85)dark++
            if(luminance>180)light++
        }
        check(colors.size>=20&&dark>samples*0.45&&light>samples*0.002){"Dark Home screenshot is blank or not dark"}
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val dir=File(context.filesDir,"native-qa").apply{mkdirs()}
        File(dir,"06-home-dark.png").outputStream().use{out->check(bitmap.compress(Bitmap.CompressFormat.PNG,100,out))}
    }
    private fun withDiagnostics(name:String,block:()->Unit){
        try{block()}catch(failure:Throwable){
            val context=InstrumentationRegistry.getInstrumentation().targetContext
            val dir=File(context.filesDir,"native-qa").apply{mkdirs()}
            // Multiple dialog roots must not prevent the original failure stack being saved.
            val semantics=runCatching{compose.onRoot().printToString()}.getOrElse{"Semantics unavailable: "+it.message}
            runCatching { File(dir,"failure-$name.txt").writeText(failure.stackTraceToString()+"\n"+semantics) }
            runCatching { capture("failure-$name") }
            throw failure
        }
    }
    @Test fun loginAndOpenRealNativeWorkspaces()=withDiagnostics("light"){
        val client=api()
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        capturePopulatedWorkspace("01-home-light")
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        compose.onNodeWithText("Orders").performClick()
        scrollToLoadedWorkspace(Destination.ORDERS,"#12")
        compose.onNodeWithText("#12").assertIsDisplayed()
        capturePopulatedWorkspace("02-orders")
        compose.onNodeWithText("#12").assertIsDisplayed()
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNodeWithText("Order history").assertIsDisplayed()
        capturePopulatedWorkspace("02-orders-top")
        compose.onNodeWithText("Catalog").performClick()
        scrollToLoadedWorkspace(Destination.CATALOG,"Burgers")
        compose.onNodeWithText("Burgers").performClick()
        scrollToLoadedWorkspace(Destination.CATALOG,"QA Smash");compose.onNodeWithText("QA Smash").assertIsDisplayed();capture("03-catalog")
        compose.onNodeWithText("Inventory").performClick()
        scrollToLoadedWorkspace(Destination.INVENTORY,"QA Beef")
        compose.onNodeWithText("QA Beef").assertIsDisplayed();capture("04-inventory")
        scrollToLoadedWorkspace(Destination.INVENTORY,"Add item")
        compose.onNodeWithText("Add item").performClick()
        compose.onNodeWithText("Add inventory item").assertIsDisplayed()
        compose.onNodeWithText("Low-stock limit").assertIsDisplayed()
        compose.onAllNodesWithText("Low-stock limit ()").assertCountEquals(0)
        capture("05-inventory-form")
        // Use a real touch to request platform IME, then independently verify its OS window.
        compose.onNodeWithText("Item name").performTouchInput{click()}
        awaitVisibleIme("inventory item name")
        compose.onNode(hasSetTextAction() and isFocused()).performTextInput("QA draft")
        compose.onNodeWithText("QA draft").assertIsDisplayed()
        val draftIme=awaitVisibleIme("inventory draft")
        val draftCancel=footerBoundsAboveIme("Cancel",draftIme)
        val draftSave=footerBoundsAboveIme("Save",draftIme)
        captureImeFooter("05-inventory-keyboard",draftCancel,draftSave)
        // Scroll the real dialog while the software keyboard is shown; test lower input and footer.
        compose.onNodeWithText("Unit cost (optional)").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Unit cost (optional)").performTouchInput{click()}
        val lowerIme=awaitVisibleIme("inventory unit cost",previousLayout=draftIme)
        compose.onNodeWithText("Unit cost (optional)").assertIsDisplayed()
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsDisplayed()
        val cancelBounds=footerBoundsAboveIme("Cancel",lowerIme)
        val saveBounds=footerBoundsAboveIme("Save",lowerIme)
        captureImeFooter("05-inventory-keyboard-lower",cancelBounds,saveBounds)
        val beforeTapIme=awaitVisibleIme("inventory cancel tap",previousLayout=draftIme)
        val physicalCancel=footerBoundsAboveIme("Cancel",beforeTapIme)
        tapScreen(physicalCancel)
        // UiAutomation injection returns before the Compose dialog has necessarily left composition.
        compose.waitUntil(5000){compose.onAllNodesWithText("Add inventory item").fetchSemanticsNodes().isEmpty()}
        compose.onAllNodesWithText("Add inventory item").assertCountEquals(0)
    }
    @Test fun actualNativeHomeDarkMode()=withDiagnostics("dark"){
        val client=api(90000L)
        compose.setContent{TuxTheme(true){NativeAdminRoot(client,true){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        compose.onNodeWithText("EGP 900.00").assertIsDisplayed()
        captureDarkHome()
    }
    @OptIn(ExperimentalTestApi::class)
    private fun capturePopulatedWorkspace(name:String){
        compose.waitForIdle()
        val bitmap=compose.onRoot().captureToImage().asAndroidBitmap()
        checkBrandPixels(bitmap,name)
        var dark=0;var light=0;var samples=0
        val colors=mutableSetOf<Int>()
        for(y in 0 until bitmap.height step 3)for(x in 0 until bitmap.width step 3){
            val color=bitmap.getPixel(x,y)
            val luminance=(android.graphics.Color.red(color)*299+android.graphics.Color.green(color)*587+android.graphics.Color.blue(color)*114)/1000
            samples++;colors.add(color)
            if(luminance<85)dark++
            if(luminance>180)light++
        }
        check(colors.size>=20&&light>samples*0.45&&dark>samples*0.002){"Workspace screenshot is blank or not light"}
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val dir=File(context.filesDir,"native-qa").apply{mkdirs()}
        File(dir,name+".png").outputStream().use{out->check(bitmap.compress(Bitmap.CompressFormat.PNG,100,out))}
    }
    private fun openMoreWorkspace(destination:Destination){
        compose.onNodeWithText("More").performClick()
        compose.onNodeWithText(destination.label).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText(destination.label).performClick()
    }
    @Test fun nativeGeographicZoneEditor()=withDiagnostics("geographic"){
        val saved=java.util.concurrent.atomic.AtomicReference<JsonObject?>(null)
        val client=api(onZoneSave={saved.set(it)})
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        openMoreWorkspace(Destination.DELIVERY)
        scrollToLoadedWorkspace(Destination.DELIVERY,"QA Zone")
        compose.onNodeWithText("QA Zone").performClick()
        compose.onNodeWithTag("zone-mode-geographic").performScrollTo().assertIsSelected()
        compose.onNodeWithText("Boundary preview").performScrollTo().assertIsDisplayed()
        capture("18-geographic-preview")
        compose.onNodeWithTag("zone-edit-boundary").performScrollTo().performClick()
        compose.onNodeWithTag("zone-remove-point-2").performScrollTo().performClick()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithTag("zone-latitude").performScrollTo().performTextReplacement("29.9")
        compose.onNodeWithTag("zone-longitude").performScrollTo().performTextReplacement("31.22")
        compose.onNodeWithTag("zone-add-point").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("3 points · Keep editing or finish").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("zone-insert-point-0").performScrollTo().performClick()
        compose.onNodeWithText("4 points · Keep editing or finish").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithTag("zone-undo").performScrollTo().performClick()
        compose.onNodeWithText("3 points · Keep editing or finish").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("zone-finish").performScrollTo().assertIsEnabled().performClick()
        compose.onNodeWithText("Boundary ready · 3 points").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsEnabled()
        capture("19-geographic-valid")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(10000){saved.get()!=null}
        val body=requireNotNull(saved.get())
        check(body.long("expectedVersion")==4L&&body.string("zoneId")=="zone")
        check(deliveryPolygonPoints(body["boundary"])?.lastOrNull()?.longitude?.toPlainString()=="31.22")
        compose.waitUntil(10000){compose.onAllNodesWithText("Edit delivery zone").fetchSemanticsNodes().isEmpty()}
        saved.set(null)
        scrollToLoadedWorkspace(Destination.DELIVERY,"QA Zone")
        compose.onNodeWithText("QA Zone").performClick()
        compose.onNodeWithTag("zone-mode-manual").performScrollTo().performClick()
        compose.onNodeWithText("Saving removes geographic coverage. The zone remains available for manual POS selection.").performScrollTo().assertIsDisplayed()
        capture("20-geographic-manual")
        compose.onNodeWithText("Save").assertIsEnabled().performClick()
        compose.waitUntil(10000){saved.get()!=null}
        check(saved.get()?.get("boundary")==JsonNull)
    }
    @Test fun ownerCanConfigureBoundedCustomDeliveryAndConvertMappedZone()=withDiagnostics("custom-delivery"){
        val saved=java.util.concurrent.atomic.AtomicReference<JsonObject?>(null)
        val client=api(onZoneSave={saved.set(it)})
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        openMoreWorkspace(Destination.DELIVERY)
        scrollToLoadedWorkspace(Destination.DELIVERY,"QA Zone")
        compose.onNodeWithText("QA Zone").performClick()
        compose.onNodeWithTag("zone-custom-fee").assertDoesNotExist()
        compose.onNodeWithTag("zone-mode-manual").performScrollTo().performClick()
        compose.onNodeWithTag("zone-custom-fee").performScrollTo().performClick()
        compose.onNodeWithText("Maximum custom fee (EGP)").performScrollTo().assertIsDisplayed()
        compose.onNodeWithTag("zone-fee").performScrollTo().performTextReplacement("0")
        compose.onNodeWithText("Save").assertIsNotEnabled()
        compose.onNodeWithTag("zone-fee").performTextReplacement("75")
        compose.onNodeWithText("Save").assertIsEnabled()
        capture("21-custom-delivery")
        compose.onNodeWithText("Save").performClick()
        compose.waitUntil(10000){saved.get()!=null}
        check(saved.get()?.bool("customFeeAllowed")==true&&saved.get()?.long("feeMinor")==7500L&&saved.get()?.get("boundary")==JsonNull)
        check(saved.get()?.long("expectedVersion")==4L)
        compose.waitUntil(10000){compose.onAllNodesWithText("Edit delivery zone").fetchSemanticsNodes().isEmpty()}
        saved.set(null)
        scrollToLoadedWorkspace(Destination.DELIVERY,"QA Outside")
        compose.onNodeWithText("QA Outside").performClick()
        compose.onNodeWithTag("zone-custom-fee").performScrollTo().assertIsOn()
        compose.onNodeWithTag("zone-custom-fee").performClick()
        compose.onNodeWithText("Delivery fee").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Save").assertIsEnabled().performClick()
        compose.waitUntil(10000){saved.get()!=null}
        check(saved.get()?.bool("customFeeAllowed")==false&&saved.get()?.get("boundary")==JsonNull)
        check(saved.get()?.string("zoneId")=="outside"&&saved.get()?.long("expectedVersion")==6L)
    }
    @Test fun remainingNativeWorkspaces()=withDiagnostics("extended"){
        val client=api()
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        compose.onNodeWithTag("tux-brand-logo").assertIsDisplayed()
        openMoreWorkspace(Destination.PURCHASING)
        scrollToLoadedWorkspace(Destination.PURCHASING,"QA Supplier")
        compose.onNodeWithText("QA Supplier").assertIsDisplayed()
        capturePopulatedWorkspace("07-purchasing")
        openMoreWorkspace(Destination.CUSTOMERS)
        scrollToLoadedWorkspace(Destination.CUSTOMERS,"QA Customer")
        compose.onNodeWithText("QA Customer").assertIsDisplayed()
        compose.onNodeWithText("1 order").assertIsDisplayed()
        compose.onAllNodesWithText("1 orders").assertCountEquals(0)
        capturePopulatedWorkspace("08-customers")
        compose.onNodeWithTag("workspace-ready-CUSTOMERS").performScrollToNode(hasText(ONLINE_ACCOUNTS_TAB))
        compose.onNodeWithText(ONLINE_ACCOUNTS_TAB).performClick()
        scrollToLoadedWorkspace(Destination.CUSTOMERS,"Online Mona")
        scrollToLoadedWorkspace(Destination.CUSTOMERS,"Online Nour")
        scrollToLoadedWorkspace(Destination.CUSTOMERS,"Online Mona")
        capturePopulatedWorkspace("08-online-accounts")
        compose.onNodeWithText("Online Mona").performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Saved addresses").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("First street").assertExists()
        compose.onNodeWithText("Second street").assertExists()
        compose.onNodeWithText("ON-14").assertExists()
        compose.onNodeWithText("ON-14").performScrollTo().assertIsDisplayed()
        compose.waitForIdle();capture("08-online-account-detail")
        compose.onNodeWithContentDescription("Back").performClick()
        openMoreWorkspace(Destination.STAFF)
        scrollToLoadedWorkspace(Destination.STAFF,"QA Worker")
        compose.onNodeWithText("QA Worker").assertIsDisplayed()
        capturePopulatedWorkspace("09-staff")
        openMoreWorkspace(Destination.DELIVERY)
        scrollToLoadedWorkspace(Destination.DELIVERY,"QA Zone")
        compose.onNodeWithText("QA Zone").assertIsDisplayed()
        capturePopulatedWorkspace("10-delivery")
        openMoreWorkspace(Destination.FINANCE)
        scrollToLoadedWorkspace(Destination.FINANCE,"Cash")
        compose.onNodeWithText("Cash").assertIsDisplayed()
        capturePopulatedWorkspace("11-finance")
        openMoreWorkspace(Destination.REPORTS)
        compose.waitUntil(10000){compose.onAllNodesWithText("Net sales").fetchSemanticsNodes().isNotEmpty()}
        scrollToLoadedWorkspace(Destination.REPORTS,"Net sales")
        compose.onNodeWithText("Net sales").assertIsDisplayed()
        capturePopulatedWorkspace("12-reports")
        compose.onNodeWithTag("workspace-ready-REPORTS").performScrollToIndex(0)
        compose.onNodeWithText("Sales").assertIsDisplayed()
        capturePopulatedWorkspace("12-reports-top")
        openMoreWorkspace(Destination.WHATSAPP)
        compose.waitUntil(10000){compose.onAllNodesWithText("Not connected").fetchSemanticsNodes().isNotEmpty()}
        scrollToLoadedWorkspace(Destination.WHATSAPP,"Not connected")
        compose.onNodeWithText("Not connected").assertIsDisplayed()
        compose.onAllNodesWithText("No results").assertCountEquals(0)
        capturePopulatedWorkspace("13-whatsapp")
    }
}

package com.tux.admin

import androidx.compose.ui.test.*
import androidx.compose.material3.Surface
import androidx.compose.material3.MaterialTheme
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import android.graphics.Bitmap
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
    private val session="""{"principal":{"employeeId":"qa-owner","businessId":"qa-business","displayName":"QA Owner","role":"OWNER","permissions":["orders.view","catalog.view","inventory.view","purchasing.view","purchasing.manage","staff.view","finance.view","reports.view","customers.view","delivery.view","whatsapp.view"],"shopIds":["qa-shop"]},"csrfToken":"qa"}"""
    private fun api():NativeAdminClient{
        val storage=object:TokenStorage{
            private var value:String?=null
            override fun read()=value
            override fun write(token:String){value=token}
            override fun clear(){value=null}
        }
        return NativeAdminClient(AdminOrigin("https://native-fixture.invalid"),storage,NativeTransport{uri,_,_,_->
            val result=when(uri.path){
                "/api/admin/login","/api/admin/session"->session
                "/api/admin/reports"->if(uri.query.contains("view=home"))"""{"ok":true,"shopId":"qa-shop","netSalesMinor":125000,"paidOrderCount":4,"activeOrderCount":2,"pendingOnlineCount":1,"lowStockCount":1,"outOfStockCount":0,"staff":[{"id":"worker","name":"QA Worker"}],"paymentMethods":[],"day":{"status":"OPEN"}}"""else """{"reports":[]}"""
                "/api/admin/orders"->if(uri.query.contains("kpis"))"""{"orderCount":4,"activeOrderCount":2,"netSalesMinor":125000}"""else """{"rows":[{"id":"order","displayOrderLabel":"#12","customerName":"QA Customer","totalMinor":12500,"status":"ACTIVE"}]}"""
                "/api/admin/inventory"->"""{"items":[{"id":"item","name":"QA Beef","unitLabel":"kg","trackingMode":"RECIPE_TRACKED","availableMicros":1250000,"lowStockThresholdMicros":1000000,"definitionVersion":1}]}"""
                "/api/admin/catalog"->"""{"currentPublishVersion":1,"categories":[{"id":"cat","name":"Burgers"}],"products":[{"id":"product","name":"QA Smash","categoryId":"cat","priceMinor":9500,"active":true,"soldOut":false}]}"""
                "/api/admin/customers"->"""{"customers":[{"id":"customer","displayName":"QA Customer","normalizedPhone":"01000000000","orderCount":1,"lifetimeSpendMinor":12500}],"matchingCustomers":1}"""
                "/api/admin/purchasing"->"""{"purchases":[],"suppliers":[],"inventoryItems":[]}"""
                "/api/admin/finance"->"""{"accounts":[{"id":"cash","name":"Cash","balanceMinor":125000}],"moneyPosition":{"totalTrackedMoneyMinor":125000}}"""
                "/api/admin/staff"->"""{"employees":{"rows":[{"id":"employee","displayName":"QA Worker","role":"STAFF","active":true}]}}"""
                "/api/admin/delivery"->"""{"zones":[{"id":"zone","name":"QA Zone","feeMinor":2500,"active":true}]}"""
                "/api/admin/whatsapp"->"""{"view":"overview","shopId":"qa-shop","configured":false,"health":"UNKNOWN","rows":[]}"""
                else->"""{"ok":true}"""
            }
            NativeResponse(200,result.toByteArray(),"application/json",if(uri.path.endsWith("login"))listOf("tux_admin_session="+"a".repeat(64)+"; Secure; HttpOnly")else emptyList())
        })
    }
    @OptIn(ExperimentalTestApi::class)
    private fun scrollToLoadedWorkspace(destination:Destination, text:String){
        val tag="workspace-ready-${destination.name}"
        compose.waitUntil(10000){compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag(tag).performScrollToNode(hasText(text))
        compose.onNodeWithText(text).assertIsDisplayed()
    }
    private fun capture(name:String){
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val directory=File(context.filesDir,"native-qa").apply{mkdirs()}
        File(directory,name+".png").outputStream().use{out->check(requireNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()).compress(Bitmap.CompressFormat.PNG,100,out))}
    }
    @Test fun loginAndOpenRealNativeWorkspaces(){
        val client=api()
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        capture("01-home-light")
        compose.onNodeWithText("Orders").performClick()
        scrollToLoadedWorkspace(Destination.ORDERS,"#12")
        compose.onNodeWithText("#12").assertIsDisplayed();capture("02-orders")
        compose.onNodeWithText("Catalog").performClick()
        scrollToLoadedWorkspace(Destination.CATALOG,"Burgers")
        compose.onNodeWithText("Burgers").performClick()
        scrollToLoadedWorkspace(Destination.CATALOG,"QA Smash");compose.onNodeWithText("QA Smash").assertIsDisplayed();capture("03-catalog")
        compose.onNodeWithText("Inventory").performClick()
        scrollToLoadedWorkspace(Destination.INVENTORY,"QA Beef")
        compose.onNodeWithText("QA Beef").assertIsDisplayed();capture("04-inventory")
        scrollToLoadedWorkspace(Destination.INVENTORY,"Add item")
        compose.onNodeWithText("Add item").performClick()
        compose.onNodeWithText("Add inventory item").assertIsDisplayed();capture("05-inventory-form")
        compose.onNodeWithText("Cancel").performClick()
    }
    @Test fun actualNativeHomeDarkMode(){
        val home=Json.parseToJsonElement("""{"netSalesMinor":90000,"activeOrderCount":1,"paidOrderCount":2,"pendingOnlineCount":0,"lowStockCount":0,"outOfStockCount":0,"staff":[],"day":{"status":"OPEN"}}""").jsonObject
        compose.setContent{TuxTheme(true){Surface(Modifier.fillMaxSize(),color=MaterialTheme.colorScheme.background){HomeContent(home,{_,_->})}}}
        compose.onNodeWithText("Sales today").assertIsDisplayed()
        compose.onNodeWithText("EGP 900.00").assertExists();capture("06-home-dark")
    }
}

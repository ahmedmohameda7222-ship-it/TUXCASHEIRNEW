package com.tux.admin

import androidx.compose.ui.test.*
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import android.graphics.Bitmap
import android.graphics.Rect
import android.accessibilityservice.AccessibilityServiceInfo
import android.view.accessibility.AccessibilityWindowInfo
import android.os.ParcelFileDescriptor
import java.util.concurrent.atomic.AtomicInteger
import java.io.File
import com.tux.admin.data.*
import com.tux.admin.ui.TuxTheme
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Real native Compose fixture against additive PR201 DTOs; no live origin. */
@RunWith(AndroidJUnit4::class)
class NativeOrderIdentityUiTest {
    @get:Rule val compose=createComposeRule()
    private val loginRequests=AtomicInteger(0)
    private val session="""{"principal":{"employeeId":"qa-owner","businessId":"qa-business","displayName":"QA Owner","role":"OWNER","permissions":["orders.view","finance.view","customers.view"],"shopIds":["qa-shop"]},"csrfToken":"qa"}"""
    private fun api():NativeAdminClient{
        val storage=object:TokenStorage{
            private var value:String?=null
            override fun read()=value
            override fun write(token:String){value=token}
            override fun clear(){value=null}
        }
        return NativeAdminClient(AdminOrigin("https://native-order-fixture.invalid"),storage,NativeTransport{uri,_,_,_->
            if(uri.path=="/api/admin/login")loginRequests.incrementAndGet()
            val result=when(uri.path){
                "/api/admin/login","/api/admin/session"->session
                "/api/admin/reports"->"""{"ok":true,"shopId":"qa-shop","netSalesMinor":7000,"paidOrderCount":1,"activeOrderCount":1,"pendingOnlineCount":0,"staff":[],"paymentMethods":[],"day":{"status":"OPEN"}}"""
                "/api/admin/orders"->when{
                    uri.query.contains("view=kpis")->"""{"shopId":"qa-shop","orderCount":2,"activeOrderCount":1,"netSalesMinor":7000}"""
                    uri.query.contains("view=online-requests")->"""{"shopId":"qa-shop","rows":[{"id":"request","onlineOrderNumber":"ON-1234","customerName":"QA Rejected","normalizedPhone":"01012345678","status":"REJECTED","itemsSubtotalMinor":10000,"resolvedAt":"2026-12-28T00:00:00Z","customerRejectionReason":"Kitchen unavailable","rejectionReason":"private_internal_code"}],"nextCursor":null}"""
                    uri.query.contains("orderId=order-new")->"""{"id":"order-new","displayOrderLabel":"ON-7","status":"ACTIVE","totalMinor":10000,"createdAt":"2026-12-28T23:15:00Z","items":[{"productName":"Second day burger","quantity":1,"unitPriceMinor":10000}],"payments":[]}"""
                    uri.query.contains("orderId=order-old")->"""{"id":"order-old","displayOrderLabel":"ON-7","status":"ACTIVE","totalMinor":10000,"createdAt":"2026-12-27T23:15:00Z","items":[{"productName":"First day burger","quantity":1,"unitPriceMinor":10000}],"payments":[]}"""
                    else->"""{"shopId":"qa-shop","rows":[{"id":"order-new","displayOrderNo":17,"displayOrderLabel":"ON-7","status":"ACTIVE","totalMinor":10000,"customerName":"QA Customer","createdAt":"2026-12-28T23:15:00Z"},{"id":"order-old","displayOrderNo":18,"displayOrderLabel":"ON-7","status":"ACTIVE","totalMinor":10000,"customerName":"QA Customer","createdAt":"2026-12-27T23:15:00Z"}],"nextCursor":null}"""
                }
                "/api/admin/customers"->if(uri.query.contains("view=profile"))"""{"customer":{"id":"customer","displayName":"QA Customer","normalizedPhone":"01012345678","lifetimeSpendMinor":7000,"orders":[{"id":"order","displayOrderNo":17,"displayOrderLabel":"ON-7","status":"DONE","totalMinor":10000}]}}"""else """{"customers":[{"id":"customer","displayName":"QA Customer","normalizedPhone":"01012345678","orderCount":1,"lifetimeSpendMinor":7000}],"matchingCustomers":1}"""
                "/api/admin/finance"->when{
                    uri.query.contains("view=daily-close-orders")->"""{"ok":true,"orders":[{"orderId":"order","orderNo":17,"displayOrderLabel":"ON-7","status":"DONE","createdAt":"2026-12-28T00:00:00Z","allocatedMinor":10000,"refundMinor":3000,"netMinor":7000}],"totalCount":1}"""
                    uri.query.contains("view=daily-close")->"""{"ok":true,"days":[{"businessDayId":"day","localDate":"2026-12-28","businessDayStatus":"CLOSED","netSalesMinor":7000,"orderCount":1,"paymentMethods":[],"cashExpectedMinor":7000,"cashActualMinor":7000,"cashVarianceMinor":0}]}"""
                    else->"""{"accounts":[{"id":"cash","name":"Cash","balanceMinor":7000}],"moneyPosition":{"totalTrackedMoneyMinor":7000}}"""
                }
                else->"""{"ok":true}"""
            }
            NativeResponse(200,result.toByteArray(),"application/json",if(uri.path.endsWith("login"))listOf("tux_admin_session="+"a".repeat(64)+"; Secure; HttpOnly")else emptyList())
        })
    }

    @OptIn(ExperimentalTestApi::class)
    private fun scrollWorkspace(page:Destination,text:String){
        val tag="workspace-ready-"+page.name
        compose.waitUntil(10000){compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithTag(tag).performScrollToNode(hasText(text,substring=true))
        compose.onNodeWithText(text,substring=true).assertIsDisplayed()
    }

    @OptIn(ExperimentalTestApi::class)
    private fun capture(name:String){
        compose.waitForIdle()
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        val dir=File(instrumentation.targetContext.filesDir,"native-qa").apply{mkdirs()}
        // Synchronize with the actual Compose root draw. UiAutomation may capture the preceding
        // surface frame immediately after navigation even after semantics are up to date.
        val bitmap=compose.onRoot().captureToImage().asAndroidBitmap()
        File(dir,name+".png").outputStream().use{check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it))}
    }

    /** Wait for real OS keyboard geometry before tapping, not the pre-IME Compose layout. */
    private fun submitPinWithVisibleKeyboard(){
        val automation=InstrumentationRegistry.getInstrumentation().uiAutomation
        val info=requireNotNull(automation.serviceInfo)
        info.flags=info.flags or AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
        automation.serviceInfo=info
        fun imeBounds():Rect?=automation.windows.firstOrNull{
            it.type==AccessibilityWindowInfo.TYPE_INPUT_METHOD
        }?.let{window->Rect().also(window::getBoundsInScreen)}?.takeIf{!it.isEmpty&&it.height()>40}
        compose.waitUntil(12000){imeBounds()!=null}
        automation.waitForIdle(400,8000)
        val button=compose.onNode(hasText("Sign in") and hasClickAction())
        button.performScrollTo()
        automation.waitForIdle(400,8000)
        compose.waitForIdle()
        val ime=requireNotNull(imeBounds())
        val node=button.assertIsDisplayed().assertIsEnabled().fetchSemanticsNode()
        val bounds=compose.runOnIdle{
            val p=node.positionOnScreen
            check(p.x.isFinite()&&p.y.isFinite()){"Missing actual Sign in screen coordinates"}
            Rect(kotlin.math.floor(p.x).toInt(),kotlin.math.floor(p.y).toInt(),
                kotlin.math.ceil(p.x+node.size.width).toInt(),kotlin.math.ceil(p.y+node.size.height).toInt())
        }
        check(!bounds.isEmpty&&bounds.top>=0&&bounds.left>=0&&bounds.right<=ime.right&&bounds.bottom<=ime.top){
            "Sign in screen bounds $bounds overlap software keyboard $ime"
        }
        android.util.Log.i("TUX_NATIVE_QA","real Sign in above IME: $bounds vs $ime")
        val output=ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand("input tap ${bounds.centerX()} ${bounds.centerY()}"))
            .bufferedReader().use{it.readText()}
        check(output.isBlank()){"Actual screen tap error: $output"}
        compose.waitUntil(10000){loginRequests.get()==1}
        android.util.Log.i("TUX_NATIVE_QA","exact fixture login request observed")
    }

    private fun withDiagnostics(block:()->Unit){
        try{block()}catch(failure:Throwable){
            val instrumentation=InstrumentationRegistry.getInstrumentation()
            val dir=File(instrumentation.targetContext.filesDir,"native-qa").apply{mkdirs()}
            runCatching{
                val semantics=compose.onRoot().printToString()
                File(dir,"failure-extended.txt").writeText(failure.stackTraceToString()+"\nfixture login request count="+loginRequests.get()+"\n"+semantics)
            }
            runCatching{
                val bitmap=requireNotNull(instrumentation.uiAutomation.takeScreenshot())
                File(dir,"failure-extended.png").outputStream().use{check(bitmap.compress(Bitmap.CompressFormat.PNG,100,it))}
            }
            throw failure
        }
    }

    @Test fun canonicalOrderAndRejectionAndNetAcrossNativeScreens()=withDiagnostics{
        val client=api()
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        submitPinWithVisibleKeyboard()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Orders").performClick()
        scrollWorkspace(Destination.ORDERS,"29 Dec 2026, 01:15 Cairo")
        capture("14-online-identity")
        compose.onNode(hasText("29 Dec 2026, 01:15 Cairo",substring=true) and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Second day burger").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Second day burger").assertIsDisplayed()
        compose.onNodeWithText("29 Dec 2026, 01:15 Cairo").assertIsDisplayed()
        compose.onNodeWithText("Back").performScrollTo().performClick()
        scrollWorkspace(Destination.ORDERS,"28 Dec 2026, 01:15 Cairo")
        compose.onNode(hasText("28 Dec 2026, 01:15 Cairo",substring=true) and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("First day burger").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("First day burger").assertIsDisplayed()
        compose.onNodeWithText("28 Dec 2026, 01:15 Cairo").assertIsDisplayed()
        compose.onNodeWithText("Back").performScrollTo().performClick()
        scrollWorkspace(Destination.ORDERS,"29 Dec 2026, 01:15 Cairo")
        compose.onAllNodesWithText("#17").assertCountEquals(0)
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNodeWithText("Online orders").performClick()
        scrollWorkspace(Destination.ORDERS,"ON-1234 · QA Rejected")
        compose.onNodeWithText("Kitchen unavailable",substring=true).assertIsDisplayed()
        compose.onAllNodesWithText("private_internal_code",substring=true).assertCountEquals(0)
        capture("15-rejected-reason")
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNode(hasSetTextAction()).performTextInput("on-1234")
        // Search correctness is verified after the real user dismisses Gboard.
        // On 320dp the open IME can consume the whole result viewport; keep the
        // earlier physical IME/login assertions intact and use Android Back.
        compose.waitForIdle()
        val searchAutomation=InstrumentationRegistry.getInstrumentation().uiAutomation
        searchAutomation.waitForIdle(300,5000)
        fun searchImeVisible()=searchAutomation.windows.any{it.type==AccessibilityWindowInfo.TYPE_INPUT_METHOD}
        if(searchImeVisible()){
            ParcelFileDescriptor.AutoCloseInputStream(searchAutomation.executeShellCommand("input keyevent KEYCODE_BACK")).use{it.readBytes()}
            compose.waitUntil(5000){!searchImeVisible()}
        }
        scrollWorkspace(Destination.ORDERS,"ON-1234 · QA Rejected")
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNodeWithText("Clear").performClick()

        compose.onNodeWithText("More").performClick()
        compose.onNodeWithText("Customers").performClick()
        scrollWorkspace(Destination.CUSTOMERS,"QA Customer")
        compose.onNodeWithText("QA Customer").performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("ON-7").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("ON-7").assertIsDisplayed()
        compose.onAllNodesWithText("#17").assertCountEquals(0)
        capture("16-customer-order-reference")

        compose.onNodeWithText("More").performClick()
        compose.onNodeWithText("Finance").performClick()
        scrollWorkspace(Destination.FINANCE,"Daily Close")
        compose.onNodeWithText("Daily Close").performClick()
        scrollWorkspace(Destination.FINANCE,"Total orders")
        compose.onNodeWithText("Total orders").performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("ON-7").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("ON-7").assertIsDisplayed()
        compose.onNodeWithText("Net EGP 70.00").assertIsDisplayed()
        compose.onAllNodesWithText("EGP 100.00").assertCountEquals(0)
        capture("17-finance-net")
    }
}

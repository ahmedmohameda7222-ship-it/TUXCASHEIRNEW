package com.tux.admin

import androidx.compose.ui.test.*
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import android.graphics.Bitmap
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
    private val session="""{"principal":{"employeeId":"qa-owner","businessId":"qa-business","displayName":"QA Owner","role":"OWNER","permissions":["orders.view","finance.view","customers.view"],"shopIds":["qa-shop"]},"csrfToken":"qa"}"""
    private fun api():NativeAdminClient{
        val storage=object:TokenStorage{
            private var value:String?=null
            override fun read()=value
            override fun write(token:String){value=token}
            override fun clear(){value=null}
        }
        return NativeAdminClient(AdminOrigin("https://native-order-fixture.invalid"),storage,NativeTransport{uri,_,_,_->
            val result=when(uri.path){
                "/api/admin/login","/api/admin/session"->session
                "/api/admin/reports"->"""{"ok":true,"shopId":"qa-shop","netSalesMinor":7000,"paidOrderCount":1,"activeOrderCount":1,"pendingOnlineCount":0,"staff":[],"paymentMethods":[],"day":{"status":"OPEN"}}"""
                "/api/admin/orders"->when{
                    uri.query.contains("view=kpis")->"""{"shopId":"qa-shop","orderCount":2,"activeOrderCount":1,"netSalesMinor":7000}"""
                    uri.query.contains("view=online-requests")->"""{"shopId":"qa-shop","rows":[{"id":"request","onlineOrderNumber":"ON-1234","customerName":"QA Rejected","normalizedPhone":"01012345678","status":"REJECTED","itemsSubtotalMinor":10000,"resolvedAt":"2026-12-28T00:00:00Z","customerRejectionReason":"Kitchen unavailable","rejectionReason":"private_internal_code"}],"nextCursor":null}"""
                    else->"""{"shopId":"qa-shop","rows":[{"id":"order","displayOrderNo":17,"displayOrderLabel":"ON-7","status":"ACTIVE","totalMinor":10000}],"nextCursor":null}"""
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

    @Test fun canonicalOrderAndRejectionAndNetAcrossNativeScreens(){
        val client=api()
        compose.setContent{TuxTheme(false){NativeAdminRoot(client,false){}}}
        compose.waitUntil(10000){compose.onAllNodesWithText("Enter your Admin PIN").fetchSemanticsNodes().isNotEmpty()}
        compose.onNode(hasSetTextAction()).performTextInput("1234")
        compose.onNode(hasText("Sign in") and hasClickAction()).performClick()
        compose.waitUntil(10000){compose.onAllNodesWithText("Sales today").fetchSemanticsNodes().isNotEmpty()}
        compose.onNodeWithText("Orders").performClick()
        scrollWorkspace(Destination.ORDERS,"ON-7")
        capture("14-online-identity")
        compose.onAllNodesWithText("#17").assertCountEquals(0)
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNodeWithText("Online orders").performClick()
        scrollWorkspace(Destination.ORDERS,"ON-1234 · QA Rejected")
        compose.onNodeWithText("Kitchen unavailable",substring=true).assertIsDisplayed()
        compose.onAllNodesWithText("private_internal_code",substring=true).assertCountEquals(0)
        capture("15-rejected-reason")
        compose.onNodeWithTag("workspace-ready-ORDERS").performScrollToIndex(0)
        compose.onNode(hasSetTextAction()).performTextInput("on-1234")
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

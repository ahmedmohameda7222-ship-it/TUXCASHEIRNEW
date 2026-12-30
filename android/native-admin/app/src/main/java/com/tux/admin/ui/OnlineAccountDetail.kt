package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.json.JsonObject

/** Registered Menu accounts use auth-subject identity, never a shared phone key. */
@Composable
fun OnlineAccountDetail(repo:AdminRepository,id:String,initial:JsonObject,onOrder:(String)->Unit) {
    var data by remember(id,initial){mutableStateOf(initial)}
    var orders by remember(id,initial){mutableStateOf(initial.rows("orders"))}
    var busy by remember(id,initial){mutableStateOf(false)}
    var refreshing by remember(id,initial){mutableStateOf(false)}
    var error by remember(id,initial){mutableStateOf<String?>(null)}
    var refreshWarning by remember(id,initial){mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    // The parent no longer replaces initial while this history is being paginated.
    // Re-fetch the loaded history on an account/order revision, serially with Load more.
    ForegroundAdminRefresh(repo,id,Destination.CUSTOMERS,blocked={busy||refreshing},refresh={
        if(busy||refreshing)false else {
            refreshing=true
            try{
                val limit=minOf(maxOf(orders.size,50),500)
                var next=repo.onlineAccountDetail(id,0)
                var snapshot=next.rows("orders")
                while(snapshot.size<limit&&snapshot.size<(next.long("orderCount")?:0)){
                    next=repo.onlineAccountDetail(id,snapshot.size.toLong())
                    val combined=(snapshot+next.rows("orders")).distinctBy{it.string("id")}
                    if(combined.size==snapshot.size)throw IllegalStateException("Order history page did not advance")
                    snapshot=combined
                }
                currentCoroutineContext().ensureActive()
                val shortened=orders.size>limit
                data=next;orders=snapshot;error=null
                refreshWarning=if(shortened)"History updated. Load more to continue browsing older orders." else null
                true
            }catch(e:CancellationException){throw e}catch(_:Exception){refreshWarning="Could not refresh. Showing last updated records.";false}
            finally{refreshing=false}
        }
    })
    TuxCard {
        Text(data.string("name")?:"Online account",style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold)
        Text(data.string("contactNumber")?:"—")
    }
    Text("Saved addresses",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.SemiBold)
    if(data.rows("addresses").isEmpty()) Text("No saved addresses",color=MaterialTheme.colorScheme.onSurfaceVariant)
    data.rows("addresses").forEach{address->
        TuxCard {
            Text(address.string("address")?:"Address",style=MaterialTheme.typography.titleMedium)
            Text(listOfNotNull(address.string("buildingNumber")?.let{"Building $it"},address.string("apartmentNumber")?.let{"Apartment $it"}).joinToString(" · "))
            address.string("landmark")?.let{Text(it,color=MaterialTheme.colorScheme.onSurfaceVariant)}
        }
    }
    refreshWarning?.let{Text(it,style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)}
    val count=data.long("orderCount")
    if(count!=null&&repo.api.session?.permits("orders.view")==true){
        Text("Order history ($count)",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.SemiBold)
        if(orders.isEmpty())Text("No online orders",color=MaterialTheme.colorScheme.onSurfaceVariant)
        orders.forEach{order->
            ListRow(order.string("orderNumber")?:"Order", order.string("createdAt")?.take(10), money(order.long("totalMinor")),humanize(order.string("status")), onClick=order.string("orderId")?.let{orderId->{onOrder(orderId)}})
        }
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
        if(orders.size<count) OutlinedButton(modifier=Modifier.fillMaxWidth(),enabled=!busy&&!refreshing,onClick={
            busy=true;error=null;scope.launch{
                try{
                    val next=repo.onlineAccountDetail(id,orders.size.toLong())
                    currentCoroutineContext().ensureActive()
                    val combined=(orders+next.rows("orders")).distinctBy{it.string("id")}
                    if(combined.size==orders.size&&combined.size<(next.long("orderCount")?:0)) throw IllegalStateException("Order history page did not advance")
                    orders=combined;data=next
                }catch(e:CancellationException){throw e}catch(e:Exception){error=readableError(e)}finally{busy=false}
            }
        }) {Text(if(busy)"Loading…" else "Load more orders")}
    }
}

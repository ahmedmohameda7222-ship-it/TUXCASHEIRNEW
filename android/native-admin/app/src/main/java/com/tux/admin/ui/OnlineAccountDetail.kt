package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject

/** Registered Menu accounts use auth-subject identity, never a shared phone key. */
@Composable
fun OnlineAccountDetail(repo:AdminRepository,id:String,initial:JsonObject,onOrder:(String)->Unit) {
    var data by remember(id,initial){mutableStateOf(initial)}
    var orders by remember(id,initial){mutableStateOf(initial.rows("orders"))}
    var busy by remember(id){mutableStateOf(false)}
    var error by remember(id){mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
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
    val count=data.long("orderCount")
    if(count!=null&&repo.api.session?.permits("orders.view")==true){
        Text("Order history ($count)",style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.SemiBold)
        if(orders.isEmpty())Text("No online orders",color=MaterialTheme.colorScheme.onSurfaceVariant)
        orders.forEach{order->
            ListRow(order.string("orderNumber")?:"Order", order.string("createdAt")?.take(10), money(order.long("totalMinor")),humanize(order.string("status")), onClick=order.string("orderId")?.let{orderId->{onOrder(orderId)}})
        }
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
        if(orders.size<count) OutlinedButton(modifier=Modifier.fillMaxWidth(),enabled=!busy,onClick={
            busy=true;error=null;scope.launch{
                try{
                    val next=repo.onlineAccountDetail(id,orders.size.toLong())
                    val combined=(orders+next.rows("orders")).distinctBy{it.string("id")}
                    if(combined.size==orders.size&&combined.size<(next.long("orderCount")?:0)) throw IllegalStateException("Order history page did not advance")
                    orders=combined;data=next
                }catch(e:Exception){error=readableError(e)}finally{busy=false}
            }
        }) {Text(if(busy)"Loading…" else "Load more orders")}
    }
}

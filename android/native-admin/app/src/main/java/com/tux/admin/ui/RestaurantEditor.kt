package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

@Composable fun RestaurantEditor(repo:AdminRepository,onClose:()->Unit,onSaved:()->Unit){
    var state by remember{mutableStateOf<JsonObject?>(null)};var loading by remember{mutableStateOf(true)}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    var section by remember{mutableStateOf("Status")}
    var name by remember{mutableStateOf("")};var address by remember{mutableStateOf("")};var phone by remember{mutableStateOf("")}
    var locationAddress by remember{mutableStateOf("")};var latitude by remember{mutableStateOf("")};var longitude by remember{mutableStateOf("")}
    var closed by remember{mutableStateOf(false)};var paused by remember{mutableStateOf(false)}
    var service by remember{mutableStateOf("OPEN")};var weekday by remember{mutableStateOf("0")};var openTime by remember{mutableStateOf("")};var closeTime by remember{mutableStateOf("")};var active by remember{mutableStateOf(true)}
    val scope=rememberCoroutineScope()
    val canRelease=repo.api.session?.let{it.isOwner&&it.permits("delivery.manage")}==true
    var deliveryRelease by remember{mutableStateOf<PublicDeliveryRelease?>(null)}
    var deliveryError by remember{mutableStateOf(false)}
    var emergency by remember{mutableStateOf(false)}
    suspend fun loadDelivery(){
        deliveryRelease=null
        if(canRelease){
            try{deliveryRelease=repo.publicDeliveryRelease();deliveryError=false}
            catch(e:kotlinx.coroutines.CancellationException){throw e}
            catch(e:Exception){deliveryError=true}
        }
    }

    suspend fun load(){
        loading=true
        try{
            val loaded=repo.settings();val shop=requireNotNull(loaded.obj("shop"))
            require(shop.string("id")==repo.api.session?.shopId){"Restaurant scope mismatch"}
            state=loaded
            name=shop.string("name").orEmpty();address=shop.string("address").orEmpty();phone=shop.string("contactPhone").orEmpty()
            locationAddress=address
            latitude=(shop["latitude"] as? JsonPrimitive)?.takeUnless{it==JsonNull}?.content.orEmpty()
            longitude=(shop["longitude"] as? JsonPrimitive)?.takeUnless{it==JsonNull}?.content.orEmpty()
            closed=shop.bool("temporaryClosed")==true;paused=shop.bool("onlineOrdersPaused")==true
        }catch(e:Exception){error=readableError(e)}finally{loading=false}
    }
    LaunchedEffect(Unit){load();loadDelivery()}
    val row=state?.rows("weeklyHours")?.find{it.string("serviceKind")==service&&it.long("dayOfWeek")==weekday.toLongOrNull()}
    LaunchedEffect(section,service,weekday,state){openTime=row?.string("opensLocal")?.take(5).orEmpty();closeTime=row?.string("closesLocal")?.take(5).orEmpty();active=row?.bool("active")?:true}
    val point=DeliveryZonePoint.parse(latitude,longitude)
    val statusChanged=state?.obj("shop")?.let{closed!=(it.bool("temporaryClosed")==true)||paused!=(it.bool("onlineOrdersPaused")==true)}==true
    val validTime=Regex("^([01][0-9]|2[0-3]):[0-5][0-9]$")
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("Manage restaurant")},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        if(loading)LoadingCards()else{
            SelectChoice("Restaurant settings",(listOf("Status","Contact","Weekly hours")+if(canRelease)listOf("Location")else emptyList()).map{it to it},section,{section=it},!busy)
            when(section){
                "Status"->{
                    state?.obj("shop")?.string("address")?.let{Text(it,style=MaterialTheme.typography.bodyMedium)}
                    LabelSwitch("Temporarily closed",closed,!busy&&state!=null){closed=it}
                    if(canRelease){
                        LabelSwitch("Pause online delivery",deliveryRelease?.let{!it.enabled}?:true,!busy&&deliveryRelease!=null&&!deliveryError&&state?.obj("shop")?.bool("active")==true,testTag="public-delivery-pause"){pause->
                            deliveryRelease?.let{current->
                                busy=true;scope.launch{
                                    error=null
                                    try{deliveryRelease=repo.updatePublicDeliveryRelease(current,!pause)}
                                    catch(e:kotlinx.coroutines.CancellationException){throw e}
                                    catch(e:Exception){error=readableError(e);loadDelivery()}
                                    finally{busy=false}
                                }
                            }
                        }
                        Text("Does not pause Pickup. Other availability rules still apply. Changes save immediately.",style=MaterialTheme.typography.bodySmall)
                        if(deliveryRelease==null&&!deliveryError)Text("Checking delivery availability…",style=MaterialTheme.typography.bodySmall)
                        if(deliveryError){
                            Text("Delivery availability could not be loaded.",color=MaterialTheme.colorScheme.error)
                            TextButton(enabled=!busy,onClick={scope.launch{loadDelivery()}}){Text("Retry")}
                        }
                    }
                    TextButton(onClick={emergency=!emergency},enabled=!busy){Text(if(emergency)"Hide emergency online controls" else "Emergency online controls")}
                    if(emergency){
                        LabelSwitch("Pause all online ordering",paused,!busy&&state!=null,testTag="all-online-pause"){paused=it}
                        Text("Pauses both Pickup and Delivery.",style=MaterialTheme.typography.bodySmall)
                    }
                }
                "Contact"->{
                    Input(name,"Restaurant name",{name=it},!busy);Input(address,"Address",{address=it},!busy);Input(phone,"Contact number",{phone=it},!busy)
                    val shop=state?.obj("shop")
                    val point=shop?.let{DeliveryZonePoint.parse((it["latitude"] as? JsonPrimitive)?.content.orEmpty(),(it["longitude"] as? JsonPrimitive)?.content.orEmpty())}
                    Text(if(point!=null)"Confirmed restaurant reference: ${point.latitude.toPlainString()}, ${point.longitude.toPlainString()}" else "Restaurant map reference not set.",style=MaterialTheme.typography.bodySmall)
                    Text("Use the Admin delivery map to set the exact location or draw street-map boundaries.",style=MaterialTheme.typography.bodySmall)
                }
                "Location"->{
                    Text("Restaurant reference",style=MaterialTheme.typography.titleMedium)
                    Text("Enter the verified address and location together. For street-map search and drawing, use the Admin delivery map.",style=MaterialTheme.typography.bodySmall)
                    Input(locationAddress,"Restaurant address",{locationAddress=it.take(500)},!busy)
                    Input(latitude,"Verified latitude",{latitude=it.take(40)},!busy)
                    Input(longitude,"Verified longitude",{longitude=it.take(40)},!busy)
                    if(point==null&&latitude.isNotBlank()&&longitude.isNotBlank())Text("Enter valid coordinates.",color=MaterialTheme.colorScheme.error)
                }
                else->{
                    SelectChoice("Service",listOf("OPEN" to "Restaurant","ONLINE" to "Online orders","DELIVERY" to "Delivery"),service,{service=it},!busy)
                    SelectChoice("Day",listOf("Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday").mapIndexed{i,d->"$i" to d},weekday,{weekday=it},!busy)
                    Input(openTime,"Opens (HH:MM)",{openTime=it.take(5)},!busy)
                    Input(closeTime,"Closes (HH:MM)",{closeTime=it.take(5)},!busy)
                    LabelSwitch("Active",active,!busy){active=it}
                    if(openTime.isNotBlank()&&closeTime.isNotBlank()&&closeTime<openTime)Text("Closes the next day.",style=MaterialTheme.typography.bodySmall)
                }
            }
        }
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&!loading&&state!=null&&(section!="Status"||statusChanged)&&(section!="Contact"||name.isNotBlank())&&(section!="Location"||point!=null&&locationAddress.isNotBlank())&&(section!="Weekly hours"||validTime.matches(openTime)&&validTime.matches(closeTime)),onClick={
        busy=true;scope.launch{
            try{
                val current=requireNotNull(state);val shop=requireNotNull(current.obj("shop"))
                if(section=="Location")repo.confirmRestaurantLocation(current,locationAddress,requireNotNull(point))
                else repo.api.versionedCommand("/api/admin/settings",when(section){"Status"->"shop.operational-state.update";"Contact"->"shop.identity.update";else->"shop.weekly-hours.upsert"},buildJsonObject{
                    put("expectedSettingsVersion",requireNotNull(current.long("settingsVersion")))
                    when(section){
                        "Status"->{put("temporaryClosed",closed);put("onlineOrdersPaused",paused)}
                        "Contact"->{put("publishRestaurant",true);put("name",name.trim());put("address",address.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull);put("contactPhone",phone.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull);put("latitude",shop["latitude"]?:JsonNull);put("longitude",shop["longitude"]?:JsonNull)
                            put("expectedIdentity",buildJsonObject{listOf("name","address","contactPhone","latitude","longitude").forEach{k->put(k,shop[k]?:JsonNull)}})}
                        else->{put("publishRestaurant",true);put("hoursId",row?.string("id")?.let(::JsonPrimitive)?:JsonNull);put("serviceKind",service);put("dayOfWeek",weekday.toInt());put("opensLocal",openTime);put("closesLocal",closeTime);put("active",active)
                            put("expectedRow",row?.let{r->buildJsonObject{listOf("serviceKind","dayOfWeek","opensLocal","closesLocal","active").forEach{k->put(k,r[k]?:JsonNull)}}}?:JsonNull)}
                    }
                });onSaved()
            }catch(e:Exception){error=readableError(e)}finally{busy=false}
        }
    }){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Close")}})
}

package com.tux.admin.data

import kotlinx.serialization.json.*
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

fun cairoOrderRange(from:String?,to:String?):Map<String,String>{
    if(from==null||to==null)return emptyMap()
    val start=LocalDate.parse(from);val end=LocalDate.parse(to)
    require(!end.isBefore(start)){"Choose a valid date range"}
    val zone=ZoneId.of("Africa/Cairo")
    return mapOf("from" to start.atStartOfDay(zone).toInstant().toString(),
        "to" to end.plusDays(1).atStartOfDay(zone).toInstant().minusNanos(1000).toString())
}

enum class Destination(val label: String, val permission: String?, val glyph: String) {
    HOME("Home", null, "⌂"),
    ORDERS("Orders", "orders.view", "▤"),
    CATALOG("Catalog", "catalog.view", "▦"),
    INVENTORY("Inventory", "inventory.view", "◫"),
    PURCHASING("Purchasing", "purchasing.view", "＋"),
    CUSTOMERS("Customers", "customers.view", "◉"),
    STAFF("Staff", "staff.view", "♧"),
    DELIVERY("Delivery", "delivery.view", "↗"),
    FINANCE("Finance", "finance.view", "▥"),
    REPORTS("Reports", "reports.view", "▧"),
    WHATSAPP("WhatsApp", "whatsapp.view", "▱"),
    MORE("More", null, "⋯"),
}

const val ONLINE_ACCOUNTS_TAB = "Online Accounts"
const val ONLINE_ACCOUNT_PREFIX = "online-account:"
private val accountIdPattern = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
fun onlineAccountDetailId(id:String):String { require(accountIdPattern.matches(id));return ONLINE_ACCOUNT_PREFIX+id }

/** Private, owner-scoped release state. Never conflate it with Pickup availability. */
data class PublicDeliveryRelease(val enabled:Boolean,val version:Long) {
    init { require(version in 0..9007199254740991L) }
    companion object {
        fun parse(result:JsonObject):PublicDeliveryRelease {
            val value=(result["enabled"] as? JsonPrimitive)?.takeUnless{it.isString}?.booleanOrNull
            val version=(result["version"] as? JsonPrimitive)?.takeUnless{it.isString}?.longOrNull
            return PublicDeliveryRelease(requireNotNull(value){"Delivery state unavailable"},requireNotNull(version){"Delivery version unavailable"})
        }
    }
}

data class Workspace(val summary: JsonObject, val rows: List<JsonObject>, val nextCursor: String? = null, val nextOffset: Long? = null)
class AdminRepository(val api: NativeAdminClient) {
    private fun scope(extra: Map<String, String> = emptyMap()): Map<String, String> =
        mapOf("shopId" to requireNotNull(api.session).shopId) + extra
    private suspend fun call(name: String, extra: Map<String, String> = emptyMap()): JsonObject =
        api.read("/api/admin/$name", scope(extra)).also{result->
            result.string("shopId")?.let{require(it==api.session?.shopId){"Restaurant scope mismatch"}}
        }
    suspend fun home(): JsonObject = call("reports", mapOf("view" to "home"))
    internal suspend fun revisions():Map<String,String> {
        val shopId=requireNotNull(api.session).shopId
        return AdminRevisionSnapshot.parse(api.read("/api/admin/session",mapOf("revisions" to "1")),shopId)
    }
    suspend fun workspace(destination: Destination, query: String = "", cursor: String? = null,
        offset: Long? = null, status: String? = null, tab: String? = null, from:String?=null, to:String?=null): Workspace {
        require(requireNotNull(api.session).permits(destination.permission)) { "permission_denied" }
        val search = if (query.isBlank()) emptyMap() else mapOf("q" to query.trim())
        val continuation = if (cursor != null) mapOf("cursor" to cursor) else emptyMap()
        val range=if(from!=null&&to!=null) mapOf("startDate" to from,"endDate" to to) else emptyMap()
        val expenseRange=if(from!=null&&to!=null) mapOf("from" to from,"to" to to) else emptyMap()
        val data: JsonObject
        val rows: List<JsonObject>
        when(destination) {
            Destination.HOME -> { data=home(); rows=emptyList() }
            Destination.ORDERS -> {
                data=call("orders", mapOf("limit" to "50") + (if(tab=="Online orders")mapOf("view" to "online-requests")else search) + continuation + cairoOrderRange(from,to) +
                    if(status == null) emptyMap() else mapOf("status" to status))
                rows=data.rows("rows")
            }
            Destination.CATALOG -> { data=call("catalog"); rows=data.rows("categories") }
            Destination.INVENTORY -> { data=call("inventory",mapOf("view" to "directory")); rows=data.rows("items") }
            Destination.PURCHASING -> {
                data=call("purchasing",mapOf("view" to "direct","offset" to (offset?:0).toString()))
                rows=if(tab=="Contacts") data.rows("suppliers") else data.rows("purchases")
            }
            Destination.CUSTOMERS -> {
                if(tab==ONLINE_ACCOUNTS_TAB){
                    require(api.session?.isOwner==true){"permission_denied"}
                    data=call("customers",mapOf("view" to "online-accounts","offset" to (offset?:0).toString(),"limit" to "50")+search)
                    val total=requireNotNull(data.long("total"));val matching=requireNotNull(data.long("matching"))
                    require(total>=matching&&matching>=0&&data["accounts"] is JsonArray)
                    rows=data.rows("accounts")
                    require(rows.size<=50&&rows.all{accountIdPattern.matches(it.string("id")?:"")&&it.string("name")!=null&&it.string("contactNumber")?.matches(Regex("^01[0125][0-9]{8}$"))==true}) {"Online account directory unavailable"}
                }else {
                    data=call("customers",mapOf("view" to "directory","sort" to if(tab=="Top spend") "spend" else "name",
                        "offset" to (offset?:0).toString(),"limit" to "50")+search)
                    rows=data.rows("customers")
                }
            }
            Destination.STAFF -> {
                data=call("staff", if(tab=="Owners") mapOf("view" to "owners") else emptyMap())
                rows=if(tab=="Owners") data.rows("owners") else data.obj("employees")?.rows("rows").orEmpty()
            }
            Destination.DELIVERY -> { data=call("delivery"); rows=data.rows("zones") }
            Destination.FINANCE -> {
                data=call("finance",when(tab) {"Expenses"->mapOf("view" to "expenses")+expenseRange;"Daily Close"->mapOf("view" to "daily-close")+range;"Distributions"->mapOf("view" to "distributions");else->emptyMap()})
                rows=when(tab) {"Expenses"->data.rows("expenses");"Daily Close"->data.rows("days");"Distributions"->data.rows("distributions");else->data.rows("accounts")}
            }
            Destination.REPORTS -> { data=call("reports",mapOf("view" to "configuration")); rows=emptyList() }
            Destination.WHATSAPP -> {
                data=call("whatsapp",mapOf("view" to "conversations","limit" to "20")+continuation); rows=data.rows("rows")
            }
            Destination.MORE -> { data=JsonObject(emptyMap()); rows=emptyList() }
        }
        return Workspace(data, rows, data.string("nextCursor") ?: data.obj("employees")?.string("nextCursor"), data.long("nextOffset") ?: if(destination==Destination.CUSTOMERS && (offset?:0)+rows.size<(data.long(if(tab==ONLINE_ACCOUNTS_TAB)"matching" else "matchingCustomers")?:0)) (offset?:0)+rows.size else null)
    }
    suspend fun inventoryDefinition(type:String,item:JsonObject?,payload:JsonObject)=api.command("/api/admin/inventory",type,buildJsonObject {
        put("entityId",item?.string("id")?.let(::JsonPrimitive)?:JsonNull)
        put("expectedVersion",item?.long("definitionVersion")?.let(::JsonPrimitive)?:JsonNull)
        put("payload",payload)
    })
    suspend fun inventoryAdjustment(id:String,qty:Long,reason:String,note:String?,waste:Boolean):JsonObject{
        require(qty!=0L&&reason.isNotBlank()&&(!waste||qty>0))
        return api.command("/api/admin/inventory",if(waste)"waste" else "adjust",buildJsonObject{
            put("inventoryItemId",id);put(if(waste)"quantityMicros" else "quantityDeltaMicros",qty)
            put("reason",reason.trim());put("note",note?.takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
            put("emergencyNegativeOverride",false)
        })
    }
    suspend fun catalogAdvanced(version:Long):JsonObject {
        val data=call("catalog",mapOf("view" to "advanced"))
        require(data.long("currentPublishVersion")==version){"Catalog changed. Refresh before editing."}
        return data
    }
    suspend fun publishCatalog(version:Long,patch:JsonObject)=api.command("/api/admin/catalog","publish.direct",buildJsonObject{
        put("expectedVersion",version);put("patch",patch)
    })
    suspend fun saveCatalogEntity(workspace:JsonObject,entity:JsonObject?,categoryId:String?,newId:String,
        name:String,description:String,price:Long?,active:Boolean,soldOut:Boolean,bestSeller:Boolean,imageKey:String?=null,combo:Boolean?=null,advanced:JsonObject?=null):JsonObject{
        val shop=requireNotNull(api.session).shopId
        val isProduct=categoryId!=null
        val definition=buildJsonObject{
            entity?.forEach{(k,v)->put(k,v)}
            put("id",entity?.string("id")?:newId);put("shopId",shop);put("name",name.trim())
            put("description",description.trim().takeIf{it.isNotBlank()}?.let(::JsonPrimitive)?:JsonNull)
            put("slug",entity?.get("slug")?:JsonNull);put("active",active)
            put("sortOrder",entity?.long("sortOrder")?:((if(isProduct)workspace.rows("products").filter{it.string("categoryId")==categoryId}else workspace.rows("categories")).maxOfOrNull{it.long("sortOrder")?:0}?:0)+1)
            if(isProduct){
                put("categoryId",categoryId!!);put("priceMinor",requireNotNull(price));put("soldOut",soldOut);put("bestSeller",bestSeller)
                put("imageKey",imageKey?.let(::JsonPrimitive)?:entity?.get("imageKey")?:JsonNull);put("family",entity?.get("family")?:JsonNull);put("isCombo",combo?:entity?.bool("isCombo")?:false)
            }
        }
        return publishCatalog(requireNotNull(workspace.long("currentPublishVersion")),buildJsonObject{
            put("kind",if(isProduct)"product" else "category");put("create",entity==null);put(if(isProduct)"product" else "definition",definition);if(isProduct&&advanced!=null)put("advanced",advanced)
        })
    }
    suspend fun deleteCatalogEntity(workspace:JsonObject,id:String,product:Boolean)=publishCatalog(requireNotNull(workspace.long("currentPublishVersion")),buildJsonObject{
        put("kind","delete");put("entity",if(product)"product" else "category");put("id",id)
    })
    suspend fun report(area:String,from:String,to:String):JsonObject {
        val days=java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(from),LocalDate.parse(to))
        require(days in 0..730){"Choose a valid date range up to two years."}
        val report=call("reports",mapOf("view" to "simple","area" to area,"from" to from,"to" to to))
        require(report.bool("ok")==true&&report.string("area")==area&&report.string("shopId")==api.session?.shopId&&report.string("fromDate")==from&&report.string("toDate")==to){"Report scope mismatch"}
        return report
    }
    suspend fun orderKpis(from:String?=null,to:String?=null): JsonObject = call("orders",mapOf("view" to "kpis")+cairoOrderRange(from,to))
    suspend fun detail(destination: Destination,id:String): JsonObject = when(destination) {
        Destination.ORDERS -> call("orders",mapOf("orderId" to id))
        Destination.INVENTORY -> {
            val item=call("inventory",mapOf("view" to "directory")).rows("items").find{it.string("id")==id} ?: error("Inventory item no longer available")
            val purchases=call("purchasing",mapOf("view" to "direct","inventoryItemId" to id))
            buildJsonObject{put("item",item);put("purchases",JsonArray(purchases.rows("purchases")))}
        }
        Destination.CUSTOMERS -> if(id.startsWith(ONLINE_ACCOUNT_PREFIX))onlineAccountDetail(id.removePrefix(ONLINE_ACCOUNT_PREFIX),0) else call("customers",mapOf("view" to "profile", "customerId" to id))
        Destination.PURCHASING -> call("purchasing",mapOf("view" to "direct","purchaseId" to id))
        Destination.STAFF -> call("staff",mapOf("employeeId" to id))
        Destination.WHATSAPP -> call("whatsapp",mapOf("view" to "conversation","id" to id,"limit" to "40"))
        Destination.FINANCE -> if(id.startsWith("day:")){
            val parts=id.split(":")
            call("finance",mapOf("view" to "daily-close-orders","businessDayId" to parts[1],"offset" to "0")+
                if(parts.size>2)mapOf("paymentMethodId" to parts[2])else emptyMap())
        }else call("finance",mapOf("view" to "account-history","accountId" to id))
        else -> throw IllegalArgumentException("No independent detail route")
    }
    suspend fun onlineAccountDetail(id:String,offset:Long):JsonObject{
        require(api.session?.isOwner==true&&api.session?.permits("customers.view")==true){"permission_denied"}
        require(accountIdPattern.matches(id)&&offset in 0..Int.MAX_VALUE.toLong())
        val result=call("customers",mapOf("view" to "online-account","accountId" to id,"offset" to offset.toString(),"limit" to "50"))
        require(result.string("id")==id&&result.string("name")!=null&&result.string("contactNumber")?.matches(Regex("^01[0125][0-9]{8}$"))==true){"Online account scope mismatch"}
        require(result["addresses"] is JsonArray&&result.rows("addresses").size<=20&&result["orders"] is JsonArray&&result.rows("orders").size<=50){"Online account detail unavailable"}
        require(result.long("orderCount")?.let{it>=0}?:true)
        require(api.session?.permits("orders.view")==true || (result.long("orderCount")==null && result.rows("orders").isEmpty())) {"Order history unavailable"}
        return result
    }
    suspend fun financeView(view:String)=call("finance",mapOf("view" to view))
    suspend fun dailyCloseOrders(day:String,method:String?,offset:Int)=call("finance",mapOf("view" to "daily-close-orders","businessDayId" to day,"offset" to offset.toString())+
        if(method!=null)mapOf("paymentMethodId" to method)else emptyMap())
    suspend fun settings(): JsonObject = call("settings",mapOf("view" to "restaurant"))
    private fun requireDeliveryOwner(){
        require(api.session?.isOwner==true&&api.session?.permits("delivery.manage")==true){"permission_denied"}
    }
    suspend fun publicDeliveryRelease():PublicDeliveryRelease {
        requireDeliveryOwner()
        return PublicDeliveryRelease.parse(call("settings",mapOf("view" to "public-delivery-release")))
    }
    suspend fun updatePublicDeliveryRelease(current:PublicDeliveryRelease,enabled:Boolean):PublicDeliveryRelease {
        requireDeliveryOwner()
        val result=PublicDeliveryRelease.parse(api.versionedCommand("/api/admin/settings","shop.public-delivery-release.update",buildJsonObject{
            put("enabled",enabled);put("expectedVersion",current.version)
        }))
        require(result.enabled==enabled&&result.version==current.version+(if(current.enabled==enabled)0L else 1L)){"Delivery state could not be verified"}
        return result
    }
    suspend fun confirmRestaurantLocation(current:JsonObject,address:String,point:DeliveryZonePoint):JsonObject {
        requireDeliveryOwner()
        require(api.session?.permits("settings.manage")==true){"permission_denied"}
        require(address.isNotBlank()&&address.trim().length<=500){"Restaurant address required"}
        val shop=requireNotNull(current.obj("shop"));require(shop.string("id")==api.session?.shopId){"Restaurant scope mismatch"}
        return api.versionedCommand("/api/admin/settings","shop.identity.update",buildJsonObject{
            put("publishRestaurant",true);put("confirmLocation",true);put("expectedSettingsVersion",requireNotNull(current.long("settingsVersion")))
            put("name",requireNotNull(shop.string("name")));put("contactPhone",shop["contactPhone"]?:JsonNull);put("address",address.trim())
            put("latitude",JsonPrimitive(point.latitude));put("longitude",JsonPrimitive(point.longitude))
            put("expectedIdentity",buildJsonObject{listOf("name","address","contactPhone","latitude","longitude").forEach{k->put(k,shop[k]?:JsonNull)}})
        })
    }
    suspend fun saveZone(zone:JsonObject?,name:String,fee:Long,active:Boolean,boundary:JsonElement?=zone?.get("boundary"),customFeeAllowed:Boolean?=zone?.bool("customFeeAllowed")?.takeIf{it}): JsonObject {
        require(api.session?.isOwner==true&&api.session?.permits("delivery.manage")==true){"permission_denied"}
        require(name.isNotBlank()&&name.length<=160&&fee in 0..9007199254740991L)
        require(boundary==null||boundary==JsonNull||deliveryPolygonPoints(boundary)!=null){"Invalid delivery boundary"}
        require(customFeeAllowed==null || (boundary!=null && (!customFeeAllowed || (boundary==JsonNull&&fee>0)))){"Custom delivery requires manual coverage and a positive maximum fee"}
        return api.versionedCommand("/api/admin/delivery","delivery.zone.upsert",buildJsonObject {
            put("zoneId",zone?.string("id")?.let(::JsonPrimitive)?:JsonNull)
            put("expectedVersion",zone?.long("version")?.let(::JsonPrimitive)?:JsonNull)
            put("name",name.trim());put("feeMinor",fee);put("active",active)
            // Legacy/manual zone edits may not erase geometry on the modern BFF.
            // Preserve the exact version-fenced boundary from the GET snapshot.
            boundary?.let { put("boundary",it) }
            customFeeAllowed?.let{put("customFeeAllowed",it)}
        })
    }
    suspend fun deleteZone(zone:JsonObject):JsonObject{
        require(api.session?.isOwner==true&&api.session?.permits("delivery.manage")==true){"permission_denied"}
        return api.versionedCommand("/api/admin/delivery","delivery.zone.delete",buildJsonObject {
            put("zoneId",requireNotNull(zone.string("id")));put("expectedVersion",requireNotNull(zone.long("version")))
        })
    }
}

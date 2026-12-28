package com.tux.admin.data

import kotlinx.serialization.json.*
import java.net.URI
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.math.BigDecimal
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale
import java.util.UUID
import java.security.MessageDigest

internal val JsonCodec = Json { ignoreUnknownKeys = true; isLenient = false }

fun JsonObject.string(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotBlank() }?.content
fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.longOrNull
fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.booleanOrNull
fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
fun JsonObject.rows(key: String): List<JsonObject> = (this[key] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()
fun JsonObject.strings(key: String): List<String> = (this[key] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()

fun money(minor: Long?): String {
    if (minor == null) return "—"
    val formatter = NumberFormat.getNumberInstance(Locale.US).apply { minimumFractionDigits = 2; maximumFractionDigits = 2 }
    return "EGP " + formatter.format(BigDecimal.valueOf(minor, 2))
}
private fun exactScale(input: String, scale: Int): Long? {
    if (!input.matches(Regex("^[0-9]+(?:\\.[0-9]{1,${scale}})?$"))) return null
    return try { BigDecimal(input).movePointRight(scale).setScale(0, RoundingMode.UNNECESSARY).longValueExact() }
    catch (_: Exception) { null }
}
fun minorFromText(input: String): Long? = exactScale(input.trim(), 2)
fun microsFromText(input: String): Long? = exactScale(input.trim(), 6)
fun quantity(micros: Long?): String = micros?.let { BigDecimal.valueOf(it, 6).stripTrailingZeros().toPlainString() } ?: "—"

class AdminOrigin(raw: String) {
    val uri: URI = URI(raw).also {
        require(it.scheme == "https" && !it.host.isNullOrBlank() && it.userInfo == null &&
            it.rawQuery == null && it.rawFragment == null && (it.rawPath.isNullOrEmpty() || it.rawPath == "/")) { "A fixed HTTPS Admin origin is required" }
    }
    val value: String = "https://" + uri.rawAuthority
    fun url(path: String, params: Map<String, String> = emptyMap()): URI {
        require(path.matches(Regex("^/api/admin/[a-z][a-z0-9-]*$"))) { "Invalid Admin API path" }
        val query = params.entries.joinToString("&") { encode(it.key) + "=" + encode(it.value) }
        return URI(value + path + if (query.isBlank()) "" else "?" + query)
    }
    private fun encode(value: String) = URLEncoder.encode(value, StandardCharsets.UTF_8.name())
}

data class AdminSession(
    val businessId: String,
    val employeeId: String,
    val displayName: String,
    val role: String,
    val permissions: Set<String>,
    val shopId: String,
    val shopName: String,
    val csrf: String,
) {
    fun permits(permission: String?): Boolean = permission == null || permission in permissions
    val isOwner: Boolean get() = role == "OWNER"
}

fun parseAdminSession(payload: JsonObject): AdminSession {
    val principal = requireNotNull(payload.obj("principal")) { "Missing session principal" }
    val authorized = principal.strings("shopIds").distinct()
    val summaries = principal.rows("shopSummaries")
    val active = if (summaries.isEmpty()) authorized else summaries.filter { it.bool("active") == true }
        .mapNotNull { it.string("id") }.filter { it in authorized }.distinct()
    require(active.size == 1) { "A single authorized active restaurant is required" }
    val shopId = active.single()
    return AdminSession(
        requireNotNull(principal.string("businessId")), requireNotNull(principal.string("employeeId")),
        principal.string("displayName") ?: principal.string("role") ?: "Owner",
        requireNotNull(principal.string("role")), principal.strings("permissions").toSet(),
        shopId, summaries.firstOrNull { it.string("id") == shopId }?.string("name") ?: "TUX",
        requireNotNull(payload.string("csrfToken")),
    )
}

fun parseAdminCookie(headers: List<String>): String? {
    for (header in headers) {
        val fields = header.split(';').map(String::trim)
        val pair = fields.firstOrNull() ?: continue
        if (!pair.startsWith("tux_admin_session=")) continue
        val token = pair.substringAfter('=')
        if (!token.matches(Regex("^[0-9a-f]{64}$"))) return null
        if (fields.none { it.equals("Secure", true) } || fields.none { it.equals("HttpOnly", true) }) return null
        return token
    }
    return null
}

private fun canonicalJson(element: JsonElement): JsonElement = when (element) {
    is JsonObject -> JsonObject(element.toSortedMap().mapValues { canonicalJson(it.value) })
    is JsonArray -> JsonArray(element.map(::canonicalJson))
    else -> element
}
interface PendingCommandStore {
    fun read(key:String):String?
    fun save(key:String,id:String)
    fun remove(key:String)
}
class RetainedCommands(private val persistent:PendingCommandStore?=null) {
    private val pending = mutableMapOf<String, String>()
    private fun key(intent: JsonObject): String = MessageDigest.getInstance("SHA-256")
        .digest(canonicalJson(intent).toString().toByteArray(StandardCharsets.UTF_8)).joinToString("") { "%02x".format(it) }
    @Synchronized fun forIntent(intent: JsonObject): String {
        val key=key(intent)
        persistent?.read(key)?.let{return it}
        return pending.getOrPut(key){UUID.randomUUID().toString().also{persistent?.save(key,it)}}
    }
    @Synchronized fun complete(intent: JsonObject) { val key=key(intent);persistent?.remove(key);pending.remove(key) }
    @Synchronized fun clear() { pending.clear() }
}

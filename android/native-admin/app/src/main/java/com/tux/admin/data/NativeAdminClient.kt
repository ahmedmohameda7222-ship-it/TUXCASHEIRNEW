package com.tux.admin.data

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import java.io.ByteArrayOutputStream
import java.net.URI
import javax.net.ssl.HttpsURLConnection

class AdminApiException(val status: Int, val code: String) : Exception(code)

interface TokenStorage {
    fun read(): String?
    fun write(token: String)
    fun clear()
}

data class NativeResponse(val status: Int, val payload: ByteArray, val contentType: String, val cookies: List<String>)

fun interface NativeTransport {
    suspend fun request(uri: URI, method: String, headers: Map<String, String>, body: ByteArray?): NativeResponse
}

class HttpsAdminTransport : NativeTransport {
    override suspend fun request(uri: URI, method: String, headers: Map<String, String>, body: ByteArray?): NativeResponse = withContext(Dispatchers.IO) {
        require(uri.scheme == "https") { "Cleartext is forbidden" }
        val connection = uri.toURL().openConnection() as HttpsURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.requestMethod = method
            connection.connectTimeout = 10_000
            connection.readTimeout = 20_000
            headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
            if (body != null) {
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            if (status in 300..399) throw AdminApiException(status, "unexpected_redirect")
            val stream = if (status in 200..299) connection.inputStream else connection.errorStream
            val bytes = stream?.use {
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                var n: Int
                while (it.read(buffer).also { size -> n = size } != -1) {
                    if (out.size().toLong() + n > 20L * 1024 * 1024) throw AdminApiException(413, "response_too_large")
                    out.write(buffer, 0, n)
                }
                out.toByteArray()
            } ?: byteArrayOf()
            NativeResponse(status, bytes, connection.contentType.orEmpty(), connection.headerFields.entries
                .filter { it.key?.equals("Set-Cookie", true) == true }.flatMap { it.value })
        } finally { connection.disconnect() }
    }
}

class NativeAdminClient(
    private val origin: AdminOrigin,
    private val storage: TokenStorage,
    private val transport: NativeTransport = HttpsAdminTransport(),
    private val commands: RetainedCommands = RetainedCommands(),
    private val pendingStaffStore:PendingStaffSetupStore?=null,
) {
    var onSessionExpired:(()->Unit)?=null
    var session: AdminSession? = null
        private set

    suspend fun bootstrap(): AdminSession? {
        val token = storage.read() ?: return null
        if (!token.matches(Regex("^[0-9a-f]{64}$"))) { storage.clear(); return null }
        return try {
            parseAdminSession(read("/api/admin/session", requiresSession = false)).also {
                session = it
            }
        } catch (error: AdminApiException) {
            if (error.status == 401) { clear(); null } else throw error
        }
    }

    suspend fun login(pin: String): AdminSession {
        require(pin.matches(Regex("^[0-9]{4,12}$"))) { "Enter your PIN (4–12 digits)." }
        val response = call("/api/admin/login", "POST", body = buildJsonObject { put("pin", pin) }, auth = false)
        val token = parseAdminCookie(response.cookies) ?: throw AdminApiException(502, "session_cookie_missing")
        val verified = parseAdminSession(asJson(response))
        storage.write(token)
        commands.clear()
        session = verified
        return verified
    }

    suspend fun logout() {
        try {
            call("/api/admin/logout", "POST", auth = true)
        } finally {
            clear()
        }
    }
    fun clear() { storage.clear(); session = null; commands.clear() }

    suspend fun read(path: String, params: Map<String, String> = emptyMap(), requiresSession: Boolean = true): JsonObject {
        if (requiresSession) requireNotNull(session) { "session_required" }
        return asJson(call(path, "GET", params, auth = true))
    }

    /** All commands retain the id for the same unchanged intent until a successful canonical reply. */
    suspend fun command(path: String, type: String, input: JsonObject, beforeComplete:((JsonObject)->Unit)?=null): JsonObject {
        val signedIn = requireNotNull(session) { "session_required" }
        require(input["shopId"] == null || input.string("shopId") == signedIn.shopId) { "shop_scope_mismatch" }
        require(input["type"] == null && input["commandId"] == null) { "command_envelope_reserved_fields" }
        val intent = buildJsonObject {
            put("type", type)
            put("shopId", signedIn.shopId)
            input.forEach { (key, value) -> if (key != "shopId") put(key, value) }
        }
        require(input.keys.none { it.contains("pin",true)||it.contains("password",true)||it.contains("secret",true) }) {"Use the dedicated credential action"}
        val fingerprint=buildJsonObject{put("employeeId",signedIn.employeeId);put("businessId",signedIn.businessId);put("path",path);put("intent",intent)}
        val body = buildJsonObject { intent.forEach { (k, v) -> put(k, v) }; put("commandId", commands.forIntent(fingerprint)) }
        val result = asJson(call(path, "POST", body = body, auth = true))
        if (result.bool("ok") != true) throw AdminApiException(409, result.string("code") ?: "command_rejected")
        beforeComplete?.invoke(result)
        commands.complete(fingerprint)
        return result
    }

    /** Version-fenced endpoints do not accept commandId; never retry automatically. */
    suspend fun versionedCommand(path: String, type: String, input: JsonObject): JsonObject {
        val signedIn = requireNotNull(session) { "session_required" }
        require(input["shopId"] == null || input.string("shopId") == signedIn.shopId) { "shop_scope_mismatch" }
        val body = buildJsonObject {
            put("type", type)
            put("shopId", signedIn.shopId)
            input.forEach { (key, value) -> if (key !in setOf("shopId", "type", "commandId")) put(key, value) }
        }
        val result = asJson(call(path, "POST", body = body, auth = true))
        if (result.bool("ok") != true) throw AdminApiException(409, result.string("code") ?: "command_rejected")
        return result
    }

    fun pendingEmployee():String?=session?.let{pendingStaffStore?.read(it.businessId,it.employeeId)}
    fun rememberPendingEmployee(id:String){
        val s=requireNotNull(session)
        pendingStaffStore?.save(s.businessId,s.employeeId,id)
    }
    fun completePendingEmployee(id:String){
        val s=requireNotNull(session)
        if(pendingStaffStore?.read(s.businessId,s.employeeId)==id)pendingStaffStore.remove(s.businessId,s.employeeId)
    }

    /** Credential commands use a random caller-owned replay key; no PIN-derived digest is retained. */
    suspend fun staffCredential(type:String,input:JsonObject,commandId:String):JsonObject {
        require(type in setOf("employee.pin","owner.create"))
        val signedIn=requireNotNull(session)
        require(input.string("newPin")?.matches(Regex("^[0-9]{4,12}$"))==true)
        require(java.util.UUID.fromString(commandId).toString()==commandId)
        if(type=="owner.create")require(signedIn.isOwner)
        val body=buildJsonObject {
            put("type",type);put("shopId",signedIn.shopId);put("commandId",commandId)
            input.forEach{(k,v)->require(k !in setOf("type","shopId","commandId"));put(k,v)}
        }
        val result=asJson(call("/api/admin/staff","POST",body=body,auth=true))
        if(result.bool("ok")!=true)throw AdminApiException(409,result.string("code")?:"credential_command_rejected")
        return result
    }

    suspend fun changeOwnPin(newPin: String) {
        require(newPin.matches(Regex("^[0-9]{4,12}$"))) { "Enter a PIN with 4–12 digits." }
        val result = asJson(call("/api/admin/session", "POST", body = buildJsonObject { put("newPin",newPin) }, auth = true))
        if (result.bool("ok") != true) throw AdminApiException(409, result.string("code") ?: "pin_change_failed")
        clear()
    }

    suspend fun download(path: String, params: Map<String, String>): NativeResponse {
        requireNotNull(session)
        return call(path, "GET", params, auth = true, accept = "application/pdf, application/json")
    }

    suspend fun uploadCatalogImage(productId:String,isNew:Boolean,mime:String,bytes:ByteArray):String {
        val scope=requireNotNull(session)
        require(scope.permits("catalog.edit")&&(!isNew||scope.permits("catalog.pricing")&&scope.permits("catalog.publish")))
        require(bytes.size in 1..2097152&&mime in setOf("image/jpeg","image/png","image/webp","image/avif"))
        require(java.util.UUID.fromString(productId).toString()==productId)
        val token=requireNotNull(storage.read())
        require(token.matches(Regex("^[0-9a-f]{64}$")))
        val headers=linkedMapOf("Accept" to "application/json","Content-Type" to mime,"Origin" to origin.value,
            "Cookie" to "tux_admin_session=$token","X-Tux-Admin-Csrf" to scope.csrf,"X-Tux-Catalog-Shop-Id" to scope.shopId,"X-Tux-Catalog-Product-Id" to productId)
        if(isNew)headers["X-Tux-Catalog-New-Product"]="true"
        val response=transport.request(origin.url("/api/admin/catalog-image"),"POST",headers,bytes)
        if(response.status !in 200..299)throw AdminApiException(response.status,"image_upload_failed")
        return requireNotNull(asJson(response).string("imageKey"))
    }
    suspend fun reportPdf(area:String,from:String,to:String):ByteArray {
        val scope=requireNotNull(session)
        val response=call("/api/admin/reports","POST",body=buildJsonObject {
            put("view","simple-pdf");put("shopId",scope.shopId);put("area",area);put("fromDate",from);put("toDate",to)
        },auth=true,accept="application/pdf")
        require(response.contentType.contains("application/pdf",true)&&response.payload.take(5).toByteArray().toString(Charsets.US_ASCII)=="%PDF-"){"Invalid report file"}
        return response.payload
    }

    private suspend fun call(path: String, method: String, params: Map<String,String> = emptyMap(),
        body: JsonObject? = null, auth: Boolean, accept: String = "application/json"): NativeResponse {
        val url = origin.url(path, params)
        val headers = linkedMapOf("Accept" to accept, "User-Agent" to "TUX Native Admin Android")
        if (body != null) headers["Content-Type"] = "application/json"
        if (method != "GET") {
            headers["Origin"] = origin.value
            if (auth) headers["X-Tux-Admin-Csrf"] = requireNotNull(session) { "session_required" }.csrf
        }
        val requestToken=if(auth) storage.read() ?: throw AdminApiException(401,"session_required") else null
        if(requestToken!=null){
            if(!requestToken.matches(Regex("^[0-9a-f]{64}$")))throw AdminApiException(401,"session_invalid")
            headers["Cookie"]="tux_admin_session=$requestToken"
        }
        val response = transport.request(url, method, headers, body?.toString()?.toByteArray(Charsets.UTF_8))
        currentCoroutineContext().ensureActive()
        // A delayed old-session poll must never clear a newly authenticated owner's token.
        if(auth&&storage.read()!=requestToken)throw AdminApiException(401,"session_required")
        if (response.status !in 200..299) {
            if (auth && response.status == 401) { clear();onSessionExpired?.invoke() }
            val payload = try { asJson(response) } catch (_: Exception) { null }
            throw AdminApiException(response.status, payload?.string("error") ?: payload?.string("code") ?: "admin_request_${response.status}")
        }
        return response
    }
    private fun asJson(response: NativeResponse): JsonObject {
        if (!response.contentType.contains("application/json", true)) throw AdminApiException(502, "invalid_api_content")
        return try { JsonCodec.parseToJsonElement(response.payload.toString(Charsets.UTF_8)).jsonObject }
        catch (_: Exception) { throw AdminApiException(502, "invalid_api_response") }
    }
}

package com.tux.admin.data

import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private val cairoOrderDateTime = DateTimeFormatter.ofPattern("dd MMM yyyy, HH:mm 'Cairo'", Locale.ENGLISH)
    .withZone(ZoneId.of("Africa/Cairo"))

/** Display the actual canonical timestamp, never derive identity from the daily reference. */
internal fun orderCreatedAtLabel(order: JsonObject): String? =
    order.string("createdAt")?.let { value ->
        runCatching { cairoOrderDateTime.format(Instant.parse(value)) }.getOrNull()
    }

internal fun historyOrderSubtitle(order: JsonObject): String? =
    listOfNotNull(
        listOfNotNull(order.string("customerName"), order.string("orderTypeLabel"), order.string("operatorName"))
            .joinToString(" · ").takeIf { it.isNotBlank() },
        orderCreatedAtLabel(order)
    ).joinToString("\n").takeIf { it.isNotBlank() }

/** Use the authoritative public reference; technical numbers are a legacy-only fallback. */
internal fun historyOrderReference(order: JsonObject, numericKey: String = "displayOrderNo"): String =
    order.string("displayOrderLabel") ?: order.string("onlineOrderNumber") ?:
    order.long(numericKey)?.takeIf { it > 0 }?.let { "#"+it } ?: "Order"

internal fun onlineRequestTitle(request: JsonObject): String {
    val reference = request.string("onlineOrderNumber")
    val customer = request.string("customerName")
    return if(reference != null) listOfNotNull(reference, customer).joinToString(" · ")
    else customer ?: "Online order"
}

/** The online endpoint is cursor-paginated; search only actual loaded rows, not technical UUIDs. */
internal fun onlineRequestMatches(request: JsonObject, query: String): Boolean =
    query.isBlank() || listOfNotNull(request.string("onlineOrderNumber"),
        request.string("customerName"), request.string("normalizedPhone"))
        .any { it.contains(query.trim(), ignoreCase=true) }

internal fun onlineRequestSubtitle(request: JsonObject): String? {
    val rejected = request.string("status") == "REJECTED"
    val reason = if(rejected) request.string("customerRejectionReason") ?: "No customer-facing reason recorded" else null
    return listOfNotNull(request.string("normalizedPhone")?.let { "Contact: "+it },
        reason, if(rejected) request.string("resolvedAt") ?: request.string("createdAt") else request.string("createdAt"))
        .joinToString("\n").takeIf { it.isNotBlank() }
}

/** Server-projected net is authoritative. Never substitute gross or calculate a missing net. */
internal fun dailyCloseOrderAmount(order: JsonObject): String = money(order.long("netMinor"))

package com.tux.admin.update

import java.io.File
import java.io.InputStream
import java.net.URI
import java.security.MessageDigest
import java.security.PublicKey
import java.security.Signature
import java.util.Base64
import java.util.Locale

internal fun ByteArray.hex() = joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 255) }

data class UpdateManifest internal constructor(
    val packageName: String, val versionCode: Long, val apkUrl: URI,
    val length: Long, val sha256: String, val expiresAt: Long
)
class UpdatePolicy(
    private val packageName: String, private val hosts: Set<String>,
    private val publicKey: PublicKey, private val maxBytes: Long = 150L * 1024 * 1024
) {
    fun checkUrl(value: URI): URI {
        require(value.scheme == "https" && value.host in hosts && value.userInfo == null &&
            (value.port == -1 || value.port == 443) && value.fragment == null && value.path.isNotEmpty())
        return value
    }

    /** Envelope is exactly two base64 lines (signed payload and signature). */
    fun verify(envelope: ByteArray, installedVersion: Long, now: Long): UpdateManifest {
        require(envelope.size in 1..8192)
        val lines = envelope.toString(Charsets.US_ASCII).split('\n')
        require(lines.size == 3 && lines.last().isEmpty())
        val payload = Base64.getDecoder().decode(lines[0])
        val signature = Base64.getDecoder().decode(lines[1])
        require(Signature.getInstance("SHA256withRSA").apply { initVerify(publicKey); update(payload) }.verify(signature))
        val fields = payload.toString(Charsets.US_ASCII).split('\n')
        require(fields.size == 8 && fields[0] == "TUX-UPDATE-1" && fields[1] == packageName && fields.last().isEmpty())
        fun number(s: String): Long { require(s.matches(Regex("[1-9][0-9]{0,18}"))); return s.toLong() }
        val version = number(fields[2]); val length = number(fields[4]); val expires = number(fields[6])
        require(version > installedVersion && length <= maxBytes && expires > now)
        require(fields[5].matches(Regex("[a-f0-9]{64}")))
        return UpdateManifest(packageName, version, checkUrl(URI(fields[3])), length, fields[5], expires)
    }
    fun writeVerified(manifest: UpdateManifest, input: InputStream, file: File,
                      cancelled: () -> Boolean, progress: (Long,Long)->Unit) {
        try {
            val hash = MessageDigest.getInstance("SHA-256")
            var count = 0L
            input.use { stream -> file.outputStream().use { out ->
                val buffer = ByteArray(32768)
                while (true) {
                    check(!cancelled()) { "cancelled" }
                    val n = stream.read(buffer)
                    if (n < 0) break
                    count += n
                    require(count <= manifest.length && count <= maxBytes)
                    hash.update(buffer,0,n); out.write(buffer,0,n); progress(count,manifest.length)
                }
                check(!cancelled()); out.flush()
            } }
            require(count == manifest.length && hash.digest().hex() == manifest.sha256)
        } catch (failure: Throwable) { file.delete(); throw failure }
    }
    fun validateArchive(manifest: UpdateManifest, name:String, version:Long,
                        archiveSigners:Set<String>, installedSigners:Set<String>) {
        require(name == packageName && name == manifest.packageName && version == manifest.versionCode)
        require(archiveSigners.isNotEmpty() && archiveSigners == installedSigners)
    }
}

package com.tux.admin.update
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest

fun main() {
    val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    val policy = UpdatePolicy("com.tux.admin", setOf("updates.example.invalid"), pair.public, 1024)
    val digest = MessageDigest.getInstance("SHA-256").digest("apk".toByteArray()).hex()
    val metadata = "TUX-UPDATE-1\ncom.tux.admin\n2\nhttps://updates.example.invalid/v2.apk\n3\n$digest\n2000\n"
    fun envelope(payload: String): ByteArray {
        val bytes = payload.toByteArray()
        val signature = Signature.getInstance("SHA256withRSA").apply { initSign(pair.private); update(bytes) }.sign()
        return (Base64.getEncoder().encodeToString(bytes)+"\n"+Base64.getEncoder().encodeToString(signature)+"\n").toByteArray()
    }
    var passed = 0
    fun test(name: String, run: () -> Unit) { run(); println("PASS $name"); passed++ }
    fun reject(run: () -> Unit) { check(runCatching(run).isFailure) }
    test("valid signature / manifest") { check(policy.verify(envelope(metadata), 1, 1000).versionCode == 2L) }
    test("rollback") { reject { policy.verify(envelope(metadata), 2, 1000) } }
    test("expired") { reject { policy.verify(envelope(metadata), 1, 2000) } }
    test("bad signature") { reject { policy.verify(envelope(metadata).also { it[4] = 'Z'.code.toByte() }, 1, 1000) } }
    test("unsafe host") { reject { policy.verify(envelope(metadata.replace("updates.example.invalid","updates.example.invalid.evil")), 1, 1000) } }
    test("http") { reject { policy.verify(envelope(metadata.replace("https:","http:")), 1, 1000) } }
    test("malformed fields") { reject { policy.verify(envelope(metadata.replace("\n3\n","\n03\n")), 1, 1000) } }
    test("wrong package") { reject { policy.verify(envelope(metadata.replace("com.tux.admin","com.other")),1,1000) } }
    val manifest = policy.verify(envelope(metadata),1,1000)
    val target = File.createTempFile("update", ".apk")
    try {
      test("verified bytes") { policy.writeVerified(manifest, ByteArrayInputStream("apk".toByteArray()),target,{false},{_,_->}); check(target.readText()=="apk") }
      test("wrong hash") { reject { policy.writeVerified(manifest, ByteArrayInputStream("bad".toByteArray()),target,{false},{_,_->}) }; check(!target.exists()) }
      test("oversize") { reject { policy.writeVerified(manifest, ByteArrayInputStream("long".toByteArray()),target,{false},{_,_->}) }; check(!target.exists()) }
      test("cancel") { reject { policy.writeVerified(manifest, ByteArrayInputStream("apk".toByteArray()),target,{true},{_,_->}) }; check(!target.exists()) }
      test("network interruption") {
        val broken = object: java.io.InputStream() { override fun read(): Int = throw java.io.IOException("offline") }
        reject { policy.writeVerified(manifest, broken,target,{false},{_,_->}) }; check(!target.exists())
      }
      test("wrong cert") { reject { policy.validateArchive(manifest, "com.tux.admin",2,setOf("other"),setOf("trusted")) } }
      test("wrong version") { reject { policy.validateArchive(manifest,"com.tux.admin",3,setOf("trusted"),setOf("trusted")) } }
      test("right archive") { policy.validateArchive(manifest,"com.tux.admin",2,setOf("trusted"),setOf("trusted")) }
    } finally { target.delete() }
    println("$passed tests passed")
}

class IntegratedUpdaterTest {
    @org.junit.Test fun signedManifestAndArchiveVerification() { main() }
}

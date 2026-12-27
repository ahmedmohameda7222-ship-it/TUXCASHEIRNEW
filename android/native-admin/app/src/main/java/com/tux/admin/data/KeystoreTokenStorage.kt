package com.tux.admin.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Native token persistence; the PIN and CSRF are never persisted. */
class KeystoreTokenStorage(context: Context) : TokenStorage {
    private val prefs = context.applicationContext.getSharedPreferences("admin_secure_session", Context.MODE_PRIVATE)
    private val alias = "com.tux.admin.auth.aes.v1"
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @Synchronized private fun key(): SecretKey {
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
        }.generateKey()
    }
    override fun read(): String? {
        val encoded = prefs.getString("token", null) ?: return null
        return try {
            val parts = encoded.split('.')
            require(parts.size == 2)
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val ciphertext = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
            cipher.doFinal(ciphertext).toString(Charsets.UTF_8).takeIf { it.matches(Regex("^[0-9a-f]{64}$")) }
        } catch (_: Exception) { clear(); null }
    }
    override fun write(token: String) {
        require(token.matches(Regex("^[0-9a-f]{64}$")))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val value = Base64.encodeToString(cipher.iv, Base64.NO_WRAP) + "." +
            Base64.encodeToString(cipher.doFinal(token.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        check(prefs.edit().putString("token", value).commit()) { "Could not securely save session" }
    }
    override fun clear() { prefs.edit().remove("token").commit() }
}

/** Only SHA-256 fingerprints of non-secret intents and random UUIDs are retained. */
class AndroidPendingCommandStore(context:Context):PendingCommandStore {
    private val prefs=context.applicationContext.getSharedPreferences("admin_pending_commands",Context.MODE_PRIVATE)
    override fun read(key:String)=prefs.getString(key,null)
    override fun save(key:String,id:String){check(prefs.edit().putString(key,id).commit())}
    override fun remove(key:String){check(prefs.edit().remove(key).commit())}
}

interface PendingStaffSetupStore {
    fun read(businessId:String,actorId:String):String?
    fun save(businessId:String,actorId:String,employeeId:String)
    fun remove(businessId:String,actorId:String)
}
class AndroidPendingStaffSetupStore(context:Context):PendingStaffSetupStore {
    private val prefs=context.applicationContext.getSharedPreferences("admin_pending_staff",Context.MODE_PRIVATE)
    private fun key(businessId:String,actorId:String)=businessId+":"+actorId
    override fun read(businessId:String,actorId:String)=prefs.getString(key(businessId,actorId),null)
    override fun save(businessId:String,actorId:String,employeeId:String){check(prefs.edit().putString(key(businessId,actorId),employeeId).commit())}
    override fun remove(businessId:String,actorId:String){check(prefs.edit().remove(key(businessId,actorId)).commit())}
}

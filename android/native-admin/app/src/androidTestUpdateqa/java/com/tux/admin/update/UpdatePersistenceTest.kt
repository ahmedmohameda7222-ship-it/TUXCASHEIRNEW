package com.tux.admin.update

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.tux.admin.data.KeystoreTokenStorage
import com.tux.admin.data.AndroidPendingCommandStore
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Only the disposable-key upgrade fixture may seed or inspect its synthetic data. */
@RunWith(AndroidJUnit4::class)
class UpdatePersistenceTest {
    private val context get()=InstrumentationRegistry.getInstrumentation().targetContext.also {
        check(it.packageName=="com.tux.admin.updateqa") {"This test must never access the production package"}
    }
    private val token="a".repeat(64)
    @Suppress("DEPRECATION")
    private fun version():Long = context.packageManager.getPackageInfo(context.packageName,0).longVersionCode
    @Test fun seedQaState() {
        check(version()==112L)
        KeystoreTokenStorage(context).write(token)
        AndroidPendingCommandStore(context).save("fixture-command","fixture-idempotency-key")
        File(context.filesDir,"updateqa-marker.txt").writeText("fixture-state-before-upgrade")
    }
    @Test fun verifyQaState() {
        check(version()==113L)
        check(KeystoreTokenStorage(context).read()==token) {"Encrypted local session lost after update"}
        check(AndroidPendingCommandStore(context).read("fixture-command")=="fixture-idempotency-key") {"Retained command lost"}
        check(File(context.filesDir,"updateqa-marker.txt").readText()=="fixture-state-before-upgrade") {"App private file lost"}
        KeystoreTokenStorage(context).clear()
    }
}

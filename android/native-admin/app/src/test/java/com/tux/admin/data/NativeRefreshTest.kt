package com.tux.admin.data

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class NativeRefreshTest {
    private fun revision(value:String="0")=AdminRevisionSnapshot.SCOPE_NAMES.associateWith{value}
    @Test fun revisionScopeRequiresShopAndDecimalStrings(){
        val payload=buildJsonObject{put("shopId","shop");put("scopes",buildJsonObject{revision("9007199254740993").forEach{(k,v)->put(k,v)}})}
        assertEquals(revision("9007199254740993"),AdminRevisionSnapshot.parse(payload,"shop"))
        assertTrue(runCatching{AdminRevisionSnapshot.parse(payload,"other")}.isFailure)
        val malformed=buildJsonObject{put("shopId","shop");put("scopes",buildJsonObject{revision().forEach{(k,v)->put(k,if(k=="orders")JsonPrimitive(0)else JsonPrimitive(v))}})}
        assertTrue(runCatching{AdminRevisionSnapshot.parse(malformed,"shop")}.isFailure)
    }
    @Test fun scopeAndFallbackOnlyAdvanceFollowingAuthoritativeRefresh(){
        val policy=AdminRefreshPolicy(setOf("orders"))
        val original=revision()
        assertTrue(policy.shouldRefresh(original))
        policy.completed(original)
        assertFalse(policy.shouldRefresh(original+ ("inventory" to "1")))
        val changed=original+("orders" to "1")
        assertTrue(policy.shouldRefresh(changed))
        // Failed/blocked refresh leaves revision pending for the next poll.
        assertTrue(policy.shouldRefresh(changed))
        policy.completed(changed)
        assertFalse(policy.shouldRefresh(changed))
        assertTrue(policy.shouldRefresh(null)) // older/unavailable probe -> direct fallback
        policy.completed(null)
        assertTrue(policy.shouldRefresh(changed)) // reconnect catches up
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun foregroundLoopDefersEditsCatchesUpAndStopsOnCancellation()=runTest{
        var edits=true;var probes=0;var reads=0;var latest=revision()
        val job=backgroundScope.launch{
            runAdminRevisionPolling(setOf("orders"),signedIn={true},blocked={edits},
                readRevision={probes++;latest},refresh={reads++;true})
        }
        fun tick(ms:Long=5000){advanceTimeBy(ms);runCurrent()}
        runCurrent();tick();assertEquals(0,probes);assertEquals(0,reads)
        edits=false;tick();assertEquals(1,probes);assertEquals(1,reads)
        tick();assertEquals(2,probes);assertEquals(1,reads)
        latest=latest+("inventory" to "1");tick();assertEquals(3,probes);assertEquals(1,reads)
        edits=true;latest=latest+("orders" to "1");tick();assertEquals(3,probes);assertEquals(1,reads)
        edits=false;tick();assertEquals(4,probes);assertEquals(2,reads)
        job.cancelAndJoin();tick(60_000);assertEquals(4,probes);assertEquals(2,reads)
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    @Test fun unavailableProbeUsesBoundedFallbackAndReadFailureRetries()=runTest{
        var probes=0;var reads=0;var succeed=false
        val job=backgroundScope.launch{
            runAdminRevisionPolling(setOf("orders"),signedIn={true},blocked={false},
                readRevision={probes++;error("probe unavailable")},refresh={reads++;succeed})
        }
        fun tick(ms:Long){advanceTimeBy(ms);runCurrent()}
        runCurrent();tick(5000);assertEquals(1,reads)
        tick(9999);assertEquals(1,reads)
        succeed=true;tick(1);assertEquals(2,reads)
        tick(14999);assertEquals(2,reads)
        tick(1);assertEquals(3,reads);assertEquals(3,probes)
        job.cancelAndJoin()
    }
    @Test fun stalePaginationCannotReplaceNewGeneration()=runTest{
        val generation=WorkspaceReadGeneration()
        val old=generation.begin()
        val response=CompletableDeferred<String>()
        var displayed="old list"
        val pending=launch{val next=response.await();if(generation.accepts(old))displayed=next}
        val fresh=generation.begin()
        displayed="new filtered list"
        response.complete("old pagination response")
        pending.join()
        assertEquals("new filtered list",displayed)
        assertFalse(generation.accepts(old));assertTrue(generation.accepts(fresh))
    }
}

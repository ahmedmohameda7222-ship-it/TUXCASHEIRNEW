package com.tux.admin.ui

import androidx.compose.runtime.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.tux.admin.data.*


/** A single active surface probes cheaply while visible. On stop, cancel and forget its
 * baseline; a resumed surface catches up. Do not fetch or apply snapshots during edits. */
@Composable
internal fun ForegroundAdminRefresh(
    repo:AdminRepository,
    refreshKey:Any?,
    destination:Destination,
    enabled:Boolean=true,
    blocked:()->Boolean,
    refresh:suspend ()->Boolean,
) {
    val owner=LocalLifecycleOwner.current
    val currentBlocked by rememberUpdatedState(blocked)
    val currentRefresh by rememberUpdatedState(refresh)
    LaunchedEffect(repo,owner,refreshKey,destination,enabled){
        if(!enabled)return@LaunchedEffect
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED){
            runAdminRevisionPolling(AdminRevisionSnapshot.forDestination(destination),
                signedIn={repo.api.session!=null},blocked={currentBlocked()},
                readRevision={repo.revisions()},refresh={currentRefresh()})
        }
    }
}

package com.tux.admin.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import com.tux.admin.R
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tux.admin.data.*
import kotlinx.serialization.json.JsonObject

@Composable fun TuxBrandLogo(size:Dp){
    Image(painterResource(R.drawable.tux_brand_logo),contentDescription=null,
        modifier=Modifier.size(size).testTag("tux-brand-logo").clip(MaterialTheme.shapes.small)
            .background(Color.White).padding(size*0.12f))
}
@Composable fun TuxCard(modifier: Modifier=Modifier, onClick:(()->Unit)?=null, content:@Composable ColumnScope.()->Unit) {
    val clickable=if(onClick!=null) modifier.clickable(onClick=onClick) else modifier
    Surface(modifier=clickable.fillMaxWidth(),shape=MaterialTheme.shapes.medium,color=MaterialTheme.colorScheme.surface,
        border=BorderStroke(1.dp,MaterialTheme.colorScheme.outlineVariant),shadowElevation=0.dp) {
        Column(Modifier.padding(12.dp),verticalArrangement=Arrangement.spacedBy(8.dp),content=content)
    }
}
@Composable fun SectionHeading(title:String,subtitle:String?=null,action:(()->Unit)?=null,actionLabel:String="Add") {
    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title,style=MaterialTheme.typography.headlineSmall,fontWeight=FontWeight.Bold)
            if(!subtitle.isNullOrBlank()) Text(subtitle,style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if(action!=null) Button(onClick=action,contentPadding=PaddingValues(horizontal=16.dp,vertical=10.dp)){ Text(actionLabel) }
    }
}
@Composable fun MetricTile(label:String,value:String,modifier:Modifier=Modifier,onClick:(()->Unit)?=null) {
    TuxCard(modifier,onClick) {
        Text(label,style=MaterialTheme.typography.labelLarge,color=MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value,style=MaterialTheme.typography.titleLarge,fontWeight=FontWeight.Bold)
    }
}
@Composable fun StatusPill(label:String,good:Boolean?=null) {
    val bg=when(good){true->MaterialTheme.colorScheme.primaryContainer;false->MaterialTheme.colorScheme.errorContainer;null->MaterialTheme.colorScheme.surfaceVariant}
    val fg=when(good){true->MaterialTheme.colorScheme.onPrimaryContainer;false->MaterialTheme.colorScheme.onErrorContainer;null->MaterialTheme.colorScheme.onSurfaceVariant}
    Surface(color=bg,shape=RoundedCornerShape(99.dp)) {Text(label,Modifier.padding(horizontal=11.dp,vertical=5.dp),style=MaterialTheme.typography.labelMedium,color=fg,fontWeight=FontWeight.SemiBold)}
}
@Composable fun ListRow(title:String,subtitle:String?=null,amount:String?=null,status:String?=null,positive:Boolean?=null,onClick:(()->Unit)?=null) {
    TuxCard(onClick=onClick) {
        Row(horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.Top) {
            Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(5.dp)) {
                Text(title,style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.SemiBold)
                if(!subtitle.isNullOrBlank()) Text(subtitle,color=MaterialTheme.colorScheme.onSurfaceVariant,style=MaterialTheme.typography.bodyMedium)
                if(status!=null) StatusPill(status,positive)
            }
            if(amount!=null) Text(amount,modifier=Modifier.widthIn(max=144.dp),fontWeight=FontWeight.Bold,style=MaterialTheme.typography.bodyLarge)
            if(onClick!=null) Text("›",style=MaterialTheme.typography.titleLarge,color=MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}
@Composable fun EmptyState(title:String,detail:String,action:(()->Unit)?=null) {
    TuxCard {
        Text(title,style=MaterialTheme.typography.titleMedium,fontWeight=FontWeight.SemiBold)
        Text(detail,color=MaterialTheme.colorScheme.onSurfaceVariant)
        if(action!=null) OutlinedButton(onClick=action){Text("Try again")}
    }
}
@Composable fun LoadingCards() {
    Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
        repeat(3) { TuxCard { Box(Modifier.fillMaxWidth(.65f).height(16.dp).background(MaterialTheme.colorScheme.surfaceVariant,RoundedCornerShape(6.dp))); Box(Modifier.fillMaxWidth(.4f).height(12.dp).background(MaterialTheme.colorScheme.surfaceVariant,RoundedCornerShape(6.dp))) } }
    }
}
fun humanize(value:String?):String = value?.lowercase()?.replace('_',' ')?.split(' ')?.joinToString(" "){it.replaceFirstChar{c->c.uppercase()}} ?: "Unavailable"
fun readableError(error:Throwable):String = when(error){
    is AdminApiException -> when(error.code){
        "invalid_pin","invalid_login_request","invalid_credentials"->"PIN could not be verified."
        "session_required"->"Your session expired. Sign in again."
        "insufficient_stock"->"Not enough available stock."
        "origin_not_allowed"->"The server rejected this app connection."
        else->humanize(error.code)
    }
    is java.io.IOException ->"Check your internet connection and try again."
    else -> error.message?.take(200) ?: "Something went wrong. Try again."
}

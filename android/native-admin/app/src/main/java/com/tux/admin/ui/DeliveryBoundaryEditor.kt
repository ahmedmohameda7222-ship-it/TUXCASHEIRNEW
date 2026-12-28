package com.tux.admin.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlin.math.*

/** No tile provider or GPS tracking: geometry only, using explicit coordinates. */
@Composable
fun DeliveryBoundaryEditor(geographic:Boolean,points:List<DeliveryZonePoint>,enabled:Boolean,onMode:(Boolean)->Unit,onPoints:(List<DeliveryZonePoint>)->Unit){
    var lat by remember{mutableStateOf("")};var lng by remember{mutableStateOf("")}
    val candidate=DeliveryZonePoint.parse(lat,lng)
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)){
        Text("Zone coverage",style=MaterialTheme.typography.titleMedium)
        Row(Modifier.fillMaxWidth().heightIn(min=48.dp).testTag("zone-mode-manual").selectable(!geographic,enabled=enabled,role=Role.RadioButton,onClick={onMode(false)}),verticalAlignment=Alignment.CenterVertically){RadioButton(selected=!geographic,onClick=null,enabled=enabled);Spacer(Modifier.width(8.dp));Text("Manual fee (POS only)")}
        Row(Modifier.fillMaxWidth().heightIn(min=48.dp).testTag("zone-mode-geographic").selectable(geographic,enabled=enabled,role=Role.RadioButton,onClick={onMode(true)}),verticalAlignment=Alignment.CenterVertically){RadioButton(selected=geographic,onClick=null,enabled=enabled);Spacer(Modifier.width(8.dp));Text("Geographic area")}
        if(geographic){
            Text("Enter verified coordinates. The preview shows the boundary, not a street map.",style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
            if(points.isNotEmpty()) BoundaryGeometryPreview(points)
            OutlinedTextField(lat,{lat=it.take(40)},label={Text("Latitude")},modifier=Modifier.fillMaxWidth().testTag("zone-latitude"),singleLine=true,enabled=enabled,keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Text),placeholder={Text("29.90")})
            OutlinedTextField(lng,{lng=it.take(40)},label={Text("Longitude")},modifier=Modifier.fillMaxWidth().testTag("zone-longitude"),singleLine=true,enabled=enabled,keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Text),placeholder={Text("31.25")})
            OutlinedButton(onClick={candidate?.let{onPoints(points+it);lat="";lng=""}},enabled=enabled&&candidate!=null&&candidate !in points&&points.size<100,modifier=Modifier.fillMaxWidth().testTag("zone-add-point")){Text("Add point")}
            if(lat.isNotBlank()&&lng.isNotBlank()&&candidate==null)Text("Enter latitude −85 to 85 and longitude −180 to 180",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
            if(candidate!=null&&candidate in points)Text("Point already exists",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
            points.forEachIndexed{index,p->
                Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically){
                    Text("${index+1}. ${p.latitude.toPlainString()}, ${p.longitude.toPlainString()}",modifier=Modifier.weight(1f),style=MaterialTheme.typography.bodySmall)
                    TextButton(onClick={onPoints(points.filterIndexed{i,_->i!=index})},enabled=enabled,modifier=Modifier.testTag("zone-remove-point-$index")){Text("Remove")}
                }
            }
            val valid=validDeliveryPolygon(points)
            Text(if(valid)"Valid boundary" else "${points.size} points · add 3–100 non-crossing points",style=MaterialTheme.typography.bodySmall,color=if(valid)MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable private fun BoundaryGeometryPreview(points:List<DeliveryZonePoint>){
    val accent=MaterialTheme.colorScheme.primary
    val bg=MaterialTheme.colorScheme.surfaceVariant
    TuxCard {
        Text("Boundary preview",style=MaterialTheme.typography.labelLarge)
        Canvas(Modifier.fillMaxWidth().height(104.dp)){
            drawRect(bg)
            val meanLat=points.map{it.latitude.toDouble()}.average()*PI/180
            val lonScale=cos(meanLat).coerceAtLeast(.08)
            val xs=points.map{it.longitude.toDouble()*lonScale};val ys=points.map{it.latitude.toDouble()}
            val dx=(xs.max()-xs.min()).coerceAtLeast(1e-10);val dy=(ys.max()-ys.min()).coerceAtLeast(1e-10)
            val pad=12.dp.toPx();val scale=min((size.width-2*pad).coerceAtLeast(1f)/dx,(size.height-2*pad).coerceAtLeast(1f)/dy)
            val positions=xs.indices.map{i->Offset((size.width/2+(xs[i]-(xs.max()+xs.min())/2)*scale).toFloat(),(size.height/2-(ys[i]-(ys.max()+ys.min())/2)*scale).toFloat())}
            val path=Path().apply{positions.firstOrNull()?.let{moveTo(it.x,it.y)};positions.drop(1).forEach{lineTo(it.x,it.y)};if(points.size>=3)close()}
            if(validDeliveryPolygon(points))drawPath(path,accent.copy(alpha=.20f))
            drawPath(path,accent,style=Stroke(width=2.dp.toPx()))
            positions.forEach{drawCircle(accent,radius=3.dp.toPx(),center=it)}
        }
    }
}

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
fun DeliveryBoundaryEditor(geographic:Boolean,points:List<DeliveryZonePoint>,enabled:Boolean,editing:Boolean,onMode:(Boolean)->Unit,onPoints:(List<DeliveryZonePoint>)->Unit,onEditingChange:(Boolean)->Unit){
    var lat by remember{mutableStateOf("")};var lng by remember{mutableStateOf("")}
    var replacement by remember{mutableStateOf<Int?>(null)}
    var history by remember{mutableStateOf<List<List<DeliveryZonePoint>>>(emptyList())}
    val candidate=DeliveryZonePoint.parse(lat,lng)
    val duplicate=candidate!=null&&points.withIndex().any{it.index!=replacement&&it.value==candidate}
    fun change(next:List<DeliveryZonePoint>){history=history.takeLast(99)+listOf(points);onPoints(next)}
    fun clearInput(){lat="";lng="";replacement=null}
    fun switchMode(next:Boolean){history=emptyList();clearInput();onMode(next)}
    Column(verticalArrangement=Arrangement.spacedBy(8.dp)){
        Text("Zone coverage",style=MaterialTheme.typography.titleMedium)
        Row(Modifier.fillMaxWidth().heightIn(min=48.dp).testTag("zone-mode-manual").selectable(!geographic,enabled=enabled,role=Role.RadioButton,onClick={if(geographic)switchMode(false)}),verticalAlignment=Alignment.CenterVertically){RadioButton(selected=!geographic,onClick=null,enabled=enabled);Spacer(Modifier.width(8.dp));Text("Manual fee (POS only)")}
        Row(Modifier.fillMaxWidth().heightIn(min=48.dp).testTag("zone-mode-geographic").selectable(geographic,enabled=enabled,role=Role.RadioButton,onClick={if(!geographic)switchMode(true)}),verticalAlignment=Alignment.CenterVertically){RadioButton(selected=geographic,onClick=null,enabled=enabled);Spacer(Modifier.width(8.dp));Text("Geographic area")}
        if(geographic){
            Text("3 minimum, up to 100 points. Enter verified coordinates; use web Admin for the street map.",style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
            if(points.isNotEmpty()) BoundaryGeometryPreview(points)
            val valid=validDeliveryPolygon(points)
            if(editing){
                OutlinedTextField(lat,{lat=it.take(40)},label={Text("Latitude")},modifier=Modifier.fillMaxWidth().testTag("zone-latitude"),singleLine=true,enabled=enabled,keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Text),placeholder={Text("29.90")})
                OutlinedTextField(lng,{lng=it.take(40)},label={Text("Longitude")},modifier=Modifier.fillMaxWidth().testTag("zone-longitude"),singleLine=true,enabled=enabled,keyboardOptions=KeyboardOptions(keyboardType=KeyboardType.Text),placeholder={Text("31.25")})
                OutlinedButton(onClick={candidate?.let{point->change(if(replacement!=null)points.mapIndexed{i,p->if(i==replacement)point else p} else points+point);clearInput()}},enabled=enabled&&candidate!=null&&!duplicate&&(replacement!=null||points.size<100),modifier=Modifier.fillMaxWidth().testTag("zone-add-point")){Text(if(replacement==null)"Add point" else "Replace point")}
                if(replacement!=null||lat.isNotBlank()||lng.isNotBlank())TextButton(onClick={clearInput()},enabled=enabled){Text("Clear point entry")}
                if(lat.isNotBlank()&&lng.isNotBlank()&&candidate==null)Text("Enter latitude −85 to 85 and longitude −180 to 180",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
                if(duplicate)Text("Point already exists",color=MaterialTheme.colorScheme.error,style=MaterialTheme.typography.bodySmall)
            }
            points.forEachIndexed{index,p->
                Column(Modifier.fillMaxWidth()){
                    Text("${index+1}. ${p.latitude.toPlainString()}, ${p.longitude.toPlainString()}",style=MaterialTheme.typography.bodySmall)
                    if(editing)Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween){
                        TextButton(onClick={replacement=index;lat=p.latitude.toPlainString();lng=p.longitude.toPlainString()},enabled=enabled,modifier=Modifier.testTag("zone-edit-point-$index")){Text("Edit")}
                        TextButton(onClick={insertDeliveryPointAfter(points,index)?.let{change(it);clearInput()}},enabled=enabled&&insertDeliveryPointAfter(points,index)!=null,modifier=Modifier.testTag("zone-insert-point-$index")){Text("Insert")}
                        TextButton(onClick={change(points.filterIndexed{i,_->i!=index});clearInput()},enabled=enabled,modifier=Modifier.testTag("zone-remove-point-$index")){Text("Remove")}
                    }
                }
            }
            Text(when{!valid&&points.size<3->"${points.size} of 3 points needed";!valid->"Invalid boundary: remove duplicate or crossing edges";editing&&points.size==100->"100 points · Maximum reached";editing->"${points.size} points · Keep editing or finish";else->"Boundary ready · ${points.size} points"},style=MaterialTheme.typography.bodySmall,color=if(valid)MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
            if(editing)Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(8.dp)){
                OutlinedButton(onClick={history.lastOrNull()?.let{onPoints(it);history=history.dropLast(1);clearInput()}},enabled=enabled&&history.isNotEmpty(),modifier=Modifier.weight(1f).testTag("zone-undo")){Text("Undo")}
                Button(onClick={clearInput();history=emptyList();onEditingChange(false)},enabled=enabled&&valid&&replacement==null&&lat.isBlank()&&lng.isBlank(),modifier=Modifier.weight(1f).testTag("zone-finish")){Text("Finish")}
            } else OutlinedButton(onClick={history=emptyList();onEditingChange(true)},enabled=enabled,modifier=Modifier.fillMaxWidth().testTag("zone-edit-boundary")){Text("Edit boundary")}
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

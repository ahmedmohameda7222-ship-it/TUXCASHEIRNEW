package com.tux.admin.ui

import androidx.compose.foundation.layout.*
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.UUID
import java.math.BigDecimal

@Composable internal fun LabelSwitch(label:String,value:Boolean,enabled:Boolean,onChange:(Boolean)->Unit){
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween,verticalAlignment=Alignment.CenterVertically){Text(label,Modifier.weight(1f));Switch(value,onChange,enabled=enabled)}
}
@Composable internal fun Input(value:String,label:String,onChange:(String)->Unit,enabled:Boolean,decimal:Boolean=false){
    OutlinedTextField(value,onChange,modifier=Modifier.fillMaxWidth(),label={Text(label)},singleLine=true,enabled=enabled,
        keyboardOptions=KeyboardOptions(keyboardType=if(decimal)KeyboardType.Decimal else KeyboardType.Text))
}
@Composable fun InventoryEditor(repo:AdminRepository,item:JsonObject?,onClose:()->Unit,onSaved:()->Unit){
    val owner=requireNotNull(repo.api.session).isOwner
    var name by remember{mutableStateOf(item?.string("name")?:"")}
    var unit by remember{mutableStateOf(item?.string("unitLabel")?:"")}
    var threshold by remember{mutableStateOf(item?.long("lowStockThresholdMicros")?.let(::quantity)?:"")}
    var bulk by remember{mutableStateOf(item?.string("trackingMode")=="BULK_MANUAL")}
    var opening by remember{mutableStateOf("")};var cost by remember{mutableStateOf("")}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    var deletion by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope()
    val thresholdMicros=microsFromText(threshold);val openingMicros=microsFromText(opening);val openingCost=minorFromText(cost)
    val valid=name.isNotBlank()&&unit.isNotBlank()&&(threshold.isBlank()||thresholdMicros!=null)&&
        (opening.isBlank()||openingMicros!=null)&&(cost.isBlank()||(openingMicros?:0)>0&&openingCost!=null)
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text(if(item==null)"Add inventory item" else "Edit item")},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        Input(name,"Item name",{name=it.take(160)},!busy)
        Input(unit,"Unit (kg, g, L, ml, piece…)",{unit=it.take(80)},!busy&&item==null)
        Input(threshold,"Low-stock limit", {threshold=it},!busy,true)
        LabelSwitch("Bulk / manually tracked",bulk,!busy){bulk=it}
        if(item==null&&owner){
            Text("Opening stock",style=MaterialTheme.typography.titleMedium)
            Input(opening,"Existing quantity (optional)",{opening=it},!busy,true)
            Input(cost,"Unit cost (optional)",{cost=it},!busy,true)
            Text("Leave the cost blank if it is unknown.",style=MaterialTheme.typography.bodySmall)
        }
        if(item!=null&&owner)TextButton(onClick={deletion=true},enabled=!busy){Text("Delete item",color=MaterialTheme.colorScheme.error)}
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=valid&&!busy,onClick={
        busy=true;scope.launch{
            try{
                repo.inventoryDefinition(if(item==null)"item.create" else "item.update",item,buildJsonObject{
                    put("name",name.trim());put("unitLabel",unit.trim());put("trackingMode",if(bulk)"BULK_MANUAL" else "RECIPE_TRACKED")
                    put("lowStockThresholdMicros",thresholdMicros?.let(::JsonPrimitive)?:JsonNull)
                    if(item==null&&owner&&openingMicros!=null){put("openingQuantityMicros",openingMicros);put("openingUnitCostMinor",openingCost?.let(::JsonPrimitive)?:JsonNull)}
                });onSaved()
            }catch(e:Exception){error=readableError(e)}finally{busy=false}
        }
    }){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
    if(deletion&&item!=null)AlertDialog(onDismissRequest={if(!busy)deletion=false},title={Text("Delete item?")},text={Text("Stock and recipe dependencies are checked by the server before removal.")},
        confirmButton={TextButton(enabled=!busy,onClick={busy=true;scope.launch{try{repo.inventoryDefinition("item.delete",item,JsonObject(emptyMap()));onSaved()}catch(e:Exception){error=readableError(e);deletion=false}finally{busy=false}}}){Text("Delete",color=MaterialTheme.colorScheme.error)}},
        dismissButton={TextButton(enabled=!busy,onClick={deletion=false}){Text("Keep item")}})
}
@Composable fun StockAdjustment(repo:AdminRepository,item:JsonObject,onClose:()->Unit,onSaved:()->Unit){
    var qty by remember{mutableStateOf("")};var reason by remember{mutableStateOf("")};var note by remember{mutableStateOf("")}
    var waste by remember{mutableStateOf(false)};var decrease by remember{mutableStateOf(false)}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)}
    val scope=rememberCoroutineScope()
    val q=microsFromText(qty)
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text("Stock adjustment")},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)){
        LabelSwitch("Record waste",waste,!busy){waste=it}
        if(!waste)LabelSwitch("Decrease stock",decrease,!busy){decrease=it}
        Input(qty,"Quantity ("+(item.string("unitLabel")?:"units")+")",{qty=it},!busy,true)
        Input(reason,"Reason",{reason=it},!busy);Input(note,"Note (optional)",{note=it},!busy)
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&q!=null&&q>0&&reason.isNotBlank(),onClick={busy=true;scope.launch{try{
        repo.inventoryAdjustment(requireNotNull(item.string("id")),if(decrease&&!waste)-q!! else q!!,reason,note,waste);onSaved()
    }catch(e:Exception){error=readableError(e)}finally{busy=false}}}){Text(if(busy)"Saving…" else "Save")}},dismissButton={TextButton(enabled=!busy,onClick=onClose){Text("Cancel")}})
}
@Composable fun CatalogEditor(repo:AdminRepository,workspace:JsonObject,entity:JsonObject?,categoryId:String?,onClose:()->Unit,onSaved:()->Unit){
    val newId=remember{UUID.randomUUID().toString()}
    var name by remember{mutableStateOf(entity?.string("name")?:"")}
    var description by remember{mutableStateOf(entity?.string("description")?:"")}
    var price by remember{mutableStateOf(entity?.long("priceMinor")?.let{BigDecimal.valueOf(it,2).toPlainString()}?:"")}
    var active by remember{mutableStateOf(entity?.bool("active")?:true)}
    var soldOut by remember{mutableStateOf(entity?.bool("soldOut")?:false)}
    var bestSeller by remember{mutableStateOf(entity?.bool("bestSeller")?:false)}
    var busy by remember{mutableStateOf(false)};var error by remember{mutableStateOf<String?>(null)};var deletion by remember{mutableStateOf(false)}
    val scope=rememberCoroutineScope();val p=minorFromText(price)
    val isProduct=categoryId!=null
    val productId=entity?.string("id")?:newId
    val shopId=requireNotNull(repo.api.session).shopId
    val context=LocalContext.current
    var imageKey by remember{mutableStateOf(entity?.string("imageKey"))}
    var newImage by remember{mutableStateOf<android.net.Uri?>(null)}
    var bundle by remember{mutableStateOf<JsonObject?>(null)}
    var advancedLoading by remember{mutableStateOf(isProduct)}
    var showRelations by remember{mutableStateOf(false)}
    var combo by remember{mutableStateOf(entity?.bool("isCombo")==true)}
    val recipe=remember{mutableStateMapOf<String,String>()}
    val extras=remember{mutableStateMapOf<String,Boolean>()}
    val beverages=remember{mutableStateMapOf<String,Boolean>()}
    val picker=rememberLauncherForActivityResult(ActivityResultContracts.GetContent()){uri->if(uri!=null)newImage=uri}
    LaunchedEffect(isProduct,productId){
        if(isProduct)try{
            bundle=repo.catalogAdvanced(requireNotNull(workspace.long("currentPublishVersion")))
            val snapshot=requireNotNull(bundle!!.obj("snapshot"))
            snapshot.rows("recipeLines").filter{it.string("productId")==productId}.forEach{r->r.string("inventoryItemId")?.let{recipe[it]=quantity(r.long("quantityMicros"))}}
            snapshot.rows("productModifierLinks").filter{it.string("productId")==productId}.forEach{r->r.string("modifierId")?.let{extras[it]=true}}
            snapshot.rows("comboBeverageOptions").filter{it.string("comboProductId")==productId}.forEach{r->r.string("beverageProductId")?.let{beverages[it]=true}}
        }catch(e:Exception){error=readableError(e)}finally{advancedLoading=false}
    }
    fun relations():JsonObject?{
        if(!isProduct)return null
        val snapshot=requireNotNull(bundle?.obj("snapshot"))
        return buildJsonObject{
            put("recipeLines",buildJsonArray{recipe.filterValues{it.isNotBlank()}.forEach{(id,qty)->add(buildJsonObject{
                put("shopId",shopId);put("productId",productId);put("inventoryItemId",id);put("quantityMicros",requireNotNull(microsFromText(qty)).also{require(it>0)})
            })}})
            put("modifierLinks",buildJsonArray{extras.filterValues{it}.keys.forEachIndexed{index,id->
                val old=snapshot.rows("productModifierLinks").find{it.string("productId")==productId&&it.string("modifierId")==id}
                add(buildJsonObject{put("shopId",shopId);put("productId",productId);put("modifierId",id);put("maxQuantity",old?.get("maxQuantity")?:JsonNull);put("sortOrder",old?.long("sortOrder")?:index.toLong())})
            }})
            put("comboBeverageOptions",buildJsonArray{if(combo)beverages.filterValues{it}.keys.forEachIndexed{index,id->
                val old=snapshot.rows("comboBeverageOptions").find{it.string("comboProductId")==productId&&it.string("beverageProductId")==id}
                add(buildJsonObject{put("shopId",shopId);put("comboProductId",productId);put("beverageProductId",id);put("sortOrder",old?.long("sortOrder")?:index.toLong())})
            }})
        }
    }
    AlertDialog(onDismissRequest={if(!busy)onClose()},title={Text((if(entity==null)"Add " else "Edit ")+(if(isProduct)"product" else "category"))},text={Column(Modifier.verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(12.dp)){
        Input(name,"Name",{name=it.take(160)},!busy)
        Input(description,"Description",{description=it.take(600)},!busy)
        if(isProduct){
            Input(price,"Price (EGP)",{price=it},!busy&&repo.api.session?.permits("catalog.pricing")==true,true)
            LabelSwitch("Sold out",soldOut,!busy){soldOut=it};LabelSwitch("Best seller",bestSeller,!busy){bestSeller=it}
            LabelSwitch("Combo",combo,!busy){combo=it}
            OutlinedButton(onClick={picker.launch("image/*")},enabled=!busy){Text(if(newImage!=null)"Change selected photo" else if(imageKey!=null)"Replace photo" else "Choose photo")}
            if(advancedLoading)LinearProgressIndicator(Modifier.fillMaxWidth())
            if(bundle!=null)OutlinedButton(onClick={showRelations=!showRelations},enabled=!busy){Text(if(showRelations)"Hide recipe & extras" else "Edit recipe & extras")}
            if(showRelations&&bundle!=null){
                Text("Recipe quantities (inventory base unit)",style=MaterialTheme.typography.titleMedium)
                val inventory=bundle!!.rows("inventoryItems")
                inventory.filter{it.bool("active")==true||recipe.containsKey(it.string("id"))}.forEach{r->r.string("id")?.let{id->
                    Input(recipe[id].orEmpty(),(r.string("name")?:"Ingredient")+" ("+(r.string("unitLabel")?:"unit")+")",{recipe[id]=it},!busy,true)
                }}
                Text("Extras",style=MaterialTheme.typography.titleMedium)
                bundle!!.obj("snapshot")?.rows("modifiers").orEmpty().filter{it.bool("active")==true||extras[it.string("id")]==true}.forEach{r->r.string("id")?.let{id->
                    LabelSwitch(r.string("name")?:r.string("label")?:"Extra",extras[id]==true,!busy){extras[id]=it}
                }}
                if(combo){
                    Text("Beverage options",style=MaterialTheme.typography.titleMedium)
                    workspace.rows("products").filter{it.string("id")!=productId&&it.bool("active")==true}.forEach{r->r.string("id")?.let{id->
                        LabelSwitch(r.string("name")?:"Product",beverages[id]==true,!busy){beverages[id]=it}
                    }}
                }
            }
        }
        LabelSwitch("Available",active,!busy){active=it}
        if(entity!=null)TextButton(onClick={deletion=true},enabled=!busy){Text("Delete",color=MaterialTheme.colorScheme.error)}
        error?.let{Text(it,color=MaterialTheme.colorScheme.error)}
    }},confirmButton={TextButton(enabled=!busy&&name.isNotBlank()&&(!isProduct||(p!=null&&bundle!=null&&!advancedLoading&&(entity!=null||repo.api.session?.permits("catalog.pricing")==true))),onClick={
        busy=true;scope.launch{try{
            val advanced=relations()
            newImage?.let{uri->
                val mime=context.contentResolver.getType(uri)?:error("Choose a supported image")
                val bytes=withContext(Dispatchers.IO){context.contentResolver.openInputStream(uri)?.use{input->
                    val out=java.io.ByteArrayOutputStream(); val buffer=ByteArray(8192)
                    while(true){val n=input.read(buffer);if(n<0)break;require(out.size()+n<=2097152){"Image must be 2 MB or smaller"};out.write(buffer,0,n)}
                    out.toByteArray()
                }?:error("Could not read photo")}
                imageKey=repo.api.uploadCatalogImage(productId,entity==null,mime,bytes);newImage=null
            }
            repo.saveCatalogEntity(workspace,entity,categoryId,newId,name,description,p,active,soldOut,bestSeller,imageKey,combo,advanced);onSaved()
        }catch(e:Exception){error=readableError(e)}finally{busy=false}}
    }){Text(if(busy)"Publishing…" else "Publish")}},dismissButton={TextButton(onClick=onClose,enabled=!busy){Text("Cancel")}})
    if(deletion&&entity!=null)AlertDialog(onDismissRequest={if(!busy)deletion=false},title={Text("Delete "+(if(isProduct)"product" else "category")+"?")},text={Text("This change publishes to Menu and Operations. Existing historical orders are retained.")},
        confirmButton={TextButton(enabled=!busy,onClick={busy=true;scope.launch{try{repo.deleteCatalogEntity(workspace,requireNotNull(entity.string("id")),isProduct);onSaved()}catch(e:Exception){error=readableError(e);deletion=false}finally{busy=false}}}){Text("Delete and publish",color=MaterialTheme.colorScheme.error)}},
        dismissButton={TextButton(enabled=!busy,onClick={deletion=false}){Text("Cancel")}})
}

package com.tux.admin.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ShoppingCart
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.dp
import com.tux.admin.data.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.URI
import javax.net.ssl.HttpsURLConnection

private val photos=object:LruCache<String,Bitmap>(4*1024*1024){
    override fun sizeOf(key:String,value:Bitmap)=value.byteCount
}
@Composable fun CatalogPhoto(repo:AdminRepository,imageKey:String?,large:Boolean=false){
    var bitmap by remember(imageKey){mutableStateOf<Bitmap?>(null)}
    LaunchedEffect(imageKey){
        if(imageKey==null)return@LaunchedEffect
        val cached=photos.get(imageKey)
        if(cached!=null){bitmap=cached;return@LaunchedEffect}
        runCatching{
            val shop=requireNotNull(repo.api.session).shopId
            val response=repo.api.read("/api/admin/catalog-image",mapOf("shopId" to shop,"imageKey" to imageKey))
            val url=URI(requireNotNull(response.string("publicUrl")))
            require(url.scheme=="https"&&url.userInfo==null&&url.fragment==null&&url.host?.endsWith(".supabase.co")==true)
            withContext(Dispatchers.IO){
                val conn=url.toURL().openConnection() as HttpsURLConnection
                conn.instanceFollowRedirects=false;conn.connectTimeout=5000;conn.readTimeout=8000
                try{
                    require(conn.responseCode==200&&conn.contentType?.startsWith("image/")==true)
                    val bytes=conn.inputStream.use{input->
                        val out=java.io.ByteArrayOutputStream();val buffer=ByteArray(8192)
                        while(true){val n=input.read(buffer);if(n<0)break;require(out.size()+n<=2*1024*1024);out.write(buffer,0,n)}
                        out.toByteArray()
                    }
                    val bounds=BitmapFactory.Options().apply{inJustDecodeBounds=true}
                    BitmapFactory.decodeByteArray(bytes,0,bytes.size,bounds)
                    require(bounds.outWidth in 1..16000&&bounds.outHeight in 1..16000)
                    val sample=BitmapFactory.Options().apply{inSampleSize=1;while(maxOf(bounds.outWidth,bounds.outHeight)/inSampleSize>768)inSampleSize*=2}
                    BitmapFactory.decodeByteArray(bytes,0,bytes.size,sample)?.also{photos.put(imageKey,it)}
                }finally{conn.disconnect()}
            }
        }.onSuccess{bitmap=it}
    }
    val shape=RoundedCornerShape(12.dp)
    val size=if(large)Modifier.fillMaxWidth().height(180.dp)else Modifier.size(64.dp)
    Box(size.clip(shape).background(MaterialTheme.colorScheme.surfaceVariant),contentAlignment=Alignment.Center){
        bitmap?.let{Image(it.asImageBitmap(),contentDescription="Catalog product photo",modifier=Modifier.fillMaxSize(),contentScale=if(large)ContentScale.Fit else ContentScale.Crop)}
            ?:Icon(Icons.Default.ShoppingCart,contentDescription="No product photo",tint=MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
@Composable fun ProductRow(repo:AdminRepository,row:kotlinx.serialization.json.JsonObject,onClick:(()->Unit)?){
    TuxCard(onClick=onClick){
        Row(horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically){
            CatalogPhoto(repo,row.string("imageKey"))
            Column(Modifier.weight(1f),verticalArrangement=Arrangement.spacedBy(4.dp)){
                Text(row.string("name")?:"Product",style=MaterialTheme.typography.titleMedium)
                Text(money(row.long("priceMinor")),style=MaterialTheme.typography.bodyLarge)
                StatusPill(if(row.bool("soldOut")==true)"Sold out" else if(row.bool("active")==true)"Available" else "Inactive",row.bool("active")==true&&row.bool("soldOut")!=true)
            }
        }
    }
}

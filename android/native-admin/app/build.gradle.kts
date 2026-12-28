import java.security.KeyFactory
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.util.Base64

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
val origin = providers.gradleProperty("TUX_ADMIN_ORIGIN").orElse("").get()
val manifestUrl = providers.gradleProperty("TUX_UPDATE_MANIFEST_URL").orElse("").get()
val publicKey = providers.gradleProperty("TUX_UPDATE_PUBLIC_KEY").orElse("").get()
val updateHosts = providers.gradleProperty("TUX_UPDATE_HOSTS").orElse("").get()
fun quoted(value: String): String {
    require(!value.contains('\n') && !value.contains('\r') && !value.contains('"') && !value.contains('\\'))
    return "\"" + value + "\""
}
val releaseKeystore = providers.environmentVariable("TUX_ANDROID_KEYSTORE").orNull
val releaseStorePassword = providers.environmentVariable("TUX_ANDROID_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("TUX_ANDROID_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("TUX_ANDROID_KEY_PASSWORD").orNull
val hasReleaseSigning = listOf(releaseKeystore,releaseStorePassword,releaseKeyAlias,releaseKeyPassword).all{!it.isNullOrBlank()}
val updateQa = providers.gradleProperty("TUX_UPDATE_QA").orElse("false").get()=="true"
val qaKeystore = providers.environmentVariable("TUX_ANDROID_QA_KEYSTORE").orNull
val qaPassword = providers.environmentVariable("TUX_ANDROID_QA_PASSWORD").orNull
if(updateQa) require(!qaKeystore.isNullOrBlank()&&!qaPassword.isNullOrBlank()) {"Disposable QA signer is required"}
android {
    namespace = "com.tux.admin"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.tux.admin"
        minSdk = 26
        targetSdk = 35
        versionCode = providers.gradleProperty("TUX_VERSION_CODE").orElse("112").get().toInt()
        versionName = providers.gradleProperty("TUX_VERSION_NAME").orElse("0.1.12-native").get()
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "ADMIN_ORIGIN", quoted(origin))
        buildConfigField("String", "UPDATE_MANIFEST_URL", quoted(manifestUrl))
        buildConfigField("String", "UPDATE_PUBLIC_KEY", quoted(publicKey))
        buildConfigField("String", "UPDATE_HOSTS", quoted(updateHosts))
    }
    signingConfigs {
        if(hasReleaseSigning) create("tuxRelease") {
            storeFile=file(requireNotNull(releaseKeystore))
            storePassword=releaseStorePassword
            keyAlias=releaseKeyAlias
            keyPassword=releaseKeyPassword
            storeType="PKCS12"
        }
        if(updateQa) create("qaUpdateSigner") {
            storeFile=file(requireNotNull(qaKeystore))
            storePassword=qaPassword
            keyAlias="updateqa"
            keyPassword=qaPassword
            storeType="PKCS12"
        }
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".nativeqa"
            versionNameSuffix = "-qa"
        }
        release {
            if(hasReleaseSigning) signingConfig=signingConfigs.getByName("tuxRelease")
            isMinifyEnabled = false
        }
        if(updateQa) create("updateqa") {
            initWith(getByName("release"))
            applicationIdSuffix=".updateqa"
            isDebuggable=true
            signingConfig=signingConfigs.getByName("qaUpdateSigner")
            matchingFallbacks+=listOf("release")
        }
    }
    if(updateQa) testBuildType="updateqa"
    buildFeatures { compose = true; buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    testOptions { unitTests.isReturnDefaultValues = false }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }

tasks.matching { it.name=="assembleRelease" || it.name=="bundleRelease" || it.name=="packageRelease" }.configureEach {
    doFirst {
        require(!updateQa&&hasReleaseSigning) {"Production signing is not configured"}
        require(origin=="https://tuxcasheirnew-admin.vercel.app"&&
            manifestUrl=="https://raw.githubusercontent.com/ahmedmohameda7222-ship-it/TUXCASHEIRNEW/android-updates/stable.manifest"&&
            updateHosts=="raw.githubusercontent.com,github.com,release-assets.githubusercontent.com,objects.githubusercontent.com") {"Production update trust configuration mismatch"}
        val key=KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(publicKey))) as RSAPublicKey
        require(key.modulus.bitLength()>=2048) {"Manifest RSA key too short"}
    }
}
tasks.matching { it.name=="assembleUpdateqa" || it.name=="packageUpdateqa" }.configureEach {
    doFirst {
        require(updateQa&&origin=="https://10.0.2.2"&&manifestUrl=="https://10.0.2.2/stable.manifest"&&updateHosts=="10.0.2.2") {"QA must use isolated HTTPS fixture only"}
    }
}
// Resolve precisely the reviewed, independently reproduced native dependency graph.
dependencyLocking { lockAllConfigurations() }

dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.9.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(platform("androidx.compose:compose-bom:2024.12.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}

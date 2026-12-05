import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Konfigurasi Firebase (google-services.json) datang dari GitHub secret saat build, tidak pernah di-commit.
// Tanpa file itu APK tetap jadi, tetapi notifikasi FCM mati (aplikasi memberi tahu di menu HP & Akun).
val hasFirebase = file("google-services.json").exists()
if (hasFirebase) apply(plugin = "com.google.gms.google-services")

// Kunci tanda tangan dari GitHub secret (ditulis workflow ke keystore.properties). Sama untuk semua versi,
// supaya APK baru bisa dipasang menimpa yang lama.
val signing = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val hasSigning = signing.getProperty("storeFile")?.let { rootProject.file(it).exists() } == true

val runNumber = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
// Versi SemVer (MAJOR.MINOR.PATCH) dari android/version.properties.
val appVersion = Properties().apply { rootProject.file("version.properties").inputStream().use { load(it) } }
    .getProperty("VERSION").trim()
    .also { require(Regex("""\d+\.\d+\.\d+""").matches(it)) { "VERSION di version.properties harus MAJOR.MINOR.PATCH, mis. 1.1.0" } }
val apiBase = (project.findProperty("pioApiBase") as String?) ?: "https://pioassist.itpio.id"

android {
    namespace = "id.itpio.piobot"
    compileSdk = 35

    defaultConfig {
        applicationId = "id.itpio.piobot"
        minSdk = 26
        targetSdk = 35
        versionCode = runNumber
        versionName = appVersion
        buildConfigField("String", "API_BASE", "\"$apiBase\"")
        buildConfigField("boolean", "HAS_FIREBASE", hasFirebase.toString())
        resourceConfigurations += listOf("in", "id")
    }

    signingConfigs {
        if (hasSigning) {
            create("release") {
                storeFile = rootProject.file(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
                enableV1Signing = true
                enableV2Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (hasSigning) signingConfig = signingConfigs.getByName("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2024.12.01")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.fragment:fragment-ktx:1.8.5")
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-process:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
}

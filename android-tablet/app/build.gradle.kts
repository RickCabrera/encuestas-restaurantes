plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// El workflow de GitHub Actions pasa la versión y la firma por variables de entorno.
// Sin ellas (compilación local) sale un APK release sin firmar; para probar usa assembleDebug.
val keystoreFile: String? = System.getenv("ANDROID_KEYSTORE_FILE")?.takeIf { it.isNotBlank() }

// Servidor con el que arranca la app recién instalada (sin escribir nada) y al que se mudan solas
// las tablets que tenían guardado un dominio anterior. Se puede cambiar al compilar.
val defaultServer: String = System.getenv("TABLET_SERVER_URL")?.takeIf { it.isNotBlank() } ?: "https://cuentanos.com.mx"
// Dominios que ya no existen y que son el mismo servidor que defaultServer.
val retiredHosts = listOf("encuestas.sitirt.mx")

android {
    namespace = "mx.sitirt.encuestas.tablet"
    compileSdk = 35

    defaultConfig {
        applicationId = "mx.sitirt.encuestas.tablet"
        minSdk = 24
        targetSdk = 35
        versionCode = System.getenv("VERSION_CODE")?.toIntOrNull() ?: 1
        versionName = System.getenv("VERSION_NAME")?.takeIf { it.isNotBlank() } ?: "1.2.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "DEFAULT_SERVER", "\"$defaultServer\"")
        buildConfigField("String", "RETIRED_HOSTS", "\"${retiredHosts.joinToString(",")}\"")
    }

    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = file(keystoreFile)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}

// Solo para pruebas: la app no usa ninguna biblioteca.
dependencies {
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}

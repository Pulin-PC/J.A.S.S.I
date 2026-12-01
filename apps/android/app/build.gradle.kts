import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// J.A.S.S.I's web screens ship inside the app: the repository's public/ folder is copied into the APK's assets
// (assets/public/) and served at https://appassets.androidplatform.net/ (MainActivity, WebViewAssetLoader).
val jassiWeb = layout.buildDirectory.dir("generated/jassiWeb")
val copyJassiWeb = tasks.register<Sync>("copyJassiWeb") {
    from(rootProject.file("../../public")) { exclude("_headers") }
    into(jassiWeb.map { it.dir("public") })
}
tasks.named("preBuild") { dependsOn(copyJassiWeb) }

android {
    namespace = "app.jassi.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.jassi.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 21
        versionName = "0.5.10"
    }
    buildFeatures { buildConfig = true }
    // Releases must always be signed with the SAME key, or installed apps refuse the update (Updater.kt checks it,
    // and so does Android). The published app is signed with this Mac's key, so that stays the default; release.sh
    // refuses to publish an APK signed with any other certificate.
    signingConfigs {
        create("release") {
            storeFile = file(providers.gradleProperty("jassiKeystore").orNull ?: "${System.getProperty("user.home")}/.android/debug.keystore")
            storePassword = providers.gradleProperty("jassiKeystorePassword").orNull ?: "android"
            keyAlias = providers.gradleProperty("jassiKeyAlias").orNull ?: "androiddebugkey"
            keyPassword = providers.gradleProperty("jassiKeyPassword").orNull ?: "android"
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }
    sourceSets["main"].assets.srcDir(jassiWeb)
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}

dependencies {
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.browser:browser:1.9.0")
    implementation("androidx.biometric:biometric:1.1.0")
    // biometric pulls in a very old fragment library that breaks permission prompts; use a current one
    implementation("androidx.fragment:fragment:1.8.9")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.onrender.jamming.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.onrender.jamming.app"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

val extensionVideoHook = rootProject.file("../Extension/video-hook.js")
val syncVideoHook by tasks.registering {
    description = "Copies Extension/video-hook.js into app assets when available."
    onlyIf { extensionVideoHook.exists() }
    if (extensionVideoHook.exists()) {
        inputs.file(extensionVideoHook)
        outputs.file(file("src/main/assets/video-hook.js"))
    }
    doLast {
        val target = file("src/main/assets/video-hook.js")
        target.parentFile.mkdirs()
        if (!target.exists() || !target.readBytes().contentEquals(extensionVideoHook.readBytes())) {
            extensionVideoHook.copyTo(target, overwrite = true)
        }
    }
}

tasks.named("preBuild") {
    dependsOn(syncVideoHook)
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.10.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.browser:browser:1.8.0")
}

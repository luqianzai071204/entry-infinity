plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

// 端侧读取令牌（X-EI-Edge）。取值顺序：-PeiServerKey / gradle.properties / local.properties
// local.properties 不进版本库，令牌默认放这里，改完直接出包即可，不必每次带 -P。
val eiServerKey: String = (project.findProperty("eiServerKey") as String?)
    ?: run {
        val lp = rootProject.file("local.properties")
        if (!lp.exists()) "" else
            (lp.readLines().firstOrNull { it.trimStart().startsWith("eiServerKey=") }
                ?.substringAfter("=")?.trim()?.replace("\\:", ":") ?: "")
    }

// 签名口令不写明文：从 gradle 属性或环境变量读取；keystore 本体不入库。
val eiStorePassword: String = (project.findProperty("eiStorePassword") as String?) ?: System.getenv("EI_STORE_PASSWORD").orEmpty()
val eiKeyPassword: String = (project.findProperty("eiKeyPassword") as String?) ?: System.getenv("EI_KEY_PASSWORD").orEmpty()

android {
    namespace = "xyz.entryinfinity.app"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "xyz.entryinfinity.one"
        minSdk = 26
        targetSdk = 35
        // 对外 Release 基线 1.0.0；versionCode 另立 100001 段，与本地内部迭代 1–59 区分开。
        versionCode = 100001
        versionName = "1.0.0"
        buildConfigField("String", "EI_SERVER_KEY", "\"$eiServerKey\"")

        // arm64 是真机；x86_64 是给模拟器/Docker 版的——不带它，MuMu 只能靠 arm 翻译跑 ggml，
        // 一进 forward_mul_mat 就 SIGILL，端侧模型也就永远没法在模拟器上验证。
        ndk {
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_static", "-DANDROID_ARM_NEON=ON")
            }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    signingConfigs {
        create("edge") {
            storeFile = rootProject.file("keystore/ei-release.jks")
            storePassword = eiStorePassword
            keyAlias = "ei"
            keyPassword = eiKeyPassword
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            signingConfig = signingConfigs.getByName("debug")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.getByName("edge")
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
    buildFeatures {
        buildConfig = true
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(project(":core"))
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.browser:browser:1.8.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    implementation("com.google.zxing:core:3.5.3")
    implementation("com.google.android.gms:play-services-tasks:18.2.0")
    // 正文渲染交给成熟库，别再手写 Markdown 解析（见 _BORROW-FROM-GITHUB.md）
    implementation("io.noties.markwon:core:4.6.2")
    implementation("io.noties.markwon:ext-tables:4.6.2")
    implementation("io.noties.markwon:ext-strikethrough:4.6.2")
    implementation("io.noties.markwon:linkify:4.6.2")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    // 端侧朗读：sherpa-onnx（Kotlin API + 预编译 so，static-link 版自带 ORT，避免和 OCR 的 ORT 撞库）
    implementation(files("libs/sherpa.aar"))
    // 官方只发 .tar.bz2，安卓没有内置 bz2 解压
    implementation("org.apache.commons:commons-compress:1.27.1")
    testImplementation("junit:junit:4.13.2")
}


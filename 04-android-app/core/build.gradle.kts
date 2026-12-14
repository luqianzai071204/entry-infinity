plugins {
    id("com.android.library") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

// 纯契约层：接口 JSON 的解析形状 + 出站地址策略。
// 这里不允许出现 Activity、WebView、OkHttp：只有解析和判断，
// 这样别的窗口（服务端、桌面端、脚本）也能照着同一份形状对齐。
android {
    namespace = "xyz.entryinfinity.core"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    testImplementation("junit:junit:4.13.2")
}
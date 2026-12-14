# 2026-12-11 端侧朗读接入 APK + ML Kit/PP-OCRv6 同批对比

本文记录两件事：① sherpa-onnx + matcha 中文朗读已经进包、在 MuMu 上跑通；② 用同一批页面把"包里的 ML Kit"和"服务器侧 PP-OCRv6"放在同一把尺子上量，给 OCR 是否值得换给出结论。

## 一、朗读（已进包，可用）

### 依赖

- `app/libs/sherpa.aar`（42,076,452 B）= `sherpa-onnx-static-link-onnxruntime-2.0.4.aar`，来自官方 release v2.0.4。
  - 选 static-link 变体是为了不和后续 OCR 的 onnxruntime 原生库撞包。
  - `jni/arm64-v8a/libsherpa-onnx-jni.so` 25.3MB、`x86_64` 28.45MB（abiFilters 只留这两个）。
- `org.apache.commons:commons-compress:1.27.1`：官方模型只发 `.tar.bz2`，安卓没有内置 bz2 解压。

### 代码

| 文件 | 作用 |
| --- | --- |
| `core/.../SpeechText.kt` | 朗读前文本规整：百分数 → 年份 → 时间 → 小数 → 整数，逐条正则，`readLong` 处理万/亿与补零 |
| `app/.../EiTts.kt` | 引擎加载、句子队列、AudioTrack（PCM_FLOAT）流式播放、`synthBench` 自检 |
| `app/.../TtsModel.kt` | 从 GitHub release 下载 tar.bz2（75MB）+ 声码器（3.7MB），用 commons-compress 解开并摊平到 `files/tts/` |
| `app/.../EiEdge.kt` | `speak()` 先走端侧朗读，模型不在或加载失败自动退回系统 TTS；`onSpeak` 事件仍走 `window.__EI.onSpeak` |
| `app/.../EdgePanel.kt` | 「朗读」区：状态（已装 xxMB · 就绪）、重装、试听、停止 |
| `app/.../TtsTestActivity.kt` | adb 自检入口：`--ez download true` / `--es text "..."` / `--ez speak true`，结果写 `files/ttstest.json` |

### 一个坑（值得记）

`sherpa-onnx` 的 Kotlin `OfflineTts(assetManager, config)`：**assetManager 给非 null 时，sherpa 只按 assets 里的相对路径找文件，绝对路径一律判为不存在**（`file-utils.cc` 的 `FileExists(mgr, path)` 只查 assets；issues #2562 明确要求"从 SD 卡/私有目录加载时把 assetManager 置 null"）。

第一次接的时候就是按常规传了 `ctx.assets`，报：

```
sherpa-onnx: Rule fst '/data/user/0/xyz.entryinfinity.one/files/tts/phone.fst' does not exist.
sherpa-onnx: Errors found in config!
java.lang.IllegalArgumentException: Invalid OfflineTtsConfig: failed to create native OfflineTts
```

文件明明在（`ls` 可见 88KB）。反编译 `OfflineTts` 的 `<init>` 能看到 `ifnull → newFromFile` 分支，说明 Kotlin 参数本身是可空的、null 就走文件模式。改成 `OfflineTts(assetManager = null, config = cfg)` 后一次通过。

### 实测（MuMu，x86_64，4 核）

| 指标 | 数值 |
| --- | --- |
| 模型体积 | 95,542,275 B（91MB，含 jieba dict 与三个 fst） |
| 下载+解压 | 40.2s（73MB 直连 GitHub，解压一并算） |
| 模型加载 | 4.1–4.9s（首次；之后进程内常驻） |
| 合成速度 | 40 字 → 7.96s 音频 / 1402ms，RTF 0.176；43 字 → 8.59s / 1579ms，RTF 0.184 |
| 数字规整 | `2026年12月11日，进度85%，室温26.5度，共1050条记录。` → `二零二六年十二月十一日，进度百分之八十五，室温二十六点五度，共一千零五十条记录。` |
| 音频 | 22050Hz 单声道，`files/tts-bench.wav` |

对照 python 侧（2 核 vm）matcha 的 RTF 0.12 与 CER 0.055，端侧数字一致，说明模型没被"移植坏"。

### 体积账

APK 从 43,162,026 B 涨到 100,125,891 B（+57MB）：

```
lib/arm64-v8a/libei_llama.so                 6.40MB
lib/arm64-v8a/libmlkit_google_ocr_pipeline.so 10.55MB
lib/arm64-v8a/libsherpa-onnx-jni.so          25.30MB
lib/x86_64/libei_llama.so                     7.38MB
lib/x86_64/libmlkit_google_ocr_pipeline.so    11.09MB
lib/x86_64/libsherpa-onnx-jni.so             28.45MB
```

如果要压：把 x86_64 拆成单独的模拟器包（`splits { abi { ... } }`），真机包能回到 ~72MB。这次没拆，是因为线上更新清单 `/api/app/update.json` 目前按单文件发布，拆包要一起改发布脚本。

## 二、OCR：同一批页面的正面对比

方法：用户自己的 6 份 PDF 各取一页（3 种退化：clean 200DPI / photo 倾斜+模糊+JPEG q52 / lowres 缩 45% 再放大）。ML Kit 在 MuMu 上用 `OcrBenchActivity` 跑，PP-OCRv6 在 vm 上用 rapidocr 3.10.1 跑（clean/photo/lowres 三轮）。CER 按字符级编辑距离，另算一版去掉全部标点，避免"半角/全角标点差异"把结论带偏。

| 页面 | ML Kit raw | ML Kit 去标点 | PP-OCRv6 raw | PP-OCRv6 去标点 |
| --- | --- | --- | --- | --- |
| long_doc_2_clean | 0.1093 | 0.0854 | 0.0464 | 0.0472 |
| novel_3_photo | 0.0987 | 0.0475 | 0.0133 | 0.0000 |
| prompt_card_0_photo | 0.1796 | 0.0769 | 0.0847 | 0.0547 |
| setting_book_1_lowres | 0.1554 | 0.0607 | 0.1071 | 0.0418 |
| speech_1_clean | 0.1346 | 0.0748 | 0.0579 | 0.0557 |
| **中文均值** | **0.1355** | **0.0691** | **0.0619** | **0.0399** |
| russian_textbook_0_clean | 0.9166 | 0.9526 | 0.8920 | 0.9123 |

### 结论

1. **差距是真的，但没 raw 数字看起来那么大**。raw 的 2.2 倍差主要来自 ML Kit 输出半角标点、且没有全角习惯；去标点后是 0.069 vs 0.040，约 1.7 倍、绝对值 3 个百分点。
2. **ML Kit 的错是"形近字"型**：并→井、简→筒、治→冶、于→手；PP-OCRv6 同页几乎全对（`并不是一次简单的政权更替`）。这类错误不会被后处理修掉，只能换模型。
3. **为 3 个百分点再加 31MB 模型 + onnxruntime（每个 ABI 10MB+）不划算**——尤其 APK 刚因为朗读涨到 100MB。所以这一轮**不把 PP-OCRv6 打进主包**：ML Kit 继续做默认，PP-OCRv6 留作"按需下载的可选引擎"（模型放 ModelStore，和 gguf 一样下载到 `files/models`，装过才启用）。
4. **俄语页两个引擎全废**（CER 0.89–0.95）：中文模型读西里尔必然如此，tesseract `rus+chi_sim` 也只会把西里尔认成同形拉丁字。俄语教材要单独接一个西里尔 rec 模型（或直接送服务器侧），这件事不能靠"换中文 OCR"解决。
5. 速度上 ML Kit 在 MuMu 上单页 5.6–15.4s（首次含模型解包），PP-OCRv6 在 2 核 vm 上 2.6–3.3s；真机（8 Gen 3）上 ML Kit 会快很多，但这条不是决策依据。

## 三、未做 / 下一步

- OCR 可选引擎的下载与切换（`ModelStore` 加 `role=ocr`，`InboxIngest` 按"装没装"选引擎）。
- 西里尔识别：需要单独验证一个 rec 模型（或服务器侧 OCR）。
- 真机（8 Gen 3 / arm64）上补一次朗读与 OCR 实测——目前所有数字都来自 MuMu x86_64。
- APK 拆 ABI 包（真机 ~72MB），需要同步改发布脚本。
- D 盘已同步到本次改动（含 `app/libs/sherpa.aar`）。
# OCR / TTS 选型实测（2026-12-11，未进 APK）

本轮只做候选调研与后台实测，不动工程源码（另一窗口在改 app）。所有数字都可在文末命令里复现。

## 一、结论先行

**OCR：不要做双引擎融合，直接换 PP-OCRv6 small。** 31MB，中文页 CER 比现用的 ML Kit 路线更有保障，比 tesseract 快 2–3 倍且更准。ML Kit 保留为"随手拍一张"的快速路径。

**TTS：用 sherpa-onnx 的 matcha-icefall-zh-baker（75MB）+ 数字转中文预处理。** 速度是 VITS 系列的 3–5 倍、体积只有 kokoro 的四分之一，接上数字预处理后可懂度反超所有候选。kokoro 作为"音质优先"可选项。

**两个负面结论，省掉后面两次弯路：**

1. 模型自报置信度不能当质量门。同一批页面，CER 从 0.006 到 0.222，置信度全部落在 0.93–0.999，没有任何区分度。所以"干置信度低再换引擎"的级联方案不成立。
2. 中文模型读俄语页全部报废，CER 0.87–0.94；tesseract 用 `rus+chi_sim` 会把西里尔字母认成拉丁同形字（`Внешность` → `BHeHocTb`）。你的俄语教材要用独立西里尔识别模型，不能靠混排。

## 二、OCR 实测

测试集：你自己的 6 份 PDF 各取一页，套三种退化——`clean`（200DPI 原样）、`photo`（1.2° 倾斜 + 高斯模糊 0.7 + 亮度 0.93 + JPEG q52，模拟手机拍纸）、`lowres`（缩到 45% 再放大 + JPEG q38，模拟传真/低清扫描）。共 18 张，其中俄语页单列。CER 按去空白后的字符级编辑距离算。

| 引擎 | 模型体积 | 中文 clean | 中文 photo | 中文 lowres | 单页耗时（2 核） | 许可证 |
|---|---|---|---|---|---|---|
| PP-OCRv4 mobile（rapidocr 1.4.4） | 16.2 MB | 0.057 | 0.057 | 0.091 | 3.2–4.2 s | Apache-2.0 |
| **PP-OCRv6 small（rapidocr 3.10.1）** | **31.1 MB** | **0.054** | 0.062 | **0.065** | **2.6–3.3 s** | Apache-2.0 |
| tesseract chi_sim | 2.4 MB | 0.098 | 0.098 | 0.128 | 7.4–8.9 s | Apache-2.0 |

单页最优/最差差得很大：v6 在"现场提示卡"这类密排小字上 0.053（v4 是 0.089，tesseract 0.136），但在"世界观设定集"那种艺术排版上 0.107 反而不如 v4 的 0.074。

**融合实测（页级：比较两引擎平均置信度，取高者）**：平均 CER 0.056，比单用 v6 的 0.060 只好 0.004（相对 6.7%）。代价是双份模型 47MB + 双倍推理时间。**不值。**

俄语页：v4 0.937 / v6 0.892 / tesseract 0.876（且 tesseract 输出拉丁同形字，需要二次映射才能用）。要读俄语教材，必须单独加 PP-OCRv5 cyrillic rec（约 10MB）或 tesseract-rus，二选一，别指望一个模型通吃。

## 三、TTS 实测

5 句固定文本（含公文、对话、数字日期），22050Hz，同一台 2 核云主机。RTF = 合成耗时 / 音频时长，越小越快。可懂度用 SenseVoice int8 做"合成→回识→算 CER"的往返测试（同一 ASR，误差共通，可横向比）。

| 引擎 | 体积 | RTF | 往返 CER | 备注 |
|---|---|---|---|---|
| **matcha-zh-baker** | 75.6 MB + 3.6 MB 声码器 | **0.12** | 0.189 → **0.055**（修数字后） | 最快最小；原生不认阿拉伯数字 |
| kokoro v1.0（zh） | 325 MB | 0.60 | **0.075** | 综合最准，但 325MB、慢 5 倍 |
| vits-zh-hf-fanchen-C | 121 MB | 0.33 | 0.116 | 中规中矩 |
| piper zh_CN-huayan | 63 MB + 19 MB espeak | 0.32–0.56 | 0.130 | 需 espeak 前端，Android 侧要额外确认 |
| vits-icefall-zh-aishell3 | 30 MB + 180 MB rule.far | 0.04 | 0.300 | **淘汰**，回识全是幻觉 |

matcha 唯一的硬伤是数字：`2026年12月11日` 直接合成出来是"202又错的年凑1二"。把数字预转成中文读法后（"二零二六年十二月十一日"），回识结果是 `2026年12月11日，星期五第53版`，完全正确。**所以问题不在模型，在喂给它的文本。**

matcha 与 kokoro 的差距只有 0.02 CER，但速度差 5 倍、体积差 4 倍。长文朗读场景 matcha 明显更合适。

## 四、接入规格（给改 app 的窗口）

### OCR

- 依赖：`onnxruntime-android`，模型取 PP-OCRv6 small：`PP-OCRv6_det_small.onnx`（9.9MB）、`PP-OCRv6_rec_small.onnx`（21.2MB），可选 `ch_ppocr_mobile_v2.0_cls_mobile.onnx`（0.6MB，只用于 180° 翻转判断）。
- 前处理沿用 PaddleOCR DB 方案：长边限 960、归一化 mean 0.485/0.456/0.406、std 0.229/0.224/0.225；后处理 DB 阈值 0.3 / box 0.5 / unclip 1.6，rec 走 CTC 贪心解码。
- 挂点：`InboxIngest.kt` 现在的 `ocr(context, uri)` 是 ML Kit 单路径。改成：先 ML Kit（快，<1s），若返回字符数 < 20 或平均置信度低于阈值，再走 PP-OCRv6 重识别；两者结果取字符数更多的一份。**注意：这里判质量只能用"字符数/框数"，不能用置信度**（见上文结论 1）。
- 模型随 APK 一起打包会 +31MB；建议走现有 `ModelStore` 下载机制，按需拉取，字段复用 `role=ocr`。
- 需要额外验证：MuMu 上跑同一批 5 页，对比 ML Kit 与 v6 的 CER。安卓端 onnxruntime 集成本轮没做，只在 PC/云主机验了精度和速度。

### TTS

- 依赖：sherpa-onnx Android 预编译包（`k2-fsa/sherpa-onnx` releases 里的 android AAR，含 arm64-v8a / x86_64；坐标以 release 页为准，不要写死）。
- 模型文件（matcha）：
  - `model-steps-3.onnx` 75.6MB
  - `hifigan_v2.onnx` 3.6MB
  - `lexicon.txt` 1.4MB、`tokens.txt` 19KB
  - `dict/`（jieba 词典目录）
  - `phone.fst`、`date.fst`、`number.fst`（rule fst，必须传，否则数字/日期规则不生效）
- 调用：`OfflineTts` + `OfflineTtsMatchaModelConfig(acoustic_model, vocoder, lexicon, tokens, dict_dir)`，`rule_fsts` 放**外层** `OfflineTtsConfig`，threads=2。音频 22050Hz，直接给 `AudioTrack`。
- 文本预处理（关键）：把所有阿拉伯数字、日期、百分比转中文读法。规则：整数逐位读（2026 → 二零二六）、"年/月/日"位用数值读（12 月 → 十二月）、电话/编号逐位读。放在 `EiEdge.kt` 朗读入口，模型之前。
- 挂点：`EiEdge.kt` 现有 `TextToSpeech`（系统引擎 + 自动回退）保持不变作兜底；加一层 `OfflineTts`，初始化失败或模型缺失时静默回退系统 TTS。这样"没下载模型"和"下载了"都能读。
- 高质量档：kokoro 325MB，仅在设置里显式开启，别做默认。

### 体积账

| 组合 | 增量 |
|---|---|
| OCR v6 + TTS matcha | ≈ 113 MB |
| 再加 kokoro 高档 | ≈ 438 MB |
| 再加西里尔 rec（读俄语教材） | ≈ 123 MB |

## 五、复现

云主机 `vm` 上的脚本与结果（都在 `~/bench/`）：

- `ocr/run_ocr.py`：PP-OCRv4 跑批
- `ocr/run_more.py v6|tess`：PP-OCRv6 / tesseract 跑批
- `ocr/dump.py v4|v6`：导出逐行文本 + 置信度（用于融合分析）
- `ocr/fusion.json`、`result_*.json`：逐页 CER
- `tts/bench_tts.py <engine>`：合成 + RTF（matcha/fanchen/aishell3/kokoro）
- `tts/asr_eval.py`：SenseVoice 往返可懂度
- `tts/out/*.wav`：各引擎同一句的音频

## 六、没做的事

- 安卓端 onnxruntime / sherpa-onnx 集成没写，也没在 MuMu 上跑过。
- piper 在 Python wheel 里因为缺 espeak 前端无法加载（报 `phoneme_codepoints is empty`），走 CLI 才能合成；Android 侧能不能用要单独确认，所以不列为默认方案。
- 俄语西里尔识别只是证明"必须换模型"，没有真的接一个西里尔 rec 进来测。
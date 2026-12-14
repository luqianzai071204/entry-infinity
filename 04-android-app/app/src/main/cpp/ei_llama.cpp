// Entry Infinity edge LLM bridge — llama.cpp JNI wrapper.
// 能力：加载 GGUF 模型 / 文本嵌入（mean-pool + L2 归一化）/ 流式生成 / 取消 / 释放。
#include <jni.h>
#include <android/log.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include "llama.h"

#define TAG "EiLlama"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

namespace {

struct EiSession {
    llama_model * model = nullptr;
    llama_context * ctx = nullptr;
    const llama_vocab * vocab = nullptr;
    int32_t n_embd = 0;
    bool embedding = false;
    std::mutex mu;
    std::atomic<bool> cancel{false};

    // 上一次生成的分段耗时：prefill（吃 prompt）和 decode（吐字）分开记，
    // 不然「慢」到底慢在读 prompt 还是慢在生成，永远说不清。
    long long last_prefill_ms = 0;
    long long last_decode_ms = 0;
    int last_n_prompt = 0;
    int last_n_gen = 0;

    ~EiSession() {
        if (ctx) llama_free(ctx);
        if (model) llama_model_free(model);
    }
};

EiSession * as_session(jlong h) {
    return reinterpret_cast<EiSession *>(static_cast<intptr_t>(h));
}

void ei_log_cb(ggml_log_level level, const char * text, void * /*user_data*/) {
    if (text == nullptr) return;
    if (level == GGML_LOG_LEVEL_ERROR) LOGE("%s", text);
    else if (level == GGML_LOG_LEVEL_WARN) LOGW("%s", text);
}

std::string jstr(JNIEnv * env, jstring s) {
    if (s == nullptr) return {};
    const char * c = env->GetStringUTFChars(s, nullptr);
    std::string out(c ? c : "");
    if (c) env->ReleaseStringUTFChars(s, c);
    return out;
}

void ensure_backend() {
    static std::once_flag once;
    std::call_once(once, [] {
        llama_log_set(ei_log_cb, nullptr);
        llama_backend_init();
        LOGI("llama backend ready");
    });
}

int32_t real_tokenize(const llama_vocab * vocab, const std::string & text,
                      std::vector<llama_token> & out, bool add_special) {
    int32_t n = llama_tokenize(vocab, text.c_str(), (int32_t) text.size(), nullptr, 0,
                               add_special, true);
    if (n < 0) n = -n;
    if (n == 0) return 0;
    out.resize((size_t) n + 8);
    n = llama_tokenize(vocab, text.c_str(), (int32_t) text.size(), out.data(),
                       (int32_t) out.size(), add_special, true);
    if (n < 0) return 0;
    out.resize((size_t) n);
    return n;
}

// Qwen 等 byte-level BPE 会把一个汉字的 UTF-8 字节拆到相邻 token，
// 直接 NewStringUTF 会得到 “??”。这里只把完整的 UTF-8 序列交给 JNI。
size_t utf8_complete_len(const std::string & s) {
    size_t i = 0;
    while (i < s.size()) {
        unsigned char b = (unsigned char) s[i];
        size_t need;
        if (b < 0x80) need = 1;
        else if ((b & 0xE0) == 0xC0) need = 2;
        else if ((b & 0xF0) == 0xE0) need = 3;
        else if ((b & 0xF8) == 0xF0) need = 4;
        else { i++; continue; }
        if (i + need > s.size()) break;
        bool ok = true;
        for (size_t k = 1; k < need; k++) {
            if (((unsigned char) s[i + k] & 0xC0) != 0x80) { ok = false; break; }
        }
        if (!ok) { i++; continue; }
        i += need;
    }
    return i;
}

jstring utf8_to_jstring(JNIEnv * env, const std::string & s) {
    std::vector<jchar> u;
    u.reserve(s.size());
    size_t i = 0;
    while (i < s.size()) {
        unsigned char b = (unsigned char) s[i];
        uint32_t cp;
        size_t need;
        if (b < 0x80) { cp = b; need = 1; }
        else if ((b & 0xE0) == 0xC0) { cp = b & 0x1F; need = 2; }
        else if ((b & 0xF0) == 0xE0) { cp = b & 0x0F; need = 3; }
        else if ((b & 0xF8) == 0xF0) { cp = b & 0x07; need = 4; }
        else { i++; continue; }
        if (i + need > s.size()) break;
        bool ok = true;
        for (size_t k = 1; k < need; k++) {
            unsigned char c = (unsigned char) s[i + k];
            if ((c & 0xC0) != 0x80) { ok = false; break; }
            cp = (cp << 6) | (c & 0x3F);
        }
        if (!ok) { i++; continue; }
        i += need;
        if (cp >= 0xD800 && cp <= 0xDFFF) continue;
        if (cp > 0x10FFFF) continue;
        if (cp >= 0x10000) {
            cp -= 0x10000;
            u.push_back((jchar) (0xD800 + (cp >> 10)));
            u.push_back((jchar) (0xDC00 + (cp & 0x3FF)));
        } else {
            u.push_back((jchar) cp);
        }
    }
    return env->NewString(u.data(), (jsize) u.size());
}

} // namespace

extern "C" {

JNIEXPORT jlong JNICALL
Java_xyz_entryinfinity_app_LlamaNative_loadModel(
        JNIEnv * env, jclass, jstring jpath, jint jctx, jint jthreads, jint jthreads_batch, jboolean jembed) {
    ensure_backend();
    std::string path = jstr(env, jpath);
    if (path.empty()) return 0;

    llama_model_params mp = llama_model_default_params();
    mp.n_gpu_layers = 0;             // CPU 后端；Vulkan 留待后续
    mp.load_mode = LLAMA_LOAD_MODE_MMAP;
    mp.check_tensors = false;

    llama_model * model = llama_model_load_from_file(path.c_str(), mp);
    if (model == nullptr) {
        LOGE("load failed: %s", path.c_str());
        return 0;
    }

    llama_context_params cp = llama_context_default_params();
    const int n_ctx = std::max(256, (int) jctx);
    const int n_batch = jembed ? std::min(n_ctx, 512) : 512;
    cp.n_ctx = (uint32_t) n_ctx;
    cp.n_batch = (uint32_t) n_batch;
    cp.n_ubatch = (uint32_t) n_batch;
    cp.n_seq_max = 1;
    cp.n_threads = jthreads;
    // 预填（n_threads_batch）和生成（n_threads）分开：prefill 是算力瓶颈，decode 是带宽瓶颈。
    // 8 Elite 这类全性能核机型上，8 线程 prefill 比 6 线程快一截，但 8 线程 decode 反而掉速，
    // 所以由 Kotlin 侧按簇结构分别给值；≤0 时沿用生成线程数（老设备/嵌入模型）。
    cp.n_threads_batch = (jthreads_batch > 0) ? jthreads_batch : jthreads;
    cp.embeddings = (bool) jembed;
    cp.pooling_type = jembed ? LLAMA_POOLING_TYPE_MEAN : LLAMA_POOLING_TYPE_UNSPECIFIED;
    if (jembed) cp.attention_type = LLAMA_ATTENTION_TYPE_NON_CAUSAL;
    cp.no_perf = true;

    llama_context * ctx = llama_init_from_model(model, cp);
    if (ctx == nullptr) {
        LOGE("ctx init failed");
        llama_model_free(model);
        return 0;
    }

    EiSession * s = new EiSession();
    s->model = model;
    s->ctx = ctx;
    s->vocab = llama_model_get_vocab(model);
    s->n_embd = llama_model_n_embd_out(model);
    s->embedding = (bool) jembed;

    LOGI("loaded %s ctx=%d threads=%d embed=%d n_embd=%d", path.c_str(), n_ctx, (int) jthreads,
         (int) s->embedding, s->n_embd);
    return (jlong) reinterpret_cast<intptr_t>(s);
}

JNIEXPORT void JNICALL
Java_xyz_entryinfinity_app_LlamaNative_freeModel(JNIEnv *, jclass, jlong h) {
    EiSession * s = as_session(h);
    if (s != nullptr) delete s;
}

JNIEXPORT jstring JNICALL
Java_xyz_entryinfinity_app_LlamaNative_modelInfo(JNIEnv * env, jclass, jlong h) {
    EiSession * s = as_session(h);
    if (s == nullptr) return env->NewStringUTF("{}");
    char buf[256];
    snprintf(buf, sizeof(buf), "{\"n_ctx\":%u,\"n_embd\":%d,\"n_params\":%llu,\"embed\":%s}",
             llama_n_ctx(s->ctx), s->n_embd,
             (unsigned long long) llama_model_n_params(s->model),
             s->embedding ? "true" : "false");
    return env->NewStringUTF(buf);
}

JNIEXPORT jfloatArray JNICALL
Java_xyz_entryinfinity_app_LlamaNative_embed(JNIEnv * env, jclass, jlong h, jstring jtext) {
    EiSession * s = as_session(h);
    if (s == nullptr) return nullptr;
    std::string text = jstr(env, jtext);
    if (text.empty()) return nullptr;

    std::lock_guard<std::mutex> lock(s->mu);
    std::vector<llama_token> toks;
    int n = real_tokenize(s->vocab, text, toks, true);
    if (n <= 0) return nullptr;

    const uint32_t n_ctx = llama_n_ctx(s->ctx);
    if ((uint32_t) n > n_ctx - 2) {
        n = (int) (n_ctx - 2);
        toks.resize((size_t) n);
    }

    llama_memory_clear(llama_get_memory(s->ctx), true);
    llama_batch batch = llama_batch_get_one(toks.data(), n);
    if (llama_decode(s->ctx, batch) != 0) {
        LOGE("embed decode failed");
        return nullptr;
    }

    const int n_embd = s->n_embd;
    std::vector<float> out((size_t) n_embd, 0.0f);
    const float * pooled = llama_get_embeddings_seq(s->ctx, 0);
    if (pooled != nullptr) {
        std::memcpy(out.data(), pooled, sizeof(float) * (size_t) n_embd);
    } else {
        int cnt = 0;
        for (int i = 0; i < n; i++) {
            const float * e = llama_get_embeddings_ith(s->ctx, i);
            if (e == nullptr) continue;
            for (int d = 0; d < n_embd; d++) out[(size_t) d] += e[d];
            cnt++;
        }
        if (cnt == 0) {
            LOGE("no embeddings returned");
            return nullptr;
        }
        for (int d = 0; d < n_embd; d++) out[(size_t) d] /= (float) cnt;
    }

    double norm = 0.0;
    for (float f : out) norm += (double) f * (double) f;
    norm = std::sqrt(norm);
    if (norm > 1e-9) {
        for (auto & f : out) f = (float) (f / norm);
    }

    jfloatArray arr = env->NewFloatArray(n_embd);
    env->SetFloatArrayRegion(arr, 0, n_embd, out.data());
    return arr;
}

JNIEXPORT jstring JNICALL
Java_xyz_entryinfinity_app_LlamaNative_generate(
        JNIEnv * env, jclass, jlong h, jstring jprompt, jint jmax, jfloat jtemp,
        jfloat jtop_p, jint jtop_k, jfloat jrep, jfloat jminp, jobject jcallback) {
    EiSession * s = as_session(h);
    if (s == nullptr) return nullptr;

    std::string prompt = jstr(env, jprompt);
    if (prompt.empty()) return env->NewStringUTF("");

    std::lock_guard<std::mutex> lock(s->mu);
    s->cancel.store(false);

    std::vector<llama_token> toks;
    int n_prompt = real_tokenize(s->vocab, prompt, toks, true);
    if (n_prompt <= 0) return env->NewStringUTF("");

    const uint32_t n_ctx = llama_n_ctx(s->ctx);
    if ((uint32_t) n_prompt >= n_ctx - 16) {
        // 超窗时从中间丢，保住两头的模板：开头是 system，结尾是 <|im_start|>assistant。
        // 旧实现直接 erase 头部，会把 system 和对话模板一起削掉，模型就退化成续写。
        const int keep = (int) n_ctx - 32;
        const int head = keep / 4;
        const int tail = keep - head;
        std::vector<llama_token> clipped;
        clipped.reserve((size_t) keep);
        clipped.insert(clipped.end(), toks.begin(), toks.begin() + head);
        clipped.insert(clipped.end(), toks.end() - tail, toks.end());
        toks.swap(clipped);
        n_prompt = keep;
        LOGW("prompt over ctx, dropped middle: keep head=%d tail=%d", head, tail);
    }

    llama_memory_clear(llama_get_memory(s->ctx), true);

    auto t_prefill0 = std::chrono::steady_clock::now();
    // 必须按 n_batch 分块喂：一次 llama_decode 超过 n_batch 会直接失败
    // （之前摘要只喂 200 字，永远碰不到 512 这个上限；一上真实资料块就全挂了）
    const int n_batch_lim = 512;
    for (int off = 0; off < n_prompt; off += n_batch_lim) {
        const int n = std::min(n_batch_lim, n_prompt - off);
        llama_batch batch = llama_batch_get_one(toks.data() + off, n);
        if (llama_decode(s->ctx, batch) != 0) {
            LOGE("prompt decode failed at off=%d n=%d (prompt=%d)", off, n, n_prompt);
            return env->NewStringUTF("");
        }
    }
    auto t_prefill1 = std::chrono::steady_clock::now();

    llama_sampler_chain_params sp = llama_sampler_chain_default_params();
    sp.no_perf = true;
    llama_sampler * smpl = llama_sampler_chain_init(sp);
    // 小模型最容易犯的错是复读机：同一句话绕三遍、或者把 prompt 抄回来。
    // 之前整条采样链里没有惩罚项，0.6B/1.5B 的重复率明显偏高。
    if (jrep > 1.001f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_penalties(
                llama_vocab_n_tokens(s->vocab), 64, jrep, 0.0f, 0.0f));
    }
    if (jtop_k > 0) llama_sampler_chain_add(smpl, llama_sampler_init_top_k((int32_t) jtop_k));
    if (jtop_p > 0.0f && jtop_p < 1.0f)
        llama_sampler_chain_add(smpl, llama_sampler_init_top_p(jtop_p, 1));
    if (jminp > 0.0f && jminp < 1.0f)
        llama_sampler_chain_add(smpl, llama_sampler_init_min_p(jminp, 1));
    if (jtemp > 0.01f) {
        llama_sampler_chain_add(smpl, llama_sampler_init_temp(jtemp));
        llama_sampler_chain_add(smpl, llama_sampler_init_dist(LLAMA_DEFAULT_SEED));
    } else {
        llama_sampler_chain_add(smpl, llama_sampler_init_greedy());
    }

    jmethodID on_token = nullptr;
    if (jcallback != nullptr) {
        jclass cb_cls = env->GetObjectClass(jcallback);
        on_token = env->GetMethodID(cb_cls, "onToken", "(Ljava/lang/String;)V");
        if (env->ExceptionCheck()) {
            env->ExceptionClear();
            on_token = nullptr;
        }
    }

    std::string result;
    result.reserve(512);
    std::string pending;
    char piece[512];
    int n_gen = 0;

    for (int i = 0; i < jmax; i++) {
        if (s->cancel.load()) break;
        llama_token tok = llama_sampler_sample(smpl, s->ctx, -1);
        if (llama_vocab_is_eog(s->vocab, tok)) break;
        llama_sampler_accept(smpl, tok);
        n_gen++;

        int nb = llama_token_to_piece(s->vocab, tok, piece, (int32_t) sizeof(piece), 0, false);
        std::string chunk;
        if (nb > 0) {
            chunk.assign(piece, (size_t) nb);
        } else if (nb < 0) {
            std::vector<char> big((size_t) (-nb) + 8);
            nb = llama_token_to_piece(s->vocab, tok, big.data(), (int32_t) big.size(), 0, false);
            if (nb > 0) chunk.assign(big.data(), (size_t) nb);
        }
        if (!chunk.empty()) {
            result += chunk;
            if (on_token != nullptr) {
                pending += chunk;
                size_t complete = utf8_complete_len(pending);
                if (complete > 0) {
                    std::string emit = pending.substr(0, complete);
                    pending.erase(0, complete);
                    jstring js = utf8_to_jstring(env, emit);
                    env->CallVoidMethod(jcallback, on_token, js);
                    env->DeleteLocalRef(js);
                    if (env->ExceptionCheck()) env->ExceptionClear();
                }
            }
        }

        llama_batch one = llama_batch_get_one(&tok, 1);
        if (llama_decode(s->ctx, one) != 0) {
            LOGW("decode step failed at %d", i);
            break;
        }
    }

    if (on_token != nullptr && !pending.empty()) {
        jstring js = utf8_to_jstring(env, pending);
        env->CallVoidMethod(jcallback, on_token, js);
        env->DeleteLocalRef(js);
        if (env->ExceptionCheck()) env->ExceptionClear();
        pending.clear();
    }

    auto t_end = std::chrono::steady_clock::now();
    s->last_prefill_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t_prefill1 - t_prefill0).count();
    s->last_decode_ms = std::chrono::duration_cast<std::chrono::milliseconds>(t_end - t_prefill1).count();
    s->last_n_prompt = n_prompt;
    s->last_n_gen = n_gen;
    LOGI("gen done: prompt=%d gen=%d prefill=%lldms decode=%lldms", n_prompt, n_gen,
         s->last_prefill_ms, s->last_decode_ms);

    llama_sampler_free(smpl);
    return utf8_to_jstring(env, result);
}

// 上一次 generate 的分段耗时，返回 "prefill_ms,decode_ms,n_prompt,n_gen"，给 Java 侧算 tok/s。
JNIEXPORT jstring JNICALL
Java_xyz_entryinfinity_app_LlamaNative_lastPerf(JNIEnv * env, jclass, jlong h) {
    EiSession * s = as_session(h);
    if (s == nullptr) return env->NewStringUTF("0,0,0,0");
    char buf[128];
    snprintf(buf, sizeof(buf), "%lld,%lld,%d,%d", s->last_prefill_ms, s->last_decode_ms,
             s->last_n_prompt, s->last_n_gen);
    return env->NewStringUTF(buf);
}

JNIEXPORT void JNICALL
Java_xyz_entryinfinity_app_LlamaNative_cancel(JNIEnv *, jclass, jlong h) {
    EiSession * s = as_session(h);
    if (s != nullptr) s->cancel.store(true);
}

} // extern "C"

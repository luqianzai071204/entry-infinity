# 03.01-titan · Web 前端

> 分类号 **03.01** · Titan 土卫六 · 前台　｜　规范见 [../04.01-vesta/CLASSIFICATION.md](../04.01-vesta/CLASSIFICATION.md)

English | [简体中文](README.zh-CN.md)

A static chat demo powered by the DeepSeek API. No application backend is required: the browser connects directly to the configured API service.

You can [try the app online](https://deepseek-ai.github.io/chat-demo/) or download the archive from [Releases](https://github.com/deepseek-ai/deepseek-chat-demo/releases), extract it, and double-click `index.html` to use it locally without installation or a build. Enter your API key in Settings before your first chat.

## Getting started

Install Node.js 22.12+ and pnpm, then run:

```sh
git clone https://github.com/deepseek-ai/chat-demo.git
cd chat-demo
pnpm install
pnpm dev
```

Open http://localhost:8090.

To build the static site:

```sh
pnpm build
```

The output is written to `dist/`. Deploy it to a static web server or open `dist/index.html` directly. Opening the file directly requires browser support for storage on `file://` pages and an API service that permits their cross-origin requests.

## Features

- Multiple conversations with automatic titles, renaming, and deletion; edit prompts, regenerate replies, and switch between message branches.
- Streaming replies, deep thinking, smart search, link reading, and source citations; stop generation or continue eligible replies.
- Upload, paste, or drag and drop attachments; use voice input and read replies aloud. A live audio spectrum appears in the first row of the input area while recording on mobile.
- Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams.
- Simplified Chinese and English, light and dark themes, mobile layouts, location settings, and chat history import and export.

## Data and storage

Your API key and settings are stored in the browser's localStorage. Conversations and original attachments are stored in IndexedDB. Local data is isolated by browser profile and site origin. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments. See the [history import/export documentation (Chinese)](src/services/chat/history/README.md) for the archive format and preservation details.

Settings → Data → Delete all chats clears all local conversations, original attachments, and unsent drafts after confirmation. It stops ongoing replies and returns to a new chat. Your API key and settings are preserved; files already uploaded to the API service are not deleted.

## Development

| Command       | Description                  |
| ------------- | ---------------------------- |
| `pnpm dev`    | Start the development server |
| `pnpm build`  | Build into `dist/`           |
| `pnpm type`   | Run TypeScript type checks   |
| `pnpm lint`   | Lint with oxlint             |
| `pnpm format` | Format with oxfmt            |

[rspack.config.ts](rspack.config.ts) uses `https://api.deepseek.com` by default. Use `createConfig({ apiOrigin, devServer })` to customize the API origin and development server proxy.

Chat uses `deepseek-flash` by default through Anthropic-compatible Messages / Files APIs. Speech features use ASR / TTS endpoints. Requests include extensions for search, link reading, titles, and `latest_reminder`, so the configured service must support the corresponding capabilities. Supported attachment formats are determined by server-side validation.

```text
src/
  app/                 Application layout, themes, and global styles
  components/          Chat, settings, Markdown, and other UI components
  i18n/                English and Chinese translations
  services/
    api/               API requests, SSE, and protocol types
    chat/              Conversations, message branches, storage, and history import/export
    markdown/          Markdown parsing, syntax highlighting, and diagrams
    speech/            Audio recording and read-aloud playback
  utils/               Shared utilities
```

## License

[MIT](LICENSE). The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.

## 这是什么

本站 Chat 前端的**上游底座**：DeepSeek 官方静态 chat-demo 的副本（`package.json` 仍是 `chat-demo@0.1.4`，`private: true`）。它是纯前端——浏览器直连 API，不需要应用后端，正好适合本站"前端直连网关"的形态。

当前状态：**原样保留，未做本地改造**（`git log` 里本目录只出现过目录改名一次提交）。真要做自定义界面，改这里再构建；不打算改就只当参考基线。

## 结构

- `src/` — TS/TSX 源码：会话、消息流、Markdown 渲染、设置面板。
- `rspack.config.ts` — 构建配置；`pnpm-lock.yaml` 锁依赖。
- `README.md` / `README.zh-CN.md` — 上游原版说明，保留未改。

体量：170 个文件 / 1.3M，TS 76、TSX 46、CSS 36。

## 怎么跑

```bash
pnpm install
pnpm dev      # rspack serve
pnpm build    # 产出 dist/
pnpm type     # tsc 类型检查
```

## 数据与凭据

- 不含任何密钥：API 地址与 key 在运行时由用户在页面里填。
- 无后端、无数据库、无用户数据。

## 实测

2026-12-16：

- 结构核对：`package.json` 入口与 scripts 完整（dev / build / type / lint / format），`src/` 下 TS 76 + TSX 46。
- **未做构建与类型检查**：本机未装 `node_modules`，也没有 `tsc`（`which tsc` 为空）。装依赖拉几百 MB，为一次校验不值得，故如实标注为"未验证"，不写"构建通过"。

## 相关

- `03.02-ceres` — 真正在线的 Web 前端与账户体系在这里，titan 是它的上游参考。
- `02.01-jupiter` — 前端直连的网关。

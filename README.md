# yyds短剧工厂

> 一句话创意 → 分集剧本 → 角色定妆 → 分镜关键帧 → 图生视频 → 带字幕与配音的竖屏成片。
> macOS 桌面应用，四段流水线全在本地跑，用你自己的模型 Key。

| 项目 | 角色定妆 |
| --- | --- |
| ![项目](docs/images/projects.png) | ![角色](docs/images/cast.png) |
| **时间线与导出** | **设置 · 一键接入** |
| ![时间线](docs/images/timeline.png) | ![设置](docs/images/settings.png) |

## 它解决什么

做竖屏短剧，今天的实际流程散在四五个工具里手工接力：在 ChatGPT 里要剧本，在即梦 / MJ 里逐个试角色图，在可灵 / 海螺里按镜头粘提示词，再下载几十个片段回剪映硬拼。由此产生的断裂是具体的：

- **提示词被反复搬运**：同一段角色描述在剧本、生图、生视频三处各写一遍；
- **角色跨镜头漂移**：每个镜头独立生成，脸、服装、年龄都在变；
- **重试无法增量**：30 个镜头里失败 5 个，只能重跑整批；
- **片段连不起来**：同一场戏的两个镜头像两个片场。

这个应用把四段流水线串成一条可重跑的生产线，并把"一致性"当作一等公民处理。

## 特性

- **剧本**：一句话创意 → 分集大纲 → 单集剧本；两级创作要求（全剧 / 本集）；小说或大纲可以粘贴进来改写成剧本；手改过的段落不会被重新生成覆盖。
- **角色**：从剧本提取角色 → 生成 1/2/4 张候选定妆图 → 锁定一张作基准；也支持上传自己的参考图，画风可选"跟项目"或"跟参考图"。
- **分镜**：拆成镜头行（画面 / 机位 / 台词 / 时长），**逐句保真**——每句台词必须原样进某一镜，生成后自动核对覆盖率，漏句自动补一轮；每镜可单独重跑，历史版本（takes）随时切回。
- **一致性**：场景锚（一场一张定场图 + 双人主镜）、镜头站位与动作接点、上一镜末帧作为下一镜参考、出场人物显式绑定（`cast`）。详见 [设计笔记](docs/design-notes.md)。
- **出片**：通用 HTTP 视频契约，支持 Gemini Omni 的多图分档（1 张=首帧 / 3+ 张=参考图）与参考视频；首帧、角色参考图、"第 N 张是谁"的说明都在提示词里。
- **成片**：导出为 720×1280 竖屏 mp4，台词字幕烧进画面并同时写同名 `.srt`；声音可用来视频模型的原生人声，也可逐句 TTS 合成 + BGM。
- **任务**：串行队列拆成"视频 / 其它"两条 lane，支持取消、停止、单条重跑与单条删除；所有请求都有硬超时，应用被强杀后不会留下永远转圈的任务。
- **离线可用**：**Mock 模式**不调用任何外部服务——剧本走本地模板，图片走本地渲染（SVG → 真 PNG），视频用 ffmpeg 推出真 mp4。没有 Key、没有网络也能把整条链路跑通。

## 60 秒跑起来

```bash
pnpm install
pnpm dev          # 开发（热更新）
```

打开后新建项目 → 输入一句话创意 → 一路点下去即可。默认是 Mock 模式，**不需要任何 Key**。
换成真实模型：设置页最上面的「一键接入」，填网关地址与 Key，四个角色自动配好。

```bash
pnpm typecheck    # 两套 tsconfig
pnpm test         # 纯函数单测（node --test）
pnpm build        # 生产构建
pnpm app          # 打包 release/mac-arm64/yyds短剧工厂.app
pnpm dmg          # 出 dmg
```

## 配置

设置页四个角色各自独立（文本 / 图像 / 视频 / 配音），可以混用——比如剧本走真模型、图片走本地渲染。

**一键接入（推荐）**：填一个 OpenAI 兼容网关的地址与 Key，应用会

1. `GET {baseUrl}/models` 确认 Key 可用、列出你实际有权使用的模型；
2. `GET {站点}/api/pricing` 拿每个模型的 `tags` 与描述；
3. 按 tags 分成四个角色各挑一个默认，并把同一把 Key 存进四个槽。

**手动配置**：每个角色单独填端点、模型名与 Key。支持的协议：

| 角色 | 协议 |
| --- | --- |
| 文本 | OpenAI 兼容 `POST /chat/completions`（OpenAI / DeepSeek / 火山 / 通义 / 本地 Ollama 都行） |
| 图像 | OpenAI 兼容 `POST /images/generations` 与 `/images/edits`（参考生图按 JSON data URL → `image[]` → `image` 三档重试） |
| 视频 | 通用 HTTP 契约：提交 → `{video_url}` / `{task_id}` 轮询 / OpenAI 风格 `completed` + `/content` 三种收片方式 |
| 配音 | OpenAI 兼容 `POST /audio/speech`（Gemini TTS，只回 wav） |

Key 存在 macOS 钥匙串，不写数据库、不进渲染进程。详见 [SECURITY.md](SECURITY.md)。

## 架构

```
src/main/         主进程：窗口与 IPC、SQLite、任务队列、模型适配器、ffmpeg
src/preload/      contextBridge，只暴露白名单 IPC
src/renderer/     React + 手写 CSS token（无 UI 框架）
src/shared/       主进程与界面共用的纯逻辑：剧本解析、一镜会怎么发、字幕、音色
docs/             设计笔记（踩过的坑与取舍）
```

三条贯穿全项目的不变量：

- **素材只存相对路径**，渲染进程走 `media://` 取，协议处理做根目录越界检查；
- **提示词只在 `providers.ts` 里拼**，UI 传结构化数据，模板不散落到组件里；
- **Mock 也落真文件**，所以预览、ffmpeg、导出走同一条代码路径。

## 已知限制

- 打包产物默认是 **ad-hoc 签名、未公证**，首次打开需右键 → 打开（或在「系统设置 → 隐私与安全性」里放行）。配好 Apple Developer 凭据后，CI 会自动做 Developer ID 签名与公证，见 [CONTRIBUTING](CONTRIBUTING.md)。
- 仅 macOS（arm64）。Windows / Linux 未适配：依赖钥匙串、`security` 命令与系统 ffmpeg。

## 关于 yydsrouter

设置页的「一键接入」默认地址是 **yydsrouter**（`https://api.yydsrouter.com/v1`），**推荐使用**：一个 Key 同时提供文本、图像、视频、配音，`/v1/models` 与 `/api/pricing` 都可用，所以接入是一键的。

它也兼容任何 OpenAI 兼容端点——手动配置里填别家网关、本地 Ollama 都能跑，代码里没有对 yydsrouter 的硬依赖。

## License

[MIT](LICENSE) © 2026 yydsrouter

# 贡献指南

## 先跑起来

```bash
pnpm install
pnpm dev
```

默认 **Mock 模式**：不调用任何外部服务，剧本走本地模板、图片本地渲染、视频用 ffmpeg 推出真 mp4。
所以你可以没有 Key、没有网络也能把整条链路跑通——所有开发与验收都建议先在 Mock 下做。

## 提交前要过的三件事

```bash
pnpm typecheck   # 主进程 / 渲染进程 / 测试 三套 tsconfig
pnpm test        # 纯函数单测（node --test）
pnpm build
```

## 改代码时请守住的三条不变量

1. **素材只存相对路径**：渲染进程走 `media://`，协议处理里做根目录越界检查。
2. **提示词只在 `src/main/providers.ts` 里拼**：UI 传结构化数据，不要把模板散到组件里。
3. **Mock 也必须落真文件**：PNG / mp4 都要是真的，这样预览、ffmpeg、导出与真实模型走同一条路径。

## 提示词/接协议的经验请写进 docs

这个项目里最贵的知识是"某家网关的方言与坑"（哪些字段会被静默丢弃、什么组合会 400）。
改这类行为时请把结论写进 `docs/design-notes.md`，不要只留在代码注释里。

## 提交信息

用 `type(scope): 中文说明` 的形式，例如：

```
feat(video): 接入 omni 参考视频，输入 token 单独计价
fix(export): 字幕时间轴改用片段真实时长
```

## 打包与签名

`pnpm dmg` 会出 `release/yyds-shortdrama-studio-<version>-arm64.dmg`，签名分三档（由环境变量决定，本机与 CI 共用同一条路径）：

| 条件 | 行为 |
| --- | --- |
| 什么都不配 | electron-builder 不签名，脚本补一次 **ad-hoc 签名**（arm64 上至少要是有效签名），然后出 dmg |
| `SIGN_IDENTITY="Developer ID Application: …"` | 用该证书签名 |
| `NOTARY_APPLE_ID` + `NOTARY_PASSWORD`（app 专用密码）+ `NOTARY_TEAM_ID` | 签完再 `notarytool submit --wait` + `stapler staple`，用户双击直接打开 |

CI（`.github/workflows/release.yml`）里对应的三个 secrets 是 `MAC_CERT_P12_BASE64` / `MAC_CERT_PASSWORD`，以及公证用的 `NOTARY_APPLE_ID` / `NOTARY_PASSWORD` / `NOTARY_TEAM_ID`。

**要做真正的签名 + 公证**需要 Apple Developer Program（$99/年）：
1. 在 Apple Developer 后台创建 **Developer ID Application** 证书，导出成 `.p12`；
2. `base64 -i cert.p12 | pbcopy` 贴进 `MAC_CERT_P12_BASE64`，导出时的密码进 `MAC_CERT_PASSWORD`；
3. 在 Apple ID 页面生成 **app 专用密码**，填进 `NOTARY_PASSWORD`，`NOTARY_TEAM_ID` 是 Team ID（10 位），`NOTARY_APPLE_ID` 是 Apple ID 邮箱。

没有这些凭据也能发版，只是用户首次打开需要右键 → 打开。

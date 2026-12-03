# 安全与隐私

## 你的数据在哪

- **API Key**：只存在 macOS 钥匙串（`security` 命令行工具，service `ai.shortdrama.studio`）。不写数据库、不进渲染进程、不出现在日志里。
- **项目与素材**：只在本机 `~/Library/Application Support/yyds短剧工厂/`（SQLite + `media/` 目录）。整个目录拷到另一台机器即可继续。
- **没有遥测**：应用不发任何统计、崩溃上报或匿名标识。

## 网络请求发给谁

**只发给你在设置里填的端点**：

| 用途 | 地址 |
| --- | --- |
| 文本 / 图像 / 配音 | `POST {你填的 baseUrl}/chat/completions`、`/images/generations`、`/images/edits`、`/audio/speech` |
| 视频 | `POST {你填的 url}`，轮询 `GET {url}/{id}`，取片 `GET {url}/{id}/content` |
| 一键接入 | `GET {baseUrl}/models`、`GET {站点}/api/pricing` |

应用自身不代理、不中转、不托管任何请求或内容；模型由你自己的账号与额度承担。

## 渲染进程没有文件系统权限

渲染进程通过自定义 `media://` 协议读取素材，协议处理里做了根目录越界检查；文件系统操作全部在主进程，经 `contextBridge` 暴露白名单 IPC。

## 报告问题

发现安全问题时请不要开 public issue，直接邮件联系维护者（见仓库主页），或使用 GitHub 的私有漏洞报告。

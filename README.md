# DevKit 工坊

开发者的一站式效率工具箱，本地优先，全部处理在进程内完成，不联网、不上传。

技术栈：**Tauri 2 + Rust** 外壳，前端仍是原生 HTML / CSS / JS（Vite 打包，不引入框架）。

## 为什么从 Electron 换到 Tauri

- **体积**：安装包从 ~100MB 降到 dmg 5.5MB / `.app` 6.9MB。
- **依赖**：旧版为了 PDF 转 Word、Excel 转 HTML 等场景引入了 `pdfjs-dist`、`pdf-lib`、`docx`、`pptxgenjs`、`mammoth`、`xlsx`、`exceljs` 等重依赖，`node_modules` 531MB。现在这些活全交给 Rust：PDF 走 `lopdf`，Excel 走 `calamine` + `rust_xlsxwriter`，哈希走 RustCrypto，前端运行时依赖只剩 `crypto-js` / `js-yaml` / `json5` / `marked` / `papaparse`。
- **安全**：CSP 收紧到 `script-src 'self'`，没有 Node 集成，没有 preload 桥。

## 目录

```
devkit/
├── index.html                应用外壳（侧栏 + 内容容器）
├── public/                   Vite 原样拷贝：theme.js、图标、JSON 工具用的 CodeMirror
├── src/
│   ├── bridge.js             Tauri 命令封装（devkit.*）与 window.copyToClipboard
│   ├── renderer.js           工具注册表（TOOL_MAP）与按需动态加载
│   ├── styles.css            全局设计系统（CSS 变量 + 组件类）
│   └── tools/<Tool>/         view.html + style.css + module.js
├── src-tauri/
│   ├── src/lib.rs            插件注册与命令清单
│   ├── src/commands/         fsx / hash / pdf / excel / convert
│   ├── capabilities/         权限白名单（只开放必要能力）
│   └── tauri.conf.json       窗口、包名、CSP、打包配置
├── docs/screenshots/         界面截图
└── .cargo/config.toml        crates 走 rsproxy 镜像
```

## 开发

需要 Rust 1.77+ 与 Node 18+：

```bash
npm install
npm run dev          # 只跑前端（浏览器里验证 UI，Tauri 命令不可用）
npm run app:dev      # 完整应用（热更新）
npm run app:build    # 打包，产物在 src-tauri/target/release/bundle/
```

## 功能

15 个工具页，侧栏点击即加载（`import.meta.glob` 懒加载，首屏只加载外壳）：

| 工具 | 实现 |
|---|---|
| JSON 格式化 | CodeMirror（本地 libs）+ jsonlint；JSON5 容错（>100KB 跳过容错） |
| JSON 对比 / 文本对比 | 纯 JS，字符级与行级 diff |
| 加解密工具 | crypto-js：AES / DES / RC4 / Base64 / URL 编解码 |
| 随机密码 | Web Crypto |
| 表格转换 | CSV / TSV / JSON / Markdown / HTML / XML / YAML / SQL / ASCII / LaTeX 互转；Excel 读写走 Rust |
| 时间戳转换 | 纯 JS，秒/毫秒、时区、批量 |
| JWT 解析 | 纯 JS，头部/载荷/签名拆解 |
| 正则测试 | 纯 JS，分组高亮与替换预览 |
| 数字工具 | 进制转换、位运算、单位换算 |
| 前端小工具 | 颜色格式、px/rem、UUID 等 |
| Cron 解析 | 纯 JS，下次执行时间预测 |
| MD 转 PDF | marked 预览 + 三套预览主题；导出走 Rust `html_to_pdf`，另可导出 HTML |
| PDF 工具箱 | 信息 / 合并 / 拆分 / 提取 / 删页 / 旋转 / 压缩 / 解密 / Office 转 PDF，全部基于 Rust |
| 系统设置 | 皮肤、字体、侧栏折叠、LibreOffice 检测、恢复默认、版本与发布页 |

## 界面

统一设计系统（`src/styles.css`）：

- **变量先行**：颜色、圆角、间距、字号全部走 CSS 变量，四套皮肤 `default`（深色）/ `light` / `green` / `sepia` 只改变量，不改结构。默认深色，侧栏底部一键切换并记忆到 `localStorage`。
- **组件复用**：`tool-page` / `tool-card` / `btn` / `field` / `seg` / `stat` / `editor-container` 等，所有工具页共用，页面内不写内联样式。
- **首屏不闪**：皮肤与字体在 `<head>` 里由 `public/theme.js` 同步应用，避免首屏先画深色再跳浅色。
- **响应式**：1080px / 860px 两个断点，窄窗口自动收窄侧栏、工具页改单列。

界面截图见 `docs/screenshots/`。

## Rust 命令

| 分类 | 命令 | 说明 |
|---|---|---|
| 文件 | `read_text_file` / `write_text_file` / `read_binary_base64` / `write_binary_base64` | 文本与二进制读写 |
| 文件 | `path_exists` / `file_meta` / `read_dir` / `temp_path` / `copy_file` | 元信息、目录、临时路径、产物落盘 |
| 哈希 | `hash_text` / `hash_file` | md5 / sha1 / sha256 / sha512，流式读大文件 |
| PDF | `pdf_info` / `pdf_merge` / `pdf_split` / `pdf_extract` / `pdf_delete_pages` / `pdf_rotate` / `pdf_decrypt` / `pdf_compress` | 基于 lopdf，纯 Rust 无外部依赖 |
| Excel | `xlsx_read` / `xlsx_write` | calamine 读、rust_xlsxwriter 写，支持多表与表头加粗 |
| 转换 | `detect_libreoffice` / `office_to_pdf` / `html_to_pdf` | 复用系统 LibreOffice 无头转换 |
| 应用 | `app_version` | 版本号来自 Cargo.toml |

PDF 页码范围统一语义：`all` 或 `1-3,5,8-10`（1 基、自动升序去重）。

## 能力边界

旧版的四类 PDF 能力当前**没有**提供，因为纯 Rust 侧没有对应能力，而随包引入 pdfium（+10~15MB）与「缩减开销」的目标冲突：

1. PDF 转 Word / Excel / PPT：需要版面分析 + 重建 Office 文档。
2. PDF 转图片：需要 PDF 渲染器（pdfium / mupdf）。
3. PDF 加密：`lopdf` 可读可解密，写加密需手工构造 `EncryptionState`。
4. PDF 转 Markdown / HTML 的结构化提取。

PDF 工具箱界面底部有对应脚注说明。若确需，建议按使用频率再决定接入 pdfium 或 qpdf。

Markdown → PDF 走 LibreOffice 转换（`html_to_pdf`），对 CSS 的支持弱于旧版 Chromium `printToPDF`，复杂排版（分栏、绝对定位、网络字体）会有偏差；没装 LibreOffice 时可用「导出 HTML」再用浏览器打印。

## 测试

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

覆盖哈希已知向量、xlsx 写读往返、PDF 合并/拆分/提取/删页。

## 关于旧版

旧 Electron 工程（`main.js`、`preload.js`、`src/{tools,models,converters,ui,utils}` 旧实现、Electron 相关依赖、`release/`、`scripts/`）已全部移除，git 历史保留，可用 `v1.2.12` 标签回溯。
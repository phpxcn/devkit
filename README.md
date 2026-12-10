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
| PDF 工具箱 | 信息 / 合并 / 拆分 / 提取 / 删页 / 旋转 / 压缩 / 加密 / 解密 / 转图片 / 转 Word / 转 Excel / 转 PPT / Office 转 PDF（14 项），全部基于 Rust |
| 系统设置 | 皮肤、字体、侧栏折叠、LibreOffice 检测、恢复默认、版本与发布页 |

## 界面

统一设计系统（`src/styles.css` + `src/skin.js`）：

- **四套皮肤，各自完整**：`default`（深邃）/ `light`（雾白）/ `green`（青禾）/ `sepia`（暖褐）。每套都提供**同一套变量**：画布 / 侧栏 / 卡片 / 悬浮层 / 输入 / 代码底六层底色，三级文字 + 反色文字，强调色六件套，成功 / 警告 / 危险 / 提示四组语义色（含 `-soft` 底），三级边框，三档阴影，六个语法高亮 token，并声明 `color-scheme`。皮肤之间不共用任何颜色值，缺一个变量就会回落到深色，因此新增组件必须用变量取色。
- **换肤只有一个入口**：`src/skin.js` 是皮肤的唯一事实来源（`SKINS` / `getSkin()` / `applySkin()` / `onSkinChange()`），负责挂 `skin-*` 类、写 `localStorage`、同步原生标题栏外观、广播 `devkit:skinchange`。侧栏底部按钮展开四选一弹层，设置页的四张色卡由同一份 `SKINS` 渲染，不会与真实皮肤脱节。
- **原生标题栏跟随皮肤**：浅色皮肤会把窗口外观切到 light，不再顶一条深色标题栏；窗口背景色交给皮肤控制，避免深色启动时闪白。
- **组件复用**：`tool-page` / `tool-card` / `btn` / `field` / `seg` / `stat` / `editor-container` 等，所有工具页共用，页面内不写内联样式，也不写硬编码颜色。
- **首屏不闪**：皮肤与字体在 `<head>` 里由 `public/theme.js` 同步应用，避免首屏先画深色再跳浅色。
- **响应式**：1080px / 860px 两个断点，窄窗口自动收窄侧栏、工具页改单列。

界面截图（`docs/screenshots/`）：

| 深邃 · JSON 格式化 | 深邃 · JSON 对比 |
| --- | --- |
| ![](docs/screenshots/01-json-dark.png) | ![](docs/screenshots/02-json-diff-dark.png) |

| 雾白 · 表格转换 | 暖褐 · 前端小工具 |
| --- | --- |
| ![](docs/screenshots/03-table-light.png) | ![](docs/screenshots/04-frontend-sepia.png) |

青禾 · 系统设置（四套皮肤一处切换）：

![](docs/screenshots/05-settings-green.png)

真实应用窗口（原生标题栏跟随皮肤）：

![](docs/screenshots/06-app-window.png)

## Rust 命令

| 分类 | 命令 | 说明 |
|---|---|---|
| 文件 | `read_text_file` / `write_text_file` / `read_binary_base64` / `write_binary_base64` | 文本与二进制读写 |
| 文件 | `path_exists` / `file_meta` / `read_dir` / `temp_path` / `copy_file` | 元信息、目录、临时路径、产物落盘 |
| 哈希 | `hash_text` / `hash_file` | md5 / sha1 / sha256 / sha512，流式读大文件 |
| PDF | `pdf_info` / `pdf_merge` / `pdf_split` / `pdf_extract` / `pdf_delete_pages` / `pdf_rotate` / `pdf_decrypt` / `pdf_compress` | 基于 lopdf |
| PDF 转换 | `pdf_to_images` / `pdf_to_pptx` / `pdf_to_docx` / `pdf_to_xlsx` | 转图片与 PPT 走 pdfium 渲染；转 Word/Excel 走文字抽取 + 手写 OOXML |
| PDF 加密 | `pdf_encrypt` | 自实现 Standard Security Handler（RC4-128，V=2 / R=3） |
| Excel | `xlsx_read` / `xlsx_write` | calamine 读、rust_xlsxwriter 写，支持多表与表头加粗 |
| 转换 | `md_to_pdf` / `detect_libreoffice` / `office_to_pdf` / `html_to_pdf` | Markdown → PDF 用内置 Typst 引擎；Office → PDF 复用系统 LibreOffice |
| 应用 | `app_version` | 版本号来自 Cargo.toml |

PDF 页码范围统一语义：`all` 或 `1-3,5,8-10`（1 基、自动升序去重）。

## PDF 渲染与转换

PDF 转图片、转 PPT 需要真正的栅格化，本项目统一走 **pdfium**（Chromium 同款引擎），三个平台行为一致。

- 渲染库放在 `src-tauri/resources/pdfium/`，由 `tauri.conf.json` 的 `bundle.resources` 打进安装包。macOS 用 `libpdfium.dylib`（7.7MB），Windows 用 `pdfium.dll`，Linux 用 `libpdfium.so`。
- 运行时查找顺序：`DEVKIT_PDFIUM_LIB` 环境变量 → 可执行文件同级 / `pdfium/` 子目录 → macOS `Contents/Resources/{pdfium,resources/pdfium}/` → 开发期 `src-tauri/resources/pdfium/` → 系统库。找不到时命令返回中文提示，不崩溃。
- 转 Word / Excel 不重排版面：Word 逐页抽文字（可编辑，扫描件会提示改用图片或 PPT），Excel 每页一个工作表、按 Tab 或连续空格切列。
- 加密用 RC4-128 自实现，权限全放开但打开需要密码；解密走 `pdf_decrypt`。

### 跨平台构建

`src-tauri/resources/pdfium/` 里只提交了 macOS 版。另外两个平台需在打包前放进同名目录（CI 从 pdfium-binaries 下载）：

```bash
# Windows
curl -L https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-win-x64.tgz | tar xz
cp bin/pdfium.dll src-tauri/resources/pdfium/
# Linux
curl -L https://github.com/bblanchon/pdfium-binaries/releases/latest/download/pdfium-linux-x64.tgz | tar xz
cp lib/libpdfium.so src-tauri/resources/pdfium/
```

## 能力边界

- PDF 转 Word / Excel 是**文字级**转换，不做版面还原：多栏、表格边框、图片不会保留，需要原样呈现请用转图片或转 PPT。
- PDF 转 PPT 每页是一张铺满整屏的图片，可在 PowerPoint 里加批注、改顺序，但文字不可编辑。
- PDF 转 Markdown / HTML 的结构化提取仍未提供。
- 加密只支持 RC4-128（AES-256 会增加解密端兼容成本）。

Markdown → PDF 由内置的 Typst 排版引擎完成（`md_to_pdf`）：Markdown 先由 comrak 解析成语法树，再生成 Typst 源码编译成 PDF，全程本地、不需要安装任何外部软件。中文字体按平台从系统字体目录加载并嵌入 PDF（macOS 用 Hiragino Sans GB / PingFang，Windows 用微软雅黑，Linux 用 Noto Sans CJK），所以换台机器打开也不会掉字。想自己控制排版仍可「导出 HTML」，再用浏览器打印。

## 测试

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

覆盖：哈希已知向量、xlsx 写读往返、PDF 合并/拆分/提取/删页、加密后解密往返、pdfium 真实渲染出 PNG、docx/pptx/xlsx 结构校验。

渲染测试依赖 `src-tauri/resources/pdfium/` 下的库；也可用 `DEVKIT_PDFIUM_LIB=/abs/path/libpdfium.dylib` 指定。

## 关于旧版

旧 Electron 工程（`main.js`、`preload.js`、`src/{tools,models,converters,ui,utils}` 旧实现、Electron 相关依赖、`release/`、`scripts/`）已全部移除，git 历史保留，可用 `v1.2.12` 标签回溯。
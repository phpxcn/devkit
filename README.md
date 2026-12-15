# DevKit 工坊

开发者的一站式效率工具箱，本地优先，全部处理在进程内完成，不联网、不上传。

技术栈：**Tauri 2 + Rust** 外壳，前端仍是原生 HTML / CSS / JS（Vite 打包，不引入框架）。

## 为什么从 Electron 换到 Tauri

- **体积**：安装包从 ~100MB 降到 dmg 24.5MB / `.app` 45MB。外壳本身只有几 MB，多出来的部分换来「开箱即用、不依赖外部软件」：内置 Typst 排版引擎（二进制 36MB，含中文字体嵌入）和 pdfium 渲染库（7.7MB）。Electron 版要达到同等能力得额外装 LibreOffice。
- **依赖**：旧版为了 PDF 转 Word、Excel 转 HTML 等场景引入了 `pdfjs-dist`、`pdf-lib`、`docx`、`pptxgenjs`、`mammoth`、`xlsx`、`exceljs` 等重依赖，`node_modules` 531MB。现在这些活全交给 Rust：PDF 走 `lopdf`，Excel 走 `calamine` + `rust_xlsxwriter`，哈希走 RustCrypto，前端运行时依赖只剩 `crypto-js` / `js-yaml` / `json5` / `marked` / `papaparse`，PDF 与文档转换全部在 Rust 侧完成。
- **安全**：CSP 收紧到 `script-src 'self'`，没有 Node 集成，没有 preload 桥。

## 目录

```
devkit/
├── index.html                应用外壳（侧栏 + 内容容器）
├── public/                   Vite 原样拷贝：theme.js、图标、JSON 工具用的 CodeMirror
├── src/
│   ├── bridge.js             Tauri 命令封装（devkit.*）与 window.copyToClipboard
│   ├── renderer.js           工具注册表（TOOL_MAP）与按需动态加载
│   ├── skin.js               四套皮肤的唯一事实来源（应用 / 持久化 / 广播）
│   ├── dropzone.js           文件拖放（Tauri 原生 onDragDropEvent 封装）
│   ├── styles.css            全局设计系统（CSS 变量 + 组件类）
│   └── tools/<Tool>/         view.html + style.css + module.js
├── src-tauri/
│   ├── src/lib.rs            插件注册与命令清单
│   ├── src/commands/         fsx / hash / pdf / pdf_convert / pdf_encrypt / excel / convert / md_pdf / ooxml / render
│   ├── resources/pdfium/     各平台 pdfium 动态库（打包进 app）
│   ├── capabilities/         权限白名单（只开放必要能力）
│   └── tauri.conf.json       窗口、包名、CSP、打包配置
├── docs/screenshots/         界面截图
└── .cargo/config.toml        crates 走 rsproxy 镜像
```

## 开发

需要 Rust 1.92+（typst-embed 要求）与 Node 18+：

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
| 表格转换 | CSV / TSV / JSON / Markdown / HTML / XML / YAML / SQL / ASCII / LaTeX 互转；Excel 读写走 Rust；网格可编辑，支持撤销 / 重做（50 步） |
| 时间戳转换 | 纯 JS，秒/毫秒、时区、批量 |
| JWT 解析 | 纯 JS，头部/载荷/签名拆解 |
| 正则测试 | 纯 JS，分组高亮与替换预览；「构造助手」38 个构造块 + 10 个常用模板，点一下填入表达式与样例文本 |
| 数字工具 | 进制转换、位运算、单位换算 |
| 前端小工具 | 颜色格式、px/rem、UUID 等 |
| Cron 解析 | 纯 JS，12 个常用模板、自然语言解释、未来 N 次执行时间（区分时刻型与频率型表述） |
| MD 转 PDF | marked 预览 + 三套预览主题；导出 PDF 走 Rust `md_to_pdf`（comrak → Typst，内置引擎、无需 LibreOffice），另可导出 HTML；支持把 `.md/.txt` 拖进编辑器直接载入 |
| PDF 工具箱 | 信息 / 合并 / 拆分 / 提取 / 删页 / 旋转 / 压缩 / 加密 / 解密 / 转图片 / 转 Word / 转 Excel / 转 PPT / Office 转 PDF（14 项），全部基于 Rust；支持从 Finder 直接拖入文件 |
| 系统设置 | 皮肤、字体、侧栏折叠、LibreOffice 检测（仅「Office 转 PDF」需要）、恢复默认、版本与 GitHub／Gitee 仓库入口 |

## 文件拖放

把文件从 Finder / 资源管理器拖进窗口就能直接处理：PDF 工具箱按当前操作收对应格式（PDF 类操作收 `.pdf`，「Office 转 PDF」收 `.docx/.xlsx/.pptx`，类型不对会提示允许的扩展名），Markdown 转 PDF 收 `.md / .markdown / .txt` 并直接渲染预览。

实现走的是 Tauri 的原生拖放事件（`src/dropzone.js` 封装 `getCurrentWebview().onDragDropEvent`），不是 HTML5 的 `dragover/drop`：

- webview 里的 `File` 对象拿不到本地绝对路径，HTML5 那条路无论如何取不到文件；
- Tauri 窗口默认会自己接管系统拖放（`dragDropEnabled` 默认 `true`），网页层根本收不到 `drop`，所以早期版本拖上去毫无反应；
- 原生事件直接给路径数组，macOS / Windows / Linux 行为一致，拖拽经过时会高亮目标卡片。

`bindDropZone({ zone, onFiles })` 返回解绑函数，工具页卸载时调用即可。浏览器里跑 `npm run dev`（没有 Tauri 环境）时会自动降级为空实现，不影响预览。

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

两个细节页——正则构造助手（左列表达式与模板、右列构造块，全部一屏可见）和 Cron 解析（右侧列出未来执行时间，可与上方自然语言解释对照）：

| 深邃 · 正则构造助手 | 深邃 · Cron 解析 |
| --- | --- |
| ![](docs/screenshots/07-regex-builder-dark.png) | ![](docs/screenshots/08-cron-dark.png) |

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
| 转换 | `md_to_pdf` | Markdown → PDF：comrak 解析语法树 → 生成 Typst 源码 → 内置 Typst 编译，中文字体按平台嵌入，不依赖任何外部软件 |
| 转换 | `office_to_pdf` / `detect_libreoffice` / `html_to_pdf` | Office → PDF 复用系统 LibreOffice；`html_to_pdf` 是早期「HTML 转 PDF」的备用命令，当前界面已不调用 |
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

## 版本更新与发版

应用内置自动更新（`tauri-plugin-updater` + minisign 签名校验）：

- 设置页「版本更新」可手动检查；「启动时自动检查」默认打开，启动 2.5 秒后静默查一次，失败不打扰。
- 检查地址：`https://gitee.com/phpxcn/devkit/raw/master/release/latest.json`（国内优先），失败再试 `https://github.com/phpxcn/devkit/releases/latest/download/latest.json`。
- 下载的更新包必须通过内置公钥验签才安装，验签失败只会提示错误、不会替换应用。
- 安装完成后需要退出并重新打开应用（不做自动重启）。

签名私钥在 `~/.tauri/devkit.key`（**不入库、丢了就再也签不出可用的更新包**；打包脚本默认读这里，可用 `DEVKIT_SIGNING_KEY` 改路径），公钥写在 `tauri.conf.json` 的 `plugins.updater.pubkey`。

版本号只有一个地方：`package.json`。`tauri.conf.json` 的 `version` 指向 `"../package.json"`，所以程序里显示的版本、安装包文件名、`latest.json` 全跟着它走。

### 发布分工

| 平台 | 谁构建 | 发到哪 | 更新包从哪下 |
|---|---|---|---|
| macOS（arm64 / x64） | GitHub Actions | GitHub Release + Gitee 发行版（本机再传一份） | Gitee 优先，GitHub 兜底 |
| Windows / Linux | GitHub Actions | GitHub Release | GitHub |

CI 走三平台四目标，所以 GitHub 页面上每个平台都有包；macOS 之所以还要本机再出一份，是因为国内用户从 GitHub 下 25MB 太慢，Gitee 那份才是自动更新的主源。Windows / Linux 的 dll / so 与工具链只在那边的镜像里齐备，本机交叉编译不可行。

Intel Mac 的包必须配 x64 的 `libpdfium.dylib`：仓库里提交的是 arm64 版，CI 会按 target 换成对应的 `pdfium-mac-{arm64,x64}`，否则 PDF 相关功能在 Intel 机器上加载失败。

两端用同一把签名私钥：本机从 `~/.tauri/devkit.key` 读，CI 从仓库 Secrets 读（`TAURI_SIGNING_PRIVATE_KEY` + `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`）。**私钥没有口令时，PASSWORD 那条 secret 必须不存在或为空**——填任何字符都会报 `incorrect updater private key password`；两条都缺则报 `A public key has been found, but no private key`。

### 每次发版

```bash
npm version patch          # 改版本 + 提交 + 打 tag（minor / major 同理）
npm run release            # 本机构建 macOS：dmg + .app.tar.gz + .sig，写好 release/latest.json
git add release/latest.json && git commit -m "release: v$(node -p "require('./package.json').version")"
git push origin master --tags        # 推 tag 触发 CI 构建三平台，挂到 GitHub Release
npm run publish:gitee -- --wait-ci   # 传 mac 包、下载 CI 的 win/linux 包一起传 Gitee，并把清单改成国内直链
```

`publish:gitee` 做的事：按当前版本号找到（或新建）Gitee 发行版 → 传 dmg / `.app.tar.gz` / `.sig` → 取 CI 那份 `latest.json`，把 `windows-x86_64`（exe）、`linux-x86_64-deb` 的安装包下载下来一并上传 → 把这些条目和 macOS 的地址都改写成 Gitee 直链 → 传 `latest.json` → 更新仓库里的 `release/latest.json`。同名且同大小的附件会跳过（`--force` 强制重传），所以重跑很便宜。

`linux-x86_64` / `linux-x86_64-appimage` 指向的 AppImage 有 101MB，超过 Gitee 单文件 100MB 上限，脚本会直接跳过并保留 GitHub 地址——这是唯一还走 GitHub 的条目，要彻底国内化只能换 GVP（200MB）或让 AppImage 瘦身。只想合并条目、不传包时加 `--no-mirror`。

令牌：Gitee 私人令牌（只勾 `projects`）放 `GITEE_TOKEN`，或写到 `~/.config/devkit/gitee-token`（权限 600）。忘了推 tag 时脚本会直接报「Gitee 上还没有 vX，先 push」，不会建出半截发行版。

> 注意：`npm version` 要求工作区干净，所以每次都要先提交手上的改动；`latest.json` 只能等打包后才生成，因此每个版本会有「版本号」和「更新清单」两个提交。

> Gitee 附件单文件上限 100MB、单仓库附件总量 1G（社区版）。镜像之后一版约 100MB（mac 50 + exe 20 + deb 29），十个版本左右就会顶满，届时清掉旧发行版的附件即可。

macOS 上应用未做代码签名/公证，首次打开仍需右键「打开」；自动更新本身不依赖 Apple 证书，但要走 Gatekeeper 校验的分发渠道时，建议补上 Developer ID 签名与公证。

## Markdown 转 PDF

排版由内置的 **Typst** 引擎完成（`md_to_pdf`），不需要装 LibreOffice、Office 或任何外部程序：

1. `comrak` 把 Markdown 解析成语法树；
2. 按语法树生成 Typst 源码（标题、列表、代码块、表格、引用、分隔线各有对应样式）；
3. `typst-embed`（features: `pdf` + `bundled-fonts`）把 Typst 源码编译成 PDF。

中文字体按平台从系统字体目录挑选并嵌入 PDF，换台机器打开也不会掉字：macOS 依次尝试 `Hiragino Sans GB` → `PingFang SC` → `Songti SC`，Windows 用 `Microsoft YaHei` / `SimHei` / `SimSun`，Linux 用 `Noto Sans CJK SC` / `WenQuanYi Micro Hei`。字体超过 40MB 会跳过，避免产物过大。

已知限制见下方「能力边界」；想自己控制版面可以「导出 HTML」后用浏览器打印。

## 能力边界

- PDF 转 Word / Excel 是**文字级**转换，不做版面还原：多栏、表格边框、图片不会保留，需要原样呈现请用转图片或转 PPT。
- PDF 转 PPT 每页是一张铺满整屏的图片，可在 PowerPoint 里加批注、改顺序，但文字不可编辑。
- PDF 转 Markdown / HTML 的结构化提取仍未提供。
- 加密只支持 RC4-128（AES-256 会增加解密端兼容成本）。
- Markdown 转 PDF 暂不解析图片：`![]()` 会输出成「图片：路径」的文字占位，需要图文混排请用「导出 HTML」再打印。
- Markdown 转 PDF 恒为白纸黑字，预览主题只影响界面预览，不影响导出结果。

## 测试

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

覆盖：哈希已知向量、xlsx 写读往返、PDF 合并/拆分/提取/删页、加密后解密往返、pdfium 真实渲染出 PNG、docx/pptx/xlsx 结构校验、Markdown → Typst → PDF 全链路（`md_pdf::converts_sample_markdown`，含中文不掉字校验）。

渲染测试依赖 `src-tauri/resources/pdfium/` 下的库；也可用 `DEVKIT_PDFIUM_LIB=/abs/path/libpdfium.dylib` 指定。

## 关于旧版

旧 Electron 工程（`main.js`、`preload.js`、`src/{tools,models,converters,ui,utils}` 旧实现、Electron 相关依赖、`release/`、`scripts/`）已全部移除，git 历史保留，可用 `v1.2.12` 标签回溯。
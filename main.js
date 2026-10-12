const { app, BrowserWindow, ipcMain, dialog, clipboard, Menu, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const url = require('url');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

// GitHub Releases 检查更新：多源竞速（官方 releases 页 / 国内镜像 / 官方 API）发现新版。
// 安全模型：资产 SHA256 只从官方 api.github.com（端到端 TLS，镜像碰不到）获取；
// 文件本身走国内镜像加速下载，落盘后必须与官方哈希一致才允许安装，不一致即删除并回退官方源重试。
// 官方 API 不可用时保守降级：只给 GitHub 官方下载页，不提供镜像下载。
const REPO = 'phpxcn/devkit';
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
// 国内 GitHub 加速镜像：公共镜像随时可能失效，竞速机制下挂了会被自动淘汰，不影响官方链路。
// 版本检查镜像：必须支持 releases/latest 的 302 跳转透传（实测 gh-proxy.com 返回 403，不可用于检查）
const CHECK_MIRROR_PREFIXES = ['https://ghproxy.net/'];
// 资产下载镜像池：实测均可直链 release 资产（Range 206 + 文件头正确），顺序即优先级
const DOWNLOAD_MIRROR_PREFIXES = ['https://ghproxy.net/', 'https://gh-proxy.com/'];
const SOURCE_TIMEOUT = 8000; // 单个检查源的超时（竞速下慢源会被快源淘汰，无需长等）
const API_TIMEOUT = 12000;   // 官方 API（可信哈希来源）超时，失败会重试一次
const STALL_TIMEOUT = 20000; // 下载流：连续 20 秒收不到数据判定卡死，切换下一源

let mainWindow = null;
let updatePrompting = false; // 防止启动静默检查与手动检查同时弹窗

// 配置应用名称
app.setName('DevKit');

// macOS Dock 图标适配
if (process.platform === 'darwin') {
  app.dock.setIcon(path.join(__dirname, 'assets/icons/icon.png'));
}

/**
 * 版本号比较：remote 是否比 local 新（逐段数字比较，保证 1.10.0 > 1.9.0）
 */
function isNewerVersion(remote, local) {
  const r = String(remote).replace(/^v/, '').split('.').map(Number);
  const l = String(local).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

/**
 * 限时 fetch（AbortController 控制单源超时）
 */
function fetchWithTimeout(url, timeoutMs, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

/**
 * 从 releases/latest 的 302 跳转中提取 tag（HEAD 只取响应头，最轻量；镜像同样透传该跳转）。
 * 兜底：HEAD/manual 拿不到 Location 时，改用 GET 跟随跳转，从最终 URL 中解析。
 */
async function fetchTagByRedirect(pageUrl) {
  try {
    const r = await fetchWithTimeout(pageUrl, SOURCE_TIMEOUT, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'User-Agent': 'DevKit-Updater' }
    });
    const loc = r.headers.get('location') || '';
    const m = loc.match(/releases\/tag\/v([\d.]+)/);
    if (m) return m[1];
  } catch (_) { /* 落到 GET follow 兜底 */ }

  const r2 = await fetchWithTimeout(pageUrl, SOURCE_TIMEOUT, {
    redirect: 'follow',
    headers: { 'User-Agent': 'DevKit-Updater' }
  });
  if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
  const m = (r2.url || '').match(/releases\/tag\/v([\d.]+)/);
  if (!m) throw new Error('版本号解析失败');
  return m[1];
}

/**
 * 兜底源：GitHub API 读取最新 release 的 tag_name
 */
async function fetchTagByAPI() {
  const r = await fetchWithTimeout(RELEASE_API, SOURCE_TIMEOUT, {
    headers: { 'User-Agent': 'DevKit-Updater', Accept: 'application/vnd.github+json' }
  });
  if (!r.ok) throw new Error(`GitHub API HTTP ${r.status}`);
  const data = await r.json();
  const m = String(data.tag_name || '').match(/^v?([\d.]+)/);
  if (!m) throw new Error('版本号解析失败');
  return m[1];
}

/**
 * 多源竞速查询最新版本：官方 releases 页 / 各镜像 releases 页 / 官方 API 并发，
 * 谁先返回有效版本号就用谁；全部失败才抛错。
 * 返回 { version, mirror }：mirror 为胜出镜像前缀（拼加速直链用），官方源胜出时为 null
 */
function raceLatestVersion() {
  const sources = [
    { mirror: null, run: () => fetchTagByRedirect(RELEASES_PAGE) },
    ...CHECK_MIRROR_PREFIXES.map((prefix) => ({
      mirror: prefix,
      run: () => fetchTagByRedirect(prefix + RELEASES_PAGE)
    })),
    { mirror: null, run: () => fetchTagByAPI() }
  ];
  return new Promise((resolve, reject) => {
    let pending = sources.length;
    let settled = false;
    let lastError = null;
    sources.forEach(async (s) => {
      try {
        const version = await s.run();
        if (!settled) {
          settled = true;
          resolve({ version, mirror: s.mirror });
        }
      } catch (e) {
        lastError = e;
        pending -= 1;
        if (pending === 0 && !settled) {
          settled = true;
          reject(lastError || new Error('所有更新检查源均不可用'));
        }
      }
    });
  });
}

/**
 * 检查更新，返回统一结构：
 * { ok: true, status: 'latest'|'available', version, current, mirror? }
 * { ok: false, message }
 */
async function checkGitHubRelease() {
  try {
    const { version, mirror } = await raceLatestVersion();
    if (isNewerVersion(version, app.getVersion())) {
      return { ok: true, status: 'available', version, current: app.getVersion(), mirror: mirror || null };
    }
    return { ok: true, status: 'latest', version: app.getVersion() };
  } catch (err) {
    const msg = err && err.name === 'AbortError'
      ? '连接更新服务器超时，请稍后重试或点击下方链接手动前往下载页'
      : ((err && err.message) || String(err));
    return { ok: false, message: msg };
  }
}

/**
 * 按当前平台/架构返回 release 资产文件名（命名规则与 package.json artifactName 一致）：
 * win x64 → nsis exe；mac → 对应架构 dmg；linux 有 deb/AppImage 两种 → 返回 null 走下载页
 */
function buildAssetPath(version) {
  if (process.platform === 'win32' && process.arch === 'x64') {
    return `DevKit-${version}-win-x64.exe`;
  }
  if (process.platform === 'darwin') {
    return `DevKit-${version}-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`;
  }
  return null;
}

/**
 * 从官方 api.github.com 获取当前平台资产的可信元数据（文件名/大小/SHA256/官方下载地址）。
 * 哈希是整个安全模型的信任锚点，只允许走端到端 TLS 的官方 API；失败重试一次。
 */
async function fetchTrustedAsset(version) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await fetchWithTimeout(RELEASE_API, API_TIMEOUT, {
        headers: { 'User-Agent': 'DevKit-Updater', Accept: 'application/vnd.github+json' }
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      const name = buildAssetPath(version);
      const a = (data.assets || []).find((x) => x.name === name);
      if (!a) throw new Error('官方资产清单中未找到当前平台安装包');
      const sha256 = String(a.digest || '').replace(/^sha256:/, '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('官方资产缺少有效的 SHA256');
      return { name: a.name, size: a.size, sha256, url: a.browser_download_url };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

// --- 应用内下载 + SHA256 校验 ---
let progressWin = null;     // 下载进度窗口
let downloadAbort = null;   // 当前下载的取消控制器

const CANCEL_BUTTONS = [{ label: '取消', action: 'update-dl-cancel' }];

function fmtMB(bytes) {
  return (bytes / 1048576).toFixed(1);
}

function fmtSpeed(bytesPerSec) {
  if (bytesPerSec >= 1048576) return `${(bytesPerSec / 1048576).toFixed(1)} MB/s`;
  return `${Math.round(bytesPerSec / 1024)} KB/s`;
}

// 下载进度窗口页面（内联，data URL 装载，体积远小于 2MB 上限）
const PROGRESS_HTML = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
body{margin:0;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;background:#171a21;color:#e6e8ee;padding:22px 24px;user-select:none}
.title{font-size:14px;font-weight:600;margin-bottom:14px}
.bar{height:8px;background:#2a2f3a;border-radius:4px;overflow:hidden}
.fill{height:100%;width:0;background:#4c8dff;border-radius:4px;transition:width .2s}
.meta{font-size:12px;color:#9aa3b2;margin-top:10px;display:flex;justify-content:space-between}
.source{font-size:11px;color:#6b7484;margin-top:8px;word-break:break-all}
.err{color:#ff7676;font-size:12px;line-height:1.6;margin-top:10px;display:none}
.btns{margin-top:18px;text-align:right}
button{background:#2a2f3a;color:#e6e8ee;border:1px solid #3a4150;border-radius:5px;padding:5px 14px;font-size:12px;cursor:pointer;margin-left:8px}
button.primary{background:#4c8dff;border-color:#4c8dff;color:#fff}
</style></head><body>
<div class="title" id="title">正在准备下载更新…</div>
<div class="bar"><div class="fill" id="fill"></div></div>
<div class="meta"><span id="percent"></span><span id="size"></span><span id="speed"></span></div>
<div class="source" id="source"></div>
<div class="err" id="err"></div>
<div class="btns" id="btns"></div>
<script>
const { ipcRenderer } = require('electron');
const $ = (id) => document.getElementById(id);
ipcRenderer.on('state', (_e, s) => {
  $('title').textContent = s.title || '';
  if (typeof s.percent === 'number') {
    $('fill').style.width = s.percent + '%';
    $('percent').textContent = Math.round(s.percent) + '%';
  }
  $('size').textContent = s.sizeText || '';
  $('speed').textContent = s.speedText || '';
  $('source').textContent = s.sourceText || '';
  const err = $('err');
  if (s.error) { err.style.display = 'block'; err.textContent = s.error; } else { err.style.display = 'none'; }
  $('btns').innerHTML = '';
  (s.buttons || []).forEach((b) => {
    const el = document.createElement('button');
    el.textContent = b.label;
    if (b.primary) el.className = 'primary';
    el.onclick = () => ipcRenderer.send(b.action);
    $('btns').appendChild(el);
  });
});
</script></body></html>`;

/**
 * 打开下载进度窗口，页面加载完成后 resolve
 */
function openProgressWindow() {
  return new Promise((resolve) => {
    progressWin = new BrowserWindow({
      width: 420,
      height: 300,
      resizable: false,
      minimizable: false,
      maximizable: false,
      parent: (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : undefined,
      title: '下载更新',
      backgroundColor: '#171a21',
      webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false }
    });
    progressWin.setMenuBarVisibility(false);
    progressWin.webContents.once('did-finish-load', () => resolve(progressWin));
    // 用户直接关窗等同取消下载
    progressWin.on('closed', () => {
      if (downloadAbort) downloadAbort.abort();
      progressWin = null;
    });
    progressWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(PROGRESS_HTML));
  });
}

function setProgressState(s) {
  if (progressWin && !progressWin.isDestroyed()) progressWin.webContents.send('state', s);
}

/**
 * 从单个候选源流式下载到 dest，边下载边算 SHA256，回调进度。
 * 外层取消（用户点取消/关窗）或连续 STALL_TIMEOUT 秒无数据都会中止本候选源。
 */
async function downloadCandidate(fileUrl, dest, asset, cancelSignal, onProgress) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  cancelSignal.addEventListener('abort', onAbort);
  let stallTimer = null;
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => ctrl.abort(new Error('下载长时间无数据')), STALL_TIMEOUT);
  };

  const out = fs.createWriteStream(dest);
  const hash = crypto.createHash('sha256');
  let received = 0;
  const startedAt = Date.now();
  let lastEmit = 0;

  try {
    armStall();
    const resp = await fetch(fileUrl, { signal: ctrl.signal });
    if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
    const reader = resp.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armStall();
      hash.update(value);
      received += value.length;
      const now = Date.now();
      if (now - lastEmit > 250) {
        lastEmit = now;
        onProgress({
          percent: Math.min(100, (received / asset.size) * 100),
          loaded: received,
          total: asset.size,
          speed: received / ((now - startedAt) / 1000)
        });
      }
      await new Promise((resolve, reject) => {
        out.write(Buffer.from(value), (e) => (e ? reject(e) : resolve()));
      });
    }
    await new Promise((resolve) => out.end(resolve));
  } finally {
    clearTimeout(stallTimer);
    cancelSignal.removeEventListener('abort', onAbort);
  }
  return { size: received, sha256: hash.digest('hex') };
}

/**
 * 唤起安装程序：
 * win → 启动 NSIS 安装包后退出应用（安装包在 temp，安装器会自行复制）；
 * mac → 打开 dmg 挂载镜像，用户拖拽安装（不退出）。
 */
function launchInstaller(filePath) {
  const err = shell.openPath(filePath);
  if (err) return { ok: false, message: err };
  return { ok: true, shouldQuit: process.platform === 'win32' };
}

/**
 * 校验型下载：镜像池优先（快），官方源兜底；每个候选源下载完即校验
 * 大小 + SHA256（哈希来自官方 API），任一不符则删除并切换下一源。
 */
async function performVerifiedDownload(asset) {
  const tmpDir = path.join(app.getPath('temp'), 'devkit-update');
  fs.rmSync(tmpDir, { recursive: true, force: true }); // 顺带清理历史安装包
  fs.mkdirSync(tmpDir, { recursive: true });
  const dest = path.join(tmpDir, asset.name);

  downloadAbort = new AbortController();
  const signal = downloadAbort.signal;
  await openProgressWindow();

  const candidates = [
    ...DOWNLOAD_MIRROR_PREFIXES.map((p, i) => ({
      label: `国内加速镜像 ${i + 1}`,
      url: p + asset.url
    })),
    { label: 'GitHub 官方源', url: asset.url }
  ];

  let result = null;
  let lastErr = null;

  for (const c of candidates) {
    if (signal.aborted) break;
    setProgressState({
      title: `正在从${c.label}下载…`,
      percent: 0, sizeText: '', speedText: '', sourceText: c.url, buttons: CANCEL_BUTTONS
    });
    try {
      result = await downloadCandidate(c.url, dest, asset, signal, (p) => {
        setProgressState({
          title: `正在从${c.label}下载…`,
          percent: p.percent,
          sizeText: `${fmtMB(p.loaded)} / ${fmtMB(p.total)} MB`,
          speedText: fmtSpeed(p.speed),
          sourceText: c.url,
          buttons: CANCEL_BUTTONS
        });
      });
      if (signal.aborted) break;

      setProgressState({
        title: '下载完成，正在校验 SHA256…',
        percent: 100,
        sizeText: `${fmtMB(result.size)} MB`,
        speedText: '',
        sourceText: c.url,
        buttons: []
      });
      const okSize = result.size === asset.size;
      const okHash = result.sha256 === asset.sha256;
      if (okSize && okHash) break;

      // 校验不过：镜像文件可能被篡改或损坏，删除后切下一源（官方源在最后兜底）
      lastErr = new Error(okSize ? 'SHA256 与官方记录不一致（疑似被篡改）' : '文件大小与官方记录不一致');
      result = null;
      fs.rmSync(dest, { force: true });
    } catch (e) {
      if (signal.aborted) break;
      lastErr = e;
      try { fs.rmSync(dest, { force: true }); } catch (_) { /* 忽略清理失败 */ }
    }
  }

  // 用户取消：收尾关窗
  if (signal.aborted) {
    try { fs.rmSync(dest, { force: true }); } catch (_) {}
    downloadAbort = null;
    if (progressWin && !progressWin.isDestroyed()) progressWin.close();
    return;
  }

  // 全部候选源失败：窗口内给官方页面手动下载入口
  if (!result) {
    setProgressState({
      title: '更新下载失败',
      percent: 100,
      error: `所有下载源均失败：${(lastErr && lastErr.message) || '未知错误'}。可前往 GitHub 官方下载页手动下载。`,
      sourceText: '',
      buttons: [
        { label: '打开官方下载页', action: 'update-dl-open-page' },
        { label: '关闭', action: 'update-dl-close', primary: true }
      ]
    });
    downloadAbort = null;
    return;
  }

  // 校验通过，唤起安装
  const r = launchInstaller(dest);
  downloadAbort = null;
  if (!r.ok) {
    setProgressState({
      title: '校验通过，但启动安装程序失败',
      percent: 100,
      error: r.message || String(r.message),
      buttons: [
        { label: '打开官方下载页', action: 'update-dl-open-page' },
        { label: '关闭', action: 'update-dl-close', primary: true }
      ]
    });
    return;
  }
  if (r.shouldQuit) {
    setProgressState({
      title: 'SHA256 校验通过，已启动安装程序',
      percent: 100,
      sourceText: '应用即将退出，请按安装向导完成升级。',
      buttons: []
    });
    setTimeout(() => {
      if (progressWin && !progressWin.isDestroyed()) progressWin.close();
      app.quit();
    }, 1500);
  } else {
    setProgressState({
      title: 'SHA256 校验通过，已打开安装镜像',
      percent: 100,
      sourceText: '请在弹出的窗口中将 DevKit 拖入「应用程序」文件夹完成升级。',
      buttons: [{ label: '关闭', action: 'update-dl-close', primary: true }]
    });
  }
}

/**
 * 发现新版后的交互入口：
 * linux → 打开发布页；win/mac → 先取官方可信哈希，成功则应用内校验下载，
 * 取不到官方哈希时保守降级（只给 GitHub 官方下载页，不提供镜像下载）。
 */
async function promptUpdate(res) {
  if (updatePrompting) return;
  updatePrompting = true;
  try {
    const win = (mainWindow && !mainWindow.isDestroyed()) ? mainWindow : undefined;
    const assetName = buildAssetPath(res.version);

    // linux 有 deb/AppImage 两种格式，直接引导下载页
    if (!assetName) {
      const r = await dialog.showMessageBox(win, {
        type: 'info',
        title: '发现新版本',
        message: `发现新版本 v${res.version}（当前 v${res.current}）`,
        detail: 'Linux 提供 deb 与 AppImage 两种安装包，请在打开的页面中选择下载并覆盖安装。',
        buttons: ['打开 GitHub 下载页', '以后再说'],
        defaultId: 0,
        cancelId: 1
      });
      if (r.response === 0) shell.openExternal(RELEASES_PAGE);
      return;
    }

    // 哈希信任锚点：只认官方 API
    let asset;
    try {
      asset = await fetchTrustedAsset(res.version);
    } catch (e) {
      const r = await dialog.showMessageBox(win, {
        type: 'warning',
        title: '发现新版本',
        message: `发现新版本 v${res.version}（当前 v${res.current}）`,
        detail: `暂时无法从 GitHub 官方获取安装包校验信息（${(e && e.message) || e}），为安全起见不提供加速下载。是否打开官方下载页手动下载？`,
        buttons: ['打开官方下载页', '以后再说'],
        defaultId: 0,
        cancelId: 1
      });
      if (r.response === 0) shell.openExternal(RELEASES_PAGE);
      return;
    }

    const r = await dialog.showMessageBox(win, {
      type: 'info',
      title: '发现新版本',
      message: `发现新版本 v${res.version}（当前 v${res.current}）`,
      detail: '安装包将通过国内加速镜像下载，并以 GitHub 官方 SHA256 校验，防止传输被篡改，校验通过后才会安装。',
      buttons: ['立即下载并校验（推荐）', '打开下载页', '以后再说'],
      defaultId: 0,
      cancelId: 2
    });
    if (r.response === 0) {
      await performVerifiedDownload(asset);
    } else if (r.response === 1) {
      shell.openExternal(RELEASES_PAGE);
    }
  } finally {
    updatePrompting = false;
  }
}

/**
 * 启动后静默检查：发现新版才弹窗，失败静默（设置页可手动重查）
 */
async function checkAndNotifyUpdate() {
  const res = await checkGitHubRelease();
  if (res.ok && res.status === 'available') await promptUpdate(res);
}

ipcMain.handle('app:check-update', async () => {
  if (!app.isPackaged) {
    return { ok: false, message: '开发模式下不支持检查更新，请使用安装版验证' };
  }
  const res = await checkGitHubRelease();
  // 发现新版时主进程直接弹原生下载指引窗（含校验下载流程），页面无需再 confirm
  if (res.ok && res.status === 'available') promptUpdate(res);
  return res;
});

// 下载进度窗口的按钮事件（窗口为内联页面，事件固定）
ipcMain.on('update-dl-cancel', () => {
  if (downloadAbort) downloadAbort.abort();
});
ipcMain.on('update-dl-open-page', () => shell.openExternal(RELEASES_PAGE));
ipcMain.on('update-dl-close', () => {
  if (progressWin && !progressWin.isDestroyed()) progressWin.close();
});

// 设置页“关于”显示的版本号：跟随 package.json version，无需手动改页面
ipcMain.handle('app:get-version', () => app.getVersion());

// --- 核心修复 1：单例锁 (避免多进程运行) ---
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // 如果已经有一个实例，则直接自杀
  app.quit();
} else {
  // 当第二个实例尝试启动时，强行聚焦主窗口
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // --- 核心修复 2：单例窗口模式 (封装创建逻辑) ---
  function createWindow() {
    // 如果窗口已经存在，则直接聚焦并返回，杜绝双开
    if (mainWindow !== null) {
      mainWindow.focus();
      return;
    }

    mainWindow = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      frame: true,
      titleBarStyle: 'hiddenInset',
      icon: path.join(__dirname, 'assets/icons/icon.png'),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false
      },
      backgroundColor: '#0f111a'
    });

    // 窗口关闭时显式置空引用，让 activate 生命周期判断更精准
    mainWindow.on('closed', () => {
      mainWindow = null;
    });

    // 关于面板（版本号跟随应用实际版本，不再写死）
    app.setAboutPanelOptions({
      applicationName: 'DevKit',
      applicationVersion: app.getVersion(),
      copyright: 'Copyright © 2026 phpxcn',
      version: app.getVersion(),
      credits: '一个杂七杂八的工具包',
      authors: ['phpxcn'],
      website: 'https://gitee.com/phpxcn/devkit',
      iconPath: path.join(__dirname, 'assets/icons/icon.icns')
    });

    mainWindow.loadFile('index.html');
    
    // 窗口加载后，如果是生产环境，静默检查更新（发现新版弹窗引导前往 GitHub 下载）
    if (app.isPackaged) {
      checkAndNotifyUpdate();
    }
  }

  // --- 统一生命周期管理 ---
  app.whenReady().then(() => {
    createWindow();
    createMenu();

    app.on('activate', () => {
      // 在 macOS 上点击 Dock 图标时重新激活逻辑
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

// --- IPC 通信句柄 (保持原有逻辑) ---
ipcMain.handle('write-clipboard', async (event, text) => {
  clipboard.writeText(text);
  return true;
});

ipcMain.handle('read-clipboard', async () => {
  return clipboard.readText();
});

ipcMain.handle('show-open-dialog', async (event, options) => {
  return await dialog.showOpenDialog(mainWindow, options);
});

ipcMain.handle('show-save-dialog', async (event, options) => {
  return await dialog.showSaveDialog(mainWindow, options);
});

ipcMain.on('open-external', (event, url) => {
  shell.openExternal(url);
});

// --- Markdown 转 PDF ---
// 通过隐藏 BrowserWindow 渲染 HTML 后调用原生 printToPDF, 完美支持中文与完整 CSS
ipcMain.handle('md-to-pdf', async (event, htmlContent, options) => {
  const printOptions = Object.assign({
    pageSize: 'A4',
    printBackground: true,
    margins: { marginType: 'custom', top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 }
  }, options || {});

  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });

  let tmpHtmlPath = null;
  try {
    // 写临时 HTML 文件再 loadFile：data URL 有 2MB 上限，含内嵌图片的 HTML 会超限导致 ERR_INVALID_URL
    tmpHtmlPath = path.join(app.getPath('temp'), `devkit-print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`);
    fs.writeFileSync(tmpHtmlPath, htmlContent, 'utf8');
    await pdfWindow.loadFile(tmpHtmlPath);
    // loadFile 在页面加载完成后 resolve; printToPDF 会等待渲染就绪
    const pdfData = await pdfWindow.webContents.printToPDF(printOptions);
    return pdfData;
  } finally {
    pdfWindow.destroy();
    if (tmpHtmlPath) { try { fs.unlinkSync(tmpHtmlPath); } catch (_) {} }
  }
});

// --- PDF 工具箱: 探测 LibreOffice 可执行路径 ---
// 缓存探测结果避免重复调用 which/where
let libreofficePathCache = undefined; // undefined=未探测, string=路径, null=不存在
function detectLibreOfficePath() {
  if (libreofficePathCache !== undefined) return libreofficePathCache;

  // macOS 额外检查固定安装路径
  if (process.platform === 'darwin') {
    const macPath = '/Applications/LibreOffice.app/Contents/MacOS/soffice';
    if (fs.existsSync(macPath)) {
      libreofficePathCache = macPath;
      return libreofficePathCache;
    }
  }

  // 通过 which(mac/linux) 或 where(win) 探测 PATH 中的命令
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const names = process.platform === 'win32'
    ? ['soffice.exe', 'libreoffice.exe']
    : ['libreoffice', 'soffice'];
  for (const name of names) {
    const r = spawnSync(cmd, [name], { encoding: 'utf8' });
    if (r.status === 0) {
      const out = (r.stdout || '').trim().split(/\r?\n/)[0];
      if (out) {
        libreofficePathCache = out;
        return libreofficePathCache;
      }
    }
  }

  libreofficePathCache = null;
  return libreofficePathCache;
}

ipcMain.handle('pdf-detect-libreoffice', async () => {
  return detectLibreOfficePath();
});

// --- PDF 工具箱: Office 文件转 PDF (调用 LibreOffice headless) ---
ipcMain.handle('office-to-pdf', async (event, filePath) => {
  const sofficePath = detectLibreOfficePath();
  if (!sofficePath) {
    return { ok: false, error: '未检测到 LibreOffice，无法转换 Office 文件。请安装 LibreOffice：https://www.libreoffice.org/download/' };
  }

  const tmpDir = app.getPath('temp');
  // -env:UserInstallation 指定独立配置目录, 避免与已运行的 LibreOffice 单实例锁冲突
  const profileDir = path.join(tmpDir, 'lo-profile-' + Date.now());
  const args = [
    '--headless',
    '-env:UserInstallation=file://' + profileDir,
    '--convert-to', 'pdf',
    '--outdir', tmpDir,
    filePath
  ];

  return new Promise((resolve) => {
    const child = spawn(sofficePath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    child.on('close', () => {
      const outPath = path.join(tmpDir, path.basename(filePath, path.extname(filePath)) + '.pdf');
      if (fs.existsSync(outPath)) {
        resolve({ ok: true, outPath });
      } else {
        resolve({ ok: false, error: '转换失败，未生成 PDF' + (stderr.trim() ? '（' + stderr.trim() + '）' : '') });
      }
    });

    child.on('error', (err) => {
      resolve({ ok: false, error: '调用 LibreOffice 失败：' + err.message });
    });
  });
});

// --- PDF 工具箱: 通过隐藏窗口解密 PDF (复用 Chromium 原生密码框 + printToPDF) ---
ipcMain.handle('pdf-decrypt-via-window', async (event, filePath) => {
  const pdfWindow = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });

  try {
    // file:// 协议加载本地 PDF; 加密 PDF 会触发 Chromium 原生密码输入框, 用户输入后页面加载完成
    await pdfWindow.loadURL(url.pathToFileURL(filePath).href);
    // printToPDF 输出无密码的 PDF 字节
    const pdfData = await pdfWindow.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    return Buffer.from(pdfData);
  } catch (e) {
    throw new Error('用户取消或密码错误');
  } finally {
    pdfWindow.destroy();
  }
});

// --- 系统菜单 (保持原有逻辑) ---
function createMenu() {
  const template = [
    ...(process.platform === 'darwin' ? [{
      label: 'DevKit',
      submenu: [
        { label: '关于 DevKit', role: 'about' },
        { type: 'separator' },
        { 
          label: '偏好设置...', 
          accelerator: 'CmdOrCtrl+,', 
          click: () => { if(mainWindow) mainWindow.webContents.send('open-settings'); } 
        },
        { type: 'separator' },
        { label: '服务', role: 'services' },
        { type: 'separator' },
        { label: '隐藏', role: 'hide' },
        { label: '显示全部', role: 'unhide' },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    }] : []),
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        ...(app.isPackaged ? [] : [{ label: '开发者工具', role: 'toggleDevTools' }]),
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏模式', role: 'togglefullscreen' }
      ]
    },
    {
        label: '帮助',
        submenu: [
          {
            label: '访问代码仓库 (Gitee)',
            click: async () => {
              await shell.openExternal('https://gitee.com/phpxcn/devkit');
            }
          }
        ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

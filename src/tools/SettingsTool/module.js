/**
 * 设置：皮肤 / 字体 / 侧栏 / 环境检测 / 本地偏好 / 关于
 */
import { check } from '@tauri-apps/plugin-updater';
import { SKINS, applySkin, getSkin } from '../../skin.js';

const AUTO_UPDATE_KEY = 'devkit-auto-update';
const FONTS = {
  system:
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif",
  mono:
    "ui-monospace, SFMono-Regular, 'SF Mono', 'JetBrains Mono', Menlo, 'PingFang SC', monospace",
  serif: "'Songti SC', 'Source Han Serif SC', Georgia, 'Times New Roman', serif",
  rounded: "'SF Pro Rounded', 'Yuanti SC', 'Hiragino Sans GB', -apple-system, sans-serif"
};

const REPOS = {
  github: 'https://github.com/phpxcn/devkit/releases',
  gitee: 'https://gitee.com/phpxcn/devkit/releases'
};

/** 更新：只在用户点按钮（或启动时开关打开）那一刻联网，包体经签名校验后才安装 */
function initUpdater(appVersion) {
  const btn = document.getElementById('settings-update-btn');
  const status = document.getElementById('settings-update-status');
  const autoToggle = document.getElementById('settings-auto-update');
  if (!btn || !status || !autoToggle) return;

  const baseHint = status.textContent;
  let pending = null; // 已发现但还没装的版本
  let state = 'idle'; // idle | checking | downloading | installed

  const say = (text) => {
    status.textContent = text;
  };
  const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
  const brief = (err) => {
    const text = String(err?.message || err || '未知错误').replace(/\s+/g, ' ');
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  };

  async function install(update) {
    state = 'downloading';
    btn.disabled = true;
    let total = 0;
    let got = 0;
    say('开始下载更新包…');
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data?.contentLength || 0;
          btn.textContent = '下载中 0%';
          say(total ? `正在下载 ${mb(total)} 的更新包` : '正在下载更新包');
        } else if (event.event === 'Progress') {
          got += event.data?.chunkLength || 0;
          const pct = total ? Math.min(100, Math.round((got / total) * 100)) : null;
          btn.textContent = pct === null ? '下载中…' : `下载中 ${pct}%`;
          if (pct !== null) say(`正在下载 ${pct}%（${mb(got)} / ${mb(total)}）`);
        } else if (event.event === 'Finished') {
          say('下载完成，正在安装…');
        }
      });
      state = 'installed';
      btn.textContent = '已安装';
      say(`已更新到 v${update.version}，退出并重新打开应用生效`);
    } catch (err) {
      console.error('[settings] 下载更新失败', err);
      state = 'idle';
      btn.disabled = false;
      btn.textContent = '重试下载';
      say(`下载或安装失败：${brief(err)}`);
    }
  }

  async function runCheck(silent) {
    if (state !== 'idle') return;
    state = 'checking';
    btn.disabled = true;
    if (!silent) {
      btn.textContent = '检查中…';
      say('正在检查新版本…');
    }
    try {
      const update = await check({ timeout: 15000 });
      if (!update) {
        state = 'idle';
        btn.disabled = false;
        btn.textContent = '已是最新';
        say(`当前 v${appVersion} 已是最新版本`);
        return;
      }
      pending = update;
      state = 'idle';
      btn.disabled = false;
      btn.textContent = `下载并安装 v${update.version}`;
      const notes = String(update.body || '').replace(/\s+/g, ' ').trim();
      say(notes ? `发现 v${update.version}：${notes.slice(0, 80)}` : `发现新版本 v${update.version}（当前 v${appVersion}）`);
    } catch (err) {
      console.error('[settings] 检查更新失败', err);
      state = 'idle';
      btn.disabled = false;
      btn.textContent = silent ? '检查更新' : '重试检查';
      // 启动时的静默检查失败就什么都不说，别打扰
      if (!silent) say(`检查失败：${brief(err)}，可到 GitHub 发布页手动下载`);
      else say(baseHint);
    }
  }

  btn.addEventListener('click', () => {
    if (state === 'downloading' || state === 'checking') return;
    if (pending) return install(pending);
    runCheck(false);
  });

  const stored = localStorage.getItem(AUTO_UPDATE_KEY);
  autoToggle.checked = stored !== 'off';
  autoToggle.addEventListener('change', () => {
    localStorage.setItem(AUTO_UPDATE_KEY, autoToggle.checked ? 'on' : 'off');
  });

  if (autoToggle.checked) {
    setTimeout(() => {
      if (state === 'idle' && !pending) runCheck(true);
    }, 2500);
  }
}

/** 皮肤按钮由 SKINS 生成，配色和底栏菜单、实际变量三处共用一份数据 */
function renderSkinPicker() {
  const host = document.getElementById('skin-picker');
  if (!host) return;
  host.innerHTML = '';
  SKINS.forEach((skin) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'skin-swatch';
    btn.dataset.skin = skin.id;
    btn.title = skin.name;
    btn.setAttribute('aria-pressed', 'false');

    const chip = document.createElement('span');
    chip.className = 'skin-chip';
    chip.dataset.skin = skin.id;

    const name = document.createElement('span');
    name.className = 'skin-name';
    name.textContent = skin.name;

    btn.append(chip, name);
    btn.addEventListener('click', () => applySkin(skin.id));
    host.appendChild(btn);
  });
}

export default {
  init() {
    const currentFont = localStorage.getItem('devkit-font') || 'system';
    const foldSidebar = localStorage.getItem('devkit-sidebar-collapsed') === 'true';

    /* 皮肤：渲染按钮后由 skin.js 统一切换，这里只负责让当前项高亮 */
    renderSkinPicker();
    document.querySelectorAll('#skin-picker .skin-swatch').forEach((btn) => {
      const selected = btn.dataset.skin === getSkin();
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });

    /* 字体 */
    const fontSel = document.getElementById('settings-font');
    fontSel.value = currentFont;
    fontSel.addEventListener('change', () => {
      const key = fontSel.value;
      localStorage.setItem('devkit-font', key);
      if (FONTS[key]) document.documentElement.style.setProperty('--font-family', FONTS[key]);
    });

    /* 侧栏折叠 */
    const foldToggle = document.getElementById('settings-fold-sidebar');
    foldToggle.checked = foldSidebar;
    foldToggle.addEventListener('change', () => {
      localStorage.setItem('devkit-sidebar-collapsed', String(foldToggle.checked));
      const sidebar = document.getElementById('sidebar');
      const toggleBtn = document.getElementById('sidebar-toggle');
      if (sidebar) {
        sidebar.classList.toggle('collapsed', foldToggle.checked);
        if (toggleBtn) toggleBtn.classList.toggle('is-collapsed', foldToggle.checked);
      }
    });

    /* LibreOffice 检测 */
    const loState = document.getElementById('settings-lo-state');
    async function detect() {
      loState.textContent = '检测中…';
      try {
        const path = await window.devkit.detectLibreOffice();
        loState.textContent = path || '未安装';
        loState.style.color = path ? 'var(--success)' : 'var(--danger)';
      } catch (err) {
        loState.textContent = `检测失败：${err.message || err}`;
        loState.style.color = 'var(--danger)';
      }
    }
    detect();
    document.getElementById('settings-detect-lo').addEventListener('click', detect);

    /* 恢复默认 */
    document.getElementById('settings-reset').addEventListener('click', () => {
      localStorage.removeItem('devkit-font');
      localStorage.removeItem('devkit-sidebar-collapsed');
      document.documentElement.style.removeProperty('--font-family');
      fontSel.value = 'system';
      foldToggle.checked = false;
      applySkin('default');
    });

    /* 关于 */
    window.devkit
      .getVersion()
      .then((v) => {
        document.getElementById('settings-version').textContent = `v${v}`;
        initUpdater(v);
      })
      .catch(() => {
        document.getElementById('settings-version').textContent = 'v—';
      });

    /* 仓库链接：打不开时别静默失败，把地址摆出来并复制到剪贴板 */
    const repoDesc = document.getElementById('settings-repo-desc');
    const repoHint = repoDesc.textContent;
    let repoHintTimer = null;
    document.querySelectorAll('[data-repo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const url = REPOS[btn.dataset.repo];
        try {
          await window.devkit.openExternal(url);
        } catch (err) {
          console.error('[settings] 打开仓库链接失败', err);
          await window.copyToClipboard(url);
          clearTimeout(repoHintTimer);
          repoDesc.textContent = `打不开浏览器，链接已复制：${url}`;
          repoHintTimer = setTimeout(() => {
            repoDesc.textContent = repoHint;
          }, 4000);
        }
      });
    });
  }
};
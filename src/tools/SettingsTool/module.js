/**
 * 设置：皮肤 / 字体 / 侧栏 / 环境检测 / 本地偏好 / 关于
 */
import { SKINS, applySkin, getSkin } from '../../skin.js';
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
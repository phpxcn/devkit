/**
 * 设置：皮肤 / 字体 / 侧栏 / 环境检测 / 本地偏好 / 关于
 */
const FONTS = {
  system:
    "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif",
  mono:
    "ui-monospace, SFMono-Regular, 'SF Mono', 'JetBrains Mono', Menlo, 'PingFang SC', monospace",
  serif: "'Songti SC', 'Source Han Serif SC', Georgia, 'Times New Roman', serif",
  rounded: "'SF Pro Rounded', 'Yuanti SC', 'Hiragino Sans GB', -apple-system, sans-serif"
};

const RELEASES_URL = 'https://github.com/phpxcn/devkit/releases';

function applySkin(skin) {
  const root = document.documentElement;
  ['light', 'green', 'sepia'].forEach((k) => root.classList.remove(`skin-${k}`));
  if (skin && skin !== 'default') root.classList.add(`skin-${skin}`);
  localStorage.setItem('devkit-skin', skin || 'default');
  document.querySelectorAll('.skin-swatch').forEach((el) => {
    el.classList.toggle('active', el.dataset.skin === (skin || 'default'));
  });
}

export default {
  init() {
    const currentSkin = localStorage.getItem('devkit-skin') || 'default';
    const currentFont = localStorage.getItem('devkit-font') || 'system';
    const foldSidebar = localStorage.getItem('devkit-sidebar-collapsed') === 'true';

    /* 皮肤 */
    document.querySelectorAll('.skin-swatch').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.skin === currentSkin);
      btn.addEventListener('click', () => applySkin(btn.dataset.skin));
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

    document.getElementById('settings-releases').addEventListener('click', () => {
      window.devkit.openExternal(RELEASES_URL).catch(() => {});
    });
  }
};
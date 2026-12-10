/**
 * 开发者工具箱 - Tauri 版模块加载器
 * 与旧版差异：视图/样式用 Vite 的 ?raw 一次性打包，模块按需动态 import。
 */
import './bridge.js'; // 注入 window.devkit / window.devkit

// ---- 工具注册表：键为导航 data-page，值为工具目录名 ----
const TOOL_MAP = {
  'json-tool': { dir: 'JsonTool', name: 'JSON 格式化', desc: '格式化、校验并折叠浏览 JSON' },
  'json-diff-tool': { dir: 'JsonDiffTool', name: 'JSON 对比', desc: '对比两份 JSON 的差异' },
  'text-diff-tool': { dir: 'TextDiffTool', name: '文本对比', desc: '逐行比对两段文本' },
  'password-tool': { dir: 'PasswordTool', name: '密码生成器', desc: '生成强度可控的随机密码' },
  'crypto-tool': { dir: 'CryptoTool', name: '加解密工具', desc: 'AES / DES / Base64 / 哈希' },
  'table-tool': { dir: 'TableTool', name: '表格转换', desc: 'CSV、Excel、Markdown 互转' },
  'timestamp-tool': { dir: 'TimestampTool', name: '时间戳转换', desc: '时间戳与日期双向转换' },
  'jwt-tool': { dir: 'JwtTool', name: 'JWT 解析', desc: '解析 JWT 的头部与载荷' },
  'regex-tool': { dir: 'RegexTool', name: '正则测试', desc: '正则测试与常用表达式' },
  'numeric-tool': { dir: 'NumericTool', name: '数字工具', desc: 'UUID 生成 · 进制转换' },
  'frontend-tool': { dir: 'FrontendTool', name: '前端小工具集', desc: 'URL、编码、颜色等前端小工具' },
  'cron-tool': { dir: 'CronTool', name: 'Cron 表达式解析', desc: '解析 Cron 并预览执行时间' },
  'markdown-pdf-tool': { dir: 'MarkdownPdfTool', name: 'Markdown 转 PDF', desc: 'Markdown 预览与导出 PDF' },
  'pdf-toolbox': { dir: 'PdfToolbox', name: 'PDF 工具箱', desc: '合并、拆分、加密、格式转换' },
  'settings-tool': { dir: 'SettingsTool', name: '系统设置', desc: '外观、更新与关于' }
};

// 视图与样式：构建期收集，运行时零 IO
const views = import.meta.glob('./tools/*/view.html', { query: '?raw', import: 'default', eager: true });
const styles = import.meta.glob('./tools/*/style.css', { query: '?raw', import: 'default', eager: true });
// 逻辑：按需加载，未用到的工具不会进首屏
const modules = import.meta.glob('./tools/*/module.js');

// --- 侧边栏展开/收起 ---
(function initSidebarToggle() {
  const sidebar = document.getElementById('sidebar');
  const toggleBtn = document.getElementById('sidebar-toggle');
  if (!sidebar || !toggleBtn) return;

  function applyCollapsedState(collapsed) {
    const label = collapsed
      ? toggleBtn.dataset.labelClose || '展开侧栏'
      : toggleBtn.dataset.labelOpen || '收起侧栏';
    toggleBtn.setAttribute('title', label);
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.classList.toggle('is-collapsed', collapsed);
  }

  const savedState = localStorage.getItem('devkit-sidebar-collapsed');
  const isCollapsed = savedState !== null ? savedState === 'true' : false;
  if (isCollapsed) sidebar.classList.add('collapsed');
  applyCollapsedState(isCollapsed);

  toggleBtn.addEventListener('click', () => {
    const nowCollapsed = sidebar.classList.toggle('collapsed');
    localStorage.setItem('devkit-sidebar-collapsed', nowCollapsed);
    applyCollapsedState(nowCollapsed);
  });
})();

// --- 收起态悬浮提示 ---
(function initCollapsedTooltips() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;

  let tip = null;
  function ensureTip() {
    if (!tip) {
      tip = document.createElement('div');
      tip.className = 'sidebar-tooltip';
      document.body.appendChild(tip);
    }
    return tip;
  }
  function labelOf(item) {
    const span = item.querySelector('span:not(.nav-icon)');
    return (span ? span.textContent : '').trim();
  }
  function show(item) {
    if (!sidebar.classList.contains('collapsed')) return;
    const t = ensureTip();
    t.textContent = labelOf(item);
    const r = item.getBoundingClientRect();
    t.style.top = `${r.top + r.height / 2}px`;
    t.style.left = `${r.right + 10}px`;
    t.classList.add('visible');
  }
  function hide() {
    if (tip) tip.classList.remove('visible');
  }
  sidebar.querySelectorAll('.nav-item').forEach((item) => {
    item.addEventListener('mouseenter', () => show(item));
    item.addEventListener('mouseleave', hide);
  });
  sidebar.addEventListener('mouseleave', hide);
})();

const activeContent = document.getElementById('active-tool-content');
const pageTitleElem = document.getElementById('page-title');
const pageSubElem = document.getElementById('page-sub');
const navItems = document.querySelectorAll('.nav-item, #settings-entry');

let styleTag = document.getElementById('dynamic-tool-style');
if (!styleTag) {
  styleTag = document.createElement('style');
  styleTag.id = 'dynamic-tool-style';
  document.head.appendChild(styleTag);
}

let currentCleanup = null;
let loadToken = 0;

function renderPlaceholder(title) {
  activeContent.innerHTML = `
    <div class="placeholder">
      <div class="placeholder-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 8v8M8 12h8"/><circle cx="12" cy="12" r="9"/>
        </svg>
      </div>
      <h3>${title} 加载失败</h3>
      <p>工具资源缺失或打包不完整，建议重新安装；问题持续存在可以到发布页反馈。</p>
    </div>`;
}

async function loadTool(toolId) {
  const meta = TOOL_MAP[toolId];
  if (!meta) return;

  const token = ++loadToken;
  const { dir, name } = meta;

  // 卸载上一个工具的资源
  if (typeof currentCleanup === 'function') {
    try { currentCleanup(); } catch (e) { console.warn('[loader] 卸载失败', e); }
    currentCleanup = null;
  }

  pageTitleElem.textContent = name;
  if (pageSubElem) pageSubElem.textContent = meta.desc || '';
  navItems.forEach((ni) => ni.classList.toggle('active', ni.dataset.page === toolId));

  const viewKey = `./tools/${dir}/view.html`;
  const styleKey = `./tools/${dir}/style.css`;
  const moduleKey = `./tools/${dir}/module.js`;

  if (!views[viewKey] || !modules[moduleKey]) {
    renderPlaceholder(name);
    return;
  }

  activeContent.innerHTML = views[viewKey];
  styleTag.textContent = styles[styleKey] || '';
  activeContent.scrollTop = 0;

  try {
    const mod = await modules[moduleKey]();
    if (token !== loadToken) return; // 用户已经切走
    const instance = mod.default || mod;
    if (instance && typeof instance.init === 'function') {
      const cleanup = instance.init();
      if (typeof cleanup === 'function') currentCleanup = cleanup;
    }
    if (typeof window.onToolUnload === 'function') {
      const legacy = window.onToolUnload;
      currentCleanup = () => {
        legacy();
        window.onToolUnload = null;
      };
    }
  } catch (e) {
    console.error(`[loader] 加载 ${toolId} 失败`, e);
    activeContent.innerHTML = `<div class="empty-state" style="color:var(--danger)">加载模组失败: ${e.message}</div>`;
  }
}

navItems.forEach((item) => item.addEventListener('click', () => loadTool(item.dataset.page)));

// 首屏优先落到已迁移的工具，避免开局就是占位页
const preferred = document.querySelector('.nav-item.active')?.dataset.page;
const firstPorted = Object.keys(TOOL_MAP).find(
  (id) => views[`./tools/${TOOL_MAP[id].dir}/view.html`] && modules[`./tools/${TOOL_MAP[id].dir}/module.js`]
);
// --- 主题切换：浅色 / 深色 ---
(function initThemeToggle() {
  const btn = document.getElementById('theme-toggle');
  const label = document.getElementById('theme-label');
  if (!btn) return;
  const apply = (skin) => {
    document.documentElement.classList.remove('skin-light');
    if (skin === 'light') document.documentElement.classList.add('skin-light');
    if (label) label.textContent = skin === 'light' ? '深色主题' : '浅色主题';
  };
  const saved = localStorage.getItem('devkit-skin') || 'default';
  apply(saved);
  btn.addEventListener('click', () => {
    const next = (localStorage.getItem('devkit-skin') === 'light') ? 'default' : 'light';
    localStorage.setItem('devkit-skin', next);
    apply(next);
  });
})();

const initialPage = (preferred && views[`./tools/${TOOL_MAP[preferred]?.dir}/view.html`]) ? preferred : firstPorted;
if (initialPage) loadTool(initialPage);

console.log('[DevKit] Tauri loader ready.');
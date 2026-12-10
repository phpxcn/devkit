/**
 * Markdown 转 PDF：marked 渲染给预览用；导出 PDF 走 Rust 侧的 Typst 引擎，纯本地、不依赖外部软件。
 * 想自己排版也可以导出 HTML，在浏览器里 ⌘P 存成 PDF。
 */
import { marked } from 'marked';
import { bindDropZone } from '../../dropzone.js';

marked.setOptions({ gfm: true, breaks: true });

const THEMES = {
  light: {
    bg: '#ffffff',
    fg: '#1f2328',
    border: '#d0d7de',
    codeBg: '#f6f8fa',
    quote: '#57606a',
    link: '#0969da',
    tableHead: '#f6f8fa'
  },
  sepia: {
    bg: '#f8f1e3',
    fg: '#3c3326',
    border: '#d9c9a8',
    codeBg: '#efe6d0',
    quote: '#6b5d45',
    link: '#8a5a2b',
    tableHead: '#efe6d0'
  },
  dark: {
    bg: '#0d1117',
    fg: '#c9d1d9',
    border: '#30363d',
    codeBg: '#161b22',
    quote: '#8b949e',
    link: '#58a6ff',
    tableHead: '#161b22'
  }
};

function markdownCss(theme, scope = '') {
  const c = THEMES[theme] || THEMES.light;
  const p = scope ? `${scope} ` : '';
  return `
${p}{ background: ${c.bg}; color: ${c.fg}; line-height: 1.75; font-size: 14px;
  font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
  word-wrap: break-word; }
${p}h1, ${p}h2, ${p}h3, ${p}h4, ${p}h5, ${p}h6 { color: ${c.fg}; margin: 22px 0 14px; font-weight: 600; line-height: 1.3; }
${p}h1 { font-size: 1.9em; padding-bottom: .3em; border-bottom: 1px solid ${c.border}; }
${p}h2 { font-size: 1.45em; padding-bottom: .3em; border-bottom: 1px solid ${c.border}; }
${p}h3 { font-size: 1.2em; }
${p}p { margin: 0 0 14px; }
${p}a { color: ${c.link}; text-decoration: none; }
${p}img { max-width: 100%; height: auto; }
${p}blockquote { margin: 0 0 14px; padding: 0 1em; color: ${c.quote}; border-left: 3px solid ${c.border}; }
${p}ul, ${p}ol { padding-left: 1.8em; margin: 0 0 14px; }
${p}li + ${p}li { margin-top: .25em; }
${p}code { font-family: 'SF Mono', Menlo, Consolas, monospace; background: ${c.codeBg}; padding: .18em .4em; border-radius: 5px; font-size: 88%; }
${p}pre { background: ${c.codeBg}; padding: 14px 16px; border-radius: 8px; overflow: auto; margin: 0 0 14px; }
${p}pre code { background: transparent; padding: 0; }
${p}table { border-collapse: collapse; width: 100%; margin: 0 0 14px; }
${p}th, ${p}td { border: 1px solid ${c.border}; padding: 6px 12px; text-align: left; }
${p}th { background: ${c.tableHead}; font-weight: 600; }
${p}hr { border: 0; border-top: 1px solid ${c.border}; margin: 22px 0; }
`;
}

export default {
  init() {
    const input = document.getElementById('md-pdf-input');
    const preview = document.getElementById('md-pdf-preview');
    const stats = document.getElementById('md-pdf-stats');
    const status = document.getElementById('md-pdf-status');
    const pageSizeSel = document.getElementById('md-pdf-pagesize');
    const themeSel = document.getElementById('md-pdf-theme');
    const btnConvert = document.getElementById('md-pdf-convert');
    const btnHtml = document.getElementById('md-pdf-export-html');

    const styleEl = document.createElement('style');
    styleEl.id = 'md-pdf-preview-style';
    document.head.appendChild(styleEl);

    function setStatus(msg, kind = '') {
      status.textContent = msg;
      status.className = `md-pdf-status${kind ? ` is-${kind}` : ''}`;
    }

    function applyPreviewTheme() {
      styleEl.textContent = markdownCss(themeSel.value, '.md-paper');
    }

    function updateStats() {
      const val = input.value;
      const lines = val ? val.split('\n').length : 0;
      stats.textContent = `${lines} 行 / ${val.length} 字符`;
    }

    function renderPreview() {
      const md = input.value;
      if (!md.trim()) {
        preview.innerHTML = '<div class="empty-state">输入 Markdown 后在此预览</div>';
        return;
      }
      try {
        preview.innerHTML = `<article class="md-paper">${marked.parse(md)}</article>`;
      } catch (err) {
        preview.innerHTML = `<div style="color:var(--danger)">解析失败：${err.message}</div>`;
      }
    }

    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        renderPreview();
        updateStats();
      }, 220);
    });

    themeSel.addEventListener('change', applyPreviewTheme);

    function buildFullHtml() {
      const body = marked.parse(input.value);
      return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
${markdownCss(themeSel.value)}
body { padding: 0; margin: 0; }
</style></head><body>${body}</body></html>`;
    }

    document.getElementById('md-pdf-import').addEventListener('click', async () => {
      const res = await window.devkit.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: 'Markdown', extensions: ['md', 'markdown', 'txt'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (!res || res.canceled) return;
      try {
        const text = await window.devkit.readTextFile(res.filePaths[0]);
        input.value = text;
        renderPreview();
        updateStats();
        setStatus(`已载入 ${res.filePaths[0].split('/').pop()}`, 'ok');
      } catch (err) {
        setStatus(`读取失败：${err.message || err}`, 'error');
      }
    });

    document.getElementById('md-pdf-clear').addEventListener('click', () => {
      input.value = '';
      renderPreview();
      updateStats();
      setStatus('已清空');
    });

    btnHtml.addEventListener('click', async () => {
      if (!input.value.trim()) return setStatus('先写点内容', 'error');
      const res = await window.devkit.showSaveDialog({
        defaultPath: 'markdown-export.html',
        filters: [{ name: 'HTML', extensions: ['html'] }]
      });
      if (!res || res.canceled) return;
      try {
        await window.devkit.writeTextFile(res.filePath, buildFullHtml());
        setStatus(`已导出 ${res.filePath.split('/').pop()}`, 'ok');
      } catch (err) {
        setStatus(`导出失败：${err.message || err}`, 'error');
      }
    });

    btnConvert.addEventListener('click', async () => {
      if (!input.value.trim()) return setStatus('先写点内容', 'error');
      const original = btnConvert.textContent;
      btnConvert.disabled = true;
      btnConvert.textContent = '生成中…';
      setStatus('正在生成 PDF…');

      try {
        const res = await window.devkit.showSaveDialog({
          defaultPath: 'markdown-export.pdf',
          filters: [{ name: 'PDF', extensions: ['pdf'] }]
        });
        if (!res || res.canceled) {
          setStatus('已取消');
          return;
        }

        const produced = await window.devkit.mdToPdf(input.value, pageSizeSel.value);
        await window.devkit.copyFile(produced, res.filePath);
        setStatus(`已导出 ${res.filePath.split('/').pop()}`, 'ok');
      } catch (err) {
        const msg = String(err.message || err);
        setStatus(`生成失败：${msg}`, 'error');
      } finally {
        btnConvert.disabled = false;
        btnConvert.textContent = original;
      }
    });

    // 拖入 .md / .txt 直接载入
    const dropTarget = document.querySelector('#md-pdf-input').closest('.md-pdf-card');
    let unbindDrop = () => {};
    bindDropZone({
      zone: dropTarget,
      onFiles: async (paths) => {
        const path = paths.find((p) => /\.(md|markdown|txt)$/i.test(p)) || paths[0];
        try {
          const text = await window.devkit.readTextFile(path);
          input.value = text;
          renderPreview();
          updateStats();
          setStatus(`已载入 ${path.split(/[\\/]/).pop()}`, 'ok');
        } catch (err) {
          setStatus(`读取失败：${err.message || err}`, 'error');
        }
      }
    }).then((fn) => {
      unbindDrop = fn;
    });

    applyPreviewTheme();
    renderPreview();
    updateStats();

    return () => {
      unbindDrop();
      clearTimeout(timer);
      if (styleEl.parentNode) styleEl.parentNode.removeChild(styleEl);
    };
  }
};
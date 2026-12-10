/**
 * JSON 格式化：CodeMirror 编辑器 + 格式化 / 压缩 / 转义 / 查找替换
 * CodeMirror 与 jsonlint 放在 public/libs 下，首次进入工具时才注入，不影响首屏。
 */
import JSON5 from 'json5';

const ASSETS = {
  css: '/libs/json/codemirror.css',
  cm: '/libs/json/codemirror.js',
  lint: '/libs/json/jsonlint.js'
};

let depsPromise = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`加载失败：${src}`));
    document.head.appendChild(s);
  });
}

function loadStyle(href) {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

function loadDeps() {
  if (depsPromise) return depsPromise;
  depsPromise = (async () => {
    if (!document.querySelector(`link[href="${ASSETS.css}"]`)) loadStyle(ASSETS.css);
    if (!window.jsonlint) await loadScript(ASSETS.lint);
    if (!window.CodeMirror) await loadScript(ASSETS.cm);
  })();
  return depsPromise;
}

/** 解析：先走原生 JSON，失败再试 JSON5 容错（超大文本不做容错，避免卡死） */
function parseLoose(text) {
  try {
    return JSON.parse(text);
  } catch (err) {
    if (text.length > 100 * 1024) {
      throw new Error(`无效的 JSON（超过 100KB 不再自动容错）：${err.message}`);
    }
    try {
      return JSON5.parse(text);
    } catch {
      throw new Error(`无效的 JSON：${err.message}`);
    }
  }
}

function utf8ByteLength(str) {
  let n = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export default {
  async init() {
    await loadDeps();

    const jsonInput = document.getElementById('json-input');
    const statusBadge = document.getElementById('json-validate-badge');
    const statusInfo = document.getElementById('json-info-text');
    const sizeInfo = document.getElementById('json-size-info');

    const btnFormat = document.getElementById('btn-format');
    const btnOpenFile = document.getElementById('btn-open-file');
    const btnCompress = document.getElementById('btn-compress');
    const btnEscape = document.getElementById('btn-escape');
    const btnUnescape = document.getElementById('btn-unescape');
    const btnUnicodeCn = document.getElementById('btn-unicode-cn');
    const btnCnUnicode = document.getElementById('btn-cn-unicode');
    const btnClear = document.getElementById('btn-clear-json');
    const btnCopy = document.getElementById('btn-copy-json');

    const searchInput = document.getElementById('json-search-input');
    const replaceInput = document.getElementById('json-replace-input');
    const searchCount = document.getElementById('search-count');
    const btnFindPrev = document.getElementById('btn-find-prev');
    const btnFindNext = document.getElementById('btn-find-next');
    const btnToggleReplace = document.getElementById('btn-toggle-replace');
    const btnReplaceOne = document.getElementById('btn-replace-one');
    const btnReplaceAll = document.getElementById('btn-replace-all');
    const replaceRow = document.getElementById('replace-row');

    const btnOptCase = document.getElementById('btn-opt-case');
    const btnOptWord = document.getElementById('btn-opt-word');
    const btnOptRegex = document.getElementById('btn-opt-regex');

    const searchOpts = { matchCase: false, wholeWord: false, useRegex: false };

    const editor = window.CodeMirror.fromTextArea(jsonInput, {
      mode: 'application/json',
      lineNumbers: true,
      lineWrapping: true,
      foldGutter: true,
      gutters: ['CodeMirror-linenumbers', 'CodeMirror-foldgutter', 'CodeMirror-lint-markers'],
      lint: true,
      matchBrackets: true,
      autoCloseBrackets: true,
      styleActiveLine: true,
      tabSize: 2
    });

    function setStatus(type, msg) {
      statusBadge.className = `status-badge badge-${type}`;
      statusBadge.textContent = type === 'ok' ? '✓ 合法' : type === 'error' ? '✗ 错误' : '';
      statusInfo.textContent = msg || '';
    }

    function updateAll() {
      const val = editor.getValue();
      if (!val.length) {
        sizeInfo.textContent = '';
        setStatus('none', '请粘贴 JSON 数据');
        return;
      }
      const bytes = utf8ByteLength(val);
      sizeInfo.textContent = `${editor.lineCount().toLocaleString()} 行 · ${val.length.toLocaleString()} 字符 · ${formatBytes(bytes)}`;
      if (!val.trim()) {
        setStatus('none', '请粘贴 JSON 数据');
        return;
      }
      try {
        window.jsonlint.parse(val);
        setStatus('ok', 'JSON 格式合法');
      } catch (e) {
        setStatus('error', String(e.message || e).split('\n')[0]);
      }
    }

    function jumpToLintError(err) {
      if (!err) return;
      const msg = err.message || String(err);
      let line = err.line;
      let col = err.character || err.column;
      if (!line) {
        const m = msg.match(/line\s+(\d+)[^\d]+(\d+)/i);
        if (m) {
          line = parseInt(m[1], 10);
          col = col || parseInt(m[2], 10);
        }
      }
      if (!line) return;
      const pos = { line: line - 1, ch: (col || 1) - 1 };
      editor.setCursor(pos);
      editor.scrollIntoView(pos, 120);
      editor.focus();
    }

    /* ---- 查找 / 替换 ---- */
    let searchResults = [];
    let currentSearchIndex = -1;

    function doSearch() {
      const query = searchInput.value;
      if (!query) {
        searchResults = [];
        currentSearchIndex = -1;
        searchCount.textContent = '0/0';
        return;
      }
      const content = editor.getValue();
      searchResults = [];
      try {
        let pattern = searchOpts.useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (searchOpts.wholeWord) pattern = `\\b${pattern}\\b`;
        const regex = new RegExp(pattern, searchOpts.matchCase ? 'g' : 'gi');
        let m;
        while ((m = regex.exec(content)) !== null) {
          searchResults.push(m.index);
          if (m.index === regex.lastIndex) regex.lastIndex++;
        }
        if (searchResults.length) {
          if (currentSearchIndex < 0 || currentSearchIndex >= searchResults.length) currentSearchIndex = 0;
          updateSearchStats();
          highlightCurrentMatch();
        } else {
          currentSearchIndex = -1;
          searchCount.textContent = '0/0';
        }
      } catch {
        searchCount.textContent = 'Err';
      }
    }

    function updateSearchStats() {
      searchCount.textContent = `${currentSearchIndex + 1}/${searchResults.length}`;
    }

    function highlightCurrentMatch() {
      if (currentSearchIndex === -1) return;
      const start = searchResults[currentSearchIndex];
      const startPos = editor.posFromIndex(start);
      const endPos = editor.posFromIndex(start + searchInput.value.length);
      editor.setSelection(startPos, endPos);
      editor.scrollIntoView({ from: startPos, to: endPos }, 120);
    }

    let searchTimer = null;
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        currentSearchIndex = 0;
        doSearch();
      }, 120);
    });

    searchInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      (e.shiftKey ? btnFindPrev : btnFindNext).click();
    });

    btnFindNext.addEventListener('click', () => {
      if (!searchResults.length) return doSearch();
      currentSearchIndex = (currentSearchIndex + 1) % searchResults.length;
      updateSearchStats();
      highlightCurrentMatch();
    });

    btnFindPrev.addEventListener('click', () => {
      if (!searchResults.length) return doSearch();
      currentSearchIndex = (currentSearchIndex - 1 + searchResults.length) % searchResults.length;
      updateSearchStats();
      highlightCurrentMatch();
    });

    btnToggleReplace.addEventListener('click', () => {
      const hidden = replaceRow.style.display === 'none';
      replaceRow.style.display = hidden ? 'flex' : 'none';
      btnToggleReplace.classList.toggle('active', hidden);
      if (hidden) replaceInput.focus();
    });

    btnReplaceOne.addEventListener('click', () => {
      const query = searchInput.value;
      if (!query || currentSearchIndex === -1) return;
      const start = searchResults[currentSearchIndex];
      editor.replaceRange(
        replaceInput.value,
        editor.posFromIndex(start),
        editor.posFromIndex(start + query.length)
      );
      doSearch();
    });

    btnReplaceAll.addEventListener('click', () => {
      const query = searchInput.value;
      if (!query) return;
      const content = editor.getValue();
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const next = content.replace(new RegExp(escaped, 'g'), replaceInput.value);
      if (next !== content) {
        const scroll = editor.getScrollInfo();
        editor.setValue(next);
        editor.scrollTo(scroll.left, scroll.top);
        doSearch();
      }
    });

    [
      { btn: btnOptCase, key: 'matchCase' },
      { btn: btnOptWord, key: 'wholeWord' },
      { btn: btnOptRegex, key: 'useRegex' }
    ].forEach(({ btn, key }) => {
      btn.addEventListener('click', () => {
        searchOpts[key] = !searchOpts[key];
        btn.classList.toggle('active', searchOpts[key]);
        doSearch();
      });
    });

    /* ---- 编辑内容防抖刷新 ---- */
    let changeTimer = null;
    editor.on('change', () => {
      searchResults = [];
      currentSearchIndex = -1;
      searchCount.textContent = '0/0';
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        updateAll();
        if (searchInput.value) doSearch();
      }, 280);
    });

    /* ---- 打开文件 ---- */
    btnOpenFile.addEventListener('click', async () => {
      try {
        const res = await window.devkit.showOpenDialog({
          title: '选择 JSON 文件',
          filters: [
            { name: 'JSON', extensions: ['json'] },
            { name: '所有文件', extensions: ['*'] }
          ],
          properties: ['openFile']
        });
        if (!res || res.canceled || !res.filePaths.length) return;
        const filePath = res.filePaths[0];
        const content = await window.devkit.readTextFile(filePath);
        editor.setValue(content);
        editor.setCursor({ line: 0, ch: 0 });
        editor.clearHistory();
        updateAll();
        setStatus('ok', `已载入 ${filePath.split('/').pop()}`);
      } catch (err) {
        setStatus('error', `文件读取失败：${err.message || err}`);
      }
    });

    /* ---- 格式化 / 压缩 ---- */
    btnFormat.addEventListener('click', () => {
      const val = editor.getValue().trim();
      if (!val) return;
      try {
        const obj = parseLoose(val);
        editor.setValue(JSON.stringify(obj, null, 2));
        updateAll();
        setStatus('ok', '已格式化');
      } catch (e) {
        setStatus('error', e.message.split('\n')[0]);
        try {
          window.jsonlint.parse(val);
        } catch (lintErr) {
          jumpToLintError(lintErr);
        }
      }
    });

    btnCompress.addEventListener('click', () => {
      const val = editor.getValue().trim();
      if (!val) return;
      try {
        editor.setValue(JSON.stringify(parseLoose(val)));
        updateAll();
        setStatus('ok', '已压缩为单行');
      } catch (e) {
        setStatus('error', e.message.split('\n')[0]);
        try {
          window.jsonlint.parse(val);
        } catch (lintErr) {
          jumpToLintError(lintErr);
        }
      }
    });

    /* ---- 转义 / Unicode ---- */
    btnEscape.addEventListener('click', () => {
      const val = editor.getValue();
      if (!val) return;
      editor.setValue(JSON.stringify(val));
      updateAll();
    });

    btnUnescape.addEventListener('click', () => {
      const val = editor.getValue().trim();
      if (!val) return;
      try {
        editor.setValue(JSON.parse(val.startsWith('"') ? val : `"${val}"`));
        updateAll();
      } catch (e) {
        setStatus('error', `去转义失败：${e.message}`);
      }
    });

    btnUnicodeCn.addEventListener('click', () => {
      const val = editor.getValue();
      if (!val) return;
      editor.setValue(val.replace(/\\u([0-9a-fA-F]{4})/g, (_, code) => String.fromCharCode(parseInt(code, 16))));
      updateAll();
    });

    btnCnUnicode.addEventListener('click', () => {
      const val = editor.getValue();
      if (!val) return;
      editor.setValue(
        val.replace(/[\u4e00-\u9fa5\u3000-\u303f\uff00-\uffef]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`)
      );
      updateAll();
    });

    /* ---- 清空 / 复制 ---- */
    btnClear.addEventListener('click', () => {
      editor.setValue('');
      editor.clearHistory();
      sizeInfo.textContent = '';
      setStatus('none', '请粘贴 JSON 数据');
    });

    btnCopy.addEventListener('click', async () => {
      const val = editor.getValue();
      if (!val) return;
      const ok = await window.copyToClipboard(val);
      if (!ok) return;
      const orig = btnCopy.textContent;
      btnCopy.textContent = '已复制';
      setTimeout(() => (btnCopy.textContent = orig), 1500);
    });

    // ⌘F 聚焦查找
    const onKeydown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
    };
    document.addEventListener('keydown', onKeydown);

    editor.refresh();
    updateAll();

    return () => {
      document.removeEventListener('keydown', onKeydown);
      const wrapper = editor.getWrapperElement();
      if (wrapper && wrapper.parentNode) wrapper.parentNode.removeChild(wrapper);
    };
  }
};
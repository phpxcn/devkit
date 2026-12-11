/**
 * 表格转换：文本格式走本地转换器，Excel 走 Rust 后端（calamine / rust_xlsxwriter）
 */
import TableDataset from './lib/TableDataset.js';
import { CSVConverter } from './lib/TableConverters.js';
import MarkdownConverter from './lib/MarkdownConverter.js';
import {
  SQLConverter,
  HTMLConverter,
  JSONConverter,
  XMLConverter,
  YAMLConverter,
  ASCIIConverter,
  LaTeXConverter
} from './lib/MoreConverters.js';

const TEXT_FORMATS = ['csv', 'md', 'json', 'sql', 'html', 'xml', 'yaml', 'ascii', 'latex'];

let toastTimer = null;

function toast(msg) {
  const el = document.getElementById('table-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('visible'), 2200);
}

function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default {
  init() {
    const dataset = new TableDataset();
    let currentFormat = 'csv';
    const optionsByFormat = {};

    const sourceInput = document.getElementById('source-input-editor');
    const sourceFormat = document.getElementById('source-data-format');
    const gridView = document.getElementById('table-grid-view');
    const formatTabs = document.querySelectorAll('#table-format-tabs .btn-tab');
    const configContainer = document.getElementById('table-config-container');
    const resultText = document.getElementById('table-input');
    const resultVisual = document.getElementById('table-visual-preview');
    const statsEl = document.getElementById('table-stats');

    /* ── 状态刷新 ── */
    function updateStats() {
      const meta = dataset.getMetadata();
      if (statsEl) statsEl.textContent = `${meta.rows} x ${meta.cols}`;
    }

    function syncAll() {
      dataset.updateMetadata();
      renderGrid();
      refreshPreview();
      updateStats();
      updateUndoState();
    }

    /* 撤销/重做按钮：没得撤的时候置灰，免得点了像没反应 */
    function updateUndoState() {
      const undoBtn = document.getElementById('btn-undo-f');
      const redoBtn = document.getElementById('btn-redo-f');
      if (undoBtn) {
        undoBtn.disabled = !dataset.canUndo();
        undoBtn.title = dataset.canUndo() ? '撤销' : '没有可撤销的操作';
      }
      if (redoBtn) {
        redoBtn.disabled = !dataset.canRedo();
        redoBtn.title = dataset.canRedo() ? '重做' : '没有可重做的操作';
      }
    }

    /* ── 网格 ── */
    function renderGrid() {
      if (!gridView) return;
      const meta = dataset.getMetadata();
      if (meta.rows === 0) {
        gridView.innerHTML = '<div class="empty-state">等待上方数据源接入</div>';
        return;
      }
      let html = '<table class="preview-table"><thead><tr>';
      dataset.headers.forEach((h, i) => {
        html += `<th contenteditable="true" class="f-cell-input" data-col="${i}">${escapeHtml(h)}</th>`;
      });
      html += '</tr></thead><tbody>';
      dataset.rows.forEach((row, ri) => {
        html += '<tr>';
        row.forEach((cell, ci) => {
          html += `<td contenteditable="true" class="f-cell-input" data-row="${ri}" data-col="${ci}">${escapeHtml(cell)}</td>`;
        });
        html += '</tr>';
      });
      html += '</tbody></table>';
      gridView.innerHTML = html;
      attachGridListeners();
      requestAnimationFrame(fillEmptyRows);
    }

    /* 行高固定 34px；数据少时补空行把网格画满可视区，不留大块空白 */
    let fillerTimer = null;
    function fillEmptyRows() {
      const table = gridView.querySelector('table.preview-table');
      if (!table) return;
      table.querySelectorAll('tr.filler-row').forEach((tr) => tr.remove());
      const body = table.tBodies[0];
      const meta = dataset.getMetadata();
      if (!body || !meta.rows) return;
      const probe = body.querySelector('tr:not(.filler-row) td');
      // 布局尚未完成时量到 0，退回 CSS 里的 34px
      const rowH = (probe && probe.getBoundingClientRect().height) || 34;
      const headH = (table.tHead && table.tHead.getBoundingClientRect().height) || rowH;
      // 减掉容器上下 1px 边框
      const room = gridView.clientHeight - 2 - headH;
      const want = Math.floor(room / rowH) - meta.rows;
      if (want <= 0) return;
      const cols = Math.max(meta.cols, 1);
      const rowHtml = '<tr class="filler-row">' + '<td></td>'.repeat(cols) + '</tr>';
      body.insertAdjacentHTML('beforeend', rowHtml.repeat(want));
    }

    function attachGridListeners() {
      gridView.querySelectorAll('.f-cell-input').forEach((el) => {
        el.addEventListener('focus', () => {
          el._originalValue = el.innerText;
        });
        el.addEventListener('blur', () => {
          const r = el.dataset.row;
          const c = el.dataset.col;
          const val = el.innerText;
          if (el._originalValue === val) return;
          if (r === undefined) dataset.headers[c] = val;
          else dataset.rows[r][c] = val;
          dataset.updateMetadata();
          // 先写值再入栈：saveToHistory 会跳过与栈顶相同的快照
          dataset.saveToHistory();
          refreshPreview();
          updateStats();
          updateUndoState();
        });
      });
    }

    /* ── 源数据解析 ── */
    async function parseSource(text) {
      if (!text || !text.trim()) return;
      const fmt = sourceFormat?.value || 'csv';
      try {
        if (fmt === 'csv') {
          const ds = await CSVConverter.import(text);
          if (ds.rows.length) dataset.fromMatrix(ds.toMatrix(true), true);
        } else if (fmt === 'md') {
          const ds = await MarkdownConverter.import(text);
          if (ds && ds.rows.length) dataset.fromMatrix(ds.toMatrix(true), true);
        } else if (['json', 'html', 'xml', 'yaml'].includes(fmt)) {
          const map = { json: JSONConverter, html: HTMLConverter, xml: XMLConverter, yaml: YAMLConverter };
          const ds = await map[fmt].import(text);
          if (ds && ds.rows.length) dataset.fromMatrix(ds.toMatrix(true), true);
        }
        syncAll();
      } catch (err) {
        console.error('[table] 解析失败', err);
        toast(`解析失败：${err.message || err}`);
      }
    }

    /* ── 结果预览 ── */
    function refreshPreview() {
      const fmt = currentFormat;
      const options = optionsByFormat[fmt] || {};
      if (!resultText || !resultVisual) return;

      if (fmt === 'xlsx') {
        resultText.style.display = 'none';
        resultVisual.style.display = 'block';
        let html = '<table class="preview-table"><thead><tr>';
        dataset.headers.forEach((h) => (html += `<th>${escapeHtml(h)}</th>`));
        html += '</tr></thead><tbody>';
        dataset.rows.forEach((row) => {
          html += '<tr>';
          row.forEach((cell) => (html += `<td>${escapeHtml(cell)}</td>`));
          html += '</tr>';
        });
        html += '</tbody></table>';
        resultVisual.innerHTML = html;
        return;
      }

      resultText.style.display = 'block';
      resultVisual.style.display = 'none';

      try {
        let preview = '';
        switch (fmt) {
          case 'csv':
            preview = CSVConverter.export(dataset, options);
            break;
          case 'md':
            preview = MarkdownConverter.exportSync(dataset, options);
            break;
          case 'json':
            preview = JSONConverter.export(dataset, options);
            break;
          case 'sql':
            preview = SQLConverter.export(dataset, options);
            break;
          case 'html':
            preview = HTMLConverter.export(dataset, options);
            break;
          case 'xml':
            preview = XMLConverter.export(dataset, options);
            break;
          case 'yaml':
            preview = YAMLConverter.export(dataset, options);
            break;
          case 'ascii':
            preview = ASCIIConverter.export(dataset, options);
            break;
          case 'latex':
            preview = LaTeXConverter.export(dataset, options);
            break;
          default:
            preview = '';
        }
        resultText.value = preview;
      } catch (err) {
        resultText.value = `生成预览失败：${err.message || err}`;
      }
    }

    /* ── 配置面板 ── */
    const schemas = {

      json: [
      { id: 'parseJson', type: 'checkbox', label: '解析 JSON 内容', desc: '智能解析单元格中的 JSON 字符串为对象', default: true },
      { id: 'compact', type: 'checkbox', label: '压缩输出', desc: '生成紧凑的单行 JSON 格式', default: false },
      { id: 'dataFormat', type: 'select', label: '数据格式', options: ['Array of Objects', '2D Array', 'Column Array', 'Keyed Array'], default: 'Array of Objects' },
      { id: 'rootName', type: 'text', label: '根对象名称', default: '' },
      { id: 'indent', type: 'select', label: '缩进大小', options: ['2 spaces', '4 spaces', '8 spaces', 'Tabs'], default: '2 spaces' }
      ],
      xlsx: [
      { id: 'textMode', type: 'checkbox', label: '文本格式', desc: '将所有数据强制导出为文本内容', default: false },
      { id: 'autoWidth', type: 'checkbox', label: '自动列宽', desc: '根据内容自动调整列宽', default: true },
      { id: 'protectSheet', type: 'checkbox', label: '保护工作表', desc: '启用工作表保护, 密码 devkit2026', default: false },
      { id: 'sheetName', type: 'text', label: '工作表名称', default: 'Sheet1' }
      ],
      csv: [
      { id: 'quoteAll', type: 'checkbox', label: '双引号包装', desc: '所有数值都会被双引号包含', default: false },
      { id: 'useBom', type: 'checkbox', label: 'UTF-8 BOM', desc: '添加 UTF8 字节顺序标记以帮助 Excel 识别', default: true },
      { id: 'delimiter', type: 'select', label: '值分隔符', options: [
      { label: 'Comma (,)', value: ',' },
      { label: 'Tab (\\t)', value: '\t' },
      { label: 'Semicolon (;)', value: ';' },
      { label: 'Colon (:)', value: ':' },
      { label: 'Pipe (|)', value: '|' },
      { label: 'Slash (/)', value: '/' }
      ], default: ',' },
      { id: 'rowDelimiter', type: 'select', label: '行分隔符', options: [
      { label: 'Newline (\\n)', value: '\n' },
      { label: 'Comma (,)', value: ',' },
      { label: 'Tab (\\t)', value: '\t' },
      { label: 'Pipe (|)', value: '|' }
      ], default: '\n' },
      { id: 'prefix', type: 'text', label: '行前缀', default: '' },
      { id: 'suffix', type: 'text', label: '行后缀', default: '' }
      ],
      md: [
      { id: 'escapeMd', type: 'checkbox', label: '转义字符', desc: '转义 Markdown 特殊字符（*、_、|、\\ 等）', default: true },
      { id: 'firstRowHeader', type: 'checkbox', label: '首行表头', default: true },
      { id: 'prettyMd', type: 'checkbox', label: '美化 Markdown 表格', default: true },
      { id: 'simpleMd', type: 'checkbox', label: '简化表格', desc: '移除两侧边线', default: false },
      { id: 'addRowNum', type: 'checkbox', label: '添加行号', default: false },
      { id: 'boldHeader', type: 'checkbox', label: '首行加粗', default: true },
      { id: 'boldFirstCol', type: 'checkbox', label: '首列加粗', default: false },
      { id: 'align', type: 'select', label: '文本对齐', options: ['Left', 'Center', 'Right'], default: 'Left' },
      { id: 'multiLine', type: 'select', label: '多行处理', options: [
      { label: 'Preserve (<br>)', value: 'preserve' },
      { label: 'Escape (\\n)', value: 'escape' },
      { label: 'Break Lines', value: 'break' }
      ], default: 'preserve' }
      ],
      sql: [
      { id: 'createTable', type: 'checkbox', label: '创建表 (CREATE TABLE)', default: true },
      { id: 'batchInsert', type: 'checkbox', label: '批量插入', default: true },
      { id: 'dropTable', type: 'checkbox', label: '删除表 (如果存在)', default: false },
      { id: 'dbType', type: 'select', label: '数据库类型', options: ['MySQL', 'PostgreSQL', 'SQLite', 'SQLServer'], default: 'MySQL' },
      { id: 'tableName', type: 'text', label: '表名', default: 'myTable' },
      { id: 'primaryKey', type: 'text', label: '主键', default: 'id' }
      ],
      html: [
      { id: 'escapeHtml', type: 'checkbox', label: '转义 HTML 字符', default: true },
      { id: 'useDiv', type: 'checkbox', label: 'DIV 表格', desc: '使用 DIV+CSS 代替传统 TABLE', default: false },
      { id: 'minify', type: 'checkbox', label: '压缩代码', default: false },
      { id: 'tbody', type: 'checkbox', label: '标准表头布局 (thead/tbody)', default: true },
      { id: 'colHeader', type: 'checkbox', label: '列表头 (第一列作为 th)', default: false },
      { id: 'caption', type: 'text', label: '表格标题 (caption)', default: '' },
      { id: 'className', type: 'text', label: '表格 CSS 类名', default: 'table-custom' },
      { id: 'tableId', type: 'text', label: '表格 ID', default: 'my-table' }
      ],
      xml: [
      { id: 'escapeXml', type: 'checkbox', label: '转义 XML 字符', default: true },
      { id: 'compactXml', type: 'checkbox', label: '压缩输出', default: false },
      { id: 'declaration', type: 'checkbox', label: 'XML 声明头', default: true },
      { id: 'attributeMode', type: 'checkbox', label: '属性模式', desc: '输出为属性而非子元素', default: false },
      { id: 'cdata', type: 'checkbox', label: 'CDATA 包装', default: false },
      { id: 'indent', type: 'select', label: '缩进大小', options: ['2 spaces', '4 spaces', '8 spaces', 'Tabs'], default: '2 spaces' },
      { id: 'encoding', type: 'select', label: '编码', options: ['UTF-8', 'UTF-16', 'ISO-8859-1'], default: 'UTF-8' },
      { id: 'rootNode', type: 'text', label: '根元素', default: 'dataset' },
      { id: 'rowNode', type: 'text', label: '行元素', default: 'record' }
      ],
      yaml: [
      { id: 'style', type: 'select', label: '数组样式', options: [
      { label: 'Block style (逐行)', value: 'block' },
      { label: 'Flow style (内联)', value: 'flow' }
      ], default: 'block' },
      { id: 'quotes', type: 'select', label: '引号样式', options: [
      { label: 'No quotes', value: 'none' },
      { label: 'Single quotes', value: 'single' },
      { label: 'Double quotes', value: 'double' }
      ], default: 'none' },
      { id: 'indent', type: 'select', label: '缩进大小', options: ['2 spaces', '4 spaces', '8 spaces'], default: '2 spaces' }
      ],
      ascii: [
      { id: 'borderStyle', type: 'select', label: '边框样式', options: [
      { label: 'ASCII (mysql)', value: 'mysql' },
      { label: 'ASCII (separated)', value: 'separated' },
      { label: 'ASCII (horizontal)', value: 'horizontal' },
      { label: 'ASCII (compact)', value: 'compact' },
      { label: 'ASCII (dots)', value: 'dots' },
      { label: 'ASCII (rounded)', value: 'rounded' },
      { label: 'Unicode (double)', value: 'unicode_double' },
      { label: 'Unicode (single line)', value: 'unicode_single' },
      { label: 'reStructuredText Grid', value: 'rst_grid' },
      { label: 'reStructuredText Simple', value: 'rst_simple' }
      ], default: 'mysql' },
      { id: 'commentWrap', type: 'select', label: '注释包装', options: [
      { label: 'No comment', value: '' },
      { label: '// C++/JS/Java', value: '//' },
      { label: '# Python/Ruby/R', value: '#' },
      { label: '-- SQL/Lua/Ada', value: '--' },
      { label: '% MATLAB', value: '%' },
      { label: '/* ... */ CSS', value: '/* */' },
      { label: '<!-- ... --> HTML/XML', value: '<!-- -->' }
      ], default: '' },
      { id: 'align', type: 'select', label: '文本对齐', options: ['Left', 'Center', 'Right'], default: 'Left' }
      ],
      latex: [
      { id: 'escapeLatex', type: 'checkbox', label: '转义 LaTeX 表格字符', default: true },
      { id: 'floating', type: 'checkbox', label: '浮动位置', default: true },
      { id: 'fullDoc', type: 'checkbox', label: '完整文档', default: false },
      { id: 'boldHeader', type: 'checkbox', label: '首行加粗', default: true },
      { id: 'boldFirstPage', type: 'checkbox', label: '首页加粗', default: false },
      { id: 'tableAlign', type: 'select', label: '表格对齐 (环境)', options: [
      { label: 'Center', value: 'c' },
      { label: 'Left', value: 'l' },
      { label: 'Right', value: 'r' }
      ], default: 'c' },
      { id: 'textAlign', type: 'select', label: '文本对齐 (列)', options: [
      { label: 'Left', value: 'l' },
      { label: 'Center', value: 'c' },
      { label: 'Right', value: 'r' }
      ], default: 'l' },
      { id: 'refLabel', type: 'text', label: '引用标签 (label)', default: 'tab:my_table' },
      { id: 'borderStyle', type: 'select', label: '边框样式', options: [
      { label: 'All Borders', value: 'all' },
      { label: 'MySQL Style', value: 'mysql' },
      { label: 'Excel Style', value: 'excel' },
      { label: 'Horizontal Only', value: 'horizontal' },
      { label: 'Markdown Style', value: 'markdown' },
      { label: 'Compact', value: 'compact' },
      { label: 'None', value: 'none' }
      ], default: 'all' },
      { id: 'caption', type: 'text', label: '表格标题', default: '' },
      { id: 'captionPos', type: 'select', label: '标题位置', options: ['Above', 'Below'], default: 'Above' },
      { id: 'envType', type: 'select', label: '表格类型 (Environment)', options: ['tabular', 'longtable', 'tabularx'], default: 'tabular' }
      ]
    };

    function renderConfig(fmt) {
      if (!configContainer) return;
      const schema = schemas[fmt] || [];
      if (!optionsByFormat[fmt]) {
        optionsByFormat[fmt] = {};
        schema.forEach((item) => (optionsByFormat[fmt][item.id] = item.default));
      }
      const opts = optionsByFormat[fmt];

      if (!schema.length) {
        configContainer.innerHTML = '<div class="empty-state">该格式无需配置</div>';
        return;
      }

      let checks = '';
      let fields = '';
      schema.forEach((item) => {
        const desc = item.desc ? `<div class="item-desc">${item.desc}</div>` : '';
        if (item.type === 'checkbox') {
          checks += `
            <div class="checkbox-item-wrapper">
              <label class="f-checkbox-label">
                <input type="checkbox" data-id="${item.id}" ${opts[item.id] ? 'checked' : ''}>
                <span class="checkbox-box"></span>
                <span class="checkbox-text">${item.label}</span>
              </label>
              ${desc}
            </div>`;
          return;
        }
        if (item.type === 'select') {
          const optionsHtml = item.options
            .map((opt) => {
              const val = typeof opt === 'object' ? opt.value : opt;
              const lab = typeof opt === 'object' ? opt.label : opt;
              return `<option value="${escapeHtml(val)}" ${opts[item.id] == val ? 'selected' : ''}>${lab}</option>`;
            })
            .join('');
          fields += `
            <div class="grid-item">
              <span class="item-label-row">${item.label}</span>
              <select class="f-select-modern" data-id="${item.id}">${optionsHtml}</select>
              ${desc}
            </div>`;
          return;
        }
        fields += `
          <div class="grid-item">
            <span class="item-label-row">${item.label}</span>
            <input type="text" class="f-input-modern" data-id="${item.id}" value="${escapeHtml(opts[item.id] || '')}" placeholder="${escapeHtml(item.default || '')}">
            ${desc}
          </div>`;
      });

      configContainer.innerHTML = `
        <div class="config-wrapper">
          ${checks ? `<div class="config-checkbox-group">${checks}</div>` : ''}
          ${fields ? `<div class="config-grid-group">${fields}</div>` : ''}
        </div>`;

      configContainer.querySelectorAll('input, select').forEach((el) => {
        el.addEventListener('change', () => {
          opts[el.dataset.id] = el.type === 'checkbox' ? el.checked : el.value;
          refreshPreview();
        });
      });
    }

    /* ── 事件：数据源 ── */
    let sourceTimer = null;
    sourceInput?.addEventListener('input', (e) => {
      clearTimeout(sourceTimer);
      sourceTimer = setTimeout(() => parseSource(e.target.value), 500);
    });

    sourceFormat?.addEventListener('change', () => {
      if (sourceInput?.value) parseSource(sourceInput.value);
    });

    document.getElementById('btn-demo-data')?.addEventListener('click', () => {
      const demo = JSON.stringify(
        [
          { id: 1, name: 'Apple', price: 3.5 },
          { id: 2, name: 'Banana', price: 1.2 }
        ],
        null,
        2
      );
      if (sourceFormat) sourceFormat.value = 'json';
      if (sourceInput) {
        sourceInput.value = demo;
        parseSource(demo);
      }
    });

    /* ── 事件：编辑操作 ── */
    const on = (id, handler) => document.getElementById(id)?.addEventListener('click', handler);

    on('btn-undo-f', () => {
      if (dataset.undo()) {
        syncAll();
        toast('已撤销');
      }
    });
    on('btn-redo-f', () => {
      if (dataset.redo()) {
        syncAll();
        toast('已重做');
      }
    });
    on('btn-transpose-f', () => {
      dataset.transpose();
      syncAll();
    });
    on('btn-clear-f', () => {
      dataset.headers = ['A', 'B', 'C'];
      dataset.rows = [
        ['', '', ''],
        ['', '', '']
      ];
      dataset.saveToHistory();
      syncAll();
    });
    on('btn-rm-blank-rows', () => {
      const before = dataset.rows.length;
      dataset.rows = dataset.rows.filter((row) => row.some((c) => c && String(c).trim() !== ''));
      dataset.saveToHistory();
      syncAll();
      toast(`已删除空行 ${before} → ${dataset.rows.length}`);
    });
    on('btn-remove-dup-f', () => {
      const before = dataset.rows.length;
      dataset.removeDuplicates();
      syncAll();
      toast(before === dataset.rows.length ? '没有重复行' : `已去重 ${before} → ${dataset.rows.length}`);
    });
    on('btn-upper-f', () => {
      dataset.rows = dataset.rows.map((r) => r.map((c) => String(c).toUpperCase()));
      dataset.saveToHistory();
      syncAll();
    });
    on('btn-lower-f', () => {
      dataset.rows = dataset.rows.map((r) => r.map((c) => String(c).toLowerCase()));
      dataset.saveToHistory();
      syncAll();
    });
    on('btn-capitalize-f', () => {
      dataset.rows = dataset.rows.map((r) => r.map((c) => String(c).replace(/\b\w/g, (m) => m.toUpperCase())));
      dataset.saveToHistory();
      syncAll();
    });

    on('btn-replace-all', () => {
      const s = document.getElementById('search-input')?.value;
      const r = document.getElementById('replace-input')?.value ?? '';
      if (!s) return;
      let count = 0;
      dataset.headers = dataset.headers.map((h) => {
        if (h.includes(s)) {
          count++;
          return h.split(s).join(r);
        }
        return h;
      });
      dataset.rows = dataset.rows.map((row) =>
        row.map((c) => {
          const sc = String(c);
          if (sc.includes(s)) {
            count++;
            return sc.split(s).join(r);
          }
          return c;
        })
      );
      if (count) {
        dataset.saveToHistory();
        syncAll();
        toast(`已替换 ${count} 处`);
      } else {
        toast('没有匹配内容');
      }
    });

    /* ── 事件：格式切换 ── */
    formatTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        formatTabs.forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        currentFormat = tab.dataset.format;
        renderConfig(currentFormat);
        refreshPreview();
      });
    });

    /* ── 事件：复制 / 导出 / 导入 ── */
    on('btn-copy-table', async () => {
      if (!resultText?.value) return;
      const ok = await window.copyToClipboard(resultText.value);
      if (ok) toast('已复制到剪贴板');
    });

    on('btn-export-f', async () => {
      const fmt = currentFormat;
      const opts = optionsByFormat[fmt] || {};
      const res = await window.devkit.showSaveDialog({
        defaultPath: `export.${fmt}`,
        filters: [
          { name: fmt.toUpperCase(), extensions: [fmt] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (!res || res.canceled || !res.filePath) return;

      try {
        if (fmt === 'xlsx') {
          await window.devkit.xlsx.write(res.filePath, [
            {
              name: opts.sheetName || 'Sheet1',
              rows: dataset.toMatrix(true),
              header: true
            }
          ]);
        } else {
          await window.devkit.writeTextFile(res.filePath, resultText.value);
        }
        toast('导出成功');
      } catch (err) {
        toast(`导出失败：${err.message || err}`);
      }
    });

    on('btn-import-f', async () => {
      const res = await window.devkit.showOpenDialog({
        properties: ['openFile'],
        filters: [
          { name: '表格文件', extensions: ['csv', 'xlsx', 'xls', 'json', 'md', 'html', 'xml', 'yaml', 'txt'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (!res || res.canceled || !res.filePaths.length) return;

      const filePath = res.filePaths[0];
      const ext = (filePath.split('.').pop() || '').toLowerCase();
      try {
        if (ext === 'xlsx' || ext === 'xls') {
          const workbook = await window.devkit.xlsx.read(filePath);
          const sheet = workbook.sheets[workbook.active] || workbook.sheets[0];
          if (!sheet || !sheet.rows.length) {
            toast('这个工作表是空的');
            return;
          }
          dataset.headers = sheet.rows[0].map((h) => h || '');
          dataset.rows = sheet.rows.slice(1);
          dataset.updateMetadata();
          dataset.saveToHistory();
          if (sourceInput) sourceInput.value = '（Excel 文件已载入到网格，可直接编辑）';
          syncAll();
          toast(`已载入 ${sheet.rows.length - 1} 行`);
          return;
        }

        const text = await window.devkit.readTextFile(filePath);
        if (sourceInput) sourceInput.value = text;
        const map = { csv: 'csv', json: 'json', md: 'md', html: 'html', xml: 'xml', yaml: 'yaml', yml: 'yaml' };
        if (sourceFormat && map[ext]) sourceFormat.value = map[ext];
        await parseSource(text);
        toast('已载入');
      } catch (err) {
        toast(`读取失败：${err.message || err}`);
      }
    });

    /* ── 初始化 ── */
    renderConfig(currentFormat);
    syncAll();

    // 窗口变高变矮时重算补位行
    const gridObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            clearTimeout(fillerTimer);
            fillerTimer = setTimeout(fillEmptyRows, 60);
          })
        : null;
    if (gridObserver) gridObserver.observe(gridView);

    return () => {
      clearTimeout(toastTimer);
      clearTimeout(fillerTimer);
      if (gridObserver) gridObserver.disconnect();
    };
  }
};
/**
 * PDF 工具箱：合并 / 拆分 / 提取 / 删页 / 旋转 / 压缩 / 解密 / 信息 / Office 转 PDF
 * 全部走 Rust 后端（lopdf + LibreOffice），不在渲染进程里搬运二进制。
 */

const OPS = {
  info: {
    title: 'PDF 信息',
    hint: '支持单个 PDF 文件',
    multiple: false,
    accept: ['pdf'],
    runLabel: '读取信息',
    options: []
  },
  merge: {
    title: '合并 PDF',
    hint: '按列表顺序合并，可多选',
    multiple: true,
    accept: ['pdf'],
    runLabel: '合并',
    options: []
  },
  split: {
    title: '拆分 PDF',
    hint: '每页导出为一个独立 PDF',
    multiple: false,
    accept: ['pdf'],
    runLabel: '拆分',
    options: [{ id: 'outDir', type: 'dir', label: '输出目录' }]
  },
  extract: {
    title: '提取页面',
    hint: '按页码范围抽出为新文件',
    multiple: false,
    accept: ['pdf'],
    runLabel: '提取',
    options: [{ id: 'range', type: 'text', label: '页码范围', placeholder: '1-3,5,8-10 或 all', value: 'all' }]
  },
  remove: {
    title: '删除页面',
    hint: '删除指定页码后另存',
    multiple: false,
    accept: ['pdf'],
    runLabel: '删除',
    options: [{ id: 'range', type: 'text', label: '要删除的页码', placeholder: '2,5-7', value: '' }]
  },
  rotate: {
    title: '旋转页面',
    hint: '顺时针旋转指定页',
    multiple: false,
    accept: ['pdf'],
    runLabel: '旋转',
    options: [
      {
        id: 'degrees',
        type: 'select',
        label: '角度',
        fixed: true,
        options: [
          { value: '90', label: '顺时针 90°' },
          { value: '180', label: '180°' },
          { value: '270', label: '顺时针 270°' }
        ]
      },
      { id: 'range', type: 'text', label: '页码范围', placeholder: 'all', value: 'all' }
    ]
  },
  compress: {
    title: '压缩 PDF',
    hint: '压缩数据流并清理冗余对象，无损重排',
    multiple: false,
    accept: ['pdf'],
    runLabel: '压缩',
    options: []
  },
  decrypt: {
    title: '解密 PDF',
    hint: '去掉密码保护后另存',
    multiple: false,
    accept: ['pdf'],
    runLabel: '解密',
    options: [{ id: 'password', type: 'password', label: '密码', placeholder: '没有密码可留空' }]
  },
  office2pdf: {
    title: 'Office 转 PDF',
    hint: 'Word / Excel / PPT → PDF，需要本机安装 LibreOffice',
    multiple: false,
    accept: ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt'],
    runLabel: '转换为 PDF',
    options: []
  }
};

function baseName(path) {
  return path.split('/').pop() || path;
}

function stem(path) {
  const name = baseName(path);
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i > 0 ? path.slice(0, i) : '';
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

export default {
  init() {
    const tabs = document.querySelectorAll('#pdf-tabs .btn-tab');
    const titleEl = document.getElementById('pdf-op-title');
    const dropZone = document.getElementById('pdf-drop-zone');
    const dropHint = document.getElementById('pdf-drop-hint');
    const fileList = document.getElementById('pdf-file-list');
    const optionsHost = document.getElementById('pdf-options');
    const statusEl = document.getElementById('pdf-status');
    const infoPanel = document.getElementById('pdf-info-panel');
    const btnRun = document.getElementById('pdf-run');

    let op = 'info';
    let files = [];
    let busy = false;
    const values = {};

    /* ── UI 辅助 ── */
    function setStatus(msg, kind = '') {
      statusEl.textContent = msg;
      statusEl.className = `pdf-status${kind ? ` is-${kind}` : ''}`;
    }

    function setBusy(next) {
      busy = next;
      btnRun.disabled = next;
      btnRun.textContent = next ? '处理中…' : OPS[op].runLabel;
    }

    function renderFileList() {
      if (!files.length) {
        fileList.innerHTML = '<li class="pdf-files-empty">尚未选择文件</li>';
        return;
      }
      fileList.innerHTML = files
        .map(
          (f, i) => `
        <li class="pdf-file">
          <span class="pdf-file-name">${f.name}</span>
          <span class="pdf-file-meta">${f.size ? formatSize(f.size) : ''}</span>
          <button class="btn btn-ghost btn-sm" data-remove="${i}">移除</button>
        </li>`
        )
        .join('');
      fileList.querySelectorAll('[data-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          files.splice(Number(btn.dataset.remove), 1);
          renderFileList();
        });
      });
    }

    function renderOptions() {
      const def = OPS[op];
      optionsHost.innerHTML = '';
      def.options.forEach((item) => {
        const wrap = document.createElement('label');
        wrap.className = `field${item.fixed ? ' field-fixed' : ''}`;
        const label = document.createElement('span');
        label.className = 'field-label';
        label.textContent = item.label;
        wrap.appendChild(label);

        let input;
        if (item.type === 'select') {
          input = document.createElement('select');
          input.className = 'f-select-modern';
          item.options.forEach((o) => {
            const opt = document.createElement('option');
            opt.value = o.value;
            opt.textContent = o.label;
            input.appendChild(opt);
          });
        } else {
          input = document.createElement('input');
          input.className = 'f-input-modern';
          input.type = item.type === 'password' ? 'password' : 'text';
          input.placeholder = item.placeholder || '';
          if (item.value) input.value = item.value;
        }
        input.dataset.id = item.id;
        wrap.appendChild(input);
        optionsHost.appendChild(wrap);
      });
    }

    function readOptions() {
      const out = {};
      optionsHost.querySelectorAll('input, select').forEach((el) => {
        out[el.dataset.id] = el.value;
      });
      return out;
    }

    function switchOp(next) {
      op = next;
      infoPanel.style.display = 'none';
      tabs.forEach((t) => t.classList.toggle('active', t.dataset.op === op));
      titleEl.textContent = OPS[op].title;
      dropHint.textContent = OPS[op].hint;
      btnRun.textContent = OPS[op].runLabel;
      if (!OPS[op].multiple) files = files.slice(0, 1);
      renderFileList();
      renderOptions();
      setStatus('就绪');
    }

    /* ── 选文件 ── */
    async function pickFiles() {
      const def = OPS[op];
      const res = await window.devkit.showOpenDialog({
        title: '选择文件',
        properties: def.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [
          { name: def.accept.map((e) => e.toUpperCase()).join(' / '), extensions: def.accept },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      if (!res || res.canceled) return;
      await addFiles(res.filePaths);
    }

    async function addFiles(paths) {
      const def = OPS[op];
      const accepted = paths.filter((p) => {
        const ext = (p.split('.').pop() || '').toLowerCase();
        return def.accept.includes(ext);
      });
      if (!accepted.length) {
        setStatus(`这些文件类型不支持，本操作只接受 ${def.accept.join(' / ')}`, 'error');
        return;
      }
      const items = [];
      for (const p of accepted) {
        let size = 0;
        try {
          const meta = await window.devkit.fileMeta(p);
          size = meta?.size || meta?.len || 0;
        } catch {
          /* 忽略 */
        }
        items.push({ path: p, name: baseName(p), size });
      }
      files = def.multiple ? [...files, ...items] : items.slice(-1);
      renderFileList();
      setStatus(`已选择 ${files.length} 个文件`);
    }

    document.getElementById('pdf-file-pick').addEventListener('click', pickFiles);
    document.getElementById('pdf-clear-files').addEventListener('click', () => {
      files = [];
      renderFileList();
      infoPanel.style.display = 'none';
      setStatus('就绪');
    });

    dropZone.addEventListener('click', pickFiles);
    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('dragover');
    });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
    dropZone.addEventListener('drop', async (e) => {
      e.preventDefault();
      dropZone.classList.remove('dragover');
      const paths = Array.from(e.dataTransfer.files || [])
        .map((f) => f.path || '')
        .filter(Boolean);
      if (paths.length) await addFiles(paths);
      else setStatus('没有读到拖入的文件路径，请改用「选择文件」', 'error');
    });

    tabs.forEach((tab) => tab.addEventListener('click', () => switchOp(tab.dataset.op)));

    /* ── 对话框 ── */
    async function askSave(defaultName) {
      const res = await window.devkit.showSaveDialog({
        defaultPath: defaultName,
        filters: [
          { name: 'PDF', extensions: ['pdf'] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
      return res && !res.canceled ? res.filePath : '';
    }

    async function askDir() {
      const res = await window.devkit.showOpenDialog({
        title: '选择输出目录',
        properties: ['openDirectory', 'createDirectory']
      });
      return res && !res.canceled ? res.filePaths[0] : '';
    }

    /* ── 执行 ── */
    async function run() {
      if (busy) return;
      if (!files.length) {
        setStatus('先选择文件', 'error');
        return;
      }
      const opts = readOptions();
      const src = files[0].path;
      const srcStem = stem(src);

      try {
        setBusy(true);
        setStatus('处理中…', 'busy');

        if (op === 'info') {
          const info = await window.devkit.pdf.info(src);
          infoPanel.style.display = 'grid';
          infoPanel.innerHTML = [
            ['页数', `${info.pages} 页`],
            ['版本', `PDF ${info.version}`],
            ['加密', info.encrypted ? '是（需要密码）' : '否'],
            ['体积', formatSize(info.size)]
          ]
            .map(
              ([k, v]) => `<div class="pdf-info-item"><div class="pdf-info-label">${k}</div><div class="pdf-info-value">${v}</div></div>`
            )
            .join('');
          setStatus('读取完成', 'ok');
          return;
        }

        if (op === 'merge') {
          const out = await askSave(`${srcStem}-合并.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.merge(files.map((f) => f.path), out);
          setStatus(`已合并 ${files.length} 个文件`, 'ok');
          return;
        }

        if (op === 'split') {
          const outDir = await askDir();
          if (!outDir) return setStatus('已取消', '');
          const outs = await window.devkit.pdf.split(src, outDir);
          setStatus(`已拆分为 ${outs.length} 个文件`, 'ok');
          return;
        }

        if (op === 'extract') {
          const out = await askSave(`${srcStem}-提取.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.extract(src, opts.range || 'all', out);
          setStatus('提取完成', 'ok');
          return;
        }

        if (op === 'remove') {
          if (!opts.range) return setStatus('请填写要删除的页码', 'error');
          const out = await askSave(`${srcStem}-删页.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.removePages(src, opts.range, out);
          setStatus('已删除指定页面', 'ok');
          return;
        }

        if (op === 'rotate') {
          const out = await askSave(`${srcStem}-旋转.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.rotate(src, opts.range || 'all', Number(opts.degrees || 90), out);
          setStatus('旋转完成', 'ok');
          return;
        }

        if (op === 'compress') {
          const out = await askSave(`${srcStem}-压缩.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.compress(src, out);
          setStatus('压缩完成', 'ok');
          return;
        }

        if (op === 'decrypt') {
          const out = await askSave(`${srcStem}-解密.pdf`);
          if (!out) return setStatus('已取消', '');
          await window.devkit.pdf.decrypt(src, opts.password || '', out);
          setStatus('解密完成', 'ok');
          return;
        }

        if (op === 'office2pdf') {
          const lo = await window.devkit.detectLibreOffice();
          if (!lo) {
            setStatus('没有找到 LibreOffice，请先安装再试', 'error');
            return;
          }
          const out = await askSave(`${srcStem}.pdf`);
          if (!out) return setStatus('已取消', '');
          const produced = await window.devkit.officeToPdf(src);
          await window.devkit.copyFile(produced, out);
          setStatus(`已生成 ${baseName(out)}`, 'ok');
        }
      } catch (err) {
        console.error('[pdf] 执行失败', err);
        setStatus(String(err.message || err), 'error');
      } finally {
        setBusy(false);
      }
    }

    btnRun.addEventListener('click', run);

    switchOp('info');
    return () => {
      files = [];
    };
  }
};
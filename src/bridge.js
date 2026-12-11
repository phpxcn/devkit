/**
 * 桥接层：把 Tauri 原生命令与插件能力包装成 `window.devkit`。
 * 工具代码只依赖这一个对象，不直接 import Tauri API。
 */
import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readText, writeText } from '@tauri-apps/plugin-clipboard-manager';

/** 对话框过滤器：Tauri 的 extensions 不能带点 */
function toTauriFilters(filters) {
  if (!Array.isArray(filters)) return undefined;
  return filters
    .filter((f) => f && Array.isArray(f.extensions) && f.extensions.length)
    .map((f) => ({
      name: f.name || 'Files',
      extensions: f.extensions.map((e) => String(e).replace(/^\./, ''))
    }));
}

function toPaths(result) {
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export const devkit = {
  // ---- 文件系统 ----
  readTextFile: (path) => invoke('read_text_file', { path }),
  writeTextFile: (path, contents) => invoke('write_text_file', { path, contents }),
  readBinaryBase64: (path) => invoke('read_binary_base64', { path }),
  writeBinaryBase64: (path, base64) => invoke('write_binary_base64', { path, base64 }),
  pathExists: (path) => invoke('path_exists', { path }),
  fileMeta: (path) => invoke('file_meta', { path }),
  readDir: (path) => invoke('read_dir', { path }),
  tempPath: (ext) => invoke('temp_path', { ext }),
  copyFile: (src, dst) => invoke('copy_file', { src, dst }),

  // ---- 哈希 ----
  hashText: (text, algo = 'sha256') => invoke('hash_text', { text, algo }),
  hashFile: (path, algo = 'sha256') => invoke('hash_file', { path, algo }),

  // ---- PDF ----
  pdf: {
    info: (path) => invoke('pdf_info', { path }),
    merge: (paths, out) => invoke('pdf_merge', { paths, out }),
    split: (path, outDir) => invoke('pdf_split', { path, outDir }),
    extract: (path, ranges, out) => invoke('pdf_extract', { path, ranges, out }),
    removePages: (path, ranges, out) => invoke('pdf_delete_pages', { path, ranges, out }),
    rotate: (path, ranges, degrees, out) => invoke('pdf_rotate', { path, ranges, degrees, out }),
    decrypt: (path, password, out) => invoke('pdf_decrypt', { path, password, out }),
    encrypt: (path, userPassword, ownerPassword, out) =>
      invoke('pdf_encrypt', { path, userPassword, ownerPassword, out }),
    toImages: (path, outDir, range, scale) => invoke('pdf_to_images', { path, outDir, range, scale }),
    toPptx: (path, out, range, scale) => invoke('pdf_to_pptx', { path, out, range, scale }),
    toDocx: (path, out, range) => invoke('pdf_to_docx', { path, out, range }),
    toXlsx: (path, out, range) => invoke('pdf_to_xlsx', { path, out, range }),
    compress: (path, out) => invoke('pdf_compress', { path, out })
  },

  // ---- Excel ----
  xlsx: {
    read: (path, sheet) => invoke('xlsx_read', { path, sheet: sheet ?? null }),
    write: (path, sheets) => invoke('xlsx_write', { path, sheets })
  },

  // ---- 转换 ----
  detectLibreOffice: () => invoke('detect_libreoffice'),
  officeToPdf: (path) => invoke('office_to_pdf', { path }),
  htmlToPdf: (html, pageSize = 'A4') => invoke('html_to_pdf', { html, pageSize }),
  mdToPdf: (markdown, pageSize = 'A4') => invoke('md_to_pdf', { markdown, pageSize }),

  // ---- 对话框 ----
  showOpenDialog: async (options = {}) => {
    const props = options.properties || ['openFile'];
    const res = await open({
      multiple: props.includes('multiSelections'),
      directory: props.includes('openDirectory'),
      filters: toTauriFilters(options.filters),
      defaultPath: options.defaultPath,
      title: options.title
    });
    const filePaths = toPaths(res);
    return { canceled: filePaths.length === 0, filePaths };
  },
  showSaveDialog: async (options = {}) => {
    const res = await save({
      defaultPath: options.defaultPath,
      filters: toTauriFilters(options.filters),
      title: options.title
    });
    return { canceled: !res, filePath: res || '' };
  },

  // ---- 剪贴板 ----
  writeClipboard: (text) => writeText(String(text ?? '')),
  readClipboard: () => readText(),

  // ---- 应用 ----
  getVersion: () => invoke('app_version'),
  /** 用系统默认浏览器打开链接（Rust 侧直接调系统命令，不经 opener 插件的 ACL） */
  openExternal: (url) => invoke('open_external', { url: String(url ?? '') }),
  /** 在文件管理器中定位文件 */
  openPath: (path) => invoke('reveal_path', { path: String(path ?? '') })
};

window.devkit = devkit;

/** 复制助手：`await window.copyToClipboard(text)`，返回是否成功 */
window.copyToClipboard = async (text) => {
  try {
    await writeText(String(text ?? ''));
    return true;
  } catch (err) {
    console.error('[clipboard] 写入失败', err);
    return false;
  }
};
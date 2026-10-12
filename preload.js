const { ipcRenderer } = require('electron');

window.electron = {
  // 剪贴板读写
  writeClipboard: (text) => ipcRenderer.invoke('write-clipboard', text),
  readClipboard: () => ipcRenderer.invoke('read-clipboard'),

  // 文件选择框和保存框
  showOpenDialog: (options) => ipcRenderer.invoke('show-open-dialog', options),
  showSaveDialog: (options) => ipcRenderer.invoke('show-save-dialog', options),

  // 处理外部链接
  openExternal: (url) => ipcRenderer.send('open-external', url),

  // 检查更新（发现新版主进程自动开始下载，状态经 onUpdateState 推送）
  checkForUpdate: () => ipcRenderer.invoke('app:check-update'),

  // 设置页打开时同步当前更新状态（启动时若已发现新版，页面据此自动接续下载）
  getUpdateState: () => ipcRenderer.invoke('app:get-update-state'),

  // available 状态下触发下载
  startUpdate: () => ipcRenderer.invoke('app:start-update'),

  // 取消下载
  cancelUpdate: () => ipcRenderer.send('update-cancel'),

  // 更新状态推送（设置页进度条）；返回取消订阅函数，工具卸载时必须调用避免重复监听
  onUpdateState: (cb) => {
    const handler = (_e, state) => cb(state);
    ipcRenderer.on('update-state', handler);
    return () => ipcRenderer.removeListener('update-state', handler);
  },

  // 应用版本号（设置页“关于”用，跟随 package.json version）
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),

  // PDF 工具箱
  detectLibreOffice: () => ipcRenderer.invoke('pdf-detect-libreoffice'),
  officeToPdf: (filePath) => ipcRenderer.invoke('office-to-pdf', filePath),
  pdfDecryptViaWindow: (filePath) => ipcRenderer.invoke('pdf-decrypt-via-window', filePath),
};

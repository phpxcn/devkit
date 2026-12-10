// 首屏同步应用外观偏好（独立文件以满足 CSP 的 script-src 'self'）
(function () {
  var skin = localStorage.getItem('devkit-skin') || 'default';
  var canvas = { default: '#0e1116', light: '#eef1f5', green: '#ebf0e9', sepia: '#ebdfc9' };
  if (!canvas[skin]) skin = 'default';
  if (skin !== 'default') {
    document.documentElement.classList.add('skin-' + skin);
  }
  document.documentElement.dataset.skin = skin;
  // 窗口底色由皮肤决定，避免深色皮肤启动时闪一下白
  document.documentElement.style.backgroundColor = canvas[skin];

  var fonts = {
    system:
      "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Segoe UI', sans-serif",
    mono:
      "ui-monospace, SFMono-Regular, 'SF Mono', 'JetBrains Mono', Menlo, 'PingFang SC', monospace",
    serif: "'Songti SC', 'Source Han Serif SC', Georgia, 'Times New Roman', serif",
    rounded: "'SF Pro Rounded', 'Yuanti SC', 'Hiragino Sans GB', -apple-system, sans-serif"
  };
  var font = localStorage.getItem('devkit-font');
  if (font && fonts[font]) {
    document.documentElement.style.setProperty('--font-family', fonts[font]);
  }
})();
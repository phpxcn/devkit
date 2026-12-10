// 首屏同步应用外观偏好（独立文件以满足 CSP 的 script-src 'self'）
(function () {
  var skin = localStorage.getItem('devkit-skin');
  if (skin && skin !== 'default') {
    document.documentElement.classList.add('skin-' + skin);
  }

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
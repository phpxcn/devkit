#!/usr/bin/env bash
# 一键出包 + 生成更新清单。
# 版本号只在 package.json 里改（npm version patch / minor / major），tauri 会读同一个值。
set -euo pipefail
cd "$(dirname "$0")/.."

KEY="${DEVKIT_SIGNING_KEY:-$HOME/.tauri/devkit.key}"
if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  if [ ! -f "$KEY" ]; then
    echo "找不到签名私钥：$KEY（可用 DEVKIT_SIGNING_KEY 指定路径）" >&2
    exit 1
  fi
  export TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY")"
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
fi

node scripts/clean-bundle.mjs
npm run build
./node_modules/.bin/tauri build
node scripts/release-meta.mjs

echo
echo "打包完成（macOS）。接下来两条命令："
echo "  1) git add release/latest.json Cargo.lock 2>/dev/null; git commit -m \"release: v$(node -p "require('./package.json').version")\" && git push origin master --tags"
echo "     （推 tag 后 GitHub Actions 会构建 Windows/Linux 并发布到 GitHub Release）"
echo "  2) npm run publish:gitee -- --wait-ci"
echo "     （传 mac 包到 Gitee；等 CI 跑完把 Windows/Linux 条目合并进 latest.json）"

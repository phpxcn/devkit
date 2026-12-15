#!/usr/bin/env node
/**
 * 清理打包产物目录：`tauri build` 不会删旧版本，每个版本都会留下一份
 * 24MB 的更新包 + 25MB 的 dmg，堆十几个版本就是几百 MB。
 *
 * 保留规则：
 *   - 当前 package.json 版本的产物，一份不动
 *   - 再保留一个最近的旧版本（上次发版没传成功时还有得救）
 *   - 其余旧版本、失败残留的 rw.*.dmg 全部删掉
 *
 * 用法：
 *   npm run clean:bundle              # 按上面规则清
 *   npm run clean:bundle -- --dry-run # 只列不删
 *   npm run clean:bundle -- --all     # 连当前版本一起删（要彻底重打时用）
 */
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLE_DMG, BUNDLE_MAC, readVersion } from './release-lib.mjs';

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const ALL = args.includes('--all');
const version = readVersion();

const VERSIONED = /^DevKit_(\d+\.\d+\.\d+)_(?:aarch64|x64)\.(?:app\.(?:tar\.gz|zip)(?:\.sig)?|dmg)$/;
const LEFTOVER = /^rw\..*\.dmg$/;

const mb = (n) => `${(n / 1024 / 1024).toFixed(1)}MB`;

function scan(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => {
      const path = join(dir, name);
      const st = statSync(path);
      return st.isFile() ? { name, path, size: st.size, mtime: st.mtimeMs } : null;
    })
    .filter(Boolean);
}

const files = [...scan(BUNDLE_MAC), ...scan(BUNDLE_DMG)];

const versioned = files.filter((f) => VERSIONED.test(f.name));
const leftovers = files.filter((f) => LEFTOVER.test(f.name));

// 每个版本最后写入时间：哪个版本是「上一个」，按它算
const byVersion = new Map();
for (const f of versioned) {
  const v = VERSIONED.exec(f.name)[1];
  byVersion.set(v, Math.max(byVersion.get(v) ?? 0, f.mtime));
}
const others = [...byVersion.keys()].filter((v) => v !== version).sort((a, b) => byVersion.get(b) - byVersion.get(a));
const keepVersion = ALL ? new Set() : new Set([version, ...(others.slice(0, 1) || [])]);

const doomed = [
  ...versioned.filter((f) => !keepVersion.has(VERSIONED.exec(f.name)[1])),
  ...leftovers,
];

if (!doomed.length) {
  console.log(`产物目录已经很干净（保留 ${[...keepVersion].join(', ') || '无'}）`);
} else {
  const freed = doomed.reduce((s, f) => s + f.size, 0);
  for (const f of doomed) console.log(`${DRY ? '[dry] ' : ''}删除 ${f.name}（${mb(f.size)}）`);
  console.log(`\n共 ${doomed.length} 个文件，${mb(freed)}；保留版本：${[...keepVersion].join(', ') || '无'}`);
  if (!DRY) for (const f of doomed) rmSync(f.path, { force: true });
}

if (keepVersion.size) {
  const kept = versioned.filter((f) => keepVersion.has(VERSIONED.exec(f.name)[1]));
  if (kept.length) console.log(`保留：${kept.map((f) => f.name).join(', ')}`);
}

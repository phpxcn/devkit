#!/usr/bin/env node
/**
 * 发布元数据：从打包产物生成 release/latest.json（updater 的版本清单）。
 *
 * 用法：
 *   npm run release                       # build + tauri build + 本脚本（macOS）
 *   node scripts/release-meta.mjs         # 只重算清单
 *   node scripts/release-meta.mjs --print # 只打印，不落盘
 *
 * 说明：这里写的 url 指向 GitHub Release；`npm run publish:gitee` 会把它改写成
 * Gitee 直链后再上传。命名规则放在 release-lib.mjs，两个脚本共用一份。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  BUNDLE_MAC,
  BUNDLE_WIN,
  DARWIN_TARGET,
  META,
  ROOT,
  ensureMacArtifacts,
  macFileNames,
  readMeta,
  readVersion,
} from './release-lib.mjs';

const version = readVersion();
const repo = 'https://github.com/phpxcn/devkit';
const tag = `v${version}`;
const dl = `${repo}/releases/download/${tag}`;

const platforms = readMeta()?.platforms ?? {};

function addMac() {
  const { tar } = macFileNames(version);
  if (!ensureMacArtifacts(version).ok) return false;
  const want = join(BUNDLE_MAC, tar);
  const oldTar = readdirSync(BUNDLE_MAC).find((f) => f.endsWith('.app.tar.gz') && f !== tar);
  if (oldTar) console.error(`注意：目录里还有旧版本更新包 ${oldTar}`);
  platforms[DARWIN_TARGET] = {
    signature: readFileSync(`${want}.sig`, 'utf8').trim(),
    url: `${dl}/${tar}`,
  };
  return true;
}

function addWindows() {
  const exe = readdirSync(BUNDLE_WIN).find((f) => f.endsWith('-setup.exe'));
  if (!exe) return false;
  const sig = join(BUNDLE_WIN, `${exe}.sig`);
  if (!existsSync(sig)) return false;
  platforms['windows-x86_64'] = {
    signature: readFileSync(sig, 'utf8').trim(),
    url: `${dl}/${basename(exe)}`,
  };
  return true;
}

const got = [addMac(), process.platform === 'win32' ? addWindows() : false].filter(Boolean);

if (!got.length) {
  console.error('没有找到可用的更新包（.app.tar.gz + .sig 或 *-setup.exe + .sig）');
  process.exit(1);
}

const meta = {
  version,
  notes: `DevKit v${version}`,
  pub_date: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
  platforms,
};

const json = `${JSON.stringify(meta, null, 2)}\n`;
if (!process.argv.includes('--print')) {
  mkdirSync(join(ROOT, 'release'), { recursive: true });
  writeFileSync(META, json);
}
console.log(json);
console.error(`写好 ${META}`);
console.error('下一步：npm run publish:gitee -- --wait-ci（上传到 Gitee 并合并 Windows/Linux 条目）');

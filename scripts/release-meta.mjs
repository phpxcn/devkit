#!/usr/bin/env node
/**
 * 发布元数据：从打包产物生成 release/latest.json（updater 的版本清单）。
 *
 * 用法：
 *   TAURI_SIGNING_PRIVATE_KEY=$(cat ~/.tauri/devkit.key) npm run app:build
 *   node scripts/release-meta.mjs            # 生成/更新 release/latest.json
 *   node scripts/release-meta.mjs --print    # 只打印，不落盘
 *
 * 说明：tauri 打出来的更新包叫 DevKit.app.tar.gz（Windows 是 *-setup.exe），
 * 这里统一改名为带版本号的名字，并把 .sig 内容写进 latest.json 的 signature 字段。
 */
import { readFileSync, writeFileSync, existsSync, renameSync, readdirSync, mkdirSync } from 'node:fs';
import { join, basename } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const PKG = join(ROOT, 'package.json');
const BUNDLE_MAC = join(ROOT, 'src-tauri/target/release/bundle/macos');
const BUNDLE_WIN = join(ROOT, 'src-tauri/target/release/bundle/nsis');
const META = join(ROOT, 'release/latest.json');

// 版本唯一来源：package.json（npm version patch 改的就是它，tauri 也从这里读）
const version = JSON.parse(readFileSync(PKG, 'utf8')).version;
if (!version) {
  console.error('package.json 里没有 version');
  process.exit(1);
}
const repo = 'https://github.com/phpxcn/devkit';
const tag = `v${version}`;
const dl = `${repo}/releases/download/${tag}`;

const arch = process.arch === 'arm64' ? 'aarch64' : 'x64';
const target = `darwin-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`;

const platforms = existsSync(META) ? (JSON.parse(readFileSync(META, 'utf8')).platforms ?? {}) : {};

function addEntry(kind, targetKey) {
  if (kind === 'mac') {
    const name = `DevKit_${version}_${arch}.app.tar.gz`;
    const want = join(BUNDLE_MAC, name);
    // tauri 打出来叫 DevKit.app.tar.gz，改名时 .sig 要一起改
    for (const [raw, final] of [
      [join(BUNDLE_MAC, 'DevKit.app.tar.gz'), want],
      [`${join(BUNDLE_MAC, 'DevKit.app.tar.gz')}.sig`, `${want}.sig`],
    ]) {
      if (existsSync(raw) && raw !== final) renameSync(raw, final);
    }
    if (!existsSync(want) || !existsSync(`${want}.sig`)) return false;
    const oldTar = readdirSync(BUNDLE_MAC).find(
      (f) => f.endsWith('.app.tar.gz') && f !== name,
    );
    if (oldTar) console.error(`注意：目录里还有旧版本更新包 ${oldTar}`);
    platforms[targetKey] = {
      signature: readFileSync(`${want}.sig`, 'utf8').trim(),
      url: `${dl}/${name}`,
    };
    return true;
  }
  const exe = readdirSync(BUNDLE_WIN).find((f) => f.endsWith('-setup.exe'));
  if (!exe) return false;
  const sig = join(BUNDLE_WIN, `${exe}.sig`);
  if (!existsSync(sig)) return false;
  platforms[targetKey] = {
    signature: readFileSync(sig, 'utf8').trim(),
    url: `${dl}/${basename(exe)}`,
  };
  return true;
}

const got = [
  addEntry('mac', target),
  process.platform === 'win32' ? addEntry('win', 'windows-x86_64') : false,
].filter(Boolean);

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
console.error(`上传清单：`);
for (const [k, v] of Object.entries(platforms)) console.error(`  ${k}: ${basename(v.url)} (需上传到 ${tag})`);
console.error(`  再加 release/latest.json 作为 Release 附件，供更新检查读取`);

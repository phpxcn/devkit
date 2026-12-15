#!/usr/bin/env node
/**
 * 发布脚本共用的路径与命名规则。
 *
 * 命名只在这里定义一份：release-meta.mjs（生成本地清单）和
 * publish-gitee.mjs（上传到 Gitee）必须引用同一套，否则会出现
 * 「清单里写的文件名」和「实际传上去的文件名」不一致。
 */
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = new URL('..', import.meta.url).pathname;
export const BUNDLE = join(ROOT, 'src-tauri/target/release/bundle');
export const BUNDLE_MAC = join(BUNDLE, 'macos');
export const BUNDLE_DMG = join(BUNDLE, 'dmg');
export const BUNDLE_WIN = join(BUNDLE, 'nsis');
export const META = join(ROOT, 'release/latest.json');

export const ARCH = process.arch === 'arm64' ? 'aarch64' : 'x64';
export const DARWIN_TARGET = `darwin-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`;

export function readVersion() {
  const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
  if (!version) throw new Error('package.json 里没有 version');
  return version;
}

/** 更新包与 dmg 的最终文件名（带版本号与架构）。 */
export function macFileNames(version) {
  return {
    tar: `DevKit_${version}_${ARCH}.app.tar.gz`,
    dmg: `DevKit_${version}_${ARCH}.dmg`,
  };
}

/**
 * tauri 打出来叫 DevKit.app.tar.gz，这里统一改成带版本号的名字，.sig 跟着改。
 * 重复执行是安全的。
 */
export function ensureMacArtifacts(version) {
  const { tar } = macFileNames(version);
  const want = join(BUNDLE_MAC, tar);
  const raw = join(BUNDLE_MAC, 'DevKit.app.tar.gz');
  for (const [from, to] of [
    [raw, want],
    [`${raw}.sig`, `${want}.sig`],
  ]) {
    if (existsSync(from) && from !== to) renameSync(from, to);
  }
  return {
    tarPath: want,
    sigPath: `${want}.sig`,
    ok: existsSync(want) && existsSync(`${want}.sig`),
  };
}

export function readMeta() {
  if (!existsSync(META)) return null;
  try {
    return JSON.parse(readFileSync(META, 'utf8'));
  } catch {
    return null;
  }
}

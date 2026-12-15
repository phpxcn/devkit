#!/usr/bin/env node
/**
 * 把 package.json 的版本同步到 src-tauri/Cargo.toml。
 *
 * 由 npm 的 version 生命周期钩子调用：`npm version patch` 改完 package.json 后
 * 自动跑这里，并把 Cargo.toml 一起放进同一个版本提交。
 *
 * 注意：Cargo.toml 的 version 只是 crate 元数据，不参与应用版本
 * （应用版本来自 tauri.conf.json → ../package.json）。这里同步只是为了防止数字打架。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const cargoPath = join(ROOT, 'src-tauri/Cargo.toml');
const cargo = readFileSync(cargoPath, 'utf8');

const next = cargo.replace(/^version = "[^"]*"$/m, `version = "${version}"`);
if (next === cargo) {
  console.log(`Cargo.toml 版本已是 ${version}`);
} else {
  writeFileSync(cargoPath, next);
  console.log(`Cargo.toml 版本 → ${version}`);
}

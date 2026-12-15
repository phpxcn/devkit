#!/usr/bin/env node
/**
 * 把 macOS 产物发布到 Gitee 发行版，并把 Windows/Linux 的包一起镜像过去。
 *
 * 分工：
 *   macOS       本机 `npm run release` 出包上传（要签名私钥），国内用户从这里更新
 *   Windows/Linux 推 tag 后由 GitHub Actions 构建并签名，本脚本把它们下载下来一起传 Gitee
 *
 * 用法：
 *   npm run publish:gitee                  # 只发 mac；latest.json 也只含 darwin
 *   npm run publish:gitee -- --wait-ci     # 等 CI 发布完，把 win/linux 的包下载并镜像到 Gitee
 *   npm run publish:gitee -- --no-mirror   # 只合并 win/linux 条目（url 仍指向 GitHub），不传它们的包
 *   npm run publish:gitee -- --dry-run     # 只打印计划，不写文件
 *   npm run publish:gitee -- --print       # 只打印将要写入的 latest.json
 *
 * 环境变量：
 *   GITEE_TOKEN        Gitee 私人令牌（勾 projects 权限）；也可写到 ~/.config/devkit/gitee-token
 *   GITEE_OWNER/REPO   默认 phpxcn / devkit
 *   GITHUB_REPO        默认 phpxcn/devkit（用于取 CI 产出的 latest.json 与产物）
 *   GITEE_API_BASE     默认 https://gitee.com/api/v5（测试时可指向本地 mock）
 *   GITHUB_RELEASES_BASE  默认 https://github.com/<repo>/releases
 */
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BUNDLE_DMG,
  DARWIN_TARGET,
  META,
  ROOT,
  ensureMacArtifacts,
  macFileNames,
  readMeta,
  readVersion,
} from './release-lib.mjs';

const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const DRY = has('--dry-run');
const PRINT_ONLY = has('--print');
const MERGE_CI = has('--merge-ci') || has('--wait-ci') || DRY;
const WAIT_CI = has('--wait-ci');
// 合并 CI 清单的同时，默认把 win/linux 的安装包也搬上 Gitee：国内直连 GitHub 下 20~30MB 基本拿不动
const MIRROR_CI = MERGE_CI && !has('--no-mirror');
const WAIT_MINUTES = Number((args.find((a) => a.startsWith('--wait-min=')) || '').split('=')[1] || 25);
// Gitee 附件单文件上限 100MB（按 100*1024*1024 字节算），超了接口会直接拒
const GITEE_MAX_ATTACH = 100 * 1024 * 1024;

const OWNER = process.env.GITEE_OWNER || 'phpxcn';
const REPO = process.env.GITEE_REPO || 'devkit';
const GH_REPO = process.env.GITHUB_REPO || 'phpxcn/devkit';
const API = (process.env.GITEE_API_BASE || 'https://gitee.com/api/v5').replace(/\/$/, '');
const GH_RELEASES = (process.env.GITHUB_RELEASES_BASE || `https://github.com/${GH_REPO}/releases`).replace(/\/$/, '');

const log = (...m) => console.error(...m);
const fail = (msg) => {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
};

function readToken() {
  const fromEnv = (process.env.GITEE_TOKEN || '').trim();
  if (fromEnv) return fromEnv;
  const file = join(homedir(), '.config/devkit/gitee-token');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  return '';
}

const token = readToken();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 调 Gitee OpenAPI；5xx / 网络错误重试三次，401/403 直接给出可读原因。 */
async function api(path, { method = 'GET', body, retries = 3 } = {}) {
  const url = `${API}${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`;
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 401 || res.status === 403) {
        fail(`Gitee 拒绝访问（${res.status}）：令牌无效，或没有勾选 projects 权限。`);
      }
      if (res.status >= 500) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) {
        const reason = data?.message || data?.error || text.slice(0, 200);
        throw Object.assign(new Error(`HTTP ${res.status} ${reason}`), { fatal: res.status < 500 });
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (err.fatal) fail(`Gitee 接口报错：${err.message}`);
      if (attempt < retries) await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  fail(`Gitee 接口连续失败：${lastErr?.message}`);
  return null;
}

/** 上传一个附件（multipart）。令牌走表单字段，避免超长 query。 */
async function uploadFile(releaseId, filePath, name) {
  const buf = readFileSync(filePath);
  const form = new FormData();
  form.append('access_token', token);
  form.append('file', new Blob([buf]), name);
  const res = await fetch(`${API}/repos/${OWNER}/${REPO}/releases/${releaseId}/attach_files`, {
    method: 'POST',
    body: form,
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const text = await res.text();
  if (!res.ok) fail(`上传 ${name} 失败：HTTP ${res.status} ${text.slice(0, 200)}`);
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* 有的网关返回空体，忽略 */
  }
  return data;
}

/** tag 必须已经在 Gitee 上，否则发行版建不起来（常见于忘了 push --tags）。 */
function assertTagOnGitee(tag) {
  const out = execFileSync('git', ['ls-remote', `https://gitee.com/${OWNER}/${REPO}.git`, `refs/tags/${tag}`], {
    encoding: 'utf8',
  });
  if (!out.trim()) fail(`Gitee 上还没有 ${tag}。先 push：git push origin master --tags`);
}

async function findRelease(tag) {
  for (let page = 1; page <= 5; page += 1) {
    const list = await api(`/repos/${OWNER}/${REPO}/releases?per_page=100&page=${page}`);
    if (!Array.isArray(list) || !list.length) return null;
    const hit = list.find((r) => r.tag_name === tag);
    if (hit) return hit;
    if (list.length < 100) return null;
  }
  return null;
}

async function ensureRelease(tag, version, assetNames) {
  if (DRY) {
    log(`[dry] 复用或新建发行版 ${tag}`);
    return { id: 'dry', tag_name: tag };
  }
  const existing = await findRelease(tag);
  if (existing) {
    log(`发行版已存在：${tag}（id=${existing.id}）`);
    return existing;
  }
  const created = await api(`/repos/${OWNER}/${REPO}/releases`, {
    method: 'POST',
    body: {
      tag_name: tag,
      name: `DevKit ${tag}`,
      target_commitish: 'master',
      prerelease: false,
      body: [
        `DevKit ${version}`,
        '',
        'macOS：`DevKit_<版本>_aarch64.dmg` 安装，`*.app.tar.gz` 供应用内自动更新。',
        'Windows：`DevKit_<版本>_x64-setup.exe` 安装。',
        'Linux：`.deb` 安装，`.AppImage` 免安装。',
        'Windows / Linux 的包由 GitHub Actions 构建（同一 tag），此处为镜像，方便国内直连下载。',
        '',
        '附件：',
        ...assetNames.map((n) => `- ${n}`),
      ].join('\n'),
    },
  });
  log(`已新建发行版：${tag}（id=${created.id}）`);
  return created;
}

/** 同名附件不能直接覆盖，先删再传，保证重跑幂等。 */
async function replaceAttachment(releaseId, filePath, name) {
  if (DRY) {
    const size = filePath ? statSync(filePath).size : 0;
    log(`[dry] 上传 ${name}${size ? `（${(size / 1024 / 1024).toFixed(1)}MB）` : ''}，同名旧附件会先删`);
    return;
  }
  const size = statSync(filePath).size;
  const list = await api(`/repos/${OWNER}/${REPO}/releases/${releaseId}/attach_files`);
  const hit = Array.isArray(list) ? list.find((a) => a.name === name) : null;
  if (hit && hit.size === size && !has('--force')) {
    log(`  ${name} 已在，大小一致，跳过（要重传加 --force）`);
    return;
  }
  if (hit) {
    await api(`/repos/${OWNER}/${REPO}/releases/${releaseId}/attach_files/${hit.id}`, { method: 'DELETE' });
    log(`  已删同名旧附件 ${name}`);
  }
  const up = await uploadFile(releaseId, filePath, name);
  const got = up?.size ?? size;
  if (got !== size) fail(`${name} 上传后大小不一致：本地 ${size}，远端 ${got}`);
  log(`  已上传 ${name}（${(size / 1024 / 1024).toFixed(1)}MB）`);
}

/** 取 CI 产出的 latest.json（只有 publish job 跑完、正式发布后才可访问）。 */
async function fetchCiMeta(tag) {
  const url = `${GH_RELEASES}/download/${tag}/latest.json`;
  const deadline = Date.now() + WAIT_MINUTES * 60_000;
  let announced = false;
  for (;;) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        const meta = await res.json();
        log(`已取到 CI 清单：${url}`);
        return meta;
      }
      if (res.status !== 404) log(`取 CI 清单失败（HTTP ${res.status}），稍后重试`);
    } catch (err) {
      log(`取 CI 清单出错：${err.message}`);
    }
    if (!WAIT_CI || Date.now() > deadline) return null;
    if (!announced) {
      log(`等 GitHub CI 发布 ${tag}（最多 ${WAIT_MINUTES} 分钟，每 30 秒查一次）…`);
      announced = true;
    }
    await sleep(30_000);
  }
}

/** 预检体积：Gitee 拒收超限文件，先探明大小再决定下不下载。 */
async function probeSize(url) {
  try {
    const res = await fetch(url, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(30_000) });
    if (!res.ok) return null;
    const len = Number(res.headers.get('content-length') || 0);
    return len > 0 ? len : null;
  } catch {
    return null;
  }
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
  return statSync(dest).size;
}

/**
 * 把 latest.json 里指向 GitHub 的 win/linux 产物拉到本地，准备一起传 Gitee。
 * 同一个包可能被多个条目引用（windows-x86_64 与 windows-x86_64-nsis 共用一个 exe），按 URL 去重。
 */
async function stageCiArtifacts(platforms, giteeDl) {
  const byUrl = new Map();
  for (const [key, val] of Object.entries(platforms)) {
    if (key.startsWith('darwin') || !val?.url || val.url.startsWith(giteeDl)) continue;
    const name = basename(decodeURIComponent(new URL(val.url).pathname));
    const entry = byUrl.get(val.url) || { name, keys: [] };
    entry.keys.push(key);
    byUrl.set(val.url, entry);
  }
  if (!byUrl.size) return [];

  const dir = mkdtempSync(join(tmpdir(), 'devkit-ci-'));
  const staged = [];
  for (const [url, entry] of byUrl) {
    const size = await probeSize(url);
    if (size && size > GITEE_MAX_ATTACH) {
      log(`  跳过 ${entry.name}：${(size / 1024 / 1024).toFixed(1)}MB 超过 Gitee 单文件 100MB 上限，该条目继续走 GitHub`);
      continue;
    }
    if (DRY) {
      log(`[dry] 下载 ${entry.name}${size ? `（${(size / 1024 / 1024).toFixed(1)}MB）` : ''} 并传 Gitee`);
      staged.push({ path: null, name: entry.name, keys: entry.keys });
      continue;
    }
    const dest = join(dir, entry.name);
    try {
      const got = await download(url, dest);
      log(`  已取到 CI 产物 ${entry.name}（${(got / 1024 / 1024).toFixed(1)}MB）`);
      staged.push({ path: dest, name: entry.name, keys: entry.keys });
    } catch (err) {
      log(`  下载 ${entry.name} 失败：${err.message}，该条目继续走 GitHub`);
    }
  }
  return staged;
}

async function main() {
  const version = readVersion();
  const tag = `v${version}`;
  const { tar, dmg } = macFileNames(version);
  const giteeDl = `https://gitee.com/${OWNER}/${REPO}/releases/download/${tag}`;

  if (!token && !DRY && !PRINT_ONLY) {
    fail(`缺少 Gitee 令牌。任选一种：
  export GITEE_TOKEN=xxxxx
  mkdir -p ~/.config/devkit && echo xxxxx > ~/.config/devkit/gitee-token && chmod 600 ~/.config/devkit/gitee-token`);
  }

  const art = ensureMacArtifacts(version);
  if (!art.ok) fail(`没有找到 ${tar} 或 ${tar}.sig，先在 src-tauri 目录用带签名的 tauri build 出包（npm run release）`);
  const dmgPath = join(BUNDLE_DMG, dmg);
  if (!existsSync(dmgPath)) log(`注意：没有 ${dmg}，本次只发更新包，安装包需要用户走 GitHub 或旧版 dmg`);

  const signature = readFileSync(art.sigPath, 'utf8').trim();
  const platforms = {
    [DARWIN_TARGET]: { signature, url: `${giteeDl}/${tar}` },
  };

  log(`\n版本 ${version} → ${tag}`);
  log(`发行版页面：https://gitee.com/${OWNER}/${REPO}/releases/tag/${tag}`);

  // 其它平台：优先取 CI 的清单；取不到时只沿用「同版本」的旧条目，绝不跨版本混用签名
  if (MERGE_CI) {
    const ci = await fetchCiMeta(tag);
    if (ci?.platforms) {
      for (const [key, val] of Object.entries(ci.platforms)) {
        if (key.startsWith('darwin')) continue;
        platforms[key] = val;
        log(`合并 CI 平台条目：${key} → ${val.url.split('/').pop()}`);
      }
    } else {
      log('没有取到 CI 清单：latest.json 暂时只含 darwin（Windows/Linux 用户这期间收不到更新提示）');
    }
  }
  const prev = readMeta();
  if (prev?.version === version && prev.platforms) {
    for (const [key, val] of Object.entries(prev.platforms)) {
      if (!key.startsWith('darwin') && !platforms[key]) platforms[key] = val;
    }
  }

  // win/linux 的包搬一份到 Gitee，latest.json 里的地址才能改成国内直链
  let staged = [];
  if (MIRROR_CI) {
    staged = await stageCiArtifacts(platforms, giteeDl);
    for (const item of staged) {
      for (const key of item.keys) platforms[key] = { ...platforms[key], url: `${giteeDl}/${item.name}` };
    }
  }

  const meta = {
    version,
    notes: `DevKit v${version}`,
    pub_date: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    platforms,
  };
  const metaJson = `${JSON.stringify(meta, null, 2)}\n`;

  if (PRINT_ONLY) {
    process.stdout.write(metaJson);
    return;
  }

  const files = [
    ...(existsSync(dmgPath) ? [{ path: dmgPath, name: dmg }] : []),
    { path: art.tarPath, name: tar },
    { path: art.sigPath, name: `${tar}.sig` },
    ...staged,
  ];

  assertTagOnGitee(tag);
  const release = await ensureRelease(tag, version, [...files.map((f) => f.name), 'latest.json']);

  for (const f of files) await replaceAttachment(release.id, f.path, f.name);

  if (DRY) {
    log('[dry] 写入 release/latest.json 并上传 latest.json');
    process.stdout.write(metaJson);
    return;
  }

  mkdirSync(join(ROOT, 'release'), { recursive: true });
  writeFileSync(META, metaJson);
  await replaceAttachment(release.id, META, 'latest.json');

  console.log(`\n发布完成：${tag}`);
  console.log(`更新检查地址：https://gitee.com/${OWNER}/${REPO}/raw/master/release/latest.json`);
  const onGitee = Object.entries(platforms).filter(([, v]) => v.url.startsWith(giteeDl)).map(([k]) => k);
  const onGithub = Object.entries(platforms).filter(([, v]) => !v.url.startsWith(giteeDl)).map(([k]) => k);
  console.log(`Gitee 直链：${onGitee.join(', ')}`);
  if (onGithub.length) console.log(`仍指向 GitHub：${onGithub.join(', ')}（体积超 100MB 或下载失败）`);
  if (!Object.keys(platforms).some((k) => !k.startsWith('darwin'))) {
    console.log('提示：Windows/Linux 条目还没合并，等 CI 跑完再执行一次 npm run publish:gitee -- --wait-ci');
  }
  console.log('别忘了提交清单：git add release/latest.json && git commit -m "release: ' + tag + '" && git push origin master');
}

main().catch((err) => fail(err.stack || err.message));

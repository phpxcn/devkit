/**
 * 皮肤：唯一事实来源。
 *
 * 加一套皮肤 = 这里加一项 + styles.css 里加一组 `.skin-<id>` 变量，其他地方不用动。
 * 之前的问题就是外壳只认「浅色/深色」两套，点底栏按钮会把 skin-light 叠到 skin-green 上，
 * 两套变量互相覆盖，出来就是花的。
 */
import { getCurrentWindow } from '@tauri-apps/api/window';

export const SKINS = [
  { id: 'default', name: '深邃', tone: 'dark' },
  { id: 'light', name: '雾白', tone: 'light' },
  { id: 'green', name: '青禾', tone: 'light' },
  { id: 'sepia', name: '暖褐', tone: 'light' }
];

const STORAGE_KEY = 'devkit-skin';
const SKIN_IDS = SKINS.map((s) => s.id);
const EVENT = 'devkit:skinchange';

export function getSkin() {
  const saved = localStorage.getItem(STORAGE_KEY);
  return SKIN_IDS.includes(saved) ? saved : 'default';
}

export function getSkinMeta(id = getSkin()) {
  return SKINS.find((s) => s.id === id) || SKINS[0];
}

/** 原生窗口标题栏跟着皮肤走，浅色皮肤不该顶一条深色标题栏 */
async function syncNativeTheme(skin) {
  if (!window.__TAURI_INTERNALS__) return;
  try {
    await getCurrentWindow().setTheme(skin.tone === 'dark' ? 'dark' : 'light');
  } catch (err) {
    console.warn('[skin] 标题栏外观同步失败', err);
  }
}

export function applySkin(id, { persist = true } = {}) {
  const skin = getSkinMeta(id);
  const root = document.documentElement;

  SKIN_IDS.forEach((key) => {
    if (key !== 'default') root.classList.remove(`skin-${key}`);
  });
  if (skin.id !== 'default') root.classList.add(`skin-${skin.id}`);
  root.dataset.skin = skin.id;

  // 首帧由 public/theme.js 写的画布底色是内联样式，切皮肤时要同步更新，
  // 否则深浅互切之后卡片周围的底色还停在上一个皮肤
  const canvas = getComputedStyle(root).getPropertyValue('--bg-primary').trim();
  if (canvas) root.style.backgroundColor = canvas;

  if (persist) localStorage.setItem(STORAGE_KEY, skin.id);
  syncNativeTheme(skin);
  syncControls(skin.id);
  document.dispatchEvent(new CustomEvent(EVENT, { detail: skin.id }));
  return skin.id;
}

/** 页面上所有「皮肤按钮」的高亮与按钮文案统一在这里更新 */
function syncControls(id) {
  document.querySelectorAll('.skin-option, .skin-swatch').forEach((el) => {
    const selected = el.dataset.skin === id;
    el.classList.toggle('active', selected);
    if (el.classList.contains('skin-swatch')) el.setAttribute('aria-pressed', String(selected));
  });

  const label = document.getElementById('theme-label');
  if (label) label.textContent = getSkinMeta(id).name;

  const toggle = document.getElementById('theme-toggle');
  if (toggle) toggle.title = `当前：${getSkinMeta(id).name}，点击切换主题`;
}

export function onSkinChange(handler) {
  const bound = (e) => handler(e.detail);
  document.addEventListener(EVENT, bound);
  return () => document.removeEventListener(EVENT, bound);
}

/** 底栏按钮：弹出一列皮肤，选完即关 */
function buildMenu() {
  const host = document.getElementById('skin-menu');
  if (!host || host.childElementCount) return host;
  SKINS.forEach((skin) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'skin-option';
    item.dataset.skin = skin.id;

    const chip = document.createElement('span');
    chip.className = 'skin-chip';
    chip.dataset.skin = skin.id;

    const name = document.createElement('span');
    name.className = 'skin-option-name';
    name.textContent = skin.name;

    const check = document.createElement('span');
    check.className = 'skin-option-check';
    check.textContent = '✓';

    item.append(chip, name, check);
    item.addEventListener('click', () => {
      applySkin(skin.id);
      closeMenu();
    });
    host.appendChild(item);
  });
  return host;
}

function closeMenu() {
  const host = document.getElementById('skin-menu');
  const toggle = document.getElementById('theme-toggle');
  if (host) host.hidden = true;
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}

function openMenu() {
  const host = buildMenu();
  const toggle = document.getElementById('theme-toggle');
  if (!host) return;
  host.hidden = false;
  if (toggle) toggle.setAttribute('aria-expanded', 'true');
}

/** 外壳初始化：应用已保存皮肤 + 接好底栏菜单 */
export function initSkin() {
  applySkin(getSkin(), { persist: false });

  const toggle = document.getElementById('theme-toggle');
  const host = buildMenu();
  if (!toggle || !host) return;

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    if (host.hidden) openMenu();
    else closeMenu();
  });

  document.addEventListener('click', (e) => {
    if (!host.hidden && !host.contains(e.target)) closeMenu();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMenu();
  });
}
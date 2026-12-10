/**
 * 拖放入库：统一走 Tauri 原生的文件拖放事件。
 *
 * 为什么不用 HTML5 的 drop：webview 里 `File` 对象拿不到本地绝对路径，
 * Tauri 窗口又默认拦下系统拖放自己处理，导致 dragover/drop 常常收不到。
 * 原生事件直接给路径数组，三平台一致。
 */

function toCssPoint(pos) {
  if (!pos) return null;
  const dpr = window.devicePixelRatio || 1;
  return { x: pos.x / dpr, y: pos.y / dpr };
}

function pointInZone(zone, pos) {
  const p = toCssPoint(pos);
  if (!p) return null;
  const r = zone.getBoundingClientRect();
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.zone     高亮与命中判定的区域
 * @param {(paths: string[]) => void} opts.onFiles 命中的文件路径
 * @param {(active: boolean) => void} [opts.onState] 可选的额外状态回调
 * @returns {Promise<() => void>} 解绑函数
 */
export async function bindDropZone({ zone, onFiles, onState }) {
  if (!zone || typeof window === 'undefined') return () => {};
  if (!window.__TAURI_INTERNALS__) return () => {};

  let active = false;
  function setActive(next) {
    if (next === active) return;
    active = next;
    zone.classList.toggle('dragover', next);
    onState?.(next);
  }

  let unlisten = () => {};
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    unlisten = await getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'leave') {
        setActive(false);
        return;
      }
      if (payload.type === 'enter' || payload.type === 'over') {
        setActive(pointInZone(zone, payload.position) !== false);
        return;
      }
      if (payload.type === 'drop') {
        // 每个工具页同一时间只挂一个拖放区，坐标又可能因平台而异，
        // 所以这里不做命中过滤：拖进窗口就算数，避免"拖了没反应"。
        setActive(false);
        const paths = (payload.paths || []).filter(Boolean);
        if (paths.length) onFiles(paths);
      }
    });
  } catch (err) {
    console.warn('[devkit] 拖放监听注册失败', err);
  }

  // 浏览器预览（没有 Tauri）时的降级：让原点选区域至少能高亮
  const over = (e) => {
    e.preventDefault();
    if (!window.__TAURI_INTERNALS__) setActive(true);
  };
  const leave = () => setActive(false);
  const drop = (e) => {
    e.preventDefault();
    setActive(false);
  };
  zone.addEventListener('dragover', over);
  zone.addEventListener('dragleave', leave);
  zone.addEventListener('drop', drop);

  return () => {
    unlisten?.();
    zone.removeEventListener('dragover', over);
    zone.removeEventListener('dragleave', leave);
    zone.removeEventListener('drop', drop);
  };
}

module.exports = {
    // 已下线皮肤的迁移映射：暗夜/赛博 → 护眼皮肤
    LEGACY_SKINS: { midnight: 'green', cyberpunk: 'sepia' },

    init: function() {
        const skinOpts = document.querySelectorAll('.skin-opt');
        const fontSelect = document.getElementById('font-select');
        const body = document.body;

        // --- 1. 皮肤切换 ---
        skinOpts.forEach(opt => {
            opt.addEventListener('click', () => {
                const skin = opt.getAttribute('data-skin');
                
                // 更新 UI 状态 (边框高亮)
                skinOpts.forEach(t => {
                    t.querySelector('div').style.transform = 'scale(1)';
                    t.querySelector('div').style.boxShadow = 'none';
                });
                opt.querySelector('div').style.transform = 'scale(1.1)';
                opt.querySelector('div').style.boxShadow = '0 0 15px rgba(255,255,255,0.1)';

                // 应用全局皮肤类（顺带清理历史遗留皮肤类）
                body.classList.remove('skin-light', 'skin-green', 'skin-sepia', 'skin-midnight', 'skin-cyberpunk');
                if (skin !== 'default') {
                    body.classList.add(`skin-${skin}`);
                }
                
                // 保存到本地
                localStorage.setItem('devkit-skin', skin);
            });
        });

        // --- 2. 字体偏好切换 ---
        fontSelect?.addEventListener('change', () => {
            const fontType = fontSelect.value;
            let fontFamily = "'SF Pro Text', 'Inter', sans-serif";
            
            if (fontType === 'mono') {
                fontFamily = "'Fira Code', 'JetBrains Mono', 'ui-monospace', monospace";
            } else if (fontType === 'serif') {
                fontFamily = "Georgia, 'Times New Roman', serif";
            } else if (fontType === 'rounded') {
                fontFamily = "system-ui, -apple-system, sans-serif";
            }

            document.documentElement.style.setProperty('--font-family', fontFamily);
            localStorage.setItem('devkit-font-pref', fontType);
        });

        // --- 3. 初始化加载状态 ---
        const rawSkin = localStorage.getItem('devkit-skin') || 'default';
        const savedSkin = this.LEGACY_SKINS[rawSkin] || rawSkin;
        const activeOpt = Array.from(skinOpts).find(opt => opt.getAttribute('data-skin') === savedSkin);
        if (activeOpt) activeOpt.click();

        const savedFont = localStorage.getItem('devkit-font-pref');
        if (savedFont && fontSelect) {
            fontSelect.value = savedFont;
            const event = new Event('change');
            fontSelect.dispatchEvent(event);
        }

        // “关于”版本号：从主进程取 package.json 的 version，避免页面写死
        window.electron.getAppVersion?.().then(v => {
            const el = document.getElementById('app-version');
            if (el && v) el.textContent = `版本 v${v} (Stable)`;
        });

        // --- 更新进度（状态机渲染，内嵌按钮下方；全程无弹窗、不显示下载地址）---
        const btn = document.getElementById('btn-check-update');
        const panel = document.getElementById('update-panel');
        const $msg = document.getElementById('update-msg');
        const $track = document.getElementById('update-track');
        const $bar = document.getElementById('update-bar');
        const $meta = document.getElementById('update-meta');
        const $percent = document.getElementById('update-percent');
        const $size = document.getElementById('update-size');
        const $speed = document.getElementById('update-speed');
        const $actions = document.getElementById('update-actions');
        const $retry = document.getElementById('btn-update-retry');
        const $cancel = document.getElementById('btn-update-cancel');

        const BUSY_PHASES = ['checking', 'available', 'preparing', 'downloading', 'verifying', 'installing'];
        let currentPhase = 'idle';
        let hideTimer = null;

        const fmtMB = (b) => (b / 1048576).toFixed(1);

        const render = (s) => {
            if (!s || !panel) return;
            clearTimeout(hideTimer);
            currentPhase = s.phase || 'idle';

            // 每次渲染先复位，再按 phase 打开需要的部分
            panel.style.display = 'block';
            $track.style.display = 'none';
            $meta.style.display = 'none';
            $actions.style.display = 'none';
            $retry.style.display = 'none';
            $cancel.style.display = 'none';
            $msg.style.color = 'var(--text-secondary)';
            btn.disabled = BUSY_PHASES.includes(currentPhase);
            btn.textContent = currentPhase === 'checking' ? '检查中…' : '检查更新';

            switch (currentPhase) {
                case 'checking':
                    $msg.textContent = '正在检查更新…';
                    break;
                case 'available':
                    $msg.textContent = `发现新版本 v${s.version}，准备下载…`;
                    break;
                case 'preparing':
                    $msg.textContent = s.message || '正在准备下载…';
                    break;
                case 'downloading': {
                    $msg.textContent = s.message || '正在下载更新…';
                    $track.style.display = 'block';
                    $meta.style.display = 'flex';
                    $actions.style.display = 'block';
                    $cancel.style.display = 'inline-block';
                    const pct = Math.max(0, Math.min(100, s.percent || 0));
                    $bar.style.width = `${pct}%`;
                    $percent.textContent = `${Math.round(pct)}%`;
                    $size.textContent = s.total ? `${fmtMB(s.loaded || 0)} / ${fmtMB(s.total)} MB` : '';
                    $speed.textContent = s.speedText || '';
                    break;
                }
                case 'verifying':
                    $msg.textContent = '下载完成，正在校验 SHA256…';
                    $track.style.display = 'block';
                    $bar.style.width = '100%';
                    break;
                case 'installing':
                    $msg.textContent = '校验通过，正在安装并重启…';
                    $track.style.display = 'block';
                    $bar.style.width = '100%';
                    break;
                case 'latest':
                    $msg.textContent = `当前已是最新版本 (v${s.version})`;
                    hideTimer = setTimeout(() => { panel.style.display = 'none'; }, 3000);
                    break;
                case 'error':
                    $msg.textContent = `更新失败：${s.message || '未知错误'}`;
                    $msg.style.color = 'var(--danger)';
                    $actions.style.display = 'block';
                    $retry.style.display = 'inline-block';
                    break;
                case 'idle':
                default:
                    panel.style.display = 'none';
                    currentPhase = 'idle';
            }
        };

        // 订阅主进程状态推送；工具卸载时取消订阅，避免重复进入设置页造成监听叠加
        const offState = window.electron.onUpdateState?.(render);
        window.onToolUnload = () => {
            clearTimeout(hideTimer);
            if (offState) offState();
        };

        // 手动检查：发现新版后主进程自动开始下载，UI 完全由状态推送驱动
        btn?.addEventListener('click', () => {
            if (BUSY_PHASES.includes(currentPhase)) return;
            window.electron.checkForUpdate();
        });

        // 失败重试：重新走一遍检查（有新版即自动下载）
        $retry?.addEventListener('click', () => {
            window.electron.checkForUpdate();
        });

        // 取消下载（主进程中止后会把状态置回 idle）
        $cancel?.addEventListener('click', () => {
            window.electron.cancelUpdate();
        });

        // 进入设置页时同步已有状态：下载中则接续显示进度；启动检查已发现新版则自动开始下载
        window.electron.getUpdateState?.().then((s) => {
            if (!s || s.phase === 'idle') return;
            render(s);
            if (s.phase === 'available') window.electron.startUpdate?.();
        });
    },

    // 静态方法：供全局初始化时调用
    applySavedSettings: function() {
        const body = document.body;
        const savedSkin = localStorage.getItem('devkit-skin');
        if (savedSkin && savedSkin !== 'default') {
            const migrated = this.LEGACY_SKINS[savedSkin] || savedSkin;
            body.classList.add(`skin-${migrated}`);
        }
        
        const savedFont = localStorage.getItem('devkit-font-pref');
        if (savedFont) {
            let fontFamily = "'SF Pro Text', 'Inter', sans-serif";
            if (savedFont === 'mono') fontFamily = "'Fira Code', 'JetBrains Mono', monospace";
            else if (savedFont === 'serif') fontFamily = "Georgia, serif";
            document.documentElement.style.setProperty('--font-family', fontFamily);
        }
    }
};

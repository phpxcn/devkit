export default {
    init: function () {
        // ────────────────── 引用 ──────────────────
        const input = document.getElementById('cron-input');
        const preset = document.getElementById('cron-preset');
        const btnParse = document.getElementById('btn-parse-cron');
        const btnClear = document.getElementById('btn-clear-cron');
        const btnCopy = document.getElementById('btn-copy-cron');
        const countSel = document.getElementById('cron-count');
        const descBox = document.getElementById('cron-desc');
        const nextList = document.getElementById('cron-next-list');
        const errorBox = document.getElementById('cron-error');
        const statusBadge = document.getElementById('cron-status-badge');

        // ────────────────── 工具函数 ──────────────────
        function setBadge(kind, text) {
            statusBadge.className = 'status-badge ' + (kind ? 'badge-' + kind : '');
            statusBadge.textContent = text || '';
        }
        function showError(msg) {
            errorBox.style.display = 'block';
            errorBox.textContent = msg;
            descBox.innerHTML = '<span style="color: var(--text-dim);">—</span>';
            nextList.innerHTML = '<div class="empty-state" style="min-height: 120px;">表达式无效</div>';
        }
        function clearError() { errorBox.style.display = 'none'; errorBox.textContent = ''; }

        function pad2(n) { return String(n).padStart(2, '0'); }
        function fmt(dt) {
            const wd = ['日', '一', '二', '三', '四', '五', '六'][dt.getDay()];
            return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())} 周${wd}`;
        }
        function fmtIso(dt) {
            return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}T${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
        }

        // ────────────────── Cron 字段解析（核心） ──────────────────
        // 解析单个字段表达式为允许的数值 Set。min/max 为字段合法区间。
        // 支持: *  n  a,b,c  a-b  */n  a-b/n  a-n (自动判断左闭右闭)
        function parseField(expr, min, max, allowQuestion) {
            if (allowQuestion && (expr === '?' || expr === '')) return parseField('*', min, max);
            if (expr === '*' || expr === '?') {
                const s = new Set();
                for (let i = min; i <= max; i++) s.add(i);
                return s;
            }
            const s = new Set();
            const parts = String(expr).split(',');
            for (const part of parts) {
                let body = part.trim();
                let step = 1;
                const slashIdx = body.indexOf('/');
                if (slashIdx >= 0) {
                    step = parseInt(body.slice(slashIdx + 1), 10);
                    if (isNaN(step) || step <= 0) throw new Error(`步长无效: "${part}"`);
                    body = body.slice(0, slashIdx);
                }
                let from, to;
                if (body === '*') {
                    from = min; to = max;
                } else {
                    const dashIdx = body.indexOf('-');
                    if (dashIdx >= 0) {
                        from = parseInt(body.slice(0, dashIdx), 10);
                        to = parseInt(body.slice(dashIdx + 1), 10);
                    } else {
                        from = parseInt(body, 10);
                        to = (slashIdx >= 0) ? max : from; // a/b 等价于 a-max 步长 b
                    }
                    if (isNaN(from) || isNaN(to)) throw new Error(`值无效: "${part}"`);
                }
                if (from < min || to > max || from > to) {
                    throw new Error(`范围越界: "${part}" (允许 ${min}-${max})`);
                }
                for (let v = from; v <= to; v += step) s.add(v);
            }
            return s;
        }

        // 解析整段表达式, 返回 5 个 Set (min/hour/day/month/wday)
        // 周字段规范: 0/7 都代表周日, 这里统一到 0-6
        function parseCron(expr) {
            const tokens = String(expr).trim().split(/\s+/);
            if (tokens.length !== 5) throw new Error('必须为 5 个字段（分 时 日 月 周）, 实际 ' + tokens.length + ' 个');
            const [m, h, d, mo, w] = tokens;
            const minSet  = parseField(m, 0, 59, false);
            const hourSet = parseField(h, 0, 23, false);
            const daySet  = parseField(d, 1, 31, true);
            const monSet  = parseField(mo, 1, 12, false);
            let   wdaySet = parseField(w, 0, 7, true);
            // 7 -> 0（周日）
            if (wdaySet.has(7)) { wdaySet.delete(7); wdaySet.add(0); }
            return {
                raw: { m, h, d, mo, w },
                min: minSet, hour: hourSet, day: daySet, month: monSet, wday: wdaySet,
                hasQDay:  (d === '?'),
                hasQWday: (w === '?')
            };
        }

        // ────────────────── 计算下次匹配时间 ──────────────────
        // 策略: 从 start 的下一分钟开始遍历, 逐个 min 匹配。为避免死循环, 限制最多搜索 3 年。
        function nextMatches(cron, start, n) {
            const results = [];
            const d = new Date(start.getTime());
            // 重置到下一分钟 00 秒, 从下一分钟开始算第一个候选
            d.setSeconds(0, 0);
            d.setMinutes(d.getMinutes() + 1);
            const limit = new Date(start.getTime() + 365 * 3 * 24 * 3600 * 1000); // 3 年上限
            let steps = 0;
            while (results.length < n && d < limit) {
                steps++;
                if (steps > 1_000_000) break; // 安全硬上限
                const mn  = d.getMinutes();
                const hr  = d.getHours();
                const dy  = d.getDate();
                const mo  = d.getMonth() + 1;
                const wd  = d.getDay();
                // 字段是否匹配 (日/周 遵循 Unix cron: 当两者都是 * 时, 任一匹配即通过; 任一被限制时取交集(AND))
                const mMatch = cron.min.has(mn);
                const hMatch = cron.hour.has(hr);
                const monMatch = cron.month.has(mo);
                let dwMatch;
                const dayLimited  = cron.raw.d  !== '*' && cron.raw.d  !== '?';
                const wdayLimited = cron.raw.w !== '*' && cron.raw.w !== '?';
                if (!dayLimited && !wdayLimited) {
                    dwMatch = true; // 都不限 -> 任意天
                } else if (dayLimited && wdayLimited) {
                    dwMatch = cron.day.has(dy) || cron.wday.has(wd); // Unix cron: OR
                } else if (dayLimited) {
                    dwMatch = cron.day.has(dy);
                } else {
                    dwMatch = cron.wday.has(wd);
                }
                if (mMatch && hMatch && monMatch && dwMatch) {
                    results.push(new Date(d.getTime()));
                }
                d.setMinutes(d.getMinutes() + 1);
            }
            return results;
        }

        // ────────────────── 中文解释生成 ──────────────────
        const WEEK_CN = ['日', '一', '二', '三', '四', '五', '六'];

        function wdLabel(n) {
            return `周${WEEK_CN[Number(n) % 7]}`;
        }

        // 把单个字段拆成结构：value / range / list / step / all
        function parsePart(expr) {
            const s = String(expr == null ? '' : expr).trim();
            if (s === '*' || s === '?' || s === '') return { type: 'all' };
            if (/^\d+$/.test(s)) return { type: 'value', value: Number(s) };
            if (s.includes('/')) {
                const [base, stepRaw] = s.split('/');
                const step = Number(stepRaw);
                if (base === '*' || base === '?') return { type: 'step', step, from: null, to: null };
                if (/^\d+$/.test(base)) return { type: 'step', step, from: Number(base), to: null };
                const m = base.match(/^(\d+)-(\d+)$/);
                if (m) return { type: 'step', step, from: Number(m[1]), to: Number(m[2]) };
                return { type: 'raw', raw: s };
            }
            const range = s.match(/^(\d+)-(\d+)$/);
            if (range) return { type: 'range', from: Number(range[1]), to: Number(range[2]) };
            if (/^\d+(,\d+)+$/.test(s)) return { type: 'list', values: s.split(',').map(Number) };
            return { type: 'raw', raw: s };
        }

        // 时刻描述：把「分 + 时」合成一句
        function describeTime(minExpr, hourExpr) {
            const mi = parsePart(minExpr);
            const ho = parsePart(hourExpr);
            const nn = (n) => String(n).padStart(2, '0');
            // 0-30/10 这类「区间内步长」要说清范围，否则会被误解成全天每 10 分钟
            const stepText = mi.from != null
                ? `${mi.from}–${mi.to != null ? mi.to : '59'} 分每 ${mi.step} 分钟`
                : null;

            // 时固定：09:00 / 09 点内每分钟
            if (ho.type === 'value') {
                const h = nn(ho.value);
                switch (mi.type) {
                    case 'value':  return `${h}:${nn(mi.value)}`;
                    case 'all':    return `${h} 点这一小时内每分钟`;
                    case 'step':   return stepText ? `${h} 点 ${stepText}` : `${h} 点起每 ${mi.step} 分钟`;
                    case 'range':  return `${h} 点的 ${mi.from}–${mi.to} 分`;
                    case 'list':   return `${h} 点的第 ${mi.values.join('、')} 分钟`;
                    default:       return `${h} 点（分钟：${minExpr}）`;
                }
            }

            // 时 *：每小时 / 每 N 分钟
            if (ho.type === 'all' || ho.type === 'raw') {
                switch (mi.type) {
                    case 'all':    return '每分钟';
                    case 'value':  return mi.value === 0 ? '每小时整点' : `每小时第 ${mi.value} 分钟`;
                    case 'step':   return stepText ? `每小时 ${stepText}` : `每 ${mi.step} 分钟`;
                    case 'range':  return `每小时 ${mi.from}–${mi.to} 分`;
                    case 'list':   return `每小时第 ${mi.values.join('、')} 分钟`;
                    default:       return `每小时（分钟：${minExpr}）`;
                }
            }

            // 时 */n：每 N 小时
            if (ho.type === 'step') {
                const base = ho.from ? `从 ${nn(ho.from)} 点起每 ${ho.step} 小时` : `每 ${ho.step} 小时`;
                switch (mi.type) {
                    case 'all':    return `${base}内每分钟`;
                    case 'value':  return mi.value === 0 ? `${base}整点` : `${base}的第 ${mi.value} 分钟`;
                    case 'step':   return stepText ? `${base} ${stepText}` : `${base}、每 ${mi.step} 分钟`;
                    case 'range':  return `${base}的 ${mi.from}–${mi.to} 分`;
                    case 'list':   return `${base}的第 ${mi.values.join('、')} 分钟`;
                    default:       return `${base}（分钟：${minExpr}）`;
                }
            }

            // 时 a-b 范围
            if (ho.type === 'range') {
                const base = `${nn(ho.from)}–${nn(ho.to)} 点`;
                switch (mi.type) {
                    case 'all':    return `${base}内每分钟`;
                    case 'value':  return `${base}的第 ${mi.value} 分钟`;
                    case 'step':   return stepText ? `${base} ${stepText}` : `${base}每 ${mi.step} 分钟`;
                    case 'list':   return `${base}的第 ${mi.values.join('、')} 分钟`;
                    case 'range':  return `${base}的 ${mi.from}–${mi.to} 分`;
                    default:       return `${base}（分钟：${minExpr}）`;
                }
            }

            // 时列表 a,b
            if (ho.type === 'list') {
                const hours = ho.values.map(nn).join('、');
                if (mi.type === 'value') return mi.value === 0 ? `${hours} 点整点` : `${hours} 点的第 ${mi.value} 分钟`;
                if (mi.type === 'all') return `${hours} 点内每分钟`;
                if (mi.type === 'step') return stepText ? `${hours} 点 ${stepText}` : `${hours} 点起每 ${mi.step} 分钟`;
                if (mi.type === 'list') return `${hours} 点的第 ${mi.values.join('、')} 分钟`;
                return `${hours} 点（分钟：${minExpr}）`;
            }

            return `${hourExpr}:${minExpr}`;
        }

        // 日期描述：月 / 日 / 周
        function describeDate(dayExpr, monthExpr, weekExpr) {
            const mo = parsePart(monthExpr);
            const dy = parsePart(dayExpr);
            const wk = parsePart(weekExpr);
            const parts = [];

            // 周
            let weekText = '';
            if (wk.type === 'value') weekText = `每${wdLabel(wk.value)}`;
            else if (wk.type === 'range') weekText = wk.from === wk.to ? `每${wdLabel(wk.from)}` : `${wdLabel(wk.from)}至${wdLabel(wk.to)}`;
            else if (wk.type === 'list') weekText = wk.values.map(wdLabel).join('、');
            else if (wk.type !== 'all') weekText = `星期（${weekExpr}）`;

            // 日
            let dayText = '';
            if (dy.type === 'value') dayText = `${dy.value} 日`;
            else if (dy.type === 'range') dayText = `${dy.from}–${dy.to} 日`;
            else if (dy.type === 'list') dayText = `${dy.values.join('、')} 日`;
            else if (dy.type !== 'all') dayText = `${dayExpr} 日`;

            // 月
            let monthText = '';
            if (mo.type === 'value') monthText = `${mo.value} 月`;
            else if (mo.type === 'step') monthText = mo.from != null ? `从 ${mo.from} 月起每 ${mo.step} 个月` : `每 ${mo.step} 个月`;
            else if (mo.type === 'range') monthText = `${mo.from}–${mo.to} 月`;
            else if (mo.type === 'list') monthText = `${mo.values.join('、')} 月`;
            else if (mo.type !== 'all') monthText = `${monthExpr} 月`;

            if (monthText) {
                const prefix = /^(每|从)/.test(monthText) ? '' : '每年 ';
                parts.push(`${prefix}${monthText}${dayText ? ' ' + dayText : ''}`);
            } else if (dayText) {
                parts.push(`每月 ${dayText}`);
            }
            if (weekText) parts.push(weekText);

            const both = dayText && weekText;
            return { text: parts.join('，'), both };
        }

        // 「09:00 执行」要有空格，「每 5 分钟执行」不用
        function verbGap(time) {
            return /[\d:]$/.test(time) ? ' ' : '';
        }

        function buildDescription(cron) {
            const date = describeDate(cron.raw.d, cron.raw.mo, cron.raw.w);
            const time = describeTime(cron.raw.m, cron.raw.h);
            const extra = date.both ? '（日和星期都限定时，满足其一即执行）' : '';
            // 时刻型（09:00）补「每天」；频率型（每分钟 / 每小时整点 / 每 2 小时）直接接动词
            const isClockTime = !/^(每|从)|每分钟|每小时/.test(time);

            if (date.text) {
                // 时刻以数字开头才需要空格，像「每 5 分钟」这种直接贴着写
                const gap = /^\d/.test(time) ? ' ' : '';
                return `${date.text}${gap}${time}${verbGap(time)}执行${extra}。`;
            }
            if (isClockTime) {
                return `每天 ${time}${verbGap(time)}执行${extra}。`;
            }
            return `${time}执行${extra}。`;
        }

        // ────────────────── 核心入口: 解析并渲染 ──────────────────
        function parseAndRender() {
            const expr = input.value.trim();
            if (!expr) {
                setBadge('', '');
                clearError();
                descBox.innerHTML = '<span style="color: var(--text-dim);">请输入 Cron 表达式</span>';
                nextList.innerHTML = '<div class="empty-state" style="min-height: 120px;">输入表达式后显示未来 N 次执行时间</div>';
                return;
            }
            try {
                const cron = parseCron(expr);
                clearError();
                setBadge('ok', '格式正确');

                // 解释说明
                const desc = buildDescription(cron);
                descBox.textContent = desc;

                // 未来 N 次
                const count = parseInt(countSel.value, 10) || 20;
                const dates = nextMatches(cron, new Date(), count);
                if (!dates.length) {
                    nextList.innerHTML = '<div class="empty-state" style="min-height: 120px;">3 年内没有匹配时间</div>';
                } else {
                    const html = '<ul>' + dates.map((dt, i) => `
                        <li>
                            <span class="idx">#${i + 1}</span>
                            <span class="dt">${fmt(dt)}</span>
                            <span class="iso">${fmtIso(dt)}</span>
                            <button class="copy-btn" data-copy="${encodeURIComponent(fmt(dt))}">复制</button>
                        </li>
                    `).join('') + '</ul>';
                    nextList.innerHTML = html;
                }
            } catch (e) {
                setBadge('error', '格式错误');
                showError(e.message);
            }
        }

        // ────────────────── debounce ──────────────────
        let t;
        function schedule(fn, ms) {
            clearTimeout(t);
            t = setTimeout(fn, ms);
        }

        input.addEventListener('input', () => schedule(parseAndRender, 250));
        countSel.addEventListener('change', () => schedule(parseAndRender, 100));
        btnParse.addEventListener('click', parseAndRender);

        preset.addEventListener('change', () => {
            if (!preset.value) return;
            input.value = preset.value;
            parseAndRender();
        });

        // 用户手动改表达式时，如果和当前模板值不再对应，就清空下拉框选择，保持显示和实际同步
        input.addEventListener('input', () => {
            if (!preset.value) return;
            if (input.value.trim() !== preset.value) preset.value = '';
        });

        btnClear.addEventListener('click', () => {
            input.value = '';
            preset.value = '';
            parseAndRender();
        });

        btnCopy.addEventListener('click', () => {
            const v = input.value.trim();
            if (!v) return;
            window.devkit && window.devkit.writeClipboard(v);
            const orig = btnCopy.textContent;
            btnCopy.textContent = '已复制！';
            setTimeout(() => btnCopy.textContent = orig, 1200);
        });

        // 复制单个执行时间
        nextList.addEventListener('click', e => {
            const btn = e.target.closest('.copy-btn');
            if (!btn) return;
            const v = decodeURIComponent(btn.getAttribute('data-copy') || '');
            if (!v) return;
            window.devkit && window.devkit.writeClipboard(v);
            const orig = btn.textContent;
            btn.textContent = '✓';
            setTimeout(() => btn.textContent = orig, 900);
        });

        // 初始自动渲染空态
        parseAndRender();
    }
};

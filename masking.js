/**
 * 折页 · 分享一键打码引擎
 * - 自动匹配 {{char}} 与 {{user}} 名称，支持手动追加任意昵称与敏感词
 * - 提供 9 款书卷/极简打码样式（默认：单纯模糊，无框无线无底色）
 * - 同时支持独立 HTML 导出（含正则与 iframe 内部文本）与 2x 高清 Canvas PNG 导出
 * - Canvas 纯数学 3-pass 分离式高斯虚化，iOS / Android / 桌面端效果完全一致
 */

export const DEFAULT_MASK_PREFS = Object.freeze({
    enabled: false,
    style: 'blur',        // 'blur' | 'role' | 'blackout' | 'washi' | 'star' | 'hatch' | 'vellum' | 'void' | 'ribbon'
    blurLevel: 'medium',  // 'soft' | 'medium' | 'strong'
    roleVariant: 'pill',  // 'pill' | 'plain'
    showLegend: true,
    extraWords: '',
});

export const MASK_STYLES = [
    { id: 'blur', label: '单纯模糊', desc: '纯文字柔焦虚化，无框无线无底色', hasColorLegend: false },
    { id: 'role', label: 'User / Char', desc: '直接替换为 User 与 Char', hasColorLegend: false },
    { id: 'blackout', label: '密档涂墨', desc: '深墨 / 朱砂双色区分角色', hasColorLegend: true },
    { id: 'washi', label: '和纸胶带', desc: '冷蓝 / 暖陶和纸贴条覆盖', hasColorLegend: true },
    { id: 'star', label: '星纹隐去', desc: '✦ / ✧ 双星符号柔和隐去', hasColorLegend: true },
    { id: 'hatch', label: '手稿斜线', desc: '钢笔手稿斜线划隐', hasColorLegend: true },
    { id: 'vellum', label: '硫酸纸雾带', desc: '微透雾感纸条轻遮', hasColorLegend: true },
    { id: 'void', label: '活字空阙', desc: '古籍校勘式留白空阙', hasColorLegend: true },
    { id: 'ribbon', label: '书脊丝带', desc: '书签剪角丝带标识', hasColorLegend: true },
];

const GENERIC_SKIP_NAMES = new Set([
    '你', '我', '他', '她', '它', '您',
    '角色', '未知角色', '群聊', 'user', 'char', 'assistant', 'system',
]);

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function splitWordList(input) {
    if (Array.isArray(input)) {
        return Array.from(new Set(input.map((s) => String(s || '').trim()).filter(Boolean)));
    }
    return Array.from(
        new Set(
            String(input || '')
                .split(/[,，、;；\r\n]+/)
                .map((s) => s.trim())
                .filter(Boolean),
        ),
    );
}

/**
 * 自动提取某条收藏中的 {{char}} 与 {{user}} 名字，自动过滤单字代词避免误伤正文
 */
export function collectAutoMaskTargets(bookmark, stContext = null) {
    const charSet = new Set();
    const userSet = new Set();

    const tryAdd = (set, rawName) => {
        const s = String(rawName || '').trim();
        if (!s) return;
        if (GENERIC_SKIP_NAMES.has(s.toLowerCase())) return;
        set.add(s);
    };

    if (bookmark?.chat) {
        if (!bookmark.chat.isGroup) {
            tryAdd(charSet, bookmark.chat.characterName);
        }
        tryAdd(userSet, bookmark.chat.userName);
    }

    const entries = Array.isArray(bookmark?.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : bookmark?.primary ? [bookmark.primary] : [];

    for (const en of entries) {
        if (!en?.name) continue;
        if (en.isUser) tryAdd(userSet, en.name);
        else tryAdd(charSet, en.name);
    }

    if (userSet.size === 0 && stContext?.name1) {
        tryAdd(userSet, stContext.name1);
    }

    return {
        charNames: Array.from(charSet),
        userNames: Array.from(userSet),
    };
}

/**
 * 编译打码规则（按长度降序匹配，避免短词抢先截断长词）
 */
export function compileMaskRules({ charNames = [], userNames = [], customWords = [] } = {}) {
    const map = new Map();

    const add = (list, role) => {
        for (const w of splitWordList(list)) {
            const key = w.toLowerCase();
            if (!map.has(key)) {
                map.set(key, { word: w, role });
            }
        }
    };

    add(charNames, 'char');
    add(userNames, 'user');
    add(customWords, 'custom');

    const entries = Array.from(map.values()).sort((a, b) => b.word.length - a.word.length);
    if (entries.length === 0) {
        return { active: false, regex: null, roleByLower: new Map(), entries: [] };
    }

    const pattern = entries.map((e) => escapeRegExp(e.word)).join('|');
    const regex = new RegExp(`(${pattern})`, 'gi');
    const roleByLower = new Map(entries.map((e) => [e.word.toLowerCase(), e.role]));

    return { active: true, regex, roleByLower, entries };
}

export function tokenizeMaskedText(text, compiled) {
    const str = String(text || '');
    if (!str || !compiled?.active || !compiled.regex) {
        return str ? [{ type: 'text', text: str }] : [];
    }

    const tokens = [];
    let lastIdx = 0;
    compiled.regex.lastIndex = 0;
    let m;
    while ((m = compiled.regex.exec(str)) !== null) {
        const idx = m.index;
        const matched = m[0];
        if (!matched) {
            compiled.regex.lastIndex++;
            continue;
        }
        if (idx > lastIdx) {
            tokens.push({ type: 'text', text: str.slice(lastIdx, idx) });
        }
        const role = compiled.roleByLower.get(matched.toLowerCase()) || 'custom';
        tokens.push({ type: 'mask', text: matched, role });
        lastIdx = idx + matched.length;
    }
    if (lastIdx < str.length) {
        tokens.push({ type: 'text', text: str.slice(lastIdx) });
    }
    return tokens;
}

export function getRoleDisplayLabel(role) {
    if (role === 'char') return 'Char';
    if (role === 'user') return 'User';
    return '某人';
}

export function getStarGlyph(role, origLen = 2) {
    const count = Math.max(2, Math.min(4, Math.ceil(origLen * 0.75)));
    if (role === 'char') return '✦'.repeat(count);
    if (role === 'user') return '✧'.repeat(count);
    return '·'.repeat(Math.max(2, count));
}

export function getStyleMeta(styleId) {
    return MASK_STYLES.find((s) => s.id === styleId) || MASK_STYLES[0];
}

// ==================== HTML 打码渲染 ====================

export function renderMaskTokenHtml(matchedText, role, maskConfig = DEFAULT_MASK_PREFS) {
    const style = maskConfig?.style || 'blur';
    const safeOrig = escapeHtml(matchedText);

    if (style === 'blur') {
        const lvl = maskConfig?.blurLevel || 'medium';
        return `<span class="zy-mask zy-mask--blur zy-blur-${lvl}" aria-label="已打码">${safeOrig}</span>`;
    }

    if (style === 'role') {
        const label = getRoleDisplayLabel(role);
        const variant = maskConfig?.roleVariant === 'plain' ? 'plain' : 'pill';
        return `<span class="zy-mask zy-mask--role-${variant} zy-role-${role}">${label}</span>`;
    }

    if (style === 'star') {
        const glyph = getStarGlyph(role, matchedText.length);
        return `<span class="zy-mask zy-mask--star zy-role-${role}" aria-label="${getRoleDisplayLabel(role)}">${glyph}</span>`;
    }

    if (style === 'void') {
        const inner = role === 'char' ? '□' : role === 'user' ? '○' : '…';
        return `<span class="zy-mask zy-mask--void zy-role-${role}" aria-label="${getRoleDisplayLabel(role)}">〔${inner}〕</span>`;
    }

    if (style === 'ribbon') {
        const label = getRoleDisplayLabel(role);
        return `<span class="zy-mask zy-mask--ribbon zy-role-${role}">${label}</span>`;
    }

    return `<span class="zy-mask zy-mask--${style} zy-role-${role}" aria-label="${getRoleDisplayLabel(role)}"><span class="zy-mask-ghost">${safeOrig}</span></span>`;
}

export function maskPlainTextToHtml(text, compiled, maskConfig) {
    if (!compiled?.active) return escapeHtml(text);
    const tokens = tokenizeMaskedText(text, compiled);
    return tokens
        .map((tk) => (tk.type === 'mask' ? renderMaskTokenHtml(tk.text, tk.role, maskConfig) : escapeHtml(tk.text)))
        .join('');
}

export function maskDomTextNodes(root, compiled, maskConfig) {
    if (!root || !compiled?.active) return;
    const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'CODE', 'PRE']);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
            let parent = node.parentElement;
            while (parent) {
                if (skipTags.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
                if (parent.classList?.contains('zy-mask')) return NodeFilter.FILTER_REJECT;
                parent = parent.parentElement;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    });

    const textNodes = [];
    let cur;
    while ((cur = walker.nextNode())) {
        textNodes.push(cur);
    }

    const doc = root.ownerDocument || document;
    for (const node of textNodes) {
        const tokens = tokenizeMaskedText(node.nodeValue, compiled);
        if (!tokens.some((t) => t.type === 'mask')) continue;
        const tpl = doc.createElement('template');
        tpl.innerHTML = tokens
            .map((tk) => (tk.type === 'mask' ? renderMaskTokenHtml(tk.text, tk.role, maskConfig) : escapeHtml(tk.text)))
            .join('');
        node.parentNode?.replaceChild(tpl.content, node);
    }
}

export function maskHtmlFragment(htmlString, compiled, maskConfig) {
    if (!compiled?.active || !htmlString) return htmlString || '';
    const tpl = document.createElement('template');
    tpl.innerHTML = htmlString;
    maskDomTextNodes(tpl.content, compiled, maskConfig);
    return tpl.innerHTML;
}

export function maskIframeSrcdoc(srcdoc, compiled, maskConfig, isDark = false) {
    if (!compiled?.active || !srcdoc) return srcdoc || '';
    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(srcdoc, 'text/html');
        if (!doc?.body) return srcdoc;

        maskDomTextNodes(doc.body, compiled, maskConfig);

        const styleEl = doc.createElement('style');
        styleEl.setAttribute('data-zheye-mask', '1');
        styleEl.textContent = getMaskCssRules(isDark);
        (doc.head || doc.documentElement).appendChild(styleEl);

        return '<!doctype html>\n' + doc.documentElement.outerHTML;
    } catch (_) {
        return srcdoc;
    }
}

export function buildMaskLegendHtml(compiled, maskConfig) {
    if (!compiled?.active || !maskConfig?.showLegend) return '';
    const meta = getStyleMeta(maskConfig.style);
    if (!meta.hasColorLegend) return '';

    const hasChar = compiled.entries.some((e) => e.role === 'char');
    const hasUser = compiled.entries.some((e) => e.role === 'user');
    const hasCustom = compiled.entries.some((e) => e.role === 'custom');

    const items = [];
    if (hasChar) {
        items.push(`<span class="zy-legend-item">${renderMaskTokenHtml('角色', 'char', maskConfig)}<span>Char</span></span>`);
    }
    if (hasUser) {
        items.push(`<span class="zy-legend-item">${renderMaskTokenHtml('你名', 'user', maskConfig)}<span>User</span></span>`);
    }
    if (hasCustom) {
        items.push(`<span class="zy-legend-item">${renderMaskTokenHtml('词条', 'custom', maskConfig)}<span>其他</span></span>`);
    }
    if (!items.length) return '';

    return `<div class="zy-mask-legend">${items.join('')}</div>`;
}

export function getMaskCssRules(isDark = false, scopePrefix = '') {
    const p = scopePrefix ? `${scopePrefix.trim()} ` : '';
    const cChar = isDark ? '#546982' : '#2a2d34';
    const cUser = isDark ? '#c5785d' : '#b84a39';
    const cCust = isDark ? '#666b75' : '#857f76';

    const wCharBg = isDark ? 'rgba(92, 128, 168, 0.42)' : 'rgba(118, 146, 176, 0.34)';
    const wUserBg = isDark ? 'rgba(214, 134, 107, 0.40)' : 'rgba(204, 118, 96, 0.32)';
    const wCustBg = isDark ? 'rgba(148, 150, 158, 0.34)' : 'rgba(168, 160, 146, 0.34)';

    const pillCharBg = isDark ? 'rgba(104, 136, 172, 0.20)' : '#edf1f6';
    const pillCharFg = isDark ? '#a8c4e0' : '#35495e';
    const pillUserBg = isDark ? 'rgba(214, 140, 107, 0.20)' : '#f8ece8';
    const pillUserFg = isDark ? '#e6a88e' : '#a94433';
    const pillCustBg = isDark ? 'rgba(155, 158, 166, 0.18)' : '#efece6';
    const pillCustFg = isDark ? '#b8b6af' : '#6c665d';

    const rawCss = `
.zy-mask {
  display: inline-block;
  vertical-align: baseline;
  user-select: none;
  -webkit-user-select: none;
}
.zy-mask-ghost {
  opacity: 0;
  pointer-events: none;
}
.zy-mask--blur {
  display: inline;
  background: transparent !important;
  border: none !important;
  box-shadow: none !important;
  padding: 0 !important;
  margin: 0 !important;
  color: inherit;
}
.zy-mask--blur.zy-blur-soft { filter: blur(3.2px); -webkit-filter: blur(3.2px); }
.zy-mask--blur.zy-blur-medium { filter: blur(5.2px); -webkit-filter: blur(5.2px); }
.zy-mask--blur.zy-blur-strong { filter: blur(7.6px); -webkit-filter: blur(7.6px); }
.zy-mask--role-plain {
  display: inline;
  font-weight: 600;
  padding: 0 1px;
}
.zy-mask--role-plain.zy-role-char { color: ${pillCharFg}; }
.zy-mask--role-plain.zy-role-user { color: ${pillUserFg}; }
.zy-mask--role-plain.zy-role-custom { color: ${pillCustFg}; }
.zy-mask--role-pill {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  font-size: 0.82em;
  font-weight: 600;
  line-height: 1.35;
  padding: 1px 7px;
  margin: 0 2px;
  border-radius: 999px;
  letter-spacing: 0.02em;
}
.zy-mask--role-pill.zy-role-char { background: ${pillCharBg}; color: ${pillCharFg}; }
.zy-mask--role-pill.zy-role-user { background: ${pillUserBg}; color: ${pillUserFg}; }
.zy-mask--role-pill.zy-role-custom { background: ${pillCustBg}; color: ${pillCustFg}; }
.zy-mask--blackout {
  border-radius: 3px;
  padding: 0 4px;
  margin: 0 2px;
  line-height: 1.15;
}
.zy-mask--blackout.zy-role-char { background: ${cChar}; }
.zy-mask--blackout.zy-role-user { background: ${cUser}; }
.zy-mask--blackout.zy-role-custom { background: ${cCust}; }
.zy-mask--washi {
  padding: 0 6px;
  margin: 0 2px;
  line-height: 1.22;
  border-radius: 2px;
  transform: rotate(-0.8deg);
}
.zy-mask--washi.zy-role-char { background: ${wCharBg}; border-left: 2px solid ${pillCharFg}; border-right: 2px solid ${pillCharFg}; }
.zy-mask--washi.zy-role-user { background: ${wUserBg}; border-left: 2px solid ${pillUserFg}; border-right: 2px solid ${pillUserFg}; }
.zy-mask--washi.zy-role-custom { background: ${wCustBg}; border-left: 2px solid ${pillCustFg}; border-right: 2px solid ${pillCustFg}; }
.zy-mask--star {
  display: inline;
  letter-spacing: 0.14em;
  padding: 0 2px;
  font-size: 0.92em;
}
.zy-mask--star.zy-role-char { color: ${pillCharFg}; }
.zy-mask--star.zy-role-user { color: ${pillUserFg}; }
.zy-mask--star.zy-role-custom { color: ${pillCustFg}; }
.zy-mask--hatch {
  padding: 0 5px;
  margin: 0 2px;
  line-height: 1.15;
  border-radius: 3px;
}
.zy-mask--hatch.zy-role-char {
  background: repeating-linear-gradient(-45deg, ${cChar} 0 2px, transparent 2px 5px);
  border-bottom: 1.5px solid ${cChar};
}
.zy-mask--hatch.zy-role-user {
  background: repeating-linear-gradient(-45deg, ${cUser} 0 2px, transparent 2px 5px);
  border-bottom: 1.5px solid ${cUser};
}
.zy-mask--hatch.zy-role-custom {
  background: repeating-linear-gradient(-45deg, ${cCust} 0 2px, transparent 2px 5px);
  border-bottom: 1.5px solid ${cCust};
}
.zy-mask--vellum {
  padding: 0 6px;
  margin: 0 2px;
  line-height: 1.2;
  border-radius: 4px;
}
.zy-mask--vellum.zy-role-char { background: ${pillCharBg}; border: 1px solid ${wCharBg}; }
.zy-mask--vellum.zy-role-user { background: ${pillUserBg}; border: 1px solid ${wUserBg}; }
.zy-mask--vellum.zy-role-custom { background: ${pillCustBg}; border: 1px solid ${wCustBg}; }
.zy-mask--void {
  display: inline;
  font-size: 0.92em;
  letter-spacing: 0.04em;
  padding: 0 1px;
}
.zy-mask--void.zy-role-char { color: ${pillCharFg}; }
.zy-mask--void.zy-role-user { color: ${pillUserFg}; }
.zy-mask--void.zy-role-custom { color: ${pillCustFg}; }
.zy-mask--ribbon {
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  font-size: 0.78em;
  font-weight: 600;
  line-height: 1.35;
  padding: 1px 10px 1px 7px;
  margin: 0 2px;
  color: #ffffff;
  clip-path: polygon(0 0, 100% 0, calc(100% - 5px) 50%, 100% 100%, 0 100%);
  border-radius: 2px 0 0 2px;
}
.zy-mask--ribbon.zy-role-char { background: ${cChar}; }
.zy-mask--ribbon.zy-role-user { background: ${cUser}; }
.zy-mask--ribbon.zy-role-custom { background: ${cCust}; }
.zy-mask-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin: 0 0 14px;
  padding: 8px 12px;
  border-radius: 10px;
  background: ${isDark ? 'rgba(255,255,255,0.04)' : 'rgba(35,32,28,0.035)'};
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  font-size: 12px;
  color: ${isDark ? '#98958d' : '#787065'};
}
.zy-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
`;

    if (!p) return rawCss;
    return rawCss.replace(/^(\.zy-)/gm, `${p}$1`);
}

// ==================== Canvas 2x 高清 PNG 打码绘制 ====================

function boxBlurHorizontal(src, dst, w, h, r) {
    const iarr = 1 / (r + r + 1);
    for (let y = 0; y < h; y++) {
        let ti = y * w;
        let li = ti;
        let ri = ti + r;
        const fv0 = src[ti * 4], fv1 = src[ti * 4 + 1], fv2 = src[ti * 4 + 2], fv3 = src[ti * 4 + 3];
        const lvIdx = (ti + w - 1) * 4;
        const lv0 = src[lvIdx], lv1 = src[lvIdx + 1], lv2 = src[lvIdx + 2], lv3 = src[lvIdx + 3];
        let v0 = (r + 1) * fv0, v1 = (r + 1) * fv1, v2 = (r + 1) * fv2, v3 = (r + 1) * fv3;
        for (let j = 0; j < r; j++) {
            const idx = (ti + Math.min(j, w - 1)) * 4;
            v0 += src[idx]; v1 += src[idx + 1]; v2 += src[idx + 2]; v3 += src[idx + 3];
        }
        for (let j = 0; j <= r; j++) {
            const rIdx = Math.min(ri++, ti + w - 1) * 4;
            v0 += src[rIdx] - fv0; v1 += src[rIdx + 1] - fv1; v2 += src[rIdx + 2] - fv2; v3 += src[rIdx + 3] - fv3;
            const o = (ti++) * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
        }
        for (let j = r + 1; j < w - r; j++) {
            const rIdx = (ri++) * 4;
            const lIdx = (li++) * 4;
            v0 += src[rIdx] - src[lIdx]; v1 += src[rIdx + 1] - src[lIdx + 1]; v2 += src[rIdx + 2] - src[lIdx + 2]; v3 += src[rIdx + 3] - src[lIdx + 3];
            const o = (ti++) * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
        }
        for (let j = w - r; j < w; j++) {
            const lIdx = Math.min(li++, y * w + w - 1) * 4;
            v0 += lv0 - src[lIdx]; v1 += lv1 - src[lIdx + 1]; v2 += lv2 - src[lIdx + 2]; v3 += lv3 - src[lIdx + 3];
            const o = (ti++) * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
        }
    }
}

function boxBlurVertical(src, dst, w, h, r) {
    const iarr = 1 / (r + r + 1);
    for (let x = 0; x < w; x++) {
        let ti = x;
        let li = ti;
        let ri = ti + r * w;
        const fv0 = src[ti * 4], fv1 = src[ti * 4 + 1], fv2 = src[ti * 4 + 2], fv3 = src[ti * 4 + 3];
        const lvIdx = (ti + w * (h - 1)) * 4;
        const lv0 = src[lvIdx], lv1 = src[lvIdx + 1], lv2 = src[lvIdx + 2], lv3 = src[lvIdx + 3];
        let v0 = (r + 1) * fv0, v1 = (r + 1) * fv1, v2 = (r + 1) * fv2, v3 = (r + 1) * fv3;
        for (let j = 0; j < r; j++) {
            const idx = (ti + Math.min(j, h - 1) * w) * 4;
            v0 += src[idx]; v1 += src[idx + 1]; v2 += src[idx + 2]; v3 += src[idx + 3];
        }
        for (let j = 0; j <= r; j++) {
            const rIdx = (Math.min(ri, x + w * (h - 1))) * 4;
            ri += w;
            v0 += src[rIdx] - fv0; v1 += src[rIdx + 1] - fv1; v2 += src[rIdx + 2] - fv2; v3 += src[rIdx + 3] - fv3;
            const o = ti * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
            ti += w;
        }
        for (let j = r + 1; j < h - r; j++) {
            const rIdx = ri * 4;
            const lIdx = li * 4;
            ri += w; li += w;
            v0 += src[rIdx] - src[lIdx]; v1 += src[rIdx + 1] - src[lIdx + 1]; v2 += src[rIdx + 2] - src[lIdx + 2]; v3 += src[rIdx + 3] - src[lIdx + 3];
            const o = ti * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
            ti += w;
        }
        for (let j = h - r; j < h; j++) {
            const lIdx = Math.min(li, x + w * (h - 1)) * 4;
            li += w;
            v0 += lv0 - src[lIdx]; v1 += lv1 - src[lIdx + 1]; v2 += lv2 - src[lIdx + 2]; v3 += lv3 - src[lIdx + 3];
            const o = ti * 4;
            dst[o] = v0 * iarr; dst[o + 1] = v1 * iarr; dst[o + 2] = v2 * iarr; dst[o + 3] = v3 * iarr;
            ti += w;
        }
    }
}

function applyGaussianBlurToCanvas(offCanvas, radiusPx) {
    const w = offCanvas.width;
    const h = offCanvas.height;
    const r = Math.max(1, Math.min(24, Math.round(radiusPx)));
    if (w <= r * 2 || h <= r * 2) return;
    const ctx = offCanvas.getContext('2d');
    const imgData = ctx.getImageData(0, 0, w, h);
    const a = new Float32Array(imgData.data);
    const b = new Float32Array(a.length);

    for (let p = 0; p < 3; p++) {
        boxBlurHorizontal(a, b, w, h, r);
        boxBlurVertical(b, a, w, h, r);
    }

    const out = imgData.data;
    for (let i = 0; i < out.length; i++) {
        out[i] = Math.max(0, Math.min(255, Math.round(a[i])));
    }
    ctx.putImageData(imgData, 0, 0);
}

function getCanvasRolePalette(isDark) {
    return {
        char: isDark
            ? { solid: '#546982', text: '#a8c4e0', pillBg: 'rgba(104, 136, 172, 0.24)', tape: 'rgba(92, 128, 168, 0.45)', vellum: 'rgba(104, 136, 172, 0.28)' }
            : { solid: '#2a2d34', text: '#35495e', pillBg: '#edf1f6', tape: 'rgba(118, 146, 176, 0.36)', vellum: '#e8edf4' },
        user: isDark
            ? { solid: '#c5785d', text: '#e6a88e', pillBg: 'rgba(214, 140, 107, 0.24)', tape: 'rgba(214, 134, 107, 0.42)', vellum: 'rgba(214, 140, 107, 0.26)' }
            : { solid: '#b84a39', text: '#a94433', pillBg: '#f8ece8', tape: 'rgba(204, 118, 96, 0.34)', vellum: '#f6e7e2' },
        custom: isDark
            ? { solid: '#666b75', text: '#b8b6af', pillBg: 'rgba(155, 158, 166, 0.22)', tape: 'rgba(148, 150, 158, 0.36)', vellum: 'rgba(155, 158, 166, 0.24)' }
            : { solid: '#857f76', text: '#6c665d', pillBg: '#efece6', tape: 'rgba(168, 160, 146, 0.36)', vellum: '#ece8e0' },
    };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
}

export function measureMaskTokenCanvas(ctx, token, { font, sansFont, fontSize, maskConfig }) {
    const style = maskConfig?.style || 'blur';
    ctx.save();
    ctx.font = font;

    let w = 0;
    if (style === 'blur') {
        w = ctx.measureText(token.text).width + 4;
    } else if (style === 'role') {
        const label = getRoleDisplayLabel(token.role);
        if (maskConfig?.roleVariant === 'plain') {
            ctx.font = `600 ${fontSize}px ${sansFont}`;
            w = ctx.measureText(label).width + 4;
        } else {
            ctx.font = `600 ${Math.round(fontSize * 0.82)}px ${sansFont}`;
            w = ctx.measureText(label).width + 18;
        }
    } else if (style === 'star') {
        w = ctx.measureText(getStarGlyph(token.role, token.text.length)).width + 6;
    } else if (style === 'void') {
        const inner = token.role === 'char' ? '□' : token.role === 'user' ? '○' : '…';
        w = ctx.measureText(`〔${inner}〕`).width + 4;
    } else if (style === 'ribbon') {
        ctx.font = `600 ${Math.round(fontSize * 0.78)}px ${sansFont}`;
        w = ctx.measureText(getRoleDisplayLabel(token.role)).width + 20;
    } else {
        w = Math.max(fontSize * 1.6, ctx.measureText(token.text).width + 12);
    }

    ctx.restore();
    return Math.ceil(w);
}

export function wrapMaskedCanvasText(ctx, text, maxWidth, compiled, {
    font,
    sansFont,
    fontSize,
    maskConfig,
    firstLineIndentPx = 0,
    stripLeadingSpaces = false,
    addParaGap = false,
}) {
    const lines = [];
    const paras = String(text || '').split(/\r?\n/);

    ctx.save();
    ctx.font = font;

    let hasEmittedPara = false;
    for (const rawPara of paras) {
        const trimmedPara = rawPara.replace(/^[\s\u3000\u00A0]+|[\s\u3000\u00A0]+$/g, '');
        if (!trimmedPara) {
            if (!addParaGap && lines.length > 0 && lines[lines.length - 1].length > 0) {
                lines.push([]);
            }
            continue;
        }
        // 统一段距：连续两个非空自然段之间自动插入一个标准段间距（不重复叠加空行）
        if (addParaGap && hasEmittedPara) {
            lines.push([]);
        }
        hasEmittedPara = true;

        const para = stripLeadingSpaces
            ? rawPara.replace(/^[\s\u3000\u00A0]+/, '')
            : rawPara;

        const tokens = compiled?.active ? tokenizeMaskedText(para, compiled) : [{ type: 'text', text: para }];
        let curLine = [];
        let curWidth = 0;
        // 段落首行缩进（跳过纯符号分割线如 --- / ***）
        if (firstLineIndentPx > 0 && !/^[-—*·•═─_~\s]+$/.test(trimmedPara)) {
            const safeIndent = Math.min(firstLineIndentPx, Math.floor(maxWidth * 0.35));
            if (safeIndent > 0) {
                curLine.push({ type: 'spacer', width: safeIndent });
                curWidth = safeIndent;
            }
        }

        for (const tk of tokens) {
            if (tk.type === 'mask') {
                const mw = measureMaskTokenCanvas(ctx, tk, { font, sansFont, fontSize, maskConfig });
                if (curWidth + mw > maxWidth && curLine.length > 0) {
                    lines.push(curLine);
                    curLine = [];
                    curWidth = 0;
                }
                curLine.push({ ...tk, width: mw });
                curWidth += mw;
            } else {
                let buf = '';
                let bufW = 0;
                for (const ch of tk.text) {
                    const cw = ctx.measureText(ch).width;
                    if (curWidth + bufW + cw > maxWidth && (buf.length > 0 || curLine.length > 0)) {
                        if (buf) curLine.push({ type: 'text', text: buf, width: bufW });
                        lines.push(curLine);
                        curLine = [];
                        curWidth = 0;
                        buf = ch;
                        bufW = cw;
                    } else {
                        buf += ch;
                        bufW += cw;
                    }
                }
                if (buf) {
                    curLine.push({ type: 'text', text: buf, width: bufW });
                    curWidth += bufW;
                }
            }
        }
        if (curLine.length > 0) {
            lines.push(curLine);
        }
    }

    ctx.restore();
    return lines;
}

export function drawMaskedCanvasLine(ctx, segments, startX, baselineY, {
    font,
    sansFont,
    fontSize,
    textColor,
    isDark,
    dpr = 2,
    maskConfig,
}) {
    const rolePalettes = getCanvasRolePalette(isDark);
    const style = maskConfig?.style || 'blur';
    let x = startX;

    for (const seg of segments) {
        if (seg.type === 'spacer') {
            x += seg.width;
            continue;
        }
        if (seg.type === 'text') {
            ctx.font = font;
            ctx.fillStyle = textColor;
            ctx.fillText(seg.text, x, baselineY);
            x += seg.width;
            continue;
        }

        const rp = rolePalettes[seg.role] || rolePalettes.custom;
        const w = seg.width;
        const h = Math.round(fontSize * 1.12);
        const topY = baselineY - Math.round(fontSize * 0.90);

        if (style === 'blur') {
            const blurLogical = maskConfig?.blurLevel === 'soft' ? 2.4 : maskConfig?.blurLevel === 'strong' ? 5.6 : 3.8;
            const blurPx = Math.max(2, Math.round(blurLogical * dpr));
            const padLogical = Math.ceil(blurLogical * 3) + 6;
            const offW = Math.ceil((w + padLogical * 2) * dpr);
            const offH = Math.ceil((fontSize * 1.6 + padLogical * 2) * dpr);
            const off = document.createElement('canvas');
            off.width = offW;
            off.height = offH;
            const octx = off.getContext('2d');
            octx.scale(dpr, dpr);
            octx.font = font;
            octx.fillStyle = textColor;
            octx.textBaseline = 'alphabetic';
            octx.fillText(seg.text, padLogical + 2, padLogical + fontSize * 1.05);

            applyGaussianBlurToCanvas(off, blurPx);

            ctx.drawImage(
                off,
                0, 0, offW, offH,
                x - padLogical,
                baselineY - padLogical - fontSize * 1.05,
                offW / dpr,
                offH / dpr,
            );
        } else if (style === 'role') {
            const label = getRoleDisplayLabel(seg.role);
            if (maskConfig?.roleVariant === 'plain') {
                ctx.font = `600 ${fontSize}px ${sansFont}`;
                ctx.fillStyle = rp.text;
                ctx.fillText(label, x + 2, baselineY);
            } else {
                const pillH = Math.round(fontSize * 1.18);
                const pillY = baselineY - Math.round(fontSize * 0.92);
                drawRoundedRect(ctx, x + 2, pillY, w - 4, pillH, pillH / 2);
                ctx.fillStyle = rp.pillBg;
                ctx.fill();
                ctx.font = `600 ${Math.round(fontSize * 0.82)}px ${sansFont}`;
                ctx.fillStyle = rp.text;
                ctx.fillText(label, x + 9, baselineY - 1);
            }
        } else if (style === 'blackout') {
            drawRoundedRect(ctx, x + 2, topY, w - 4, h, 4);
            ctx.fillStyle = rp.solid;
            ctx.fill();
        } else if (style === 'washi') {
            ctx.save();
            ctx.translate(x + w / 2, topY + h / 2);
            ctx.rotate(-0.015);
            drawRoundedRect(ctx, -(w - 4) / 2, -h / 2, w - 4, h, 2);
            ctx.fillStyle = rp.tape;
            ctx.fill();
            ctx.fillStyle = rp.text;
            ctx.fillRect(-(w - 4) / 2, -h / 2, 2.5, h);
            ctx.fillRect((w - 4) / 2 - 2.5, -h / 2, 2.5, h);
            ctx.restore();
        } else if (style === 'star') {
            ctx.font = font;
            ctx.fillStyle = rp.text;
            ctx.fillText(getStarGlyph(seg.role, seg.text.length), x + 3, baselineY);
        } else if (style === 'hatch') {
            ctx.save();
            drawRoundedRect(ctx, x + 2, topY, w - 4, h, 3);
            ctx.clip();
            ctx.strokeStyle = rp.solid;
            ctx.lineWidth = 1.6;
            for (let sx = x - h; sx < x + w + h; sx += 5.5) {
                ctx.beginPath();
                ctx.moveTo(sx, topY + h + 2);
                ctx.lineTo(sx + h, topY - 2);
                ctx.stroke();
            }
            ctx.restore();
            ctx.strokeStyle = rp.solid;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(x + 2, topY + h);
            ctx.lineTo(x + w - 2, topY + h);
            ctx.stroke();
        } else if (style === 'vellum') {
            drawRoundedRect(ctx, x + 2, topY, w - 4, h, 5);
            ctx.fillStyle = rp.vellum;
            ctx.fill();
            ctx.strokeStyle = rp.tape;
            ctx.lineWidth = 1;
            ctx.stroke();
        } else if (style === 'void') {
            const inner = seg.role === 'char' ? '□' : seg.role === 'user' ? '○' : '…';
            ctx.font = font;
            ctx.fillStyle = rp.text;
            ctx.fillText(`〔${inner}〕`, x + 2, baselineY);
        } else if (style === 'ribbon') {
            const rh = Math.round(fontSize * 1.14);
            const ry = baselineY - Math.round(fontSize * 0.90);
            const rx = x + 2;
            const rw = w - 4;
            ctx.beginPath();
            ctx.moveTo(rx, ry);
            ctx.lineTo(rx + rw, ry);
            ctx.lineTo(rx + rw - 5, ry + rh / 2);
            ctx.lineTo(rx + rw, ry + rh);
            ctx.lineTo(rx, ry + rh);
            ctx.closePath();
            ctx.fillStyle = rp.solid;
            ctx.fill();
            ctx.font = `600 ${Math.round(fontSize * 0.76)}px ${sansFont}`;
            ctx.fillStyle = '#ffffff';
            ctx.fillText(getRoleDisplayLabel(seg.role), rx + 7, baselineY - 1);
        }

        x += w;
    }
}

export function drawMaskLegendCanvas(ctx, startX, y, contentW, compiled, { sansFont, isDark, dpr, maskConfig }) {
    if (!compiled?.active || !maskConfig?.showLegend) return 0;
    const meta = getStyleMeta(maskConfig.style);
    if (!meta.hasColorLegend) return 0;

    const roles = [];
    if (compiled.entries.some((e) => e.role === 'char')) roles.push({ role: 'char', sample: '角色', label: 'Char' });
    if (compiled.entries.some((e) => e.role === 'user')) roles.push({ role: 'user', sample: '你名', label: 'User' });
    if (compiled.entries.some((e) => e.role === 'custom')) roles.push({ role: 'custom', sample: '词条', label: '其他' });
    if (!roles.length) return 0;

    const boxH = 34;
    drawRoundedRect(ctx, startX, y, contentW, boxH, 9);
    ctx.fillStyle = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(35,32,28,0.04)';
    ctx.fill();

    const fontSize = 12;
    const font = `400 ${fontSize}px ${sansFont}`;
    const baselineY = y + 21;
    let cx = startX + 12;

    for (const item of roles) {
        const tk = { type: 'mask', text: item.sample, role: item.role };
        const mw = measureMaskTokenCanvas(ctx, tk, { font, sansFont, fontSize, maskConfig });
        drawMaskedCanvasLine(ctx, [{ ...tk, width: mw }], cx, baselineY, {
            font,
            sansFont,
            fontSize,
            textColor: isDark ? '#eceae4' : '#24211d',
            isDark,
            dpr,
            maskConfig,
        });
        cx += mw + 6;
        ctx.font = `500 12px ${sansFont}`;
        ctx.fillStyle = isDark ? '#9a978f' : '#7b7266';
        ctx.fillText(item.label, cx, baselineY);
        cx += ctx.measureText(item.label).width + 18;
    }

    return boxH + 16;
}

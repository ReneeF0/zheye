/**
 * 折页 · 楼层与正则渲染捕获引擎 v1.2.1
 * 支持单层、番外双层(User+Char)、多楼层切片、同楼层多 Roll 独立快照、
 * 正则 HTML/CSS、酒馆助手/小白x前端代码块自动还原与智能去重、
 * 以及「轻舟」旧楼折叠状态栏自动无损展开与旧收藏原地恢复。
 */

import { getSTContext } from './storage.js';

const JSR_TOGGLE_TEXT_RE = /^(?:[▶▼▸▾►▽△▲•·\s]*)?(?:显示|隐藏|展开|收起)?(?:前端)?代码块(?:\s*\(.*\))?$|^(?:show|hide)\s+(?:frontend\s+)?code(?:\s+block)?$/i;
const QINGZHOU_FOLD_TEXT_RE = /(?:已无损隐藏.*状态栏|旧楼状态栏.*隐藏|点击秒开|已折叠旧楼|轻舟.*(?:隐藏|折叠))/i;
const QINGZHOU_CLASS_RE = /\b(?:qz-(?:fold|hide|placeholder|stub|bar|banner|collapsed|mask|card)|qingzhou-(?:fold|hide|placeholder|stub|bar|banner|collapsed))\b/i;

const GENERIC_HTML_IDS = new Set([
    'app', 'root', 'main', 'container', 'content', 'wrapper', 'box', 'card', 'header', 'footer', 'body', 'page',
]);

export function makeFingerprint(text) {
    const normalized = String(text || '')
        .replace(/\s+/g, ' ')
        .trim();
    return `${normalized.slice(0, 72)}|len:${normalized.length}`;
}

export function stripReasoningFromText(text) {
    let out = String(text || '');
    out = out.replace(/<think\b[^>]*>[\s\S]*?<\/think>/gi, '');
    out = out.replace(/<thinking\b[^>]*>[\s\S]*?<\/thinking>/gi, '');
    out = out.replace(/<thought\b[^>]*>[\s\S]*?<\/thought>/gi, '');
    return out.trim();
}

export function extractReasoningFromText(text) {
    const str = String(text || '');
    const matches = [];
    const regex = /<(think|thinking|thought)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = regex.exec(str)) !== null) {
        if (m[2] && m[2].trim()) matches.push(m[2].trim());
    }
    return matches.join('\n\n');
}

export function isFrontendHtmlCode(text, hasJsrMarker = false) {
    const t = String(text || '').trim();
    if (t.length < 24) return false;
    if (/^<!doctype\s+html/i.test(t)) return true;
    if (/^<html[\s>]/i.test(t)) return true;
    if (/<head[\s>][\s\S]*<\/head>/i.test(t) && /<body[\s>]/i.test(t)) return true;
    if (hasJsrMarker && /^<[a-z!]/i.test(t) && /<\/[a-z]+>/i.test(t)) return true;
    if (
        /^<(?:style|div|section|main|article|script|link|header|footer|svg)\b/i.test(t) &&
        /<style[\s>][\s\S]*<\/style>/i.test(t) &&
        /<(?:div|section|table|span|p|main|header|article|svg|button)\b/i.test(t)
    ) {
        return true;
    }
    return false;
}

function isJsrChromeElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'pre' || tag === 'code' || tag === 'iframe') return false;

    const cls = typeof el.className === 'string' ? el.className : '';
    if (/\b(?:TH-collapse-code-block-button|TH-render-btn|th-collapse-code-block|xb-collapse-btn)\b/i.test(cls)) {
        return true;
    }

    if (el.querySelector('pre, iframe, article, blockquote')) return false;
    const txt = (el.textContent || '').trim();
    if (txt && txt.length <= 32 && JSR_TOGGLE_TEXT_RE.test(txt)) {
        return true;
    }
    return false;
}

// ==================== 轻舟 (Qingzhou) 旧楼折叠状态栏适配 ====================

function isQingzhouPlaceholderElement(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'pre' || tag === 'code' || tag === 'iframe' || tag === 'style' || tag === 'script') return false;

    const cls = typeof el.className === 'string' ? el.className : '';
    if (
        QINGZHOU_CLASS_RE.test(cls) ||
        el.hasAttribute('data-qz-placeholder') ||
        el.hasAttribute('data-qingzhou-placeholder') ||
        el.hasAttribute('data-qz-fold-bar') ||
        el.hasAttribute('data-qingzhou-fold-bar')
    ) {
        if (!el.querySelector('iframe, pre, article')) return true;
    }

    if (el.querySelector('iframe, pre, article, blockquote, table')) return false;
    const pCount = el.querySelectorAll('p').length;
    if (pCount > 1) return false;

    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && txt.length <= 68 && QINGZHOU_FOLD_TEXT_RE.test(txt)) {
        return true;
    }
    return false;
}

function findQingzhouFoldBars(root) {
    if (!root) return [];
    const matched = [];
    const all = Array.from(root.querySelectorAll('*'));
    for (const el of all) {
        if (isQingzhouPlaceholderElement(el)) {
            matched.push(el);
        }
    }
    return matched.filter((el) => !matched.some((other) => other !== el && other.contains(el)));
}

/**
 * 清理克隆/历史 HTML 中的轻舟折叠占位条，并尝试还原被轻舟隐藏的同级真实节点与 data-srcdoc
 */
export function stripQingzhouPlaceholders(root) {
    if (!root) return { removedCount: 0 };
    let removedCount = 0;

    // 1. 还原被轻舟通过 hidden/display:none 或 data-srcdoc 休眠的节点
    const qzHiddenSelectors = [
        '[data-qz-hidden]',
        '[data-qingzhou-hidden]',
        '[data-qz-orig-display]',
        '[data-qingzhou-orig-display]',
        '[class*="qz-hidden"]',
        '[class*="qingzhou-hidden"]',
        '[class*="qz-folded"]',
        '[class*="qingzhou-folded"]',
    ].join(',');
    root.querySelectorAll?.(qzHiddenSelectors)?.forEach((el) => {
        const origDisp = el.getAttribute('data-qz-orig-display') || el.getAttribute('data-qingzhou-orig-display') || '';
        el.removeAttribute('hidden');
        el.removeAttribute('data-qz-hidden');
        el.removeAttribute('data-qingzhou-hidden');
        if (origDisp) {
            el.style.display = origDisp;
        } else if (el.style?.display === 'none') {
            el.style.removeProperty('display');
        }
        el.classList?.remove('qz-hidden', 'qingzhou-hidden', 'qz-folded', 'qingzhou-folded');
    });

    root.querySelectorAll?.('iframe')?.forEach((fr) => {
        if (!fr.getAttribute('srcdoc')) {
            const stashed =
                fr.getAttribute('data-qz-srcdoc') ||
                fr.getAttribute('data-qingzhou-srcdoc') ||
                fr.getAttribute('data-orig-srcdoc') ||
                fr.getAttribute('data-srcdoc');
            if (stashed) fr.setAttribute('srcdoc', stashed);
        }
        if (fr.style?.display === 'none') {
            fr.style.removeProperty('display');
        }
    });

    // 2. 移除所有轻舟折叠占位横条
    const bars = findQingzhouFoldBars(root);
    for (const bar of bars) {
        const checkUnhideSibling = (sib) => {
            if (!sib || sib.nodeType !== Node.ELEMENT_NODE) return;
            const idLower = (sib.id || '').toLowerCase();
            if (idLower.includes('data-source') || idLower.includes('datasource')) return;
            if (sib.style?.display === 'none' || sib.hasAttribute('hidden')) {
                const looksLikeRender =
                    sib.tagName.toLowerCase() === 'iframe' ||
                    Boolean(sib.querySelector?.('iframe, .TH-render, style')) ||
                    /\b(?:TH-|render|status|topbar|card|panel|widget)\b/i.test(String(sib.className || ''));
                if (looksLikeRender) {
                    sib.removeAttribute('hidden');
                    sib.style.removeProperty('display');
                }
            }
        };
        checkUnhideSibling(bar.previousElementSibling);
        checkUnhideSibling(bar.nextElementSibling);

        try {
            bar.remove();
            removedCount++;
        } catch (_) {}
    }

    // 3. 清理残留的裸文本
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const strayTexts = [];
    let tn;
    while ((tn = walker.nextNode())) {
        const txt = (tn.nodeValue || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length <= 64 && QINGZHOU_FOLD_TEXT_RE.test(txt)) {
            strayTexts.push(tn);
        }
    }
    for (const tnNode of strayTexts) {
        tnNode.remove();
        removedCount++;
    }

    return { removedCount };
}

/**
 * 收藏捕获前：如果活 DOM 中的楼层正处于「轻舟」旧楼折叠状态，自动点开其「展开」按钮并等待还原完毕
 */
async function ensureQingzhouUnfoldedInDom(mesEl) {
    if (!mesEl) return false;
    const bars = findQingzhouFoldBars(mesEl);
    if (!bars.length) return false;

    const beforeIframes = mesEl.querySelectorAll('iframe').length;

    for (const bar of bars) {
        const buttons = Array.from(bar.querySelectorAll('button, [role="button"], .btn, span, a'));
        const expandBtn = buttons.find((b) => /展开|恢复|打开|显示/.test((b.textContent || '').trim()));
        try {
            (expandBtn || bar).click();
        } catch (_) {}
    }

    const deadline = Date.now() + 700;
    while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 35));
        const remaining = findQingzhouFoldBars(mesEl);
        const nowIframes = mesEl.querySelectorAll('iframe').length;
        if (remaining.length === 0 || nowIframes > beforeIframes) {
            await new Promise((r) => setTimeout(r, 120));
            return true;
        }
    }
    return true;
}

/**
 * 调用酒馆原生格式化/正则管线对原始消息重新渲染（用于离线旧楼层或旧收藏缺失状态栏时原地无损恢复）
 */
function formatViaTavernPipeline(rawText, { name = '', isSystem = false, isUser = false, mesId = 0 } = {}) {
    const ctx = getSTContext();
    if (!ctx || typeof ctx.messageFormatting !== 'function') return '';
    try {
        const html = ctx.messageFormatting(
            String(rawText || ''),
            String(name || ''),
            Boolean(isSystem),
            Boolean(isUser),
            Number(mesId ?? 0),
        );
        return typeof html === 'string' ? html : '';
    } catch (_) {
        return '';
    }
}

function extractFrontendFingerprint(rawDoc) {
    const src = String(rawDoc || '');

    const cssClasses = new Set();
    const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
    let sm;
    let cssRaw = '';
    while ((sm = styleRe.exec(src)) !== null) {
        cssRaw += '\n' + (sm[1] || '');
        const clsMatches = (sm[1] || '').match(/\.([a-zA-Z_-][a-zA-Z0-9_-]{3,})/g) || [];
        for (const c of clsMatches) {
            const lower = c.toLowerCase();
            if (!lower.startsWith('.zy-')) cssClasses.add(lower);
        }
    }
    const normCss = cssRaw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '').toLowerCase();

    const ids = new Set();
    const idRe = /\bid\s*=\s*["']([^"']{4,64})["']/gi;
    let im;
    while ((im = idRe.exec(src)) !== null) {
        const idVal = im[1].trim().toLowerCase();
        if (idVal && !GENERIC_HTML_IDS.has(idVal) && !idVal.startsWith('zy-')) {
            ids.add(idVal);
        }
    }

    const bodyMatch = src.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
    const bodySlice = bodyMatch
        ? bodyMatch[1]
        : src.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, '');

    const visibleText = bodySlice
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, '')
        .toLowerCase();

    const normBodyHtml = bodySlice
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/\s+/g, '')
        .toLowerCase();

    return { cssClasses, normCss, ids, visibleText, normBodyHtml };
}

function setOverlapRatio(setA, setB) {
    if (!setA.size || !setB.size) return 0;
    let common = 0;
    for (const item of setA) {
        if (setB.has(item)) common++;
    }
    const denom = Math.min(setA.size, setB.size);
    return denom > 0 ? common / denom : 0;
}

function setCommonCount(setA, setB) {
    let common = 0;
    for (const item of setA) {
        if (setB.has(item)) common++;
    }
    return common;
}

export function areFrontendDocsDuplicate(docA, docB) {
    if (!docA || !docB) return false;
    const fpA = typeof docA === 'string' ? extractFrontendFingerprint(docA) : docA;
    const fpB = typeof docB === 'string' ? extractFrontendFingerprint(docB) : docB;

    if (fpA.normBodyHtml.length >= 24 && fpA.normBodyHtml === fpB.normBodyHtml) {
        return true;
    }

    if (fpA.visibleText.length >= 12 && fpB.visibleText.length >= 12) {
        if (fpA.visibleText === fpB.visibleText) return true;
        const shorter = fpA.visibleText.length <= fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
        const longer = fpA.visibleText.length > fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
        if (shorter.length >= 16 && longer.includes(shorter)) {
            return true;
        }
    }

    const sharedIds = setCommonCount(fpA.ids, fpB.ids);
    const cssOverlap = setOverlapRatio(fpA.cssClasses, fpB.cssClasses);
    if (sharedIds >= 2) return true;
    if (sharedIds >= 1 && cssOverlap >= 0.45) return true;

    if (fpA.normCss.length >= 60 && fpB.normCss.length >= 60) {
        if (fpA.normCss === fpB.normCss) return true;
        const shortCss = fpA.normCss.length <= fpB.normCss.length ? fpA.normCss : fpB.normCss;
        const longCss = fpA.normCss.length > fpB.normCss.length ? fpA.normCss : fpB.normCss;
        if (shortCss.length >= 80 && longCss.includes(shortCss.slice(0, Math.min(shortCss.length, 220)))) {
            if (fpA.visibleText.length >= 12 && fpB.visibleText.length >= 12) {
                const sh = fpA.visibleText.length <= fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
                const lg = fpA.visibleText.length > fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
                if (lg.includes(sh.slice(0, Math.min(sh.length, 24))) || sharedIds >= 1) {
                    return true;
                }
            } else {
                return true;
            }
        }
    }

    return false;
}

export function upgradeFrontendCodeBlocksInHtml(renderedHtml, existingIframes = [], preHeightHints = []) {
    const tpl = document.createElement('template');
    tpl.innerHTML = renderedHtml || '';

    // 0. 清理轻舟折叠占位条并解除被隐藏的节点
    const qzRes = stripQingzhouPlaceholders(tpl.content);

    const iframes = Array.isArray(existingIframes)
        ? existingIframes.map((item) => ({ ...item }))
        : [];
    const iframeFps = iframes.map((fr) => extractFrontendFingerprint(fr?.srcdoc || ''));

    // 1. 标记“显示前端代码块”等酒馆助手/小白x切换按钮
    let foundAnyJsrChrome = false;
    const chromeNodes = [];
    for (const el of Array.from(tpl.content.querySelectorAll('*'))) {
        if (isJsrChromeElement(el)) {
            foundAnyJsrChrome = true;
            chromeNodes.push(el);
        }
    }

    const removePreOrWrapper = (pre) => {
        const parentDetails = pre.closest('details');
        if (parentDetails && parentDetails.querySelectorAll('pre').length === 1) {
            const summary = parentDetails.querySelector('summary');
            if (summary && JSR_TOGGLE_TEXT_RE.test((summary.textContent || '').trim())) {
                parentDetails.remove();
                return;
            }
        }
        pre.remove();
    };

    const replacePreOrWrapper = (pre, slot) => {
        const parentDetails = pre.closest('details');
        if (parentDetails && parentDetails.querySelectorAll('pre').length === 1) {
            const summary = parentDetails.querySelector('summary');
            if (summary && JSR_TOGGLE_TEXT_RE.test((summary.textContent || '').trim())) {
                parentDetails.replaceWith(slot);
                return;
            }
        }
        pre.replaceWith(slot);
    };

    // 2. 将所有前端 HTML <pre> 与已有 iframe 槽位比对并升级
    const preList = Array.from(tpl.content.querySelectorAll('pre'));
    let preHintIdx = 0;
    for (const pre of preList) {
        const codeEl = pre.querySelector('code');
        const rawCode = (codeEl ? codeEl.textContent : pre.textContent) || '';
        const trimmed = rawCode.trim();
        const langClass = `${pre.className || ''} ${codeEl?.className || ''}`;
        const hasHint =
            foundAnyJsrChrome ||
            /\b(?:language-html|lang-html|html|TH-code)\b/i.test(langClass) ||
            Boolean(pre.previousElementSibling && isJsrChromeElement(pre.previousElementSibling));

        if (!isFrontendHtmlCode(trimmed, hasHint)) {
            continue;
        }

        const preFp = extractFrontendFingerprint(trimmed);
        const hintHeight = Number(preHeightHints[preHintIdx++] || 0);

        let matchedIdx = -1;
        for (let k = 0; k < iframes.length; k++) {
            if (iframes[k]?.srcdoc && areFrontendDocsDuplicate(iframeFps[k], preFp)) {
                matchedIdx = k;
                break;
            }
        }

        if (matchedIdx >= 0) {
            iframes[matchedIdx] = {
                srcdoc: trimmed,
                height: iframes[matchedIdx].height > 30 ? iframes[matchedIdx].height : (hintHeight > 30 ? hintHeight : 0),
            };
            iframeFps[matchedIdx] = preFp;

            const existingSlot = tpl.content.querySelector(`.zheye-iframe-slot[data-iframe-idx="${matchedIdx}"]`);
            if (existingSlot) {
                removePreOrWrapper(pre);
            } else {
                const slot = document.createElement('div');
                slot.className = 'zheye-iframe-slot';
                slot.setAttribute('data-iframe-idx', String(matchedIdx));
                replacePreOrWrapper(pre, slot);
            }
            continue;
        }

        const slotIdx = iframes.length;
        iframes.push({
            srcdoc: trimmed,
            height: hintHeight > 30 ? hintHeight : 0,
        });
        iframeFps.push(preFp);

        const slot = document.createElement('div');
        slot.className = 'zheye-iframe-slot';
        slot.setAttribute('data-iframe-idx', String(slotIdx));
        replacePreOrWrapper(pre, slot);
    }

    // 3. 终极去重兜底：按文档顺序扫描所有 .zheye-iframe-slot，重复槽位只保留首个
    const keptSlotFps = [];
    const allSlots = Array.from(tpl.content.querySelectorAll('.zheye-iframe-slot'));
    for (const slot of allSlots) {
        const idx = Number(slot.getAttribute('data-iframe-idx'));
        const info = iframes[idx];
        if (!info?.srcdoc) {
            slot.remove();
            continue;
        }
        const fp = iframeFps[idx] || extractFrontendFingerprint(info.srcdoc);
        const isDup = keptSlotFps.some((prevFp) => areFrontendDocsDuplicate(prevFp, fp));
        if (isDup) {
            slot.remove();
        } else {
            keptSlotFps.push(fp);
        }
    }

    // 4. 移除残留的“显示前端代码块”按钮/外壳与裸文本节点
    for (const node of chromeNodes) {
        try {
            node.remove();
        } catch (_) {}
    }

    const walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_TEXT);
    const bareTextNodes = [];
    let tNode;
    while ((tNode = walker.nextNode())) {
        const txt = (tNode.nodeValue || '').trim();
        if (txt && txt.length <= 32 && JSR_TOGGLE_TEXT_RE.test(txt)) {
            bareTextNodes.push(tNode);
        }
    }
    bareTextNodes.forEach((n) => n.remove());

    tpl.content.querySelectorAll('.TH-collapse-code-block-button, .code_block_header').forEach((n) => {
        if (!(n.textContent || '').trim() || JSR_TOGGLE_TEXT_RE.test((n.textContent || '').trim())) {
            n.remove();
        }
    });

    return {
        html: tpl.innerHTML,
        iframes,
        hadQingzhouPlaceholder: qzRes.removedCount > 0,
    };
}

/**
 * 详情展示与导出通用入口：
 * 若某条历史收藏是在轻舟折叠状态下保存的（带有折叠占位条且丢失了状态栏），自动剥离占位条并尝试经酒馆正则管线原地恢复状态栏！
 */

const PROSE_PROTECTED_ANCESTOR_SELECTOR = '[style], table, details, pre, code, blockquote, figure, svg, .zheye-iframe-slot';

function trimLeadingSpacesInNode(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
        if (!node.nodeValue) continue;
        const cleaned = node.nodeValue.replace(/^[\s\u3000\u00A0]+/, '');
        node.nodeValue = cleaned;
        if (cleaned.length > 0) {
            return;
        }
    }
}

function hasMeaningfulProseContent(el) {
    if (!el) return false;
    if (el.querySelector('img, svg, iframe, .zheye-iframe-slot, video, audio')) return true;
    return Boolean((el.textContent || '').replace(/[\s\u3000\u00A0]+/g, '').length > 0);
}

/**
 * 规范化正文段落结构（专门适配 <content> 等预设包裹层、单换行 <br> 伪段落与原文全角空格 　　）：
 * 1. 绝不触碰带有内联 style 的美化卡片（如名录卡、状态栏）、表格、折叠框、代码块与 iframe 槽位；
 * 2. 将普通正文 <p> 中用 <br> 粘在一起的多行拆成独立的 <p class="zy-prose-p">，确保段距与首行缩进每段一致；
 * 3. 统一剥离正文段首的硬编码全角空格(\u3000)与普通空格，完全交由排版面板的「首行缩进」开关控制。
 */
export function normalizeProseParagraphsInRoot(root) {
    if (!root) return;
    const doc = root.ownerDocument || document;

    const candidates = Array.from(root.querySelectorAll('p'));
    for (const p of candidates) {
        if (!p.parentNode) continue;
        if (p.hasAttribute('style')) continue;
        if (p.closest(PROSE_PROTECTED_ANCESTOR_SELECTOR)) continue;
        // 含块级自定义卡片或 iframe 槽位的段落不做拆分
        if (p.querySelector('div[style], table, details, iframe, .zheye-iframe-slot, pre')) continue;

        const hasBr = Boolean(p.querySelector('br'));
        if (!hasBr) {
            trimLeadingSpacesInNode(p);
            if (hasMeaningfulProseContent(p) && !p.querySelector('img:only-child')) {
                p.classList.add('zy-prose-p');
            }
            continue;
        }

        // 检查 <br> 是否为直接子节点；若是，按 <br> 拆成多个独立 <p class="zy-prose-p">
        const directChildren = Array.from(p.childNodes);
        const hasDirectBr = directChildren.some(
            (n) => n.nodeType === Node.ELEMENT_NODE && n.tagName.toLowerCase() === 'br',
        );

        if (!hasDirectBr) {
            trimLeadingSpacesInNode(p);
            if (hasMeaningfulProseContent(p)) {
                p.classList.add('zy-prose-p');
            }
            continue;
        }

        const groups = [];
        let cur = [];
        for (const child of directChildren) {
            if (child.nodeType === Node.ELEMENT_NODE && child.tagName.toLowerCase() === 'br') {
                if (cur.length > 0) {
                    groups.push(cur);
                    cur = [];
                }
            } else {
                cur.push(child);
            }
        }
        if (cur.length > 0) groups.push(cur);

        const frag = doc.createDocumentFragment();
        for (const nodes of groups) {
            const np = doc.createElement('p');
            if (p.className) np.className = p.className;
            for (const n of nodes) {
                np.appendChild(n);
            }
            trimLeadingSpacesInNode(np);
            if (hasMeaningfulProseContent(np)) {
                if (!np.querySelector('img:only-child')) {
                    np.classList.add('zy-prose-p');
                }
                frag.appendChild(np);
            }
        }

        if (frag.childNodes.length > 0) {
            p.replaceWith(frag);
        } else {
            p.remove();
        }
    }
}

export function normalizeProseParagraphsHtml(htmlString) {
    if (!htmlString) return '';
    const tpl = document.createElement('template');
    tpl.innerHTML = htmlString;
    normalizeProseParagraphsInRoot(tpl.content);
    return tpl.innerHTML;
}

export function resolveEntryRenderable(entry) {
    const rawRendered = entry.renderedHtml || `<p>${escapeHtml(stripReasoningFromText(entry.rawText)).replace(/\n/g, '<br>')}</p>`;
    const upgraded = upgradeFrontendCodeBlocksInHtml(rawRendered, entry.iframes || []);
    const styles = entry.extractedStyles || '';

    if (upgraded.hadQingzhouPlaceholder && upgraded.iframes.length === 0 && entry.rawText) {
        const freshHtml = formatViaTavernPipeline(entry.rawText, {
            name: entry.name,
            isSystem: false,
            isUser: entry.isUser,
            mesId: entry.mesId,
        });
        if (freshHtml) {
            const sanitized = sanitizeHtmlFragment(freshHtml);
            const recovered = upgradeFrontendCodeBlocksInHtml(sanitized.html, sanitized.iframes);
            if (recovered.iframes.length > 0 || sanitized.styles.trim()) {
                return {
                    html: recovered.html,
                    iframes: recovered.iframes,
                    styles: sanitized.styles || styles,
                    recoveredFromQingzhou: true,
                };
            }
        }
    }

    return {
        html: upgraded.html,
        iframes: upgraded.iframes,
        styles,
        recoveredFromQingzhou: false,
    };
}

export function buildAutoResizeSrcdoc(rawSrcdoc, token, { baseHref = '' } = {}) {
    let doc = String(rawSrcdoc || '').trim();
    if (!doc) return '';

    if (!/<html[\s>]/i.test(doc) && !/^<!doctype/i.test(doc)) {
        doc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:transparent;">${doc}</body></html>`;
    }

    if (baseHref && !/<base\b/i.test(doc)) {
        const safeBase = baseHref.replace(/"/g, '&quot;');
        if (/<head[\s>][^>]*>/i.test(doc)) {
            doc = doc.replace(/<head[\s>][^>]*>/i, (m) => `${m}<base href="${safeBase}">`);
        } else if (/<html[\s>][^>]*>/i.test(doc)) {
            doc = doc.replace(/<html[\s>][^>]*>/i, (m) => `${m}<head><base href="${safeBase}"></head>`);
        }
    }

    const helperScript = `<script>
(function(){
  var TOKEN = ${JSON.stringify(String(token || ''))};
  var lastH = 0;
  function calcHeight(){
    var b = document.body;
    if (!b) return 0;
    var maxBottom = 0;
    var kids = b.children;
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      var tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      var r = el.getBoundingClientRect();
      var mb = parseFloat(cs.marginBottom) || 0;
      if (r.height > 0 && (r.bottom + mb) > maxBottom) maxBottom = r.bottom + mb;
    }
    var bStyle = window.getComputedStyle(b);
    var padB = parseFloat(bStyle.paddingBottom) || 0;
    var h = maxBottom > 12 ? Math.ceil(maxBottom + padB + 4) : Math.ceil(b.scrollHeight || b.offsetHeight || 48);
    return Math.min(2600, Math.max(36, h));
  }
  function post(){
    var h = calcHeight();
    if (h > 0 && Math.abs(h - lastH) >= 2) {
      lastH = h;
      try { window.parent.postMessage({ type: 'zheye-iframe-height', token: TOKEN, height: h }, '*'); } catch(e){}
    }
  }
  document.addEventListener('DOMContentLoaded', post);
  window.addEventListener('load', post);
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(function(){ post(); });
    if (document.body) ro.observe(document.body);
    else document.addEventListener('DOMContentLoaded', function(){ if (document.body) ro.observe(document.body); });
  }
  if (typeof MutationObserver !== 'undefined') {
    var mo = new MutationObserver(function(){ setTimeout(post, 30); });
    document.addEventListener('DOMContentLoaded', function(){
      if (document.body) mo.observe(document.body, { childList: true, subtree: true, attributes: true });
    });
  }
  document.addEventListener('click', function(){ setTimeout(post, 50); setTimeout(post, 240); }, true);
  setTimeout(post, 40);
  setTimeout(post, 180);
  setTimeout(post, 520);
  setTimeout(post, 1200);
})();
</script>`;

    if (/<\/body>/i.test(doc)) {
        return doc.replace(/<\/body>/i, `${helperScript}</body>`);
    }
    if (/<\/html>/i.test(doc)) {
        return doc.replace(/<\/html>/i, `${helperScript}</html>`);
    }
    return doc + helperScript;
}

export function getCurrentChatMeta() {
    const ctx = getSTContext();
    if (!ctx) return null;

    const isGroup = Boolean(ctx.groupId);
    const userName = ctx.name1 || '你';

    if (isGroup) {
        const group = Array.isArray(ctx.groups)
            ? ctx.groups.find((g) => String(g.id) === String(ctx.groupId))
            : null;
        const groupName = group?.name || '群聊';
        const chatFile = String(ctx.chatId || group?.chat_id || '');
        const chatKey = `group:${ctx.groupId}::${chatFile}`;
        return {
            chatKey,
            isGroup: true,
            characterId: null,
            characterAvatar: '',
            characterName: groupName,
            groupId: String(ctx.groupId),
            groupName,
            chatFile,
            userName,
        };
    }

    const charIdx = ctx.characterId;
    const charObj = charIdx !== undefined && charIdx !== null ? ctx.characters?.[charIdx] : null;
    if (!charObj && !ctx.chatId) return null;

    const characterAvatar = charObj?.avatar || '';
    const characterName = charObj?.name || ctx.name2 || '未知角色';
    const chatFile = String(ctx.chatId || charObj?.chat || '');
    const chatKey = `char:${characterAvatar || characterName}::${chatFile}`;

    return {
        chatKey,
        isGroup: false,
        characterId: charIdx ?? null,
        characterAvatar,
        characterName,
        groupId: null,
        groupName: '',
        chatFile,
        userName,
    };
}

export function getSwipeInfo(message) {
    if (!message) return { swipeId: 0, swipeTotal: 1, rawText: '' };
    const hasSwipes = Array.isArray(message.swipes) && message.swipes.length > 0;
    const swipeId = hasSwipes ? Number(message.swipe_id ?? 0) : 0;
    const swipeTotal = hasSwipes ? message.swipes.length : 1;
    const rawText = hasSwipes ? String(message.swipes[swipeId] ?? message.mes ?? '') : String(message.mes ?? '');
    return { swipeId, swipeTotal, rawText };
}

export function detectModelAndPreset(message, swipeId) {
    const ctx = getSTContext();
    let model = '';
    let api = '';
    let preset = '';

    const swipeMeta = Array.isArray(message?.swipe_info) ? message.swipe_info[swipeId] : null;
    model =
        swipeMeta?.extra?.model ||
        message?.extra?.model ||
        swipeMeta?.extra?.model_name ||
        message?.extra?.model_name ||
        '';
    api = swipeMeta?.extra?.api || message?.extra?.api || '';

    if (!model) {
        const modelSelectors = [
            '#model_openai_select',
            '#model_claude_select',
            '#model_openrouter_select',
            '#model_google_select',
            '#model_deepseek_select',
            '#model_custom_select',
            '#model_makersuite_select',
            '#model_vertexai_select',
            '#model_xai_select',
            '#model_mistralai_select',
        ];
        for (const sel of modelSelectors) {
            const el = document.querySelector(sel);
            if (el && el.offsetParent !== null && el.value) {
                model = el.options?.[el.selectedIndex]?.text || el.value;
                break;
            }
        }
        if (!model && ctx?.chatCompletionSettings) {
            const ccs = ctx.chatCompletionSettings;
            const source = ccs.chat_completion_source || '';
            api = api || source;
            model =
                ccs[`${source}_model`] ||
                ccs.openrouter_model ||
                ccs.custom_model ||
                ccs.openai_model ||
                ccs.claude_model ||
                ccs.google_model ||
                '';
        }
    }

    try {
        const pm = ctx?.getPresetManager?.();
        if (pm && typeof pm.getSelectedPresetName === 'function') {
            preset = pm.getSelectedPresetName() || '';
        }
    } catch (_) {}

    if (!preset) {
        const presetSelectors = [
            '#settings_preset_openai',
            '#settings_preset_textgenerationwebui',
            '#settings_preset_novel',
            '#settings_preset_kobold',
        ];
        for (const sel of presetSelectors) {
            const el = document.querySelector(sel);
            if (el && el.offsetParent !== null && el.selectedOptions?.[0]) {
                preset = el.selectedOptions[0].text.trim();
                break;
            }
        }
    }

    return {
        model: String(model || '').trim(),
        api: String(api || '').trim(),
        preset: String(preset || '').trim(),
    };
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function basicMarkdownToHtml(rawText) {
    const clean = String(rawText || '').trim();
    if (!clean) return '';
    if (/<(div|section|article|table|details|style|blockquote|p)\b/i.test(clean)) {
        return sanitizeHtmlFragment(clean).html;
    }
    const paragraphs = clean.split(/\n{2,}/);
    return paragraphs
        .map((para) => {
            let line = escapeHtml(para);
            line = line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
            line = line.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>');
            line = line.replace(/`([^`]+)`/g, '<code>$1</code>');
            line = line.replace(/\n/g, '<br>');
            return `<p>${line}</p>`;
        })
        .join('');
}

export function sanitizeHtmlFragment(htmlString) {
    const tpl = document.createElement('template');
    tpl.innerHTML = htmlString || '';
    const styles = [];
    const iframes = [];

    const walk = (root) => {
        const nodes = Array.from(root.childNodes);
        for (const node of nodes) {
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = /** @type {HTMLElement} */ (node);
            const tag = el.tagName.toLowerCase();

            if (tag === 'script' || tag === 'noscript' || tag === 'object' || tag === 'embed') {
                el.remove();
                continue;
            }
            if (tag === 'style') {
                if (el.textContent?.trim()) {
                    styles.push(el.textContent);
                }
                el.remove();
                continue;
            }
            if (tag === 'iframe') {
                let srcdoc = el.getAttribute('srcdoc') || '';
                const height = Math.max(0, Math.min(2000, parseInt(el.style.height || el.getAttribute('height') || '0', 10) || 0));
                if (srcdoc) {
                    const idx = iframes.length;
                    iframes.push({ srcdoc, height });
                    const slot = document.createElement('div');
                    slot.className = 'zheye-iframe-slot';
                    slot.setAttribute('data-iframe-idx', String(idx));
                    el.replaceWith(slot);
                } else {
                    el.remove();
                }
                continue;
            }

            for (const attr of Array.from(el.attributes)) {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on')) {
                    el.removeAttribute(attr.name);
                } else if ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value || '')) {
                    el.removeAttribute(attr.name);
                }
            }

            walk(el);
        }
    };

    walk(tpl.content);
    return {
        html: tpl.innerHTML,
        styles: styles.join('\n'),
        iframes,
    };
}

function captureFromTavernFallback(rawText, message, mesId) {
    const formatted = formatViaTavernPipeline(rawText, {
        name: message?.name,
        isSystem: Boolean(message?.is_system),
        isUser: Boolean(message?.is_user),
        mesId,
    });
    if (formatted) {
        const sanitized = sanitizeHtmlFragment(formatted);
        const upgraded = upgradeFrontendCodeBlocksInHtml(sanitized.html, sanitized.iframes);
        const hasCustomRender =
            Boolean(sanitized.styles.trim()) ||
            upgraded.iframes.length > 0 ||
            /<(div|details|table|section|svg|article)\b/i.test(upgraded.html) ||
            /style\s*=\s*["']/i.test(upgraded.html);
        return {
            renderedHtml: upgraded.html,
            extractedStyles: sanitized.styles,
            iframes: upgraded.iframes,
            hasCustomRender,
        };
    }

    const fallback = basicMarkdownToHtml(stripReasoningFromText(rawText));
    const upgraded = upgradeFrontendCodeBlocksInHtml(fallback, []);
    return {
        renderedHtml: upgraded.html,
        extractedStyles: '',
        iframes: upgraded.iframes,
        hasCustomRender: upgraded.iframes.length > 0,
    };
}

function captureDomRenderedSnapshot(mesEl, rawText, message = null, mesId = 0, wasQingzhouFolded = false) {
    const mesTextEl = mesEl?.querySelector?.('.mes_text');
    if (!mesTextEl) {
        return captureFromTavernFallback(rawText, message, mesId);
    }

    const liveIframes = Array.from(mesTextEl.querySelectorAll('iframe'));
    const capturedIframes = [];
    const liveHeights = [];
    for (const iframe of liveIframes) {
        let srcdoc = iframe.getAttribute('srcdoc') || '';
        if (!srcdoc) {
            try {
                if (iframe.contentDocument?.documentElement) {
                    srcdoc = '<!doctype html>\n' + iframe.contentDocument.documentElement.outerHTML;
                }
            } catch (_) {}
        }
        const rect = iframe.getBoundingClientRect();
        const height = Math.round(rect.height) || parseInt(iframe.style.height || iframe.getAttribute('height') || '0', 10) || 0;
        const safeH = height > 30 ? Math.min(2000, height) : 0;
        liveHeights.push(safeH);
        capturedIframes.push({ srcdoc, height: safeH });
    }

    const clone = mesTextEl.cloneNode(true);
    clone.querySelectorAll?.('.zheye-floor-bar, .zheye-floor-btn, .mes_edit_textarea').forEach((n) => n.remove());

    const qzClean = stripQingzhouPlaceholders(clone);

    const clonePres = Array.from(clone.querySelectorAll('pre'));
    const frontendPreFps = [];
    for (const pre of clonePres) {
        const txt = (pre.querySelector('code')?.textContent ?? pre.textContent ?? '').trim();
        if (isFrontendHtmlCode(txt, true)) {
            frontendPreFps.push(extractFrontendFingerprint(txt));
        }
    }
    const hasFrontendPre = frontendPreFps.length > 0;
    const preHeightHints = new Array(frontendPreFps.length).fill(0);

    const cloneIframes = Array.from(clone.querySelectorAll('iframe'));
    const finalIframes = [];
    let fallbackPreCursor = 0;

    cloneIframes.forEach((el, idx) => {
        const info = capturedIframes[idx];
        let matchedPreIdx = -1;
        if (hasFrontendPre && info?.srcdoc) {
            const frameFp = extractFrontendFingerprint(info.srcdoc);
            matchedPreIdx = frontendPreFps.findIndex((pfp) => areFrontendDocsDuplicate(pfp, frameFp));
        }

        const isRendererManagedFrame =
            matchedPreIdx >= 0 ||
            (hasFrontendPre &&
                (Boolean(el.closest('.TH-render, [class*="TH-"], [class*="xiaobaix"], [class*="lwb"], [data-jsr], [data-lwb], [class*="render"]')) ||
                    !info?.srcdoc ||
                    cloneIframes.length <= frontendPreFps.length));

        if (isRendererManagedFrame) {
            const targetHintIdx = matchedPreIdx >= 0 ? matchedPreIdx : fallbackPreCursor++;
            if (targetHintIdx >= 0 && targetHintIdx < preHeightHints.length && !preHeightHints[targetHintIdx]) {
                preHeightHints[targetHintIdx] = liveHeights[idx] || 0;
            }
            el.remove();
            return;
        }

        if (info && info.srcdoc) {
            const slotIdx = finalIframes.length;
            finalIframes.push(info);
            const slot = document.createElement('div');
            slot.className = 'zheye-iframe-slot';
            slot.setAttribute('data-iframe-idx', String(slotIdx));
            el.replaceWith(slot);
        } else {
            el.remove();
        }
    });

    const sanitized = sanitizeHtmlFragment(clone.innerHTML);
    const mergedIframes = [...finalIframes, ...sanitized.iframes];
    const upgraded = upgradeFrontendCodeBlocksInHtml(sanitized.html, mergedIframes, preHeightHints);

    const hasCustomRender =
        Boolean(sanitized.styles.trim()) ||
        upgraded.iframes.length > 0 ||
        /<(div|details|table|section|svg|article)\b/i.test(upgraded.html) ||
        /style\s*=\s*["']/i.test(upgraded.html);

    if ((wasQingzhouFolded || qzClean.removedCount > 0 || upgraded.hadQingzhouPlaceholder) && upgraded.iframes.length === 0) {
        const recovered = captureFromTavernFallback(rawText, message, mesId);
        if (recovered.iframes.length > 0 || (recovered.hasCustomRender && !hasCustomRender)) {
            return recovered;
        }
    }

    return {
        renderedHtml: upgraded.html,
        extractedStyles: sanitized.styles,
        iframes: upgraded.iframes,
        hasCustomRender,
    };
}

export async function buildEntrySnapshot(mesId, options = {}) {
    const ctx = getSTContext();
    const chat = ctx?.chat;
    if (!Array.isArray(chat) || mesId < 0 || mesId >= chat.length) return null;

    const message = chat[mesId];
    if (!message) return null;

    const { swipeId, swipeTotal, rawText } = getSwipeInfo(message);
    const mesEl = options.mesEl || document.querySelector(`#chat > .mes[mesid="${mesId}"]`);

    // 轻舟旧楼自动无损展开：如果本层被轻舟折叠了状态栏，收藏前先静默触发展开再抓取
    const wasQingzhouFolded = mesEl ? await ensureQingzhouUnfoldedInDom(mesEl) : false;

    const domSnap = captureDomRenderedSnapshot(mesEl, rawText, message, mesId, wasQingzhouFolded);

    const swipeMeta = Array.isArray(message.swipe_info) ? message.swipe_info[swipeId] : null;
    let reasoning =
        swipeMeta?.extra?.reasoning ||
        message.extra?.reasoning ||
        extractReasoningFromText(rawText) ||
        '';
    if (!reasoning && mesEl) {
        const reasonEl = mesEl.querySelector('.mes_reasoning');
        if (reasonEl?.textContent?.trim()) {
            reasoning = reasonEl.textContent.trim();
        }
    }

    return {
        mesId: Number(mesId),
        swipeId,
        swipeTotal,
        isUser: Boolean(message.is_user),
        role: message.is_user ? 'user' : 'char',
        name: String(message.name || (message.is_user ? (ctx.name1 || '你') : (ctx.name2 || '角色'))),
        sendDate: String(message.send_date || ''),
        fingerprint: makeFingerprint(rawText),
        rawText,
        renderedHtml: domSnap.renderedHtml,
        extractedStyles: domSnap.extractedStyles,
        iframes: domSnap.iframes,
        hasCustomRender: domSnap.hasCustomRender,
        reasoning: String(reasoning || '').trim(),
    };
}

export async function createBookmarkPayload({ mode = 'single', mesId, rangeStart, rangeEnd, title = '', recipeOverride = null }) {
    const chatMeta = getCurrentChatMeta();
    const ctx = getSTContext();
    if (!chatMeta || !Array.isArray(ctx?.chat)) return null;

    const primaryEntry = await buildEntrySnapshot(mesId);
    if (!primaryEntry) return null;

    const entries = [];
    let kind = 'single';
    let effectivePrimary = primaryEntry;

    if (mode === 'pairNext' && mesId < ctx.chat.length - 1) {
        const nextEntry = await buildEntrySnapshot(mesId + 1);
        if (nextEntry) {
            entries.push(primaryEntry);
            entries.push(nextEntry);
            kind = 'pair';
            // User 楼层向下打包 Char 回复时，以 Char 回复为主锚点（正确抓取模型/预设/Roll 与正文摘要）
            if (primaryEntry.isUser && !nextEntry.isUser) {
                effectivePrimary = nextEntry;
            }
        } else {
            entries.push(primaryEntry);
        }
    } else if (mode === 'pair' && mesId > 0) {
        const prevEntry = await buildEntrySnapshot(mesId - 1);
        if (prevEntry) {
            entries.push(prevEntry);
            entries.push(primaryEntry);
            kind = 'pair';
        } else {
            entries.push(primaryEntry);
        }
    } else if (mode === 'range') {
        const start = Math.max(0, Math.min(rangeStart ?? mesId, rangeEnd ?? mesId));
        const end = Math.min(ctx.chat.length - 1, Math.max(rangeStart ?? mesId, rangeEnd ?? mesId));
        const cappedEnd = Math.min(end, start + 29);
        for (let i = start; i <= cappedEnd; i++) {
            const snap = await buildEntrySnapshot(i);
            if (snap) entries.push(snap);
        }
        kind = entries.length > 1 ? 'range' : 'single';
        if (effectivePrimary.isUser && entries.length > 1) {
            const firstChar = entries.find((en) => !en.isUser);
            if (firstChar) effectivePrimary = firstChar;
        }
    } else {
        entries.push(primaryEntry);
        kind = 'single';
    }

    const primaryMsg = ctx.chat[effectivePrimary.mesId] || ctx.chat[mesId];
    const detected = detectModelAndPreset(primaryMsg, effectivePrimary.swipeId);

    const id = `zy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    return {
        id,
        kind,
        title: String(title || '').trim(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chat: chatMeta,
        primary: effectivePrimary,
        entries,
        recipe: {
            model: recipeOverride?.model ?? detected.model,
            api: recipeOverride?.api ?? detected.api,
            preset: recipeOverride?.preset ?? detected.preset,
            styleTags: Array.isArray(recipeOverride?.styleTags) ? recipeOverride.styleTags : [],
            note: String(recipeOverride?.note || '').trim(),
        },
    };
}

export function getPlainExcerpt(bookmark, maxLen = 140) {
    let raw = stripReasoningFromText(bookmark?.primary?.rawText || '');
    raw = raw.replace(/```(?:html)?\s*[\s\S]*?(?:<!doctype\s+html|<html|<style)[\s\S]*?```/gi, ' ');
    raw = raw.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
    raw = raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
    const text = raw
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!text) return '';
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen).trim() + '…';
}

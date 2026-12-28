/**
 * 折页 · 楼层与正则渲染捕获引擎
 * 支持单层、番外双层(User+Char)、多楼层切片、同楼层多 Roll 独立快照、
 * 正则 HTML/CSS、酒馆助手(JS-Slash-Runner)/小白盒前端代码块自动还原与智能去重，
 * 以及模型与预设自动探测。
 */

import { getSTContext } from './storage.js';

const JSR_TOGGLE_TEXT_RE = /^(?:[▶▼▸▾►▽△▲•·\s]*)?(?:显示|隐藏|展开|收起)?(?:前端)?代码块(?:\s*\(.*\))?$|^(?:show|hide)\s+(?:frontend\s+)?code(?:\s+block)?$/i;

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

    // 只检查不包含正文/代码块的浅层提示元素，避免误删大容器
    if (el.querySelector('pre, iframe, article, blockquote')) return false;
    const txt = (el.textContent || '').trim();
    if (txt && txt.length <= 32 && JSR_TOGGLE_TEXT_RE.test(txt)) {
        return true;
    }
    return false;
}

/**
 * 提取前端文档的多维内容指纹（剥离 <!doctype>/<head> 通用样板，避免不同卡片误判，同时精准识别同一张卡的源码版与 JSR/小白盒已运行版）
 */
function extractFrontendFingerprint(rawDoc) {
    const src = String(rawDoc || '');

    // 1. 提取 <style> 中的 CSS 类名选择器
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

    // 2. 提取非通用元素 id
    const ids = new Set();
    const idRe = /\bid\s*=\s*["']([^"']{4,64})["']/gi;
    let im;
    while ((im = idRe.exec(src)) !== null) {
        const idVal = im[1].trim().toLowerCase();
        if (idVal && !GENERIC_HTML_IDS.has(idVal) && !idVal.startsWith('zy-')) {
            ids.add(idVal);
        }
    }

    // 3. 提取 body 内的可读纯文本（去除 <head>/<style>/<script> 与标签）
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

    // 1. 去除 head/style/script 后正文 HTML 完全相同
    if (fpA.normBodyHtml.length >= 24 && fpA.normBodyHtml === fpB.normBodyHtml) {
        return true;
    }

    // 2. 可见文本高度一致或一方完整包含另一方（例如原始 <pre> 里的 [TIME | 22:18 Tue.] 数据块原样留在已渲染的 outerHTML 里）
    if (fpA.visibleText.length >= 12 && fpB.visibleText.length >= 12) {
        if (fpA.visibleText === fpB.visibleText) return true;
        const shorter = fpA.visibleText.length <= fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
        const longer = fpA.visibleText.length > fpB.visibleText.length ? fpA.visibleText : fpB.visibleText;
        if (shorter.length >= 16 && longer.includes(shorter)) {
            return true;
        }
    }

    // 3. 共享专属元素 ID + 样式重叠（或共享 >=2 个专属 ID）
    const sharedIds = setCommonCount(fpA.ids, fpB.ids);
    const cssOverlap = setOverlapRatio(fpA.cssClasses, fpB.cssClasses);
    if (sharedIds >= 2) return true;
    if (sharedIds >= 1 && cssOverlap >= 0.45) return true;

    // 4. CSS 规则块高度重合（例如同一份状态栏模板：raw <pre> 与运行后 outerHTML 的 <style> 几乎一致）
    if (fpA.normCss.length >= 60 && fpB.normCss.length >= 60) {
        if (fpA.normCss === fpB.normCss) return true;
        const shortCss = fpA.normCss.length <= fpB.normCss.length ? fpA.normCss : fpB.normCss;
        const longCss = fpA.normCss.length > fpB.normCss.length ? fpA.normCss : fpB.normCss;
        if (shortCss.length >= 80 && longCss.includes(shortCss.slice(0, Math.min(shortCss.length, 220)))) {
            // 若两者都有明显且完全不同的可见文本（如两个不同数据块套用同套皮肤），则不算重复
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

/**
 * 渲染/导出通用升级器：
 * 1. 清理酒馆助手/小白盒残留的“显示前端代码块”按钮；
 * 2. 将前端 HTML <pre><code> 自动还原为 iframe 占位槽；
 * 3. 智能去重：如果旧收藏或捕获结果里同时存在已渲染 iframe 槽位和原始 <pre> 源码块，自动合并为唯一一个干净渲染框（绝不渲染两次）。
 */
export function upgradeFrontendCodeBlocksInHtml(renderedHtml, existingIframes = [], preHeightHints = []) {
    const tpl = document.createElement('template');
    tpl.innerHTML = renderedHtml || '';

    const iframes = Array.isArray(existingIframes)
        ? existingIframes.map((item) => ({ ...item }))
        : [];
    const iframeFps = iframes.map((fr) => extractFrontendFingerprint(fr?.srcdoc || ''));

    // 1. 标记“显示前端代码块”等酒馆助手/小白盒切换按钮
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

        // 检查是否与已存在的 iframe 槽位属于同一张前端卡片
        let matchedIdx = -1;
        for (let k = 0; k < iframes.length; k++) {
            if (iframes[k]?.srcdoc && areFrontendDocsDuplicate(iframeFps[k], preFp)) {
                matchedIdx = k;
                break;
            }
        }

        if (matchedIdx >= 0) {
            // 优先用干净无污染的原始 <pre> 源码替换旧的 outerHTML，同时保留旧的实测高度
            iframes[matchedIdx] = {
                srcdoc: trimmed,
                height: iframes[matchedIdx].height > 30 ? iframes[matchedIdx].height : (hintHeight > 30 ? hintHeight : 0),
            };
            iframeFps[matchedIdx] = preFp;

            const existingSlot = tpl.content.querySelector(`.zheye-iframe-slot[data-iframe-idx="${matchedIdx}"]`);
            if (existingSlot) {
                // 已有槽位在 DOM 中，直接删除冗余的 <pre>，避免同一内容渲染两次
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

    // 3. 终极去重兜底：按文档顺序扫描所有 .zheye-iframe-slot，若存在重复渲染槽位只保留首个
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
    };
}

/**
 * 为沙盒 iframe 注入轻量自适应高度脚本（不改动原始存储数据，仅在展示与导出时拼装）
 */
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

function captureDomRenderedSnapshot(mesEl, rawText) {
    const mesTextEl = mesEl?.querySelector?.('.mes_text');
    if (!mesTextEl) {
        const fallback = basicMarkdownToHtml(stripReasoningFromText(rawText));
        const upgraded = upgradeFrontendCodeBlocksInHtml(fallback, []);
        return {
            renderedHtml: upgraded.html,
            extractedStyles: '',
            iframes: upgraded.iframes,
            hasCustomRender: upgraded.iframes.length > 0,
        };
    }

    // 1. 记录活 DOM 中所有 iframe 的实际渲染高度与可读 srcdoc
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

    // 2. 收集克隆里的所有前端 HTML <pre> 源码块与指纹（JSR / 小白盒会隐藏原 <pre> 并额外渲染一个 iframe）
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

    // 3. 去重处理 live iframe：
    //    凡是与某个前端 <pre> 匹配，或处于 JSR / 小白盒渲染容器内的 iframe，仅借用其真实高度并移除重复 iframe，
    //    后续统一由干净的 <pre> 还原，彻底避免双重渲染。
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

    // 4. 清洗宿主层 script/危险属性，并提取非 iframe 的内联 <style>
    const sanitized = sanitizeHtmlFragment(clone.innerHTML);
    const mergedIframes = [...finalIframes, ...sanitized.iframes];

    // 5. 将所有前端 HTML <pre><code> 升级为沙盒 iframe 占位槽，去重并清除“显示前端代码块”按钮
    const upgraded = upgradeFrontendCodeBlocksInHtml(sanitized.html, mergedIframes, preHeightHints);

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

export function buildEntrySnapshot(mesId, options = {}) {
    const ctx = getSTContext();
    const chat = ctx?.chat;
    if (!Array.isArray(chat) || mesId < 0 || mesId >= chat.length) return null;

    const message = chat[mesId];
    if (!message) return null;

    const { swipeId, swipeTotal, rawText } = getSwipeInfo(message);
    const mesEl = options.mesEl || document.querySelector(`#chat > .mes[mesid="${mesId}"]`);
    const domSnap = captureDomRenderedSnapshot(mesEl, rawText);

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

export function createBookmarkPayload({ mode = 'single', mesId, rangeStart, rangeEnd, title = '', recipeOverride = null }) {
    const chatMeta = getCurrentChatMeta();
    const ctx = getSTContext();
    if (!chatMeta || !Array.isArray(ctx?.chat)) return null;

    const primaryEntry = buildEntrySnapshot(mesId);
    if (!primaryEntry) return null;

    const entries = [];
    let kind = 'single';

    if (mode === 'pair' && mesId > 0) {
        const prevEntry = buildEntrySnapshot(mesId - 1);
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
            const snap = buildEntrySnapshot(i);
            if (snap) entries.push(snap);
        }
        kind = entries.length > 1 ? 'range' : 'single';
    } else {
        entries.push(primaryEntry);
        kind = 'single';
    }

    const msg = ctx.chat[mesId];
    const detected = detectModelAndPreset(msg, primaryEntry.swipeId);

    const id = `zy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    return {
        id,
        kind,
        title: String(title || '').trim(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        chat: chatMeta,
        primary: primaryEntry,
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

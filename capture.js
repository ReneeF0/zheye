/**
 * 折页 · 楼层与正则渲染捕获引擎
 * 支持单层、番外双层(User+Char)、多楼层切片、同楼层多 Roll 独立快照、
 * 正则 HTML/CSS、酒馆助手(JS-Slash-Runner)/小白盒前端代码块自动还原为沙盒 iframe，
 * 以及模型与预设自动探测。
 */

import { getSTContext } from './storage.js';

const JSR_TOGGLE_TEXT_RE = /^(?:[▶▼▸▾►▽△▲•·\s]*)?(?:显示|隐藏|展开|收起)?(?:前端)?代码块(?:\s*\(.*\))?$|^(?:show|hide)\s+(?:frontend\s+)?code(?:\s+block)?$/i;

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
    if (/\b(?:TH-collapse-code-block-button|TH-render-btn|th-collapse-code-block)\b/i.test(cls)) {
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

function normalizeCodeSignature(str) {
    return String(str || '').replace(/\s+/g, '').slice(0, 160);
}

/**
 * 渲染/导出通用升级器：
 * 清理酒馆助手/小白盒残留的“显示前端代码块”按钮，并将前端 HTML <pre><code> 自动还原为 iframe 占位槽。
 * 既用于收藏时捕获，也自动兼容之前已经收藏过的旧记录（无需重新收藏）。
 */
export function upgradeFrontendCodeBlocksInHtml(renderedHtml, existingIframes = [], preHeightHints = []) {
    const tpl = document.createElement('template');
    tpl.innerHTML = renderedHtml || '';

    const iframes = Array.isArray(existingIframes)
        ? existingIframes.map((item) => ({ ...item }))
        : [];
    const existingSigs = new Set(iframes.map((fr) => normalizeCodeSignature(fr?.srcdoc)));

    // 1. 标记“显示前端代码块”等酒馆助手/小白盒切换按钮
    let foundAnyJsrChrome = false;
    const chromeNodes = [];
    for (const el of Array.from(tpl.content.querySelectorAll('*'))) {
        if (isJsrChromeElement(el)) {
            foundAnyJsrChrome = true;
            chromeNodes.push(el);
        }
    }

    // 2. 将所有前端 HTML <pre> 替换为 iframe 槽位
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

        const sig = normalizeCodeSignature(trimmed);
        const hintHeight = Number(preHeightHints[preHintIdx++] || 0);

        // 若已经存在同内容的 iframe 槽位，直接移除多余的 <pre> 源码块避免重复渲染
        if (existingSigs.has(sig)) {
            const parentDetails = pre.closest('details');
            if (parentDetails && parentDetails.querySelectorAll('pre').length === 1) {
                const summary = parentDetails.querySelector('summary');
                if (summary && JSR_TOGGLE_TEXT_RE.test((summary.textContent || '').trim())) {
                    parentDetails.remove();
                    continue;
                }
            }
            pre.remove();
            continue;
        }

        existingSigs.add(sig);
        const slotIdx = iframes.length;
        iframes.push({
            srcdoc: trimmed,
            height: hintHeight > 30 ? hintHeight : 0,
        });

        const slot = document.createElement('div');
        slot.className = 'zheye-iframe-slot';
        slot.setAttribute('data-iframe-idx', String(slotIdx));

        // 若是 <details><summary>显示前端代码块</summary><pre>...</pre></details>，整块替换
        const parentDetails = pre.closest('details');
        if (parentDetails && parentDetails.querySelectorAll('pre').length === 1) {
            const summary = parentDetails.querySelector('summary');
            if (summary && JSR_TOGGLE_TEXT_RE.test((summary.textContent || '').trim())) {
                parentDetails.replaceWith(slot);
                continue;
            }
        }

        pre.replaceWith(slot);
    }

    // 3. 移除残留的“显示前端代码块”按钮/外壳与裸文本节点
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

    // 2. 检测是否存在前端 HTML <pre> 源码块（JSR / 小白盒会隐藏原 <pre> 并额外渲染一个 iframe）
    const clonePres = Array.from(clone.querySelectorAll('pre'));
    const hasFrontendPre = clonePres.some((pre) => {
        const txt = (pre.querySelector('code')?.textContent ?? pre.textContent ?? '').trim();
        return isFrontendHtmlCode(txt, true);
    });

    // 3. 去重处理 live iframe：
    //    若属于 <pre> 对应的 JSR 渲染 iframe，则借用它的实测高度并移除重复 iframe，统一由 <pre> 无损还原；
    //    否则作为独立 iframe 保留。
    const cloneIframes = Array.from(clone.querySelectorAll('iframe'));
    const finalIframes = [];
    const preHeightHints = [];
    cloneIframes.forEach((el, idx) => {
        const info = capturedIframes[idx];
        const isJsrManagedFrame =
            hasFrontendPre &&
            (Boolean(el.closest('.TH-render, [class*="TH-"], [data-jsr], [class*="render"]')) ||
                !info?.srcdoc ||
                cloneIframes.length <= clonePres.length);

        if (isJsrManagedFrame) {
            preHeightHints.push(liveHeights[idx] || 0);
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

    // 5. 将所有前端 HTML <pre><code> 升级为沙盒 iframe 占位槽，同时清除“显示前端代码块”按钮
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
    // 摘要预览里剥离前端 HTML 代码块与 style/script，避免卡片列表出现代码片段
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

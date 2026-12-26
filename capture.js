/**
 * 折页 · 楼层与正则渲染捕获引擎
 * 支持单层、番外双层(User+Char)、多楼层切片、同楼层多 Roll 独立快照、
 * 正则 HTML/CSS 与同源 iframe srcdoc 捕获，以及模型与预设自动探测。
 */

import { getSTContext } from './storage.js';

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

    // 1. 优先读该 Roll / 消息本身记录的模型
    const swipeMeta = Array.isArray(message?.swipe_info) ? message.swipe_info[swipeId] : null;
    model =
        swipeMeta?.extra?.model ||
        message?.extra?.model ||
        swipeMeta?.extra?.model_name ||
        message?.extra?.model_name ||
        '';
    api = swipeMeta?.extra?.api || message?.extra?.api || '';

    // 2. 若消息里未记录，探测当前激活的模型选择器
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

    // 3. 探测当前激活的预设名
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
    // 如果本身看起来就是 HTML 片段则做安全清洗后保留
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

    // 收集并移除 script 与危险属性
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
                const height = Math.max(120, Math.min(900, parseInt(el.style.height || el.getAttribute('height') || '360', 10) || 360));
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

            // 移除内联事件与 javascript: URL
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
        return {
            renderedHtml: fallback,
            extractedStyles: '',
            iframes: [],
            hasCustomRender: false,
        };
    }

    // 捕获活 DOM 中的同源/srcdoc iframe 内容
    const liveIframes = Array.from(mesTextEl.querySelectorAll('iframe'));
    const capturedIframes = [];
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
        const height = Math.max(140, Math.min(920, Math.round(rect.height) || parseInt(iframe.getAttribute('height') || '360', 10) || 360));
        capturedIframes.push({ srcdoc, height });
    }

    const clone = mesTextEl.cloneNode(true);
    // 移除可能由本插件或其他小控件注入的无关元素
    clone.querySelectorAll?.('.zheye-floor-bar, .zheye-floor-btn, .mes_edit_textarea').forEach((n) => n.remove());

    // 将克隆里的 iframe 替换为占位槽位
    const cloneIframes = Array.from(clone.querySelectorAll('iframe'));
    const finalIframes = [];
    cloneIframes.forEach((el, idx) => {
        const info = capturedIframes[idx];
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

    // 检查是否包含正则生成的自定义样式/结构
    const hasCustomRender =
        Boolean(sanitized.styles.trim()) ||
        mergedIframes.length > 0 ||
        /<(div|details|table|section|svg|article)\b/i.test(sanitized.html) ||
        /style\s*=\s*["']/i.test(sanitized.html);

    return {
        renderedHtml: sanitized.html,
        extractedStyles: sanitized.styles,
        iframes: mergedIframes,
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

    // 提取思维链（消息 extra / swipe_info / DOM / 标签）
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
        const cappedEnd = Math.min(end, start + 29); // 单次切片最多 30 层，防存储膨胀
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
    const raw = stripReasoningFromText(bookmark?.primary?.rawText || '');
    // 去掉多余 HTML 标签以做干净预览
    const text = raw
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen).trim() + '…';
}

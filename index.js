/**
 * 折页 · 聊天收藏插件主入口 (ST 1.12+ / ST 1.20.1 / SillyDroid / TauriTavern 2.5.1)
 * - TT 有界投影模式：通过 official ChatSurface participant v1 挂载楼层按钮并同步释放
 * - ST / SD 静态模式：通过标准事件监听挂载楼层按钮
 * - 支持：魔法棒入口、输入框旁入口、可拖动贴边悬浮球（三者均可在设置中自由开关）
 * - 支持：楼层最顶端 + 楼层最底部/编辑旁双触点、多 Roll 动态亮灭角标、跨卡跳转与高楼层前后文速览
 */

import {
    getSettings,
    saveSettings,
    loadBookmarks,
    onStoreChange,
    getFloorSwipeBookmark,
    getFloorDistinctRollCount,
    getFloorMentionBookmarks,
    addOrReplaceBookmark,
    cleanAllExtensionData,
    getSTContext,
    isTauriTavern,
} from './storage.js';
import {
    getCurrentChatMeta,
    getSwipeInfo,
    createBookmarkPayload,
    makeFingerprint,
    stripReasoningFromText,
} from './capture.js';
import {
    ICON_BOOKMARK_OUTLINE,
    ICON_BOOKMARK_FILLED,
    registerUiActions,
    openFloorPopover,
    openLibraryModal,
    refreshLibraryIfOpen,
    showToast,
} from './ui.js';

let initialized = false;
let chatSurfaceManaged = false;
let chatSurfaceRegistered = false;
let scanTimer = null;

/** 记录当前已挂载的楼层元素，便于快速刷新亮灭状态与角标 */
const mountedFloors = new Map();

// ==================== 1. TauriTavern ChatSurface Hook ====================

export function registerChatSurface() {
    if (chatSurfaceRegistered) return;
    const api = window.__TAURITAVERN__?.api?.chatSurface;
    if (api?.isManagedOwnershipRequired?.() === true) {
        chatSurfaceManaged = true;
        chatSurfaceRegistered = true;
        api.registerParticipant({
            id: 'zheye-bookmarks/floor-actions',
            protocolVersion: api.protocolVersion,
            didMount({ element, mesid }) {
                return mountFloorButtons(element, Number(mesid));
            },
            didCommitContent({ element, mesid }) {
                updateSingleFloorVisual(element, Number(mesid));
            },
        });
    }
}

// ==================== 2. 楼层顶部 & 底部/编辑旁按钮挂载 ====================

function createFloorButton(mesId, slot) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `zheye-floor-btn zheye-floor-btn--${slot} interactable`;
    btn.setAttribute('data-zheye-slot', slot);
    btn.setAttribute('data-zheye-mesid', String(mesId));
    btn.setAttribute('title', '折页收藏');
    btn.setAttribute('aria-label', '折页收藏');
    btn.innerHTML = `<span class="zheye-btn-ico">${ICON_BOOKMARK_OUTLINE}</span><span class="zheye-btn-badge" hidden></span>`;

    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        handleFloorButtonClick(Number(btn.getAttribute('data-zheye-mesid')), btn);
    });
    return btn;
}

async function handleFloorButtonClick(mesId, anchorEl) {
    const settings = getSettings();
    if (settings.quickClickMode === 'instant') {
        const chatMeta = getCurrentChatMeta();
        const ctx = getSTContext();
        const msg = ctx?.chat?.[mesId];
        if (!chatMeta || !msg) return;
        const { swipeId } = getSwipeInfo(msg);
        const existing = getFloorSwipeBookmark(chatMeta.chatKey, mesId, swipeId);
        if (existing) {
            openLibraryModal({ initialDetailId: existing.id });
            return;
        }
        const payload = await createBookmarkPayload({ mode: 'single', mesId });
        if (payload) {
            await addOrReplaceBookmark(payload);
            showToast(`已收藏 #${mesId} · Roll ${swipeId + 1}`, 'success');
        }
        return;
    }
    openFloorPopover(mesId, anchorEl);
}

function mountFloorButtons(mesEl, mesId) {
    if (!mesEl || !Number.isInteger(mesId) || mesId < 0) return () => {};
    removeFloorButtons(mesEl);

    const settings = getSettings();
    const createdNodes = [];
    const mesBlock = mesEl.querySelector('.mes_block') || mesEl;

    // 1. 顶部按钮：优先放在楼层最顶端(.ch_name / 头部右侧)
    if (settings.showFloorTopBtn) {
        const chName = mesBlock.querySelector('.ch_name');
        const topBtn = createFloorButton(mesId, 'top');
        if (chName) {
            const mesButtons = chName.querySelector('.mes_buttons');
            if (mesButtons) {
                mesButtons.insertBefore(topBtn, mesButtons.firstChild);
            } else {
                chName.appendChild(topBtn);
            }
        } else {
            const topWrap = document.createElement('div');
            topWrap.className = 'zheye-floor-bar zheye-floor-bar--top';
            topWrap.appendChild(topBtn);
            mesBlock.insertBefore(topWrap, mesBlock.firstChild);
            createdNodes.push(topWrap);
        }
        createdNodes.push(topBtn);
    }

    // 2. 底部 / 编辑旁按钮：
    // 若编辑按钮位于 .mes_text 之后（如部分自定义美化主题把操作栏挪到底部），直接紧邻编辑按钮挂载；
    // 否则在 .mes_block 最底部生成一条极简轻盈的右对齐底栏，长文滑到底时随手可点！
    if (settings.showFloorBottomBtn) {
        const bottomBtn = createFloorButton(mesId, 'bottom');
        const editBtn = mesBlock.querySelector('.mes_edit');
        const mesText = mesBlock.querySelector('.mes_text');
        let editIsBelowText = false;

        if (editBtn && mesText) {
            const rel = mesText.compareDocumentPosition(editBtn);
            if (rel & Node.DOCUMENT_POSITION_FOLLOWING) {
                editIsBelowText = true;
            }
        }

        if (editIsBelowText && editBtn?.parentElement) {
            editBtn.parentElement.insertBefore(bottomBtn, editBtn);
            createdNodes.push(bottomBtn);
        } else {
            const bottomWrap = document.createElement('div');
            bottomWrap.className = 'zheye-floor-bar zheye-floor-bar--bottom';
            bottomWrap.appendChild(bottomBtn);
            // 尽量紧跟在 .mes_text 或楼层内容之后，不打扰“思维链”等顶部控件
            mesBlock.appendChild(bottomWrap);
            createdNodes.push(bottomWrap);
        }
    }

    mountedFloors.set(mesEl, { mesId, nodes: createdNodes });
    updateSingleFloorVisual(mesEl, mesId);

    return () => {
        removeFloorButtons(mesEl);
    };
}

function removeFloorButtons(mesEl) {
    const rec = mountedFloors.get(mesEl);
    if (rec) {
        for (const node of rec.nodes) {
            try {
                node.remove();
            } catch (_) {}
        }
        mountedFloors.delete(mesEl);
    }
    mesEl?.querySelectorAll?.('.zheye-floor-btn, .zheye-floor-bar').forEach((n) => n.remove());
}

function updateSingleFloorVisual(mesEl, mesId) {
    if (!mesEl) return;
    const chatMeta = getCurrentChatMeta();
    const ctx = getSTContext();
    const msg = ctx?.chat?.[mesId];
    const { swipeId } = getSwipeInfo(msg);
    const isUser = Boolean(msg?.is_user);

    const isDirectSaved = chatMeta ? Boolean(getFloorSwipeBookmark(chatMeta.chatKey, mesId, swipeId)) : false;
    const totalRolls = chatMeta ? getFloorDistinctRollCount(chatMeta.chatKey, mesId) : 0;
    const mentionedCount = isUser && chatMeta ? getFloorMentionBookmarks(chatMeta.chatKey, mesId).length : 0;

    const isCurrentSaved = isUser ? (isDirectSaved || mentionedCount > 0) : isDirectSaved;
    const badgeCount = isUser ? mentionedCount : totalRolls;

    mesEl.querySelectorAll('.zheye-floor-btn').forEach((btn) => {
        btn.setAttribute('data-zheye-mesid', String(mesId));
        btn.classList.toggle('is-saved', isCurrentSaved);
        btn.classList.toggle('has-other-rolls', !isUser && !isCurrentSaved && totalRolls > 0);
        const ico = btn.querySelector('.zheye-btn-ico');
        if (ico) {
            ico.innerHTML = isCurrentSaved ? ICON_BOOKMARK_FILLED : ICON_BOOKMARK_OUTLINE;
        }
        const badge = btn.querySelector('.zheye-btn-badge');
        if (badge) {
            if (isUser) {
                if (badgeCount > 1) {
                    badge.textContent = String(badgeCount);
                    badge.hidden = false;
                } else {
                    badge.hidden = true;
                }
            } else if (totalRolls > 1 || (!isCurrentSaved && totalRolls > 0)) {
                badge.textContent = String(totalRolls);
                badge.hidden = false;
            } else {
                badge.hidden = true;
            }
        }
        if (isUser) {
            btn.title = isCurrentSaved
                ? `本层已收进折页（共 ${Math.max(1, badgeCount)} 条相关收藏）`
                : '折页收藏（支持连同下一层回复打包）';
        } else {
            btn.title = isCurrentSaved
                ? `已收藏本 Roll（本层共珍藏 ${totalRolls} 个版本）`
                : totalRolls > 0
                    ? `收藏当前 Roll（本层已珍藏 ${totalRolls} 个其他版本）`
                    : '折页收藏';
        }
    });
}

function refreshAllMountedFloors(remount = false) {
    if (chatSurfaceManaged) {
        for (const [el, rec] of Array.from(mountedFloors.entries())) {
            if (!el.isConnected) {
                mountedFloors.delete(el);
                continue;
            }
            if (remount) {
                mountFloorButtons(el, rec.mesId);
            } else {
                updateSingleFloorVisual(el, rec.mesId);
            }
        }
        return;
    }

    const floors = document.querySelectorAll('#chat > .mes[mesid]');
    floors.forEach((el) => {
        const id = Number(el.getAttribute('mesid'));
        if (!Number.isInteger(id)) return;
        if (remount || !mountedFloors.has(el)) {
            mountFloorButtons(el, id);
        } else {
            updateSingleFloorVisual(el, id);
        }
    });
}

function scheduleStaticScan(remount = false) {
    if (chatSurfaceManaged) return;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
        scanTimer = null;
        refreshAllMountedFloors(remount);
    }, 80);
}

// ==================== 3. 三大全局入口（魔法棒 / 输入框旁 / 悬浮球） ====================

function syncGlobalEntryPoints() {
    const s = getSettings();
    syncWandEntry(s.showWandEntry);
    syncInputBarEntry(s.showInputEntry);
    syncFloatingBubble(s.showFloatingEntry, s.floatPos, s.theme);
}

function syncWandEntry(enabled) {
    const existing = document.getElementById('zheye-wand-entry');
    if (!enabled) {
        existing?.remove();
        return;
    }
    if (existing) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) return;

    const item = document.createElement('div');
    item.id = 'zheye-wand-entry';
    item.className = 'list-group-item flex-container flexGap5 interactable';
    item.setAttribute('tabindex', '0');
    item.innerHTML = `<span class="zheye-wand-ico">${ICON_BOOKMARK_FILLED}</span><span>折页 · 聊天收藏</span>`;
    item.addEventListener('click', () => {
        openLibraryModal();
    });
    menu.appendChild(item);
}

function syncInputBarEntry(enabled) {
    const existing = document.getElementById('zheye-input-entry');
    if (!enabled) {
        existing?.remove();
        return;
    }
    if (existing) return;

    const host =
        document.getElementById('leftSendForm') ||
        document.getElementById('rightSendForm') ||
        document.getElementById('nonQRFormItems');
    if (!host) return;

    const btn = document.createElement('div');
    btn.id = 'zheye-input-entry';
    btn.className = 'zheye-input-entry interactable';
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('title', '打开折页收藏馆');
    btn.setAttribute('aria-label', '打开折页收藏馆');
    btn.innerHTML = ICON_BOOKMARK_OUTLINE;
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLibraryModal();
    });
    host.appendChild(btn);
}

function syncFloatingBubble(enabled, pos, theme) {
    const existing = document.getElementById('zheye-float-bubble');
    if (!enabled) {
        if (existing) {
            existing._dragAbort?.abort();
            existing.remove();
        }
        return;
    }

    let bubble = existing;
    if (!bubble) {
        bubble = document.createElement('button');
        bubble.id = 'zheye-float-bubble';
        bubble.type = 'button';
        bubble.className = 'zheye-float-bubble interactable';
        bubble.setAttribute('data-tt-mobile-surface', 'free-window');
        bubble.setAttribute('title', '折页收藏馆（可拖动）');
        bubble.setAttribute('aria-label', '折页收藏馆');
        bubble.innerHTML = ICON_BOOKMARK_FILLED;
        bindBubbleDrag(bubble);
        document.body.appendChild(bubble);
    }

    bubble.setAttribute('data-zheye-theme', theme || 'paper');
    const right = Math.max(8, Math.min(window.innerWidth - 52, Number(pos?.right ?? 14)));
    const bottom = Math.max(24, Math.min(window.innerHeight - 72, Number(pos?.bottom ?? 112)));
    bubble.style.right = `${right}px`;
    bubble.style.bottom = `${bottom}px`;
}

function bindBubbleDrag(bubble) {
    let startX = 0;
    let startY = 0;
    let initRight = 14;
    let initBottom = 112;
    let moved = false;
    let dragging = false;

    const onDown = (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        dragging = true;
        moved = false;
        const pt = e.touches ? e.touches[0] : e;
        startX = pt.clientX;
        startY = pt.clientY;
        initRight = parseFloat(bubble.style.right) || 14;
        initBottom = parseFloat(bubble.style.bottom) || 112;
        bubble.classList.add('is-dragging');
    };

    const onMove = (e) => {
        if (!dragging) return;
        const pt = e.touches ? e.touches[0] : e;
        const dx = pt.clientX - startX;
        const dy = pt.clientY - startY;
        if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
            moved = true;
            if (e.cancelable) e.preventDefault();
        }
        if (!moved) return;
        const nextRight = Math.max(8, Math.min(window.innerWidth - 52, initRight - dx));
        const nextBottom = Math.max(24, Math.min(window.innerHeight - 72, initBottom - dy));
        bubble.style.right = `${nextRight}px`;
        bubble.style.bottom = `${nextBottom}px`;
    };

    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        bubble.classList.remove('is-dragging');
        if (!moved) {
            openLibraryModal();
            return;
        }
        // 自动轻吸贴左右边，不挡屏幕中间文字
        const curRight = parseFloat(bubble.style.right) || 14;
        const snapRight = curRight > window.innerWidth / 2 - 22 ? window.innerWidth - 54 : 14;
        const curBottom = Math.max(24, Math.min(window.innerHeight - 72, parseFloat(bubble.style.bottom) || 112));
        bubble.style.right = `${snapRight}px`;
        bubble.style.bottom = `${curBottom}px`;
        saveSettings({ floatPos: { right: snapRight, bottom: curBottom } });
    };

    const ac = new AbortController();
    bubble._dragAbort = ac;
    const sig = ac.signal;

    bubble.addEventListener('mousedown', onDown, { signal: sig });
    window.addEventListener('mousemove', onMove, { signal: sig });
    window.addEventListener('mouseup', onUp, { signal: sig });

    bubble.addEventListener('touchstart', onDown, { passive: true, signal: sig });
    window.addEventListener('touchmove', onMove, { passive: false, signal: sig });
    window.addEventListener('touchend', onUp, { signal: sig });
}

// ==================== 4. 扩展抽屉里的快捷入口 ====================

function mountExtensionDrawerPanel() {
    if (document.getElementById('zheye-ext-drawer')) return;
    const container =
        document.getElementById('extensions_settings2') ||
        document.getElementById('extensions_settings');
    if (!container) return;

    const wrap = document.createElement('div');
    wrap.id = 'zheye-ext-drawer';
    wrap.className = 'inline-drawer';
    wrap.innerHTML = `
      <div class="inline-drawer-toggle inline-drawer-header">
        <b>折页 · 聊天收藏</b>
        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div class="inline-drawer-content" style="padding: 8px 4px;">
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <button type="button" class="menu_button interactable" id="zheye-drawer-open">打开折页收藏馆</button>
          <button type="button" class="menu_button interactable" id="zheye-drawer-settings">入口与主题设置</button>
        </div>
        <small style="opacity:0.75;">支持单层/番外双层/连续切片、同楼层多 Roll 独立珍藏、正则渲染快照与多格式导出。</small>
      </div>
    `;

    wrap.querySelector('#zheye-drawer-open')?.addEventListener('click', () => openLibraryModal({ initialView: 'list' }));
    wrap.querySelector('#zheye-drawer-settings')?.addEventListener('click', () => openLibraryModal({ initialView: 'settings' }));
    container.appendChild(wrap);
}

// ==================== 5. 跨卡跳回原楼层 & 高楼层上下文速览 ====================

async function ensureBookmarkChatOpen(bookmark) {
    const cur = getCurrentChatMeta();
    if (cur && cur.chatKey === bookmark.chat?.chatKey) return true;

    const ctx = getSTContext();
    if (!ctx || !bookmark.chat) return false;

    try {
        if (bookmark.chat.isGroup && bookmark.chat.groupId) {
            if (typeof ctx.openGroupById === 'function') {
                await ctx.openGroupById(bookmark.chat.groupId);
            }
            if (bookmark.chat.chatFile && typeof ctx.openGroupChat === 'function') {
                await ctx.openGroupChat(bookmark.chat.groupId, bookmark.chat.chatFile);
            }
            return true;
        }

        if (Array.isArray(ctx.characters)) {
            let charIdx = ctx.characters.findIndex(
                (c) => bookmark.chat.characterAvatar && c.avatar === bookmark.chat.characterAvatar,
            );
            if (charIdx < 0 && bookmark.chat.characterName) {
                charIdx = ctx.characters.findIndex((c) => c.name === bookmark.chat.characterName);
            }
            if (charIdx >= 0) {
                if (typeof ctx.selectCharacterById === 'function') {
                    await ctx.selectCharacterById(charIdx);
                }
                const afterSelect = getCurrentChatMeta();
                if (
                    bookmark.chat.chatFile &&
                    afterSelect?.chatFile !== bookmark.chat.chatFile &&
                    typeof ctx.openCharacterChat === 'function'
                ) {
                    await ctx.openCharacterChat(bookmark.chat.chatFile);
                }
                return true;
            }
        }
    } catch (err) {
        console.warn('[折页] switch chat failed:', err);
    }
    return false;
}

function locateFloorIndex(bookmark) {
    const ctx = getSTContext();
    const chat = ctx?.chat;
    if (!Array.isArray(chat) || chat.length === 0) return -1;

    const origIdx = Number(bookmark.primary?.mesId ?? -1);
    const targetFp = bookmark.primary?.fingerprint || '';

    const matchesFp = (msg) => {
        if (!msg) return false;
        if (makeFingerprint(msg.mes) === targetFp) return true;
        if (Array.isArray(msg.swipes)) {
            return msg.swipes.some((s) => makeFingerprint(s) === targetFp);
        }
        return false;
    };

    if (origIdx >= 0 && origIdx < chat.length && (!targetFp || matchesFp(chat[origIdx]))) {
        return origIdx;
    }

    // 楼层若因前文删除而偏移，按指纹重新定位
    if (targetFp) {
        for (let i = chat.length - 1; i >= 0; i--) {
            if (matchesFp(chat[i])) return i;
        }
    }

    if (origIdx >= 0 && origIdx < chat.length) return origIdx;
    return -1;
}

function highlightFloorElement(el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('zheye-jump-highlight');
    void el.offsetWidth;
    el.classList.add('zheye-jump-highlight');
    setTimeout(() => el.classList.remove('zheye-jump-highlight'), 2400);
}

function showSwipeSwitchBanner(mesId, targetSwipeId) {
    const old = document.getElementById('zheye-swipe-banner');
    old?.remove();

    const banner = document.createElement('div');
    banner.id = 'zheye-swipe-banner';
    banner.className = 'zheye-swipe-banner';
    banner.setAttribute('data-zheye-theme', getSettings().theme);
    banner.innerHTML = `
      <span>已定位至 #${mesId}，当前非收藏时的 Roll ${targetSwipeId + 1}</span>
      <button type="button" class="zheye-btn is-accent" data-act="go-swipe">切回 Roll ${targetSwipeId + 1}</button>
      <button type="button" class="zheye-icon-btn" data-act="close">✕</button>
    `;
    document.body.appendChild(banner);

    const timer = setTimeout(() => banner.remove(), 7000);
    banner.addEventListener('click', async (e) => {
        const act = e.target.closest('[data-act]')?.getAttribute('data-act');
        if (act === 'close') {
            clearTimeout(timer);
            banner.remove();
        } else if (act === 'go-swipe') {
            clearTimeout(timer);
            banner.remove();
            const ctx = getSTContext();
            const msg = ctx?.chat?.[mesId];
            if (msg && Array.isArray(msg.swipes) && targetSwipeId < msg.swipes.length) {
                try {
                    if (typeof ctx.swipe?.to === 'function') {
                        await ctx.swipe.to(targetSwipeId, mesId);
                    } else {
                        msg.swipe_id = targetSwipeId;
                        msg.mes = msg.swipes[targetSwipeId];
                        ctx.updateMessageBlock?.(mesId, msg);
                        ctx.saveChat?.();
                    }
                    showToast(`已切回 #${mesId} · Roll ${targetSwipeId + 1}`, 'success');
                } catch (err) {
                    showToast('切换 Roll 失败，请手动在楼层左右滑动切换', 'warning');
                }
            }
        }
    });
}

async function jumpToBookmark(bookmark) {
    const switched = await ensureBookmarkChatOpen(bookmark);
    if (!switched) {
        showToast('未找到原角色或聊天存档，可在收藏馆中直接查看快照', 'warning');
        return;
    }

    // 等待切卡后 DOM 就绪
    await new Promise((r) => setTimeout(r, 220));
    const targetIdx = locateFloorIndex(bookmark);
    if (targetIdx < 0) {
        showToast('原对话中未找到该楼层（可能已被删除）', 'warning');
        return;
    }

    let mesEl = document.querySelector(`#chat > .mes[mesid="${targetIdx}"]`);

    // 若不在当前渲染窗口内，尝试在安全步数内向前加载（防止高楼层卡死手机）
    if (!mesEl) {
        const firstRendered = document.querySelector('#chat > .mes[mesid]');
        const lowestDomIdx = firstRendered ? Number(firstRendered.getAttribute('mesid')) : targetIdx;
        const gap = lowestDomIdx - targetIdx;

        if (gap > 0 && gap <= 120) {
            const showMoreBtn = document.getElementById('show_more_messages');
            for (let step = 0; step < 8 && !mesEl; step++) {
                if (!showMoreBtn || showMoreBtn.offsetParent === null) break;
                showMoreBtn.click();
                await new Promise((r) => setTimeout(r, 260));
                mesEl = document.querySelector(`#chat > .mes[mesid="${targetIdx}"]`);
            }
        }
    }

    if (mesEl) {
        highlightFloorElement(mesEl);
        const ctx = getSTContext();
        const msg = ctx?.chat?.[targetIdx];
        const targetSwipe = Number(bookmark.primary?.swipeId ?? 0);
        if (msg && !msg.is_user && Number(msg.swipe_id ?? 0) !== targetSwipe && Array.isArray(msg.swipes) && msg.swipes[targetSwipe] !== undefined) {
            showSwipeSwitchBanner(targetIdx, targetSwipe);
        }
        return;
    }

    // 超高楼层兜底：不强行渲染几千楼导致卡顿，直接打开详情里的「上下文速览」
    showToast(`#${targetIdx} 属于较早高楼层，已为你免渲染定位，可用「查看前后文」秒看上下文`, 'info');
    openLibraryModal({ initialDetailId: bookmark.id });
}

async function loadContextPeek(bookmark) {
    const cur = getCurrentChatMeta();
    const ctx = getSTContext();
    if (!cur || cur.chatKey !== bookmark.chat?.chatKey || !Array.isArray(ctx?.chat)) {
        return [];
    }

    const targetIdx = locateFloorIndex(bookmark);
    if (targetIdx < 0) return [];

    const start = Math.max(0, targetIdx - 4);
    const end = Math.min(ctx.chat.length - 1, targetIdx + 4);
    const rows = [];

    // TT 滑动窗口模式下，若槽位为 null，尝试经 TT Chat API 读取
    let ttFallbackMap = null;
    if (isTauriTavern() && window.__TAURITAVERN__?.api?.chat && ctx.chat.slice(start, end + 1).some((m) => !m)) {
        try {
            const handle = window.__TAURITAVERN__.api.chat.current.handle();
            let page = await handle.history.tail({ limit: 80 });
            ttFallbackMap = new Map();
            const absorb = (p) => {
                (p.messages || []).forEach((m, i) => ttFallbackMap.set(p.startIndex + i, m));
            };
            absorb(page);
            let guard = 0;
            while (page.hasMoreBefore && page.startIndex > start && guard < 25) {
                page = await handle.history.before(page, { limit: 80 });
                absorb(page);
                guard++;
            }
        } catch (_) {}
    }

    for (let i = start; i <= end; i++) {
        const msg = ctx.chat[i] || ttFallbackMap?.get(i);
        if (!msg) continue;
        const clean = stripReasoningFromText(msg.mes || '')
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        rows.push({
            mesId: i,
            isTarget: i === targetIdx,
            isUser: Boolean(msg.is_user),
            name: msg.name || (msg.is_user ? '你' : '角色'),
            text: clean.slice(0, 260) + (clean.length > 260 ? '…' : ''),
        });
    }
    return rows;
}

// ==================== 6. 主初始化与生命周期 ====================

async function initExtension() {
    if (initialized) return;
    initialized = true;

    registerUiActions({
        onSettingsChanged: () => {
            syncGlobalEntryPoints();
            refreshAllMountedFloors(true);
        },
        onJumpToBookmark: jumpToBookmark,
        onLoadContextPeek: loadContextPeek,
    });

    onStoreChange(() => {
        refreshAllMountedFloors(false);
        refreshLibraryIfOpen();
    });

    const ctx = getSTContext();
    let uiBooted = false;
    let slashRegistered = false;
    const bootUi = async () => {
        await loadBookmarks();
        syncGlobalEntryPoints();
        mountExtensionDrawerPanel();
        if (!uiBooted) {
            uiBooted = true;
            if (!chatSurfaceManaged) {
                scheduleStaticScan(true);
            } else {
                refreshAllMountedFloors(false);
            }
        }

        // 注册斜杠指令 /zheye（仅注册一次）
        if (!slashRegistered) {
            try {
                if (ctx?.SlashCommandParser && ctx?.SlashCommand) {
                    slashRegistered = true;
                    ctx.SlashCommandParser.addCommandObject(
                        ctx.SlashCommand.fromProps({
                            name: 'zheye',
                            callback: () => {
                                openLibraryModal();
                                return '';
                            },
                            helpString: '打开折页聊天收藏馆',
                        }),
                    );
                }
            } catch (_) {}
        }
    };

    if (ctx?.eventSource && ctx?.eventTypes) {
        const { eventSource, eventTypes } = ctx;

        // APP_READY (在 TT deferred activation 中支持 auto-fire)
        if (eventTypes.APP_READY) {
            eventSource.on(eventTypes.APP_READY, () => {
                bootUi();
            });
        }

        const onChatChanged = () => {
            syncGlobalEntryPoints();
            if (chatSurfaceManaged) {
                setTimeout(() => refreshAllMountedFloors(false), 120);
            } else {
                scheduleStaticScan(true);
            }
        };

        const onSwipeOrUpdate = (mesId) => {
            if (typeof mesId === 'number') {
                const el = document.querySelector(`#chat > .mes[mesid="${mesId}"]`);
                if (el) {
                    if (!mountedFloors.has(el) && !chatSurfaceManaged) {
                        mountFloorButtons(el, mesId);
                    } else {
                        updateSingleFloorVisual(el, mesId);
                    }
                    return;
                }
            }
            if (chatSurfaceManaged) {
                refreshAllMountedFloors(false);
            } else {
                scheduleStaticScan(false);
            }
        };

        if (eventTypes.CHAT_CHANGED) eventSource.on(eventTypes.CHAT_CHANGED, onChatChanged);
        if (eventTypes.MESSAGE_SWIPED) eventSource.on(eventTypes.MESSAGE_SWIPED, onSwipeOrUpdate);

        if (!chatSurfaceManaged) {
            const renderEvents = [
                eventTypes.CHARACTER_MESSAGE_RENDERED,
                eventTypes.USER_MESSAGE_RENDERED,
                eventTypes.MESSAGE_UPDATED,
                eventTypes.MORE_MESSAGES_LOADED,
                eventTypes.MESSAGE_DELETED,
            ].filter(Boolean);
            for (const ev of renderEvents) {
                eventSource.on(ev, () => scheduleStaticScan(false));
            }
        }
    }

    // 若页面已经就绪（如热加载或旧版 ST 未派发 APP_READY），确保启动一次
    if (document.readyState === 'complete' || document.readyState === 'interactive') {
        setTimeout(() => {
            bootUi();
        }, 250);
    } else {
        window.addEventListener('DOMContentLoaded', () => bootUi(), { once: true });
    }
}

export function onActivate() {
    initExtension();
}

export async function onClean() {
    await cleanAllExtensionData();
    document.getElementById('zheye-wand-entry')?.remove();
    document.getElementById('zheye-input-entry')?.remove();
    document.getElementById('zheye-float-bubble')?.remove();
    document.getElementById('zheye-ext-drawer')?.remove();
    document.querySelectorAll('.zheye-floor-btn, .zheye-floor-bar').forEach((n) => n.remove());
}

// 兼容未支持 manifest hooks.activate 的旧版 SillyTavern
setTimeout(() => {
    if (!initialized && window.SillyTavern?.getContext) {
        initExtension();
    }
}, 900);

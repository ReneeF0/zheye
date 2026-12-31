/**
 * 折页 · 零毛玻璃高性能 UI 系统
 * - 全程 0 backdrop-filter，保证手机/平板端流畅不发烫
 * - 晨纸 (浅色) / 墨夜 (深色) 双主题一键切换
 * - 独立 Shadow DOM 隔离渲染捕获的正则 HTML/CSS，不污染酒馆界面
 */

import {
    getAllBookmarks,
    getBookmarkById,
    getFloorBookmarks,
    getFloorMentionBookmarks,
    getFloorSwipeBookmark,
    getParallelRolls,
    getSettings,
    saveSettings,
    addOrReplaceBookmark,
    updateBookmark,
    deleteBookmark,
    importBookmarksMerge,
    getBackendLabel,
    getSTContext,
    DEFAULT_EXPORT_PREFS,
    DEFAULT_READING_PREFS,
    getReadingFontStack,
} from './storage.js';
import {
    getCurrentChatMeta,
    getSwipeInfo,
    detectModelAndPreset,
    createBookmarkPayload,
    getPlainExcerpt,
    stripReasoningFromText,
    resolveEntryRenderable,
    normalizeProseParagraphsInRoot,
    buildAutoResizeSrcdoc,
} from './capture.js';
import {
    EXPORT_CARD_STYLES,
    exportBookmarkHtml,
    exportCollectionHtml,
    exportBookmarkPng,
    renderBookmarkPngCanvas,
    exportBookmarkMarkdown,
    exportBookmarksJson,
} from './exporter.js';
import {
    MASK_STYLES,
    DEFAULT_MASK_PREFS,
    collectAutoMaskTargets,
    splitWordList,
    renderMaskTokenHtml,
    getStyleMeta,
    getMaskCssRules,
} from './masking.js';

const ICON_BOOKMARK_OUTLINE = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5v16.2l-6-3.7-6 3.7V4.5z"/></svg>`;
const ICON_BOOKMARK_FILLED = `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5v16.2l-6-3.7-6 3.7V4.5z"/></svg>`;

export { ICON_BOOKMARK_OUTLINE, ICON_BOOKMARK_FILLED };

let hostActions = {
    onSettingsChanged: () => {},
    onJumpToBookmark: async () => {},
    onLoadContextPeek: async () => [],
};

export function registerUiActions(actions) {
    hostActions = { ...hostActions, ...actions };
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function formatShortDate(ts) {
    try {
        const d = new Date(ts || Date.now());
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_) {
        return '';
    }
}

export function showToast(msg, type = 'info') {
    if (window.toastr && typeof window.toastr[type] === 'function') {
        window.toastr[type](msg, '折页');
        return;
    }
    let toast = document.getElementById('zheye-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'zheye-toast';
        toast.className = 'zheye-toast';
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('is-show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('is-show'), 2400);
}

// ==================== 1. 楼层收藏操作弹层 (Popover / Bottom Sheet) ====================

let activePopover = null;

export function closeFloorPopover() {
    if (activePopover) {
        activePopover.remove();
        activePopover = null;
    }
}

export function openFloorPopover(mesId, anchorEl = null) {
    closeFloorPopover();
    const ctx = getSTContext();
    const chatMeta = getCurrentChatMeta();
    if (!ctx || !chatMeta || !Array.isArray(ctx.chat) || !ctx.chat[mesId]) {
        showToast('当前楼层数据不可用', 'warning');
        return;
    }

    const settings = getSettings();
    const msg = ctx.chat[mesId];
    const isUserFloor = Boolean(msg.is_user);
    const { swipeId, swipeTotal } = getSwipeInfo(msg);

    const prevMsg = mesId > 0 ? ctx.chat[mesId - 1] : null;
    const nextMsg = mesId < ctx.chat.length - 1 ? ctx.chat[mesId + 1] : null;

    const prevSnippet = prevMsg
        ? String(prevMsg.mes || '').replace(/\s+/g, ' ').trim().slice(0, 34)
        : '';
    const nextSnippet = nextMsg
        ? String(nextMsg.mes || '').replace(/\s+/g, ' ').trim().slice(0, 34)
        : '';

    const nextSwipe = nextMsg ? getSwipeInfo(nextMsg) : { swipeId: 0, swipeTotal: 1 };

    // 在 User 楼层且下方是 Char 回复时，智能读取下一层 Char 的模型与预设
    const detectTargetMsg = isUserFloor && nextMsg && !nextMsg.is_user ? nextMsg : msg;
    const detectTargetSwipe = isUserFloor && nextMsg && !nextMsg.is_user ? nextSwipe.swipeId : swipeId;
    const detected = detectModelAndPreset(detectTargetMsg, detectTargetSwipe);

    const existingForSwipe = getFloorSwipeBookmark(chatMeta.chatKey, mesId, swipeId);
    const floorAll = isUserFloor
        ? getFloorMentionBookmarks(chatMeta.chatKey, mesId)
        : getFloorBookmarks(chatMeta.chatKey, mesId);
    const otherRollsCount = isUserFloor
        ? 0
        : floorAll.filter((b) => Number(b.primary?.swipeId ?? 0) !== swipeId).length;

    // 检查 User 楼层是否已经把「本层 + 下一层当前 Roll」打包收藏过
    const existingPairNext = isUserFloor && nextMsg
        ? getFloorMentionBookmarks(chatMeta.chatKey, mesId).find((b) => {
            if (b.kind !== 'pair' || !Array.isArray(b.entries) || b.entries.length < 2) return false;
            const firstId = b.entries[0]?.mesId;
            const secondId = b.entries[1]?.mesId;
            if (firstId !== mesId || secondId !== mesId + 1) return false;
            if (!nextMsg.is_user) {
                return Number(b.primary?.swipeId ?? b.entries[1]?.swipeId ?? 0) === nextSwipe.swipeId;
            }
            return true;
        }) || null
        : null;

    // 默认连续切片范围：User 楼层自然向下包（32~35），Char 楼层自然向上包（32~33）
    const defaultRangeStart = isUserFloor
        ? mesId
        : Math.max(0, prevMsg?.is_user ? mesId - 1 : mesId - 2);
    const defaultRangeEnd = isUserFloor
        ? Math.min(ctx.chat.length - 1, mesId + 3)
        : mesId;

    const backdrop = document.createElement('div');
    backdrop.className = 'zheye-pop-backdrop';
    backdrop.setAttribute('data-zheye-theme', settings.theme);
    backdrop.setAttribute('data-tt-mobile-surface', 'backdrop');

    const sheet = document.createElement('div');
    sheet.className = 'zheye-pop-sheet';
    sheet.setAttribute('data-zheye-theme', settings.theme);
    sheet.setAttribute('data-tt-mobile-surface', 'free-window');

    const rollBadge = !isUserFloor
        ? `Roll ${swipeId + 1}${swipeTotal > 1 ? ` / ${swipeTotal}` : ''}`
        : 'User';

    let actionsHtml = '';

    if (isUserFloor) {
        // User 楼层：优先向下打包 Char 回复（如 32 User + 33 Char），不再误收 31 Char + 32 User！
        if (nextMsg) {
            const nextRollLabel = !nextMsg.is_user
                ? ` · Roll ${nextSwipe.swipeId + 1}`
                : '';
            if (existingPairNext) {
                actionsHtml += `
                  <button type="button" class="zheye-pop-btn is-primary" data-act="open-pair-next">
                    <span class="zheye-pop-btn-title">已打包收藏 #${mesId} + #${mesId + 1}${escapeHtml(nextRollLabel)} · 打开查看</span>
                    <span class="zheye-pop-btn-desc">查看完整番外渲染、修改标签或分享导出</span>
                  </button>
                  <button type="button" class="zheye-pop-btn is-danger" data-act="remove-pair-next">
                    <span class="zheye-pop-btn-title">取消该双层打包收藏</span>
                    <span class="zheye-pop-btn-desc">仅删除此条 #${mesId} + #${mesId + 1} 收藏，不影响其他版本</span>
                  </button>
                `;
            } else {
                actionsHtml += `
                  <button type="button" class="zheye-pop-btn is-primary" data-act="save-pair-next">
                    <span class="zheye-pop-btn-title">连同下一层回复打包收藏（#${mesId} + #${mesId + 1}）</span>
                    <span class="zheye-pop-btn-desc">附带 #${mesId + 1} (${escapeHtml(nextMsg.name || '回复')}${escapeHtml(nextRollLabel)})：${escapeHtml(nextSnippet || '…')}</span>
                  </button>
                `;
            }
        }

        if (existingForSwipe) {
            actionsHtml += `
              <button type="button" class="zheye-pop-btn ${!nextMsg ? 'is-primary' : ''}" data-act="open-existing">
                <span class="zheye-pop-btn-title">已单独收藏本层 #${mesId} · 打开查看</span>
                <span class="zheye-pop-btn-desc">查看或编辑这条单层收藏</span>
              </button>
              <button type="button" class="zheye-pop-btn is-danger" data-act="remove-existing">
                <span class="zheye-pop-btn-title">取消单独收藏本层 #${mesId}</span>
                <span class="zheye-pop-btn-desc">不影响已打包的番外收藏</span>
              </button>
            `;
        } else {
            actionsHtml += `
              <button type="button" class="zheye-pop-btn ${!nextMsg ? 'is-primary' : ''}" data-act="save-single">
                <span class="zheye-pop-btn-title">仅收藏本层（#${mesId}）</span>
                <span class="zheye-pop-btn-desc">只保存当前这一层 User 内容</span>
              </button>
            `;
        }
    } else {
        // Char 楼层：单层收藏 + 向上打包上一层 User 设定（如 32 User + 33 Char）
        if (existingForSwipe) {
            actionsHtml += `
              <button type="button" class="zheye-pop-btn is-primary" data-act="open-existing">
                <span class="zheye-pop-btn-title">已收藏本版本 · 打开查看与编辑配方</span>
                <span class="zheye-pop-btn-desc">查看正则渲染、修改文风标签或导出</span>
              </button>
              <button type="button" class="zheye-pop-btn is-danger" data-act="remove-existing">
                <span class="zheye-pop-btn-title">取消收藏当前 Roll</span>
                <span class="zheye-pop-btn-desc">不影响同一楼层其他已收藏的 Roll</span>
              </button>
            `;
        } else {
            actionsHtml += `
              <button type="button" class="zheye-pop-btn is-primary" data-act="save-single">
                <span class="zheye-pop-btn-title">仅收藏本层（#${mesId}）</span>
                <span class="zheye-pop-btn-desc">保留当前 Roll 的完整正文与正则渲染画面</span>
              </button>
            `;
        }

        if (prevMsg) {
            actionsHtml += `
              <button type="button" class="zheye-pop-btn" data-act="save-pair">
                <span class="zheye-pop-btn-title">连同上一层打包收藏（#${mesId - 1} + #${mesId}）</span>
                <span class="zheye-pop-btn-desc">附带 #${mesId - 1} (${escapeHtml(prevMsg.name || '上层')})：${escapeHtml(prevSnippet || '…')}</span>
              </button>
            `;
        }
    }

    actionsHtml += `
      <button type="button" class="zheye-pop-btn" data-act="toggle-range">
        <span class="zheye-pop-btn-title">打包连续多楼层（番外切片）</span>
        <span class="zheye-pop-btn-desc">自定义起止楼层，合成一段完整剧情存档</span>
      </button>
    `;

    sheet.innerHTML = `
      <div class="zheye-pop-head">
        <div>
          <div class="zheye-pop-title">折页收藏 · #${mesId} <span class="zheye-pop-badge">${escapeHtml(rollBadge)}</span></div>
          ${otherRollsCount > 0 ? `<div class="zheye-pop-sub">本层已另存 ${otherRollsCount} 个其他 Roll 版本</div>` : ''}
        </div>
        <button type="button" class="zheye-icon-btn" data-act="close" aria-label="关闭">✕</button>
      </div>

      <div class="zheye-pop-actions">${actionsHtml}</div>

      <div class="zheye-pop-range" hidden>
        <div class="zheye-field-row">
          <label>起始楼层 <input type="number" class="zheye-input" data-field="rangeStart" min="0" max="${ctx.chat.length - 1}" value="${defaultRangeStart}"></label>
          <label>结束楼层 <input type="number" class="zheye-input" data-field="rangeEnd" min="0" max="${ctx.chat.length - 1}" value="${defaultRangeEnd}"></label>
        </div>
        <input type="text" class="zheye-input" data-field="rangeTitle" placeholder="给这段番外起个标题（可选）">
        <button type="button" class="zheye-btn is-accent is-full" data-act="save-range">确认打包收藏</button>
      </div>

      <details class="zheye-pop-recipe">
        <summary>附带配方与标签（可选 · 已自动读取）</summary>
        <div class="zheye-pop-recipe-body">
          <input type="text" class="zheye-input" data-field="title" placeholder="摘录标题 / 番外名（可选）">
          <div class="zheye-field-row">
            <input type="text" class="zheye-input" data-field="model" value="${escapeHtml(detected.model)}" placeholder="模型名">
            <input type="text" class="zheye-input" data-field="preset" value="${escapeHtml(detected.preset)}" placeholder="预设名">
          </div>
          <div class="zheye-tag-chips" data-field="tags">
            ${(settings.customStyleTags || []).map((t) => `<button type="button" class="zheye-chip" data-tag="${escapeHtml(t)}">${escapeHtml(t)}</button>`).join('')}
          </div>
          <input type="text" class="zheye-input" data-field="note" placeholder="顺手记一句批注（可选）">
        </div>
      </details>

      ${floorAll.length > 0 ? `
        <div class="zheye-pop-foot">
          <button type="button" class="zheye-link-btn" data-act="open-floor-all">查看本层相关全部 ${floorAll.length} 条收藏 →</button>
        </div>
      ` : ''}
    `;

    backdrop.appendChild(sheet);
    document.body.appendChild(backdrop);
    activePopover = backdrop;

    const selectedTags = new Set();

    const readQuickRecipe = () => ({
        title: sheet.querySelector('[data-field="title"]')?.value?.trim() || '',
        recipeOverride: {
            model: sheet.querySelector('[data-field="model"]')?.value?.trim() ?? detected.model,
            api: detected.api,
            preset: sheet.querySelector('[data-field="preset"]')?.value?.trim() ?? detected.preset,
            styleTags: Array.from(selectedTags),
            note: sheet.querySelector('[data-field="note"]')?.value?.trim() || '',
        },
    });

    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeFloorPopover();
    });

    sheet.addEventListener('click', async (e) => {
        const chip = e.target.closest('.zheye-chip[data-tag]');
        if (chip) {
            const tag = chip.getAttribute('data-tag');
            if (selectedTags.has(tag)) {
                selectedTags.delete(tag);
                chip.classList.remove('is-selected');
            } else {
                selectedTags.add(tag);
                chip.classList.add('is-selected');
            }
            return;
        }

        const btn = e.target.closest('[data-act]');
        if (!btn) return;
        const act = btn.getAttribute('data-act');

        if (act === 'close') {
            closeFloorPopover();
        } else if (act === 'open-existing' && existingForSwipe) {
            closeFloorPopover();
            openLibraryModal({ initialDetailId: existingForSwipe.id });
        } else if (act === 'remove-existing' && existingForSwipe) {
            await deleteBookmark(existingForSwipe.id);
            closeFloorPopover();
            showToast(`已取消收藏 #${mesId}${!isUserFloor ? ` · Roll ${swipeId + 1}` : ''}`);
        } else if (act === 'open-pair-next' && existingPairNext) {
            closeFloorPopover();
            openLibraryModal({ initialDetailId: existingPairNext.id });
        } else if (act === 'remove-pair-next' && existingPairNext) {
            await deleteBookmark(existingPairNext.id);
            closeFloorPopover();
            showToast(`已取消收藏 #${mesId} + #${mesId + 1}`);
        } else if (act === 'save-single') {
            const { title, recipeOverride } = readQuickRecipe();
            const payload = await createBookmarkPayload({ mode: 'single', mesId, title, recipeOverride });
            if (payload) {
                await addOrReplaceBookmark(payload);
                closeFloorPopover();
                showToast(`已收藏 #${mesId} · ${rollBadge}`, 'success');
            }
        } else if (act === 'save-pair') {
            const { title, recipeOverride } = readQuickRecipe();
            const payload = await createBookmarkPayload({ mode: 'pair', mesId, title, recipeOverride });
            if (payload) {
                await addOrReplaceBookmark(payload);
                closeFloorPopover();
                showToast(`已打包收藏 #${mesId - 1} + #${mesId}`, 'success');
            }
        } else if (act === 'save-pair-next') {
            const { title, recipeOverride } = readQuickRecipe();
            const payload = await createBookmarkPayload({ mode: 'pairNext', mesId, title, recipeOverride });
            if (payload) {
                await addOrReplaceBookmark(payload);
                closeFloorPopover();
                const rollTxt = nextMsg && !nextMsg.is_user ? ` · Roll ${nextSwipe.swipeId + 1}` : '';
                showToast(`已打包收藏 #${mesId} + #${mesId + 1}${rollTxt}`, 'success');
            }
        } else if (act === 'toggle-range') {
            const box = sheet.querySelector('.zheye-pop-range');
            if (box) box.hidden = !box.hidden;
        } else if (act === 'save-range') {
            const start = parseInt(sheet.querySelector('[data-field="rangeStart"]')?.value, 10);
            const end = parseInt(sheet.querySelector('[data-field="rangeEnd"]')?.value, 10);
            const rangeTitle = sheet.querySelector('[data-field="rangeTitle"]')?.value?.trim() || '';
            const { title, recipeOverride } = readQuickRecipe();
            const payload = await createBookmarkPayload({
                mode: 'range',
                mesId,
                rangeStart: Number.isNaN(start) ? mesId : start,
                rangeEnd: Number.isNaN(end) ? mesId : end,
                title: rangeTitle || title,
                recipeOverride,
            });
            if (payload) {
                await addOrReplaceBookmark(payload);
                closeFloorPopover();
                showToast(`已打包收藏 ${payload.entries.length} 层楼`, 'success');
            }
        } else if (act === 'open-floor-all' && floorAll.length > 0) {
            closeFloorPopover();
            openLibraryModal({ initialDetailId: floorAll[0].id });
        }
    });
}

// ==================== 2. 全局折页收藏馆 (Modal) ====================

const modalState = {
    isOpen: false,
    view: 'list', // 'list' | 'detail' | 'settings'
    detailId: null,
    renderMode: 'rendered', // 'rendered' | 'raw'
    hideReasoning: true,
    search: '',
    scope: 'all', // 'all' | 'currentChar' | 'bundle' | 'single'
    filterChar: '',
    filterModel: '',
    filterPreset: '',
    filterTag: '',
    pageLimit: 30,
};

function ensurePreviewMaskCss() {
    if (document.getElementById('zheye-mask-preview-css')) return;
    const styleEl = document.createElement('style');
    styleEl.id = 'zheye-mask-preview-css';
    const lightCss = getMaskCssRules(false, '[data-zheye-theme="paper"]');
    const darkCss = getMaskCssRules(true, '[data-zheye-theme="ink"]');
    styleEl.textContent = lightCss + '\n' + darkCss;
    document.head.appendChild(styleEl);
}

function openPngPreviewLightbox(dataUrl, onDownload) {
    document.getElementById('zheye-png-lightbox')?.remove();
    const settings = getSettings();
    const overlay = document.createElement('div');
    overlay.id = 'zheye-png-lightbox';
    overlay.className = 'zheye-lightbox';
    overlay.setAttribute('data-zheye-theme', settings.theme);
    overlay.setAttribute('data-tt-mobile-surface', 'fullscreen-window');
    overlay.innerHTML = `
      <div class="zheye-lightbox-bar">
        <span class="zheye-lightbox-title">分享长图预览（可长按保存或点右侧下载）</span>
        <div class="zheye-lightbox-acts">
          <button type="button" class="zheye-btn is-accent" data-lb="save">保存图片</button>
          <button type="button" class="zheye-icon-btn" data-lb="close" aria-label="关闭">✕</button>
        </div>
      </div>
      <div class="zheye-lightbox-stage">
        <img src="${dataUrl}" alt="折页分享长图预览" class="zheye-lightbox-img">
      </div>
    `;
    overlay.addEventListener('click', async (e) => {
        if (e.target === overlay || e.target.closest('[data-lb="close"]')) {
            overlay.remove();
            return;
        }
        if (e.target.closest('[data-lb="save"]')) {
            try {
                await onDownload();
            } catch (err) {
                showToast(`保存失败：${err.message || err}`, 'error');
            }
        }
    });
    document.body.appendChild(overlay);
}

let modalRoot = null;

export function isLibraryOpen() {
    return Boolean(modalRoot && modalState.isOpen);
}

export function closeLibraryModal() {
    if (modalRoot) {
        modalRoot.remove();
        modalRoot = null;
    }
    modalState.isOpen = false;
}

export function openLibraryModal(opts = {}) {
    const settings = getSettings();
    modalState.hideReasoning = settings.hideReasoningDefault;
    modalState.pageLimit = 30;

    if (opts.initialView) {
        modalState.view = opts.initialView;
    } else if (opts.initialDetailId) {
        modalState.view = 'detail';
        modalState.detailId = opts.initialDetailId;
    } else {
        modalState.view = 'list';
        modalState.detailId = null;
    }

    if (!modalRoot) {
        modalRoot = document.createElement('div');
        modalRoot.id = 'zheye-modal-root';
        modalRoot.className = 'zheye-modal-backdrop';
        modalRoot.setAttribute('data-tt-mobile-surface', 'backdrop');
        modalRoot.addEventListener('click', (e) => {
            if (e.target === modalRoot) closeLibraryModal();
        });
        document.body.appendChild(modalRoot);
    }

    modalState.isOpen = true;
    renderLibraryModal();
}

export function refreshLibraryIfOpen() {
    if (!isLibraryOpen()) return;
    // 在详情编辑配方或设置页时不整页重绘，避免打断手机键盘输入焦点
    if (modalState.view === 'list') {
        renderLibraryModal();
    } else {
        const countEl = modalRoot?.querySelector('.zheye-count-pill');
        if (countEl) countEl.textContent = String(getAllBookmarks().length);
    }
}

function getFilteredBookmarks() {
    const all = getAllBookmarks();
    const curChat = getCurrentChatMeta();
    const q = modalState.search.trim().toLowerCase();

    return all.filter((b) => {
        if (modalState.scope === 'currentChar' && curChat) {
            if (b.chat?.characterName !== curChat.characterName) return false;
        } else if (modalState.scope === 'bundle') {
            if (b.kind === 'single') return false;
        } else if (modalState.scope === 'single') {
            if (b.kind !== 'single') return false;
        }

        if (modalState.filterChar && b.chat?.characterName !== modalState.filterChar) return false;
        if (modalState.filterModel && (b.recipe?.model || '') !== modalState.filterModel) return false;
        if (modalState.filterPreset && (b.recipe?.preset || '') !== modalState.filterPreset) return false;
        if (modalState.filterTag && !(b.recipe?.styleTags || []).includes(modalState.filterTag)) return false;

        if (q) {
            const hay = [
                b.title,
                b.chat?.characterName,
                b.primary?.rawText,
                b.recipe?.model,
                b.recipe?.preset,
                b.recipe?.note,
                ...(b.recipe?.styleTags || []),
                ...(b.entries || []).map((e) => e.rawText),
            ]
                .filter(Boolean)
                .join('\n')
                .toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });
}

function renderLibraryModal() {
    if (!modalRoot) return;
    const settings = getSettings();
    const all = getAllBookmarks();
    modalRoot.setAttribute('data-zheye-theme', settings.theme);

    const shell = document.createElement('div');
    shell.className = 'zheye-modal-shell';
    shell.setAttribute('data-zheye-theme', settings.theme);
    shell.setAttribute('data-tt-mobile-surface', 'fullscreen-window');

    const themeLabel = settings.theme === 'ink' ? '晨纸' : '墨夜';

    shell.innerHTML = `
      <header class="zheye-header">
        <div class="zheye-header-left">
          ${modalState.view !== 'list' ? `<button type="button" class="zheye-icon-btn" data-nav="list" aria-label="返回列表">←</button>` : ''}
          <span class="zheye-brand">折页</span>
          <span class="zheye-count-pill">${all.length}</span>
        </div>
        <div class="zheye-header-right">
          <button type="button" class="zheye-pill-btn" data-act="toggle-theme" title="切换配色">${themeLabel}</button>
          <button type="button" class="zheye-pill-btn ${modalState.view === 'settings' ? 'is-active' : ''}" data-nav="settings">设置</button>
          <button type="button" class="zheye-icon-btn" data-act="close-modal" aria-label="关闭">✕</button>
        </div>
      </header>
      <div class="zheye-body" id="zheye-modal-body"></div>
    `;

    modalRoot.innerHTML = '';
    modalRoot.appendChild(shell);

    const bodyEl = shell.querySelector('#zheye-modal-body');

    if (modalState.view === 'list') {
        renderListView(bodyEl, all);
    } else if (modalState.view === 'detail') {
        renderDetailView(bodyEl);
    } else if (modalState.view === 'settings') {
        renderSettingsView(bodyEl, all);
    }

    shell.addEventListener('click', (e) => {
        const navBtn = e.target.closest('[data-nav]');
        if (navBtn) {
            const target = navBtn.getAttribute('data-nav');
            modalState.view = target === 'settings' && modalState.view === 'settings' ? 'list' : target;
            renderLibraryModal();
            return;
        }
        const actBtn = e.target.closest('[data-act]');
        if (!actBtn) return;
        const act = actBtn.getAttribute('data-act');
        if (act === 'close-modal') {
            closeLibraryModal();
        } else if (act === 'toggle-theme') {
            const nextTheme = getSettings().theme === 'ink' ? 'paper' : 'ink';
            saveSettings({ theme: nextTheme });
            hostActions.onSettingsChanged();
            renderLibraryModal();
        }
    });
}

// ---------- 列表视图 ----------

function renderListView(container, allBookmarks) {
    const chars = Array.from(new Set(allBookmarks.map((b) => b.chat?.characterName).filter(Boolean))).sort();
    const models = Array.from(new Set(allBookmarks.map((b) => b.recipe?.model).filter(Boolean))).sort();
    const presets = Array.from(new Set(allBookmarks.map((b) => b.recipe?.preset).filter(Boolean))).sort();
    const tags = Array.from(new Set(allBookmarks.flatMap((b) => b.recipe?.styleTags || []).filter(Boolean))).sort();

    const filtered = getFilteredBookmarks();
    const visible = filtered.slice(0, modalState.pageLimit);

    container.innerHTML = `
      <div class="zheye-toolbar">
        <div class="zheye-search-wrap">
          <input type="search" class="zheye-input zheye-search" placeholder="搜索正文、番外标题、批注、模型或预设…" value="${escapeHtml(modalState.search)}">
        </div>
        <div class="zheye-scope-tabs">
          <button type="button" class="zheye-tab ${modalState.scope === 'all' ? 'is-active' : ''}" data-scope="all">全部</button>
          <button type="button" class="zheye-tab ${modalState.scope === 'currentChar' ? 'is-active' : ''}" data-scope="currentChar">当前角色</button>
          <button type="button" class="zheye-tab ${modalState.scope === 'bundle' ? 'is-active' : ''}" data-scope="bundle">番外打包</button>
          <button type="button" class="zheye-tab ${modalState.scope === 'single' ? 'is-active' : ''}" data-scope="single">单层摘录</button>
        </div>
        <div class="zheye-filter-row">
          <select class="zheye-select" data-filter="char">
            <option value="">全部角色</option>
            ${chars.map((c) => `<option value="${escapeHtml(c)}" ${modalState.filterChar === c ? 'selected' : ''}>${escapeHtml(c)}</option>`).join('')}
          </select>
          <select class="zheye-select" data-filter="model">
            <option value="">全部模型</option>
            ${models.map((m) => `<option value="${escapeHtml(m)}" ${modalState.filterModel === m ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('')}
          </select>
          <select class="zheye-select" data-filter="preset">
            <option value="">全部预设</option>
            ${presets.map((p) => `<option value="${escapeHtml(p)}" ${modalState.filterPreset === p ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
          </select>
          <select class="zheye-select" data-filter="tag">
            <option value="">全部文风</option>
            ${tags.map((t) => `<option value="${escapeHtml(t)}" ${modalState.filterTag === t ? 'selected' : ''}>#${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="zheye-card-list">
        ${visible.length === 0 ? `
          <div class="zheye-empty">
            <div class="zheye-empty-title">${allBookmarks.length === 0 ? '书页还空着呢' : '没有找到匹配的收藏'}</div>
            <div class="zheye-empty-desc">${allBookmarks.length === 0 ? '在任意聊天楼层的顶部或底部点一下书签图标，就能把心动楼层、番外双层或多个 Roll 珍藏进来。' : '试试清空搜索词或放宽筛选条件。'}</div>
          </div>
        ` : visible.map((b) => renderCardItemHtml(b)).join('')}
      </div>

      ${filtered.length > visible.length ? `
        <div class="zheye-load-more">
          <button type="button" class="zheye-btn" data-act="load-more">加载更多（剩余 ${filtered.length - visible.length} 条）</button>
        </div>
      ` : ''}
    `;

    const searchInput = container.querySelector('.zheye-search');
    let searchTimer = null;
    searchInput?.addEventListener('input', (e) => {
        modalState.search = e.target.value;
        modalState.pageLimit = 30;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            const listEl = container.querySelector('.zheye-card-list');
            const moreEl = container.querySelector('.zheye-load-more');
            const nextFiltered = getFilteredBookmarks();
            const nextVisible = nextFiltered.slice(0, modalState.pageLimit);
            if (listEl) {
                listEl.innerHTML = nextVisible.length === 0
                    ? `<div class="zheye-empty"><div class="zheye-empty-title">没有找到匹配的收藏</div><div class="zheye-empty-desc">换个关键词试试看。</div></div>`
                    : nextVisible.map((b) => renderCardItemHtml(b)).join('');
            }
            if (moreEl) moreEl.remove();
        }, 160);
    });

    container.querySelectorAll('[data-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
            modalState.scope = btn.getAttribute('data-scope');
            modalState.pageLimit = 30;
            renderLibraryModal();
        });
    });

    container.querySelectorAll('[data-filter]').forEach((sel) => {
        sel.addEventListener('change', () => {
            const key = sel.getAttribute('data-filter');
            if (key === 'char') modalState.filterChar = sel.value;
            if (key === 'model') modalState.filterModel = sel.value;
            if (key === 'preset') modalState.filterPreset = sel.value;
            if (key === 'tag') modalState.filterTag = sel.value;
            modalState.pageLimit = 30;
            renderLibraryModal();
        });
    });

    container.addEventListener('click', (e) => {
        const moreBtn = e.target.closest('[data-act="load-more"]');
        if (moreBtn) {
            modalState.pageLimit += 30;
            renderLibraryModal();
            return;
        }
        const card = e.target.closest('.zheye-card[data-id]');
        if (card) {
            modalState.detailId = card.getAttribute('data-id');
            modalState.view = 'detail';
            renderLibraryModal();
        }
    });
}

function renderCardItemHtml(b) {
    const kindText = b.kind === 'pair' ? '番外双层' : b.kind === 'range' ? `${b.entries?.length || 2}层切片` : '';
    const rollText = !b.primary?.isUser ? `Roll ${(b.primary?.swipeId ?? 0) + 1}` : 'User';
    const excerpt = getPlainExcerpt(b, 130);
    const pairPrompt = b.kind === 'pair' && b.entries?.[0]?.isUser
        ? String(b.entries[0].rawText || '').replace(/\s+/g, ' ').trim().slice(0, 62)
        : '';

    const metaPills = [];
    if (b.recipe?.model) metaPills.push(`<span class="zheye-mini-pill">${escapeHtml(b.recipe.model)}</span>`);
    if (b.recipe?.preset) metaPills.push(`<span class="zheye-mini-pill">${escapeHtml(b.recipe.preset)}</span>`);
    for (const tag of (b.recipe?.styleTags || []).slice(0, 3)) {
        metaPills.push(`<span class="zheye-mini-pill is-tag">#${escapeHtml(tag)}</span>`);
    }

    return `
      <article class="zheye-card" data-id="${escapeHtml(b.id)}">
        <div class="zheye-card-head">
          <div class="zheye-card-who">
            <span class="zheye-char-name">${escapeHtml(b.chat?.characterName || '角色')}</span>
            <span class="zheye-mono">#${b.primary?.mesId ?? 0} · ${escapeHtml(rollText)}</span>
            ${kindText ? `<span class="zheye-kind-badge">${kindText}</span>` : ''}
          </div>
          <span class="zheye-time">${formatShortDate(b.createdAt)}</span>
        </div>
        ${b.title ? `<div class="zheye-card-title">${escapeHtml(b.title)}</div>` : ''}
        ${pairPrompt ? `<div class="zheye-card-prompt">「${escapeHtml(pairPrompt)}${pairPrompt.length >= 62 ? '…' : ''}」</div>` : ''}
        <div class="zheye-card-excerpt">${escapeHtml(excerpt || '（该楼层以自定义正则画面为主，点击展开查看）')}</div>
        ${(metaPills.length || b.recipe?.note) ? `
          <div class="zheye-card-foot">
            <div class="zheye-card-pills">${metaPills.join('')}</div>
            ${b.recipe?.note ? `<div class="zheye-card-note">✎ ${escapeHtml(b.recipe.note.slice(0, 44))}</div>` : ''}
          </div>
        ` : ''}
      </article>
    `;
}

// ---------- 详情阅读视图 ----------

function renderDetailView(container) {
    const bookmark = getBookmarkById(modalState.detailId);
    if (!bookmark) {
        modalState.view = 'list';
        renderLibraryModal();
        return;
    }

    const settings = getSettings();
    const parallels = getParallelRolls(bookmark);
    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];
    const recipe = bookmark.recipe || { model: '', preset: '', styleTags: [], note: '' };

    container.innerHTML = `
      <div class="zheye-detail">
        <div class="zheye-detail-bar">
          <div class="zheye-seg-group">
            <button type="button" class="zheye-seg ${modalState.renderMode === 'rendered' ? 'is-active' : ''}" data-rmode="rendered">渲染视图</button>
            <button type="button" class="zheye-seg ${modalState.renderMode === 'raw' ? 'is-active' : ''}" data-rmode="raw">纯净原文</button>
          </div>
          <div class="zheye-detail-bar-right">
            <button type="button" class="zheye-pill-btn" data-dact="toggle-typo">排版</button>
            <button type="button" class="zheye-pill-btn ${!modalState.hideReasoning ? 'is-active' : ''}" data-dact="toggle-reason">
              ${modalState.hideReasoning ? '思维链已藏' : '显示思维链'}
            </button>
            <button type="button" class="zheye-pill-btn" data-dact="copy-text">复制</button>
          </div>
        </div>

        <div class="zheye-typo-panel" id="zheye-typo-panel" hidden></div>

        ${parallels.length > 1 ? `
          <div class="zheye-parallel-bar">
            <span class="zheye-parallel-label">本层平行 Roll：</span>
            <div class="zheye-parallel-pills">
              ${parallels.map((p) => `
                <button type="button" class="zheye-chip ${p.id === bookmark.id ? 'is-selected' : ''}" data-switch-id="${escapeHtml(p.id)}">
                  Roll ${(p.primary?.swipeId ?? 0) + 1}${p.kind === 'pair' ? '·番外' : ''}
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div class="zheye-detail-meta">
          <div class="zheye-detail-kicker">
            ${escapeHtml(bookmark.chat?.characterName || '角色')} · #${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}
          </div>
          ${bookmark.title ? `<h3 class="zheye-detail-title">${escapeHtml(bookmark.title)}</h3>` : ''}
        </div>

        <div class="zheye-stage" id="zheye-detail-stage"></div>

        <div class="zheye-detail-actions">
          <button type="button" class="zheye-btn is-accent" data-dact="jump">跳回原楼层</button>
          <button type="button" class="zheye-btn" data-dact="peek">查看前后文</button>
          <button type="button" class="zheye-btn" data-dact="toggle-export">导出 ▾</button>
          <button type="button" class="zheye-btn is-danger-ghost" data-dact="delete">删除</button>
        </div>

        <div class="zheye-export-wrap" id="zheye-export-panel" hidden>
          <div class="zheye-expcfg-box" id="zheye-expcfg-box"></div>
          <div class="zheye-mask-box" id="zheye-mask-box"></div>
          <div class="zheye-export-panel">
            <button type="button" class="zheye-export-opt is-featured" data-exp="png-preview">
              <strong>预览分享长图</strong>
              <span>先看实际成图效果，满意再一键保存</span>
            </button>
            <button type="button" class="zheye-export-opt is-featured" data-exp="png">
              <strong>直接导出高清长图 PNG</strong>
              <span>2x 精装版式 + 状态栏渲染 + 一键打码</span>
            </button>
            <button type="button" class="zheye-export-opt" data-exp="html">
              <strong>独立精装 HTML</strong>
              <span>保留完整正则交互，支持版式与打码</span>
            </button>
            <button type="button" class="zheye-export-opt" data-exp="md">
              <strong>纯净 Markdown (.md)</strong>
              <span>干净文学排版，遵循上方显示开关</span>
            </button>
            <button type="button" class="zheye-export-opt" data-exp="json">
              <strong>单条 JSON 档案</strong>
              <span>保留全部原始数据与配方，随时导入</span>
            </button>
          </div>
        </div>

        <div class="zheye-context-peek" id="zheye-context-peek" hidden></div>

        <section class="zheye-recipe-card">
          <div class="zheye-recipe-head">
            <span>创作配方与批注</span>
            <span class="zheye-save-hint" id="zheye-recipe-status">点击即可修改</span>
          </div>
          <label class="zheye-label">
            <span>标题 / 番外名</span>
            <input type="text" class="zheye-input" data-rfield="title" value="${escapeHtml(bookmark.title || '')}" placeholder="如：雨夜番外 · 失约">
          </label>
          <div class="zheye-field-row">
            <label class="zheye-label">
              <span>模型</span>
              <input type="text" class="zheye-input" data-rfield="model" value="${escapeHtml(recipe.model || '')}" placeholder="手动或自动记录">
            </label>
            <label class="zheye-label">
              <span>预设</span>
              <input type="text" class="zheye-input" data-rfield="preset" value="${escapeHtml(recipe.preset || '')}" placeholder="预设名称">
            </label>
          </div>
          <div class="zheye-label">
            <span>文风标签</span>
            <div class="zheye-tag-chips" id="zheye-detail-tags">
              ${Array.from(new Set([...(settings.customStyleTags || []), ...(recipe.styleTags || [])]))
                .map((tag) => {
                    const active = (recipe.styleTags || []).includes(tag);
                    return `<button type="button" class="zheye-chip ${active ? 'is-selected' : ''}" data-rtag="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`;
                })
                .join('')}
            </div>
            <div class="zheye-inline-add">
              <input type="text" class="zheye-input" id="zheye-new-tag-input" placeholder="输入自定义文风标签后点添加">
              <button type="button" class="zheye-btn" data-dact="add-tag">添加</button>
            </div>
          </div>
          <label class="zheye-label">
            <span>我的批注</span>
            <textarea class="zheye-textarea" rows="3" data-rfield="note" placeholder="记下为什么这一层戳中你、当时在玩什么设定…">${escapeHtml(recipe.note || '')}</textarea>
          </label>
        </section>
      </div>
    `;

    // 挂载正文内容（渲染模式使用 Shadow DOM 隔离正则样式）
    const stage = container.querySelector('#zheye-detail-stage');
    renderStageEntries(stage, entries, settings.theme);

    // 挂载导出面板内的一键打码配置与实时小样预览
    ensurePreviewMaskCss();
    const autoTargets = collectAutoMaskTargets(bookmark, getSTContext());
    const maskDraft = {
        charText: autoTargets.charNames.join('、'),
        userText: autoTargets.userNames.join('、'),
        customText: settings.maskPrefs?.extraWords || '',
    };

    const getCurrentMaskOptions = () => {
        const mp = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
        return {
            ...mp,
            charNames: splitWordList(maskDraft.charText),
            userNames: splitWordList(maskDraft.userText),
            customWords: splitWordList(maskDraft.customText),
        };
    };

    const renderMaskBox = () => {
        const box = container.querySelector('#zheye-mask-box');
        if (!box) return;
        const mp = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
        const styleMeta = getStyleMeta(mp.style);
        const sampleChar = splitWordList(maskDraft.charText)[0] || bookmark.chat?.characterName || '角色名';
        const sampleUser = splitWordList(maskDraft.userText)[0] || bookmark.chat?.userName || '你的名字';
        const sampleCustom = splitWordList(maskDraft.customText)[0] || '';

        const previewHtml = `「${renderMaskTokenHtml(sampleChar, 'char', mp)}」抬眼看向「${renderMaskTokenHtml(sampleUser, 'user', mp)}」${sampleCustom ? `，低声提起了${renderMaskTokenHtml(sampleCustom, 'custom', mp)}。` : '，轻声唤了一句。'}`;

        box.innerHTML = `
          <label class="zheye-mask-head">
            <div>
              <div class="zheye-mask-title">分享一键打码（PNG / HTML）</div>
              <div class="zheye-mask-sub">自动匹配 {{char}} 与 {{user}}，导出原图与网页均生效</div>
            </div>
            <input type="checkbox" class="zheye-mask-switch" data-mact="toggle" ${mp.enabled ? 'checked' : ''}>
          </label>
          ${mp.enabled ? `
            <div class="zheye-mask-body">
              <div class="zheye-field-row">
                <label class="zheye-label">
                  <span>Char 名称（自动匹配，可添昵称）</span>
                  <input type="text" class="zheye-input" data-mfield="charText" value="${escapeHtml(maskDraft.charText)}" placeholder="如：周见深、阿深">
                </label>
                <label class="zheye-label">
                  <span>User 名称（自动匹配，可添昵称）</span>
                  <input type="text" class="zheye-input" data-mfield="userText" value="${escapeHtml(maskDraft.userText)}" placeholder="输入你的人设名">
                </label>
              </div>
              <label class="zheye-label">
                <span>额外自定义打码词（逗号或顿号隔开，自动记住）</span>
                <input type="text" class="zheye-input" data-mfield="customText" value="${escapeHtml(maskDraft.customText)}" placeholder="如：地名、配角名、私密昵称">
              </label>

              <div class="zheye-label">
                <span>打码样式（9 款）</span>
                <div class="zheye-mask-styles">
                  ${MASK_STYLES.map((st) => `
                    <button type="button" class="zheye-chip ${mp.style === st.id ? 'is-selected' : ''}" data-mstyle="${st.id}" title="${escapeHtml(st.desc)}">${escapeHtml(st.label)}</button>
                  `).join('')}
                </div>
              </div>

              ${mp.style === 'blur' ? `
                <div class="zheye-mask-subopt">
                  <span>模糊强度</span>
                  <div class="zheye-seg-group">
                    <button type="button" class="zheye-seg ${mp.blurLevel === 'soft' ? 'is-active' : ''}" data-mblur="soft">轻</button>
                    <button type="button" class="zheye-seg ${mp.blurLevel === 'medium' ? 'is-active' : ''}" data-mblur="medium">中</button>
                    <button type="button" class="zheye-seg ${mp.blurLevel === 'strong' ? 'is-active' : ''}" data-mblur="strong">强</button>
                  </div>
                </div>
              ` : ''}

              ${mp.style === 'role' ? `
                <div class="zheye-mask-subopt">
                  <span>显示形式</span>
                  <div class="zheye-seg-group">
                    <button type="button" class="zheye-seg ${mp.roleVariant !== 'plain' ? 'is-active' : ''}" data-mrole="pill">精致微胶囊</button>
                    <button type="button" class="zheye-seg ${mp.roleVariant === 'plain' ? 'is-active' : ''}" data-mrole="plain">自然纯文本</button>
                  </div>
                </div>
              ` : ''}

              ${styleMeta.hasColorLegend ? `
                <label class="zheye-switch-row zheye-mask-legend-opt">
                  <span>导出时顶部显示 Char / User 区分图例</span>
                  <input type="checkbox" data-mact="legend" ${mp.showLegend ? 'checked' : ''}>
                </label>
              ` : ''}

              <div class="zheye-mask-preview">
                <div class="zheye-mask-preview-lbl">实时效果预览</div>
                <div class="zheye-mask-preview-text" id="zheye-mask-preview-line">${previewHtml}</div>
              </div>
            </div>
          ` : ''}
        `;

        const updatePreviewOnly = () => {
            const lineEl = box.querySelector('#zheye-mask-preview-line');
            if (!lineEl) return;
            const curMp = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
            const sChar = splitWordList(maskDraft.charText)[0] || bookmark.chat?.characterName || '角色名';
            const sUser = splitWordList(maskDraft.userText)[0] || bookmark.chat?.userName || '你的名字';
            const sCust = splitWordList(maskDraft.customText)[0] || '';
            lineEl.innerHTML = `「${renderMaskTokenHtml(sChar, 'char', curMp)}」抬眼看向「${renderMaskTokenHtml(sUser, 'user', curMp)}」${sCust ? `，低声提起了${renderMaskTokenHtml(sCust, 'custom', curMp)}。` : '，轻声唤了一句。'}`;
        };

        box.querySelector('[data-mact="toggle"]')?.addEventListener('change', (ev) => {
            const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
            saveSettings({ maskPrefs: { ...cur, enabled: ev.target.checked } });
            renderMaskBox();
        });

        box.querySelector('[data-mact="legend"]')?.addEventListener('change', (ev) => {
            const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
            saveSettings({ maskPrefs: { ...cur, showLegend: ev.target.checked } });
        });

        box.querySelectorAll('[data-mstyle]').forEach((b) => {
            b.addEventListener('click', () => {
                const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
                saveSettings({ maskPrefs: { ...cur, style: b.getAttribute('data-mstyle') } });
                renderMaskBox();
            });
        });

        box.querySelectorAll('[data-mblur]').forEach((b) => {
            b.addEventListener('click', () => {
                const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
                saveSettings({ maskPrefs: { ...cur, blurLevel: b.getAttribute('data-mblur') } });
                renderMaskBox();
            });
        });

        box.querySelectorAll('[data-mrole]').forEach((b) => {
            b.addEventListener('click', () => {
                const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
                saveSettings({ maskPrefs: { ...cur, roleVariant: b.getAttribute('data-mrole') } });
                renderMaskBox();
            });
        });

        box.querySelectorAll('[data-mfield]').forEach((inp) => {
            inp.addEventListener('input', (ev) => {
                const key = inp.getAttribute('data-mfield');
                maskDraft[key] = ev.target.value;
                if (key === 'customText') {
                    const cur = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}) };
                    saveSettings({ maskPrefs: { ...cur, extraWords: ev.target.value } });
                }
                updatePreviewOnly();
            });
        });
    };

    const EXPORT_FIELD_TOGGLES = [
        { key: 'showCharHeader', label: '角色名' },
        { key: 'showTitle', label: '标题' },
        { key: 'showFloor', label: '楼层/Roll' },
        { key: 'showTime', label: '时间' },
        { key: 'showModel', label: '模型' },
        { key: 'showPreset', label: '预设' },
        { key: 'showTags', label: '文风标签' },
        { key: 'showNote', label: '我的批注' },
        { key: 'showWatermark', label: '折页落款' },
    ];

    const getCurrentExportOptions = () => ({
        ...DEFAULT_EXPORT_PREFS,
        ...(getSettings().exportPrefs || {}),
    });

    const renderExportCustomizerBox = () => {
        const box = container.querySelector('#zheye-expcfg-box');
        if (!box) return;
        const ep = getCurrentExportOptions();

        box.innerHTML = `
          <div class="zheye-expcfg-head">
            <div>
              <div class="zheye-mask-title">分享版式与显示内容</div>
              <div class="zheye-mask-sub">发给别人时可自由隐藏楼层、模型、预设等信息</div>
            </div>
            <div class="zheye-expcfg-quick">
              <button type="button" class="zheye-mini-act" data-epreset="clean">纯净分享</button>
              <button type="button" class="zheye-mini-act" data-epreset="full">全选</button>
            </div>
          </div>

          <div class="zheye-swatch-grid">
            ${EXPORT_CARD_STYLES.map((st) => `
              <button type="button" class="zheye-swatch ${ep.cardStyle === st.id ? 'is-selected' : ''}" data-ecard="${st.id}" title="${escapeHtml(st.desc)}">
                <span class="zheye-swatch-thumb zheye-thumb--${st.id}">
                  <i class="zheye-thumb-bar"></i>
                  <i class="zheye-thumb-line"></i>
                  <i class="zheye-thumb-line is-short"></i>
                </span>
                <span class="zheye-swatch-name">${escapeHtml(st.label)}</span>
                <span class="zheye-swatch-en">${st.en}</span>
              </button>
            `).join('')}
          </div>

          <div class="zheye-label">
            <span>导出时附带哪些信息（点击开关，自动记住）</span>
            <div class="zheye-expcfg-chips">
              ${EXPORT_FIELD_TOGGLES.map((item) => `
                <button type="button" class="zheye-chip ${ep[item.key] ? 'is-selected' : ''}" data-efield="${item.key}">
                  ${ep[item.key] ? '✓ ' : ''}${item.label}
                </button>
              `).join('')}
            </div>
          </div>
        `;

        box.querySelectorAll('[data-ecard]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const cur = getCurrentExportOptions();
                saveSettings({ exportPrefs: { ...cur, cardStyle: btn.getAttribute('data-ecard') } });
                renderExportCustomizerBox();
            });
        });

        box.querySelectorAll('[data-efield]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const key = btn.getAttribute('data-efield');
                const cur = getCurrentExportOptions();
                saveSettings({ exportPrefs: { ...cur, [key]: !cur[key] } });
                renderExportCustomizerBox();
            });
        });

        box.querySelectorAll('[data-epreset]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const preset = btn.getAttribute('data-epreset');
                const cur = getCurrentExportOptions();
                if (preset === 'clean') {
                    saveSettings({
                        exportPrefs: {
                            ...cur,
                            showCharHeader: true,
                            showTitle: true,
                            showFloor: false,
                            showTime: false,
                            showModel: false,
                            showPreset: false,
                            showTags: false,
                            showNote: false,
                            showWatermark: true,
                        },
                    });
                } else {
                    saveSettings({
                        exportPrefs: {
                            ...cur,
                            showCharHeader: true,
                            showTitle: true,
                            showFloor: true,
                            showTime: true,
                            showModel: true,
                            showPreset: true,
                            showTags: true,
                            showNote: true,
                            showWatermark: true,
                        },
                    });
                }
                renderExportCustomizerBox();
            });
        });
    };

    const getCurrentReadingPrefs = () => ({
        ...DEFAULT_READING_PREFS,
        ...(getSettings().readingPrefs || {}),
    });

    const renderTypographyPanel = () => {
        const panel = container.querySelector('#zheye-typo-panel');
        if (!panel) return;
        const rp = getCurrentReadingPrefs();

        panel.innerHTML = `
          <div class="zheye-typo-head">
            <span>阅读与导出排版（实时生效，不重载状态栏）</span>
            <button type="button" class="zheye-mini-act" data-treset="1">恢复默认</button>
          </div>
          <div class="zheye-typo-toggles">
            <button type="button" class="zheye-chip ${rp.firstLineIndent ? 'is-selected' : ''}" data-tbool="firstLineIndent">
              ${rp.firstLineIndent ? '✓ ' : ''}首行缩进 2 字
            </button>
            <button type="button" class="zheye-chip ${rp.justify ? 'is-selected' : ''}" data-tbool="justify">
              ${rp.justify ? '✓ ' : ''}两端对齐
            </button>
          </div>
          <div class="zheye-typo-row">
            <span>行距</span>
            <div class="zheye-seg-group">
              <button type="button" class="zheye-seg ${rp.lineHeight <= 1.8 ? 'is-active' : ''}" data-tnum="lineHeight" data-tval="1.75">紧凑</button>
              <button type="button" class="zheye-seg ${rp.lineHeight > 1.8 && rp.lineHeight < 2.05 ? 'is-active' : ''}" data-tnum="lineHeight" data-tval="1.95">舒适</button>
              <button type="button" class="zheye-seg ${rp.lineHeight >= 2.05 ? 'is-active' : ''}" data-tnum="lineHeight" data-tval="2.15">舒朗</button>
            </div>
          </div>
          <div class="zheye-typo-row">
            <span>字号</span>
            <div class="zheye-seg-group">
              <button type="button" class="zheye-seg ${rp.fontSize <= 15 ? 'is-active' : ''}" data-tnum="fontSize" data-tval="14.5">小</button>
              <button type="button" class="zheye-seg ${rp.fontSize > 15 && rp.fontSize < 17 ? 'is-active' : ''}" data-tnum="fontSize" data-tval="16">标准</button>
              <button type="button" class="zheye-seg ${rp.fontSize >= 17 ? 'is-active' : ''}" data-tnum="fontSize" data-tval="17.5">大</button>
            </div>
          </div>
          <div class="zheye-typo-row">
            <span>段距</span>
            <div class="zheye-seg-group">
              <button type="button" class="zheye-seg ${rp.paragraphGap <= 0.8 ? 'is-active' : ''}" data-tnum="paragraphGap" data-tval="0.7">紧</button>
              <button type="button" class="zheye-seg ${rp.paragraphGap > 0.8 && rp.paragraphGap < 1.2 ? 'is-active' : ''}" data-tnum="paragraphGap" data-tval="1">适中</button>
              <button type="button" class="zheye-seg ${rp.paragraphGap >= 1.2 ? 'is-active' : ''}" data-tnum="paragraphGap" data-tval="1.35">宽</button>
            </div>
          </div>
          <div class="zheye-typo-row">
            <span>字距</span>
            <div class="zheye-seg-group">
              <button type="button" class="zheye-seg ${rp.letterSpacing <= 0.01 ? 'is-active' : ''}" data-tnum="letterSpacing" data-tval="0">标准</button>
              <button type="button" class="zheye-seg ${rp.letterSpacing > 0.01 && rp.letterSpacing < 0.05 ? 'is-active' : ''}" data-tnum="letterSpacing" data-tval="0.035">微舒</button>
              <button type="button" class="zheye-seg ${rp.letterSpacing >= 0.05 ? 'is-active' : ''}" data-tnum="letterSpacing" data-tval="0.06">宽雅</button>
            </div>
          </div>
          <div class="zheye-typo-row">
            <span>字体</span>
            <div class="zheye-seg-group">
              <button type="button" class="zheye-seg ${rp.fontFamily === 'serif' ? 'is-active' : ''}" data-tstr="fontFamily" data-tval="serif">雅宋</button>
              <button type="button" class="zheye-seg ${rp.fontFamily === 'sans' ? 'is-active' : ''}" data-tstr="fontFamily" data-tval="sans">清黑</button>
              <button type="button" class="zheye-seg ${rp.fontFamily === 'kai' ? 'is-active' : ''}" data-tstr="fontFamily" data-tval="kai">楷韵</button>
            </div>
          </div>
        `;

        const commitTypo = (patch) => {
            const next = { ...getCurrentReadingPrefs(), ...patch };
            saveSettings({ readingPrefs: next });
            applyLiveReadingTypography(stage, getSettings().theme);
            renderTypographyPanel();
        };

        panel.querySelector('[data-treset]')?.addEventListener('click', () => {
            commitTypo({ ...DEFAULT_READING_PREFS });
        });
        panel.querySelectorAll('[data-tbool]').forEach((b) => {
            b.addEventListener('click', () => {
                const k = b.getAttribute('data-tbool');
                commitTypo({ [k]: !getCurrentReadingPrefs()[k] });
            });
        });
        panel.querySelectorAll('[data-tnum]').forEach((b) => {
            b.addEventListener('click', () => {
                const k = b.getAttribute('data-tnum');
                commitTypo({ [k]: parseFloat(b.getAttribute('data-tval')) });
            });
        });
        panel.querySelectorAll('[data-tstr]').forEach((b) => {
            b.addEventListener('click', () => {
                const k = b.getAttribute('data-tstr');
                commitTypo({ [k]: b.getAttribute('data-tval') });
            });
        });
    };

    renderTypographyPanel();
    renderExportCustomizerBox();
    renderMaskBox();

    // 绑定事件
    container.querySelectorAll('[data-rmode]').forEach((btn) => {
        btn.addEventListener('click', () => {
            modalState.renderMode = btn.getAttribute('data-rmode');
            renderLibraryModal();
        });
    });

    container.querySelectorAll('[data-switch-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
            modalState.detailId = btn.getAttribute('data-switch-id');
            renderLibraryModal();
        });
    });

    const saveRecipeFields = async () => {
        const title = container.querySelector('[data-rfield="title"]')?.value?.trim() || '';
        const model = container.querySelector('[data-rfield="model"]')?.value?.trim() || '';
        const preset = container.querySelector('[data-rfield="preset"]')?.value?.trim() || '';
        const note = container.querySelector('[data-rfield="note"]')?.value?.trim() || '';
        await updateBookmark(bookmark.id, (b) => {
            b.title = title;
            b.recipe = { ...(b.recipe || {}), model, preset, note };
            return b;
        });
        const metaBox = container.querySelector('.zheye-detail-meta');
        if (metaBox) {
            let h3 = metaBox.querySelector('.zheye-detail-title');
            if (title) {
                if (!h3) {
                    h3 = document.createElement('h3');
                    h3.className = 'zheye-detail-title';
                    metaBox.appendChild(h3);
                }
                h3.textContent = title;
            } else if (h3) {
                h3.remove();
            }
        }
        const status = container.querySelector('#zheye-recipe-status');
        if (status) {
            status.textContent = '已自动保存 ✓';
            clearTimeout(status._t);
            status._t = setTimeout(() => { status.textContent = '点击即可修改'; }, 1800);
        }
    };

    let fieldTimer = null;
    container.querySelectorAll('[data-rfield]').forEach((el) => {
        el.addEventListener('input', () => {
            clearTimeout(fieldTimer);
            fieldTimer = setTimeout(saveRecipeFields, 380);
        });
    });

    container.addEventListener('click', async (e) => {
        const tagBtn = e.target.closest('[data-rtag]');
        if (tagBtn) {
            const tag = tagBtn.getAttribute('data-rtag');
            await updateBookmark(bookmark.id, (b) => {
                const cur = new Set(b.recipe?.styleTags || []);
                if (cur.has(tag)) cur.delete(tag);
                else cur.add(tag);
                b.recipe = { ...(b.recipe || {}), styleTags: Array.from(cur) };
                return b;
            });
            tagBtn.classList.toggle('is-selected');
            return;
        }

        const expBtn = e.target.closest('[data-exp]');
        if (expBtn) {
            const kind = expBtn.getAttribute('data-exp');
            const latest = getBookmarkById(bookmark.id) || bookmark;
            try {
                const maskOptions = getCurrentMaskOptions();
                const exportOptions = getCurrentExportOptions();
                if (kind === 'png-preview') {
                    showToast('正在渲染分享长图预览…');
                    const { canvas } = await renderBookmarkPngCanvas(latest, {
                        hideReasoning: modalState.hideReasoning,
                        maskOptions,
                        exportOptions,
                    });
                    const dataUrl = canvas.toDataURL('image/png');
                    openPngPreviewLightbox(dataUrl, async () => {
                        await exportBookmarkPng(latest, {
                            hideReasoning: modalState.hideReasoning,
                            maskOptions,
                            exportOptions,
                        });
                        showToast('高清分享长图已保存', 'success');
                    });
                } else if (kind === 'html') {
                    exportBookmarkHtml(latest, { hideReasoning: modalState.hideReasoning, maskOptions, exportOptions });
                    showToast(maskOptions.enabled ? '已导出打码版精装 HTML' : '已导出独立精装 HTML', 'success');
                } else if (kind === 'png') {
                    showToast(maskOptions.enabled ? '正在生成打码版高清长图…' : '正在生成高清分享长图…');
                    await exportBookmarkPng(latest, { hideReasoning: modalState.hideReasoning, maskOptions, exportOptions });
                    showToast(maskOptions.enabled ? '打码版分享长图已生成' : '高清分享长图已生成', 'success');
                } else if (kind === 'md') {
                    exportBookmarkMarkdown(latest, { hideReasoning: modalState.hideReasoning, exportOptions });
                    showToast('已导出 Markdown', 'success');
                } else if (kind === 'json') {
                    exportBookmarksJson([latest], latest.title || `折页_${latest.primary?.mesId ?? 0}`);
                    showToast('已导出 JSON 档案', 'success');
                }
            } catch (err) {
                console.error('[折页] export error:', err);
                showToast(`导出失败：${err.message || err}`, 'error');
            }
            return;
        }

        const actBtn = e.target.closest('[data-dact]');
        if (!actBtn) return;
        const act = actBtn.getAttribute('data-dact');

        if (act === 'toggle-typo') {
            const tPanel = container.querySelector('#zheye-typo-panel');
            if (tPanel) {
                tPanel.hidden = !tPanel.hidden;
                actBtn.classList.toggle('is-active', !tPanel.hidden);
            }
        } else if (act === 'toggle-reason') {
            modalState.hideReasoning = !modalState.hideReasoning;
            renderLibraryModal();
        } else if (act === 'copy-text') {
            const text = entries
                .map((en) => {
                    const body = modalState.hideReasoning ? stripReasoningFromText(en.rawText) : en.rawText;
                    return entries.length > 1 ? `【${en.name} · #${en.mesId}】\n${body}` : body;
                })
                .join('\n\n---\n\n');
            try {
                await navigator.clipboard.writeText(text);
                showToast('原文已复制到剪贴板', 'success');
            } catch (_) {
                showToast('复制受限，请手动选择复制', 'warning');
            }
        } else if (act === 'toggle-export') {
            const panel = container.querySelector('#zheye-export-panel');
            if (panel) panel.hidden = !panel.hidden;
        } else if (act === 'jump') {
            const latest = getBookmarkById(bookmark.id) || bookmark;
            closeLibraryModal();
            await hostActions.onJumpToBookmark(latest);
        } else if (act === 'peek') {
            const peekBox = container.querySelector('#zheye-context-peek');
            if (!peekBox) return;
            if (!peekBox.hidden) {
                peekBox.hidden = true;
                return;
            }
            peekBox.hidden = false;
            peekBox.innerHTML = `<div class="zheye-peek-loading">正在读取前后文…</div>`;
            const rows = await hostActions.onLoadContextPeek(bookmark);
            if (!rows || rows.length === 0) {
                peekBox.innerHTML = `<div class="zheye-peek-loading">未找到当前对话上下文（请先切回对应角色存档后再试）。</div>`;
            } else {
                peekBox.innerHTML = `
                  <div class="zheye-peek-head">
                    <span>上下文速览（免渲染高楼层）</span>
                    <button type="button" class="zheye-icon-btn" onclick="this.closest('.zheye-context-peek').hidden=true">✕</button>
                  </div>
                  <div class="zheye-peek-list">
                    ${rows.map((r) => `
                      <div class="zheye-peek-item ${r.isTarget ? 'is-target' : ''} ${r.isUser ? 'is-user' : ''}">
                        <div class="zheye-peek-who">${escapeHtml(r.name)} · #${r.mesId}${r.isTarget ? '（收藏楼层）' : ''}</div>
                        <div class="zheye-peek-text">${escapeHtml(r.text)}</div>
                      </div>
                    `).join('')}
                  </div>
                `;
            }
        } else if (act === 'delete') {
            if (!confirm('确定要删除这条收藏吗？（不会影响酒馆里的原聊天记录）')) return;
            await deleteBookmark(bookmark.id);
            modalState.view = 'list';
            modalState.detailId = null;
            showToast('已删除该收藏');
            renderLibraryModal();
        } else if (act === 'add-tag') {
            const inp = container.querySelector('#zheye-new-tag-input');
            const newTag = inp?.value?.trim();
            if (!newTag) return;
            const curSettings = getSettings();
            const nextPool = Array.from(new Set([...(curSettings.customStyleTags || []), newTag]));
            saveSettings({ customStyleTags: nextPool });
            await updateBookmark(bookmark.id, (b) => {
                const cur = new Set(b.recipe?.styleTags || []);
                cur.add(newTag);
                b.recipe = { ...(b.recipe || {}), styleTags: Array.from(cur) };
                return b;
            });
            renderLibraryModal();
        }
    });
}

const iframeRegistry = new Map();
let iframeMessageBound = false;

function ensureIframeHeightListener() {
    if (iframeMessageBound) return;
    iframeMessageBound = true;
    window.addEventListener('message', (e) => {
        const data = e.data;
        if (!data || data.type !== 'zheye-iframe-height' || !data.token) return;
        const fr = iframeRegistry.get(data.token);
        if (!fr || !fr.isConnected) {
            iframeRegistry.delete(data.token);
            return;
        }
        const h = Math.min(2600, Math.max(36, Math.ceil(Number(data.height) || 0)));
        if (h > 0) {
            fr.style.height = `${h}px`;
        }
    });
}

function buildShadowTypographyCss(rp, isDark, isUser) {
    const fontStack = getReadingFontStack(rp.fontFamily);
    const indentVal = !isUser && rp.firstLineIndent ? '2em' : '0';
    const alignVal = rp.justify ? 'justify' : 'left';
    return `
      :host {
        display: block;
        color: ${isDark ? '#ECEAE4' : '#24211D'};
        font-family: ${fontStack};
        font-size: ${rp.fontSize}px;
        line-height: ${rp.lineHeight};
        letter-spacing: ${rp.letterSpacing}em;
        overflow-wrap: break-word;
        word-break: break-word;
        text-rendering: optimizeLegibility;
      }
      /* 彻底关闭浏览器给 <q> 标签额外自动添加的一对引号，防止出现 ““双引号”” */
      q {
        quotes: none;
      }
      q::before,
      q::after {
        content: none !important;
      }
      .zheye-shadow-content p.zy-prose-p {
        margin: 0 0 ${rp.paragraphGap}em !important;
        font-family: ${fontStack} !important;
        font-size: ${rp.fontSize}px !important;
        line-height: ${rp.lineHeight} !important;
        letter-spacing: ${rp.letterSpacing}em !important;
        text-indent: ${indentVal} !important;
        text-align: ${alignVal} !important;
        text-justify: inter-ideograph;
      }
      .zheye-shadow-content p.zy-prose-p:last-child {
        margin-bottom: 0 !important;
      }
      p:not([style]) { margin: 0 0 ${rp.paragraphGap}em; }
      p:not([style]):last-child { margin-bottom: 0; }
      img { max-width: 100%; height: auto; border-radius: 8px; }
      blockquote {
        margin: 0.8em 0;
        padding: 0.45em 0.95em;
        border-left: 3px solid ${isDark ? '#D68C6B' : '#B84A39'};
        background: ${isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'};
        border-radius: 0 6px 6px 0;
        text-indent: 0;
      }
      pre, code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.88em;
        letter-spacing: 0;
        text-indent: 0;
      }
      pre {
        overflow-x: auto;
        padding: 10px 12px;
        border-radius: 8px;
        background: ${isDark ? '#141518' : '#F2EDE4'};
      }
      .zheye-iframe-frame {
        display: block;
        width: 100%;
        border: none;
        border-radius: 10px;
        background: transparent;
        margin: 6px 0 12px;
        overflow: hidden;
      }
      ${modalState.hideReasoning ? '.mes_reasoning, .reasoning_block, details.reasoning { display: none !important; }' : ''}
    `;
}

function applyLiveReadingTypography(stageEl, theme) {
    if (!stageEl) return;
    const rp = { ...DEFAULT_READING_PREFS, ...(getSettings().readingPrefs || {}) };
    const isDark = theme === 'ink';

    // 更新纯原文视图 CSS 变量
    stageEl.style.setProperty('--zy-read-font', getReadingFontStack(rp.fontFamily));
    stageEl.style.setProperty('--zy-read-size', `${rp.fontSize}px`);
    stageEl.style.setProperty('--zy-read-lh', String(rp.lineHeight));
    stageEl.style.setProperty('--zy-read-pgap', `${rp.paragraphGap}em`);
    stageEl.style.setProperty('--zy-read-ls', `${rp.letterSpacing}em`);
    stageEl.style.setProperty('--zy-read-indent', rp.firstLineIndent ? '2em' : '0');
    stageEl.style.setProperty('--zy-read-align', rp.justify ? 'justify' : 'left');

    // 原地更新每个 Shadow DOM 内的排版样式（零重绘、不重载状态栏 iframe）
    stageEl.querySelectorAll('.zheye-shadow-host').forEach((host) => {
        const shadow = host.shadowRoot;
        if (!shadow) return;
        const typoStyle = shadow.querySelector('style[data-zy-typo="1"]');
        if (typoStyle) {
            const isUser = host.getAttribute('data-is-user') === '1';
            typoStyle.textContent = buildShadowTypographyCss(rp, isDark, isUser);
        }
    });
}

function renderStageEntries(stageEl, entries, theme) {
    if (!stageEl) return;
    ensureIframeHeightListener();
    iframeRegistry.clear();
    stageEl.innerHTML = '';

    const rp = { ...DEFAULT_READING_PREFS, ...(getSettings().readingPrefs || {}) };
    const isDark = theme === 'ink';

    for (const entry of entries) {
        const block = document.createElement('div');
        block.className = `zheye-entry-block ${entry.isUser ? 'is-user' : 'is-char'}`;

        const rollSuffix = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0)
            ? ` · Roll ${entry.swipeId + 1}`
            : '';

        const header = document.createElement('div');
        header.className = 'zheye-entry-head';
        header.innerHTML = `
          <span class="zheye-entry-name">${escapeHtml(entry.name || (entry.isUser ? '你' : '角色'))}</span>
          <span class="zheye-mono">#${entry.mesId}${escapeHtml(rollSuffix)}</span>
        `;
        block.appendChild(header);

        if (entry.reasoning && !modalState.hideReasoning) {
            const det = document.createElement('details');
            det.className = 'zheye-reason-box';
            det.innerHTML = `<summary>思维链记录</summary><div class="zheye-reason-text">${escapeHtml(entry.reasoning).replace(/\n/g, '<br>')}</div>`;
            block.appendChild(det);
        }

        if (modalState.renderMode === 'raw') {
            const rawDiv = document.createElement('div');
            rawDiv.className = `zheye-raw-prose ${entry.isUser ? 'is-user' : 'is-char'}`;
            const cleanText = modalState.hideReasoning ? stripReasoningFromText(entry.rawText) : entry.rawText;
            const paras = String(cleanText || '').split(/\r?\n/).map((line) => line.replace(/^[\s\u3000\u00A0]+|[\s\u3000\u00A0]+$/g, '')).filter(Boolean);
            rawDiv.innerHTML = paras.length
                ? paras.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
                : `<p>${escapeHtml(cleanText || '')}</p>`;
            block.appendChild(rawDiv);
        } else {
            const host = document.createElement('div');
            host.className = 'zheye-shadow-host';
            host.setAttribute('data-is-user', entry.isUser ? '1' : '0');
            const shadow = host.attachShadow({ mode: 'open' });

            const resolved = resolveEntryRenderable(entry);

            const typoStyleEl = document.createElement('style');
            typoStyleEl.setAttribute('data-zy-typo', '1');
            typoStyleEl.textContent = buildShadowTypographyCss(rp, isDark, entry.isUser);
            shadow.appendChild(typoStyleEl);

            if (resolved.styles) {
                const extStyleEl = document.createElement('style');
                extStyleEl.setAttribute('data-zy-ext', '1');
                extStyleEl.textContent = resolved.styles;
                shadow.appendChild(extStyleEl);
            }

            const contentWrap = document.createElement('div');
            contentWrap.className = 'zheye-shadow-content';
            contentWrap.innerHTML = resolved.html;
            normalizeProseParagraphsInRoot(contentWrap);

            if (resolved.iframes.length > 0) {
                const baseHref = `${window.location.origin}/`;
                contentWrap.querySelectorAll('.zheye-iframe-slot').forEach((slot) => {
                    const idx = Number(slot.getAttribute('data-iframe-idx'));
                    const info = resolved.iframes[idx];
                    if (info?.srcdoc) {
                        const token = `zyfr_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`;
                        const fr = document.createElement('iframe');
                        fr.className = 'zheye-iframe-frame';
                        fr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-forms');
                        fr.setAttribute('scrolling', 'no');
                        fr.style.height = `${info.height > 30 ? info.height : 72}px`;
                        iframeRegistry.set(token, fr);
                        fr.srcdoc = buildAutoResizeSrcdoc(info.srcdoc, token, { baseHref });
                        slot.replaceWith(fr);
                    }
                });
            }

            shadow.appendChild(contentWrap);
            block.appendChild(host);
        }

        stageEl.appendChild(block);
    }

    applyLiveReadingTypography(stageEl, theme);
}

// ---------- 设置视图 ----------

function renderSettingsView(container, allBookmarks) {
    const s = getSettings();

    container.innerHTML = `
      <div class="zheye-settings">
        <section class="zheye-set-group">
          <h4>全局入口开关（可自由组合）</h4>
          <label class="zheye-switch-row">
            <span>魔法棒扩展菜单入口</span>
            <input type="checkbox" data-skey="showWandEntry" ${s.showWandEntry ? 'checked' : ''}>
          </label>
          <label class="zheye-switch-row">
            <span>输入框旁快捷按钮</span>
            <input type="checkbox" data-skey="showInputEntry" ${s.showInputEntry ? 'checked' : ''}>
          </label>
          <label class="zheye-switch-row">
            <span>页面悬浮书签球（可拖动贴边）</span>
            <input type="checkbox" data-skey="showFloatingEntry" ${s.showFloatingEntry ? 'checked' : ''}>
          </label>
          <div class="zheye-set-sub-actions">
            <button type="button" class="zheye-btn" data-sact="reset-float">重置悬浮球位置</button>
          </div>
        </section>

        <section class="zheye-set-group">
          <h4>楼层收藏按钮</h4>
          <label class="zheye-switch-row">
            <span>楼层最顶端显示收藏按钮</span>
            <input type="checkbox" data-skey="showFloorTopBtn" ${s.showFloorTopBtn ? 'checked' : ''}>
          </label>
          <label class="zheye-switch-row">
            <span>楼层最底部 / 编辑旁显示收藏按钮</span>
            <input type="checkbox" data-skey="showFloorBottomBtn" ${s.showFloorBottomBtn ? 'checked' : ''}>
          </label>
          <label class="zheye-select-row">
            <span>点击楼层按钮行为</span>
            <select class="zheye-select" data-skey="quickClickMode">
              <option value="popover" ${s.quickClickMode === 'popover' ? 'selected' : ''}>弹出选择（支持单层/番外双层/多楼层）</option>
              <option value="instant" ${s.quickClickMode === 'instant' ? 'selected' : ''}>点一下直接收藏当前层</option>
            </select>
          </label>
        </section>

        <section class="zheye-set-group">
          <h4>阅读与视觉（全程零毛玻璃，轻盈省电）</h4>
          <label class="zheye-select-row">
            <span>界面配色</span>
            <select class="zheye-select" data-skey="theme">
              <option value="paper" ${s.theme === 'paper' ? 'selected' : ''}>晨纸（浅色暖纸）</option>
              <option value="ink" ${s.theme === 'ink' ? 'selected' : ''}>墨夜（深色护眼）</option>
            </select>
          </label>
          <label class="zheye-switch-row">
            <span>查看与导出时默认隐藏思维链</span>
            <input type="checkbox" data-skey="hideReasoningDefault" ${s.hideReasoningDefault ? 'checked' : ''}>
          </label>
        </section>

        <section class="zheye-set-group">
          <h4>常用文风快捷标签</h4>
          <div class="zheye-tag-chips">
            ${(s.customStyleTags || []).map((t) => `
              <button type="button" class="zheye-chip is-removable" data-del-tag="${escapeHtml(t)}" title="点击移除">${escapeHtml(t)} ×</button>
            `).join('')}
          </div>
          <div class="zheye-inline-add">
            <input type="text" class="zheye-input" id="zheye-set-new-tag" placeholder="添加新的常用文风标签">
            <button type="button" class="zheye-btn" data-sact="add-preset-tag">添加</button>
          </div>
        </section>

        <section class="zheye-set-group">
          <h4>数据存储与三端迁移</h4>
          <div class="zheye-storage-info">
            <div>当前存储：<strong>${escapeHtml(getBackendLabel())}</strong></div>
            <div>已珍藏：<strong>${allBookmarks.length}</strong> 条记录</div>
          </div>
          <label class="zheye-switch-row">
            <span>导出合集 HTML 时自动打码（按当前打码样式）</span>
            <input type="checkbox" id="zheye-set-mask-bulk" ${s.maskPrefs?.enabled ? 'checked' : ''}>
          </label>
          <div class="zheye-set-grid">
            <button type="button" class="zheye-btn" data-sact="export-json">导出全量备份 (JSON)</button>
            <button type="button" class="zheye-btn" data-sact="import-json">导入备份合并 (JSON)</button>
            <button type="button" class="zheye-btn" data-sact="export-all-html">导出全部为合集 HTML</button>
          </div>
          <input type="file" id="zheye-import-file" accept=".json,application/json" hidden>
        </section>
      </div>
    `;

    container.querySelectorAll('[data-skey]').forEach((el) => {
        el.addEventListener('change', () => {
            const key = el.getAttribute('data-skey');
            const val = el.type === 'checkbox' ? el.checked : el.value;
            saveSettings({ [key]: val });
            hostActions.onSettingsChanged();
            if (key === 'theme') renderLibraryModal();
        });
    });

    container.addEventListener('click', async (e) => {
        const delTag = e.target.closest('[data-del-tag]');
        if (delTag) {
            const tag = delTag.getAttribute('data-del-tag');
            const next = (getSettings().customStyleTags || []).filter((t) => t !== tag);
            saveSettings({ customStyleTags: next });
            renderLibraryModal();
            return;
        }

        const btn = e.target.closest('[data-sact]');
        if (!btn) return;
        const act = btn.getAttribute('data-sact');

        if (act === 'reset-float') {
            saveSettings({ floatPos: { right: 14, bottom: 112 } });
            hostActions.onSettingsChanged();
            showToast('悬浮球已复位');
        } else if (act === 'add-preset-tag') {
            const inp = container.querySelector('#zheye-set-new-tag');
            const val = inp?.value?.trim();
            if (!val) return;
            const next = Array.from(new Set([...(getSettings().customStyleTags || []), val]));
            saveSettings({ customStyleTags: next });
            renderLibraryModal();
        } else if (act === 'export-json') {
            exportBookmarksJson(getAllBookmarks(), '折页全量备份');
            showToast('已导出全量 JSON 备份', 'success');
        } else if (act === 'import-json') {
            container.querySelector('#zheye-import-file')?.click();
        } else if (act === 'export-all-html') {
            const list = getAllBookmarks();
            if (!list.length) {
                showToast('还没有可导出的收藏哦', 'info');
                return;
            }
            const useMask = Boolean(container.querySelector('#zheye-set-mask-bulk')?.checked);
            const curMp = { ...DEFAULT_MASK_PREFS, ...(getSettings().maskPrefs || {}), enabled: useMask };
            exportCollectionHtml(list, { maskOptions: curMp });
            showToast(`已导出 ${list.length} 条收藏为${useMask ? '打码版' : '精装'}合集 HTML`, 'success');
        }
    });

    container.querySelector('#zheye-import-file')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
            const text = await file.text();
            const data = JSON.parse(text);
            const items = Array.isArray(data) ? data : data?.items;
            const tags = Array.isArray(data?.customStyleTags) ? data.customStyleTags : [];
            if (!Array.isArray(items)) {
                showToast('文件格式不正确，未找到收藏记录', 'error');
                return;
            }
            const res = await importBookmarksMerge(items, tags);
            showToast(`导入完成：新增 ${res.added} 条，更新 ${res.updated} 条`, 'success');
            renderLibraryModal();
        } catch (err) {
            showToast(`导入失败：${err.message || err}`, 'error');
        }
    });
}

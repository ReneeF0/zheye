/**
 * 折页 · 跨端持久化存储引擎
 * - TauriTavern: 优先使用 window.__TAURITAVERN__.api.db (TriviumDB，跟随归档与同步)
 * - SillyTavern / SillyDroid: 使用 /api/files/upload 独立 JSON 文件落盘 + extensionSettings 轻量索引
 * - 本地兜底镜像: 原生 IndexedDB，保证离线秒开与意外兜底
 */

import { DEFAULT_MASK_PREFS } from './masking.js';

export const MODULE_NAME = 'zheye_bookmarks';
const LS_SETTINGS_KEY = 'zheye_bookmarks_settings_v1';
const IDB_NAME = 'zheye_bookmarks_idb_v1';
const IDB_STORE = 'kv';
const IDB_KEY = 'store_snapshot_v1';
const TT_DB_NAMESPACE = 'zheye_bookmarks';
const TT_META_NODE_ID = 1;
const ST_UPLOAD_FILENAME = 'zheye_bookmarks_store.json';

export const DEFAULT_STYLE_TAGS = [
    '酸涩拉扯',
    '细腻白描',
    '番外小剧场',
    '对话封神',
    '暗流涌动',
    '日常甜饼',
    '神仙转折',
    '氛围拉满',
];

export const READING_FONT_STACKS = Object.freeze({
    serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif',
    sans: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Helvetica Neue", sans-serif',
    kai: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "Noto Serif SC", serif',
});

export function getReadingFontStack(key = 'serif') {
    return READING_FONT_STACKS[key] || READING_FONT_STACKS.serif;
}

export const DEFAULT_READING_PREFS = Object.freeze({
    fontFamily: 'serif',   // 'serif' (雅宋) | 'sans' (清黑) | 'kai' (楷韵)
    fontSize: 16,          // 14.5 | 16 | 17.5
    lineHeight: 1.95,      // 1.75 | 1.95 | 2.15
    paragraphGap: 1.0,     // 0.7 | 1.0 | 1.35 (em)
    letterSpacing: 0.035,  // 0 | 0.035 | 0.06 (em)
    firstLineIndent: true, // 首行缩进 2 字
    justify: true,         // 两端对齐
});

export const DEFAULT_EXPORT_PREFS = Object.freeze({
    cardStyle: 'editorial', // 'editorial' (刊页) | 'letter' (笺纸) | 'noir' (影册) | 'gallery' (画廊)
    showCharHeader: true,   // 角色名与眉栏
    showTitle: true,        // 摘录标题 / 番外名
    showFloor: false,       // 楼层号与 Roll 序号
    showTime: false,        // 收藏日期时间
    showModel: false,       // 模型名称
    showPreset: false,      // 预设名称
    showTags: true,         // 文风标签
    showNote: true,         // 我的批注
    showWatermark: true,    // 折页落款印记
});

export const DEFAULT_SETTINGS = Object.freeze({
    theme: 'paper', // 'paper' (晨纸) | 'ink' (墨夜)
    showWandEntry: true,
    showInputEntry: true,
    showFloatingEntry: true,
    showFloorTopBtn: true,
    showFloorBottomBtn: true,
    hideReasoningDefault: true,
    quickClickMode: 'popover', // 'popover' | 'instant'
    floatPos: { right: 14, bottom: 112 },
    customStyleTags: [...DEFAULT_STYLE_TAGS],
    dataFilePath: '',
    maskPrefs: { ...DEFAULT_MASK_PREFS },
    exportPrefs: { ...DEFAULT_EXPORT_PREFS },
    readingPrefs: { ...DEFAULT_READING_PREFS },
});

/** @type {Array<any>} */
let bookmarksCache = [];
/** @type {Map<string, Array<any>>} */
let floorIndexMap = new Map();
/** @type {Map<string, Array<any>>} */
let floorMentionMap = new Map();
let isLoaded = false;
let ttDbHandle = null;
let ttMetaCache = { version: 1, nextNodeId: 100, itemNodeIds: [], updatedAt: 0 };
let activeBackendLabel = '本地缓存 (IndexedDB)';
let flushTimer = null;
let stUploadTimer = null;

/** @type {Set<Function>} */
const changeListeners = new Set();

export function onStoreChange(fn) {
    changeListeners.add(fn);
    return () => changeListeners.delete(fn);
}

function emitStoreChange() {
    rebuildFloorIndex();
    for (const fn of changeListeners) {
        try {
            fn();
        } catch (err) {
            console.warn('[折页] store listener error:', err);
        }
    }
}

export function getSTContext() {
    return window.SillyTavern?.getContext?.() || null;
}

export function isTauriTavern() {
    return Boolean(window.__TAURITAVERN__);
}

export function getBackendLabel() {
    return activeBackendLabel;
}

// ==================== Settings ====================

export function getSettings() {
    const ctx = getSTContext();
    let raw = null;

    if (ctx?.extensionSettings) {
        if (!ctx.extensionSettings[MODULE_NAME] || typeof ctx.extensionSettings[MODULE_NAME] !== 'object') {
            let lsBackup = null;
            try {
                const str = localStorage.getItem(LS_SETTINGS_KEY);
                if (str) lsBackup = JSON.parse(str);
            } catch (_) {}
            ctx.extensionSettings[MODULE_NAME] = {
                ...structuredCloneSafe(DEFAULT_SETTINGS),
                ...(lsBackup || {}),
            };
        } else {
            ctx.extensionSettings[MODULE_NAME] = {
                ...structuredCloneSafe(DEFAULT_SETTINGS),
                ...ctx.extensionSettings[MODULE_NAME],
            };
        }
        raw = ctx.extensionSettings[MODULE_NAME];
    } else {
        try {
            const str = localStorage.getItem(LS_SETTINGS_KEY);
            raw = { ...structuredCloneSafe(DEFAULT_SETTINGS), ...(str ? JSON.parse(str) : {}) };
        } catch (_) {
            raw = structuredCloneSafe(DEFAULT_SETTINGS);
        }
    }

    if (!Array.isArray(raw.customStyleTags)) {
        raw.customStyleTags = [...DEFAULT_STYLE_TAGS];
    }
    if (!raw.floatPos || typeof raw.floatPos.right !== 'number' || typeof raw.floatPos.bottom !== 'number') {
        raw.floatPos = { ...DEFAULT_SETTINGS.floatPos };
    }
    raw.maskPrefs = {
        ...DEFAULT_MASK_PREFS,
        ...(raw.maskPrefs && typeof raw.maskPrefs === 'object' ? raw.maskPrefs : {}),
    };
    raw.exportPrefs = {
        ...DEFAULT_EXPORT_PREFS,
        ...(raw.exportPrefs && typeof raw.exportPrefs === 'object' ? raw.exportPrefs : {}),
    };
    raw.readingPrefs = {
        ...DEFAULT_READING_PREFS,
        ...(raw.readingPrefs && typeof raw.readingPrefs === 'object' ? raw.readingPrefs : {}),
    };
    return raw;
}

export function saveSettings(patch = null) {
    const settings = getSettings();
    if (patch && typeof patch === 'object') {
        Object.assign(settings, patch);
    }
    try {
        localStorage.setItem(LS_SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}

    const ctx = getSTContext();
    if (ctx?.extensionSettings) {
        ctx.extensionSettings[MODULE_NAME] = settings;
        try {
            ctx.saveSettingsDebounced?.();
        } catch (err) {
            console.warn('[折页] saveSettingsDebounced failed:', err);
        }
    }
    return settings;
}

export function resetSettings() {
    const ctx = getSTContext();
    if (ctx?.extensionSettings) {
        delete ctx.extensionSettings[MODULE_NAME];
        try {
            ctx.saveSettingsDebounced?.();
        } catch (_) {}
    }
    try {
        localStorage.removeItem(LS_SETTINGS_KEY);
    } catch (_) {}
}

// ==================== Helpers ====================

function structuredCloneSafe(obj) {
    try {
        return structuredClone(obj);
    } catch (_) {
        return JSON.parse(JSON.stringify(obj));
    }
}

function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    const chunkSize = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const sub = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode(...sub);
    }
    return btoa(binary);
}

function makeFloorKey(chatKey, mesId) {
    return `${chatKey || ''}::${Number(mesId)}`;
}

function rebuildFloorIndex() {
    const map = new Map();
    const mentionMap = new Map();
    for (const item of bookmarksCache) {
        const chatKey = item?.chat?.chatKey || '';
        if (!chatKey) continue;
        const mesId = item?.primary?.mesId;
        if (Number.isInteger(mesId)) {
            const key = makeFloorKey(chatKey, mesId);
            let list = map.get(key);
            if (!list) {
                list = [];
                map.set(key, list);
            }
            list.push(item);
        }
        const entries = Array.isArray(item?.entries) && item.entries.length > 0
            ? item.entries
            : item?.primary ? [item.primary] : [];
        const seenFloors = new Set();
        for (const en of entries) {
            const fid = en?.mesId;
            if (!Number.isInteger(fid) || seenFloors.has(fid)) continue;
            seenFloors.add(fid);
            const mKey = makeFloorKey(chatKey, fid);
            let mList = mentionMap.get(mKey);
            if (!mList) {
                mList = [];
                mentionMap.set(mKey, mList);
            }
            mList.push(item);
        }
    }
    floorIndexMap = map;
    floorMentionMap = mentionMap;
}

export function getAllBookmarks() {
    return bookmarksCache;
}

export function getBookmarkById(id) {
    return bookmarksCache.find((item) => item.id === id) || null;
}

export function getFloorBookmarks(chatKey, mesId) {
    if (!chatKey || !Number.isInteger(Number(mesId))) return [];
    return floorIndexMap.get(makeFloorKey(chatKey, mesId)) || [];
}

export function getFloorMentionBookmarks(chatKey, mesId) {
    if (!chatKey || !Number.isInteger(Number(mesId))) return [];
    return floorMentionMap.get(makeFloorKey(chatKey, mesId)) || [];
}

export function getFloorSwipeBookmark(chatKey, mesId, swipeId) {
    const list = getFloorBookmarks(chatKey, mesId);
    const targetSwipe = Number(swipeId ?? 0);
    return list.find((item) => Number(item?.primary?.swipeId ?? 0) === targetSwipe) || null;
}

export function getFloorDistinctRollCount(chatKey, mesId) {
    const list = getFloorBookmarks(chatKey, mesId);
    if (!list.length) return 0;
    const swipes = new Set(list.map((item) => Number(item?.primary?.swipeId ?? 0)));
    return swipes.size;
}

export function getParallelRolls(bookmark) {
    if (!bookmark?.chat?.chatKey || !Number.isInteger(bookmark?.primary?.mesId)) return [];
    const list = getFloorBookmarks(bookmark.chat.chatKey, bookmark.primary.mesId);
    return [...list].sort((a, b) => (a.primary?.swipeId ?? 0) - (b.primary?.swipeId ?? 0));
}

// ==================== Tier 3: IndexedDB Mirror ====================

function openIdb() {
    return new Promise((resolve, reject) => {
        if (!window.indexedDB) {
            reject(new Error('IndexedDB unavailable'));
            return;
        }
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
                db.createObjectStore(IDB_STORE);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
}

async function readIdbSnapshot() {
    try {
        const db = await openIdb();
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (_) {
        return null;
    }
}

async function writeIdbSnapshot(items) {
    try {
        const db = await openIdb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(
                { version: 1, updatedAt: Date.now(), items },
                IDB_KEY,
            );
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) {
        console.warn('[折页] IDB mirror write failed:', err);
    }
}

async function clearIdbSnapshot() {
    try {
        const db = await openIdb();
        await new Promise((resolve) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).delete(IDB_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
        });
    } catch (_) {}
}

// ==================== Tier 1: TauriTavern api.db ====================

async function getTtDb() {
    if (!window.__TAURITAVERN__?.api?.db) return null;
    if (ttDbHandle) return ttDbHandle;
    try {
        await (window.__TAURITAVERN__.ready ?? window.__TAURITAVERN_MAIN_READY__);
    } catch (_) {}
    ttDbHandle = await window.__TAURITAVERN__.api.db.open(TT_DB_NAMESPACE, {
        dim: 2,
        syncMode: 'normal',
        loadTextIndex: false,
        autoBuildQuiver: false,
    });
    return ttDbHandle;
}

async function withTtDb(fn) {
    try {
        const db = await getTtDb();
        if (!db) return null;
        return await fn(db);
    } catch (err) {
        // 归档或同步可能关闭了句柄，重开一次再试
        ttDbHandle = null;
        try {
            const db = await getTtDb();
            if (!db) return null;
            return await fn(db);
        } catch (retryErr) {
            console.warn('[折页] TT api.db operation failed:', retryErr);
            return null;
        }
    }
}

function scheduleTtFlush() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
        flushTimer = null;
        withTtDb((db) => db.flush()).catch(() => {});
    }, 450);
}

async function loadFromTtDb() {
    return await withTtDb(async (db) => {
        const metaNode = await db.get(TT_META_NODE_ID);
        if (!metaNode?.payload || !Array.isArray(metaNode.payload.itemNodeIds)) {
            ttMetaCache = { version: 1, nextNodeId: 100, itemNodeIds: [], updatedAt: 0 };
            return { items: [], updatedAt: 0, initialized: false };
        }
        ttMetaCache = {
            version: 1,
            nextNodeId: Number(metaNode.payload.nextNodeId || 100),
            itemNodeIds: [...metaNode.payload.itemNodeIds],
            updatedAt: Number(metaNode.payload.updatedAt || 0),
        };
        const items = [];
        for (const nodeId of ttMetaCache.itemNodeIds) {
            try {
                const node = await db.get(nodeId);
                if (node?.payload?.id) {
                    items.push({ ...node.payload, nodeId });
                }
            } catch (_) {}
        }
        return { items, updatedAt: ttMetaCache.updatedAt, initialized: true };
    });
}

async function upsertTtItem(item) {
    return await withTtDb(async (db) => {
        if (!Number.isInteger(item.nodeId) || item.nodeId < 100) {
            item.nodeId = ttMetaCache.nextNodeId++;
        } else if (item.nodeId >= ttMetaCache.nextNodeId) {
            ttMetaCache.nextNodeId = item.nodeId + 1;
        }
        if (!ttMetaCache.itemNodeIds.includes(item.nodeId)) {
            ttMetaCache.itemNodeIds.push(item.nodeId);
        }
        ttMetaCache.updatedAt = Date.now();
        await db.upsert(item.nodeId, [1, 0], item);
        await db.upsert(TT_META_NODE_ID, [1, 0], ttMetaCache);
        scheduleTtFlush();
        return true;
    });
}

async function deleteTtItem(nodeId) {
    if (!Number.isInteger(nodeId)) return;
    await withTtDb(async (db) => {
        ttMetaCache.itemNodeIds = ttMetaCache.itemNodeIds.filter((n) => n !== nodeId);
        ttMetaCache.updatedAt = Date.now();
        try {
            await db.delete(nodeId);
        } catch (_) {}
        await db.upsert(TT_META_NODE_ID, [1, 0], ttMetaCache);
        scheduleTtFlush();
    });
}

async function replaceAllTtItems(items) {
    await withTtDb(async (db) => {
        const oldIds = [...ttMetaCache.itemNodeIds];
        let nextId = Math.max(100, ttMetaCache.nextNodeId || 100);
        const newIds = [];
        for (const item of items) {
            const nid = Number.isInteger(item.nodeId) && item.nodeId >= 100 ? item.nodeId : nextId++;
            item.nodeId = nid;
            if (nid >= nextId) nextId = nid + 1;
            newIds.push(nid);
            await db.upsert(nid, [1, 0], item);
        }
        for (const oldId of oldIds) {
            if (!newIds.includes(oldId)) {
                try {
                    await db.delete(oldId);
                } catch (_) {}
            }
        }
        ttMetaCache = {
            version: 1,
            nextNodeId: nextId,
            itemNodeIds: newIds,
            updatedAt: Date.now(),
        };
        await db.upsert(TT_META_NODE_ID, [1, 0], ttMetaCache);
        await db.flush();
    });
}

// ==================== Tier 2: ST / SD Backend Files API ====================

function getAuthHeaders() {
    const ctx = getSTContext();
    const base = typeof ctx?.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : {};
    return {
        ...base,
        'Content-Type': 'application/json',
    };
}

async function loadFromStFile() {
    const settings = getSettings();
    const candidates = [];
    if (settings.dataFilePath) candidates.push(settings.dataFilePath);
    const defaultPath = `/user/files/${ST_UPLOAD_FILENAME}`;
    if (!candidates.includes(defaultPath)) candidates.push(defaultPath);

    for (const path of candidates) {
        try {
            const res = await fetch(path, {
                method: 'GET',
                cache: 'no-store',
                headers: getAuthHeaders(),
            });
            if (!res.ok) continue;
            const parsed = await res.json();
            if (parsed && Array.isArray(parsed.items)) {
                if (settings.dataFilePath !== path) {
                    saveSettings({ dataFilePath: path });
                }
                return {
                    items: parsed.items,
                    updatedAt: Number(parsed.updatedAt || 0),
                    path,
                };
            }
        } catch (_) {}
    }
    return null;
}

async function uploadToStFileNow(items) {
    try {
        const payload = JSON.stringify({
            app: MODULE_NAME,
            version: 1,
            updatedAt: Date.now(),
            items,
        });
        const base64 = utf8ToBase64(payload);
        const res = await fetch('/api/files/upload', {
            method: 'POST',
            headers: getAuthHeaders(),
            body: JSON.stringify({
                name: ST_UPLOAD_FILENAME,
                data: base64,
            }),
        });
        if (!res.ok) return false;
        const result = await res.json();
        if (result?.path) {
            const prevPath = getSettings().dataFilePath;
            saveSettings({ dataFilePath: result.path });
            if (prevPath && prevPath !== result.path) {
                fetch('/api/files/delete', {
                    method: 'POST',
                    headers: getAuthHeaders(),
                    body: JSON.stringify({ path: prevPath }),
                }).catch(() => {});
            }
            activeBackendLabel = '酒馆后端文件 + 本地缓存';
            return true;
        }
    } catch (err) {
        console.warn('[折页] ST file upload fallback to IDB:', err);
    }
    return false;
}

function scheduleStFileUpload() {
    if (isTauriTavern()) return;
    if (stUploadTimer) clearTimeout(stUploadTimer);
    stUploadTimer = setTimeout(() => {
        stUploadTimer = null;
        uploadToStFileNow(bookmarksCache).catch(() => {});
    }, 600);
}

// ==================== Unified CRUD API ====================

export async function loadBookmarks(force = false) {
    if (isLoaded && !force) return bookmarksCache;

    const idbSnap = await readIdbSnapshot();
    const idbItems = Array.isArray(idbSnap?.items) ? idbSnap.items : [];
    const idbTs = Number(idbSnap?.updatedAt || 0);

    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        const ttResult = await loadFromTtDb();
        if (ttResult) {
            activeBackendLabel = 'TauriTavern 本地数据库';
            if (ttResult.initialized && (ttResult.items.length > 0 || idbItems.length === 0)) {
                bookmarksCache = sortBookmarks(ttResult.items);
                writeIdbSnapshot(bookmarksCache);
            } else if (idbItems.length > 0) {
                // 首次从本地缓存迁移进 TT DB
                bookmarksCache = sortBookmarks(idbItems);
                await replaceAllTtItems(bookmarksCache);
            } else {
                bookmarksCache = [];
            }
            isLoaded = true;
            emitStoreChange();
            return bookmarksCache;
        }
    }

    // ST / SD 路径
    const stResult = await loadFromStFile();
    if (stResult) {
        activeBackendLabel = '酒馆后端文件 + 本地缓存';
        if (stResult.updatedAt >= idbTs || stResult.items.length >= idbItems.length) {
            bookmarksCache = sortBookmarks(stResult.items);
            writeIdbSnapshot(bookmarksCache);
        } else {
            bookmarksCache = sortBookmarks(idbItems);
            scheduleStFileUpload();
        }
    } else {
        bookmarksCache = sortBookmarks(idbItems);
        activeBackendLabel = isTauriTavern() ? '本地缓存 (IndexedDB)' : '酒馆文件待同步 + 本地缓存';
    }

    isLoaded = true;
    emitStoreChange();
    return bookmarksCache;
}

function sortBookmarks(list) {
    return [...list].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

export async function addOrReplaceBookmark(item) {
    const now = Date.now();
    const existingIdx = bookmarksCache.findIndex((b) => b.id === item.id);
    let target = {
        ...item,
        updatedAt: now,
        createdAt: item.createdAt || now,
    };

    if (existingIdx >= 0) {
        target.nodeId = bookmarksCache[existingIdx].nodeId;
        bookmarksCache[existingIdx] = target;
    } else {
        bookmarksCache.unshift(target);
    }
    bookmarksCache = sortBookmarks(bookmarksCache);

    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        await upsertTtItem(target);
    } else {
        scheduleStFileUpload();
    }
    writeIdbSnapshot(bookmarksCache);
    emitStoreChange();
    return target;
}

export async function updateBookmark(id, updater) {
    const idx = bookmarksCache.findIndex((b) => b.id === id);
    if (idx < 0) return null;
    const current = bookmarksCache[idx];
    const next = typeof updater === 'function' ? updater(structuredCloneSafe(current)) : { ...current, ...updater };
    next.id = current.id;
    next.nodeId = current.nodeId;
    next.updatedAt = Date.now();
    bookmarksCache[idx] = next;

    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        await upsertTtItem(next);
    } else {
        scheduleStFileUpload();
    }
    writeIdbSnapshot(bookmarksCache);
    emitStoreChange();
    return next;
}

export async function deleteBookmark(id) {
    const idx = bookmarksCache.findIndex((b) => b.id === id);
    if (idx < 0) return false;
    const [removed] = bookmarksCache.splice(idx, 1);

    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        await deleteTtItem(removed.nodeId);
    } else {
        scheduleStFileUpload();
    }
    writeIdbSnapshot(bookmarksCache);
    emitStoreChange();
    return true;
}

export async function importBookmarksMerge(incomingItems, incomingTags = []) {
    if (!Array.isArray(incomingItems)) return { added: 0, updated: 0 };
    let added = 0;
    let updated = 0;

    const byId = new Map(bookmarksCache.map((b) => [b.id, b]));
    for (const raw of incomingItems) {
        if (!raw || typeof raw !== 'object' || !raw.primary) continue;
        const id = raw.id || `zy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const clean = { ...raw, id };
        if (byId.has(id)) {
            const old = byId.get(id);
            if ((clean.updatedAt || 0) >= (old.updatedAt || 0)) {
                clean.nodeId = old.nodeId;
                byId.set(id, clean);
                updated++;
            }
        } else {
            delete clean.nodeId;
            byId.set(id, clean);
            added++;
        }
    }

    bookmarksCache = sortBookmarks(Array.from(byId.values()));

    if (Array.isArray(incomingTags) && incomingTags.length > 0) {
        const settings = getSettings();
        const mergedTags = Array.from(new Set([...settings.customStyleTags, ...incomingTags.filter(Boolean)]));
        saveSettings({ customStyleTags: mergedTags });
    }

    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        await replaceAllTtItems(bookmarksCache);
    } else {
        await uploadToStFileNow(bookmarksCache);
    }
    writeIdbSnapshot(bookmarksCache);
    emitStoreChange();
    return { added, updated };
}

export async function cleanAllExtensionData() {
    bookmarksCache = [];
    if (isTauriTavern() && window.__TAURITAVERN__?.api?.db) {
        await replaceAllTtItems([]);
    } else {
        const path = getSettings().dataFilePath;
        if (path) {
            fetch('/api/files/delete', {
                method: 'POST',
                headers: getAuthHeaders(),
                body: JSON.stringify({ path }),
            }).catch(() => {});
        }
    }
    await clearIdbSnapshot();
    resetSettings();
    emitStoreChange();
}

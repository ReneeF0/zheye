/**
 * 折页 · 多格式导出引擎 (支持一键分享打码)
 * - 独立精装 HTML：保留正则渲染 HTML/CSS、同源 iframe srcdoc、日夜切换、番外上下楼层与一键打码
 * - 高清书签长图 PNG：2x Retina 书籍排版长图，内置 9 款美观打码（含纯数学光学高斯模糊，全端一致）
 * - Markdown 纯享版：适合阅读器与笔记整理
 * - JSON 备份包：ST / SD / TT 三端无损迁移
 */

import { stripReasoningFromText, upgradeFrontendCodeBlocksInHtml, buildAutoResizeSrcdoc } from './capture.js';
import { MODULE_NAME, getSettings, getSTContext } from './storage.js';
import {
    DEFAULT_MASK_PREFS,
    collectAutoMaskTargets,
    compileMaskRules,
    maskPlainTextToHtml,
    maskHtmlFragment,
    maskIframeSrcdoc,
    buildMaskLegendHtml,
    getMaskCssRules,
    getStyleMeta,
    wrapMaskedCanvasText,
    drawMaskedCanvasLine,
    drawMaskLegendCanvas,
} from './masking.js';

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function safeFilename(str, fallback = 'zheye') {
    const cleaned = String(str || '')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .replace(/\s+/g, '_')
        .slice(0, 48)
        .trim();
    return cleaned || fallback;
}

function formatDate(ts) {
    try {
        const d = new Date(ts || Date.now());
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_) {
        return '';
    }
}

export function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
    }, 2500);
}

function resolveMaskForBookmark(bookmark, maskOptions = null) {
    const merged = {
        ...DEFAULT_MASK_PREFS,
        ...(maskOptions || {}),
    };
    if (!merged.enabled) {
        return { config: merged, compiled: { active: false, regex: null, roleByLower: new Map(), entries: [] } };
    }

    const auto = collectAutoMaskTargets(bookmark, getSTContext());
    const charNames = merged.charNames !== undefined ? merged.charNames : auto.charNames;
    const userNames = merged.userNames !== undefined ? merged.userNames : auto.userNames;
    const customWords = merged.customWords !== undefined ? merged.customWords : merged.extraWords;

    const compiled = compileMaskRules({ charNames, userNames, customWords });
    return { config: merged, compiled };
}

// ==================== 1. 独立精装 HTML 导出 ====================

function renderEntryHtmlForExport(entry, idx, hideReasoning, compiled, maskConfig, isDark) {
    const roleLabel = entry.isUser ? 'USER' : 'CHAR';
    const rollTag = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0)
        ? ` · Roll ${entry.swipeId + 1}`
        : '';

    const rawBodyHtml = entry.renderedHtml || `<p>${escapeHtml(stripReasoningFromText(entry.rawText)).replace(/\n/g, '<br>')}</p>`;
    const upgraded = upgradeFrontendCodeBlocksInHtml(rawBodyHtml, entry.iframes || []);
    let bodyHtml = compiled.active ? maskHtmlFragment(upgraded.html, compiled, maskConfig) : upgraded.html;

    if (upgraded.iframes.length > 0) {
        upgraded.iframes.forEach((fr, fIdx) => {
            const token = `exp_${idx}_${entry.mesId}_${fIdx}`;
            const maskedDoc = compiled.active
                ? maskIframeSrcdoc(fr.srcdoc || '', compiled, maskConfig, isDark)
                : (fr.srcdoc || '');
            const enhancedDoc = buildAutoResizeSrcdoc(maskedDoc, token);
            const initH = fr.height > 30 ? fr.height : 84;
            const iframeTag = `<iframe class="zy-exp-iframe" data-zy-token="${token}" sandbox="allow-scripts allow-same-origin allow-popups allow-forms" scrolling="no" style="height:${initH}px" srcdoc="${escapeHtml(enhancedDoc)}"></iframe>`;
            bodyHtml = bodyHtml.replace(
                new RegExp(`<div[^>]*class=["'][^"']*zheye-iframe-slot[^"']*["'][^>]*data-iframe-idx=["']${fIdx}["'][^>]*><\\/div>`, 'i'),
                iframeTag,
            );
        });
    }

    const scopedId = `zy-scope-${idx}-${entry.mesId}`;
    const styleBlock = entry.extractedStyles ? `<style>${entry.extractedStyles}</style>` : '';

    const speakerHtml = maskPlainTextToHtml(entry.name || roleLabel, compiled, maskConfig);
    const reasoningText = compiled.active
        ? maskPlainTextToHtml(entry.reasoning || '', compiled, maskConfig).replace(/\n/g, '<br>')
        : escapeHtml(entry.reasoning || '').replace(/\n/g, '<br>');

    const reasoningBlock = entry.reasoning && !hideReasoning
        ? `<details class="zy-exp-reason"><summary>思维链记录</summary><div class="zy-exp-reason-body">${reasoningText}</div></details>`
        : '';

    return `
    <article class="zy-exp-entry ${entry.isUser ? 'is-user' : 'is-char'}" id="${scopedId}">
      <div class="zy-exp-entry-head">
        <span class="zy-exp-speaker">${speakerHtml}</span>
        <span class="zy-exp-floor">#${entry.mesId}${escapeHtml(rollTag)}</span>
      </div>
      ${reasoningBlock}
      <div class="zy-exp-render">${styleBlock}${bodyHtml}</div>
    </article>`;
}

function buildBookmarkArticleHtml(bookmark, hideReasoning, maskOptions, isDark) {
    const { config: maskConfig, compiled } = resolveMaskForBookmark(bookmark, maskOptions);
    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];

    const kindLabel = bookmark.kind === 'pair'
        ? '番外双层'
        : bookmark.kind === 'range'
            ? `连续切片 · ${entries.length} 层`
            : '单层摘录';

    const recipe = bookmark.recipe || {};
    const pills = [];
    if (recipe.model) pills.push(`<span class="zy-pill">模型 · ${escapeHtml(recipe.model)}</span>`);
    if (recipe.preset) pills.push(`<span class="zy-pill">预设 · ${escapeHtml(recipe.preset)}</span>`);
    if (Array.isArray(recipe.styleTags)) {
        for (const tag of recipe.styleTags) {
            pills.push(`<span class="zy-pill is-tag"># ${escapeHtml(tag)}</span>`);
        }
    }

    const kickerNameHtml = maskPlainTextToHtml(bookmark.chat?.characterName || '角色', compiled, maskConfig);
    const titleHtml = bookmark.title ? maskPlainTextToHtml(bookmark.title, compiled, maskConfig) : '';
    const noteHtml = recipe.note ? maskPlainTextToHtml(recipe.note, compiled, maskConfig).replace(/\n/g, '<br>') : '';
    const legendHtml = buildMaskLegendHtml(compiled, maskConfig);

    return `
    <section class="zy-exp-card">
      <header class="zy-exp-header">
        <div class="zy-exp-kicker">${kickerNameHtml} · ${kindLabel}</div>
        ${titleHtml ? `<h2 class="zy-exp-title">${titleHtml}</h2>` : ''}
        <div class="zy-exp-sub">
          <span>#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}</span>
          <span>收藏于 ${escapeHtml(formatDate(bookmark.createdAt))}</span>
        </div>
      </header>
      ${legendHtml}
      <div class="zy-exp-entries">
        ${entries.map((entry, i) => renderEntryHtmlForExport(entry, i, hideReasoning, compiled, maskConfig, isDark)).join('\n')}
      </div>
      ${(pills.length || noteHtml) ? `
      <footer class="zy-exp-footer">
        ${noteHtml ? `<div class="zy-exp-note">${noteHtml}</div>` : ''}
        ${pills.length ? `<div class="zy-exp-pills">${pills.join('')}</div>` : ''}
      </footer>` : ''}
    </section>`;
}

export function buildStandaloneHtml(bookmarks, {
    title = '折页 · 聊天摘录',
    theme = 'paper',
    hideReasoning = true,
    maskOptions = null,
} = {}) {
    const isDark = theme === 'ink';
    const list = Array.isArray(bookmarks) ? bookmarks : [bookmarks];
    const body = list.map((b) => buildBookmarkArticleHtml(b, hideReasoning, maskOptions, isDark)).join('\n');
    const lightMaskCss = getMaskCssRules(false);
    const darkMaskCss = getMaskCssRules(true, 'html[data-theme="ink"]');

    return `<!doctype html>
<html lang="zh-CN" data-theme="${isDark ? 'ink' : 'paper'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: #f6f3ec;
    --card: #ffffff;
    --user-bg: #f4efe6;
    --text: #24211d;
    --muted: #787065;
    --border: #e5dfd3;
    --accent: #b84a39;
    --pill-bg: #f2ede4;
  }
  html[data-theme="ink"] {
    --bg: #151619;
    --card: #1e2025;
    --user-bg: #252830;
    --text: #eceae4;
    --muted: #98968f;
    --border: #2e313a;
    --accent: #d68c6b;
    --pill-bg: #272a32;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 20px 14px 56px;
    background: var(--bg);
    color: var(--text);
    font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
    line-height: 1.85;
    -webkit-font-smoothing: antialiased;
  }
  .zy-exp-wrap {
    max-width: 760px;
    margin: 0 auto;
  }
  .zy-exp-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 18px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
  }
  .zy-exp-brand {
    font-size: 14px;
    letter-spacing: 0.14em;
    color: var(--muted);
    font-weight: 600;
  }
  .zy-exp-theme-btn {
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 999px;
    padding: 6px 14px;
    font-size: 12px;
    cursor: pointer;
  }
  .zy-exp-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 16px;
    padding: 24px 22px;
    margin-bottom: 22px;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.04);
  }
  .zy-exp-header {
    border-bottom: 1px solid var(--border);
    padding-bottom: 14px;
    margin-bottom: 18px;
  }
  .zy-exp-kicker {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    font-size: 12px;
    color: var(--accent);
    letter-spacing: 0.06em;
    font-weight: 600;
  }
  .zy-exp-title {
    margin: 6px 0 4px;
    font-size: 20px;
    line-height: 1.4;
    font-weight: 600;
  }
  .zy-exp-sub {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    margin-top: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 12px;
    color: var(--muted);
  }
  .zy-exp-entry {
    margin-bottom: 18px;
  }
  .zy-exp-entry:last-child { margin-bottom: 0; }
  .zy-exp-entry.is-user {
    background: var(--user-bg);
    border-left: 3px solid var(--accent);
    border-radius: 10px;
    padding: 14px 16px;
  }
  .zy-exp-entry-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    font-size: 12px;
    color: var(--muted);
  }
  .zy-exp-speaker { font-weight: 600; color: var(--text); }
  .zy-exp-render {
    font-size: 15.5px;
    overflow-wrap: break-word;
    word-break: break-word;
  }
  .zy-exp-render img { max-width: 100%; height: auto; border-radius: 8px; }
  .zy-exp-iframe {
    display: block;
    width: 100%;
    border: none;
    border-radius: 10px;
    background: transparent;
    margin: 8px 0;
    overflow: hidden;
  }
  .zy-exp-reason {
    margin: 8px 0 12px;
    border: 1px dashed var(--border);
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 13px;
    color: var(--muted);
  }
  .zy-exp-reason summary { cursor: pointer; font-family: sans-serif; }
  .zy-exp-footer {
    border-top: 1px solid var(--border);
    margin-top: 20px;
    padding-top: 14px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  }
  .zy-exp-note {
    font-size: 13.5px;
    color: var(--text);
    background: var(--pill-bg);
    padding: 10px 14px;
    border-radius: 10px;
    margin-bottom: 10px;
    line-height: 1.65;
  }
  .zy-exp-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .zy-pill {
    display: inline-block;
    font-size: 12px;
    color: var(--muted);
    background: var(--pill-bg);
    border: 1px solid var(--border);
    border-radius: 999px;
    padding: 3px 10px;
  }
  .zy-pill.is-tag { color: var(--accent); }
  ${lightMaskCss}
  ${darkMaskCss}
  @media (max-width: 600px) {
    .zy-exp-card { padding: 18px 15px; }
  }
</style>
</head>
<body>
  <main class="zy-exp-wrap">
    <div class="zy-exp-topbar">
      <div class="zy-exp-brand">折页 · 聊天收藏档案</div>
      <button class="zy-exp-theme-btn" type="button" onclick="const r=document.documentElement;r.dataset.theme=r.dataset.theme==='ink'?'paper':'ink'">切换 晨纸 / 墨夜</button>
    </div>
    ${body}
  </main>
  <script>
    window.addEventListener('message', function(e) {
      var d = e.data;
      if (!d || d.type !== 'zheye-iframe-height' || !d.token) return;
      var fr = document.querySelector('iframe[data-zy-token="' + String(d.token).replace(/"/g, '') + '"]');
      if (!fr) return;
      var h = Math.min(2600, Math.max(36, Math.ceil(Number(d.height) || 0)));
      if (h > 0) fr.style.height = h + 'px';
    });
  </script>
</body>
</html>`;
}

export function exportBookmarkHtml(bookmark, { hideReasoning = null, maskOptions = null } = {}) {
    const settings = getSettings();
    const isMasked = Boolean(maskOptions?.enabled);
    const fileLabel = isMasked
        ? `折页分享_楼层${bookmark.primary?.mesId ?? 0}_Roll${(bookmark.primary?.swipeId ?? 0) + 1}`
        : (bookmark.title || `${bookmark.chat?.characterName || '收藏'}_楼层${bookmark.primary?.mesId ?? 0}_Roll${(bookmark.primary?.swipeId ?? 0) + 1}`);
    const docTitle = isMasked ? '折页 · 聊天摘录' : fileLabel;

    const html = buildStandaloneHtml([bookmark], {
        title: docTitle,
        theme: settings.theme,
        hideReasoning: hideReasoning === null ? settings.hideReasoningDefault : hideReasoning,
        maskOptions,
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    triggerDownload(blob, `${safeFilename(fileLabel)}.html`);
}

export function exportCollectionHtml(bookmarks, { maskOptions = null } = {}) {
    const settings = getSettings();
    const suffix = maskOptions?.enabled ? '_已打码' : '';
    const html = buildStandaloneHtml(bookmarks, {
        title: `折页合集_${bookmarks.length}条`,
        theme: settings.theme,
        hideReasoning: settings.hideReasoningDefault,
        maskOptions,
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    triggerDownload(blob, `折页合集${suffix}_${new Date().toISOString().slice(0, 10)}.html`);
}

// ==================== 2. 高清书签长图 PNG 导出（含 9 款一键打码） ====================

function htmlToCleanCardText(entry, hideReasoning) {
    let raw = entry.rawText || '';
    if (hideReasoning) raw = stripReasoningFromText(raw);
    raw = raw.replace(/```(?:html)?\s*[\s\S]*?(?:<!doctype\s+html|<html|<style)[\s\S]*?```/gi, '');
    const cleaned = raw
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|blockquote|h[1-6]|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return cleaned;
}

export async function exportBookmarkPng(bookmark, { hideReasoning = true, maskOptions = null } = {}) {
    const settings = getSettings();
    const isDark = settings.theme === 'ink';
    const { config: maskConfig, compiled } = resolveMaskForBookmark(bookmark, maskOptions);

    const palette = isDark
        ? {
            bg: '#151619',
            card: '#1E2025',
            userBg: '#262932',
            border: '#2E313A',
            text: '#ECEAE4',
            muted: '#9A978F',
            accent: '#D68C6B',
            pillBg: '#272A32',
        }
        : {
            bg: '#F4F0E8',
            card: '#FFFFFF',
            userBg: '#F6F2EA',
            border: '#E5DFD3',
            text: '#24211D',
            muted: '#7B7266',
            accent: '#B84A39',
            pillBg: '#F2EDE4',
        };

    const width = 760;
    const outerPad = 32;
    const cardPadX = 36;
    const cardPadY = 34;
    const cardW = width - outerPad * 2;
    const contentW = cardW - cardPadX * 2;

    const serifFont = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif';
    const sansFont = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif';

    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');

    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];

    const blocks = [];
    let y = outerPad + cardPadY;

    const kindLabel = bookmark.kind === 'pair' ? '番外双层' : bookmark.kind === 'range' ? `连续切片 · ${entries.length}层` : '单层摘录';
    const kickerText = `${bookmark.chat?.characterName || '角色'}  ·  ${kindLabel}`;
    const kickerLines = wrapMaskedCanvasText(mctx, kickerText, contentW, compiled, {
        font: `600 13px ${sansFont}`,
        sansFont,
        fontSize: 13,
        maskConfig,
    });
    blocks.push({ type: 'kicker', y, lines: kickerLines });
    y += Math.max(1, kickerLines.length) * 22 + 8;

    if (bookmark.title) {
        const titleLines = wrapMaskedCanvasText(mctx, bookmark.title, contentW, compiled, {
            font: `600 24px ${serifFont}`,
            sansFont,
            fontSize: 24,
            maskConfig,
        });
        blocks.push({ type: 'title', y, lines: titleLines });
        y += titleLines.length * 36 + 8;
    }

    blocks.push({
        type: 'sub',
        y,
        text: `#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}   |   ${formatDate(bookmark.createdAt)}`,
    });
    y += 28;

    blocks.push({ type: 'divider', y });
    y += 20;

    const styleMeta = getStyleMeta(maskConfig.style);
    if (compiled.active && maskConfig.showLegend && styleMeta.hasColorLegend) {
        blocks.push({ type: 'legend', y });
        y += 50;
    } else {
        y += 4;
    }

    for (const entry of entries) {
        const text = htmlToCleanCardText(entry, hideReasoning);
        const rollSuffix = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0)
            ? ` · Roll ${entry.swipeId + 1}`
            : '';
        const speakerRaw = `${entry.name || (entry.isUser ? '你' : '角色')}  #${entry.mesId}${rollSuffix}`;
        const speakerLines = wrapMaskedCanvasText(mctx, speakerRaw, contentW - 36, compiled, {
            font: `600 13px ${sansFont}`,
            sansFont,
            fontSize: 13,
            maskConfig,
        });

        if (entry.isUser) {
            const uLines = wrapMaskedCanvasText(mctx, text, contentW - 36, compiled, {
                font: `400 17px ${serifFont}`,
                sansFont,
                fontSize: 17,
                maskConfig,
            });
            const boxH = 16 + 22 + 10 + Math.max(1, uLines.length) * 30 + 16;
            blocks.push({ type: 'userBox', y, h: boxH, speakerLines, lines: uLines });
            y += boxH + 22;
        } else {
            blocks.push({ type: 'speaker', y, lines: speakerLines });
            y += 26;
            const cLines = wrapMaskedCanvasText(mctx, text, contentW, compiled, {
                font: `400 18px ${serifFont}`,
                sansFont,
                fontSize: 18,
                maskConfig,
            });
            blocks.push({ type: 'prose', y, lines: cLines });
            y += Math.max(1, cLines.length) * 33 + 24;
        }
    }

    const recipe = bookmark.recipe || {};
    const metaLines = [];
    if (recipe.model) metaLines.push(`模型：${recipe.model}`);
    if (recipe.preset) metaLines.push(`预设：${recipe.preset}`);
    if (Array.isArray(recipe.styleTags) && recipe.styleTags.length > 0) {
        metaLines.push(`文风：${recipe.styleTags.map((t) => `#${t}`).join('  ')}`);
    }

    if (recipe.note || metaLines.length > 0) {
        blocks.push({ type: 'divider', y });
        y += 22;
    }

    if (recipe.note) {
        const nLines = wrapMaskedCanvasText(mctx, `批注：${recipe.note}`, contentW - 28, compiled, {
            font: `400 15px ${sansFont}`,
            sansFont,
            fontSize: 15,
            maskConfig,
        });
        const nH = Math.max(1, nLines.length) * 25 + 22;
        blocks.push({ type: 'noteBox', y, h: nH, lines: nLines });
        y += nH + 14;
    }

    if (metaLines.length > 0) {
        const wrappedMeta = [];
        for (const ml of metaLines) {
            wrappedMeta.push(
                ...wrapMaskedCanvasText(mctx, ml, contentW, compiled, {
                    font: `400 14px ${sansFont}`,
                    sansFont,
                    fontSize: 14,
                    maskConfig,
                }),
            );
        }
        blocks.push({ type: 'meta', y, lines: wrappedMeta });
        y += wrappedMeta.length * 24 + 12;
    }

    y += 8;
    blocks.push({ type: 'brand', y, text: '折页 · ZHEYE BOOKMARKS' });
    y += 24;

    const totalHeight = Math.min(14000, y + cardPadY + outerPad);
    const dpr = totalHeight > 6000 ? 1.5 : 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(totalHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, totalHeight);

    const cardH = totalHeight - outerPad * 2;
    roundRectPath(ctx, outerPad, outerPad, cardW, cardH, 18);
    ctx.fillStyle = palette.card;
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.accent;
    roundRectPath(ctx, outerPad + cardPadX, outerPad, 44, 4, 2);
    ctx.fill();

    const startX = outerPad + cardPadX;

    for (const blk of blocks) {
        if (blk.y > totalHeight - 20) break;

        if (blk.type === 'kicker') {
            blk.lines.forEach((segs, i) => {
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 14 + i * 22, {
                    font: `600 13px ${sansFont}`,
                    sansFont,
                    fontSize: 13,
                    textColor: palette.accent,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'title') {
            blk.lines.forEach((segs, i) => {
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 24 + i * 36, {
                    font: `600 24px ${serifFont}`,
                    sansFont,
                    fontSize: 24,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'sub') {
            ctx.font = `400 13px ui-monospace, SFMono-Regular, Menlo, monospace`;
            ctx.fillStyle = palette.muted;
            ctx.fillText(blk.text, startX, blk.y + 13);
        } else if (blk.type === 'divider') {
            ctx.strokeStyle = palette.border;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(startX, blk.y);
            ctx.lineTo(startX + contentW, blk.y);
            ctx.stroke();
        } else if (blk.type === 'legend') {
            drawMaskLegendCanvas(ctx, startX, blk.y, contentW, compiled, {
                sansFont,
                isDark,
                dpr,
                maskConfig,
            });
        } else if (blk.type === 'userBox') {
            roundRectPath(ctx, startX, blk.y, contentW, blk.h, 12);
            ctx.fillStyle = palette.userBg;
            ctx.fill();
            ctx.fillStyle = palette.accent;
            ctx.fillRect(startX, blk.y + 10, 3, blk.h - 20);

            if (blk.speakerLines[0]) {
                drawMaskedCanvasLine(ctx, blk.speakerLines[0], startX + 18, blk.y + 28, {
                    font: `600 13px ${sansFont}`,
                    sansFont,
                    fontSize: 13,
                    textColor: palette.muted,
                    isDark,
                    dpr,
                    maskConfig,
                });
            }

            blk.lines.forEach((segs, i) => {
                if (!segs.length) return;
                drawMaskedCanvasLine(ctx, segs, startX + 18, blk.y + 56 + i * 30, {
                    font: `400 17px ${serifFont}`,
                    sansFont,
                    fontSize: 17,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'speaker') {
            if (blk.lines[0]) {
                drawMaskedCanvasLine(ctx, blk.lines[0], startX, blk.y + 14, {
                    font: `600 13px ${sansFont}`,
                    sansFont,
                    fontSize: 13,
                    textColor: palette.muted,
                    isDark,
                    dpr,
                    maskConfig,
                });
            }
        } else if (blk.type === 'prose') {
            blk.lines.forEach((segs, i) => {
                if (!segs.length) return;
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 19 + i * 33, {
                    font: `400 18px ${serifFont}`,
                    sansFont,
                    fontSize: 18,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'noteBox') {
            roundRectPath(ctx, startX, blk.y, contentW, blk.h, 10);
            ctx.fillStyle = palette.pillBg;
            ctx.fill();
            blk.lines.forEach((segs, i) => {
                if (!segs.length) return;
                drawMaskedCanvasLine(ctx, segs, startX + 14, blk.y + 25 + i * 25, {
                    font: `400 15px ${sansFont}`,
                    sansFont,
                    fontSize: 15,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'meta') {
            blk.lines.forEach((segs, i) => {
                if (!segs.length) return;
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 15 + i * 24, {
                    font: `400 14px ${sansFont}`,
                    sansFont,
                    fontSize: 14,
                    textColor: palette.muted,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'brand') {
            ctx.font = `500 11px ${sansFont}`;
            ctx.fillStyle = palette.muted;
            ctx.fillText(blk.text, startX, blk.y + 12);
        }
    }

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('图片生成失败');
    const isMasked = Boolean(maskConfig.enabled);
    const name = isMasked
        ? `折页分享_${bookmark.primary?.mesId ?? 0}_R${(bookmark.primary?.swipeId ?? 0) + 1}`
        : (bookmark.title || `${bookmark.chat?.characterName || '折页'}_${bookmark.primary?.mesId ?? 0}_R${(bookmark.primary?.swipeId ?? 0) + 1}`);
    triggerDownload(blob, `${safeFilename(name)}.png`);
}

function roundRectPath(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
}

// ==================== 3. Markdown 导出 ====================

export function exportBookmarkMarkdown(bookmark, { hideReasoning = true } = {}) {
    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];
    const recipe = bookmark.recipe || {};
    const lines = [];

    lines.push(`# ${bookmark.title || `${bookmark.chat?.characterName || '角色'} · #${bookmark.primary?.mesId ?? 0}`}`);
    lines.push('');
    lines.push(`- **角色**：${bookmark.chat?.characterName || '未知'}`);
    lines.push(`- **位置**：#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}`);
    if (recipe.model) lines.push(`- **模型**：${recipe.model}`);
    if (recipe.preset) lines.push(`- **预设**：${recipe.preset}`);
    if (recipe.styleTags?.length) lines.push(`- **文风**：${recipe.styleTags.map((t) => `#${t}`).join(' ')}`);
    if (recipe.note) lines.push(`- **批注**：${recipe.note}`);
    lines.push(`- **收藏时间**：${formatDate(bookmark.createdAt)}`);
    lines.push('');
    lines.push('---');
    lines.push('');

    for (const entry of entries) {
        const body = hideReasoning ? stripReasoningFromText(entry.rawText) : entry.rawText;
        const roll = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0) ? ` (Roll ${entry.swipeId + 1})` : '';
        lines.push(`### ${entry.name} · #${entry.mesId}${roll}`);
        lines.push('');
        if (entry.isUser) {
            lines.push(body.split('\n').map((l) => `> ${l}`).join('\n'));
        } else {
            lines.push(body);
        }
        lines.push('');
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const name = bookmark.title || `${bookmark.chat?.characterName || '折页'}_${bookmark.primary?.mesId ?? 0}`;
    triggerDownload(blob, `${safeFilename(name)}.md`);
}

// ==================== 4. JSON 备份导出 ====================

export function exportBookmarksJson(bookmarks, filenamePrefix = '折页全量备份') {
    const settings = getSettings();
    const list = Array.isArray(bookmarks) ? bookmarks : [bookmarks];
    const payload = {
        app: MODULE_NAME,
        version: 1,
        exportedAt: Date.now(),
        customStyleTags: settings.customStyleTags || [],
        items: list,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    triggerDownload(blob, `${safeFilename(filenamePrefix)}_${new Date().toISOString().slice(0, 10)}.json`);
}

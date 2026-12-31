/**
 * 折页 · 多格式导出引擎 v1.2.0
 * - 4 款精装分享版式：刊页(Editorial) / 笺纸(Letter) / 影册(Noir) / 画廊(Gallery)
 * - 9 项自由内容开关：角色名、标题、楼层/Roll、时间、模型、预设、文风标签、批注、折页落款
 * - 独立精装 HTML：保留正则渲染 HTML/CSS、同源 iframe srcdoc、一键打码与版式联动
 * - 高清书签长图 PNG：2x Retina 杂志级排版（纸纹肌理、双线眉栏、状态栏/正则真实渲染 + 9 款打码 + 导出前实时预览）
 */

import { stripReasoningFromText, resolveEntryRenderable, normalizeProseParagraphsHtml, buildAutoResizeSrcdoc } from './capture.js';
import { MODULE_NAME, DEFAULT_EXPORT_PREFS, DEFAULT_READING_PREFS, getReadingFontStack, getSettings, getSTContext } from './storage.js';
import {
    DEFAULT_MASK_PREFS,
    collectAutoMaskTargets,
    compileMaskRules,
    maskPlainTextToHtml,
    maskHtmlFragment,
    maskIframeSrcdoc,
    maskDomTextNodes,
    buildMaskLegendHtml,
    getMaskCssRules,
    getStyleMeta,
    wrapMaskedCanvasText,
    drawMaskedCanvasLine,
    drawMaskLegendCanvas,
} from './masking.js';

export const EXPORT_CARD_STYLES = [
    {
        id: 'editorial',
        label: '刊页',
        en: 'EDITORIAL',
        desc: '瑞士文学杂志风，双线眉栏与细腻纸纹',
        isDark: false,
        outerPad: 34,
        cardPadX: 50,
        cardPadY: 46,
        radius: 6,
        grain: true,
        palette: {
            bg: '#EDE9E0',
            card: '#FCFBF8',
            userBg: '#F4F0E7',
            border: '#DFD9CD',
            borderStrong: '#2A2723',
            text: '#201D19',
            muted: '#787166',
            accent: '#B34836',
            pillBg: '#F2EDE4',
            pillBorder: '#E3DCCF',
            quoteGlyph: 'rgba(179, 72, 54, 0.14)',
            shadow: 'rgba(32, 28, 22, 0.10)',
        },
    },
    {
        id: 'letter',
        label: '笺纸',
        en: 'LETTER',
        desc: '温润宣纸信笺，回字细框与朱砂小印',
        isDark: false,
        outerPad: 32,
        cardPadX: 52,
        cardPadY: 50,
        radius: 4,
        grain: true,
        palette: {
            bg: '#E8DFD0',
            card: '#FAF6EE',
            userBg: '#F2EBE0',
            border: '#D9CEBC',
            borderStrong: '#C4B59E',
            text: '#29241E',
            muted: '#827768',
            accent: '#A84232',
            pillBg: '#F1E9DC',
            pillBorder: '#DFD4C2',
            quoteGlyph: 'rgba(168, 66, 50, 0.13)',
            shadow: 'rgba(41, 36, 30, 0.10)',
        },
    },
    {
        id: 'noir',
        label: '影册',
        en: 'NOIR',
        desc: '暗夜胶片画册，哑光黑曜与香槟金细线',
        isDark: true,
        outerPad: 34,
        cardPadX: 50,
        cardPadY: 46,
        radius: 10,
        grain: false,
        palette: {
            bg: '#0E0F12',
            card: '#17191E',
            userBg: '#1F222A',
            border: '#2B2F39',
            borderStrong: '#C8A878',
            text: '#ECE8DF',
            muted: '#97938B',
            accent: '#C8A878',
            pillBg: '#22252D',
            pillBorder: '#323642',
            quoteGlyph: 'rgba(200, 168, 120, 0.16)',
            shadow: 'rgba(0, 0, 0, 0.45)',
        },
    },
    {
        id: 'gallery',
        label: '画廊',
        en: 'GALLERY',
        desc: '极简美术馆留白，宽画框零装饰干扰',
        isDark: false,
        outerPad: 44,
        cardPadX: 50,
        cardPadY: 48,
        radius: 14,
        grain: false,
        palette: {
            bg: '#EFEFF2',
            card: '#FFFFFF',
            userBg: '#F6F7F9',
            border: '#E5E7EC',
            borderStrong: '#D2D6DF',
            text: '#1B1D21',
            muted: '#7B808C',
            accent: '#343A46',
            pillBg: '#F3F4F7',
            pillBorder: '#E5E7EC',
            quoteGlyph: 'rgba(27, 29, 33, 0.08)',
            shadow: 'rgba(18, 22, 33, 0.08)',
        },
    },
];

export function getExportCardStyle(styleId) {
    return EXPORT_CARD_STYLES.find((s) => s.id === styleId) || EXPORT_CARD_STYLES[0];
}

export function resolveExportPrefs(exportOptions = null) {
    const saved = getSettings()?.exportPrefs || {};
    return {
        ...DEFAULT_EXPORT_PREFS,
        ...saved,
        ...(exportOptions || {}),
    };
}

export function resolveReadingPrefs(readingOptions = null) {
    const saved = getSettings()?.readingPrefs || {};
    return {
        ...DEFAULT_READING_PREFS,
        ...saved,
        ...(readingOptions || {}),
    };
}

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
        return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

function renderEntryHtmlForExport(entry, idx, hideReasoning, compiled, maskConfig, isDark, expPrefs, totalEntries) {
    const roleLabel = entry.isUser ? 'USER' : 'CHAR';
    const rollTag = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0)
        ? ` · Roll ${entry.swipeId + 1}`
        : '';

    const upgraded = resolveEntryRenderable(entry);
    const normalizedHtml = normalizeProseParagraphsHtml(upgraded.html);
    let bodyHtml = compiled.active ? maskHtmlFragment(normalizedHtml, compiled, maskConfig) : normalizedHtml;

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
    const styleBlock = upgraded.styles ? `<style>${upgraded.styles}</style>` : '';

    // 发言人头：单层且不显示角色名/楼层时自动隐藏；番外多层时仅在开启角色名或楼层时展示
    const showName = expPrefs.showCharHeader && (totalEntries > 1 || entry.isUser);
    const showFloorTag = expPrefs.showFloor;
    const speakerHtml = showName ? maskPlainTextToHtml(entry.name || roleLabel, compiled, maskConfig) : '';
    const floorHtml = showFloorTag ? `#${entry.mesId}${escapeHtml(rollTag)}` : '';
    const showEntryHead = Boolean(speakerHtml || floorHtml);

    const reasoningText = compiled.active
        ? maskPlainTextToHtml(entry.reasoning || '', compiled, maskConfig).replace(/\n/g, '<br>')
        : escapeHtml(entry.reasoning || '').replace(/\n/g, '<br>');

    const reasoningBlock = entry.reasoning && !hideReasoning
        ? `<details class="zy-exp-reason"><summary>思维链记录</summary><div class="zy-exp-reason-body">${reasoningText}</div></details>`
        : '';

    return `
    <article class="zy-exp-entry ${entry.isUser ? 'is-user' : 'is-char'}" id="${scopedId}">
      ${showEntryHead ? `
      <div class="zy-exp-entry-head">
        <span class="zy-exp-speaker">${speakerHtml}</span>
        ${floorHtml ? `<span class="zy-exp-floor">${floorHtml}</span>` : ''}
      </div>` : ''}
      ${reasoningBlock}
      <div class="zy-exp-render">${styleBlock}${bodyHtml}</div>
    </article>`;
}

function buildBookmarkArticleHtml(bookmark, hideReasoning, maskOptions, expPrefs, styleObj) {
    const isDark = styleObj.isDark;
    const { config: maskConfig, compiled } = resolveMaskForBookmark(bookmark, maskOptions);
    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];

    const kindLabel = bookmark.kind === 'pair'
        ? '番外双层'
        : bookmark.kind === 'range'
            ? `连续切片 · ${entries.length} 层`
            : '摘录';

    const recipe = bookmark.recipe || {};
    const pills = [];
    if (expPrefs.showModel && recipe.model) pills.push(`<span class="zy-pill">MODEL · ${escapeHtml(recipe.model)}</span>`);
    if (expPrefs.showPreset && recipe.preset) pills.push(`<span class="zy-pill">PRESET · ${escapeHtml(recipe.preset)}</span>`);
    if (expPrefs.showTags && Array.isArray(recipe.styleTags)) {
        for (const tag of recipe.styleTags) {
            pills.push(`<span class="zy-pill is-tag"># ${escapeHtml(tag)}</span>`);
        }
    }

    const kickerNameHtml = expPrefs.showCharHeader
        ? maskPlainTextToHtml(bookmark.chat?.characterName || '角色', compiled, maskConfig)
        : '';
    const titleHtml = (expPrefs.showTitle && bookmark.title)
        ? maskPlainTextToHtml(bookmark.title, compiled, maskConfig)
        : '';

    const subBits = [];
    if (expPrefs.showFloor) {
        subBits.push(`<span>#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}</span>`);
    }
    if (expPrefs.showTime) {
        subBits.push(`<span>${escapeHtml(formatDate(bookmark.createdAt))}</span>`);
    }

    const hasHeader = Boolean(kickerNameHtml || titleHtml || subBits.length);
    const noteHtml = (expPrefs.showNote && recipe.note)
        ? maskPlainTextToHtml(recipe.note, compiled, maskConfig).replace(/\n/g, '<br>')
        : '';
    const legendHtml = buildMaskLegendHtml(compiled, maskConfig);
    const hasFooter = Boolean(pills.length || noteHtml || expPrefs.showWatermark);

    return `
    <section class="zy-exp-card zy-style-${styleObj.id}">
      ${hasHeader ? `
      <header class="zy-exp-header">
        ${kickerNameHtml ? `<div class="zy-exp-kicker"><span>${kickerNameHtml}</span><span class="zy-exp-kicker-dot">·</span><span>${kindLabel}</span></div>` : ''}
        ${titleHtml ? `<h2 class="zy-exp-title">${titleHtml}</h2>` : ''}
        ${subBits.length ? `<div class="zy-exp-sub">${subBits.join('')}</div>` : ''}
      </header>` : ''}
      ${legendHtml}
      <div class="zy-exp-entries">
        ${entries.map((entry, i) => renderEntryHtmlForExport(entry, i, hideReasoning, compiled, maskConfig, isDark, expPrefs, entries.length)).join('\n')}
      </div>
      ${hasFooter ? `
      <footer class="zy-exp-footer">
        ${noteHtml ? `<div class="zy-exp-note">${noteHtml}</div>` : ''}
        ${pills.length ? `<div class="zy-exp-pills">${pills.join('')}</div>` : ''}
        ${expPrefs.showWatermark ? `<div class="zy-exp-colophon"><span>折页 · ZHEYE ARCHIVE</span><span>${styleObj.en}</span></div>` : ''}
      </footer>` : ''}
    </section>`;
}

export function buildStandaloneHtml(bookmarks, {
    title = '折页 · 聊天摘录',
    hideReasoning = true,
    maskOptions = null,
    exportOptions = null,
} = {}) {
    const expPrefs = resolveExportPrefs(exportOptions);
    const readPrefs = resolveReadingPrefs();
    const readFont = getReadingFontStack(readPrefs.fontFamily);
    const styleObj = getExportCardStyle(expPrefs.cardStyle);
    const p = styleObj.palette;
    const isDark = styleObj.isDark;

    const list = Array.isArray(bookmarks) ? bookmarks : [bookmarks];
    const body = list.map((b) => buildBookmarkArticleHtml(b, hideReasoning, maskOptions, expPrefs, styleObj)).join('\n');
    const maskCss = getMaskCssRules(isDark);

    return `<!doctype html>
<html lang="zh-CN" data-style="${styleObj.id}" data-theme="${isDark ? 'ink' : 'paper'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    --bg: ${p.bg};
    --card: ${p.card};
    --user-bg: ${p.userBg};
    --text: ${p.text};
    --muted: ${p.muted};
    --border: ${p.border};
    --border-strong: ${p.borderStrong};
    --accent: ${p.accent};
    --pill-bg: ${p.pillBg};
    --pill-border: ${p.pillBorder};
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 28px 16px 64px;
    background: var(--bg);
    color: var(--text);
    font-family: ${readFont};
    line-height: ${readPrefs.lineHeight};
    letter-spacing: ${readPrefs.letterSpacing}em;
    -webkit-font-smoothing: antialiased;
  }
  .zy-exp-wrap {
    max-width: 780px;
    margin: 0 auto;
  }
  .zy-exp-card {
    position: relative;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: ${styleObj.radius}px;
    padding: 42px 44px 36px;
    margin-bottom: 26px;
    box-shadow: 0 12px 34px ${p.shadow};
  }
  .zy-exp-card.zy-style-editorial {
    border-top: 3px solid var(--border-strong);
  }
  .zy-exp-card.zy-style-letter {
    outline: 1px solid var(--border);
    outline-offset: -10px;
  }
  .zy-exp-card.zy-style-noir {
    border-color: rgba(200, 168, 120, 0.28);
  }
  .zy-exp-header {
    border-bottom: 1px solid var(--border);
    padding-bottom: 18px;
    margin-bottom: 24px;
  }
  .zy-style-editorial .zy-exp-header {
    border-bottom-style: double;
    border-bottom-width: 3px;
  }
  .zy-exp-kicker {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    font-size: 12px;
    color: var(--accent);
    letter-spacing: 0.12em;
    text-transform: uppercase;
    font-weight: 600;
  }
  .zy-exp-kicker-dot { opacity: 0.45; }
  .zy-exp-title {
    margin: 10px 0 4px;
    font-size: 23px;
    line-height: 1.42;
    font-weight: 600;
    letter-spacing: 0.02em;
  }
  .zy-exp-sub {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    margin-top: 8px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11.5px;
    color: var(--muted);
    letter-spacing: 0.04em;
  }
  .zy-exp-entry {
    margin-bottom: 22px;
  }
  .zy-exp-entry:last-child { margin-bottom: 0; }
  .zy-exp-entry.is-user {
    background: var(--user-bg);
    border-left: 2.5px solid var(--accent);
    border-radius: 6px;
    padding: 16px 20px;
  }
  .zy-exp-entry-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    font-size: 12px;
    color: var(--muted);
    letter-spacing: 0.04em;
  }
  .zy-exp-speaker { font-weight: 600; color: var(--text); }
  q { quotes: none; }
  q::before, q::after { content: none !important; }
  .zy-exp-render {
    font-size: ${readPrefs.fontSize}px;
    line-height: ${readPrefs.lineHeight};
    letter-spacing: ${readPrefs.letterSpacing}em;
    overflow-wrap: break-word;
    word-break: break-word;
  }
  .zy-exp-render p.zy-prose-p {
    margin: 0 0 ${readPrefs.paragraphGap}em !important;
    line-height: ${readPrefs.lineHeight} !important;
    letter-spacing: ${readPrefs.letterSpacing}em !important;
    text-align: ${readPrefs.justify ? 'justify' : 'left'} !important;
    text-justify: inter-ideograph;
  }
  .zy-exp-entry.is-char .zy-exp-render p.zy-prose-p {
    text-indent: ${readPrefs.firstLineIndent ? '2em' : '0'} !important;
  }
  .zy-exp-render p.zy-prose-p:last-child { margin-bottom: 0 !important; }
  .zy-exp-render img { max-width: 100%; height: auto; border-radius: 8px; }
  .zy-exp-iframe {
    display: block;
    width: 100%;
    border: none;
    border-radius: 8px;
    background: transparent;
    margin: 8px 0 14px;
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
    margin-top: 26px;
    padding-top: 18px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .zy-exp-note {
    font-size: 13.5px;
    color: var(--text);
    background: var(--pill-bg);
    border-left: 2px solid var(--accent);
    padding: 10px 14px;
    border-radius: 6px;
    line-height: 1.7;
  }
  .zy-exp-pills {
    display: flex;
    flex-wrap: wrap;
    gap: 7px;
  }
  .zy-pill {
    display: inline-block;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 11px;
    color: var(--muted);
    background: var(--pill-bg);
    border: 1px solid var(--pill-border);
    border-radius: 999px;
    padding: 3px 10px;
    letter-spacing: 0.03em;
  }
  .zy-pill.is-tag {
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    color: var(--accent);
  }
  .zy-exp-colophon {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-top: 6px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 10.5px;
    letter-spacing: 0.16em;
    color: var(--muted);
    opacity: 0.72;
  }
  ${maskCss}
  @media (max-width: 600px) {
    body { padding: 16px 10px 44px; }
    .zy-exp-card { padding: 26px 20px 24px; }
  }
</style>
</head>
<body>
  <main class="zy-exp-wrap">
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

export function exportBookmarkHtml(bookmark, { hideReasoning = null, maskOptions = null, exportOptions = null } = {}) {
    const settings = getSettings();
    const expPrefs = resolveExportPrefs(exportOptions);
    const isMasked = Boolean(maskOptions?.enabled) || !expPrefs.showCharHeader;
    const fileLabel = isMasked
        ? `折页分享_${Date.now().toString().slice(-6)}`
        : (bookmark.title || `${bookmark.chat?.characterName || '收藏'}_楼层${bookmark.primary?.mesId ?? 0}_Roll${(bookmark.primary?.swipeId ?? 0) + 1}`);
    const docTitle = isMasked ? '折页 · 聊天摘录' : fileLabel;

    const html = buildStandaloneHtml([bookmark], {
        title: docTitle,
        hideReasoning: hideReasoning === null ? settings.hideReasoningDefault : hideReasoning,
        maskOptions,
        exportOptions: expPrefs,
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    triggerDownload(blob, `${safeFilename(fileLabel)}.html`);
}

export function exportCollectionHtml(bookmarks, { maskOptions = null, exportOptions = null } = {}) {
    const settings = getSettings();
    const expPrefs = resolveExportPrefs(exportOptions);
    const suffix = maskOptions?.enabled ? '_已打码' : '';
    const html = buildStandaloneHtml(bookmarks, {
        title: `折页合集_${bookmarks.length}条`,
        hideReasoning: settings.hideReasoningDefault,
        maskOptions,
        exportOptions: expPrefs,
    });
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    triggerDownload(blob, `折页合集${suffix}_${new Date().toISOString().slice(0, 10)}.html`);
}

// ==================== 2. 高清书签长图 PNG 导出（4 款杂志级版式 + 状态栏真实渲染 + 9 款打码） ====================

function sanitizeCssForForeignObject(cssText) {
    return String(cssText || '')
        .replace(/@import\s+[^;]+;/gi, '')
        .replace(/url\(\s*(['"]?)\s*https?:\/\/[^)]+\)/gi, 'none');
}

function measureVisibleBodyHeight(doc) {
    const b = doc?.body;
    if (!b) return 0;
    let maxBottom = 0;
    const kids = b.children || [];
    for (let i = 0; i < kids.length; i++) {
        const el = kids[i];
        const tag = el.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') continue;
        const cs = doc.defaultView?.getComputedStyle?.(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) continue;
        const r = el.getBoundingClientRect();
        const mb = cs ? (parseFloat(cs.marginBottom) || 0) : 0;
        if (r.height > 0 && (r.bottom + mb) > maxBottom) {
            maxBottom = r.bottom + mb;
        }
    }
    const bStyle = doc.defaultView?.getComputedStyle?.(b);
    const padB = bStyle ? (parseFloat(bStyle.paddingBottom) || 0) : 0;
    const h = maxBottom > 8
        ? Math.ceil(maxBottom + padB + 4)
        : Math.ceil(b.scrollHeight || b.offsetHeight || 0);
    return Math.min(2400, Math.max(0, h));
}

function inlineSafeImagesForSvg(liveRoot, cloneRoot) {
    const liveImgs = Array.from(liveRoot.querySelectorAll('img'));
    const cloneImgs = Array.from(cloneRoot.querySelectorAll('img'));
    cloneImgs.forEach((cImg, idx) => {
        const src = cImg.getAttribute('src') || '';
        if (!src || src.startsWith('data:')) return;
        const lImg = liveImgs[idx];
        if (lImg && lImg.complete && lImg.naturalWidth > 0) {
            try {
                const c = document.createElement('canvas');
                c.width = Math.min(1200, lImg.naturalWidth);
                c.height = Math.min(1200, lImg.naturalHeight);
                const cctx = c.getContext('2d');
                cctx.drawImage(lImg, 0, 0, c.width, c.height);
                cImg.setAttribute('src', c.toDataURL('image/png'));
                return;
            } catch (_) {}
        }
        cImg.removeAttribute('src');
        cImg.style.display = 'none';
    });
}

function hasVisiblePaintedPixels(canvas) {
    try {
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        if (w <= 0 || h <= 0) return false;
        ctx.getImageData(0, 0, 1, 1);
        const stepY = Math.max(1, Math.floor(h / 24));
        const stepX = Math.max(1, Math.floor(w / 24));
        const data = ctx.getImageData(0, 0, w, h).data;
        for (let y = 0; y < h; y += stepY) {
            for (let x = 0; x < w; x += stepX) {
                if (data[(y * w + x) * 4 + 3] > 10) return true;
            }
        }
        return false;
    } catch (_) {
        return false;
    }
}

async function renderXhtmlToCleanCanvas(doc, width, height, { palette, isDark, dpr = 2 }) {
    if (!doc?.body || width <= 0 || height <= 0) return null;

    const cssParts = [
        `html, body { margin: 0; padding: 0; width: ${width}px; background: transparent; color: ${palette.text}; color-scheme: ${isDark ? 'dark' : 'light'}; overflow: hidden; }`,
    ];
    for (const stEl of Array.from(doc.querySelectorAll('style'))) {
        if (stEl.textContent?.trim()) {
            cssParts.push(sanitizeCssForForeignObject(stEl.textContent));
        }
    }
    try {
        for (const sheet of Array.from(doc.styleSheets || [])) {
            if (sheet.ownerNode?.tagName?.toLowerCase() === 'style') continue;
            try {
                const rules = Array.from(sheet.cssRules || []).map((r) => r.cssText).join('\n');
                if (rules) cssParts.push(sanitizeCssForForeignObject(rules));
            } catch (_) {}
        }
    } catch (_) {}

    const bodyClone = doc.body.cloneNode(true);
    bodyClone.querySelectorAll('script, noscript, iframe, object, embed, link').forEach((n) => n.remove());
    bodyClone.querySelectorAll('*').forEach((el) => {
        for (const attr of Array.from(el.attributes)) {
            if (attr.name.toLowerCase().startsWith('on')) {
                el.removeAttribute(attr.name);
            }
        }
    });
    inlineSafeImagesForSvg(doc.body, bodyClone);

    const xhtmlDoc = document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'html', null);
    const xHtml = xhtmlDoc.documentElement;
    xHtml.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    const xHead = xhtmlDoc.createElementNS('http://www.w3.org/1999/xhtml', 'head');
    const xStyle = xhtmlDoc.createElementNS('http://www.w3.org/1999/xhtml', 'style');
    xStyle.textContent = cssParts.join('\n');
    xHead.appendChild(xStyle);
    xHtml.appendChild(xHead);

    const importedBody = xhtmlDoc.importNode(bodyClone, true);
    importedBody.style.margin = '0';
    importedBody.style.background = 'transparent';
    importedBody.style.width = `${width}px`;
    xHtml.appendChild(importedBody);

    const serializedXhtml = new XMLSerializer().serializeToString(xHtml);
    const svgString = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="100%" height="100%">${serializedXhtml}</foreignObject></svg>`;

    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`;
    const img = await new Promise((resolve) => {
        const image = new Image();
        const timer = setTimeout(() => resolve(null), 3500);
        image.onload = () => {
            clearTimeout(timer);
            resolve(image);
        };
        image.onerror = () => {
            clearTimeout(timer);
            resolve(null);
        };
        image.src = dataUrl;
    });

    if (!img) return null;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = Math.round(width * dpr);
    outCanvas.height = Math.round(height * dpr);
    const octx = outCanvas.getContext('2d');
    octx.scale(dpr, dpr);
    octx.drawImage(img, 0, 0, width, height);

    if (!hasVisiblePaintedPixels(outCanvas)) {
        return null;
    }
    return { canvas: outCanvas, width, height };
}

async function rasterizeFrontendSrcdoc(rawSrcdoc, targetWidth, { palette, isDark, dpr = 2, compiled, maskConfig, fallbackHeight = 0 }) {
    let docStr = String(rawSrcdoc || '').trim();
    if (!docStr) return null;

    if (!/<html[\s>]/i.test(docStr) && !/^<!doctype/i.test(docStr)) {
        docStr = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body>${docStr}</body></html>`;
    }

    const themeInject = `<style data-zy-base="1">html,body{margin:0;padding:0;background:transparent;color:${palette.text};color-scheme:${isDark ? 'dark' : 'light'};}</style>`;
    if (/<head[\s>][^>]*>/i.test(docStr)) {
        docStr = docStr.replace(/<head[\s>][^>]*>/i, (m) => `${m}${themeInject}`);
    } else if (/<html[\s>][^>]*>/i.test(docStr)) {
        docStr = docStr.replace(/<html[\s>][^>]*>/i, (m) => `${m}<head>${themeInject}</head>`);
    } else {
        docStr = themeInject + docStr;
    }

    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    iframe.style.cssText = `position:fixed;left:-12000px;top:0;width:${targetWidth}px;height:${fallbackHeight > 30 ? fallbackHeight : 240}px;border:0;opacity:0;pointer-events:none;`;
    document.body.appendChild(iframe);

    try {
        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            iframe.onload = () => setTimeout(finish, 220);
            iframe.onerror = finish;
            setTimeout(finish, 1800);
            iframe.srcdoc = docStr;
        });

        const doc = iframe.contentDocument;
        if (!doc?.body) return null;

        if (compiled?.active) {
            maskDomTextNodes(doc.body, compiled, maskConfig);
            const maskStyle = doc.createElement('style');
            maskStyle.textContent = getMaskCssRules(isDark);
            (doc.head || doc.documentElement).appendChild(maskStyle);
        }

        let measuredH = measureVisibleBodyHeight(doc);
        if (measuredH < 24 && fallbackHeight > 24) measuredH = fallbackHeight;
        if (measuredH < 20) return null;

        iframe.style.height = `${measuredH}px`;
        await new Promise((r) => setTimeout(r, 40));
        const finalH = Math.max(measuredH, measureVisibleBodyHeight(doc));

        const rendered = await renderXhtmlToCleanCanvas(doc, targetWidth, finalH, { palette, isDark, dpr });
        if (rendered) return rendered;

        const fallbackText = (doc.body.innerText || '').trim();
        return fallbackText ? { fallbackText } : null;
    } catch (_) {
        return null;
    } finally {
        iframe.remove();
    }
}

async function rasterizeInlineRegexHtml(fragmentHtml, extractedStyles, targetWidth, { palette, isDark, dpr = 2, compiled, maskConfig }) {
    const fullDoc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  html, body {
    margin: 0;
    padding: 0;
    background: transparent;
    color: ${palette.text};
    font-family: "Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif;
    font-size: 16px;
    line-height: 1.75;
    overflow-wrap: break-word;
    word-break: break-word;
  }
  * { box-sizing: border-box; }
  q { quotes: none; }
  q::before, q::after { content: none !important; }
  img { max-width: 100%; height: auto; border-radius: 8px; }
  ${extractedStyles || ''}
</style>
</head>
<body>${fragmentHtml}</body>
</html>`;
    return await rasterizeFrontendSrcdoc(fullDoc, targetWidth, { palette, isDark, dpr, compiled, maskConfig });
}

function isOwnCustomStyledElement(el, extractedStyles) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'table' || tag === 'details' || tag === 'svg' || tag === 'figure') return true;
    if (el.hasAttribute('style')) return true;
    const cls = typeof el.className === 'string' ? el.className.trim() : '';
    if (cls && extractedStyles) {
        const tokens = cls.split(/\s+/).filter(Boolean);
        if (tokens.some((c) => extractedStyles.includes(`.${c}`))) return true;
    }
    return false;
}

function extractCleanTextFromNode(node) {
    const html = node.nodeType === Node.TEXT_NODE ? escapeHtml(node.nodeValue || '') : (node.innerHTML || node.textContent || '');
    return html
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
}

function parseEntryIntoVisualSegments(entry, hideReasoning) {
    const upgraded = resolveEntryRenderable(entry);
    const tpl = document.createElement('template');
    tpl.innerHTML = upgraded.html;

    if (hideReasoning) {
        tpl.content.querySelectorAll('.mes_reasoning, .reasoning_block, details.reasoning').forEach((n) => n.remove());
    }

    const segments = [];
    const extractedStyles = upgraded.styles || '';

    const pushProse = (text) => {
        let t = String(text || '').trim();
        if (hideReasoning) t = stripReasoningFromText(t);
        if (!t) return;
        const prev = segments[segments.length - 1];
        if (prev && prev.kind === 'prose') {
            prev.text += '\n\n' + t;
        } else {
            segments.push({ kind: 'prose', text: t });
        }
    };

    const walkNodes = (parentNode) => {
        for (const node of Array.from(parentNode.childNodes)) {
            if (node.nodeType === Node.TEXT_NODE) {
                const txt = (node.nodeValue || '').trim();
                if (txt) pushProse(txt);
                continue;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            const el = /** @type {HTMLElement} */ (node);
            const tag = el.tagName.toLowerCase();

            if (tag === 'style' || tag === 'script') continue;

            if (el.classList?.contains('zheye-iframe-slot')) {
                const idx = Number(el.getAttribute('data-iframe-idx'));
                const info = upgraded.iframes[idx];
                if (info?.srcdoc) {
                    segments.push({ kind: 'iframe', srcdoc: info.srcdoc, height: info.height || 0 });
                }
                continue;
            }

            const ownStyled = isOwnCustomStyledElement(el, extractedStyles);
            const hasNestedSlot = Boolean(el.querySelector('.zheye-iframe-slot'));
            if (hasNestedSlot && !ownStyled) {
                walkNodes(el);
                continue;
            }

            // 自身带有 style / 样式类 / 表格 / SVG 的元素作为独立正则卡片栅格化（如名录卡）
            if (ownStyled) {
                const fallbackText = extractCleanTextFromNode(el);
                segments.push({
                    kind: 'regexHtml',
                    html: el.outerHTML,
                    styles: extractedStyles,
                    fallbackText,
                });
                continue;
            }

            // 任意无自身样式的外层语义容器（如 <content> / <div> / <section>），若内部含子块元素则递归拆解
            const hasBlockChildren = Boolean(el.querySelector('p, div, section, article, table, details, svg, blockquote, ul, ol, .zheye-iframe-slot'));
            if (tag !== 'p' && tag !== 'blockquote' && hasBlockChildren) {
                walkNodes(el);
                continue;
            }

            // 跳过空标记或时间锚点辅助标签
            if (tag === 'bbs_start' || tag === 'bbs_end') continue;

            const txt = extractCleanTextFromNode(el);
            if (txt) pushProse(txt);
            continue;

            const txt = extractCleanTextFromNode(el);
            if (txt) pushProse(txt);
        }
    };

    walkNodes(tpl.content);

    if (segments.length === 0) {
        let raw = entry.rawText || '';
        if (hideReasoning) raw = stripReasoningFromText(raw);
        raw = raw.replace(/```(?:html)?\s*[\s\S]*?(?:<!doctype\s+html|<html|<style)[\s\S]*?```/gi, '').trim();
        if (raw) pushProse(raw);
    }

    return segments;
}

/**
 * 测量段落折行总高度（空行作为精炼段间距 16px，而非整行空洞）
 */
function measureProseLinesHeight(lines, lineH, blankH = 16) {
    let total = 0;
    for (let i = 0; i < lines.length; i++) {
        total += lines[i].length === 0 ? blankH : lineH;
    }
    return total;
}

/**
 * 在画布上铺一层极轻的打印艺术纸纹理（低透明随机细点，不发灰、有实体纸本高级感）
 */
function createSubtlePaperGrainPattern(ctx, isWarm = true) {
    const tile = document.createElement('canvas');
    tile.width = 96;
    tile.height = 96;
    const tctx = tile.getContext('2d');
    const img = tctx.createImageData(96, 96);
    const data = img.data;
    let seed = 42197;
    const nextRand = () => {
        seed = (seed * 1664525 + 1013904223) & 0xffffffff;
        return (seed >>> 0) / 4294967296;
    };
    for (let i = 0; i < data.length; i += 4) {
        const r = nextRand();
        if (r > 0.78) {
            data[i] = isWarm ? 132 : 110;
            data[i + 1] = isWarm ? 118 : 110;
            data[i + 2] = isWarm ? 98 : 115;
            data[i + 3] = Math.round((r - 0.78) * 52);
        } else if (r < 0.08) {
            data[i] = 255;
            data[i + 1] = 253;
            data[i + 2] = 248;
            data[i + 3] = 18;
        }
    }
    tctx.putImageData(img, 0, 0);
    return ctx.createPattern(tile, 'repeat');
}

function layoutPillsRows(ctx, pills, maxWidth, font) {
    ctx.save();
    ctx.font = font;
    const rows = [];
    let curRow = [];
    let curX = 0;
    const gap = 8;
    for (const pill of pills) {
        const w = Math.ceil(ctx.measureText(pill.text).width) + 22;
        if (curX + w > maxWidth && curRow.length > 0) {
            rows.push(curRow);
            curRow = [];
            curX = 0;
        }
        curRow.push({ ...pill, x: curX, w });
        curX += w + gap;
    }
    if (curRow.length > 0) rows.push(curRow);
    ctx.restore();
    return rows;
}

/**
 * 构建 2x 高清书签长图 Canvas（既用于直接下载 PNG，也用于导出前实时预览）
 */
export async function renderBookmarkPngCanvas(bookmark, { hideReasoning = true, maskOptions = null, exportOptions = null } = {}) {
    const expPrefs = resolveExportPrefs(exportOptions);
    const readPrefs = resolveReadingPrefs();
    const styleObj = getExportCardStyle(expPrefs.cardStyle);
    const palette = styleObj.palette;
    const isDark = styleObj.isDark;
    const { config: maskConfig, compiled } = resolveMaskForBookmark(bookmark, maskOptions);

    const width = 820;
    const outerPad = styleObj.outerPad;
    const cardPadX = styleObj.cardPadX;
    const cardPadY = styleObj.cardPadY;
    const cardW = width - outerPad * 2;
    const contentW = cardW - cardPadX * 2;
    const rasterDpr = 2;

    const serifFont = '"Noto Serif SC", "Source Han Serif SC", "Songti SC", Georgia, serif';
    const proseFont = getReadingFontStack(readPrefs.fontFamily);
    const sansFont = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif';
    const monoFont = 'ui-monospace, SFMono-Regular, Menlo, monospace';

    // 将用户阅读排版设置换算为 820px 精装画布的黄金阅读比例
    const proseFontSize = readPrefs.fontSize <= 15 ? 16.5 : readPrefs.fontSize >= 17 ? 19.5 : 18;
    const proseLineH = Math.round(proseFontSize * (Number(readPrefs.lineHeight) || 1.95));
    const proseBlankH = Math.round(proseFontSize * (Number(readPrefs.paragraphGap) || 1.0) * 0.92);
    const proseIndentPx = readPrefs.firstLineIndent ? Math.round(proseFontSize * 2) : 0;

    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');

    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];

    const blocks = [];
    let y = outerPad + cardPadY;

    // ---------- 1. 顶部刊头 / 眉栏（严格按用户勾选显示） ----------
    const kindLabel = bookmark.kind === 'pair' ? '番外双层' : bookmark.kind === 'range' ? `切片 · ${entries.length}层` : '摘录';
    const hasKicker = Boolean(expPrefs.showCharHeader);
    const hasTitle = Boolean(expPrefs.showTitle && bookmark.title);
    const subParts = [];
    if (expPrefs.showFloor) {
        subParts.push(`#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}`);
    }
    if (expPrefs.showTime) {
        subParts.push(formatDate(bookmark.createdAt));
    }
    const hasSub = subParts.length > 0;
    const hasAnyHeader = hasKicker || hasTitle || hasSub;

    if (styleObj.id === 'editorial') {
        // 瑞士刊页顶部极细双线眉标
        blocks.push({ type: 'editorialTopRule', y });
        y += 22;
    }

    if (hasKicker) {
        const kickerText = `${bookmark.chat?.characterName || '角色'}   ·   ${kindLabel}`;
        const kickerLines = wrapMaskedCanvasText(mctx, kickerText, contentW, compiled, {
            font: `600 13px ${sansFont}`,
            sansFont,
            fontSize: 13,
            maskConfig,
        });
        blocks.push({ type: 'kicker', y, lines: kickerLines });
        y += Math.max(1, kickerLines.length) * 22 + (hasTitle ? 10 : 6);
    }

    if (hasTitle) {
        const titleLines = wrapMaskedCanvasText(mctx, bookmark.title, contentW, compiled, {
            font: `600 26px ${serifFont}`,
            sansFont,
            fontSize: 26,
            maskConfig,
        });
        blocks.push({ type: 'title', y, lines: titleLines });
        y += titleLines.length * 38 + 8;
    }

    if (hasSub) {
        blocks.push({ type: 'sub', y, text: subParts.join('    /    ') });
        y += 24;
    }

    if (hasAnyHeader) {
        y += 6;
        blocks.push({ type: 'headerDivider', y });
        y += 28;
    }

    // ---------- 2. 角色区分图例（若开启打码且为双色样式） ----------
    const styleMeta = getStyleMeta(maskConfig.style);
    if (compiled.active && maskConfig.showLegend && styleMeta.hasColorLegend) {
        blocks.push({ type: 'legend', y });
        y += 50;
    }

    // ---------- 3. 正文与状态栏/正则卡片排布 ----------
    let openingQuoteDrawn = false;

    for (let eIdx = 0; eIdx < entries.length; eIdx++) {
        const entry = entries[eIdx];
        const rollSuffix = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0)
            ? ` · Roll ${entry.swipeId + 1}`
            : '';

        const showEntrySpeaker = expPrefs.showCharHeader && (entries.length > 1 || entry.isUser);
        const showEntryFloor = expPrefs.showFloor;
        const speakerBits = [];
        if (showEntrySpeaker) speakerBits.push(entry.name || (entry.isUser ? '你' : '角色'));
        if (showEntryFloor) speakerBits.push(`#${entry.mesId}${rollSuffix}`);
        const speakerRaw = speakerBits.join('   ');
        const speakerLines = speakerRaw
            ? wrapMaskedCanvasText(mctx, speakerRaw, contentW - 36, compiled, {
                font: `600 12.5px ${sansFont}`,
                sansFont,
                fontSize: 12.5,
                maskConfig,
            })
            : [];

        const segments = parseEntryIntoVisualSegments(entry, hideReasoning);

        if (entry.isUser) {
            const innerW = contentW - 44;
            const userText = segments
                .map((s) => (s.kind === 'prose' ? s.text : (s.fallbackText || '')))
                .filter(Boolean)
                .join('\n\n');
            const uLines = wrapMaskedCanvasText(mctx, userText, innerW, compiled, {
                font: `400 16.5px ${serifFont}`,
                sansFont,
                fontSize: 16.5,
                maskConfig,
            });
            const textH = Math.max(28, measureProseLinesHeight(uLines, 30, 14));
            const headSpace = speakerLines.length > 0 ? 30 : 0;
            const boxH = 18 + headSpace + textH + 18;
            blocks.push({ type: 'userBox', y, h: boxH, speakerLines, lines: uLines, headSpace });
            y += boxH + 26;
        } else {
            if (speakerLines.length > 0) {
                blocks.push({ type: 'speaker', y, lines: speakerLines });
                y += 28;
            }

            for (const seg of segments) {
                if (seg.kind === 'iframe') {
                    const res = await rasterizeFrontendSrcdoc(seg.srcdoc, contentW, {
                        palette,
                        isDark,
                        dpr: rasterDpr,
                        compiled,
                        maskConfig,
                        fallbackHeight: seg.height,
                    });
                    if (res?.canvas) {
                        blocks.push({ type: 'widgetCanvas', y, canvas: res.canvas, w: res.width, h: res.height });
                        y += res.height + 20;
                    } else if (res?.fallbackText) {
                        const fLines = wrapMaskedCanvasText(mctx, res.fallbackText, contentW - 28, compiled, {
                            font: `400 13.5px ${sansFont}`,
                            sansFont,
                            fontSize: 13.5,
                            maskConfig,
                        });
                        const fH = Math.max(24, measureProseLinesHeight(fLines, 23, 10)) + 22;
                        blocks.push({ type: 'noteBox', y, h: fH, lines: fLines });
                        y += fH + 16;
                    }
                } else if (seg.kind === 'regexHtml') {
                    const res = await rasterizeInlineRegexHtml(seg.html, seg.styles, contentW, {
                        palette,
                        isDark,
                        dpr: rasterDpr,
                        compiled,
                        maskConfig,
                    });
                    if (res?.canvas) {
                        blocks.push({ type: 'widgetCanvas', y, canvas: res.canvas, w: res.width, h: res.height });
                        y += res.height + 20;
                    } else if (seg.fallbackText) {
                        const cLines = wrapMaskedCanvasText(mctx, seg.fallbackText, contentW, compiled, {
                            font: `400 ${proseFontSize}px ${proseFont}`,
                            sansFont,
                            fontSize: proseFontSize,
                            maskConfig,
                            firstLineIndentPx: proseIndentPx,
                            stripLeadingSpaces: true,
                            addParaGap: true,
                        });
                        blocks.push({ type: 'prose', y, lines: cLines, drawQuote: false });
                        y += Math.max(proseLineH, measureProseLinesHeight(cLines, proseLineH, proseBlankH)) + 16;
                    }
                } else if (seg.kind === 'prose') {
                    const cLines = wrapMaskedCanvasText(mctx, seg.text, contentW, compiled, {
                        font: `400 ${proseFontSize}px ${proseFont}`,
                        sansFont,
                        fontSize: proseFontSize,
                        maskConfig,
                        firstLineIndentPx: proseIndentPx,
                        stripLeadingSpaces: true,
                        addParaGap: true,
                    });
                    const shouldQuote = !openingQuoteDrawn && (styleObj.id === 'editorial' || styleObj.id === 'noir');
                    if (shouldQuote) openingQuoteDrawn = true;
                    blocks.push({ type: 'prose', y, lines: cLines, drawQuote: shouldQuote });
                    y += Math.max(proseLineH, measureProseLinesHeight(cLines, proseLineH, proseBlankH)) + 16;
                }
            }
            if (eIdx < entries.length - 1) {
                y += 10;
            }
        }
    }

    // ---------- 4. 底部版权页 / 配方与批注（严格按用户开关） ----------
    const recipe = bookmark.recipe || {};
    const showNote = Boolean(expPrefs.showNote && recipe.note);
    const metaRows = [];
    if (expPrefs.showModel && recipe.model) metaRows.push({ k: 'MODEL', v: recipe.model });
    if (expPrefs.showPreset && recipe.preset) metaRows.push({ k: 'PRESET', v: recipe.preset });
    const tagPills = (expPrefs.showTags && Array.isArray(recipe.styleTags) && recipe.styleTags.length > 0)
        ? recipe.styleTags.map((t) => ({ text: `# ${t}`, isTag: true }))
        : [];
    const showWatermark = Boolean(expPrefs.showWatermark);
    const hasAnyFooter = showNote || metaRows.length > 0 || tagPills.length > 0 || showWatermark;

    if (hasAnyFooter) {
        y += 14;
        blocks.push({ type: 'footerDivider', y });
        y += 24;
    }

    if (showNote) {
        const nLines = wrapMaskedCanvasText(mctx, recipe.note, contentW - 32, compiled, {
            font: `400 14.5px ${sansFont}`,
            sansFont,
            fontSize: 14.5,
            maskConfig,
        });
        const nH = Math.max(24, measureProseLinesHeight(nLines, 24, 10)) + 24;
        blocks.push({ type: 'noteBox', y, h: nH, lines: nLines });
        y += nH + 16;
    }

    if (metaRows.length > 0) {
        const wrappedPairs = metaRows.map((row) => ({
            k: row.k,
            lines: wrapMaskedCanvasText(mctx, row.v, contentW - 76, compiled, {
                font: `400 13.5px ${sansFont}`,
                sansFont,
                fontSize: 13.5,
                maskConfig,
            }),
        }));
        blocks.push({ type: 'colophonMeta', y, pairs: wrappedPairs });
        for (const pair of wrappedPairs) {
            y += Math.max(1, pair.lines.length) * 22 + 6;
        }
        y += 6;
    }

    if (tagPills.length > 0) {
        const pillRows = layoutPillsRows(mctx, tagPills, contentW, `500 12px ${sansFont}`);
        blocks.push({ type: 'tagPills', y, rows: pillRows });
        y += pillRows.length * 32 + 6;
    }

    if (showWatermark) {
        y += 6;
        blocks.push({ type: 'colophonBrand', y });
        y += 26;
    }

    // ---------- 5. 最终 2x 画布合成 ----------
    const totalHeight = Math.min(14000, y + cardPadY + outerPad);
    const dpr = totalHeight > 6500 ? 1.5 : 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(totalHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);

    // 外衬底色
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, totalHeight);

    const grainPattern = styleObj.grain ? createSubtlePaperGrainPattern(ctx, styleObj.id === 'letter') : null;
    if (grainPattern) {
        ctx.fillStyle = grainPattern;
        ctx.fillRect(0, 0, width, totalHeight);
    }

    // 暗夜影册顶部柔和氛围晕光（零 blur filter，纯径向渐变）
    if (styleObj.id === 'noir') {
        const glow = ctx.createRadialGradient(width * 0.5, 0, 20, width * 0.5, 0, width * 0.85);
        glow.addColorStop(0, 'rgba(200, 168, 120, 0.08)');
        glow.addColorStop(1, 'rgba(200, 168, 120, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, width, Math.min(totalHeight, 480));
    }

    // 主书页卡片 + 柔和环境投影
    const cardH = totalHeight - outerPad * 2;
    ctx.save();
    ctx.shadowColor = palette.shadow;
    ctx.shadowBlur = styleObj.id === 'gallery' ? 36 : 26;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = styleObj.id === 'gallery' ? 14 : 10;
    roundRectPath(ctx, outerPad, outerPad, cardW, cardH, styleObj.radius);
    ctx.fillStyle = palette.card;
    ctx.fill();
    ctx.restore();

    // 卡片边框与风格化精装细节
    roundRectPath(ctx, outerPad, outerPad, cardW, cardH, styleObj.radius);
    ctx.strokeStyle = styleObj.id === 'noir' ? 'rgba(200, 168, 120, 0.28)' : palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    if (grainPattern) {
        ctx.save();
        roundRectPath(ctx, outerPad, outerPad, cardW, cardH, styleObj.radius);
        ctx.clip();
        ctx.fillStyle = grainPattern;
        ctx.fillRect(outerPad, outerPad, cardW, cardH);
        ctx.restore();
    }

    // 笺纸：典雅回字内框 + 四角细刻线
    if (styleObj.id === 'letter') {
        const inset = 13;
        const ix = outerPad + inset;
        const iy = outerPad + inset;
        const iw = cardW - inset * 2;
        const ih = cardH - inset * 2;
        ctx.strokeStyle = palette.border;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(ix, iy, iw, ih);

        // 四角小巧折角刻线
        const tick = 10;
        ctx.strokeStyle = palette.accent;
        ctx.lineWidth = 1.2;
        const corners = [
            [ix, iy, 1, 1],
            [ix + iw, iy, -1, 1],
            [ix, iy + ih, 1, -1],
            [ix + iw, iy + ih, -1, -1],
        ];
        for (const [cx, cy, dx, dy] of corners) {
            ctx.beginPath();
            ctx.moveTo(cx, cy + dy * tick);
            ctx.lineTo(cx, cy);
            ctx.lineTo(cx + dx * tick, cy);
            ctx.stroke();
        }
    }

    // 影册：四角微金角标
    if (styleObj.id === 'noir') {
        const inset = 16;
        const ix = outerPad + inset;
        const iy = outerPad + inset;
        const iw = cardW - inset * 2;
        const ih = cardH - inset * 2;
        const tick = 12;
        ctx.strokeStyle = 'rgba(200, 168, 120, 0.55)';
        ctx.lineWidth = 1;
        for (const [cx, cy, dx, dy] of [
            [ix, iy, 1, 1],
            [ix + iw, iy, -1, 1],
            [ix, iy + ih, 1, -1],
            [ix + iw, iy + ih, -1, -1],
        ]) {
            ctx.beginPath();
            ctx.moveTo(cx, cy + dy * tick);
            ctx.lineTo(cx, cy);
            ctx.lineTo(cx + dx * tick, cy);
            ctx.stroke();
        }
    }

    const startX = outerPad + cardPadX;

    for (const blk of blocks) {
        if (blk.y > totalHeight - 20) break;

        if (blk.type === 'editorialTopRule') {
            ctx.fillStyle = palette.borderStrong;
            ctx.fillRect(startX, blk.y, contentW, 2);
            ctx.fillStyle = palette.border;
            ctx.fillRect(startX, blk.y + 5, contentW, 0.75);
        } else if (blk.type === 'kicker') {
            blk.lines.forEach((segs, i) => {
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 13 + i * 22, {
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
                drawMaskedCanvasLine(ctx, segs, startX, blk.y + 25 + i * 38, {
                    font: `600 26px ${serifFont}`,
                    sansFont,
                    fontSize: 26,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
            });
        } else if (blk.type === 'sub') {
            ctx.font = `400 12px ${monoFont}`;
            ctx.fillStyle = palette.muted;
            ctx.fillText(blk.text, startX, blk.y + 12);
        } else if (blk.type === 'headerDivider') {
            if (styleObj.id === 'editorial') {
                ctx.fillStyle = palette.border;
                ctx.fillRect(startX, blk.y, contentW, 1);
                ctx.fillStyle = palette.accent;
                ctx.fillRect(startX, blk.y, 40, 2);
            } else if (styleObj.id === 'letter') {
                ctx.strokeStyle = palette.border;
                ctx.lineWidth = 0.8;
                ctx.beginPath();
                ctx.moveTo(startX, blk.y);
                ctx.lineTo(startX + contentW, blk.y);
                ctx.stroke();
                ctx.fillStyle = palette.accent;
                ctx.beginPath();
                ctx.arc(startX + contentW / 2, blk.y, 2.2, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.strokeStyle = palette.border;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(startX, blk.y);
                ctx.lineTo(startX + contentW, blk.y);
                ctx.stroke();
            }
        } else if (blk.type === 'footerDivider') {
            ctx.strokeStyle = palette.border;
            ctx.lineWidth = 0.9;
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
        } else if (blk.type === 'widgetCanvas') {
            ctx.drawImage(blk.canvas, startX, blk.y, blk.w, blk.h);
        } else if (blk.type === 'userBox') {
            roundRectPath(ctx, startX, blk.y, contentW, blk.h, 8);
            ctx.fillStyle = palette.userBg;
            ctx.fill();
            ctx.fillStyle = palette.accent;
            ctx.fillRect(startX, blk.y + 12, 2.5, blk.h - 24);

            let cy = blk.y + 18;
            if (blk.speakerLines[0]) {
                drawMaskedCanvasLine(ctx, blk.speakerLines[0], startX + 20, cy + 12, {
                    font: `600 12.5px ${sansFont}`,
                    sansFont,
                    fontSize: 12.5,
                    textColor: palette.muted,
                    isDark,
                    dpr,
                    maskConfig,
                });
                cy += blk.headSpace;
            }

            for (const segs of blk.lines) {
                if (!segs.length) {
                    cy += 14;
                    continue;
                }
                drawMaskedCanvasLine(ctx, segs, startX + 20, cy + 18, {
                    font: `400 16.5px ${serifFont}`,
                    sansFont,
                    fontSize: 16.5,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
                cy += 30;
            }
        } else if (blk.type === 'speaker') {
            if (blk.lines[0]) {
                drawMaskedCanvasLine(ctx, blk.lines[0], startX, blk.y + 13, {
                    font: `600 12.5px ${sansFont}`,
                    sansFont,
                    fontSize: 12.5,
                    textColor: palette.muted,
                    isDark,
                    dpr,
                    maskConfig,
                });
            }
        } else if (blk.type === 'prose') {
            if (blk.drawQuote) {
                ctx.save();
                ctx.font = `700 66px Georgia, "Times New Roman", serif`;
                ctx.fillStyle = palette.quoteGlyph;
                ctx.fillText('“', startX - (proseIndentPx > 0 ? 6 : 24), blk.y + 38);
                ctx.restore();
            }
            let cy = blk.y;
            for (const segs of blk.lines) {
                if (!segs.length) {
                    cy += proseBlankH;
                    continue;
                }
                drawMaskedCanvasLine(ctx, segs, startX, cy + Math.round(proseFontSize * 1.12), {
                    font: `400 ${proseFontSize}px ${proseFont}`,
                    sansFont,
                    fontSize: proseFontSize,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
                cy += proseLineH;
            }
        } else if (blk.type === 'noteBox') {
            roundRectPath(ctx, startX, blk.y, contentW, blk.h, 8);
            ctx.fillStyle = palette.pillBg;
            ctx.fill();
            ctx.fillStyle = palette.accent;
            ctx.fillRect(startX, blk.y + 10, 2, blk.h - 20);
            let cy = blk.y + 12;
            for (const segs of blk.lines) {
                if (!segs.length) {
                    cy += 10;
                    continue;
                }
                drawMaskedCanvasLine(ctx, segs, startX + 16, cy + 16, {
                    font: `400 14.5px ${sansFont}`,
                    sansFont,
                    fontSize: 14.5,
                    textColor: palette.text,
                    isDark,
                    dpr,
                    maskConfig,
                });
                cy += 24;
            }
        } else if (blk.type === 'colophonMeta') {
            let cy = blk.y;
            for (const pair of blk.pairs) {
                ctx.font = `600 11px ${monoFont}`;
                ctx.fillStyle = palette.muted;
                ctx.fillText(pair.k, startX, cy + 14);
                pair.lines.forEach((segs, idx) => {
                    drawMaskedCanvasLine(ctx, segs, startX + 74, cy + 14 + idx * 22, {
                        font: `400 13.5px ${sansFont}`,
                        sansFont,
                        fontSize: 13.5,
                        textColor: palette.text,
                        isDark,
                        dpr,
                        maskConfig,
                    });
                });
                cy += Math.max(1, pair.lines.length) * 22 + 6;
            }
        } else if (blk.type === 'tagPills') {
            let cy = blk.y;
            for (const row of blk.rows) {
                for (const pill of row) {
                    roundRectPath(ctx, startX + pill.x, cy, pill.w, 25, 12.5);
                    ctx.fillStyle = palette.pillBg;
                    ctx.fill();
                    ctx.strokeStyle = palette.pillBorder;
                    ctx.lineWidth = 0.8;
                    ctx.stroke();
                    ctx.font = `500 12px ${sansFont}`;
                    ctx.fillStyle = palette.accent;
                    ctx.fillText(pill.text, startX + pill.x + 11, cy + 16.5);
                }
                cy += 32;
            }
        } else if (blk.type === 'colophonBrand') {
            ctx.font = `500 11px ${monoFont}`;
            ctx.fillStyle = palette.muted;
            ctx.fillText(`折页  ·  ZHEYE`, startX, blk.y + 15);

            if (styleObj.id === 'letter') {
                // 笺纸右下角典雅朱砂小方印「折」
                const sz = 22;
                const sx = startX + contentW - sz;
                const sy = blk.y;
                roundRectPath(ctx, sx, sy, sz, sz, 3);
                ctx.strokeStyle = palette.accent;
                ctx.lineWidth = 1.3;
                ctx.stroke();
                ctx.font = `600 13px ${serifFont}`;
                ctx.fillStyle = palette.accent;
                ctx.fillText('折', sx + 4.5, sy + 15.5);
            } else {
                const rightLabel = styleObj.en;
                ctx.font = `500 10.5px ${monoFont}`;
                const rw = ctx.measureText(rightLabel).width;
                ctx.fillStyle = palette.muted;
                ctx.fillText(rightLabel, startX + contentW - rw, blk.y + 15);
            }
        }
    }

    return { canvas, expPrefs, maskConfig };
}

export async function exportBookmarkPng(bookmark, { hideReasoning = true, maskOptions = null, exportOptions = null } = {}) {
    const { canvas, expPrefs, maskConfig } = await renderBookmarkPngCanvas(bookmark, {
        hideReasoning,
        maskOptions,
        exportOptions,
    });
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('图片生成失败');

    const isMasked = Boolean(maskConfig.enabled) || !expPrefs.showCharHeader;
    const name = isMasked
        ? `折页分享_${Date.now().toString().slice(-6)}`
        : (bookmark.title || `${bookmark.chat?.characterName || '折页'}_${bookmark.primary?.mesId ?? 0}_R${(bookmark.primary?.swipeId ?? 0) + 1}`);
    triggerDownload(blob, `${safeFilename(name)}.png`);
}

// ==================== 3. Markdown 导出 ====================

export function exportBookmarkMarkdown(bookmark, { hideReasoning = true, exportOptions = null } = {}) {
    const expPrefs = resolveExportPrefs(exportOptions);
    const entries = Array.isArray(bookmark.entries) && bookmark.entries.length > 0
        ? bookmark.entries
        : [bookmark.primary];
    const recipe = bookmark.recipe || {};
    const lines = [];

    if (expPrefs.showTitle && bookmark.title) {
        lines.push(`# ${bookmark.title}`);
        lines.push('');
    } else if (expPrefs.showCharHeader) {
        lines.push(`# ${bookmark.chat?.characterName || '角色'}${expPrefs.showFloor ? ` · #${bookmark.primary?.mesId ?? 0}` : ''}`);
        lines.push('');
    }

    const meta = [];
    if (expPrefs.showCharHeader) meta.push(`- **角色**：${bookmark.chat?.characterName || '未知'}`);
    if (expPrefs.showFloor) meta.push(`- **位置**：#${bookmark.primary?.mesId ?? 0} · Roll ${(bookmark.primary?.swipeId ?? 0) + 1}`);
    if (expPrefs.showModel && recipe.model) meta.push(`- **模型**：${recipe.model}`);
    if (expPrefs.showPreset && recipe.preset) meta.push(`- **预设**：${recipe.preset}`);
    if (expPrefs.showTags && recipe.styleTags?.length) meta.push(`- **文风**：${recipe.styleTags.map((t) => `#${t}`).join(' ')}`);
    if (expPrefs.showNote && recipe.note) meta.push(`- **批注**：${recipe.note}`);
    if (expPrefs.showTime) meta.push(`- **收藏时间**：${formatDate(bookmark.createdAt)}`);
    if (meta.length) {
        lines.push(...meta, '', '---', '');
    }

    for (const entry of entries) {
        const body = hideReasoning ? stripReasoningFromText(entry.rawText) : entry.rawText;
        const roll = !entry.isUser && (entry.swipeTotal > 1 || entry.swipeId > 0) ? ` (Roll ${entry.swipeId + 1})` : '';
        if (expPrefs.showCharHeader || expPrefs.showFloor) {
            const headBits = [];
            if (expPrefs.showCharHeader) headBits.push(entry.name);
            if (expPrefs.showFloor) headBits.push(`#${entry.mesId}${roll}`);
            lines.push(`### ${headBits.join(' · ')}`, '');
        }
        if (entry.isUser) {
            lines.push(body.split('\n').map((l) => `> ${l}`).join('\n'));
        } else {
            lines.push(body);
        }
        lines.push('');
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const name = !expPrefs.showCharHeader
        ? `折页摘录_${Date.now().toString().slice(-6)}`
        : (bookmark.title || `${bookmark.chat?.characterName || '折页'}_${bookmark.primary?.mesId ?? 0}`);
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

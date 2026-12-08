// A part of the page as Markdown, for a macro's "Copy text" step. Two jobs:
//
// - findSections: the part of the page a name points at. A heading whose text is the name, and
//   everything under it up to the next heading of the same or a higher rank; or, when no heading
//   has the name, a dialog or region labelled with it. Only parts the user can see count, and two
//   of them are refused, never resolved to the first, as a macro's find step does with controls.
// - toMarkdown: that part as the user reads it. Hidden text is left out (display none, a box 1 px
//   wide, a closed <details>), our own UI is left out, and the page's layout decides what is a
//   paragraph: a flex row reads as one line, so a timestamp and its caption stay together.
// - mergeBlocks: joins what a section shows at each position of a scroll, for a list that keeps
//   only the rows near the screen. agent/toolExec.js does the scrolling.
//
// Pure: it reads nodes through the DOM's own properties (nodeType, childNodes, getAttribute) and
// asks the caller everything that needs layout through options.look, options.kids, options.labelOf
// and options.isVisible. agent/toolExec.js passes the live page's answers; tests/pageMarkdown.test.js
// passes hand-built trees and the defaults here.
(function () {
  const globalScopeForPageMarkdown = globalThis;
  const nsForPageMarkdown = globalScopeForPageMarkdown.ABChatAgent || {};

  const LIMITS_FOR_PAGE_MARKDOWN = Object.freeze({
    // A three-hour transcript is about 200,000 characters.
    maxChars: 500000,
    // A native button with a label this short is a control, not text worth keeping.
    buttonLabelChars: 40
  });

  const SKIP_TAGS_FOR_PAGE_MARKDOWN = {
    script: 1, style: 1, noscript: 1, template: 1, svg: 1, canvas: 1, video: 1, audio: 1, iframe: 1,
    frame: 1, object: 1, embed: 1, img: 1, picture: 1, source: 1, track: 1, map: 1, input: 1,
    textarea: 1, select: 1, option: 1, optgroup: 1, datalist: 1, head: 1, meta: 1, link: 1, title: 1, base: 1
  };
  const BLOCK_TAGS_FOR_PAGE_MARKDOWN = {
    address: 1, article: 1, aside: 1, blockquote: 1, body: 1, dd: 1, details: 1, dialog: 1, div: 1,
    dl: 1, dt: 1, fieldset: 1, figcaption: 1, figure: 1, footer: 1, form: 1, h1: 1, h2: 1, h3: 1,
    h4: 1, h5: 1, h6: 1, header: 1, hr: 1, html: 1, legend: 1, li: 1, main: 1, nav: 1, ol: 1, p: 1,
    pre: 1, section: 1, summary: 1, table: 1, tbody: 1, td: 1, tfoot: 1, th: 1, thead: 1, tr: 1, ul: 1,
    caption: 1
  };
  const BLOCK_DISPLAYS_FOR_PAGE_MARKDOWN = {
    block: 1, 'list-item': 1, flex: 1, grid: 1, table: 1, 'flow-root': 1, 'table-row': 1,
    'table-cell': 1, 'table-row-group': 1, 'table-header-group': 1, 'table-footer-group': 1,
    'table-caption': 1
  };
  // Inline boxes that sit apart from their neighbours, so their text is kept apart too.
  const SPACED_DISPLAYS_FOR_PAGE_MARKDOWN = { 'inline-block': 1, 'inline-flex': 1, 'inline-grid': 1, 'inline-table': 1 };
  const WRAPPERS_FOR_PAGE_MARKDOWN = { strong: '**', b: '**', em: '*', i: '*', del: '~~', s: '~~', strike: '~~', code: '`', kbd: '`', samp: '`' };
  const SECTION_TAGS_FOR_PAGE_MARKDOWN = { section: 1, article: 1, aside: 1, nav: 1, main: 1, form: 1, dialog: 1, fieldset: 1 };
  const SECTION_ROLES_FOR_PAGE_MARKDOWN = {
    region: 1, dialog: 1, alertdialog: 1, complementary: 1, navigation: 1, main: 1, form: 1,
    tabpanel: 1, group: 1, article: 1, contentinfo: 1, banner: 1, search: 1
  };
  // A block that already has Markdown structure, which a flex row must not fold into one line.
  const STRUCTURED_BLOCK_RE_FOR_PAGE_MARKDOWN = /^(#{1,6} |[-+*] |\d+[.)] |> |\||```|---$)/;
  const BREAK_FOR_PAGE_MARKDOWN = { lineBreak: true };

  function tagOfForPageMarkdown(nodeForTag) {
    return String((nodeForTag && (nodeForTag.localName || nodeForTag.nodeName)) || '').toLowerCase();
  }

  function attrForPageMarkdown(nodeForAttr, nameForAttr) {
    if (!nodeForAttr || typeof nodeForAttr.getAttribute !== 'function') return null;
    try { return nodeForAttr.getAttribute(nameForAttr); } catch (err) { return null; }
  }

  function normalizeForPageMarkdown(textForNormalize) {
    return String(textForNormalize == null ? '' : textForNormalize)
      .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  // ---- What the caller can answer from the live page, and the defaults tests use ----

  // Display and visibility from the tag and the inline style alone, for trees with no layout.
  function defaultLookForPageMarkdown(elForLook) {
    const tag = tagOfForPageMarkdown(elForLook);
    if (SKIP_TAGS_FOR_PAGE_MARKDOWN[tag]) return { skip: true };
    if (attrForPageMarkdown(elForLook, 'hidden') != null) return { skip: true };
    const parent = elForLook.parentNode;
    if (parent && tagOfForPageMarkdown(parent) === 'details' && attrForPageMarkdown(parent, 'open') == null && tag !== 'summary') {
      return { skip: true };
    }
    const style = String(attrForPageMarkdown(elForLook, 'style') || '').toLowerCase();
    const displayMatch = /(?:^|;)\s*display\s*:\s*([a-z-]+)/.exec(style);
    const display = displayMatch ? displayMatch[1] : (BLOCK_TAGS_FOR_PAGE_MARKDOWN[tag] ? (tag === 'li' ? 'list-item' : 'block') : 'inline');
    if (display === 'none') return { skip: true };
    const column = /flex-direction\s*:\s*column/.test(style);
    const whiteSpace = /white-space\s*:\s*([a-z-]+)/.exec(style);
    const visibility = /visibility\s*:\s*([a-z]+)/.exec(style);
    // Both inherit, as in CSS: left undefined, a child keeps its parent's.
    return {
      skip: false,
      display: display,
      row: (display === 'flex' || display === 'inline-flex') && !column,
      hideText: visibility ? visibility[1] !== 'visible' : undefined,
      keepLines: whiteSpace ? /^(pre|pre-wrap|pre-line|break-spaces)$/.test(whiteSpace[1]) : (tag === 'pre' ? true : undefined)
    };
  }

  function defaultKidsForPageMarkdown(nodeForKids) {
    return nodeForKids && nodeForKids.childNodes ? Array.prototype.slice.call(nodeForKids.childNodes) : [];
  }

  function defaultLabelOfForPageMarkdown(elForLabel) {
    return String(attrForPageMarkdown(elForLabel, 'aria-label') || '');
  }

  function defaultNameMatchesForPageMarkdown(candidateForMatch, wantedForMatch) {
    const candidate = normalizeForPageMarkdown(candidateForMatch);
    return candidate && candidate === normalizeForPageMarkdown(wantedForMatch) ? 'exact' : '';
  }

  function optionsForPageMarkdown(rawOptions) {
    const raw = rawOptions || {};
    return {
      look: typeof raw.look === 'function' ? raw.look : defaultLookForPageMarkdown,
      kids: typeof raw.kids === 'function' ? raw.kids : defaultKidsForPageMarkdown,
      labelOf: typeof raw.labelOf === 'function' ? raw.labelOf : defaultLabelOfForPageMarkdown,
      nameMatches: typeof raw.nameMatches === 'function' ? raw.nameMatches : defaultNameMatchesForPageMarkdown,
      isVisible: typeof raw.isVisible === 'function' ? raw.isVisible : null,
      maxChars: Number.isInteger(raw.maxChars) && raw.maxChars > 0 ? raw.maxChars : LIMITS_FOR_PAGE_MARKDOWN.maxChars
    };
  }

  function lookOfForPageMarkdown(opts, elForLook) {
    let look = null;
    try { look = opts.look(elForLook); } catch (err) { look = null; }
    return look || { skip: false, display: 'inline' };
  }

  // The text of a node and everything in it, our own and hidden parts included. Used only to tell
  // a heading from the section around it, so it need not match what the user sees.
  function rawTextForPageMarkdown(opts, nodeForText, depthForText) {
    if (!nodeForText) return '';
    if (nodeForText.nodeType === 3) return String(nodeForText.nodeValue || '');
    if ((depthForText || 0) > 200) return '';
    if (nodeForText.nodeType !== 1 && nodeForText.nodeType !== 11 && nodeForText.nodeType !== 9) return '';
    let text = '';
    opts.kids(nodeForText).forEach(function (kid) { text += rawTextForPageMarkdown(opts, kid, (depthForText || 0) + 1) + ' '; });
    return text;
  }

  // ---- Escaping ----

  // Text from the page, escaped only where Markdown would read it as markup. Escaping every
  // punctuation mark would fill a raw note with backslashes; these are the marks that change how
  // a line renders.
  function escapeTextForPageMarkdown(textForEscape) {
    let text = String(textForEscape || '');
    if (!text) return '';
    text = text.replace(/\\/g, '\\\\').replace(/\*/g, '\\*').replace(/`/g, '\\`').replace(/~~/g, '\\~\\~');
    // An underscore inside a word never starts emphasis.
    text = text.replace(/_/g, function (match, at, whole) {
      const before = whole.charAt(at - 1);
      const after = whole.charAt(at + 1);
      return /[A-Za-z0-9]/.test(before) && /[A-Za-z0-9]/.test(after) ? '_' : '\\_';
    });
    if (/\]\s*[([:]|!\[/.test(text)) text = text.replace(/[[\]]/g, '\\$&');
    text = text.replace(/<(?=[A-Za-z/!?])/g, '\\<');
    text = text.replace(/&(?=#?[A-Za-z0-9]+;)/g, '\\&');
    // What a line starting with this text would turn into: a heading, a quote, a list.
    const lead = /^(\s*)(.*)$/s.exec(text);
    let body = lead[2];
    if (/^#{1,6}(\s|$)/.test(body) || /^>/.test(body) || /^[-+](\s|$)/.test(body) || /^=+\s*$/.test(body)) body = '\\' + body;
    else body = body.replace(/^(\d+)([.)])(\s|$)/, '$1\\$2$3');
    return lead[1] + body;
  }

  // ---- The walk ----

  function newBufferForPageMarkdown() {
    return { blocks: [], para: [] };
  }

  // Joins the paragraph in progress into one block: spaces collapsed, each line trimmed, line
  // breaks kept.
  function flushForPageMarkdown(bufForFlush, stateForFlush) {
    if (!bufForFlush.para.length) return;
    let text = '';
    bufForFlush.para.forEach(function (piece) { text += piece === BREAK_FOR_PAGE_MARKDOWN ? '\n' : piece; });
    bufForFlush.para = [];
    text = text.split('\n').map(function (line) { return line.replace(/[ \t\u00a0\f\r]+/g, ' ').trim(); }).join('\n');
    text = text.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
    if (!text) return;
    pushBlockForPageMarkdown(bufForFlush, stateForFlush, text);
  }

  // Only blocks of the outermost buffer are counted: a list or a row counts once, when it lands
  // there, not again for each block inside it.
  function pushBlockForPageMarkdown(bufForPush, stateForPush, blockForPush) {
    if (!blockForPush) return;
    bufForPush.blocks.push(blockForPush);
    if (stateForPush && stateForPush.top === bufForPush) {
      stateForPush.chars += blockForPush.length + 2;
      if (stateForPush.chars > stateForPush.maxChars) stateForPush.full = true;
    }
  }

  // The blocks a node makes on its own, with nothing carried over from around it.
  function blocksOfForPageMarkdown(opts, stateForBlocks, nodesForBlocks, ctxForBlocks) {
    const buf = newBufferForPageMarkdown();
    nodesForBlocks.forEach(function (node) { walkForPageMarkdown(opts, stateForBlocks, node, buf, ctxForBlocks); });
    flushForPageMarkdown(buf, null);
    return buf.blocks;
  }

  // A node's content as one line of inline Markdown, for headings, table cells and wrappers.
  function inlineOfForPageMarkdown(opts, stateForInline, nodesForInline, ctxForInline) {
    return blocksOfForPageMarkdown(opts, stateForInline, nodesForInline, ctxForInline)
      .join(' ')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function headingLevelForPageMarkdown(elForLevel) {
    const tag = tagOfForPageMarkdown(elForLevel);
    if (/^h[1-6]$/.test(tag)) return Number(tag.charAt(1));
    if (String(attrForPageMarkdown(elForLevel, 'role') || '').toLowerCase() === 'heading') {
      const level = Number(attrForPageMarkdown(elForLevel, 'aria-level'));
      return Number.isInteger(level) && level >= 1 && level <= 6 ? level : 2;
    }
    return 0;
  }

  function hrefOfForPageMarkdown(elForHref) {
    let href = typeof elForHref.href === 'string' && elForHref.href ? elForHref.href : String(attrForPageMarkdown(elForHref, 'href') || '');
    href = href.trim();
    if (!/^(https?:|mailto:)/i.test(href)) return '';
    return href.replace(/ /g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
  }

  function listForPageMarkdown(opts, stateForList, elForList, ctxForList) {
    const ordered = tagOfForPageMarkdown(elForList) === 'ol';
    const startAttr = Number(attrForPageMarkdown(elForList, 'start'));
    let number = Number.isInteger(startAttr) ? startAttr : 1;
    const lines = [];
    opts.kids(elForList).forEach(function (item) {
      if (stateForList.full) return;
      if (item.nodeType === 3) {
        if (String(item.nodeValue || '').trim()) lines.push('- ' + escapeTextForPageMarkdown(String(item.nodeValue).replace(/\s+/g, ' ').trim()));
        return;
      }
      if (item.nodeType !== 1) return;
      const look = lookOfForPageMarkdown(opts, item);
      if (look.skip) return;
      const blocks = blocksOfForPageMarkdown(opts, stateForList, opts.kids(item), Object.assign({}, ctxForList, {
        hideText: typeof look.hideText === 'boolean' ? look.hideText : ctxForList.hideText === true,
        keepLines: typeof look.keepLines === 'boolean' ? look.keepLines : ctxForList.keepLines === true
      }));
      const text = blocks.join('\n');
      if (!text.trim()) return;
      const marker = ordered ? (number++) + '. ' : '- ';
      const indent = ' '.repeat(marker.length);
      const itemLines = text.split('\n');
      lines.push(marker + itemLines[0]);
      itemLines.slice(1).forEach(function (line) { lines.push(line ? indent + line : ''); });
    });
    return lines.join('\n');
  }

  function preForPageMarkdown(opts, elForPre) {
    const pieces = [];
    const gather = function (node, depth) {
      if (!node || depth > 200) return;
      if (node.nodeType === 3) { pieces.push(String(node.nodeValue || '')); return; }
      if (node.nodeType !== 1) return;
      if (tagOfForPageMarkdown(node) === 'br') { pieces.push('\n'); return; }
      if (node !== elForPre && lookOfForPageMarkdown(opts, node).skip) return;
      opts.kids(node).forEach(function (kid) { gather(kid, depth + 1); });
    };
    gather(elForPre, 0);
    const text = pieces.join('').replace(/^\n+|\s+$/g, '');
    if (!text.trim()) return '';
    let language = '';
    const classes = [String(attrForPageMarkdown(elForPre, 'class') || '')];
    opts.kids(elForPre).forEach(function (kid) { if (tagOfForPageMarkdown(kid) === 'code') classes.push(String(attrForPageMarkdown(kid, 'class') || '')); });
    classes.forEach(function (cls) {
      const match = /(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]+)/.exec(cls);
      if (match && !language) language = match[1];
    });
    let longest = 0;
    (text.match(/`+/g) || []).forEach(function (run) { longest = Math.max(longest, run.length); });
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return fence + language + '\n' + text + '\n' + fence;
  }

  // A table with one line per cell becomes a Markdown table. One whose cells hold paragraphs,
  // lists or other tables is laid out with a table, not tabular, so it reads as ordinary blocks.
  function tableForPageMarkdown(opts, stateForTable, elForTable, ctxForTable) {
    const rows = [];
    let caption = '';
    let complex = false;
    const collectRows = function (node) {
      opts.kids(node).forEach(function (kid) {
        if (kid.nodeType !== 1 || complex) return;
        const tag = tagOfForPageMarkdown(kid);
        if (lookOfForPageMarkdown(opts, kid).skip) return;
        if (tag === 'caption') { caption = inlineOfForPageMarkdown(opts, stateForTable, opts.kids(kid), ctxForTable); return; }
        if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') { collectRows(kid); return; }
        if (tag !== 'tr') return;
        const cells = [];
        opts.kids(kid).forEach(function (cell) {
          const cellTag = tagOfForPageMarkdown(cell);
          if (cell.nodeType !== 1 || (cellTag !== 'td' && cellTag !== 'th')) return;
          if (lookOfForPageMarkdown(opts, cell).skip) return;
          const blocks = blocksOfForPageMarkdown(opts, stateForTable, opts.kids(cell), ctxForTable);
          if (blocks.length > 1 || blocks.some(function (block) { return block.indexOf('\n') !== -1 || STRUCTURED_BLOCK_RE_FOR_PAGE_MARKDOWN.test(block); })) complex = true;
          cells.push(blocks.join(' ').replace(/\|/g, '\\|'));
        });
        if (cells.some(function (cell) { return cell.trim(); })) rows.push(cells);
      });
    };
    collectRows(elForTable);
    if (complex) return null;
    if (!rows.length) return caption || '';
    const width = Math.max.apply(null, rows.map(function (row) { return row.length; }));
    const line = function (row) {
      const padded = row.slice();
      while (padded.length < width) padded.push('');
      return '| ' + padded.join(' | ') + ' |';
    };
    const out = [line(rows[0]), '|' + new Array(width).fill(' --- ').join('|') + '|'];
    rows.slice(1).forEach(function (row) { out.push(line(row)); });
    return (caption ? caption + '\n\n' : '') + out.join('\n');
  }

  // A flex row: each item becomes one piece of a single line, unless an item holds structure of its
  // own (a heading, a list, several paragraphs), when the items stay separate blocks.
  function rowForPageMarkdown(opts, stateForRow, elForRow, bufForRow, ctxForRow) {
    const items = [];
    let simple = true;
    opts.kids(elForRow).forEach(function (kid) {
      if (stateForRow.full) return;
      const blocks = blocksOfForPageMarkdown(opts, stateForRow, [kid], ctxForRow);
      if (!blocks.length) return;
      if (blocks.length > 1 || blocks.some(function (block) { return block.indexOf('\n') !== -1 || STRUCTURED_BLOCK_RE_FOR_PAGE_MARKDOWN.test(block); })) simple = false;
      items.push(blocks);
    });
    flushForPageMarkdown(bufForRow, stateForRow);
    if (simple) {
      const joined = items.map(function (blocks) { return blocks[0]; }).join(' ');
      pushBlockForPageMarkdown(bufForRow, stateForRow, joined);
      return;
    }
    items.forEach(function (blocks) { blocks.forEach(function (block) { pushBlockForPageMarkdown(bufForRow, stateForRow, block); }); });
  }

  function walkForPageMarkdown(opts, state, node, buf, ctx) {
    if (!node || state.full) return;
    if ((ctx.depth || 0) > 400) return;
    if (node.nodeType === 3) {
      if (ctx.hideText) return;
      const raw = String(node.nodeValue || '');
      if (!raw) return;
      if (ctx.keepLines) {
        raw.split('\n').forEach(function (line, index) {
          if (index) buf.para.push(BREAK_FOR_PAGE_MARKDOWN);
          buf.para.push(escapeTextForPageMarkdown(line.replace(/[ \t\f\r]+/g, ' ')));
        });
      } else {
        buf.para.push(escapeTextForPageMarkdown(raw.replace(/\s+/g, ' ')));
      }
      return;
    }
    if (node.nodeType === 11 || node.nodeType === 9) {
      opts.kids(node).forEach(function (kid) { walkForPageMarkdown(opts, state, kid, buf, ctx); });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = tagOfForPageMarkdown(node);
    if (SKIP_TAGS_FOR_PAGE_MARKDOWN[tag]) return;
    const look = lookOfForPageMarkdown(opts, node);
    if (look.skip) return;
    const inner = Object.assign({}, ctx, {
      depth: (ctx.depth || 0) + 1,
      hideText: typeof look.hideText === 'boolean' ? look.hideText : ctx.hideText === true,
      keepLines: typeof look.keepLines === 'boolean' ? look.keepLines : ctx.keepLines === true
    });
    const kids = opts.kids(node);
    const display = String(look.display || 'inline');
    const isBlock = BLOCK_DISPLAYS_FOR_PAGE_MARKDOWN[display] === 1;

    const level = headingLevelForPageMarkdown(node);
    if (level) {
      flushForPageMarkdown(buf, state);
      const text = inlineOfForPageMarkdown(opts, state, kids, inner);
      if (text) pushBlockForPageMarkdown(buf, state, '#'.repeat(level) + ' ' + text);
      return;
    }
    if (tag === 'br') { buf.para.push(BREAK_FOR_PAGE_MARKDOWN); return; }
    if (tag === 'hr') { flushForPageMarkdown(buf, state); pushBlockForPageMarkdown(buf, state, '---'); return; }
    if (tag === 'ul' || tag === 'ol') {
      flushForPageMarkdown(buf, state);
      pushBlockForPageMarkdown(buf, state, listForPageMarkdown(opts, state, node, inner));
      return;
    }
    if (tag === 'pre') {
      flushForPageMarkdown(buf, state);
      pushBlockForPageMarkdown(buf, state, preForPageMarkdown(opts, node));
      return;
    }
    if (tag === 'blockquote') {
      flushForPageMarkdown(buf, state);
      const quoted = blocksOfForPageMarkdown(opts, state, kids, inner).join('\n\n');
      if (quoted) pushBlockForPageMarkdown(buf, state, quoted.split('\n').map(function (line) { return line ? '> ' + line : '>'; }).join('\n'));
      return;
    }
    if (tag === 'table') {
      const table = tableForPageMarkdown(opts, state, node, inner);
      if (table !== null) {
        flushForPageMarkdown(buf, state);
        pushBlockForPageMarkdown(buf, state, table);
        return;
      }
    }
    if (tag === 'button') {
      // Short labels are controls ("Show more", "Reply"); a long one is content someone put in a
      // button, and is kept.
      if (normalizeForPageMarkdown(rawTextForPageMarkdown(opts, node, 0)).length <= LIMITS_FOR_PAGE_MARKDOWN.buttonLabelChars) return;
    }

    const wrapper = WRAPPERS_FOR_PAGE_MARKDOWN[tag] || '';
    const href = tag === 'a' ? hrefOfForPageMarkdown(node) : '';
    if (wrapper || href) {
      const sub = newBufferForPageMarkdown();
      kids.forEach(function (kid) { walkForPageMarkdown(opts, state, kid, sub, inner); });
      if (isBlock) flushForPageMarkdown(buf, state);
      if (sub.blocks.length) {
        // Blocks inside a link or a bold run cannot be wrapped, so they are kept unwrapped.
        flushForPageMarkdown(buf, state);
        sub.blocks.forEach(function (block) { pushBlockForPageMarkdown(buf, state, block); });
        buf.para = sub.para;
      } else {
        let text = '';
        sub.para.forEach(function (piece) { text += piece === BREAK_FOR_PAGE_MARKDOWN ? ' ' : piece; });
        const lead = /^\s*/.exec(text)[0] ? ' ' : '';
        const trail = /\s*$/.exec(text)[0] ? ' ' : '';
        const core = text.replace(/\s+/g, ' ').trim();
        if (core) {
          let wrapped = core;
          if (href) {
            const plain = core.replace(/\\(.)/g, '$1');
            wrapped = plain === href || plain === decodeURIComponentSafe(href) ? href : '[' + core + '](' + href + ')';
          } else if (wrapper === '`') {
            const code = core.replace(/\\(.)/g, '$1');
            const ticks = '`'.repeat(Math.max(1, ((code.match(/`+/g) || []).reduce(function (most, run) { return Math.max(most, run.length); }, 0)) + 1));
            wrapped = ticks + (code.charAt(0) === '`' ? ' ' : '') + code + (code.charAt(code.length - 1) === '`' ? ' ' : '') + ticks;
          } else {
            wrapped = wrapper + core + wrapper;
          }
          buf.para.push(lead + wrapped + trail);
        } else if (text) {
          buf.para.push(' ');
        }
      }
      if (isBlock) flushForPageMarkdown(buf, state);
      return;
    }

    if (isBlock && look.row) {
      rowForPageMarkdown(opts, state, node, buf, inner);
      return;
    }
    if (isBlock) flushForPageMarkdown(buf, state);
    const spaced = SPACED_DISPLAYS_FOR_PAGE_MARKDOWN[display] === 1;
    if (spaced) buf.para.push(' ');
    kids.forEach(function (kid) { walkForPageMarkdown(opts, state, kid, buf, inner); });
    if (spaced) buf.para.push(' ');
    if (isBlock) flushForPageMarkdown(buf, state);
  }

  function decodeURIComponentSafe(textForDecode) {
    try { return decodeURIComponent(textForDecode); } catch (err) { return textForDecode; }
  }

  // nodes: the elements to copy, in order. Returns { blocks, full }: the Markdown blocks before they
  // are joined, which a copy that scrolls compares from one position to the next, and whether the
  // walk stopped at maxChars.
  function toBlocksForPageMarkdown(nodesForBlocks, rawOptions) {
    const opts = optionsForPageMarkdown(rawOptions);
    const buf = newBufferForPageMarkdown();
    const state = { chars: 0, maxChars: opts.maxChars, full: false, top: buf };
    (Array.isArray(nodesForBlocks) ? nodesForBlocks : [nodesForBlocks]).forEach(function (node) {
      walkForPageMarkdown(opts, state, node, buf, { depth: 0 });
    });
    flushForPageMarkdown(buf, state);
    return { blocks: buf.blocks, full: state.full };
  }

  // Returns { markdown, chars, truncated }. Past maxChars the text stops at the end of a block, and
  // a last line says the rest was left out. full: the blocks were already cut short.
  function joinBlocksForPageMarkdown(blocksForJoin, rawOptions, fullForJoin) {
    const opts = optionsForPageMarkdown(rawOptions);
    const blocks = Array.isArray(blocksForJoin) ? blocksForJoin : [];
    let markdown = '';
    let truncated = false;
    for (let index = 0; index < blocks.length; index++) {
      const next = (markdown ? markdown + '\n\n' : '') + blocks[index];
      if (next.length > opts.maxChars) {
        truncated = true;
        // A block too long to fit (a long list, one big paragraph) keeps its lines up to the limit.
        const room = opts.maxChars - (markdown ? markdown.length + 2 : 0);
        const part = room > 0 ? blocks[index].slice(0, room) : '';
        const cut = part.lastIndexOf('\n');
        if (cut > 0) markdown = (markdown ? markdown + '\n\n' : '') + part.slice(0, cut);
        break;
      }
      markdown = next;
    }
    if (!truncated && fullForJoin === true) truncated = true;
    if (truncated) {
      markdown += (markdown ? '\n\n' : '') + '*Copied up to ' + opts.maxChars.toLocaleString('en-US') + ' characters. The rest was left out.*';
    }
    return { markdown: markdown, chars: markdown.length, truncated: truncated };
  }

  function toMarkdownForPageMarkdown(nodesForMarkdown, rawOptions) {
    const got = toBlocksForPageMarkdown(nodesForMarkdown, rawOptions);
    return joinBlocksForPageMarkdown(got.blocks, rawOptions, got.full);
  }

  // ---- Joining what a scrolled list shows at each position ----

  // How far back from the end of what was copied the rows seen again are looked for. A list that
  // keeps only the rows near the screen shows far fewer blocks than this at one position.
  const MERGE_LOOKBACK_FOR_PAGE_MARKDOWN = 400;

  // The rows in the middle of two positions, joined at their longest run of the same blocks near
  // the end of what was copied: copied up to the end of that run, then what seen has after it.
  // With no run at all (the scroll jumped past every row it had), seen's blocks that copied does
  // not hold yet go after it.
  function mergeRowsForPageMarkdown(copied, seen) {
    if (!copied.length) return seen.slice();
    if (!seen.length) return copied.slice();
    const where = new Map();
    seen.forEach(function (block, index) {
      const list = where.get(block);
      if (list) list.push(index); else where.set(block, [index]);
    });
    let best = { length: 0, copiedEnd: -1, seenEnd: -1 };
    const from = Math.max(0, copied.length - MERGE_LOOKBACK_FOR_PAGE_MARKDOWN);
    // From the end backwards, so of two runs as long as each other the later one wins.
    for (let i = copied.length - 1; i >= from; i--) {
      const matches = where.get(copied[i]);
      if (!matches) continue;
      for (let m = 0; m < matches.length; m++) {
        const j = matches[m];
        // Only where a run ends: the run ending one block later is longer.
        if (i + 1 < copied.length && j + 1 < seen.length && copied[i + 1] === seen[j + 1]) continue;
        let length = 1;
        while (length <= i - from && length <= j && copied[i - length] === seen[j - length]) length++;
        if (length > best.length) best = { length: length, copiedEnd: i, seenEnd: j };
      }
    }
    if (!best.length) {
      const held = new Set(copied);
      return copied.concat(seen.filter(function (block) { return !held.has(block); }));
    }
    return copied.slice(0, best.copiedEnd + 1).concat(seen.slice(best.seenEnd + 1));
  }

  // copied: the blocks joined so far, top to bottom. seen: the section's blocks at the next scroll
  // position. A list that removes rows once they leave the screen shows, at every position, the
  // section's heading, the rows near the screen and anything under the list. The blocks the two
  // share at their start (the heading) and at their end (a footer under the list) are set aside,
  // and the rows between are joined by mergeRows; so the heading is kept once, a footer stays last,
  // and a heading or footer is never taken for the rows two positions share. Returns a new array.
  function mergeBlocksForPageMarkdown(copiedForMerge, seenForMerge) {
    const copied = Array.isArray(copiedForMerge) ? copiedForMerge : [];
    const seen = Array.isArray(seenForMerge) ? seenForMerge : [];
    if (!copied.length) return seen.slice();
    if (!seen.length) return copied.slice();
    let head = 0;
    while (head < copied.length && head < seen.length && copied[head] === seen[head]) head++;
    let tail = 0;
    while (tail < copied.length - head && tail < seen.length - head && copied[copied.length - 1 - tail] === seen[seen.length - 1 - tail]) tail++;
    const rows = mergeRowsForPageMarkdown(copied.slice(head, copied.length - tail), seen.slice(head, seen.length - tail));
    return copied.slice(0, head).concat(rows, seen.slice(seen.length - tail));
  }

  // ---- Finding a section by name ----

  // Every heading and labelled section under root, with the chain of elements above it. The walk
  // reads no layout, since the copy step repeats it while it waits for a section to appear; whether
  // the user can see an entry is asked only for the entries that have the name. Hidden headings
  // still end a section, so a section never runs into a part of the page that is only hidden now.
  function collectLandmarksForPageMarkdown(opts, rootForCollect) {
    const headings = [];
    const labelled = [];
    const visit = function (node, chain, depth) {
      if (!node || depth > 400) return;
      if (node.nodeType === 11 || node.nodeType === 9) {
        opts.kids(node).forEach(function (kid) { visit(kid, chain, depth + 1); });
        return;
      }
      if (node.nodeType !== 1 || SKIP_TAGS_FOR_PAGE_MARKDOWN[tagOfForPageMarkdown(node)]) return;
      const level = headingLevelForPageMarkdown(node);
      if (level) {
        headings.push({ el: node, level: level, chain: chain, text: rawTextForPageMarkdown(opts, node, 0) });
      } else {
        const role = String(attrForPageMarkdown(node, 'role') || '').toLowerCase();
        if (SECTION_TAGS_FOR_PAGE_MARKDOWN[tagOfForPageMarkdown(node)] || SECTION_ROLES_FOR_PAGE_MARKDOWN[role]) {
          let label = '';
          try { label = String(opts.labelOf(node) || ''); } catch (err) { label = ''; }
          if (label.trim()) labelled.push({ el: node, chain: chain, text: label });
        }
      }
      const nextChain = chain.concat([node]);
      opts.kids(node).forEach(function (kid) { visit(kid, nextChain, depth + 1); });
    };
    visit(rootForCollect, [], 0);
    return { headings: headings, labelled: labelled };
  }

  function entryVisibleForPageMarkdown(opts, entryForVisible) {
    if (opts.isVisible) {
      try { return opts.isVisible(entryForVisible.el) === true; } catch (err) { return false; }
    }
    return !entryForVisible.chain.concat([entryForVisible.el]).some(function (node) {
      return node.nodeType === 1 && lookOfForPageMarkdown(opts, node).skip === true;
    });
  }

  function holdsHeadingForPageMarkdown(headingsForHolds, elForHolds, exceptForHolds, levelForHolds) {
    return headingsForHolds.some(function (heading) {
      if (heading === exceptForHolds || heading.level > levelForHolds) return false;
      return heading.el === elForHolds || heading.chain.indexOf(elForHolds) !== -1;
    });
  }

  // The nodes under a heading: its largest ancestor that holds no other heading of the same or a
  // higher rank. When that ancestor is only the heading (a flat page of h2, p, p, h2), the heading
  // and the siblings after it, up to the next such heading.
  function sectionNodesForPageMarkdown(opts, headingsForSection, headingForSection) {
    const chain = headingForSection.chain;
    let node = headingForSection.el;
    let parentIndex = chain.length - 1;
    while (parentIndex >= 1) {
      const parent = chain[parentIndex];
      if (holdsHeadingForPageMarkdown(headingsForSection, parent, headingForSection, headingForSection.level)) break;
      node = parent;
      parentIndex--;
    }
    if (normalizeForPageMarkdown(rawTextForPageMarkdown(opts, node, 0)) !== normalizeForPageMarkdown(headingForSection.text)) return [node];
    const parent = parentIndex >= 0 ? chain[parentIndex] : null;
    if (!parent) return [node];
    const siblings = opts.kids(parent);
    const start = siblings.indexOf(node);
    const nodes = [node];
    for (let index = start + 1; index >= 1 && index < siblings.length; index++) {
      const sibling = siblings[index];
      if (sibling.nodeType === 1 && holdsHeadingForPageMarkdown(headingsForSection, sibling, headingForSection, headingForSection.level)) break;
      nodes.push(sibling);
    }
    return nodes;
  }

  // name: what the step calls the section. Returns { sections: [{ nodes, name }], similar: [names] }.
  // Headings come first: a labelled section counts only when no visible heading has the name, so a
  // dialog labelled "Transcript" with a "Transcript" heading inside is one section, not two.
  function findSectionsForPageMarkdown(rootForFind, nameForFind, rawOptions) {
    const opts = optionsForPageMarkdown(rawOptions);
    const wanted = normalizeForPageMarkdown(nameForFind);
    if (!rootForFind || !wanted) return { sections: [], similar: [] };
    const found = collectLandmarksForPageMarkdown(opts, rootForFind);
    const pick = function (entries) {
      const exact = entries.filter(function (entry) { return opts.nameMatches(entry.text, nameForFind) === 'exact' && entryVisibleForPageMarkdown(opts, entry); });
      if (exact.length) return exact;
      return entries.filter(function (entry) { return opts.nameMatches(entry.text, nameForFind) === 'counted' && entryVisibleForPageMarkdown(opts, entry); });
    };
    const headings = pick(found.headings);
    let sections = headings.map(function (heading) {
      return { nodes: sectionNodesForPageMarkdown(opts, found.headings, heading), name: heading.text.replace(/\s+/g, ' ').trim() };
    });
    if (!sections.length) {
      sections = pick(found.labelled).map(function (entry) { return { nodes: [entry.el], name: entry.text.replace(/\s+/g, ' ').trim() }; });
    }
    const similar = [];
    if (!sections.length) {
      const seen = {};
      found.headings.concat(found.labelled).forEach(function (entry) {
        if (similar.length >= 5) return;
        const name = normalizeForPageMarkdown(entry.text);
        if (!name || name.length < 2 || seen[name]) return;
        if (name.indexOf(wanted) === -1 && wanted.indexOf(name) === -1) return;
        if (!entryVisibleForPageMarkdown(opts, entry)) return;
        seen[name] = true;
        similar.push(entry.text.replace(/\s+/g, ' ').trim().slice(0, 60));
      });
    }
    return { sections: sections, similar: similar };
  }

  nsForPageMarkdown.pageMarkdown = {
    LIMITS: LIMITS_FOR_PAGE_MARKDOWN,
    toMarkdown: toMarkdownForPageMarkdown,
    toBlocks: toBlocksForPageMarkdown,
    joinBlocks: joinBlocksForPageMarkdown,
    mergeBlocks: mergeBlocksForPageMarkdown,
    findSections: findSectionsForPageMarkdown,
    escapeText: escapeTextForPageMarkdown,
    defaultLook: defaultLookForPageMarkdown,
    rawText: function (nodeForRaw, rawOptions) { return rawTextForPageMarkdown(optionsForPageMarkdown(rawOptions), nodeForRaw, 0); }
  };
  globalScopeForPageMarkdown.ABChatAgent = nsForPageMarkdown;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageMarkdown.pageMarkdown;
  }
})();

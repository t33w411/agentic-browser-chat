// Which page buttons load replies, comments or messages the page is hiding, for page_read. Every
// content read and find_text reports how many such buttons are still closed (collapsed), and a read
// with expand: true clicks them before it reads. The text behind them is usually not in the page
// at all until the click fetches it: Reddit's "12 more replies", YouTube's "738 replies", Gmail's
// "Expand all". Text a page merely hides with CSS is already in every read and needs no click.
// The content selector uses the same rules inside the element the user picked: its menu offers to
// open those buttons before adding the element to the chat, and a plain add notes the ones left
// closed.
//
// The tab finds the buttons and reads their labels (agent/toolExec.js) and asks here, so the label
// rules can be tested in Node. Nothing here touches the DOM or chrome.*, and the CommonJS tail is
// inert in the browser.
(function () {
  const globalScopeForThreadExpand = globalThis;
  const nsForThreadExpand = globalScopeForThreadExpand.ABChatAgent || {};

  const LIMITS_FOR_THREAD_EXPAND = Object.freeze({
    // A label longer than this is a card or a sentence, not a button that opens replies.
    maxLabelLength: 60,
    // One expanding read. On a YouTube video, 25 clicks loaded 254 replies in 6 s and three passes of
    // 25 loaded 1,637 in 26 s, which fills the 200,000-character read with replies. These keep one
    // read to about 10 s, and the result says how many buttons are still closed.
    clicksPerRead: 30,
    passes: 3,
    totalMs: 8000,
    // Between clicks. YouTube starts loading replies only once their loading row has been in view
    // for a frame, so the next click must not scroll it away at once.
    gapMs: 120,
    settleQuietMs: 400,
    settleCapMs: 2500,
    // Labels named in the collapsed summary.
    sampleLabels: 5,
    // Opening replies inside an element the user picked with the content selector. The chip is
    // refused over selectionMaxChars, so the clicks go in small passes and each pass is sized from
    // how much the passes before it added: the first clicks selectionProbeClicks buttons, later ones
    // at most selectionClicksPerPass. On a YouTube watch page one replies button adds about 25,000
    // characters, so a pass of 30 would pass the limit before anything could stop it.
    selectionMaxChars: 200000,
    selectionProbeClicks: 2,
    selectionClicksPerPass: 5,
    selectionPasses: 15
  });

  // A button that loads more of a discussion: a count, a qualifier such as "more" or "older", or a
  // verb such as "view", followed by what it loads. "Reply" alone opens a composer and "Comments"
  // alone is often a tab, so a label needs at least one of the three.
  const VERB_FOR_THREAD_EXPAND = '(?:view|show|load|see|read|display|open)';
  const COUNT_FOR_THREAD_EXPAND = '\\d[\\d,.]*\\s*[km]?\\+?';
  const QUALIFIER_FOR_THREAD_EXPAND = '(?:more|older|earlier|previous|hidden|other|remaining)';
  const NOUN_FOR_THREAD_EXPAND = '(?:repl(?:y|ies)|comments?|responses?|answers?|messages?)';
  const LOADER_REGEX_FOR_THREAD_EXPAND = new RegExp(
    '^(?:(' + VERB_FOR_THREAD_EXPAND + ')\\s+)?(?:all\\s+)?(?:the\\s+)?(?:(' + COUNT_FOR_THREAD_EXPAND + ')\\s+)?' +
    '(?:(' + QUALIFIER_FOR_THREAD_EXPAND + ')\\s+)?' + NOUN_FOR_THREAD_EXPAND + '$', 'i');
  // Gmail's thread button, and the same idea elsewhere. A bare "Expand" is left out: YouTube's
  // player and many image viewers use it for full screen.
  const EXPAND_ALL_REGEX_FOR_THREAD_EXPAND = /^expand (?:all|(?:the |this )?(?:thread|replies|comments|conversation|discussion|messages))$/i;

  // Arrows, chevrons, bullets, ellipses and dashes sites draw around the words, written as escapes
  // so the file reads the same under any script encoding.
  const EDGE_MARKS_FOR_THREAD_EXPAND = '[\\s\\u2190-\\u21FF\\u25B2-\\u25BF\\u2022\\u2026\\u00B7\\u00BB\\u203A+\\-\\u2013\\u2014]+';
  const LEADING_MARKS_REGEX_FOR_THREAD_EXPAND = new RegExp('^' + EDGE_MARKS_FOR_THREAD_EXPAND);
  const TRAILING_MARKS_REGEX_FOR_THREAD_EXPAND = new RegExp(EDGE_MARKS_FOR_THREAD_EXPAND + '$');

  // Old Reddit writes "load more comments (12 replies)": the count in brackets says how many, and
  // the words before it say what the button does.
  function normalizeLabelForThreadExpand(rawLabel) {
    let textForLabel = String(rawLabel == null ? '' : rawLabel).replace(/\s+/g, ' ').trim();
    textForLabel = textForLabel.replace(/\s*\([^()]*\)$/, '');
    textForLabel = textForLabel.replace(LEADING_MARKS_REGEX_FOR_THREAD_EXPAND, '').replace(TRAILING_MARKS_REGEX_FOR_THREAD_EXPAND, '');
    return textForLabel.trim();
  }

  // 'all' for a button that opens everything at once, 'replies' for one that loads part of a
  // discussion, '' for anything else.
  function classifyLabelForThreadExpand(rawLabel) {
    const labelForClassify = normalizeLabelForThreadExpand(rawLabel);
    if (!labelForClassify || labelForClassify.length > LIMITS_FOR_THREAD_EXPAND.maxLabelLength) return '';
    if (EXPAND_ALL_REGEX_FOR_THREAD_EXPAND.test(labelForClassify)) return 'all';
    const matchForClassify = LOADER_REGEX_FOR_THREAD_EXPAND.exec(labelForClassify);
    if (!matchForClassify) return '';
    if (!matchForClassify[1] && !matchForClassify[2] && !matchForClassify[3]) return '';
    return 'replies';
  }

  // Whether following a link stays on this page: no href, a fragment, a javascript: link, or the
  // same address apart from its fragment. A link to another address is a navigation, and a read
  // never navigates: Reddit's "Continue this thread" opens the comment's own page.
  function isSamePageHrefForThreadExpand(rawHref, pageUrl) {
    const hrefForCheck = String(rawHref == null ? '' : rawHref).trim();
    if (!hrefForCheck || hrefForCheck.charAt(0) === '#' || /^javascript:/i.test(hrefForCheck)) return true;
    try {
      const targetForCheck = new URL(hrefForCheck, pageUrl);
      const pageForCheck = new URL(pageUrl);
      return targetForCheck.origin === pageForCheck.origin
        && targetForCheck.pathname === pageForCheck.pathname
        && targetForCheck.search === pageForCheck.search;
    } catch (eHrefForCheck) {
      return false;
    }
  }

  // An "expand all" first, since one click opens what the others would one at a time. Page order
  // otherwise, so the replies nearest the top of the discussion open first. Stable for equal kinds.
  function orderForThreadExpand(itemsForOrder) {
    const listForOrder = Array.isArray(itemsForOrder) ? itemsForOrder.slice() : [];
    const allForOrder = listForOrder.filter(function (itemForAll) { return itemForAll && itemForAll.kind === 'all'; });
    const restForOrder = listForOrder.filter(function (itemForRest) { return itemForRest && itemForRest.kind !== 'all'; });
    return allForOrder.concat(restForOrder);
  }

  // What a result says about the buttons still closed: how many, and the first few distinct labels,
  // or null when there are none, so a page with no discussion gets no extra field.
  function summarizeForThreadExpand(labelsForSummary) {
    const listForSummary = Array.isArray(labelsForSummary) ? labelsForSummary : [];
    if (!listForSummary.length) return null;
    const seenForSummary = new Set();
    const sampleForSummary = [];
    for (let indexForSummary = 0; indexForSummary < listForSummary.length; indexForSummary++) {
      const labelForSummary = normalizeLabelForThreadExpand(listForSummary[indexForSummary]);
      if (!labelForSummary || seenForSummary.has(labelForSummary.toLowerCase())) continue;
      seenForSummary.add(labelForSummary.toLowerCase());
      sampleForSummary.push(labelForSummary);
      if (sampleForSummary.length >= LIMITS_FOR_THREAD_EXPAND.sampleLabels) break;
    }
    return { count: listForSummary.length, labels: sampleForSummary };
  }

  // How many buttons the next pass may click inside a picked element, so that its HTML stays under
  // selectionMaxChars: the probe count before any click, then the room left divided by the average
  // a click has added so far, at most selectionClicksPerPass. 0 means stop. A pass can still
  // overshoot when one button loads far more than the average; the selector then keeps the last
  // capture that fit.
  function selectionPassClicksForThreadExpand(statsForPass) {
    const statsForClicks = statsForPass || {};
    const capForClicks = Number(statsForClicks.maxChars) || LIMITS_FOR_THREAD_EXPAND.selectionMaxChars;
    const sizeNowForClicks = Number(statsForClicks.sizeNow) || 0;
    const sizeStartForClicks = Number(statsForClicks.sizeStart) || 0;
    const clickedForClicks = Number(statsForClicks.clicked) || 0;
    const roomForClicks = capForClicks - sizeNowForClicks;
    if (roomForClicks <= 0) return 0;
    if (clickedForClicks <= 0) return LIMITS_FOR_THREAD_EXPAND.selectionProbeClicks;
    const perClickForClicks = Math.max(1, (sizeNowForClicks - sizeStartForClicks) / clickedForClicks);
    return Math.max(0, Math.min(LIMITS_FOR_THREAD_EXPAND.selectionClicksPerPass, Math.floor(roomForClicks / perClickForClicks)));
  }

  // The line added to a picked element's simple HTML when buttons in it that load more of the
  // discussion are still closed, so the model knows the chip holds part of it. An HTML comment, as
  // the flattener's own notes are. A label is cut down to what a comment can hold: "--" would end it.
  function selectionNoteForThreadExpand(summaryForNote) {
    if (!summaryForNote || !(summaryForNote.count > 0)) return '';
    const labelsForNote = (Array.isArray(summaryForNote.labels) ? summaryForNote.labels : [])
      .map(function (labelForNote) { return '"' + String(labelForNote).replace(/-{2,}/g, '-').replace(/[<>"]/g, '') + '"'; });
    const countForNote = Number(summaryForNote.count);
    const oneForNote = countForNote === 1;
    return '<!-- ' + countForNote + (oneForNote ? ' button' : ' buttons') +
      ' in this element that ' + (oneForNote ? 'loads' : 'load') + ' more replies, comments or messages ' +
      (oneForNote ? 'was' : 'were') + ' not opened' + (labelsForNote.length ? ' (' + labelsForNote.join(', ') + ')' : '') +
      '. ' + (oneForNote ? 'Its' : 'Their') + ' text is not included. -->';
  }

  nsForThreadExpand.threadExpandRules = {
    LIMITS: LIMITS_FOR_THREAD_EXPAND,
    normalizeLabel: normalizeLabelForThreadExpand,
    classify: classifyLabelForThreadExpand,
    isSamePageHref: isSamePageHrefForThreadExpand,
    order: orderForThreadExpand,
    summarize: summarizeForThreadExpand,
    selectionPassClicks: selectionPassClicksForThreadExpand,
    selectionNote: selectionNoteForThreadExpand
  };
  globalScopeForThreadExpand.ABChatAgent = nsForThreadExpand;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForThreadExpand.threadExpandRules;
  }
})();

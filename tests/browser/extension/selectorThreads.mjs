// The content selector and closed replies, on site/threads.html. A right-click on a picked element
// that holds buttons loading more of a discussion offers "Open closed replies (N), then add to chat",
// which opens them inside that element only and adds it with the replies. A plain simple HTML add
// ends with a note naming the buttons left closed, and a raw add carries no note. With ?big=10, where
// each reply is 30,000 characters, the clicks stop before the chip would pass 200,000 characters.
//
// Which element is picked is staged: the suite sets the highlight and the locked hover a user's
// clicks up the tree would leave, then right-clicks with a real mouse event and clicks the menu's
// buttons at their real positions, found through the closed shadow root with DevTools.
//
// Checked against the content selector before this change: the menu has no such item, so the suite
// stops at its first click on it. The size case was checked with the pass size fixed at 5: the
// second pass opened all ten and took the section to about 300,000 characters, so the chip kept the
// five replies of the first pass, not six.
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  const pageUrl = urls.threads;
  const bigUrl = urls.threads + '?big=10';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;

  // Everything a case needs on one page with the panel open.
  async function setUp(url) {
    const page = await openPage(ext, url);
    // The panel's open state is shared by every tab, so a second page may open with it showing,
    // and a toggle would hide it.
    const panelOpen = () => chrome.evaluate(page, `!!(globalThis.ABChatContent && globalThis.ABChatContent.ui && globalThis.ABChatContent.ui.panel && globalThis.ABChatContent.ui.panel.isPanelOpen())`, ext.isolatedContextId(page));
    if (!(await waitUntil(panelOpen, (v) => v === true, { timeout: 1500 }))) await togglePanel(ext, url);
    await waitForPanelReady(ext, page);
    if (!(await waitUntil(panelOpen, (v) => v === true, { timeout: 5000 }))) throw new Error('The panel did not open on ' + url);
    const helpers = panelHelpers(ext, page);
    // Reduced mode keeps the panel at the right, clear of the page's left side.
    await helpers.setMode('reduced');
    const ctx = ext.isolatedContextId(page);
    const inWorld = (code) => chrome.evaluate(page, code, ctx);
    const state = () => inWorld(`(() => { const s = (globalThis.ABChatContent || {}).state || {}; return { selectorOn: !!s.isContentSelectorEnabled, menuOpen: !!s.contextMenuOpen }; })()`);
    const chips = () => helpers.inPanel(`return [...root.querySelectorAll('.input-chips-row .ic')].map((c) => c.dataset.attachContent || '');`);
    const clearChips = async () => {
      await helpers.inPanel(`root.querySelectorAll('.input-chips-row .ic-remove').forEach((x) => x.click()); return 1;`);
      await waitUntil(chips, (c) => Array.isArray(c) && c.length === 0, { timeout: 5000 });
    };
    const mouse = (type, x, y, button) => chrome.send('Input.dispatchMouseEvent', { type, x, y, button: button || 'none', clickCount: button ? 1 : 0 }, page);

    // Turns the selector on from the panel, picks the element, and right-clicks inside it.
    const pick = async (selector) => {
      await helpers.mouseClick('#selector-tab');
      const on = await waitUntil(state, (s) => s.selectorOn, { timeout: 5000 });
      if (!on || !on.selectorOn) throw new Error('The selector did not turn on: ' + JSON.stringify(on));
      const point = await inWorld(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        el.scrollIntoView({ block: 'center' });
        document.querySelectorAll('.abchat-content-selector-highlight').forEach((n) => n.classList.remove('abchat-content-selector-highlight'));
        el.classList.add('abchat-content-selector-highlight');
        const s = globalThis.ABChatContent.state;
        s.contentSelectorHoveredElement = el;
        s.contentSelectorExpansionLocked = true;
        const r = el.getBoundingClientRect();
        const x = r.left + 30, y = Math.max(r.top, 0) + 12;
        const hit = document.elementFromPoint(x, y);
        return { x, y, inside: !!hit && el.contains(hit) };
      })()`);
      if (!point || !point.inside) throw new Error('No point inside ' + selector + ' clear of the panel: ' + JSON.stringify(point));
      await mouse('mouseMoved', point.x, point.y);
      await mouse('mousePressed', point.x, point.y, 'right');
      await mouse('mouseReleased', point.x, point.y, 'right');
      const opened = await waitUntil(state, (s) => s.menuOpen, { timeout: 5000 });
      if (!opened || !opened.menuOpen) throw new Error('The selector menu did not open on ' + selector + ': ' + JSON.stringify(opened));
    };

    // The menu's buttons, read through its closed shadow root.
    const menuButtons = async () => {
      const doc = await chrome.send('DOM.getDocument', { depth: -1, pierce: true }, page);
      const found = [];
      const textOf = (node) => (node.children || []).map((c) => (c.nodeType === 3 ? c.nodeValue : textOf(c))).join('');
      const walk = (node, inMenu) => {
        if (!node) return;
        const attrs = node.attributes || [];
        const isHost = attrs.indexOf('id') !== -1 && attrs[attrs.indexOf('id') + 1] === 'abchat-content-selector-menu-host';
        const nowInMenu = inMenu || isHost;
        if (nowInMenu && node.nodeName === 'BUTTON') found.push({ nodeId: node.nodeId, text: textOf(node) });
        (node.children || []).forEach((c) => walk(c, nowInMenu));
        (node.shadowRoots || []).forEach((c) => walk(c, nowInMenu));
      };
      walk(doc.result && doc.result.root, false);
      return found;
    };
    const clickMenu = async (pattern) => {
      const button = (await menuButtons()).find((b) => pattern.test(b.text));
      if (!button) throw new Error('No menu button matching ' + pattern);
      const box = await chrome.send('DOM.getBoxModel', { nodeId: button.nodeId }, page);
      const q = box.result.model.content;
      const x = (q[0] + q[4]) / 2, y = (q[1] + q[5]) / 2;
      await mouse('mouseMoved', x, y);
      await mouse('mousePressed', x, y, 'left');
      await mouse('mouseReleased', x, y, 'left');
    };
    const pageState = () => chrome.evaluate(page, `({ clicks: window.__clicks, traps: window.__traps.slice(), partial: !!document.getElementById('r1-more'), expandAll: (document.getElementById('g-expand-all') || {}).getAttribute ? document.getElementById('g-expand-all').getAttribute('aria-label') : null })`);
    return { page, state, chips, clearChips, pick, menuButtons, clickMenu, pageState, inWorld };
  }

  try {
    await prepareExtension(ext);
    const t = await setUp(pageUrl);

    // A plain add keeps the replies closed and says so.
    await t.pick('#youtube');
    const youtubeMenu = (await t.menuButtons()).map((b) => b.text);
    check('the menu offers to open the three closed reply buttons in the picked section',
      youtubeMenu.indexOf('Open closed replies (3), then add to chat') !== -1, youtubeMenu);
    await t.clickMenu(/^Add simple HTML to chat$/);
    const plainChips = await checkSoon('a plain add makes one chip', t.chips, (c) => Array.isArray(c) && c.length === 1);
    const plain = (plainChips && plainChips[0]) || '';
    const afterPlain = await t.pageState();
    check('the plain chip ends with a note naming the three closed buttons, and holds no reply',
      /<!-- 3 buttons in this element that load more replies, comments or messages were not opened \("4 replies"\)\. Their text is not included\. -->$/.test(plain) &&
      !/YouTube reply/.test(plain) && afterPlain.clicks === 0,
      { tail: plain.slice(-200), clicks: afterPlain.clicks });
    await t.clearChips();

    // Open closed replies, then add: only inside the picked section.
    await t.pick('#youtube');
    await t.clickMenu(/^Open closed replies \(3\)/);
    const openedChips = await checkSoon('opening the replies makes one chip', t.chips, (c) => Array.isArray(c) && c.length === 1, { timeout: 20000 });
    const opened = (openedChips && openedChips[0]) || '';
    const afterOpened = await t.pageState();
    const replyCount = (opened.match(/YouTube reply \d\.\d text/g) || []).length;
    check('the chip holds all twelve replies and no note',
      replyCount === 12 && !/were not opened|was not opened/.test(opened), { replyCount, tail: opened.slice(-200) });
    check('six clicks, all inside the section: the Reddit partial and Gmail\'s Expand all are untouched, and no trap was clicked',
      afterOpened.clicks === 6 && afterOpened.partial === true && afterOpened.expandAll === 'Expand all' && afterOpened.traps.length === 0,
      afterOpened);
    const selectorAfter = await t.state();
    check('the selector is off after the add', !selectorAfter.selectorOn && !selectorAfter.menuOpen, selectorAfter);
    await t.clearChips();

    // No item when nothing in the element can be opened: a menu button and an open one only.
    await t.pick('#traps');
    const trapsMenu = (await t.menuButtons()).map((b) => b.text);
    check('no open-replies item for a section whose reply buttons open a menu or are already open',
      trapsMenu.length === 3 && !trapsMenu.some((x) => /Open closed replies/.test(x)), trapsMenu);
    await t.clickMenu(/^Add raw HTML to chat$/);
    const rawChips = await checkSoon('a raw add makes one chip', t.chips, (c) => Array.isArray(c) && c.length === 1);
    check('the raw chip carries no note', rawChips && rawChips[0] && !/<!-- \d+ buttons? in this element/.test(rawChips[0]), rawChips && rawChips[0] && rawChips[0].slice(-200));
    await t.clearChips();

    // The size check: ten replies of 30,000 characters each.
    const b = await setUp(bigUrl);
    await b.pick('#many');
    const bigMenu = (await b.menuButtons()).map((x) => x.text);
    check('the big section offers ten closed reply buttons', bigMenu.indexOf('Open closed replies (10), then add to chat') !== -1, bigMenu);
    await b.clickMenu(/^Open closed replies \(10\)/);
    const bigChips = await checkSoon('the big section is added, not refused as too large', b.chips, (c) => Array.isArray(c) && c.length === 1, { timeout: 30000 });
    const bigChip = (bigChips && bigChips[0]) || '';
    const bigState = await b.pageState();
    const bigReplies = (bigChip.match(/Big reply \d+ /g) || []).length;
    check('it opens six, two then four, and stops before 200,000 characters',
      bigState.clicks === 6 && bigReplies === 6 && bigChip.length <= 200500,
      { clicks: bigState.clicks, bigReplies, length: bigChip.length });
    check('the note names the four buttons left closed',
      /<!-- 4 buttons in this element that load more replies, comments or messages were not opened \("1 reply"\)\. Their text is not included\. -->$/.test(bigChip),
      bigChip.slice(-200));
  } finally {
    await chrome.close();
  }
  return checks;
}

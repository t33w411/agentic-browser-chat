// Page tools and the content selector inside iframes, on site/frames.html. The page on 127.0.0.1
// holds three frames served as localhost, so each is cross-origin and runs in its own process: a
// billing app and a card form (allow="payment") large enough to be read, and a 300x250 ad that is
// not. The page tools are called through the worker's own frame path
// (runFrameAwarePageToolForServiceWorker and runMergedObserveForServiceWorker), as the agent loop's
// delegatePageTool reaches them.
//
// Checked against a first version that found no frame (it asked chrome.runtime.getFrameId, which a
// content script does not have): the page_read, page_observe, page_act and trusted-input checks
// failed, 10 of 22, with the frames' text missing and the "embedded app ... NOT included" note
// present, as before this change. The selector checks were not run against the code before it.
import { wait, waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

export async function run({ extPath, urls }) {
  // Set FRAMES_SHOT_DIR to keep screenshots of the selector inside the frame.
  const shotDir = process.env.FRAMES_SHOT_DIR || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1600,1000' });
  const { chrome } = ext;
  const pageUrl = urls.frames;
  const frameOrigin = 'http://localhost:' + new URL(pageUrl).port;
  const frameLabel = 'localhost:' + new URL(pageUrl).port;

  try {
    await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);

    // A page tool the way delegatePageTool runs it.
    const tool = async (name, args) => {
      const worker = await ext.serviceWorker();
      return chrome.evaluate(worker, `(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)}));
        if (!tab) return { error: 'tab not found' };
        const message = { tool: ${JSON.stringify(name)}, args: ${JSON.stringify(args || {})}, chatId: 1, runId: 'frames-test', toolCallId: 'tc', iteration: 1 };
        let pending = runFrameAwarePageToolForServiceWorker(tab.id, 1, message);
        if (!pending && message.tool === 'page_observe') pending = runMergedObserveForServiceWorker(tab.id, 1, message.args, { runId: 'frames-test' });
        if (!pending) pending = sendRunDelegatedPageToolForServiceWorker(tab.id, message.tool, message.args, 1, { runId: 'frames-test', toolCallId: 'tc', iteration: 1 });
        const out = await pending;
        return out && out.ok ? out.result : { transportError: out };
      })()`);
    };
    const findItem = (result, pattern) => ((result && result.items) || []).find((i) => pattern.test(String(i.name || i.placeholder || i.text || '')));

    // ---- page_read ----
    const content = await checkSoon('page_read content includes the billing frame\'s text',
      () => tool('page_read', { mode: 'content' }),
      (r) => r && typeof r.text === 'string' && /Invoice 4471/.test(r.text), { timeout: 20000 });
    const text = (content && content.text) || '';
    check('the frame\'s text follows the page\'s, under a header naming the frame',
      text.indexOf('Top page text outside the frames') !== -1 &&
      text.indexOf('Top page text outside the frames') < text.indexOf('[Embedded frame from ' + frameLabel) &&
      text.indexOf('[Embedded frame from ' + frameLabel) < text.indexOf('Invoice 4471'), text.slice(0, 1500));
    check('the payment frame is read too, and the 300x250 ad is not',
      /Card details/.test(text) && !/Sponsored widget banner/.test(text), text.slice(-1200));
    check('no "embedded app ... not included" note, and no unreadable-region field, once the frames were read',
      !/is NOT included above/.test(text) && !content.embedded_cross_origin_regions && !content.embedded_region_note,
      { regions: content && content.embedded_cross_origin_regions, tail: text.slice(-600) });

    const found = await tool('page_read', { mode: 'find_text', query: 'Invoice 4472' });
    const foundMatch = found && Array.isArray(found.matches) ? found.matches.find((m) => /Invoice 4472/.test(m.snippet)) : null;
    check('find_text finds text inside the frame and says which frame', !!foundMatch && foundMatch.frame === frameLabel, found);

    // ---- page_observe ----
    const observed = await tool('page_observe', {});
    const showMore = findItem(observed, /^Show more$/);
    const search = findItem(observed, /Search/);
    const cardFirst = findItem(observed, /Card number/);
    const reviewFirst = findItem(observed, /Review payment/);
    const topButton = findItem(observed, /^Top button$/);
    check('page_observe lists the frames\' controls with refs from 1000000 up, and the page\'s below',
      showMore && showMore.ref >= 1000000 && search && search.ref >= 1000000 && cardFirst && reviewFirst &&
      topButton && topButton.ref < 1000000 && Math.floor(showMore.ref / 1000000) !== Math.floor(cardFirst.ref / 1000000),
      { showMore, search, cardFirst, reviewFirst, topButton, frames: observed && observed.frames });
    check('the result names the merged frames', Array.isArray(observed && observed.frames) && observed.frames.length === 2 &&
      observed.frames.every((f) => f.frame === frameLabel), observed && observed.frames);
    const observedAgain = await tool('page_observe', {});
    const showMoreAgain = findItem(observedAgain, /^Show more$/);
    check('a frame\'s control keeps its ref across observes', showMore && showMoreAgain && showMoreAgain.ref === showMore.ref,
      { first: showMore && showMore.ref, second: showMoreAgain && showMoreAgain.ref });

    // ---- page_act in the billing frame ----
    if (showMore) {
      const clicked = await tool('page_act', { action: 'click', ref: showMore.ref });
      check('a click by a frame ref runs in the frame', clicked && clicked.ok === true, clicked);
      const after = await checkSoon('the frame shows what the click did',
        () => tool('page_read', { mode: 'find_text', query: 'More shown' }),
        (r) => r && Array.isArray(r.matches) && r.matches.some((m) => /Invoice 4473/.test(m.snippet) && m.frame === frameLabel));
      void after;
    }
    if (search) {
      const typed = await tool('page_act', { action: 'type', ref: search.ref, text: 'Invoice 4472' });
      check('typing by a frame ref fills the frame\'s field', typed && typed.ok === true, typed);
      const read = await tool('page_observe', { name_filter: 'Search' });
      const field = findItem(read, /Search/);
      check('the field holds the typed text', field && field.value === 'Invoice 4472', field);
    }

    // ---- the payment frame ----
    // The filtered observe above ran in every frame, so the payment frame's refs are listed again.
    const forPayment = await tool('page_observe', {});
    const cardNumber = findItem(forPayment, /Card number/);
    const review = findItem(forPayment, /Review payment/);
    if (cardNumber && review) {
      const refused = await tool('page_act', { action: 'type', ref: cardNumber.ref, text: '4242424242424242' });
      check('typing into a payment frame is refused and sends nothing',
        refused && refused.ok === false && refused.refused === 'payment_frame', refused);
      const pressRefused = await tool('page_act', { action: 'press', ref: cardNumber.ref, keys: '4' });
      check('a key press that types is refused there too', pressRefused && pressRefused.refused === 'payment_frame', pressRefused);
      // A filtered page_observe lists only what matches, and refs it left out go stale, as in the
      // top frame, so the click comes first.
      const reviewed = await tool('page_act', { action: 'click', ref: review.ref });
      check('a click in a payment frame is allowed', reviewed && reviewed.ok === true, reviewed);
      await checkSoon('the payment frame shows the click\'s result',
        () => tool('page_read', { mode: 'find_text', query: 'Review opened' }),
        (r) => r && Array.isArray(r.matches) && r.matches.length === 1);
      const card = findItem(await tool('page_observe', { name_filter: 'Card number' }), /Card number/);
      check('the card field stayed empty', card && !card.value, card);
    }

    // ---- refs from two parts of the page ----
    if (topButton && search) {
      const mixed = await tool('page_act', { action: 'fill', fields: [{ ref: topButton.ref, text: 'a' }, { ref: search.ref, text: 'b' }] });
      check('a call naming the page\'s ref and a frame\'s is refused', mixed && mixed.ok === false && /different parts of the page/.test(mixed.error || ''), mixed);
    }

    // ---- trusted input is aimed by the frame's place on screen ----
    // The click in the payment frame scrolled the page; the billing frame's top comes back into view.
    await chrome.evaluate(page, `document.getElementById('app').scrollIntoView({ block: 'start' })`);
    await wait(150);
    const frameRect = await chrome.evaluate(page, `(() => {
      const el = document.getElementById('app');
      const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
      return { x: r.left + el.clientLeft + parseFloat(s.paddingLeft), y: r.top + el.clientTop + parseFloat(s.paddingTop) };
    })()`);
    const placed = await (async () => {
      const worker = await ext.serviceWorker();
      return chrome.evaluate(worker, `(async () => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrl)}));
        const listed = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: () => location.href });
        const app = listed.find((f) => /frames-app\.html/.test(f.result || ''));
        const inside = await placeFrameInputForServiceWorker(tab.id, app.frameId, { action: 'click', x: 10, y: 12 });
        const outside = await placeFrameInputForServiceWorker(tab.id, app.frameId, { action: 'click', x: 10, y: 5000 });
        const placement = await ABChatBackground.frameCopies.placementOfFrame(tab.id, app.frameId);
        const pay = listed.find((f) => /frames-pay\.html/.test(f.result || ''));
        const paymentPlacement = await ABChatBackground.frameCopies.placementOfFrame(tab.id, pay.frameId);
        return { inside, outside, placement, paymentPlacement };
      })()`);
    })();
    check('a trusted click point inside the frame is moved by the frame\'s offset',
      placed && placed.inside && placed.inside.ok && Math.abs(placed.inside.params.x - (frameRect.x + 10)) < 1 && Math.abs(placed.inside.params.y - (frameRect.y + 12)) < 1,
      { placed, frameRect });
    check('a trusted click point outside the frame\'s visible part is refused',
      placed && placed.outside && placed.outside.ok === false && placed.outside.error.code === 'frame-point-offscreen', placed && placed.outside);
    check('the billing frame is placed and not taken for a payment frame, and the card form is',
      placed && placed.placement && placed.placement.placed === true && placed.placement.payment === false &&
      placed.paymentPlacement && placed.paymentPlacement.payment === true, { app: placed && placed.placement, pay: placed && placed.paymentPlacement });

    // ---- a look boxes a frame's controls where they show ----
    const forLook = await tool('page_observe', {});
    const lookTop = findItem(forLook, /^Top button$/);
    const lookFrame = findItem(forLook, /^Show more$/);
    if (lookTop && lookFrame) {
      const look = await tool('__page_look__', { refs: [lookTop.ref, lookFrame.ref], maxObstacles: 0 });
      const frameBox = look && Array.isArray(look.labels) ? look.labels.find((l) => l.ref === lookFrame.ref) : null;
      const topBox = look && Array.isArray(look.labels) ? look.labels.find((l) => l.ref === lookTop.ref) : null;
      check('the look boxes the page\'s control and the frame\'s, the frame\'s inside the frame',
        !!topBox && !!frameBox && frameBox.x >= frameRect.x && frameBox.y >= frameRect.y,
        { labels: look && look.labels, error: look && look.error, frameRect });
    }

    // ---- the content selector inside the frame ----
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const helpers = panelHelpers(ext, page);
    await helpers.setMode('reduced');
    const targets = (await chrome.send('Target.getTargets')).result.targetInfos;
    const appTarget = targets.find((t) => t.type === 'iframe' && /frames-app\.html/.test(t.url));
    check('the billing frame runs in its own process (an out-of-process iframe)', !!appTarget, targets.map((t) => t.type + ' ' + t.url));
    if (appTarget) {
      const frameSession = await chrome.attach(appTarget.targetId);
      await chrome.send('Runtime.enable', {}, frameSession);
      const inFrame = (code) => chrome.evaluate(frameSession, code);
      const mouse = (type, x, y, button) => chrome.send('Input.dispatchMouseEvent', { type, x, y, button: button || 'none', clickCount: button ? 1 : 0 }, page);
      const topState = () => chrome.evaluate(page, `(() => { const s = (globalThis.ABChatContent || {}).state || {}; return { on: !!s.isContentSelectorEnabled }; })()`, ext.isolatedContextId(page));

      await chrome.evaluate(page, `document.getElementById('app').scrollIntoView({ block: 'start' })`);
      await wait(200);
      const appRect = await chrome.evaluate(page, `(() => {
        const el = document.getElementById('app');
        const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
        return { x: r.left + el.clientLeft + parseFloat(s.paddingLeft), y: r.top + el.clientTop + parseFloat(s.paddingTop) };
      })()`);
      const detail = await inFrame(`(() => { const r = document.getElementById('detail').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; })()`);
      const point = { x: appRect.x + detail.x + 40, y: appRect.y + detail.y + Math.min(30, detail.height / 2) };

      await helpers.mouseClick('#selector-tab');
      await checkSoon('selection mode is on in the page', topState, (s) => s && s.on);
      // The first move into the frame loads its selector; later moves outline what is under the pointer.
      const outlined = await waitUntil(async () => {
        await mouse('mouseMoved', point.x - 4, point.y);
        await mouse('mouseMoved', point.x, point.y);
        return inFrame(`(() => { const el = document.querySelector('.abchat-content-selector-highlight'); return el ? (el.id || el.tagName) : ''; })()`);
      }, (v) => typeof v === 'string' && v.length > 0, { timeout: 10000, interval: 300 });
      check('with selection mode on, the pointer inside the frame outlines an element there', !!outlined, outlined);
      const topOutline = await chrome.evaluate(page, `document.querySelectorAll('.abchat-content-selector-highlight').length`);
      check('the page around the frame outlines nothing while the pointer is inside it', topOutline === 0, topOutline);
      // Climb to the section, as a user's left clicks would.
      await waitUntil(async () => {
        const current = await inFrame(`(() => { const el = document.querySelector('.abchat-content-selector-highlight'); return el ? el.id : ''; })()`);
        if (current === 'detail') return current;
        await mouse('mousePressed', point.x, point.y, 'left');
        await mouse('mouseReleased', point.x, point.y, 'left');
        return inFrame(`(() => { const el = document.querySelector('.abchat-content-selector-highlight'); return el ? el.id : ''; })()`);
      }, (v) => v === 'detail', { timeout: 6000, interval: 200 });
      if (shotDir) {
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) {
          const { writeFileSync } = await import('node:fs');
          writeFileSync(shotDir + '/frames-selector-outline.png', Buffer.from(shot.result.data, 'base64'));
        }
      }

      await mouse('mousePressed', point.x, point.y, 'right');
      await mouse('mouseReleased', point.x, point.y, 'right');
      const menuButtons = async () => {
        const doc = await chrome.send('DOM.getDocument', { depth: -1, pierce: true }, frameSession);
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
      const buttons = await waitUntil(menuButtons, (b) => Array.isArray(b) && b.length >= 3, { timeout: 5000 });
      check('right-clicking the outlined section opens the selector menu inside the frame, without the reply item',
        Array.isArray(buttons) && buttons.map((b) => b.text).join('|') === 'Add simple HTML to chat|Add raw HTML to chat|Save for later',
        buttons && buttons.map((b) => b.text));
      if (shotDir) {
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) {
          const { writeFileSync } = await import('node:fs');
          writeFileSync(shotDir + '/frames-selector-menu.png', Buffer.from(shot.result.data, 'base64'));
        }
      }
      const add = Array.isArray(buttons) ? buttons.find((b) => b.text === 'Add simple HTML to chat') : null;
      if (add) {
        const box = await chrome.send('DOM.getBoxModel', { nodeId: add.nodeId }, frameSession);
        const q = box.result.model.content;
        const x = appRect.x + (q[0] + q[4]) / 2;
        const y = appRect.y + (q[1] + q[5]) / 2;
        await mouse('mouseMoved', x, y);
        await mouse('mousePressed', x, y, 'left');
        await mouse('mouseReleased', x, y, 'left');
      }
      const chipList = () => helpers.inPanel(`return [...root.querySelectorAll('.input-chips-row .ic')].map((c) => ({ content: c.dataset.attachContent || '', frameUrl: c.dataset.attachFrameUrl || '', pageUrl: c.dataset.attachPageUrl || '' }));`);
      const chipsAdded = await checkSoon('"Add simple HTML to chat" in the frame adds one chip to the panel', chipList, (c) => Array.isArray(c) && c.length === 1, { timeout: 8000 });
      const chip = chipsAdded && chipsAdded[0];
      check('the chip holds the frame section, keeps the page\'s address, and names the frame',
        chip && /Business Starter/.test(chip.content) && chip.pageUrl.indexOf(pageUrl) === 0 && chip.frameUrl.indexOf(frameOrigin + '/frames-app.html') === 0,
        chip);
      await checkSoon('selection mode is off in the page after the add', topState, (s) => s && !s.on);
      const frameOutlineAfter = await inFrame(`document.querySelectorAll('.abchat-content-selector-highlight').length`);
      check('and the frame keeps no outline', frameOutlineAfter === 0, frameOutlineAfter);
      if (shotDir) {
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) {
          const { writeFileSync } = await import('node:fs');
          writeFileSync(shotDir + '/frames-selector-chip.png', Buffer.from(shot.result.data, 'base64'));
        }
      }

      // Escape pressed inside the frame turns selection mode off everywhere.
      await helpers.mouseClick('#selector-tab');
      await checkSoon('selection mode turns on again', topState, (s) => s && s.on);
      await waitUntil(async () => {
        await mouse('mouseMoved', point.x - 4, point.y);
        await mouse('mouseMoved', point.x, point.y);
        return inFrame(`document.querySelectorAll('.abchat-content-selector-highlight').length`);
      }, (v) => v === 1, { timeout: 6000, interval: 300 });
      await inFrame(`window.focus()`);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, frameSession);
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, frameSession);
      await checkSoon('Escape inside the frame turns selection mode off in the page', topState, (s) => s && !s.on, { timeout: 6000 });
      const outlineAfterEscape = await waitUntil(() => inFrame(`document.querySelectorAll('.abchat-content-selector-highlight').length`), (v) => v === 0, { timeout: 4000 });
      check('and in the frame', outlineAfterEscape === 0, outlineAfterEscape);

      // A frame's whole <body> can be picked, and it holds the selector's own tooltip. Neither the
      // tooltip, nor the outline class, nor the empty class attribute an outline used to leave on
      // every element it had been on may reach the chip. Before the fix the raw chip held the
      // tooltip's text and class="abchat-content-selector-highlight", the frame's <h3> and <p> kept
      // class="", and the tooltip counted its own words.
      await helpers.inPanel(`root.querySelectorAll('.input-chips-row .ic-remove').forEach((x) => x.click()); return 1;`);
      await waitUntil(chipList, (c) => Array.isArray(c) && c.length === 0, { timeout: 5000 });
      await helpers.mouseClick('#selector-tab');
      await checkSoon('selection mode turns on for the body pick', topState, (s) => s && s.on);
      const highlightedTag = () => inFrame(`(() => { const el = document.querySelector('.abchat-content-selector-highlight'); return el ? el.tagName : ''; })()`);
      await waitUntil(async () => {
        await mouse('mouseMoved', point.x - 4, point.y);
        await mouse('mouseMoved', point.x, point.y);
        return highlightedTag();
      }, (v) => typeof v === 'string' && v.length > 0, { timeout: 6000, interval: 300 });
      const onBody = await waitUntil(async () => {
        if ((await highlightedTag()) === 'BODY') return 'BODY';
        await mouse('mousePressed', point.x, point.y, 'left');
        await mouse('mouseReleased', point.x, point.y, 'left');
        return highlightedTag();
      }, (v) => v === 'BODY', { timeout: 6000, interval: 200 });
      check('left clicks climb to the frame\'s <body>', onBody === 'BODY', onBody);
      const counted = await inFrame(`(() => {
        const shown = (document.querySelector('.abchat-content-selector-tooltip-wordcount') || {}).textContent || '';
        const words = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, { acceptNode: (n) => {
          const p = n.parentElement;
          if (!p || p.closest('script, style, .abchat-content-selector-tooltip')) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        } });
        for (let n = walker.nextNode(); n; n = walker.nextNode()) words.push(...(n.nodeValue.match(/\\S+/g) || []));
        return { shown, own: words.length };
      })()`);
      check('the tooltip counts the frame\'s words and not its own', counted && counted.shown === counted.own + ' words', counted);
      if (shotDir) {
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot.result && shot.result.data) {
          const { writeFileSync } = await import('node:fs');
          writeFileSync(shotDir + '/frames-body-tooltip.png', Buffer.from(shot.result.data, 'base64'));
        }
      }
      await mouse('mousePressed', point.x, point.y, 'right');
      await mouse('mouseReleased', point.x, point.y, 'right');
      const bodyButtons = await waitUntil(menuButtons, (b) => Array.isArray(b) && b.length >= 3, { timeout: 5000 });
      const addRaw = Array.isArray(bodyButtons) ? bodyButtons.find((b) => b.text === 'Add raw HTML to chat') : null;
      if (addRaw) {
        const boxRaw = await chrome.send('DOM.getBoxModel', { nodeId: addRaw.nodeId }, frameSession);
        const qRaw = boxRaw.result.model.content;
        const xRaw = appRect.x + (qRaw[0] + qRaw[4]) / 2;
        const yRaw = appRect.y + (qRaw[1] + qRaw[5]) / 2;
        await mouse('mouseMoved', xRaw, yRaw);
        await mouse('mousePressed', xRaw, yRaw, 'left');
        await mouse('mouseReleased', xRaw, yRaw, 'left');
      }
      const rawChips = await checkSoon('"Add raw HTML to chat" on the frame\'s <body> adds one chip', chipList, (c) => Array.isArray(c) && c.length === 1, { timeout: 8000 });
      const rawContent = (rawChips && rawChips[0] && rawChips[0].content) || '';
      check('the raw chip holds the frame\'s page and none of the extension\'s own markup',
        /^<body/.test(rawContent) && /Business Starter/.test(rawContent) && !/abchat-|Right-click to add|Expanded capture/.test(rawContent),
        rawContent.slice(0, 600));
      check('and no empty class attribute left by the outline', !/class=""/.test(rawContent), (rawContent.match(/<[^>]*class=""[^>]*>/g) || []).slice(0, 5));
      const leftovers = await inFrame(`document.querySelectorAll('[class=""], .abchat-content-selector-highlight').length`);
      check('the frame\'s own elements keep no class attribute the outline added', leftovers === 0, leftovers);
    }
  } finally {
    await chrome.close();
  }
  return checks;
}

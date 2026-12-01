// Controls hidden by a scrolled container, through the real content scripts: a sidebar list scrolled
// part way, a table scrolled sideways, a card that clips what it holds, and a containers section
// whose expected answers come from the browser's own hit test (a transformed card, paint
// containment, a size container, slotted shadow DOM, a list drawn at half size). Such a control
// sits inside the window but out of sight, so it is off screen to page_observe and a look draws no
// box for it. A control that escapes its clip, a menu whose containing block is outside it or a
// fixed button, stays on screen. page_view judges a picture in a scrolled strip the same way, and
// press brings an off-screen control into view as click does.
//
// Checked against the extension before this change, by running this suite on a copy of HEAD: 10 of
// the 24 checks fail there. Hidden folders, refunds, the card's button, slotted and scaled buttons
// were listed as on screen; folders whose spot showed the paragraph under the list were counted
// as covered and left out even with include_offscreen; the look boxed the hidden ones; a press left
// its folder out of sight; and page_view cut the hidden tiles from the screen. The check that a
// press on a folder in sight scrolls nothing fails there only because the press before it left
// the next folder hidden. The app shell checks pass there too: its container fills the window,
// so the window's edge was already the right one. The size container case passes there as well;
// it guards against hiding a fixed control that Chrome lets escape, which the first version of
// this change did.
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, prepareExtension } from '../lib/panelPage.mjs';

const byName = (r) => {
  const map = new Map();
  (r && Array.isArray(r.items) ? r.items : []).forEach((i) => { if (i.name) map.set(i.name, i); });
  return map;
};
const isOff = (item) => !!(item && item.state && item.state.offscreen);
const isCovered = (item) => !!(item && item.state && item.state.covered);

// Which controls a person sees: those whose box overlaps the inside of the container that clips
// them, and every control that escapes its clip.
const GROUND_TRUTH = `(() => {
  const inside = (el, box) => { const r = el.getBoundingClientRect(); return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom; };
  const clientBox = (el) => { const r = el.getBoundingClientRect(); const left = r.left + el.clientLeft; const top = r.top + el.clientTop; return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight }; };
  const out = {};
  const nav = document.getElementById('folders');
  const navBox = clientBox(nav);
  out.navBox = navBox;
  nav.querySelectorAll('button').forEach((b) => { out[b.textContent] = inside(b, navBox); });
  const orders = document.getElementById('orders-scroll');
  const ordersBox = clientBox(orders);
  orders.querySelectorAll('button').forEach((b) => { out[b.textContent] = inside(b, ordersBox); });
  out['Menu choice A'] = true;
  out['Menu choice B'] = true;
  out['Chat with us'] = true;
  out['Hidden by card'] = false;
  // The containers section: whatever the browser's own hit test finds at the control's centre.
  // These cover a transformed card, paint containment, a size container, slotted shadow DOM and a
  // list drawn at half size, so the expected answer does not depend on this file's reading of CSS.
  document.querySelectorAll('[data-truth="hit"]').forEach((b) => {
    const r = b.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = cx >= 0 && cy >= 0 && cx <= innerWidth && cy <= innerHeight ? document.elementFromPoint(cx, cy) : null;
    out[b.textContent] = !!hit && (hit === b || b.contains(hit));
  });
  const gallery = document.getElementById('gallery');
  out.galleryBox = clientBox(gallery);
  return out;
})()`;
const NON_CONTROL_KEYS = ['navBox', 'galleryBox'];

export async function run({ extPath, urls }) {
  const pageUrl = urls.clipped;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    // Advanced automation on, as for a user who allowed it: press sends a real key.
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatAutomationEnabled: true, abchatAutomationEnabledTs: Date.now() }, () => r(true)))`);
    const page = await openPage(ext, pageUrl);
    await activateTab(ext, pageUrl);
    await wait(500);
    const observe = (args) => ext.callTool(pageUrl, 'page_observe', args || {});
    const truth = await chrome.evaluate(page, GROUND_TRUTH);
    const names = Object.keys(truth).filter((k) => !NON_CONTROL_KEYS.includes(k));
    const shown = names.filter((n) => truth[n]);
    const hidden = names.filter((n) => !truth[n]);

    // ---- the default list holds what a person sees, and nothing a container hides ----
    const first = byName(await observe({ max_items: 200 }));
    const missing = shown.filter((n) => !first.has(n));
    const leaked = hidden.filter((n) => first.has(n));
    check('the fixture hides some folders above and below the list, and the refunds to the right of the table',
      hidden.includes('Folder 3') && hidden.includes('Folder 25') && hidden.includes('Refund order 1') && shown.includes('Folder 10') && shown.includes('View order 1'), { shown, hidden });
    // What the browser decided for the containers section, so a change in Chrome's rules shows up
    // here rather than as a puzzling failure below.
    check('the browser hides the fixed control in the transformed card, the button under paint containment, slotted 3 and 4, and scaled 6 on, and shows the fixed control in the size container',
      ['Fixed in transformed card', 'Below paint box', 'Slotted 3', 'Slotted 4', 'Scaled 6', 'Scaled 12'].every((n) => truth[n] === false)
        && ['Fixed in container', 'Slotted 1', 'Slotted 2', 'Scaled 1', 'Scaled 5'].every((n) => truth[n] === true),
      ['Fixed in transformed card', 'Below paint box', 'Fixed in container', 'Slotted 1', 'Slotted 2', 'Slotted 3', 'Scaled 1', 'Scaled 5', 'Scaled 6'].map((n) => n + ': ' + truth[n]));
    check('the default list holds every control a person sees', missing.length === 0, missing);
    check('the default list holds no control a scrolled container hides', leaked.length === 0, leaked);
    check('a menu whose containing block is outside the clip, and a fixed button inside one, are listed as on screen',
      ['Menu choice A', 'Chat with us'].every((n) => first.has(n) && !isOff(first.get(n))), ['Menu choice A', 'Chat with us'].map((n) => first.get(n)));

    // ---- with include_offscreen, a hidden control is off screen, never covered ----
    const allResult = await observe({ include_offscreen: true, max_items: 200 });
    const all = byName(allResult);
    const wrongFlag = names.filter((n) => all.has(n) && isOff(all.get(n)) === truth[n]);
    check('include_offscreen lists every control', names.every((n) => all.has(n)), names.filter((n) => !all.has(n)));
    check('each control is flagged offscreen exactly when a person cannot see it', wrongFlag.length === 0, wrongFlag.map((n) => ({ n, state: all.get(n) && all.get(n).state, seen: truth[n] })));
    check('no hidden control is reported as covered', !hidden.some((n) => isCovered(all.get(n))), hidden.filter((n) => isCovered(all.get(n))));
    check('a page with no overlay counts nothing as covered by one', allResult && allResult.counts && allResult.counts.covered_by_overlay === 0, allResult && allResult.counts);

    // ---- a look boxes only what is in sight, inside its container ----
    const refs = Array.from(all.values()).map((i) => i.ref);
    const look = await ext.callTool(pageUrl, '__page_look__', { refs });
    const boxedNames = new Set((look && Array.isArray(look.labels) ? look.labels : []).map((l) => Array.from(all.values()).find((i) => i.ref === l.ref)).filter(Boolean).map((i) => i.name));
    check('the look boxes no control a container hides', look && look.ok && !hidden.some((n) => boxedNames.has(n)), { error: look && look.error, boxedHidden: hidden.filter((n) => boxedNames.has(n)) });
    check('the look boxes the folders and orders in sight', ['Folder 10', 'View order 1', 'Menu choice A'].every((n) => boxedNames.has(n)), Array.from(boxedNames));
    const navBox = truth.navBox;
    const folderBoxes = (look && Array.isArray(look.labels) ? look.labels : []).filter((l) => /^Folder /.test((Array.from(all.values()).find((i) => i.ref === l.ref) || {}).name || ''));
    check('every folder box lies inside the list, cut at its edge', folderBoxes.length > 0 && folderBoxes.every((b) => b.y >= navBox.top - 1 && b.y + b.height <= navBox.bottom + 1),
      { navBox, folderBoxes });

    // ---- acting on a hidden control brings it into sight ----
    const folder25 = all.get('Folder 25');
    const acted = await ext.callTool(pageUrl, 'page_act', { action: 'click', ref: folder25 && folder25.ref });
    await checkSoon('a click on a folder scrolled out of the list reaches it', () => chrome.evaluate(page, `document.getElementById('clicked').textContent`), (v) => v === 'Folder 25');
    const after = byName(acted);
    check('after the click, the folder is in the result and on screen', after.has('Folder 25') && !isOff(after.get('Folder 25')), acted && { ok: acted.ok, error: acted.error, item: after.get('Folder 25') });
    const lookAfter = await ext.callTool(pageUrl, '__page_look__', { refs: Array.from(after.values()).map((i) => i.ref) });
    const navAfter = (await chrome.evaluate(page, GROUND_TRUTH)).navBox;
    const box25 = lookAfter && Array.isArray(lookAfter.labels) ? lookAfter.labels.find((l) => l.ref === (after.get('Folder 25') || {}).ref) : null;
    check('the look after the click boxes the folder inside the list', !!box25 && box25.y >= navAfter.top - 1 && box25.y + box25.height <= navAfter.bottom + 1, { box25, navAfter });

    // The way the look's note offers to see a hidden control: scroll to its ref.
    const again = byName(await observe({ include_offscreen: true, max_items: 200 }));
    const folder3 = again.get('Folder 3');
    const scrolled = byName(await ext.callTool(pageUrl, 'page_act', { action: 'scroll', ref: folder3 && folder3.ref }));
    check('page_act scroll on a folder scrolled out of the list brings it on screen', isOff(folder3) && scrolled.has('Folder 3') && !isOff(scrolled.get('Folder 3')),
      { before: folder3, after: scrolled.get('Folder 3') });

    // press with a ref brings an off-screen control into view before the key, as click does, so a
    // look after it shows the control. Enter on a focused button clicks it.
    const beforePress = byName(await observe({ include_offscreen: true, max_items: 200 }));
    const folder27 = beforePress.get('Folder 27');
    const pressedResult = await ext.callTool(pageUrl, 'page_act', { action: 'press', ref: folder27 && folder27.ref, keys: 'Enter' });
    const pressed = byName(pressedResult);
    await checkSoon('Enter pressed on a folder scrolled out of the list reaches it', () => chrome.evaluate(page, `document.getElementById('clicked').textContent`), (v) => v === 'Folder 27');
    check('after the press, the folder is on screen', isOff(folder27) && pressed.has('Folder 27') && !isOff(pressed.get('Folder 27')),
      { before: folder27, after: pressed.get('Folder 27'), ok: pressedResult && pressedResult.ok, error: pressedResult && pressedResult.error });
    const folder28 = pressed.get('Folder 28');
    const scrollTopBefore = await chrome.evaluate(page, `document.getElementById('folders').scrollTop`);
    await ext.callTool(pageUrl, 'page_act', { action: 'press', ref: folder28 && folder28.ref, keys: 'Shift' });
    const scrollTopAfter = await chrome.evaluate(page, `document.getElementById('folders').scrollTop`);
    check('a press on a folder already in sight scrolls nothing', !!folder28 && !isOff(folder28) && scrollTopBefore === scrollTopAfter, { folder28, scrollTopBefore, scrollTopAfter });

    // ---- page_view judges a picture in a scrolled strip the same way ----
    const tile = (r, alt) => (r && Array.isArray(r.items) ? r.items.find((i) => i.meta && i.meta.alt === alt) : undefined);
    const galleryBox = truth.galleryBox;
    const viewed = await ext.callTool(pageUrl, '__page_view_collect__', { scope: 'screen', kind: 'images', max: 9 });
    const tile2 = tile(viewed, 'Tile 2');
    check('page_view cuts the tile in sight from the screen, inside the strip',
      !!tile2 && tile2.source === 'screen' && tile2.crop.x >= galleryBox.left - 1 && tile2.crop.x + tile2.crop.width <= galleryBox.right + 1,
      { error: viewed && viewed.error, tile2, galleryBox });
    check('page_view leaves out the tile scrolled out of the strip and counts it off screen',
      viewed && viewed.ok && !tile(viewed, 'Tile 1') && viewed.counts && viewed.counts.offScreen >= 1,
      viewed && { error: viewed.error, items: (viewed.items || []).map((i) => [i.meta && i.meta.alt, i.source]), counts: viewed.counts });
    const viewedPage = await ext.callTool(pageUrl, '__page_view_collect__', { scope: 'page', kind: 'images', max: 9 });
    const tile1 = tile(viewedPage, 'Tile 1');
    check('with scope page, the hidden tile is downloaded from its address, not cut from the screen',
      !!tile1 && tile1.source === 'url' && /tile-1\.svg$/.test(tile1.url || ''), tile1);

    // ---- timing on an app shell: 3,000 controls 24 deep in a scrolling container ----
    const bigUrl = pageUrl + '?big=1';
    const big = await openPage(ext, bigUrl);
    await activateTab(ext, bigUrl);
    await wait(500);
    const bigTruth = await chrome.evaluate(big, `Array.from(document.querySelectorAll('#shell button')).filter((b) => { const r = b.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }).length`);
    const times = [];
    let bigResult = null;
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      bigResult = await ext.callTool(bigUrl, 'page_observe', { include_offscreen: true, max_items: 200 });
      times.push(Date.now() - t0);
    }
    times.sort((a, b) => a - b);
    console.log('info clippedControls                   page_observe include_offscreen on 3,000 shell controls: ' + times.join(' / ') + ' ms');
    check('on the app shell, in_viewport counts the shell buttons in sight', bigResult && bigResult.counts && bigResult.counts.in_viewport === bigTruth, { counts: bigResult && bigResult.counts, bigTruth });

    // The same shell with about a thousand controls in sight, each of whose 24 ancestors the
    // snapshot reads. Timings are reported, never checked, since they depend on the machine.
    const denseUrl = pageUrl + '?big=1&dense=1';
    const dense = await openPage(ext, denseUrl);
    await activateTab(ext, denseUrl);
    await wait(500);
    const denseTruth = await chrome.evaluate(dense, `Array.from(document.querySelectorAll('#shell button')).filter((b) => { const r = b.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth; }).length`);
    const denseTimes = [];
    let denseResult = null;
    for (let i = 0; i < 3; i++) {
      const t0 = Date.now();
      denseResult = await ext.callTool(denseUrl, 'page_observe', { max_items: 200 });
      denseTimes.push(Date.now() - t0);
    }
    denseTimes.sort((a, b) => a - b);
    console.log('info clippedControls                   page_observe with ' + denseTruth + ' shell controls in sight: ' + denseTimes.join(' / ') + ' ms');
    check('on the dense shell, in_viewport counts the shell buttons in sight', denseResult && denseResult.counts && denseResult.counts.in_viewport === denseTruth, { counts: denseResult && denseResult.counts, denseTruth });
    return checks;
  } finally {
    await chrome.close();
  }
}

// Rules for running the page tools inside a page's iframes (background/frameRules.js), and the
// script list the worker loads into a frame (background/frameCopies.js).
//
// Mostly new rules. Two cases guard against a mistake that fails without an error and were checked
// against the code before this change: the debugger fallback's ref range no longer swallows a
// frame's refs (isCrossFrameRef(1000001) was true), and the frame script list keeps the manifest's
// order. Run with:
//
//   node --test tests/

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const rules = require('../background/frameRules.js');
const crossFrameAx = require('../background/crossFrameAx.js');

const root = path.join(__dirname, '..');
const frameA = { slot: 1, frameId: 7, origin: 'https://payments.example.com' };
const frameB = { slot: 2, frameId: 9, origin: 'https://widgets.example.org' };

test('a ref names its frame by its block of a million', () => {
  assert.strictEqual(rules.slotForRef(42), 0);
  assert.strictEqual(rules.slotForRef(100001), 0, 'the debugger fallback range is the top frame\'s business');
  assert.strictEqual(rules.slotForRef(999999), 0);
  assert.strictEqual(rules.slotForRef(1000000), 1);
  assert.strictEqual(rules.slotForRef(1000042), 1);
  assert.strictEqual(rules.slotForRef(2000001), 2);
  assert.strictEqual(rules.slotForRef('1000001'), 1, 'a ref passed as a string still routes');
  assert.strictEqual(rules.slotForRef(0), 0);
  assert.strictEqual(rules.slotForRef(-5), 0);
  assert.strictEqual(rules.slotForRef(1.5), 0);
  assert.strictEqual(rules.refBaseForSlot(3), 3000000);
  assert.strictEqual(rules.refBaseForSlot(0), 0);
});

test('the debugger fallback leaves a frame copy\'s refs alone', () => {
  assert.strictEqual(crossFrameAx.isCrossFrameRef(100001), true);
  assert.strictEqual(crossFrameAx.isCrossFrameRef(999999), true);
  // Before this change every ref from 100000 up was taken by the fallback.
  assert.strictEqual(crossFrameAx.isCrossFrameRef(1000001), false);
  assert.strictEqual(crossFrameAx.isCrossFrameRef(rules.FRAME_REF_BASE), false);
});

test('a call runs in the one frame its refs belong to', () => {
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'click', ref: 12 }), { slot: 0 });
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'click', ref: 1000012 }), { slot: 1 });
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'drag', ref: 2000003, to_ref: 2000009 }), { slot: 2 });
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'press', keys: 'Enter', ref: 0 }), { slot: 0 });
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'fill', fields: [{ ref: 1000004, text: 'a' }, { ref: 1000005, text: 'b' }] }), { slot: 1 });
  // Without refs in refsOfCall a bulk click on a frame's controls went to the top frame, which
  // reported every ref unknown; this line fails on the code before click_each.
  assert.deepStrictEqual(rules.routeOfCall('page_act', { action: 'click_each', refs: [1000006, 1000007, 1000008] }), { slot: 1 });
  assert.deepStrictEqual(rules.routeOfCall('page_observe', {}), { slot: 0 });
  assert.deepStrictEqual(rules.routeOfCall('page_observe', { within: 1000020 }), { slot: 1 });
  assert.deepStrictEqual(rules.routeOfCall('page_observe', { after: 31 }), { slot: 0 });
  assert.deepStrictEqual(rules.routeOfCall('page_read', { mode: 'content' }), { slot: 0 });
});

test('a call naming two parts of the page is refused', () => {
  assert.ok(rules.routeOfCall('page_act', { action: 'drag', ref: 12, to_ref: 1000012 }).error);
  assert.ok(rules.routeOfCall('page_act', { action: 'fill', fields: [{ ref: 1000004, text: 'a' }, { ref: 2000004, text: 'b' }] }).error);
  assert.ok(rules.routeOfCall('page_act', { action: 'fill', fields: [{ ref: 100004, text: 'a' }, { ref: 1000004, text: 'b' }] }).error,
    'a debugger-fallback ref and a frame copy ref are two parts');
  assert.ok(rules.routeOfCall('page_act', { action: 'click_each', refs: [12, 1000012] }).error);
});

test('only keys that type a character count as typing', () => {
  ['a', '4', 'Shift+4', 'shift+a', 'Shift++', '+'].forEach((key) => assert.strictEqual(rules.isTypingKeyCombo(key), true, key));
  ['Enter', 'Tab', 'Escape', 'ArrowDown', 'Space', 'Ctrl+A', 'Meta+v', 'Alt+4', '', null, undefined].forEach((key) =>
    assert.strictEqual(rules.isTypingKeyCombo(key), false, String(key)));
});

test('a payment frame allows reading and clicking, never data entry', () => {
  ['type', 'fill', 'select'].forEach((action) => assert.ok(rules.paymentFrameRefusal({ action }), action));
  assert.ok(rules.paymentFrameRefusal({ action: 'press', keys: '7' }));
  assert.ok(rules.paymentFrameRefusal({ action: 'PRESS', keys: 'Shift+a' }));
  assert.strictEqual(rules.paymentFrameRefusal({ action: 'press', keys: 'Enter' }), '');
  assert.strictEqual(rules.paymentFrameRefusal({ action: 'press', keys: 'Tab' }), '');
  ['click', 'hover', 'scroll', 'drag'].forEach((action) => assert.strictEqual(rules.paymentFrameRefusal({ action }), '', action));
  assert.match(rules.paymentFrameRefusal({ action: 'type' }), /nothing was sent/);
});

test('only frames covering a real share of the window are read', () => {
  assert.strictEqual(rules.shouldReadFrame({ fraction: 0.6, rect: { width: 900, height: 1134 } }), true);
  assert.strictEqual(rules.shouldReadFrame({ fraction: 0.15, rect: { width: 400, height: 400 } }), true);
  assert.strictEqual(rules.shouldReadFrame({ fraction: 0.047, rect: { width: 300, height: 250 } }), false, 'a 300x250 ad');
  assert.strictEqual(rules.shouldReadFrame({ fraction: 0.5, rect: { width: 2000, height: 40 } }), false, 'a thin strip');
  assert.strictEqual(rules.shouldReadFrame(null), false);
});

test('frames are named by site, and a frame with no address of its own says so', () => {
  assert.strictEqual(rules.frameLabel(frameA), 'payments.example.com');
  assert.strictEqual(rules.frameLabel({ origin: 'null' }), 'an inline frame');
  assert.strictEqual(rules.frameLabel({}), 'an inline frame');
});

test('page_read content appends each frame under its own header', () => {
  const top = { ok: true, mode: 'content', truncated: false, text: '[EXTERNAL CONTENT]\nPage\n[END EXTERNAL CONTENT]', embedded_region_note: 'x' };
  const merged = rules.mergeReadContent(top, [
    { frame: frameA, result: { ok: true, text: '[EXTERNAL CONTENT]\nTransactions\n[END EXTERNAL CONTENT]', more_content_below: true } },
    { frame: frameB, result: { ok: false, error: 'nope' } }
  ]);
  const text = merged.result.text;
  assert.ok(text.indexOf('Page') < text.indexOf('[Embedded frame from payments.example.com'));
  assert.ok(text.indexOf('[Embedded frame from payments.example.com') < text.indexOf('Transactions'));
  assert.match(text, /loads more as it scrolls/);
  assert.ok(text.indexOf('widgets.example.org') === -1, 'a frame that failed adds nothing');
  assert.deepStrictEqual(merged.read, [frameA]);
  assert.strictEqual(merged.result.truncated, false);
  assert.strictEqual(top.text.indexOf('Transactions'), -1, 'the top result is not changed in place');
});

test('page_read content stays within the single-page limit', () => {
  const top = { ok: true, text: 'x'.repeat(900) };
  const cut = rules.mergeReadContent(top, [{ frame: frameA, result: { ok: true, text: 'y'.repeat(5000) } }], 2000);
  assert.ok(cut.result.text.length <= 2000);
  assert.strictEqual(cut.result.truncated, true);
  const full = rules.mergeReadContent({ ok: true, text: 'x'.repeat(1950) }, [{ frame: frameA, result: { ok: true, text: 'y'.repeat(50) } }], 2000);
  assert.match(full.result.text, /was left out because the page text reached the 2000-character limit/);
  assert.strictEqual(full.result.truncated, true);
  assert.deepStrictEqual(full.read, []);
});

test('find_text keeps the page\'s matches first and tags a frame\'s', () => {
  const top = { ok: true, mode: 'find_text', count: 2, actionable: 1, matches: [{ snippet: 'a', ref: 3 }, { snippet: 'b' }] };
  const merged = rules.mergeFindText(top, [
    { frame: frameA, result: { ok: true, matches: [{ snippet: 'c', ref: 1000002 }, { snippet: 'd', ref: 1000003 }] } }
  ], 3);
  assert.deepStrictEqual(merged.result.matches.map((m) => m.snippet), ['a', 'b', 'c']);
  assert.strictEqual(merged.result.matches[2].frame, 'payments.example.com');
  assert.strictEqual(merged.result.matches[0].frame, undefined);
  assert.strictEqual(merged.result.count, 3);
  assert.strictEqual(merged.result.actionable, 2);
});

test('selection falls back to a frame only when the page has none', () => {
  const withTop = rules.mergeSelection({ ok: true, selected: true, text: 'top' }, [{ frame: frameA, result: { ok: true, selected: true, text: 'f' } }]);
  assert.strictEqual(withTop.result.text, 'top');
  const fromFrame = rules.mergeSelection({ ok: true, selected: false, text: '' }, [{ frame: frameA, result: { ok: true, selected: true, text: 'f' } }]);
  assert.strictEqual(fromFrame.result.text, 'f');
  assert.strictEqual(fromFrame.result.frame, 'payments.example.com');
});

test('page_observe adds a frame\'s controls, counts and left-out summary', () => {
  const top = {
    ok: true, items: [{ ref: 1, role: 'link' }], returned: 1, truncated: false,
    counts: { total_interactive: 1, visible: 1, in_viewport: 1, covered_by_overlay: 0 }, note: 'top note'
  };
  const merged = rules.mergeObserve(top, [{
    frame: frameA,
    result: {
      ok: true, items: [{ ref: 1000001, role: 'button' }, { ref: 1000002, role: 'textbox' }], truncated: true,
      counts: { total_interactive: 40, visible: 30, in_viewport: 30, covered_by_overlay: 2 },
      omitted: { count: 38, regions: [{ ref: 1000050, kind: 'grid' }], continue_with: { after: 1000002 } },
      note: 'frame note'
    }
  }]);
  const r = merged.result;
  assert.deepStrictEqual(r.items.map((i) => i.ref), [1, 1000001, 1000002]);
  assert.strictEqual(r.returned, 3);
  assert.deepStrictEqual(r.counts, { total_interactive: 41, visible: 31, in_viewport: 31, covered_by_overlay: 2 });
  assert.strictEqual(r.truncated, true);
  assert.strictEqual(r.omitted.count, 38);
  assert.deepStrictEqual(r.omitted.continue_with, { after: 1000002 }, 'continuing leads back into the frame');
  assert.deepStrictEqual(r.frames, [{ frame: 'payments.example.com', listed: 2 }]);
  assert.strictEqual(r.note, 'top note frame note');
  assert.strictEqual(top.items.length, 1, 'the top result is not changed in place');
});

test('two cut parts combine their left-out summaries', () => {
  const merged = rules.mergeObserve(
    { ok: true, items: [], truncated: true, omitted: { count: 5, inside: { ref: 9 }, regions: [{ ref: 9 }], continue_with: { after: 4 } } },
    [{ frame: frameA, result: { ok: true, items: [], truncated: true, omitted: { count: 7, regions: [{ ref: 1000009 }], other: 2 } } }]
  ).result;
  assert.strictEqual(merged.omitted.count, 12);
  assert.deepStrictEqual(merged.omitted.regions.map((x) => x.ref), [9, 1000009]);
  assert.strictEqual(merged.omitted.inside, undefined, 'one region no longer holds every left-out control');
  assert.deepStrictEqual(merged.omitted.continue_with, { after: 4 });
  assert.strictEqual(merged.omitted.other, 2);
});

test('a region a frame copy read loses its unreadable note', () => {
  const regions = [{ origin: 'https://payments.example.com' }, { origin: 'https://other.example.net' }];
  assert.deepStrictEqual(rules.regionsNotRead(regions, [frameA]), [{ origin: 'https://other.example.net' }]);
  assert.deepStrictEqual(rules.regionsNotRead(regions, []), regions);
});

test('a frame\'s box and point move into the top window and stay where the frame shows', () => {
  const offset = { x: 200, y: 100 };
  const clip = { x: 200, y: 100, width: 600, height: 400 };
  const viewport = { width: 1000, height: 800 };
  assert.deepStrictEqual(rules.placeFrameBox({ ref: 1000001, x: 10, y: 20, width: 50, height: 30 }, offset, clip, viewport),
    { ref: 1000001, x: 210, y: 120, width: 50, height: 30 });
  assert.strictEqual(rules.placeFrameBox({ ref: 1000002, x: 10, y: 450, width: 50, height: 30 }, offset, clip, viewport), null,
    'below the visible part of the frame');
  const partly = rules.placeFrameBox({ ref: 1000003, x: 580, y: 10, width: 40, height: 20 }, offset, clip, viewport);
  assert.ok(partly && partly.x + partly.width <= 800, 'cut at the frame edge');
  assert.deepStrictEqual(rules.placeFramePoint(5, 5, offset, clip, viewport), { x: 205, y: 105 });
  assert.strictEqual(rules.placeFramePoint(5, 450, offset, clip, viewport), null);
  assert.strictEqual(rules.placeFramePoint(5, 5, { x: 1000, y: 0 }, null, viewport), null, 'outside the window');
});

// The fourth script list: what the worker loads into a frame. A missing file is undefined in the
// frame with no error, and a file loaded before one it reads finds nothing.
function listFromSource(file, name) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const match = new RegExp('var ' + name + ' = \\[([\\s\\S]*?)\\];').exec(source);
  assert.ok(match, name + ' not found in ' + file);
  return Array.from(match[1].matchAll(/'([^']+)'/g)).map((m) => m[1]);
}

test('every file loaded into a frame exists, in the manifest\'s order', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const bundle = manifest.content_scripts.find((entry) => (entry.js || []).indexOf('content/main.js') !== -1).js;
  const lists = [
    listFromSource('background/frameCopies.js', 'FRAME_TOOL_FILES_FOR_FRAME_COPIES'),
    listFromSource('background/frameCopies.js', 'FRAME_SELECTOR_FILES_FOR_FRAME_COPIES'),
    listFromSource('background/frameCopies.js', 'FRAME_SELECTOR_CAPTURE_FILES_FOR_FRAME_COPIES')
  ];
  lists.forEach((list) => {
    list.forEach((file) => assert.ok(fs.existsSync(path.join(root, file)), file + ' is missing'));
    const inBundle = list.filter((file) => bundle.indexOf(file) !== -1);
    const bundleOrder = inBundle.slice().sort((a, b) => bundle.indexOf(a) - bundle.indexOf(b));
    assert.deepStrictEqual(inBundle, bundleOrder, 'frame files out of the manifest\'s order');
  });
  const tools = lists[0];
  assert.strictEqual(tools[0], 'content/staleCopyRelease.js', 'the stale-copy sweep loads first');
  assert.strictEqual(tools[tools.length - 1], 'content/frameMain.js', 'frameMain marks the copy ready, so it loads last');
  assert.ok(tools.indexOf('tools/flattenedContent.js') !== -1, 'page_read content reads the flattener');
  assert.ok(tools.indexOf('content/pageToolRunner.js') > tools.indexOf('agent/toolExec.js'));
});

test('the frame-only files stay out of the manifest and the injection list', () => {
  const manifestText = fs.readFileSync(path.join(root, 'manifest.json'), 'utf8');
  const injectionText = fs.readFileSync(path.join(root, 'background/tabMessaging.js'), 'utf8');
  ['content/frameMain.js', 'content/frameSelector.js'].forEach((file) => {
    assert.strictEqual(manifestText.indexOf(file), -1, file + ' must not run in the top frame from the manifest');
    assert.strictEqual(injectionText.indexOf(file), -1, file + ' must not be in the top-frame injection list');
  });
  assert.ok(manifestText.indexOf('content/pageToolRunner.js') !== -1);
  assert.ok(injectionText.indexOf('content/pageToolRunner.js') !== -1);
});

// Pairing frames with their <iframe> elements. Chrome has no chrome.runtime.getFrameId in a content
// script or an executeScript function (checked in Chrome 158), so the first version of
// background/frameCopies.js found no frame at all and tests/browser/extension/frames.mjs failed 10
// of its first 22 checks. These cases pin the pairing that replaced it.
function snap(frameId, extra) {
  return Object.assign({ frameId, origin: '', href: '', name: '', width: 0, height: 0, ancestors: [], paymentDelegated: false, children: [] }, extra);
}
function child(extra) {
  return Object.assign({ src: '', origin: '', name: '', payment: false, rect: { x: 0, y: 0, width: 0, height: 0 }, width: 0, height: 0, fraction: 0.5 }, extra);
}
const topOrigin = 'https://admin.example.com';
const payOrigin = 'https://payments.example.com';
const billingChild = child({ src: payOrigin + '/timeline', origin: payOrigin, payment: true, rect: { x: 200, y: 150, width: 900, height: 1134 }, width: 900, height: 1134 });
const adChild = child({ src: 'https://ads.example.net/slot', origin: 'https://ads.example.net', rect: { x: 1200, y: 150, width: 300, height: 250 }, width: 300, height: 250 });
const topSnap = snap(0, { origin: topOrigin, href: topOrigin + '/billing', width: 1600, height: 900, children: [billingChild, adChild] });
const billingSnap = snap(4, { origin: payOrigin, href: payOrigin + '/timeline', width: 900, height: 1134, ancestors: [topOrigin], paymentDelegated: true,
  children: [child({ src: payOrigin + '/card', origin: payOrigin, rect: { x: 20, y: 600, width: 400, height: 200 }, width: 400, height: 200 })] });
const adSnap = snap(6, { origin: 'https://ads.example.net', href: 'https://ads.example.net/slot', width: 300, height: 250, ancestors: [topOrigin] });
const cardSnap = snap(9, { origin: payOrigin, href: payOrigin + '/card', width: 400, height: 200, ancestors: [payOrigin, topOrigin] });

test('each frame is paired with its <iframe> by size and address, nested ones too', () => {
  const tree = rules.buildFrameTree([topSnap, billingSnap, adSnap, cardSnap]);
  assert.strictEqual(tree[4].parentFrameId, 0);
  assert.strictEqual(tree[4].child, billingChild);
  assert.strictEqual(tree[4].childIndex, 0);
  assert.strictEqual(tree[6].childIndex, 1);
  assert.strictEqual(tree[9].parentFrameId, 4, 'the card form sits inside the billing frame');
  assert.strictEqual(tree[0], undefined, 'the top frame has no <iframe>');
  [4, 6, 9].forEach((id) => assert.strictEqual(tree[id].ambiguous, false));
});

test('a frame whose window matches no <iframe> is left unpaired', () => {
  const resized = snap(4, Object.assign({}, billingSnap, { frameId: 4, width: 640 }));
  const tree = rules.buildFrameTree([topSnap, resized]);
  assert.strictEqual(tree[4], undefined);
  assert.strictEqual(rules.chainToFrame(tree, 4), null);
});

test('twin frames are paired but marked ambiguous, and have no place on screen', () => {
  const twin = (x) => child({ src: 'https://widgets.example.org/w', origin: 'https://widgets.example.org', rect: { x, y: 0, width: 400, height: 300 }, width: 400, height: 300, payment: x > 500 });
  const top = snap(0, { origin: topOrigin, width: 1600, height: 900, children: [twin(0), twin(800)] });
  const a = snap(3, { origin: 'https://widgets.example.org', href: 'https://widgets.example.org/w', width: 400, height: 300, ancestors: [topOrigin] });
  const tree = rules.buildFrameTree([top, a]);
  assert.strictEqual(tree[3].ambiguous, true);
  assert.strictEqual(tree[3].candidatesPayment, true);
  assert.strictEqual(rules.chainToFrame(tree, 3), null);
  assert.strictEqual(rules.paymentOfFrame([top, a], tree, 3), true, 'one twin may take payments, so both count');
});

test('the address decides between two <iframe> elements of the same size', () => {
  const left = child({ src: 'https://a.example/x', origin: 'https://a.example', rect: { x: 0, y: 0, width: 400, height: 300 }, width: 400, height: 300 });
  const right = child({ src: 'https://b.example/y', origin: 'https://b.example', rect: { x: 800, y: 0, width: 400, height: 300 }, width: 400, height: 300, payment: true });
  const top = snap(0, { origin: topOrigin, width: 1600, height: 900, children: [left, right] });
  const b = snap(5, { origin: 'https://b.example', href: 'https://b.example/y', width: 400, height: 300, ancestors: [topOrigin] });
  const tree = rules.buildFrameTree([top, b]);
  assert.strictEqual(tree[5].child, right);
  assert.strictEqual(tree[5].ambiguous, false);
});

test('a nested frame is placed by adding each <iframe>\'s box, and clipped by each frame around it', () => {
  const tree = rules.buildFrameTree([topSnap, billingSnap, adSnap, cardSnap]);
  const chain = rules.chainToFrame(tree, 9);
  assert.deepStrictEqual(chain.map((link) => link.frameId), [4, 9]);
  const placed = rules.placementFromChain(chain, { width: 1600, height: 900 });
  assert.deepStrictEqual(placed.offset, { x: 220, y: 750 });
  assert.deepStrictEqual(placed.clip, { x: 220, y: 750, width: 400, height: 150 }, 'the window\'s bottom edge cuts the card form');
  assert.deepStrictEqual(placed.viewport, { width: 1600, height: 900 });
});

test('a payment frame is known by its own policy, its <iframe>, or a frame around it', () => {
  const all = [topSnap, billingSnap, adSnap, cardSnap];
  const tree = rules.buildFrameTree(all);
  assert.strictEqual(rules.paymentOfFrame(all, tree, 4), true);
  assert.strictEqual(rules.paymentOfFrame(all, tree, 9), true, 'inside a payment frame');
  assert.strictEqual(rules.paymentOfFrame(all, tree, 6), false);
  assert.strictEqual(rules.paymentOfFrame(all, tree, 77), true, 'a frame that is not there counts, to be safe');

  const onlyPolicy = [topSnap, snap(4, Object.assign({}, billingSnap, { frameId: 4, width: 640 }))];
  assert.strictEqual(rules.paymentOfFrame(onlyPolicy, rules.buildFrameTree(onlyPolicy), 4), true, 'unpaired, but its policy says so');

  const plainBilling = Object.assign({}, billingSnap, { paymentDelegated: false });
  const plainTop = Object.assign({}, topSnap, { children: [Object.assign({}, billingChild, { payment: false }), adChild] });
  const unpairedCard = Object.assign({}, cardSnap, { width: 10 });
  const mixed = [plainTop, plainBilling, adSnap, unpairedCard];
  assert.strictEqual(rules.paymentOfFrame(mixed, rules.buildFrameTree(mixed), 9), false, 'nothing around it may take payments');
  const payingTop = Object.assign({}, topSnap, { children: [billingChild, adChild] });
  const withPayingParent = [payingTop, plainBilling, adSnap, unpairedCard];
  assert.strictEqual(rules.paymentOfFrame(withPayingParent, rules.buildFrameTree(withPayingParent), 9), true,
    'unpaired, inside a frame of its parent\'s origin that may take payments');
});

// The video tool's page calls. Before this change a player embedded in a frame was never found, and
// the tool told the model to open the video on its own page. Checked against a version that searched
// frames only when the top frame had no video, which picked a small muted preview over the lesson
// embedded beside it, and against page_read's size rule, which skipped a standard 560x315 embed.
test('a page video call searches frames only when one may hold a bigger player, and numbers all videos together', function () {
  assert.strictEqual(rules.mayHoldVideoPlayer({ rect: { width: 560, height: 315 }, fraction: 0.11 }), true, 'a standard embed on a laptop');
  assert.strictEqual(rules.mayHoldVideoPlayer({ rect: { width: 300, height: 100 } }), false, 'a banner');

  const watchPage = { videos: [{ area: 1280 * 720 }], frames: [{ area: 300 * 250, width: 300, height: 250 }] };
  assert.strictEqual(rules.pageVideoNeedsFrames(watchPage), false, 'a video page with a small ad frame stays in the top frame');
  assert.strictEqual(rules.pageVideoNeedsFrames({ videos: [{ area: 500 }], frames: [] }, 3), false, 'no frame to search');
  const coursePage = { videos: [{ area: 300 * 170 }], frames: [{ area: 900 * 506, width: 900, height: 506 }] };
  assert.strictEqual(rules.pageVideoNeedsFrames(coursePage), true, 'a muted preview beside a bigger embedded lesson');
  assert.strictEqual(rules.pageVideoNeedsFrames({ videos: [], frames: [{ area: 560 * 315, width: 560, height: 315 }] }), true);
  assert.strictEqual(rules.pageVideoNeedsFrames(watchPage, 1), true, 'an index past the top frame\'s videos');

  const picked = rules.pickPageVideo([{ area: 300 * 170 }], [{ videos: [] }, { videos: [{ area: 900 * 506 }, { area: 100 * 60 }] }]);
  assert.deepStrictEqual(picked, { frameIndex: 1, localIndex: 0, index: 0, count: 3 });
  assert.deepStrictEqual(rules.pickPageVideo([{ area: 300 * 170 }], [{ videos: [{ area: 900 * 506 }] }], 1), { frameIndex: -1, localIndex: 0, index: 1, count: 2 });
  assert.deepStrictEqual(rules.pickPageVideo([{ area: 400 }], [{ videos: [{ area: 400 }] }], 0).frameIndex, -1, 'the top frame first among equals');
  assert.match(rules.pickPageVideo([{ area: 1 }], [{ videos: [{ area: 2 }] }], 2).error, /from 0 to 1; there are 2 videos/);
  assert.match(rules.pickPageVideo([], [{ videos: [] }]).error, /no video showing/);
});

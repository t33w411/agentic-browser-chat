// Tips and fix hints: the rules in panel/panelHints.js for when a tip shows, and the catalog's
// links into the panel. A tip whose button names an action nothing handles, a settings field that
// is gone, or a feature hook that was removed fails here instead of showing a tip that does nothing
// or never retires.
//
// The module is new, so its rule tests have no older version to fail against. The catalog tests
// were checked by breaking one link at a time in a scratch copy, each failing its test: renaming
// the 'open-tab-picker' case, renaming the 'settings-agent-rules-input' id, and removing the
// shortcut hook in ui/floatingPanel.js, the quick-question hook in openInlineChat, or the hint
// hook at the top of the delegated click handler. The context flag test and the run-notice and
// site-notes cases were checked the same way: removing runNotice from the panel's tip context, or
// the requires line from either tip, fails its test, and removing the /command macro hook fails
// the feature hook test.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const hints = require('../panel/panelHints.js');

const ROOT_FOR_TEST = path.join(__dirname, '..');
const runtimeSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelRuntime.js'), 'utf8');
const templateSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelTemplate.js'), 'utf8');
const floatingPanelSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'ui', 'floatingPanel.js'), 'utf8');

const DAY_MS = 24 * 60 * 60 * 1000;
// Noon local time, so adding hours never crosses midnight by accident.
const NOON = new Date(2026, 11, 6, 12, 0, 0).getTime();

function ctxFor(overrides) {
  return Object.assign({
    tipsEnabled: true,
    now: NOON,
    shortcut: true,
    shortcutLabel: '⌘J',
    vision: true,
    effort: true,
    customInstructionsSet: false,
    runNotice: true,
    siteNotes: true,
    clipDays: 7
  }, overrides || {});
}

// An existing user's state: no quiet first day.
function freshState() {
  return hints.createState(NOON - 10 * DAY_MS, true);
}

// Draws one tip, then leaves it for a chat, as the panel does when the user starts one.
function drawAndConsume(state, ctx) {
  const drawn = hints.drawTip(state, ctx);
  return { state: hints.consume(drawn.state), tip: drawn.tip };
}

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

function allButtons() {
  const buttons = [];
  hints.TIPS.forEach(function (tip) { if (tip.button) buttons.push({ where: 'tip ' + tip.id, button: tip.button }); });
  Object.keys(hints.FIX_HINTS).forEach(function (kind) {
    hints.FIX_HINTS[kind].buttons.forEach(function (button) { buttons.push({ where: 'fix ' + kind, button: button }); });
  });
  return buttons;
}

test('every button names an action the panel\'s delegated switch handles, or an openrouter.ai page', function () {
  allButtons().forEach(function (entry) {
    if (entry.button.href) {
      assert.ok(/^https:\/\/openrouter\.ai\//.test(entry.button.href), entry.where);
      return;
    }
    assert.ok(runtimeSource.indexOf("case '" + entry.button.action + "':") !== -1, entry.where + ': no case for ' + entry.button.action);
  });
});

test('every settings field a button opens exists, and every tab a button opens exists', function () {
  allButtons().forEach(function (entry) {
    const data = entry.button.data || {};
    if (entry.button.action === 'open-settings-at') {
      assert.ok(templateSource.indexOf('id="' + data.target + '"') !== -1, entry.where + ': no field ' + data.target);
    }
    if (entry.button.action === 'set-tab') {
      assert.ok(templateSource.indexOf('data-tab="' + data.tab + '"') !== -1, entry.where + ': no tab ' + data.tab);
    }
  });
});

// A flag the panel never sets reads as false, so a tip that requires it never shows, with no error.
test('every flag a tip requires or hides on is one the panel\'s tip context sets', function () {
  const at = runtimeSource.indexOf('function buildTipContextForPanelRuntime(');
  const end = runtimeSource.indexOf('\n    }\n', at);
  assert.ok(at !== -1 && end !== -1);
  const body = runtimeSource.slice(at, end);
  const flags = new Set();
  hints.TIPS.forEach(function (tip) {
    (tip.requires || []).concat(tip.hideIf || []).forEach(function (flag) { flags.add(flag); });
  });
  assert.ok(flags.size > 0);
  flags.forEach(function (flag) {
    assert.ok(new RegExp('\\n\\s+' + flag + ': ').test(body), 'the tip context never sets ' + flag);
  });
});

test('every action that marks a feature used is one the panel handles', function () {
  Object.keys(hints.ACTION_FEATURES).forEach(function (action) {
    assert.ok(runtimeSource.indexOf("case '" + action + "':") !== -1, 'no case for ' + action);
  });
});

test('every tip\'s feature can be marked used, by a click or by a hook in the code', function () {
  const clickFeatures = new Set(Object.values(hints.ACTION_FEATURES));
  hints.TIPS.forEach(function (tip) {
    if (!tip.feature) return;
    assert.ok(clickFeatures.has(tip.feature) || hints.CODE_FEATURES.indexOf(tip.feature) !== -1, tip.id + ' can never retire by use');
  });
  const hookLines = runtimeSource.split('\n').filter(function (line) { return line.indexOf('noteFeatureUseForPanelRuntime(') !== -1; });
  hints.CODE_FEATURES.forEach(function (feature) {
    if (feature === 'shortcut') {
      assert.ok(/noteFeatureUse\(["']shortcut["']\)/.test(floatingPanelSource), 'the shortcut hook in ui/floatingPanel.js');
      return;
    }
    assert.ok(hookLines.some(function (line) { return line.indexOf("'" + feature + "'") !== -1; }), 'no hook marks ' + feature);
  });
});

test('every delegated click passes through the hint hook before its case runs', function () {
  const at = runtimeSource.indexOf("const action = tgtForRuntime.dataset.action;\n          noteHintClickForPanelRuntime(action, tgtForRuntime);\n          switch (action) {");
  assert.ok(at !== -1);
});

test('ids are unique and the copy follows the house style', function () {
  const ids = hints.TIPS.map(function (tip) { return tip.id; });
  assert.strictEqual(new Set(ids).size, ids.length);
  const texts = hints.TIPS.map(function (tip) { return tip.text; })
    .concat(Object.keys(hints.FIX_HINTS).map(function (kind) { return hints.FIX_HINTS[kind].text; }));
  texts.forEach(function (text) {
    assert.ok(text.indexOf('—') === -1 && text.indexOf('–') === -1, 'no dashes: ' + text);
    assert.ok(!/[‘’“”]/.test(text), 'straight quotes: ' + text);
    assert.ok(text.length <= 200, 'short enough for the card: ' + text);
  });
});

test('the panel script list loads the module before panelRuntime.js in both lists', function () {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_FOR_TEST, 'manifest.json'), 'utf8'));
  const contentList = manifest.content_scripts.map(function (entry) { return entry.js || []; })
    .find(function (list) { return list.indexOf('panel/panelRuntime.js') !== -1; });
  assert.ok(contentList.indexOf('panel/panelHints.js') !== -1);
  assert.ok(contentList.indexOf('panel/panelHints.js') < contentList.indexOf('panel/panelRuntime.js'));
  const tabMessaging = fs.readFileSync(path.join(ROOT_FOR_TEST, 'background', 'tabMessaging.js'), 'utf8');
  assert.ok(tabMessaging.indexOf('"panel/panelHints.js"') !== -1);
  assert.ok(tabMessaging.indexOf('"panel/panelHints.js"') < tabMessaging.indexOf('"panel/panelRuntime.js"'));
});

// ---------------------------------------------------------------------------
// When a tip shows
// ---------------------------------------------------------------------------

test('no tip in the first day, unless the tour was already done', function () {
  const newUser = hints.createState(NOON, false);
  assert.strictEqual(hints.mayDraw(newUser, ctxFor({ now: NOON + DAY_MS - 1 })), false);
  assert.strictEqual(hints.mayDraw(newUser, ctxFor({ now: NOON + DAY_MS })), true);
  const existingUser = hints.createState(NOON, true);
  assert.strictEqual(hints.mayDraw(existingUser, ctxFor()), true);
});

test('tips off draws nothing and shows nothing, even a tip already drawn', function () {
  const drawn = hints.drawTip(freshState(), ctxFor());
  assert.ok(drawn.tip);
  assert.strictEqual(hints.visibleTip(drawn.state, ctxFor({ tipsEnabled: false })), null);
  assert.strictEqual(hints.drawTip(freshState(), ctxFor({ tipsEnabled: false })).tip, null);
});

test('one tip per new chat: a drawn tip stays current until it is seen through a chat', function () {
  const first = hints.drawTip(freshState(), ctxFor());
  assert.strictEqual(hints.visibleTip(first.state, ctxFor()).id, first.tip.id);
  const again = hints.drawTip(first.state, ctxFor());
  assert.strictEqual(again.tip, null, 'a second empty state shows the same tip, not a new one');
  assert.strictEqual(again.state, first.state);
  const consumed = hints.consume(first.state);
  assert.strictEqual(hints.visibleTip(consumed, ctxFor()), null);
  const next = hints.drawTip(consumed, ctxFor());
  assert.ok(next.tip);
  assert.notStrictEqual(next.tip.id, first.tip.id);
});

test('at most three tips a day, and the count starts again the next day', function () {
  let state = freshState();
  for (let i = 0; i < hints.MAX_TIPS_PER_DAY; i++) {
    const step = drawAndConsume(state, ctxFor({ now: NOON + i * 60000 }));
    assert.ok(step.tip, 'draw ' + (i + 1));
    state = step.state;
  }
  assert.strictEqual(hints.MAX_TIPS_PER_DAY, 3);
  assert.strictEqual(hints.drawTip(state, ctxFor({ now: NOON + 3 * 60000 })).tip, null);
  assert.ok(hints.drawTip(state, ctxFor({ now: NOON + DAY_MS })).tip);
});

test('a tip retires after four draws', function () {
  assert.strictEqual(hints.MAX_SHOWS_PER_TIP, 4);
  let state = freshState();
  const counts = {};
  // Enough days to show every tip its limit, three a day.
  for (let day = 0; day < 60; day++) {
    for (let k = 0; k < 3; k++) {
      const step = drawAndConsume(state, ctxFor({ now: NOON + day * DAY_MS + k * 60000 }));
      if (!step.tip) break;
      counts[step.tip.id] = (counts[step.tip.id] || 0) + 1;
      state = step.state;
    }
  }
  Object.keys(counts).forEach(function (id) { assert.ok(counts[id] <= 4, id + ' shown ' + counts[id] + ' times'); });
  assert.strictEqual(Object.keys(counts).length, hints.TIPS.length, 'every tip got its turn');
  assert.strictEqual(hints.drawTip(state, ctxFor({ now: NOON + 61 * DAY_MS })).tip, null, 'all retired');
});

test('the tip shown fewest times comes next, and never the same tip twice in a row', function () {
  let state = freshState();
  const seen = [];
  for (let i = 0; i < hints.TIPS.length; i++) {
    const step = drawAndConsume(state, ctxFor({ now: NOON + Math.floor(i / 3) * DAY_MS + (i % 3) * 60000 }));
    seen.push(step.tip.id);
    state = step.state;
  }
  assert.strictEqual(new Set(seen).size, hints.TIPS.length, 'each tip once before any repeats');
  assert.deepStrictEqual(seen, hints.TIPS.map(function (tip) { return tip.id; }), 'catalog order on a tie');
});

test('dismissing a tip closes it for good and clears it from view', function () {
  const drawn = hints.drawTip(freshState(), ctxFor());
  const dismissed = hints.dismiss(drawn.state, drawn.tip.id);
  assert.strictEqual(hints.visibleTip(dismissed, ctxFor()), null);
  assert.strictEqual(dismissed.current, null);
  let state = dismissed;
  for (let i = 0; i < 40; i++) {
    const step = drawAndConsume(state, ctxFor({ now: NOON + i * DAY_MS }));
    assert.ok(!step.tip || step.tip.id !== drawn.tip.id);
    state = step.state;
  }
});

test('using a feature retires its tip, in view or not', function () {
  const drawn = hints.drawTip(freshState(), ctxFor());
  assert.strictEqual(drawn.tip.id, 'shortcut');
  const used = hints.markUsed(drawn.state, 'shortcut');
  assert.strictEqual(hints.visibleTip(used, ctxFor()), null, 'the tip in view goes');
  assert.strictEqual(hints.markUsed(used, 'shortcut'), used, 'a second use writes nothing');
  assert.strictEqual(hints.markUsed(used, 'not-a-feature'), used);
});

test('a tip that needs the shortcut, vision, effort levels, run notifications or site notes waits until it applies', function () {
  const noShortcut = hints.drawTip(freshState(), ctxFor({ shortcut: false, shortcutLabel: '' }));
  assert.notStrictEqual(noShortcut.tip.id, 'shortcut');
  const tipIdsWithout = function (ctx) {
    let state = freshState();
    const ids = [];
    for (let i = 0; i < hints.TIPS.length; i++) {
      const step = drawAndConsume(state, Object.assign(ctx, { now: NOON + Math.floor(i / 3) * DAY_MS + (i % 3) * 60000 }));
      if (!step.tip) break;
      ids.push(step.tip.id);
      state = step.state;
    }
    return ids;
  };
  assert.strictEqual(tipIdsWithout(ctxFor({ vision: false })).indexOf('screenshot'), -1);
  assert.strictEqual(tipIdsWithout(ctxFor({ effort: false })).indexOf('effort'), -1);
  assert.strictEqual(tipIdsWithout(ctxFor({ customInstructionsSet: true })).indexOf('custom-instructions'), -1);
  // Each tip about a setting shows while that setting is on, and not once it is off.
  const allOn = tipIdsWithout(ctxFor());
  assert.notStrictEqual(allOn.indexOf('run-notice'), -1);
  assert.notStrictEqual(allOn.indexOf('site-notes'), -1);
  assert.strictEqual(tipIdsWithout(ctxFor({ runNotice: false })).indexOf('run-notice'), -1);
  assert.strictEqual(tipIdsWithout(ctxFor({ siteNotes: false })).indexOf('site-notes'), -1);
});

test('placeholders are filled from the context', function () {
  assert.strictEqual(hints.tipText(hints.tipById('shortcut'), ctxFor({ shortcutLabel: 'Alt+J' })),
    'Press Alt+J to open or close this panel from any page.');
  assert.ok(hints.tipText(hints.tipById('clips'), ctxFor({ clipDays: 1 })).indexOf('after 1 day unless') !== -1);
  assert.ok(hints.tipText(hints.tipById('clips'), ctxFor({ clipDays: 30 })).indexOf('after 30 days unless') !== -1);
});

test('a stored state keeps only known tips and features, and junk reads as no state', function () {
  assert.strictEqual(hints.normalizeState(null), null);
  assert.strictEqual(hints.normalizeState('x'), null);
  assert.strictEqual(hints.normalizeState([]), null);
  const normalized = hints.normalizeState({
    firstSeenAt: 5,
    shows: { shortcut: 2, gone: 9, fork: -1 },
    used: { voice: true, gone: true, fork: 'yes' },
    dismissed: { quiz: true, gone: true },
    day: '2026-12-06',
    dayCount: 2,
    current: { id: 'quiz', consumed: false },
    lastId: 'gone'
  });
  assert.deepStrictEqual(normalized.shows, { shortcut: 2 });
  assert.deepStrictEqual(normalized.used, { voice: true });
  assert.deepStrictEqual(normalized.dismissed, { quiz: true });
  assert.deepStrictEqual(normalized.current, { id: 'quiz', consumed: false });
  assert.strictEqual(normalized.lastId, '');
  assert.strictEqual(normalized.dayCount, 2);
});

test('a click on a feature\'s control names that feature, and nothing else does', function () {
  assert.strictEqual(hints.featureForAction('toggle-guide-me'), 'guide-me');
  assert.strictEqual(hints.featureForAction('send-chat'), '');
  assert.strictEqual(hints.featureForAction('constructor'), '');
});

// A tip counts as seen only when the user leaves the empty state on purpose. Counting every time
// the panel showed a chat spent tips nobody saw: opening a second tab showed a chat there, which
// consumed the tip on screen in the first, and the next new chat drew another. Checked against the
// earlier code, which called consumeTipForPanelRuntime() from showChatMessages: this test fails there.
test('a tip is consumed by sending or by picking a chat, not by the panel showing one', function () {
  const callsForConsume = runtimeSource.split('consumeTipForPanelRuntime()').length - 1;
  assert.strictEqual(callsForConsume, 3, 'the definition, the send path and the chat row click');
  assert.ok(/if \(!isResendForPanelRuntime\) consumeTipForPanelRuntime\(\);/.test(runtimeSource), 'send path');
  assert.ok(/case 'select-chat':[^]{0,200}consumeTipForPanelRuntime\(\);\s*selectChat\(/.test(runtimeSource), 'chat row click');
  assert.ok(!/if \(show\) consumeTipForPanelRuntime\(\)/.test(runtimeSource), 'showChatMessages must not consume');
});

// In a short panel the tip lands under the composer, where it would count as shown unseen.
test('every render brings a cut-off tip into view, now or when the panel opens', function () {
  const renderAt = runtimeSource.indexOf('async function renderTipSlotForPanelRuntime(');
  const renderEnd = runtimeSource.indexOf('\n    }\n', renderAt);
  assert.ok(renderAt !== -1 && renderEnd !== -1);
  const renderBody = runtimeSource.slice(renderAt, renderEnd);
  assert.ok(/paintTipSlotForPanelRuntime\(tipForRender, ctxForRender\);\s*revealTipSlotForPanelRuntime\(\);/.test(renderBody));
  assert.ok(runtimeSource.indexOf('function revealTipWhenPanelOpensForPanelRuntime()') !== -1);
});

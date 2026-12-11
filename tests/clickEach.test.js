// agent/clickEachRules.js: when page_act's click_each may run, which refs it takes, when it stops,
// and what it reports. The tab side (reading the page, clicking, finding a redrawn copy) is covered
// by the browser suite tests/browser/extension/bulkClick.mjs.
//
// Checked against the code before this change: page_act had no click_each and refused it as an
// unknown action, and the module did not exist, so every test here fails there. Each rule was also
// checked by breaking it in a scratch copy: letting the same control count twice as both proofs
// fails "the same control clicked twice", dropping the toggle comparison from recordClick fails
// "two clicks that went different ways", and matching names by substring fails "a button's name must
// start with the words the two share".

const test = require('node:test');
const assert = require('node:assert');

const rules = require('../agent/clickEachRules.js');

function shapeOf(overrides) {
  return Object.assign({
    tag: 'INPUT', type: 'checkbox', role: 'checkbox', hint: '', name: 'Select Kite',
    toggleKey: 'checked', rowKind: 'TR|', listKey: 'TBODY||', slot: 'TD>INPUT'
  }, overrides || {});
}

const TICKED = { key: 'checked', from: false, to: true };

function clickOf(el, rowEl, shapeOverrides, resultOverrides) {
  return {
    key: 'run:1', url: 'https://mail.test/#inbox', el: el, rowEl: rowEl,
    shape: shapeOf(shapeOverrides),
    result: Object.assign({ ok: true, effect: 'clicked (synthetic); page reacted', path: 'synthetic', toggle: TICKED }, resultOverrides || {})
  };
}

// Two matching proofs on rows A and B, as the tab records them.
function provenState() {
  const first = rules.recordClick(null, clickOf('elA', 'rowA', { name: 'Select Kite' }));
  return rules.recordClick(first.state, clickOf('elB', 'rowB', { name: 'Select Hawk' })).state;
}

// ---- refs ----

test('refs must be 1 to 50 distinct positive integers', function () {
  assert.strictEqual(rules.checkRefs(undefined).ok, false);
  assert.strictEqual(rules.checkRefs([]).ok, false);
  assert.strictEqual(rules.checkRefs([3, 0]).ok, false);
  assert.strictEqual(rules.checkRefs([3, 2.5]).ok, false);
  assert.match(rules.checkRefs([4, 5, 4]).error, /twice/);
  const fifty = Array.from({ length: 50 }, function (unused, index) { return index + 1; });
  assert.deepStrictEqual(rules.checkRefs(fifty).refs, fifty);
  assert.match(rules.checkRefs(fifty.concat([51])).error, /at most 50/);
  assert.deepStrictEqual(rules.checkRefs(['7', 8]).refs, [7, 8], 'a ref sent as a string is read as a number');
});

// ---- the two proofs ----

test('no bulk click before two single clicks, and one is not enough', function () {
  assert.match(rules.patternOf(null, 'run:1', 'https://mail.test/#inbox').error, /No bulk click is allowed yet/);
  const one = rules.recordClick(null, clickOf('elA', 'rowA'));
  assert.strictEqual(one.ready, false);
  assert.match(rules.patternOf(one.state, 'run:1', 'https://mail.test/#inbox').error, /Only one single click/);
});

test('two matching clicks on different rows make a pattern', function () {
  const first = rules.recordClick(null, clickOf('elA', 'rowA', { name: 'Select Kite' }));
  const second = rules.recordClick(first.state, clickOf('elB', 'rowB', { name: 'Select Hawk' }));
  assert.strictEqual(second.ready, true);
  const pattern = rules.patternOf(second.state, 'run:1', 'https://mail.test/#inbox');
  assert.strictEqual(pattern.ok, true);
  assert.deepStrictEqual(pattern.pattern.name, { prefix: 'select' });
  assert.deepStrictEqual(pattern.pattern.outcome.toggle, TICKED);
  assert.deepStrictEqual(pattern.pattern.done, ['elA', 'elB']);
});

test('the same control clicked twice, or two controls in one row, prove nothing', function () {
  const first = rules.recordClick(null, clickOf('elA', 'rowA'));
  const again = rules.recordClick(first.state, clickOf('elA', 'rowA'));
  assert.strictEqual(again.ready, false);
  assert.strictEqual(again.state.clicks.length, 1);
  const sameRow = rules.recordClick(first.state, clickOf('elA2', 'rowA'));
  assert.strictEqual(sameRow.ready, false);
});

test('two clicks that went different ways do not make a pattern', function () {
  const first = rules.recordClick(null, clickOf('elA', 'rowA'));
  const untick = rules.recordClick(first.state, clickOf('elB', 'rowB', {}, { toggle: { key: 'checked', from: true, to: false } }));
  assert.strictEqual(untick.ready, false, 'one ticked and one unticked');
  const trusted = rules.recordClick(first.state, clickOf('elB', 'rowB', {}, { path: 'trusted' }));
  assert.strictEqual(trusted.ready, false, 'one needed the trusted click');
  const star = rules.recordClick(first.state, clickOf('elB', 'rowB', { tag: 'BUTTON', type: '', role: 'button', toggleKey: 'pressed', slot: 'TD>BUTTON' }));
  assert.strictEqual(star.ready, false, 'a checkbox and a star');
});

test('a click that changed nothing, opened something or left the page clears the proof', function () {
  const state = provenState();
  [
    { ok: false },
    { effect: 'clicked (synthetic); no observable change' },
    { pending: true },
    { urlChanged: true },
    { opened: true },
    { rowRemoved: true }
  ].forEach(function (resultOverrides) {
    const after = rules.recordClick(state, clickOf('elC', 'rowC', {}, resultOverrides));
    assert.strictEqual(after.state, null, JSON.stringify(resultOverrides));
  });
});

test('a third matching click keeps the pattern on the last two', function () {
  const third = rules.recordClick(provenState(), clickOf('elC', 'rowC', { name: 'Select Owl' }));
  assert.strictEqual(third.ready, true);
  assert.deepStrictEqual(third.state.clicks.map(function (entry) { return entry.el; }), ['elB', 'elC']);
  assert.deepStrictEqual(third.state.done, ['elA', 'elB', 'elC']);
});

test('a proof belongs to one run and one address', function () {
  const state = provenState();
  assert.match(rules.patternOf(state, 'run:2', 'https://mail.test/#inbox').error, /No bulk click is allowed yet/);
  assert.match(rules.patternOf(state, 'run:1', 'https://mail.test/#sent').error, /address changed/);
});

// ---- the targets ----

// Two buttons that turn nothing on or off, so their names decide.
function provenButtons(nameA, nameB) {
  const button = { tag: 'BUTTON', type: '', role: 'button', toggleKey: '', slot: 'TD>BUTTON' };
  const first = rules.recordClick(null, clickOf('btnA', 'rowA', Object.assign({ name: nameA }, button), { toggle: null }));
  return rules.recordClick(first.state, clickOf('btnB', 'rowB', Object.assign({ name: nameB }, button), { toggle: null })).state;
}

test('a button\'s name must start with the words the two share', function () {
  assert.deepStrictEqual(rules.namePattern('Select Kite', 'Select Hawk'), { prefix: 'select' });
  assert.deepStrictEqual(rules.namePattern('Add to cart', 'add  to cart'), { exact: 'add to cart' });
  assert.deepStrictEqual(rules.namePattern('Kite', 'Hawk'), { any: true });
  const button = { tag: 'BUTTON', type: '', role: 'button', toggleKey: '', slot: 'TD>BUTTON' };
  const pattern = rules.patternOf(provenButtons('Approve Kite', 'Approve Hawk'), 'run:1', 'https://mail.test/#inbox').pattern;
  assert.strictEqual(rules.targetProblem(pattern, shapeOf(Object.assign({ name: 'Approve Owl' }, button))), '');
  assert.match(rules.targetProblem(pattern, shapeOf(Object.assign({ name: 'Reject Owl' }, button))), /does not start with "approve"/);
  assert.match(rules.targetProblem(pattern, shapeOf(Object.assign({ name: 'Approved' }, button))), /does not start/);
  const cart = rules.patternOf(provenButtons('Add to cart', 'Add to cart'), 'run:1', 'https://mail.test/#inbox').pattern;
  assert.match(rules.targetProblem(cart, shapeOf(Object.assign({ name: 'Notify me' }, button))), /not "add to cart"/);
});

// From a Gmail run: two unread Reddit rows proved the pattern, and the read ones, whose names do
// not start with "unread,", were refused. Checked to fail on the rule before this test.
test('a checkbox or star is not judged by its name', function () {
  const first = rules.recordClick(null, clickOf('elA', 'rowA', { name: 'unread, Reddit, "Why the h*ll Opus 5.5 starts talking to me in German?", Dec 10' }));
  const state = rules.recordClick(first.state, clickOf('elB', 'rowB', { name: 'unread, Reddit, "Claude Profiles released", Dec 10' })).state;
  const pattern = rules.patternOf(state, 'run:1', 'https://mail.test/#inbox').pattern;
  assert.strictEqual(rules.targetProblem(pattern, shapeOf({ name: 'Reddit, "Did Claude really solve the Riemann hypothesis, man?", Nov 21' })), '');
  assert.strictEqual(rules.targetProblem(pattern, shapeOf({ name: 'Starred' })), '');
  assert.match(rules.targetProblem(pattern, shapeOf({ tag: 'BUTTON', type: '', role: 'button', name: 'Not starred' })), /not a checkbox/,
    'the kind of control still decides');
});

test('a target of another kind, icon, place or list is refused', function () {
  const pattern = rules.patternOf(provenState(), 'run:1', 'https://mail.test/#inbox').pattern;
  assert.match(rules.targetProblem(pattern, shapeOf({ tag: 'BUTTON', type: '', role: 'button' })), /is a button, not a checkbox/);
  assert.match(rules.targetProblem(pattern, shapeOf({ tag: 'DIV', type: '' })), /built differently/);
  assert.match(rules.targetProblem(pattern, shapeOf({ hint: 'star' })), /icon "star"/);
  assert.match(rules.targetProblem(pattern, shapeOf({ toggleKey: '' })), /turn on and off/);
  assert.match(rules.targetProblem(pattern, shapeOf({ slot: 'TD>DIV>INPUT' })), /different place/);
  assert.match(rules.targetProblem(pattern, shapeOf({ listKey: 'UL||' })), /another list/);
});

test('a toggle already on is skipped, and one in neither state is refused', function () {
  const pattern = rules.patternOf(provenState(), 'run:1', 'https://mail.test/#inbox').pattern;
  assert.deepStrictEqual(rules.toggleDecision(pattern, { checked: false }), { action: 'click', reason: '' });
  assert.deepStrictEqual(rules.toggleDecision(pattern, { checked: true }), { action: 'skip', reason: 'already on' });
  assert.strictEqual(rules.toggleDecision(pattern, { checked: 'mixed' }).action, 'refuse');
  assert.strictEqual(rules.toggleDecision(pattern, null).action, 'refuse');
  const plain = rules.recordClick(rules.recordClick(null, clickOf('a', 'ra', {}, { toggle: null })).state, clickOf('b', 'rb', {}, { toggle: null })).state;
  assert.strictEqual(rules.toggleDecision(rules.patternOf(plain, 'run:1', 'https://mail.test/#inbox').pattern, null).action, 'click');
});

// ---- each click in a batch ----

test('a batch click that goes differently from the two is a stop, with the reason', function () {
  const pattern = rules.patternOf(provenState(), 'run:1', 'https://mail.test/#inbox').pattern;
  assert.strictEqual(rules.batchClickProblem(pattern, { toggle: TICKED }), '');
  assert.match(rules.batchClickProblem(pattern, { failed: 'Cannot click: disabled', toggle: null }), /could not be clicked: Cannot click/);
  assert.match(rules.batchClickProblem(pattern, { consent: true }), /trusted input/);
  assert.match(rules.batchClickProblem(pattern, { noChange: true }), /no observable change/);
  assert.match(rules.batchClickProblem(pattern, { urlChanged: true, toggle: TICKED }), /address changed/);
  assert.match(rules.batchClickProblem(pattern, { opened: true, toggle: TICKED }), /menu or dialog/);
  assert.match(rules.batchClickProblem(pattern, { rowRemoved: true }), /row left the page/);
  assert.match(rules.batchClickProblem(pattern, { toggle: null }), /did not turn on/);
  assert.match(rules.batchClickProblem(pattern, { toggle: { key: 'checked', from: true, to: false } }), /went from on to off/);
});

// ---- the result ----

test('the summary says what was clicked and why a batch ended', function () {
  const done = rules.summarize({ total: 3, clicked: [3, 4], skipped: [{ ref: 5, reason: 'already on' }], stopped: null, notClicked: [] });
  assert.strictEqual(done.ok, true);
  assert.match(done.effect, /^clicked 2 of 3; skipped 1 \(already on\), each the way/);

  const stopped = rules.summarize({ total: 4, clicked: [3], skipped: [], stopped: { ref: 4, reason: 'was clicked and showed no observable change, unlike the two you clicked' }, notClicked: [5, 6] });
  assert.strictEqual(stopped.ok, false);
  assert.strictEqual(stopped.partial, true);
  // The look and the site notes read a dead click from this phrase in effect.
  assert.match(stopped.effect, /no observable change/);
  assert.match(stopped.effect, /the other 2 were not clicked/);

  const timeUp = rules.summarize({ total: 3, clicked: [3], skipped: [], stopped: null, notClicked: [4, 5], timeUp: true });
  assert.strictEqual(timeUp.ok, true);
  assert.match(timeUp.effect, /60 s limit/);
  assert.match(timeUp.effect, /not_clicked/);
});

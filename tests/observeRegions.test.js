// Pure rules for page_observe's omitted-controls summary (agent/observeRegions.js).
//
// These are new rules, not a reconstruction of a shipped bug. Each case pins a decision the DOM walk
// in agent/toolExec.js and the tool descriptions depend on. The DOM side is covered by the browser
// suite tests/browser/extension/observe.mjs. Run with:
//
//   node --test tests/

const test = require('node:test');
const assert = require('node:assert');

const rulesForObserveTest = require('../agent/observeRegions.js');

function entriesFor(spec) {
  // spec: [[chainKeys, role, name], ...]
  return spec.map(function (row) { return { chain: row[0], role: row[1], name: row[2] }; });
}

function nameFromEntries(entries) {
  return function (index) { return entries[index].name; };
}

test('regionKind: landmark tags are regions without a label', function () {
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'NAV' }), 'navigation');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'main' }), 'main');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'ASIDE' }), 'complementary');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'FORM' }), 'form');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIALOG' }), 'dialog');
});

test('regionKind: a header or footer inside a sectioning element is a card part, not the banner', function () {
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'HEADER' }), 'banner');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'HEADER', sectioned: true }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'FOOTER', sectioned: true, labelled: true }), 'region');
});

test('regionKind: an explicit role wins over the tag', function () {
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'NAV', role: 'presentation' }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'Toolbar' }), 'toolbar');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'grid' }), 'grid');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'menu' }), 'menu');
});

test('regionKind: generic roles and containers need a label of their own', function () {
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'group' }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'group', labelled: true }), 'group');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV' }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', labelled: true }), 'region');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'SECTION', labelled: true }), 'region');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'FIELDSET', labelled: true }), 'group');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'UL', labelled: true }), 'list');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'my-panel', labelled: true }), 'region');
});

test('regionKind: items are never regions, even labelled', function () {
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'ARTICLE', labelled: true }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'LI', labelled: true }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'row', labelled: true }), '');
  assert.strictEqual(rulesForObserveTest.regionKind({ tag: 'DIV', role: 'article', labelled: true }), '');
});

test('summarizeOmitted: nothing cut gives an empty summary', function () {
  const out = rulesForObserveTest.summarizeOmitted([], function () { return ''; });
  assert.deepStrictEqual(out, { count: 0, shared: [], regions: [], other: null });
});

test('summarizeOmitted: controls are grouped under their outermost region, in page order', function () {
  const entries = entriesFor([
    [['nav'], 'link', 'Home'],
    [['nav'], 'link', 'Docs'],
    [['main', 'grid'], 'checkbox', 'Select 1'],
    [['main', 'grid'], 'link', 'Row 1'],
    [['main', 'toolbar'], 'button', 'Archive'],
    [['footer'], 'link', 'Privacy'],
    [['footer'], 'link', 'Terms'],
    [['footer'], 'link', 'Help']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.strictEqual(out.count, 8);
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key + ':' + r.count; }), ['nav:2', 'main:3', 'footer:3']);
  assert.strictEqual(out.other, null);
  assert.deepStrictEqual(out.regions[1].roles, { button: 1, checkbox: 1, link: 1 });
});

test('summarizeOmitted: when every control shares one region and sits deeper too, it lists the deeper level', function () {
  const entries = entriesFor([
    [['form', 'billing'], 'textbox', 'Card number'],
    [['form', 'billing'], 'textbox', 'Expiry'],
    [['form', 'shipping'], 'textbox', 'Street'],
    [['form', 'shipping', 'inner'], 'textbox', 'City']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key + ':' + r.count; }), ['billing:2', 'shipping:2']);
  assert.strictEqual(out.other, null);
  // The shared region is named, so the model can tell billing and shipping are parts of the form.
  assert.deepStrictEqual(out.shared, ['form']);
});

test('summarizeOmitted: shared lists every level it moved past, outermost first', function () {
  // A page_act window in the observe lab: every cut control was in the table inside main, so the
  // summary listed the table alone. shared names main, the region the model was shown before.
  const entries = entriesFor([
    [['main', 'table'], 'checkbox', ''],
    [['main', 'table'], 'link', 'Kingfisher'],
    [['main', 'table'], 'button', '']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key + ':' + r.count; }), ['table:3']);
  assert.deepStrictEqual(out.shared, ['main']);
  const deeper = entriesFor([
    [['main', 'panel', 'list'], 'link', 'A'],
    [['main', 'panel', 'list'], 'link', 'B'],
    [['main', 'panel', 'form'], 'button', 'C'],
    [['main', 'panel', 'form'], 'button', 'D']
  ]);
  assert.deepStrictEqual(rulesForObserveTest.summarizeOmitted(deeper, nameFromEntries(deeper)).shared, ['main', 'panel']);
});

test('summarizeOmitted: it does not move down past a control that has no deeper region', function () {
  // Moving down would drop "Notes" out of every group and list form's sub-regions as if they were
  // all of it. The shared region is the better answer.
  const entries = entriesFor([
    [['form', 'billing'], 'textbox', 'Card number'],
    [['form', 'billing'], 'textbox', 'Expiry'],
    [['form'], 'textbox', 'Notes']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key + ':' + r.count; }), ['form:3']);
  assert.deepStrictEqual(out.shared, []);
});

test('summarizeOmitted: controls in no region, and regions of one control, are counted under other', function () {
  const entries = entriesFor([
    [[], 'button', 'Loose A'],
    [['main'], 'link', 'One'],
    [['main'], 'link', 'Two'],
    [['aside'], 'link', 'Lonely'],
    [[], 'button', 'Loose B']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key + ':' + r.count; }), ['main:2']);
  assert.strictEqual(out.other.count, 3);
  // The one-control region is not counted as an unlisted region: it holds a loose control.
  assert.strictEqual(out.other.unlisted_regions, 0);
  assert.deepStrictEqual(out.other.sample, ['Loose A', 'Lonely', 'Loose B']);
});

test('summarizeOmitted: only the largest regions are listed, and the rest go to other', function () {
  const spec = [];
  // Ten regions in page order; region r9 is the largest, r0 the smallest.
  for (let r = 0; r < 10; r++) {
    for (let i = 0; i < r + 2; i++) spec.push([['r' + r], 'link', 'r' + r + ' item ' + i]);
  }
  const entries = entriesFor(spec);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.strictEqual(out.regions.length, rulesForObserveTest.MAX_REGIONS);
  // The two smallest (r0, r1) are dropped; the listed ones stay in page order.
  assert.deepStrictEqual(out.regions.map(function (r) { return r.key; }), ['r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']);
  assert.strictEqual(out.other.count, 2 + 3);
  assert.strictEqual(out.other.unlisted_regions, 2);
  assert.strictEqual(out.count, entries.length);
});

test('summarizeOmitted: samples are distinct, non-empty, and at most three', function () {
  const entries = entriesFor([
    [['grid'], 'checkbox', 'Select'],
    [['grid'], 'checkbox', 'select'],
    [['grid'], 'checkbox', ''],
    [['grid'], 'link', 'Invoice 1'],
    [['grid'], 'link', 'Invoice 2'],
    [['grid'], 'link', 'Invoice 3']
  ]);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  assert.deepStrictEqual(out.regions[0].sample, ['Select', 'Invoice 1', 'Invoice 2']);
});

test('summarizeOmitted: a region of unnamed controls stops looking for names after a bounded number', function () {
  const spec = [];
  for (let i = 0; i < 500; i++) spec.push([['grid'], 'clickable', '']);
  const entries = entriesFor(spec);
  let calls = 0;
  const out = rulesForObserveTest.summarizeOmitted(entries, function (index) { calls++; return entries[index].name; });
  assert.deepStrictEqual(out.regions[0].sample, []);
  assert.ok(calls <= 25, 'name lookups: ' + calls);
});

test('summarizeOmitted: roles are capped and ordered by count', function () {
  const spec = [];
  const roles = ['link', 'link', 'link', 'button', 'button', 'checkbox', 'radio', 'tab', 'switch', 'option'];
  roles.forEach(function (role, i) { spec.push([['main'], role, 'c' + i]); });
  const entries = entriesFor(spec);
  const out = rulesForObserveTest.summarizeOmitted(entries, nameFromEntries(entries));
  const listedRoles = Object.keys(out.regions[0].roles);
  assert.strictEqual(listedRoles.length, rulesForObserveTest.MAX_ROLES);
  assert.deepStrictEqual(listedRoles.slice(0, 2), ['link', 'button']);
});

test('summarizeOmitted: a key may be any value the caller uses, such as an element', function () {
  const regionA = { id: 'a' };
  const regionB = { id: 'b' };
  const entries = [
    { chain: [regionA], role: 'link' }, { chain: [regionA], role: 'link' },
    { chain: [regionB], role: 'button' }, { chain: [regionB], role: 'button' }
  ];
  const out = rulesForObserveTest.summarizeOmitted(entries);
  assert.strictEqual(out.regions[0].key, regionA);
  assert.strictEqual(out.regions[1].key, regionB);
  assert.deepStrictEqual(out.regions[0].sample, []);
});

test('describeHint: names the calls that can actually list the cut controls', function () {
  const both = rulesForObserveTest.describeHint({ hasRegions: true, hasContinue: true });
  assert.match(both, /within/);
  assert.match(both, /continue_with/);
  const regionsOnly = rulesForObserveTest.describeHint({ hasRegions: true, hasContinue: false });
  assert.match(regionsOnly, /within/);
  assert.doesNotMatch(regionsOnly, /continue_with/);
  const continueOnly = rulesForObserveTest.describeHint({ hasRegions: false, hasContinue: true });
  assert.match(continueOnly, /continue_with/);
  assert.doesNotMatch(continueOnly, /within/);
  const neither = rulesForObserveTest.describeHint({});
  assert.match(neither, /name_filter/);
  assert.doesNotMatch(neither, /within|continue_with/);
});

// controlHint names an unlabelled control from its markup. The lab's star buttons ("icon-btn star")
// had nothing else, and the model spent four calls looking for something called "star".
test('controlHint: reads icon classes, sprite references, test ids and data-icon', function () {
  const hint = rulesForObserveTest.controlHint;
  assert.strictEqual(hint({ classTokens: ['fa-solid', 'fa-trash-can'] }), 'trash can');
  assert.strictEqual(hint({ classTokens: ['bi', 'bi-star-fill'] }), 'star');
  assert.strictEqual(hint({ classTokens: ['lucide', 'lucide-star'] }), 'star');
  assert.strictEqual(hint({ classTokens: ['edit-icon'] }), 'edit');
  assert.strictEqual(hint({ spriteRefs: ['/img/sprite.svg#icon-pencil'] }), 'pencil');
  assert.strictEqual(hint({ testIds: ['share-button'] }), 'share');
  assert.strictEqual(hint({ dataIcons: ['arrowDown'] }), 'arrow down');
});

test('controlHint: earlier sources win, and a source of only stop words falls through', function () {
  const hint = rulesForObserveTest.controlHint;
  assert.strictEqual(hint({ dataIcons: ['heart'], testIds: ['like-button'], classTokens: ['fa-star'] }), 'heart');
  assert.strictEqual(hint({ testIds: ['icon-button'], classTokens: ['fa-star'] }), 'star');
  assert.strictEqual(hint({ classTokens: ['fa-solid', 'fa-lg', 'fa-fw'], spriteRefs: ['#close'] }), 'close');
});

test('controlHint: a plain class counts only when it is an action word', function () {
  const hint = rulesForObserveTest.controlHint;
  // The lab's button: icon-btn is a prefix class whose rest is a stop word, so the action word wins.
  assert.strictEqual(hint({ classTokens: ['icon-btn', 'star'], ownClassTokens: ['icon-btn', 'star'] }), 'star');
  assert.strictEqual(hint({ ownClassTokens: ['btn-close'] }), 'close');
  const tailwind = ['inline-flex', 'items-center', 'rounded-md', 'px-2', 'hover:bg-gray-100'];
  assert.strictEqual(hint({ classTokens: tailwind, ownClassTokens: tailwind }), '');
  // Gmail's scrambled classes say nothing.
  assert.strictEqual(hint({ classTokens: ['T-I', 'J-J5-Ji', 'aoO'], ownClassTokens: ['T-I', 'J-J5-Ji', 'aoO'] }), '');
  // Bootstrap's btn-link styles a button as a link; "link" is not an action word.
  assert.strictEqual(hint({ ownClassTokens: ['btn', 'btn-link'] }), '');
  assert.strictEqual(hint({}), '');
});

test('controlHint: at most three words and 30 characters, cut at a word', function () {
  const hint = rulesForObserveTest.controlHint;
  assert.strictEqual(hint({ testIds: ['project-row-star-toggle-action'] }), 'project row star');
  const long = hint({ testIds: ['notifications-subscription-preferences'] });
  assert.ok(long.length <= 30 && !/\s$/.test(long), long);
  assert.strictEqual(long, 'notifications subscription');
});

// commonRegions feeds an after list's inside field. In the lab, a model shown the two rows after
// Kestrel listed them again with name_filter only to check they were in the Active projects table.
test('commonRegions: the start every chain shares, outermost first', function () {
  const common = rulesForObserveTest.commonRegions;
  assert.deepStrictEqual(common([['main', 'table'], ['main', 'table'], ['main', 'table']]), ['main', 'table']);
  // Rows that run from a table into a group below it still share main.
  assert.deepStrictEqual(common([['main', 'table'], ['main', 'table'], ['main', 'group']]), ['main']);
  // A chain that stops early limits the rest.
  assert.deepStrictEqual(common([['main', 'table', 'row'], ['main']]), ['main']);
});

test('commonRegions: nothing shared when a control sits in no region or in another one', function () {
  const common = rulesForObserveTest.commonRegions;
  assert.deepStrictEqual(common([['aside', 'section'], ['footer']]), []);
  assert.deepStrictEqual(common([['main'], []]), []);
  assert.deepStrictEqual(common([]), []);
  assert.deepStrictEqual(common([['main', 'table']]), ['main', 'table']);
});

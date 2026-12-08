// Site notes: what worked on a site in earlier runs, handed to the agent the first time a run
// touches that site. Covers agent/siteNotesRules.js and the loop in offscreen/agentRun.js with the
// worker stubbed. The IndexedDB store (background/siteNotesImpl.js) needs a browser and is covered
// by tests/browser/extension/pageFeedback.mjs.
//
// Checked against the code before this change by running this file on a copy of HEAD with only
// agent/siteNotesRules.js and shared/siteNotes.js added: the loop sent no siteNotesOp at all, so the
// delivery test and both recording tests fail there. The three loop tests that expect nothing to be
// sent (notes already in the window, the setting off, a store with nothing) pass there on purpose,
// and the rules tests pass there only because the rules module was copied in.

const test = require('node:test');
const assert = require('node:assert');

const chromeStubForTest = { listener: null, sendMessage: function () { return { ok: true }; } };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { chromeStubForTest.listener = fn; } },
    sendMessage: function (messageForStub, callbackForStub) {
      const responseForStub = chromeStubForTest.sendMessage(messageForStub);
      if (typeof callbackForStub === 'function') setTimeout(function () { callbackForStub(responseForStub); }, 0);
    }
  }
};

const rules = require('../agent/siteNotesRules.js');
const secondaryModels = require('../shared/secondaryModels.js');
require('../shared/siteNotes.js');
const siteNotesProxyForTest = globalThis.ABChatShared.siteNotes;
require('../agent/pageLookRules.js');
require('../agent/fileViewRules.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);

const agentNsForTest = globalThis.ABChatAgent;
const realExecuteToolForTest = agentNsForTest.executeTool;
const realClientForTest = agentNsForTest.client;
const realToolDefsForTest = agentNsForTest.toolDefs;
const NOW_FOR_TEST = Date.parse('2026-11-29T12:00:00.000Z');

// ---------------------------------------------------------------------------
// agent/siteNotesRules.js
// ---------------------------------------------------------------------------

test('a page is kept as a path pattern: ids become *, query and hash go, at most four segments', function () {
  assert.strictEqual(rules.pathPattern('https://github.com/settings/profile?tab=1#x'), '/settings/profile');
  assert.strictEqual(rules.pathPattern('https://shop.test/orders/112-3345/items/99812'), '/orders/112-3345/items/*');
  assert.strictEqual(rules.pathPattern('https://app.test/doc/3f2b9c1e-8d4a-4c1b-9b7e-2a6f5d3c1b0a/edit'), '/doc/*/edit');
  assert.strictEqual(rules.pathPattern('https://app.test/u/a1B2c3D4e5F6g7H8i9/files'), '/u/*/files');
  assert.strictEqual(rules.pathPattern('https://app.test/a/b/c/d/e/f'), '/a/b/c/d');
  assert.strictEqual(rules.pathPattern('https://app.test/'), '/');
  assert.strictEqual(rules.siteOf('chrome://settings'), null);
  assert.deepStrictEqual(rules.siteOf('https://github.com/settings/profile'), { origin: 'https://github.com', path: '/settings/profile' });
});

function stepForTest(args, result, control, beforeUrl) {
  return rules.stepFromAct({
    args: args,
    control: control || { role: 'button', name: 'Update profile' },
    beforeUrl: beforeUrl || 'https://github.com/settings/profile',
    result: result
  });
}

test('only outcomes the code can see count as success, each in a note\'s words', function () {
  const click = { action: 'click', ref: 4 };
  assert.deepStrictEqual(stepForTest(click, { ok: true, navigated: true, url: 'https://github.com/settings/admin', landed_page: { page: { url: 'https://github.com/settings/admin' } } }).step.outcome, 'went to /settings/admin');
  assert.strictEqual(stepForTest(click, { ok: true, navigated: true, landed_page: { page: { url: 'https://accounts.test/login' } } }).step.outcome, 'went to accounts.test/login');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', dialogs: { before: 0, after: 1, opened: [{ role: 'menu', label: 'User navigation' }] } }).step.outcome, 'opened "User navigation"');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', acted: { ref: 4, row_removed: 'Kite' } }).step.outcome, 'removed the row');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', dialogs: { before: 1, after: 0, closed: [{ role: 'dialog', label: '' }] } }).step.outcome, 'closed a dialog or menu');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', messages: [{ text: 'Profile updated successfully.' }] }).step.outcome, 'page said "Profile updated successfully."');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', opened_tabs: [{ id: 3 }] }).step.outcome, 'opened a new tab');
  assert.strictEqual(stepForTest({ action: 'select', ref: 4, option: 'Private' }, { ok: true, effect: 'selected "Private"' }).step.outcome, 'selected an option');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked (synthetic); page reacted', items: [{ ref: 9, new: true }] }).step.outcome, 'showed new controls');
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked (synthetic); page reacted', items: [{ ref: 9 }] }), null, 'a reaction the result cannot name is not recorded');
});

test('a click the page ignored and a failed dispatch count against the step; a stale ref, a stop and a refused form say nothing', function () {
  const click = { action: 'click', ref: 4 };
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked (synthetic); no observable change' }).kind, 'fail');
  assert.strictEqual(stepForTest(click, { ok: false, error: 'covered', snapshotId: 3 }).kind, 'fail');
  assert.strictEqual(stepForTest(click, { ok: false, error: 'page_act click requires a ref' }), null);
  assert.strictEqual(stepForTest(click, { ok: false, stale_ref: true, snapshotId: 3 }), null);
  assert.strictEqual(stepForTest(click, { ok: false, cancelled: true }), null);
  assert.strictEqual(stepForTest(click, { ok: true, effect: 'clicked', messages: [{ text: 'Required', field: 'Email', ref: 2 }] }), null);
});

test('typed text and chosen options are never recorded, nor a control with no name, nor a key with no ref', function () {
  assert.strictEqual(stepForTest({ action: 'type', ref: 4, text: 'secret' }, { ok: true, effect: 'typed into field' }), null);
  assert.strictEqual(stepForTest({ action: 'fill', fields: [] }, { ok: true }), null);
  assert.strictEqual(stepForTest({ action: 'click', ref: 4 }, { ok: true, opened_tabs: [{ id: 1 }] }, { role: 'button', name: '', hint: '' }), null);
  assert.strictEqual(stepForTest({ action: 'press', keys: 'Enter' }, { ok: true, navigated: true }), null);
  const select = stepForTest({ action: 'select', ref: 4, option: 'My secret team' }, { ok: true, effect: 'selected "My secret team"' });
  assert.ok(JSON.stringify(select).indexOf('My secret team') === -1);
  const pressed = stepForTest({ action: 'press', ref: 4, keys: 'Enter' }, { ok: true, navigated: true, landed_page: { page: { url: 'https://github.com/search' } } }, { role: 'textbox', name: 'Search' });
  assert.strictEqual(rules.describeStep(pressed.step), 'press Enter textbox "Search"');
  const icon = stepForTest({ action: 'click', ref: 4 }, { ok: true, opened_tabs: [{ id: 1 }] }, { role: 'button', name: '', hint: 'star' });
  assert.strictEqual(icon.step.name, '(star icon)');
});

test('merging counts successes and failures, a success resets the streak, and two failures retire a step', function () {
  const ok = stepForTest({ action: 'click', ref: 4 }, { ok: true, messages: [{ text: 'Saved' }] });
  const fail = stepForTest({ action: 'click', ref: 4 }, { ok: true, effect: 'no observable change' });
  let record = rules.mergeStep(null, ok, { action: 'click', role: 'button', name: 'Edit' }, '2026-11-20T10:00:00.000Z');
  assert.strictEqual(record.key, rules.keyOfStep(ok.step));
  assert.strictEqual(record.after, 'click button "Edit"');
  assert.strictEqual(record.successes, 1);
  assert.ok(rules.isOffered(record, NOW_FOR_TEST));
  record = rules.mergeStep(record, fail, null, '2026-11-21T10:00:00.000Z');
  assert.ok(rules.isOffered(record, NOW_FOR_TEST), 'one failure keeps it');
  record = rules.mergeStep(record, fail, null, '2026-11-22T10:00:00.000Z');
  assert.strictEqual(record.failStreak, 2);
  assert.strictEqual(rules.isOffered(record, NOW_FOR_TEST), false, 'two failures since it last worked retire it');
  record = rules.mergeStep(record, ok, null, '2026-11-23T10:00:00.000Z');
  assert.strictEqual(record.failStreak, 0);
  assert.strictEqual(record.successes, 2);
  assert.strictEqual(record.failures, 2);
  assert.ok(rules.isOffered(record, NOW_FOR_TEST), 'working again brings it back');
  const old = Object.assign({}, record, { lastOkAt: '2026-01-01T00:00:00.000Z' });
  assert.strictEqual(rules.isOffered(old, NOW_FOR_TEST), false, 'a step not seen working for six months is not offered');
});

test('the key ignores the name\'s case, so one control is one record', function () {
  const a = rules.keyOfStep({ origin: 'https://x.test', path: '/', action: 'click', role: 'button', name: 'Save' });
  const b = rules.keyOfStep({ origin: 'https://x.test', path: '/', action: 'click', role: 'button', name: 'SAVE' });
  assert.strictEqual(a, b);
});

function recordForTest(path, name, successes, lastOkAt, extra) {
  return Object.assign({
    origin: 'https://github.com', path: path, action: 'click', role: 'button', name: name,
    outcome: 'opened "Menu"', after: '', successes: successes, failures: 0, failStreak: 0, lastOkAt: lastOkAt
  }, extra || {});
}

test('a note lists steps on the current page first, then by how often and how recently they worked, capped', function () {
  const records = [
    recordForTest('/', 'Home thing', 9, '2026-11-28T10:00:00.000Z'),
    recordForTest('/settings/profile', 'Update profile', 2, '2026-11-20T10:00:00.000Z', { outcome: 'page said "Profile updated"', after: 'click link "Profile"' }),
    recordForTest('/settings/profile', 'Upload photo', 3, '2026-11-29T09:00:00.000Z'),
    recordForTest('/', 'Retired', 5, '2026-11-28T10:00:00.000Z', { failStreak: 2 })
  ];
  const note = rules.note(records, { origin: 'https://github.com', path: '/settings/profile' }, NOW_FOR_TEST);
  assert.strictEqual(note.origin, 'https://github.com');
  assert.strictEqual(note.note, rules.NOTE_TEXT);
  assert.deepStrictEqual(note.steps, [
    'On /settings/profile: click button "Upload photo" -> opened "Menu" (worked 3 times, last today)',
    'On /settings/profile: after click link "Profile", click button "Update profile" -> page said "Profile updated" (worked 2 times, last 9 days ago)',
    'On /: click button "Home thing" -> opened "Menu" (worked 9 times, last yesterday)'
  ]);
  const many = [];
  for (let i = 0; i < 30; i++) many.push(recordForTest('/', 'Thing ' + i, 1, '2026-11-28T10:00:00.000Z'));
  assert.strictEqual(rules.note(many, { origin: 'https://github.com', path: '/' }, NOW_FOR_TEST).steps.length, rules.LIMITS.linesPerNote);
  assert.strictEqual(rules.note([records[3]], { origin: 'https://github.com', path: '/' }, NOW_FOR_TEST), null);
  assert.strictEqual(rules.note([], { origin: 'https://github.com', path: '/' }, NOW_FOR_TEST), null);
});

test('the window check finds the exact field the loop writes, in tool messages only', function () {
  const field = JSON.stringify({ ok: true, site_notes: { origin: 'https://github.com', note: 'x', steps: ['a'] } });
  assert.strictEqual(rules.windowHasNote([{ role: 'tool', content: field }], 'https://github.com'), true);
  assert.strictEqual(rules.windowHasNote([{ role: 'tool', content: field }], 'https://github.co'), false);
  assert.strictEqual(rules.windowHasNote([{ role: 'user', content: field }], 'https://github.com'), false);
});

test('a result names its controls by ref, from items, landed_page and find_text matches', function () {
  const controls = rules.controlsOfResult({
    items: [{ ref: 1, role: 'button', name: 'Save' }],
    landed_page: { items: [{ ref: 2, role: 'link', name: 'Home' }] },
    matches: [{ ref: 3, role: 'row', name: 'Kite', controls: [{ ref: 4, role: 'button', hint: 'trash' }] }, { snippet: 'text only' }]
  });
  assert.deepStrictEqual(Object.keys(controls), ['1', '2', '3', '4']);
  assert.deepStrictEqual(controls[4], { role: 'button', name: '', hint: 'trash' });
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js: recording and handing notes over
// ---------------------------------------------------------------------------

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}
function callsForTest(id, name, args) {
  return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest(id, name, args)] }, usage: null };
}
function answerForTest(text) {
  return { message: { role: 'assistant', content: text }, usage: null };
}

const NOTE_FOR_TEST = { origin: 'https://github.com', note: rules.NOTE_TEXT, steps: ['On /settings/profile: click button "Update profile" -> page said "Profile updated" (worked 2 times, last today)'] };

function runLoopForTest(respond, pageTool, options) {
  const opts = options || {};
  const requests = [];
  const ops = [];
  const store = (opts.history || []).concat([{ id: 100, chatId: 1, role: 'user', content: 'update my bio', md: 'update my bio' }]);
  let nextId = 101;
  globalThis.ABChatOffscreen = { fileViewRender: {} };
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    siteNotes: siteNotesProxyForTest,
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: store.slice() }; },
      createMessage: async function (chatId, record) {
        const saved = Object.assign({ id: nextId++, chatId: chatId }, record);
        store.push(saved);
        return Object.assign({}, saved);
      },
      updateMessage: async function (id, patch) {
        const saved = store.find(function (m) { return m.id === id; });
        if (saved) Object.assign(saved, patch);
        return saved || null;
      },
      updateChat: async function () { return null; }
    }
  };
  agentNsForTest.toolDefs = ['page_act', 'page_observe'].map(function (name) {
    return { type: 'function', function: { name: name, parameters: { type: 'object', properties: {} } } };
  });
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push({ messages: JSON.parse(JSON.stringify(params.messages)) });
      return respond(requests.length - 1, params);
    }
  };
  return new Promise(function (resolve) {
    chromeStubForTest.sendMessage = function (message) {
      if (message.action === 'delegatePageTool') return { ok: true, result: pageTool(message.tool, message.args) };
      if (message.action === 'siteNotesOp') {
        ops.push({ fn: message.fn, args: message.args });
        return { ok: true, result: message.fn === 'getNote' ? (opts.note === undefined ? NOTE_FOR_TEST : opts.note) : { recorded: true } };
      }
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.executeTool = realExecuteToolForTest;
          agentNsForTest.client = realClientForTest;
          agentNsForTest.toolDefs = realToolDefsForTest;
          chromeStubForTest.sendMessage = function () { return { ok: true }; };
          resolve({ requests: requests, store: store, ops: ops });
        }, 0);
      }
      return { ok: true };
    };
    chromeStubForTest.listener({ action: 'agentRunStart', params: Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', targetTabId: 5, initiatorTabId: 5, modelKnownNonVision: true, pricing: { completionCostPerMillion: 1 } }, opts.params || {}) }, {}, function () {});
  });
}

const OBSERVE_FOR_TEST = { ok: true, snapshotId: 2, page: { title: 'Profile', url: 'https://github.com/settings/profile' }, items: [{ ref: 7, role: 'button', name: 'Update profile' }, { ref: 8, role: 'textbox', name: 'Bio' }] };

function savedResultForTest(store, id) {
  const saved = store.find(function (m) { return m.role === 'tool' && m.tool_call_id === id; });
  return saved ? JSON.parse(saved.content) : null;
}

test('the first page tool result on a site carries its notes, saved with the result, and the second does not', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    if (index === 1) return callsForTest('o1', 'page_observe', { name_filter: 'Bio' });
    return answerForTest('Done.');
  }, function () { return OBSERVE_FOR_TEST; });
  const first = savedResultForTest(outcome.store, 'o0');
  assert.deepStrictEqual(first.site_notes, NOTE_FOR_TEST);
  assert.strictEqual(savedResultForTest(outcome.store, 'o1').site_notes, undefined);
  const gets = outcome.ops.filter(function (op) { return op.fn === 'getNote'; });
  assert.deepStrictEqual(gets, [{ fn: 'getNote', args: ['https://github.com', '/settings/profile'] }]);
  // Section 56: the note is part of the saved result, so the next request starts with the same bytes.
  const sent = outcome.requests[1].messages.find(function (m) { return m.role === 'tool' && m.tool_call_id === 'o0'; });
  assert.ok(sent && sent.content.indexOf('"site_notes":{"origin":"https://github.com"') !== -1);
});

test('a site whose notes are already in the window is not handed them again', async function () {
  const earlier = JSON.stringify(Object.assign({}, OBSERVE_FOR_TEST, { site_notes: NOTE_FOR_TEST }));
  const history = [
    { id: 10, chatId: 1, role: 'user', content: 'open settings', md: 'open settings' },
    { id: 11, chatId: 1, role: 'assistant', content: '', md: '', tool_calls: [toolCallForTest('old0', 'page_observe', {})] },
    { id: 12, chatId: 1, role: 'tool', tool_call_id: 'old0', content: earlier, md: '' },
    { id: 13, chatId: 1, role: 'assistant', content: 'Opened.', md: 'Opened.' }
  ];
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    return answerForTest('Done.');
  }, function () { return OBSERVE_FOR_TEST; }, { history: history });
  assert.strictEqual(savedResultForTest(outcome.store, 'o0').site_notes, undefined);
  assert.deepStrictEqual(outcome.ops.filter(function (op) { return op.fn === 'getNote'; }), []);
});

test('a page_act that worked is recorded with the control it acted on, from the result the model chose it from', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    if (index === 1) return callsForTest('a0', 'page_act', { action: 'click', ref: 7 });
    if (index === 2) return callsForTest('a1', 'page_act', { action: 'type', ref: 8, text: 'my secret bio' });
    return answerForTest('Done.');
  }, function (name, args) {
    if (name === 'page_observe') return OBSERVE_FOR_TEST;
    if (args.action === 'type') return { ok: true, action: 'type', effect: 'typed into field', snapshotId: 4, page: OBSERVE_FOR_TEST.page, items: [] };
    return { ok: true, action: 'click', effect: 'clicked (synthetic); page reacted', snapshotId: 3, page: OBSERVE_FOR_TEST.page, messages: [{ text: 'Profile updated successfully.' }], items: [] };
  }, { note: null });
  const records = outcome.ops.filter(function (op) { return op.fn === 'recordStep'; });
  assert.strictEqual(records.length, 1, 'typing is never recorded');
  assert.deepStrictEqual(records[0].args[0], {
    kind: 'ok',
    step: { origin: 'https://github.com', path: '/settings/profile', action: 'click', role: 'button', name: 'Update profile', outcome: 'page said "Profile updated successfully."' }
  });
  assert.ok(JSON.stringify(outcome.ops).indexOf('my secret bio') === -1);
});

test('a click that loaded a new page is still named, and the next step records what it followed', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    if (index === 1) return callsForTest('a0', 'page_act', { action: 'click', ref: 7 });
    if (index === 2) return callsForTest('a1', 'page_act', { action: 'click', ref: 1 });
    return answerForTest('Done.');
  }, function (name, args) {
    if (name === 'page_observe') return OBSERVE_FOR_TEST;
    if (args.ref === 7) return { ok: true, navigated: true, url: 'https://github.com/settings/admin', landed_page: { page: { url: 'https://github.com/settings/admin' }, items: [{ ref: 1, role: 'button', name: 'Delete account' }] } };
    return { ok: true, action: 'click', effect: 'clicked', snapshotId: 9, page: { url: 'https://github.com/settings/admin' }, dialogs: { before: 0, after: 1, opened: [{ role: 'dialog', label: 'Are you sure?' }] }, items: [] };
  }, { note: null });
  const records = outcome.ops.filter(function (op) { return op.fn === 'recordStep'; });
  assert.strictEqual(records.length, 2);
  assert.strictEqual(records[0].args[0].step.outcome, 'went to /settings/admin');
  assert.strictEqual(records[1].args[0].step.name, 'Delete account');
  assert.strictEqual(records[1].args[0].step.path, '/settings/admin');
  assert.strictEqual(records[1].args[0].step.outcome, 'opened "Are you sure?"');
  assert.deepStrictEqual(records[1].args[1], records[0].args[0].step, 'the second step follows the first');
});

test('with the setting off, nothing is recorded or handed over', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    if (index === 1) return callsForTest('a0', 'page_act', { action: 'click', ref: 7 });
    return answerForTest('Done.');
  }, function (name) {
    if (name === 'page_observe') return OBSERVE_FOR_TEST;
    return { ok: true, action: 'click', effect: 'clicked', snapshotId: 3, page: OBSERVE_FOR_TEST.page, messages: [{ text: 'Saved' }], items: [] };
  }, { params: { learnSiteNotes: false } });
  assert.deepStrictEqual(outcome.ops, []);
  assert.strictEqual(savedResultForTest(outcome.store, 'o0').site_notes, undefined);
});

test('a store that does not answer costs the note, never the tool call', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('o0', 'page_observe', {});
    return answerForTest('Done.');
  }, function () { return OBSERVE_FOR_TEST; }, { note: null });
  const saved = savedResultForTest(outcome.store, 'o0');
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.site_notes, undefined);
});

// ---- Names behind a round's refs, for the step labels every tab shows ----
// A page loaded mid-run, or another tab on the chat, labelled a click "Clicking" with no name,
// since only the tab that started the run could look a ref up, and only on its own page. Checked
// against the code before this change: refNamesOfCalls did not exist, so each test below fails.

const callForNamesTest = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const resultForNamesTest = (id, body) => ({ role: 'tool', tool_call_id: id, content: JSON.stringify(body) });

test('a ref is named from the newest result that lists it, for every call that points at it', function () {
  const messages = [
    resultForNamesTest('o1', { ok: true, items: [{ ref: 4, role: 'button', name: 'Save draft' }] }),
    { role: 'assistant', content: '', tool_calls: [callForNamesTest('o2', 'page_observe', {})] },
    resultForNamesTest('o2', { ok: true, items: [{ ref: 4, role: 'button', name: 'Place order' }, { ref: 5, role: 'link', name: 'Help' }] })
  ];
  const names = rules.refNamesOfCalls([
    callForNamesTest('c1', 'page_act', { action: 'click', ref: 4 }),
    callForNamesTest('c2', 'page_guide', { ref: 4, text: 'This sends it' })
  ], messages);
  assert.deepStrictEqual(names, { c1: { 4: 'Place order' }, c2: { 4: 'Place order' } });
});

test('a drag names both ends, and a navigated result\'s landed page counts', function () {
  const messages = [
    resultForNamesTest('a1', { ok: true, navigated: true, landed_page: { page: { url: 'https://x.test/board' }, items: [{ ref: 7, role: 'listitem', name: 'Card A' }, { ref: 9, role: 'list', name: 'Done' }] } })
  ];
  const names = rules.refNamesOfCalls([callForNamesTest('d1', 'page_act', { action: 'drag', ref: 7, to_ref: 9 })], messages);
  assert.deepStrictEqual(names, { d1: { 7: 'Card A', 9: 'Done' } });
});

test('calls with no ref, bad arguments or a ref no result names are left out, and a bad result is skipped', function () {
  const messages = [
    { role: 'user', content: '{"ref":3,"name":"Not a result"}' },
    resultForNamesTest('o1', { ok: true, items: [{ ref: 12, role: 'button', name: 'Twelve' }, { ref: 3, role: 'button', name: '' }] }),
    { role: 'tool', tool_call_id: 'x', content: '{"ref":3, not json' }
  ];
  const names = rules.refNamesOfCalls([
    callForNamesTest('n1', 'page_read', { mode: 'content' }),
    { id: 'n2', type: 'function', function: { name: 'page_act', arguments: '{bad json' } },
    callForNamesTest('n3', 'page_act', { action: 'click', ref: 1 }),
    callForNamesTest('n4', 'page_act', { action: 'click', ref: 3 }),
    callForNamesTest('n5', 'page_act', { action: 'click', ref: 'abc' })
  ], messages);
  assert.deepStrictEqual(names, {});
});

test('the scan reads at most maxResults tool results, newest first', function () {
  const messages = [resultForNamesTest('old', { ok: true, items: [{ ref: 2, role: 'button', name: 'Old name' }] })];
  for (let i = 0; i < 5; i++) messages.push(resultForNamesTest('r' + i, { ok: true, text: 'nothing listed here' }));
  const call = [callForNamesTest('c1', 'page_act', { action: 'click', ref: 2 })];
  assert.deepStrictEqual(rules.refNamesOfCalls(call, messages, 5), {});
  assert.deepStrictEqual(rules.refNamesOfCalls(call, messages, 6), { c1: { 2: 'Old name' } });
});

// page_guide: the record a guided step leaves on the reply that ended it, the note the agent loop
// builds from that record, the loop ending its run once a step is on the page, and the four script
// lists that must carry agent/pageGuideRules.js.
//
// Checked against the code before this change by replaying each loop case on a copy of
// offscreen/agentRun.js with the early end removed (the round's results saved, then the loop going
// on as for any tool): "a step on the page ends the run" fails there with two model requests instead
// of one and no saved instruction, and "a refused step does not end the run" passes on both, by
// design, since it guards the other side of the same check.
//
// The round tests were checked against a copy of agent/pageMutatorBatchGate.js with the page_guide
// branch removed, which is the gate before this change: "a round with page_guide runs no other page
// or tab action" fails there with page_act delegated beside the step, and "the gate skips..." fails
// on its first page_guide case.
//
// The Guide me tests were each checked against a copy with one piece removed: the loop's
// turnContext.guideMe or its stamp on the message (the click is no longer refused), the note built
// from the run instead of the saved message, or the deletion of the model's own _guideMe (the
// "keeps its note" test fails), the repo's message field (the database test fails), and "clicked"
// in the HOW list (the click and new-tab notes test fails).

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const runtimeStubForTest = { listener: null, handler: function () { return { ok: true }; } };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { runtimeStubForTest.listener = fn; } },
    sendMessage: function (messageForStub, callbackForStub) {
      const responseForStub = runtimeStubForTest.handler(messageForStub);
      if (typeof callbackForStub === 'function') setTimeout(function () { callbackForStub(responseForStub); }, 0);
    }
  }
};

const rules = require('../agent/pageGuideRules.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
require('../agent/researchMode.js');
require('../agent/compactor.js');
const gate = require('../agent/pageMutatorBatchGate.js');
require('../agent/hooks/registry.js');
require('../agent/hooks/builtin/guideMeGate.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);
require('../background/panelDataRepoImpl.js');
const realRepoForTest = globalThis.ABChatShared.panelDataRepo;
const secondaryModels = require('../shared/secondaryModels.js');

const agentNsForTest = globalThis.ABChatAgent;
const realClientForTest = agentNsForTest.client;
const ROOT_FOR_TEST = path.join(__dirname, '..');

function copyForTest(value) {
  return JSON.parse(JSON.stringify(value));
}

// ---- The rules ----

test('an instruction is one step: empty and over-long ones are refused with a reason', function () {
  assert.match(rules.normalizeInstruction('').error, /needs instruction/);
  assert.match(rules.normalizeInstruction('   ').error, /needs instruction/);
  assert.match(rules.normalizeInstruction(undefined).error, /needs instruction/);
  const longOne = rules.normalizeInstruction('Click Next. '.repeat(40));
  assert.strictEqual(longOne.text, '');
  assert.match(longOne.error, /over the 300 allowed/);
  assert.deepStrictEqual(rules.normalizeInstruction('  Type your password\n into  Password. '), { text: 'Type your password into Password.', error: '' });
});

test('a target is named by role and label', function () {
  assert.strictEqual(rules.targetLabel('textbox', 'Password'), 'textbox "Password"');
  assert.strictEqual(rules.targetLabel('button', ''), 'button');
  assert.strictEqual(rules.targetLabel('', 'Next'), 'control "Next"');
  assert.strictEqual(rules.targetLabel('', ''), '');
});

test('the record counts dialogs as a multiset and keeps no field value', function () {
  const step = rules.buildGuideStep({
    how: 'done',
    instruction: 'Type your password into Password.',
    target: 'textbox "Password"',
    before: { url: 'https://a.example/login?next=%2F', title: 'Sign in', dialogs: ['Confirm', 'Cookies'] },
    after: { url: 'https://a.example/home?code=SECRET', title: 'Inbox', dialogs: ['Confirm', 'Confirm', 'Verify it\'s you'] },
    targetNow: 'changed',
    fieldNow: 'filled',
    startedAt: 1000,
    endedAt: 43400
  });
  assert.deepStrictEqual(step.dialogsOpened, ['Confirm', 'Verify it\'s you']);
  assert.deepStrictEqual(step.dialogsClosed, ['Cookies']);
  assert.strictEqual(step.seconds, 42);
  assert.strictEqual(step.fieldNow, 'filled');
  assert.deepStrictEqual(Object.keys(step).sort(), [
    'clicks', 'dialogsClosed', 'dialogsOpened', 'fieldNow', 'how', 'instruction', 'newTab', 'seconds', 'target', 'targetNow',
    'titleAfter', 'titleBefore', 'urlAfter', 'urlBefore'
  ]);
  assert.strictEqual(step.newTab, false);
  assert.deepStrictEqual(step.clicks, []);
});

test('normalizing refuses what is not a step and clamps what is', function () {
  assert.strictEqual(rules.normalizeGuideStep(null), null);
  assert.strictEqual(rules.normalizeGuideStep([]), null);
  assert.strictEqual(rules.normalizeGuideStep({ how: 'pressed' }), null);
  const clamped = rules.normalizeGuideStep({ how: 'message', seconds: -5, targetNow: 'exploded', fieldNow: 'hunter2', dialogsOpened: ['a', 'b', 'c', 'd', ''] });
  assert.strictEqual(clamped.seconds, 0);
  assert.strictEqual(clamped.targetNow, 'none');
  assert.strictEqual(clamped.fieldNow, '');
  assert.deepStrictEqual(clamped.dialogsOpened, ['a', 'b', 'c']);
  assert.strictEqual(rules.normalizeGuideStep({ how: 'done', seconds: 999999 }).seconds, 86400);
  // A stored record normalizes to itself, so both message copiers keep it byte for byte.
  const stored = rules.buildGuideStep({ how: 'navigated', instruction: 'Click Sign in.', before: { url: 'https://a/' }, after: { url: 'https://b/' }, startedAt: 0, endedAt: 3000 });
  assert.deepStrictEqual(rules.normalizeGuideStep(copyForTest(stored)), stored);
});

test('the note says how the step ended and what changed, without the query string', function () {
  const doneNote = rules.noteForGuideStep({
    how: 'done', instruction: 'Type your password into Password.', target: 'textbox "Password"', seconds: 42,
    urlBefore: 'https://a.example/login?next=%2F', urlAfter: 'https://a.example/home?code=SECRET',
    titleBefore: 'Sign in', titleAfter: 'Inbox', targetNow: 'changed', fieldNow: 'filled',
    dialogsOpened: ['Verify it\'s you'], dialogsClosed: []
  });
  assert.ok(doneNote.startsWith('<guide_step_result how="done">\n'));
  assert.ok(doneNote.endsWith('\n</guide_step_result>'));
  assert.ok(doneNote.indexOf('You asked the user to: Type your password into Password.') !== -1);
  assert.ok(doneNote.indexOf('pressed Done on the page, after 42 seconds') !== -1);
  assert.ok(doneNote.indexOf('Address: changed from https://a.example/login to https://a.example/home.') !== -1);
  assert.ok(doneNote.indexOf('SECRET') === -1, 'a sign-in code in the query never reaches the model');
  assert.ok(doneNote.indexOf('Title: changed from "Sign in" to "Inbox".') !== -1);
  assert.ok(doneNote.indexOf('(textbox "Password"): still there and changed, now filled in.') !== -1);
  assert.ok(doneNote.indexOf('Opened since you pointed: "Verify it\'s you".') !== -1);
  assert.ok(doneNote.indexOf('Closed since you pointed') === -1, 'nothing closed, so no line says so');
  assert.ok(doneNote.indexOf('check the page before you go on') !== -1);

  const sameNote = rules.noteForGuideStep({ how: 'message', instruction: 'Click Next.', seconds: 3, urlBefore: 'https://a/x?q=1', urlAfter: 'https://a/x?q=2', titleBefore: 'T', titleAfter: 'T' });
  assert.ok(sameNote.indexOf('sent the message above, 3 seconds after it appeared') !== -1);
  assert.ok(sameNote.indexOf('Address: same page (https://a/x), with a different query or fragment.') !== -1);
  assert.ok(sameNote.indexOf('Title:') === -1);
  assert.ok(sameNote.indexOf('The control you pointed at') === -1, 'a step with no control names none');

  const navNote = rules.noteForGuideStep({ how: 'navigated', target: 'button "Sign in"', targetNow: 'gone', seconds: 200, urlBefore: 'https://a/login', urlAfter: 'https://a/login' });
  assert.ok(navNote.indexOf('loaded a new document, 3 minutes after it appeared. They did not press Done.') !== -1);
  assert.ok(navNote.indexOf('Address: unchanged (https://a/login).') !== -1);
  assert.ok(navNote.indexOf('(button "Sign in"): left with the old page.') !== -1);

  assert.strictEqual(rules.noteForGuideStep(null), '');
  assert.strictEqual(rules.noteForGuideStep({ how: 'nope' }), '');
  // The same record always reads the same, which the prompt cache depends on.
  const record = { how: 'done', instruction: 'Click Next.', seconds: 5, urlBefore: 'https://a/', urlAfter: 'https://a/' };
  assert.strictEqual(rules.noteForGuideStep(record), rules.noteForGuideStep(copyForTest(record)));
});

test('the closing reply is the instruction and how to answer', function () {
  const reply = rules.closingReply('  Type your password into Password. ');
  assert.ok(reply.startsWith('Type your password into Password.\n\n'));
  assert.ok(reply.indexOf('**Done**') !== -1);
  // A walkthrough is many steps, and the card says how to answer.
  assert.strictEqual(rules.closingReply('  Click Settings. ', { guideMe: true }), 'Click Settings.');
});

test('a click on the control and a page in a new tab each read as what happened', function () {
  const clicked = rules.noteForGuideStep(rules.buildGuideStep({
    how: 'clicked', instruction: 'Click Menu.', target: 'button "Menu"', targetNow: 'changed',
    before: { url: 'https://a/app', title: 'App', dialogs: [] }, after: { url: 'https://a/app', title: 'App', dialogs: ['Menu'] },
    startedAt: 0, endedAt: 2000
  }));
  assert.ok(clicked.startsWith('<guide_step_result how="clicked">'));
  assert.ok(clicked.indexOf('they clicked the control you pointed at, 2 seconds after it appeared') !== -1);
  assert.ok(clicked.indexOf('Opened since you pointed: "Menu".') !== -1);

  const newTabRecord = rules.buildGuideStep({
    how: 'navigated', newTab: true, instruction: 'Open Help.', target: 'link "Help"',
    before: { url: 'https://a/app?x=1' }, after: { url: 'https://help.a/start?token=SECRET' }, startedAt: 0, endedAt: 4000
  });
  assert.strictEqual(newTabRecord.newTab, true);
  assert.deepStrictEqual(rules.normalizeGuideStep(copyForTest(newTabRecord)), newTabRecord);
  const newTabNote = rules.noteForGuideStep(newTabRecord);
  assert.ok(newTabNote.indexOf('their click opened a page in a new tab') !== -1);
  assert.ok(newTabNote.indexOf('That tab is the one your page tools act on now.') !== -1);
  assert.ok(newTabNote.indexOf('SECRET') === -1);
  // Only a page load can be in a new tab.
  assert.strictEqual(rules.normalizeGuideStep({ how: 'done', newTab: true }).newTab, false);
});

// A step with no control to point at records what the user clicked, so the agent learns where they
// went. Checked against a copy of agent/pageGuideRules.js without the clicks field: the record
// drops them and this test fails on its first clicks assertion.
test('a step with no ref keeps the last three controls clicked, and the note names them', function () {
  const record = rules.buildGuideStep({
    how: 'done', instruction: 'Look for Statements in the top bar.', target: '',
    before: { url: 'https://a/app' }, after: { url: 'https://a/app/statements' }, startedAt: 0, endedAt: 9000,
    clicks: [
      { role: 'button', label: 'Menu' },
      { role: 'button', label: 'Menu' },
      { role: 'menuitem', label: 'Accounts and more  ' + 'x'.repeat(80) },
      null,
      { role: '', label: '' },
      { role: 'link', label: 'Statements "2026"' }
    ]
  });
  assert.strictEqual(record.clicks.length, 3, 'only the latest three are kept');
  assert.deepStrictEqual(record.clicks[0], { role: 'button', label: 'Menu' });
  assert.ok(record.clicks[1].label.length <= 60 && record.clicks[1].label.endsWith('…'));
  assert.deepStrictEqual(record.clicks[2], { role: 'link', label: 'Statements "2026"' });
  assert.deepStrictEqual(rules.normalizeGuideStep(copyForTest(record)), record, 'a stored record normalizes to itself');
  const note = rules.noteForGuideStep(record);
  assert.ok(note.indexOf('Controls they clicked while the step showed (at most the last 3, oldest first): button "Menu", menuitem "Accounts and more') !== -1, note);
  assert.ok(note.indexOf('link "Statements ”2026”".') !== -1, 'a quote in a label cannot end the quoted name');
  assert.ok(note.indexOf('names what they clicked but not what they typed') !== -1);
  assert.ok(note.indexOf('It does not show what the user did') === -1);
  // A control with no label is named by its role.
  assert.ok(rules.noteForGuideStep(rules.buildGuideStep({ how: 'done', instruction: 'Find it.', clicks: [{ role: 'button', label: '' }] }))
    .indexOf('oldest first): button.') !== -1);

  // Without clicks the note ends exactly as it did before clicks were recorded, so every saved step
  // reads the same in later requests and the prompt cache keeps matching.
  const plain = rules.noteForGuideStep({ how: 'done', instruction: 'Click Save.', target: 'button "Save"', targetNow: 'same', seconds: 3 });
  assert.ok(plain.endsWith('This compares the page when you pointed with the page when the step ended. It does not show what the user did, so check the page before you go on.\n</guide_step_result>'));
  assert.ok(plain.indexOf('Controls they clicked') === -1);
});

test('the Guide me note says to show one step at a time and not to act', function () {
  const note = rules.guideMeNote();
  assert.ok(note.startsWith('<guide_me>\n') && note.endsWith('\n</guide_me>'));
  assert.ok(note.indexOf('page_guide') !== -1);
  assert.ok(note.indexOf('do not act on the page or change tabs') !== -1);
  assert.ok(note.indexOf('show the step without a ref and say what to look for and where') !== -1, 'an unsure model shows the step without a ref');
  assert.ok(note.indexOf('Never point at a control you are unsure of') !== -1);
  assert.strictEqual(rules.guideMeNote(), note, 'the same text in every request');
});

// ---- The loop ----

function createStoreForTest(chatFields) {
  const records = [];
  let nextId = 1;
  return {
    records: records,
    addUserMessage: function (fields) {
      const record = Object.assign({ id: nextId++, chatId: 1, role: 'user' }, fields);
      records.push(record);
      return record;
    },
    repo: {
      getChat: async function () { return Object.assign({ id: 1 }, chatFields || {}, { messages: copyForTest(records) }); },
      createMessage: async function (chatId, record) {
        const saved = Object.assign(copyForTest(record), { id: nextId++, chatId: chatId });
        records.push(saved);
        return copyForTest(saved);
      },
      updateMessage: async function (id, updates) {
        const target = records.find(function (r) { return r.id === id; });
        if (target) Object.assign(target, copyForTest(updates));
        return target ? copyForTest(target) : null;
      },
      updateChat: async function () { return null; }
    }
  };
}

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

// One run. pageResult answers every delegated page tool, as the tab would.
function runOnceForTest(store, respond, pageResult) {
  const requests = [];
  const delegated = [];
  globalThis.ABChatShared = { panelDataRepo: store.repo, secondaryModels: secondaryModels };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push(copyForTest(params.messages));
      return respond(requests.length - 1);
    },
    routingFields: realClientForTest.routingFields
  };
  return new Promise(function (resolve) {
    runtimeStubForTest.handler = function (messageForRun) {
      if (messageForRun.action === 'delegatePageTool') {
        delegated.push(messageForRun);
        return { ok: true, result: copyForTest(pageResult) };
      }
      if (messageForRun.action === 'offscreenStreamBroadcast' && messageForRun.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.client = realClientForTest;
          resolve({ requests: requests, delegated: delegated });
        }, 0);
      }
      return { ok: true };
    };
    runtimeStubForTest.listener({
      action: 'agentRunStart',
      params: { chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 }, targetTabId: 812, initiatorTabId: 812 }
    }, {}, function () {});
  });
}

test('a step on the page ends the run, and its instruction is saved as the reply', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'sign me in', md: 'sign me in' });
  const run = await runOnceForTest(store, function () {
    return {
      message: {
        role: 'assistant',
        content: 'I cannot type passwords.',
        tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Type your password into Password.' })]
      },
      usage: null
    };
  }, { ok: true, shown: true, target: 'textbox "Password"' });
  assert.strictEqual(run.requests.length, 1, 'no request after the step is shown');
  assert.strictEqual(run.delegated.length, 1);
  assert.strictEqual(run.delegated[0].tool, 'page_guide');
  const roles = store.records.map(function (r) { return r.role; });
  assert.deepStrictEqual(roles, ['user', 'assistant', 'tool', 'assistant']);
  const reply = store.records[3];
  assert.strictEqual(reply.content, rules.closingReply('Type your password into Password.'));
  assert.ok(!reply.systemNotice);
});

test('a refused step does not end the run', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'show me where to sign in', md: 'show me where to sign in' });
  const run = await runOnceForTest(store, function (index) {
    if (index === 0) {
      return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 99, instruction: 'Click Sign in.' })] }, usage: null };
    }
    return { message: { role: 'assistant', content: 'The button is gone; reload the page.' }, usage: null };
  }, { ok: false, error: 'Ref 99 is not in the current snapshot.' });
  assert.strictEqual(run.requests.length, 2);
  assert.strictEqual(store.records[store.records.length - 1].content, 'The button is gone; reload the page.');
});

test('the reply that ended a step carries its note, built from the saved record', async function () {
  const store = createStoreForTest();
  const guideStep = rules.buildGuideStep({
    how: 'done', instruction: 'Click Sign in.', target: 'button "Sign in"',
    before: { url: 'https://a/login', title: 'Sign in' }, after: { url: 'https://a/home', title: 'Home' },
    targetNow: 'gone', startedAt: 0, endedAt: 9000
  });
  store.addUserMessage({ content: 'Done', md: 'Done', guideStep: guideStep });
  const run = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'You are in.' }, usage: null };
  }, { ok: true });
  const userTurn = run.requests[0].filter(function (m) { return m.role === 'user'; })[0];
  assert.ok(userTurn.content.startsWith('Done'));
  assert.ok(userTurn.content.indexOf(rules.noteForGuideStep(guideStep)) !== -1);
  assert.ok(store.records[0].content === 'Done', 'the note is never written into the saved message');
});

// ---- The round a step is shown in ----

test('the gate skips every page or tab action and every later step in a round with page_guide, wherever it sits', function () {
  const guideRound = [
    toolCallForTest('a', 'page_act', { action: 'click', ref: 7 }),
    toolCallForTest('b', 'page_guide', { ref: 4, instruction: 'Type your password into Password.' }),
    toolCallForTest('c', 'page_read', {}),
    toolCallForTest('d', 'page_layout', { operation: 'scan' }),
    toolCallForTest('e', 'page_layout', { operation: 'apply', changes: [] }),
    toolCallForTest('f', 'switch_tab', { tab_id: 3 }),
    toolCallForTest('g', 'create_tab', { url: 'https://a.example/', active: false }),
    toolCallForTest('h', 'close_tab', { tab_id: 3 }),
    toolCallForTest('i', 'page_spreadsheet', {}),
    toolCallForTest('j', 'page_guide', { ref: 5, instruction: 'Click Sign in.' }),
    toolCallForTest('k', 'web_search', { query: 'x' }),
    { id: 'l', type: 'function', function: { name: 'page_layout', arguments: '{"operation":' } }
  ];
  const skipped = gate.getSkippedCalls(guideRound);
  const skippedNames = Array.from(skipped.keys()).sort(function (x, y) { return x - y; }).map(function (i) { return guideRound[i].function.name + ':' + guideRound[i].id; });
  assert.deepStrictEqual(skippedNames, [
    'page_act:a', 'page_layout:e', 'switch_tab:f', 'create_tab:g', 'close_tab:h', 'page_spreadsheet:i', 'page_guide:j', 'page_layout:l'
  ]);
  assert.strictEqual(skipped.get(0).error, gate.GUIDE_ROUND_SKIP_ERROR);
  assert.strictEqual(skipped.get(9).error, gate.SECOND_GUIDE_SKIP_ERROR);
  skipped.forEach(function (result) { assert.strictEqual(result.ok, false); assert.strictEqual(result.skipped, true); });

  // Without a step, the one-mutator rule is as it was: the first page action runs, tab tools run.
  const plainRound = [
    toolCallForTest('a', 'page_act', { action: 'click', ref: 7 }),
    toolCallForTest('b', 'switch_tab', { tab_id: 3 }),
    toolCallForTest('c', 'page_spreadsheet', {})
  ];
  const plainSkipped = gate.getSkippedCalls(plainRound);
  assert.deepStrictEqual(Array.from(plainSkipped.keys()), [2]);
  assert.strictEqual(plainSkipped.get(2).error, gate.SKIP_ERROR);
  assert.strictEqual(gate.getSkippedCalls([]).size, 0);
  assert.strictEqual(gate.getSkippedCalls(null).size, 0);
});

test('a round with page_guide runs no other page or tab action, and still ends with the step', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'sign me in', md: 'sign me in' });
  const round = [
    toolCallForTest('a1', 'page_act', { action: 'click', ref: 9 }),
    toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Type your password into Password.' }),
    toolCallForTest('t1', 'switch_tab', { tab_id: 3 }),
    toolCallForTest('r1', 'page_read', {})
  ];
  const run = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: '', tool_calls: round }, usage: null };
  }, { ok: true, shown: true, target: 'textbox "Password"' });
  assert.deepStrictEqual(run.delegated.map(function (m) { return m.tool; }).sort(), ['page_guide', 'page_read'],
    'the click never reaches the tab');
  assert.strictEqual(run.requests.length, 1, 'the run ends once the step is shown');
  const resultFor = function (id) {
    const record = store.records.find(function (r) { return r.role === 'tool' && r.tool_call_id === id; });
    return record ? record.content : '';
  };
  assert.ok(resultFor('a1').indexOf('page_guide is in this same turn') !== -1);
  assert.ok(resultFor('t1').indexOf('page_guide is in this same turn') !== -1);
  assert.ok(resultFor('r1').indexOf('page_guide is in this same turn') === -1, 'a read still runs');
  const last = store.records[store.records.length - 1];
  assert.strictEqual(last.content, rules.closingReply('Type your password into Password.'));
});

// ---- Guide me ----

test('the Guide me hook refuses page and tab actions while it is on, and nothing else', async function () {
  const hooks = globalThis.ABChatAgent.hooks;
  const on = hooks.createTurnContext({ chatId: 1 });
  on.guideMe = true;
  const cases = [
    ['page_act', { action: 'click', ref: 3 }, true],
    ['page_spreadsheet', { action: 'write_range' }, true],
    ['page_layout', { operation: 'apply', changes: [] }, true],
    ['page_layout', { operation: 'scan' }, false],
    ['switch_tab', { tab_id: 2 }, true],
    ['create_tab', { url: 'https://a.example/' }, true],
    ['close_tab', { tab_id: 2 }, true],
    ['page_observe', { name_filter: 'Sign in' }, false],
    ['page_read', {}, false],
    ['page_guide', { ref: 4, instruction: 'Click Sign in.' }, false],
    ['web_search', { query: 'x' }, false]
  ];
  for (const [name, args, refused] of cases) {
    const result = await hooks.dispatch('PreToolUse', { toolName: name, args: args, messages: [] }, on);
    assert.strictEqual(!!(result && result.block), refused, name + ' ' + JSON.stringify(args));
    if (refused) assert.match(result.block.reason, /Guide me is on/);
  }
  const off = hooks.createTurnContext({ chatId: 1 });
  const offResult = await hooks.dispatch('PreToolUse', { toolName: 'page_act', args: { action: 'click', ref: 3 }, messages: [] }, off);
  assert.ok(!offResult.block, 'nothing is refused with the switch off');
  // One list for both rules, so a tool added to it is refused here and skipped beside a step.
  assert.strictEqual(gate.actsOnPageOrTabs('page_layout', '{"operation":'), true, 'arguments that do not parse count as an action');
  assert.strictEqual(gate.actsOnPageOrTabs('page_layout', '{"operation":"scan"}'), false);
});

test('with Guide me on, the message keeps it, the request says so, a click is refused and the step reply is the instruction', async function () {
  const store = createStoreForTest({ guideMe: true });
  store.addUserMessage({ content: 'teach me to sign in', md: 'teach me to sign in' });
  const run = await runOnceForTest(store, function (index) {
    if (index === 0) {
      return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('a1', 'page_act', { action: 'click', ref: 9 })] }, usage: null };
    }
    return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Click Sign in.' })] }, usage: null };
  }, { ok: true, shown: true, target: 'button "Sign in"' });
  assert.strictEqual(store.records[0].guideMe, true, 'the chat\'s switch is saved on the message that started the run');
  const firstUser = run.requests[0].filter(function (m) { return m.role === 'user'; })[0];
  assert.ok(String(firstUser.content).indexOf(rules.guideMeNote()) !== -1, 'the request carries the Guide me note');
  assert.deepStrictEqual(run.delegated.map(function (m) { return m.tool; }), ['page_guide'], 'the click never reaches the tab');
  assert.strictEqual(run.delegated[0].args._guideMe, true, 'the tab is told, so the card waits for the next step');
  const refused = store.records.find(function (r) { return r.role === 'tool' && r.tool_call_id === 'a1'; });
  assert.ok(refused && refused.content.indexOf('Guide me is on') !== -1);
  assert.strictEqual(store.records[store.records.length - 1].content, 'Click Sign in.');
});

test('a message sent with Guide me keeps its note after the switch goes off, and the model cannot set the tab flag', async function () {
  const store = createStoreForTest({ guideMe: false });
  store.addUserMessage({ content: 'teach me to sign in', md: 'teach me to sign in', guideMe: true });
  store.records.push({ id: 900, chatId: 1, role: 'assistant', content: 'Click Sign in.', md: 'Click Sign in.' });
  store.addUserMessage({ content: 'show me the password field', md: 'show me the password field' });
  const run = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Type your password.', _guideMe: true })] }, usage: null };
  }, { ok: true, shown: true });
  const users = run.requests[0].filter(function (m) { return m.role === 'user'; });
  assert.strictEqual(users.length, 2);
  assert.ok(String(users[0].content).indexOf(rules.guideMeNote()) !== -1, 'the earlier message reads as it did');
  assert.ok(String(users[1].content).indexOf('<guide_me>') === -1);
  assert.notStrictEqual(store.records.find(function (r) { return r.content === 'show me the password field'; }).guideMe, true);
  assert.strictEqual(run.delegated[0].args._guideMe, undefined);
  assert.ok(store.records[store.records.length - 1].content.indexOf('**Done**') !== -1, 'without Guide me the reply says how to answer');
});

test('the database keeps Guide me on the chat and on the message, through create, update and updateMessage', async function () {
  const chats = {};
  const messages = {};
  let nextChatId = 1;
  let nextMessageId = 1;
  globalThis.ABChatShared = {
    db: {
      chats: {
        add: async function (record) { const id = nextChatId++; chats[id] = Object.assign(copyForTest(record), { id: id }); return id; },
        get: async function (id) { return chats[id] ? copyForTest(chats[id]) : undefined; },
        update: async function (id, patch) { Object.assign(chats[id], copyForTest(patch)); return 1; }
      },
      messages: {
        add: async function (record) { const id = nextMessageId++; messages[id] = Object.assign(copyForTest(record), { id: id }); return id; },
        update: async function (id, patch) { Object.assign(messages[id], copyForTest(patch)); return 1; },
        get: async function (id) { return messages[id] ? copyForTest(messages[id]) : undefined; },
        where: function () { return { equals: function () { return { toArray: async function () { return []; } }; } }; }
      }
    }
  };
  const created = await realRepoForTest.createChat({ title: 'teach me', guideMe: true });
  assert.strictEqual(chats[created.id].guideMe, true);
  const plain = await realRepoForTest.createChat({ title: 'plain' });
  assert.strictEqual(chats[plain.id].guideMe, false);
  await realRepoForTest.updateChat(created.id, { guideMe: false });
  assert.strictEqual(chats[created.id].guideMe, false);
  await realRepoForTest.updateChat(created.id, { title: 'renamed' });
  assert.strictEqual(chats[created.id].guideMe, false, 'a patch without it leaves it');
  const message = await realRepoForTest.createMessage(created.id, { role: 'user', content: 'Done', guideMe: true });
  assert.strictEqual(messages[message.id].guideMe, true);
  await realRepoForTest.updateMessage(message.id, { guideMe: false });
  assert.strictEqual(messages[message.id].guideMe, false);
  const other = await realRepoForTest.createMessage(created.id, { role: 'user', content: 'hi', guideMe: 'yes' });
  assert.strictEqual(messages[other.id].guideMe, false);
});

test('the panel copies Guide me on messages and chats', function () {
  const panelSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelRuntime.js'), 'utf8');
  assert.ok(/guideMe: safeMessageForPanelRuntime\.guideMe === true/.test(panelSource), 'message copier');
  assert.ok(/guideMe: safeChatForPanelRuntime\.guideMe === true/.test(panelSource), 'chat copier');
  const offscreen = fs.readFileSync(path.join(ROOT_FOR_TEST, 'offscreen', 'offscreen.html'), 'utf8');
  const hookAt = offscreen.indexOf('../agent/hooks/builtin/guideMeGate.js');
  assert.ok(hookAt !== -1 && hookAt > offscreen.indexOf('../agent/hooks/registry.js') && hookAt < offscreen.indexOf('src="agentRun.js"'),
    'the hook loads after the registry and before the loop, or it never fires');
});

// ---- The script lists ----

test('agent/pageGuideRules.js loads before its readers in every list, and the overlay only in the tab', function () {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_FOR_TEST, 'manifest.json'), 'utf8'));
  const manifestList = manifest.content_scripts.find(function (entry) { return entry.js.indexOf('content/main.js') !== -1; }).js;
  const tabMessaging = fs.readFileSync(path.join(ROOT_FOR_TEST, 'background', 'tabMessaging.js'), 'utf8');
  const injectList = tabMessaging.slice(tabMessaging.indexOf('injectableJsFilesForTabMessaging'), tabMessaging.indexOf('];', tabMessaging.indexOf('injectableJsFilesForTabMessaging')));
  [['manifest.json', function (f) { return manifestList.indexOf(f); }], ['tabMessaging.js', function (f) { return injectList.indexOf('"' + f + '"'); }]].forEach(function (pair) {
    const at = pair[1];
    assert.ok(at('agent/pageGuideRules.js') !== -1, 'rules in ' + pair[0]);
    assert.ok(at('agent/pageGuideRules.js') < at('agent/toolExec.js'), 'rules before toolExec in ' + pair[0]);
    assert.ok(at('agent/pageGuideRules.js') < at('panel/panelRuntime.js') || at('panel/panelRuntime.js') === -1, 'rules before panelRuntime in ' + pair[0]);
    assert.ok(at('tools/pageGuide.js') !== -1 && at('tools/pageGuide.js') < at('content/main.js'), 'overlay before main.js in ' + pair[0]);
  });
  const offscreen = fs.readFileSync(path.join(ROOT_FOR_TEST, 'offscreen', 'offscreen.html'), 'utf8');
  assert.ok(offscreen.indexOf('../agent/pageGuideRules.js') !== -1 && offscreen.indexOf('../agent/pageGuideRules.js') < offscreen.indexOf('src="agentRun.js"'));
  assert.strictEqual(offscreen.indexOf('tools/pageGuide.js'), -1, 'the overlay draws in a tab, never offscreen');
  const worker = fs.readFileSync(path.join(ROOT_FOR_TEST, 'background', 'service-worker.js'), 'utf8');
  const imports = worker.slice(0, worker.indexOf(');'));
  assert.ok(imports.indexOf('"../agent/pageGuideRules.js"') !== -1 && imports.indexOf('"../agent/pageGuideRules.js"') < imports.indexOf('"./panelDataRepoImpl.js"'),
    'the worker imports the rules before the repo, whose message copier keeps guideStep through them');
});

test('the database keeps a step record on its message, and nothing in its place on any other', async function () {
  const messages = {};
  let nextId = 1;
  globalThis.ABChatShared = {
    db: {
      chats: {
        get: async function (id) { return { id: id }; },
        update: async function () { return 1; }
      },
      messages: {
        add: async function (record) { const id = nextId++; messages[id] = Object.assign(copyForTest(record), { id: id }); return id; },
        update: async function (id, patch) { Object.assign(messages[id], patch); return 1; },
        get: async function (id) { return messages[id] ? copyForTest(messages[id]) : undefined; }
      }
    }
  };
  const guideStep = rules.buildGuideStep({ how: 'done', instruction: 'Click Next.', before: { url: 'https://a/1' }, after: { url: 'https://a/2' }, startedAt: 0, endedAt: 2000 });
  const withStep = await realRepoForTest.createMessage(1, { role: 'user', content: 'Done', guideStep: Object.assign({ password: 'hunter2' }, guideStep) });
  assert.deepStrictEqual(messages[withStep.id].guideStep, guideStep, 'kept as stored, with the stray field dropped');
  const plain = await realRepoForTest.createMessage(1, { role: 'user', content: 'hello' });
  assert.strictEqual(messages[plain.id].guideStep, null);
  const junk = await realRepoForTest.createMessage(1, { role: 'user', content: 'junk', guideStep: { how: 'pressed' } });
  assert.strictEqual(messages[junk.id].guideStep, null);
});

test('the panel\'s message copier keeps the record through the same rules', function () {
  const panelSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelRuntime.js'), 'utf8');
  assert.ok(/guideStep: normalizeGuideStepForPanelRuntime\(safeMessageForPanelRuntime\.guideStep\)/.test(panelSource));
});

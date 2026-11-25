// The provider's prompt cache matches an exact prefix of the request, and a read can only resume
// where an earlier request ended. So the first request for a new message must begin with the last
// request of the run before it, message for message and byte for byte. Anything the loop sent once
// and then changed or dropped (a note moved to the newest turn, a field a copy lost) breaks that,
// and the provider writes everything after the change to its cache again.
//
// These tests run two real runs of offscreen/agentRun.js over one stored chat, with the model and
// the tools stubbed, and compare the two requests. The store hands out copies, as IndexedDB does,
// so anything a later request needs must have been written back through updateMessage.
//
// Checked against the code before this change (a git worktree at HEAD with this file copied in):
// both tests across two runs fail at message 1, because the tab note and the Deep research
// instructions were appended to the newest user turn only and left the earlier turn when the next
// message came. The test within one run passes on both, by design: it guards the steps of a run,
// which the old note did not break. The database test needs the new field, so it has no old form.

const test = require('node:test');
const assert = require('node:assert');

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

require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
require('../agent/researchMode.js');
require('../offscreen/agentRun.js');
require('../background/panelDataRepoImpl.js');
const realRepoForTest = globalThis.ABChatShared.panelDataRepo;
const secondaryModels = require('../shared/secondaryModels.js');

const agentNsForTest = globalThis.ABChatAgent;
const realExecuteToolForTest = agentNsForTest.executeTool;
const realClientForTest = agentNsForTest.client;

function copyForTest(value) {
  return JSON.parse(JSON.stringify(value));
}

// A chat store that, like the database, never shares objects with its callers.
function createStoreForTest() {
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
      getChat: async function () { return { id: 1, messages: copyForTest(records) }; },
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

// One run over the store. respond(index) answers each model request. Each request's messages are
// copied when it is sent, since the loop may change its array afterwards.
function runOnceForTest(store, respond, startParams) {
  const requests = [];
  globalThis.ABChatShared = { panelDataRepo: store.repo, secondaryModels: secondaryModels };
  agentNsForTest.executeTool = async function (name, args) {
    return { ok: true, tool: name, query: args.query || '', url: args.url || '', text: 'Result text for ' + name + '.' };
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push(copyForTest(params.messages));
      return respond(requests.length - 1);
    }
  };
  return new Promise(function (resolve) {
    runtimeStubForTest.handler = function (messageForRun) {
      if (messageForRun.action === 'offscreenStreamBroadcast' && messageForRun.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.executeTool = realExecuteToolForTest;
          agentNsForTest.client = realClientForTest;
          resolve(requests);
        }, 0);
      }
      return { ok: true };
    };
    runtimeStubForTest.listener({
      action: 'agentRunStart',
      params: Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } }, startParams)
    }, {}, function () {});
  });
}

function assertStartsWithForTest(laterRequest, earlierRequest) {
  assert.ok(laterRequest.length > earlierRequest.length, 'the later request adds messages');
  for (let i = 0; i < earlierRequest.length; i++) {
    assert.strictEqual(
      JSON.stringify(laterRequest[i]),
      JSON.stringify(earlierRequest[i]),
      'message ' + i + ' (' + earlierRequest[i].role + ') changed between the two requests, so the prompt cache stops matching there'
    );
  }
}

test('the first request for a new message, sent from another tab, begins with the last request of the run before', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'what is on this page', md: 'what is on this page' });
  const firstRun = await runOnceForTest(store, function (index) {
    if (index === 0) return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('n0', 'list_notes', {})] }, usage: null };
    return { message: { role: 'assistant', content: 'A recipe for bread.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });

  store.addUserMessage({ content: 'and on this one?', md: 'and on this one?' });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'A train timetable.' }, usage: null };
  }, { targetTabId: 790, initiatorTabId: 790 });

  assertStartsWithForTest(secondRun[0], firstRun[firstRun.length - 1]);
  const userTurns = secondRun[0].filter(function (m) { return m.role === 'user'; });
  assert.ok(userTurns[0].content.endsWith('<sent_from_tab id="812" />'));
  assert.ok(userTurns[1].content.endsWith('<sent_from_tab id="790" />'));
  // Only the tab id reaches the store; the note itself never does.
  const savedUsers = store.records.filter(function (r) { return r.role === 'user'; });
  assert.deepStrictEqual(savedUsers.map(function (r) { return r.sentFromTabId; }), [812, 790]);
  assert.ok(savedUsers.every(function (r) { return r.content.indexOf('sent_from_tab') === -1; }));
});

test('a Deep research message keeps its instructions when an ordinary message follows it', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'compare heat pumps', md: 'compare heat pumps', research: true });
  const researchCalls = [
    toolCallForTest('s1', 'web_search', { query: 'heat pump efficiency 2026' }),
    toolCallForTest('s2', 'web_search', { query: 'heat pump running cost uk' }),
    toolCallForTest('s3', 'web_search', { query: 'heat pump criticism cold climate' }),
    toolCallForTest('f1', 'web_fetch', { url: 'https://a.example/report', prompt: 'efficiency figures' }),
    toolCallForTest('f2', 'web_fetch', { url: 'https://b.example/costs', prompt: 'running costs' }),
    toolCallForTest('f3', 'web_fetch', { url: 'https://c.example/review', prompt: 'limits in cold weather' })
  ];
  const firstRun = await runOnceForTest(store, function (index) {
    if (index === 0) return { message: { role: 'assistant', content: '', tool_calls: researchCalls }, usage: null };
    return { message: { role: 'assistant', content: 'Heat pumps compared.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });

  store.addUserMessage({ content: 'thanks, shorter please', md: 'thanks, shorter please' });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'Shorter.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });

  assertStartsWithForTest(secondRun[0], firstRun[firstRun.length - 1]);
  const userTurns = secondRun[0].filter(function (m) { return m.role === 'user'; });
  assert.ok(userTurns[0].content.indexOf('<research_mode>') !== -1);
  assert.ok(userTurns[1].content.indexOf('<research_mode>') === -1);
});

test('every request within a run begins with the request before it, when nothing was sent for one request only', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'tidy my notes', md: 'tidy my notes' });
  const run = await runOnceForTest(store, function (index) {
    if (index === 0) return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('a', 'list_notes', {})] }, usage: null };
    if (index === 1) return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('b', 'list_tasks', {})] }, usage: null };
    return { message: { role: 'assistant', content: 'Done.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assert.strictEqual(run.length, 3);
  assertStartsWithForTest(run[1], run[0]);
  assertStartsWithForTest(run[2], run[1]);
});

test('the database keeps the tab id a later request builds the note from, and nothing else in its place', async function () {
  const chats = { 1: { id: 1 } };
  const messages = {};
  let nextId = 1;
  globalThis.ABChatShared = {
    db: {
      chats: {
        get: async function (id) { return chats[id] ? copyForTest(chats[id]) : undefined; },
        update: async function (id, patch) { Object.assign(chats[id], patch); return 1; }
      },
      messages: {
        add: async function (record) { const id = nextId++; messages[id] = Object.assign(copyForTest(record), { id: id }); return id; },
        update: async function (id, patch) { Object.assign(messages[id], patch); return 1; },
        get: async function (id) { return messages[id] ? copyForTest(messages[id]) : undefined; }
      }
    }
  };
  const created = await realRepoForTest.createMessage(1, { role: 'user', content: 'hello', sentFromTabId: 812 });
  assert.strictEqual(messages[created.id].sentFromTabId, 812);

  const plain = await realRepoForTest.createMessage(1, { role: 'user', content: 'no tab yet' });
  const plainId = plain.id;
  assert.strictEqual(messages[plainId].sentFromTabId, 0);
  const updated = await realRepoForTest.updateMessage(plainId, { sentFromTabId: 790 });
  assert.strictEqual(updated.sentFromTabId, 790);

  // A value that is not a tab id never reaches the store.
  await realRepoForTest.updateMessage(plainId, { sentFromTabId: -1 });
  await realRepoForTest.updateMessage(plainId, { sentFromTabId: '812' });
  assert.strictEqual(messages[plainId].sentFromTabId, 790);
  const junk = await realRepoForTest.createMessage(1, { role: 'user', content: 'junk', sentFromTabId: 1.5 });
  assert.strictEqual(messages[junk.id].sentFromTabId, 0);
});

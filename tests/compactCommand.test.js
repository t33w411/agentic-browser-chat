// Tests for the offscreen side of the /compact command (offscreen/agentRun.js): it folds the chat
// whatever its size, saves the summary, the skills list and the divider, logs the summarizer call,
// refuses a chat with a run or another /compact, and holds back a run that starts meanwhile until
// the summary is saved. Also that no skill can take the command's name. The model, OpenRouter and
// the store are stubbed; the panel's intercept needs a page and is not covered here.
//
// Checked against the code before this change, by running this file over a git worktree at HEAD:
// every test fails there but one, since HEAD has no agentCompactNowOffscreen listener and lets a
// skill be called compact. The test of the panel's own copy passes on both by design: it guards
// that the offscreen document never acts on that copy. The test of a run started during a /compact
// was also run with the run's wait for the in-flight compaction taken out: it fails, because the run
// read the chat before the summary was saved and sent no summary message.
//
// Each test has a time limit, since a regression here tends to leave a run or a reply waiting.

const test = require('node:test');
const assert = require('node:assert');

const runtimeStubForTest = { listeners: [], handler: function () { return { ok: true }; } };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { runtimeStubForTest.listeners.push(fn); } },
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
require('../agent/compactor.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);
const secondaryModels = require('../shared/secondaryModels.js');

const agentNsForTest = globalThis.ABChatAgent;
const realClientForTest = agentNsForTest.client;

function copyForTest(value) {
  return JSON.parse(JSON.stringify(value));
}

// A chat of three user turns whose first turn read a skill, in a store that, like the database,
// never shares objects with its callers.
function createStoreForTest() {
  const chat = {};
  const records = [
    { id: 1, chatId: 1, role: 'user', content: '/weekly-report', md: '/weekly-report' },
    { id: 2, chatId: 1, role: 'assistant', content: '', tool_calls: [{ id: 'k1', type: 'function', function: { name: 'skill', arguments: JSON.stringify({ operation: 'read', slug: 'weekly-report' }) } }] },
    { id: 3, chatId: 1, role: 'tool', tool_call_id: 'k1', content: JSON.stringify({ ok: true, operation: 'read', id: 41, title: 'Weekly report', body: 'Step 1.' }) },
    { id: 4, chatId: 1, role: 'assistant', content: 'Report drafted.', md: 'Report drafted.' },
    { id: 5, chatId: 1, role: 'user', content: 'now the monthly one', md: 'now the monthly one' },
    { id: 6, chatId: 1, role: 'assistant', content: 'Monthly drafted.', md: 'Monthly drafted.' },
    { id: 7, chatId: 1, role: 'user', content: 'and a summary', md: 'and a summary' },
    { id: 8, chatId: 1, role: 'assistant', content: 'Summary written.', md: 'Summary written.' }
  ];
  let nextId = 9;
  const events = [];
  return {
    chat: chat,
    records: records,
    events: events,
    repo: {
      getChat: async function () {
        events.push('getChat');
        return Object.assign(copyForTest(chat), { id: 1, messages: copyForTest(records) });
      },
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
      updateChat: async function (chatId, patch) {
        if (patch && patch.compactionSummary != null) events.push('saveSummary');
        Object.assign(chat, copyForTest(patch));
        return null;
      }
    }
  };
}

// OpenRouter for the summarizer. gate, when given, holds every answer until it resolves.
function installFetchForTest(okForTest, gateForTest) {
  const bodiesForTest = [];
  globalThis.fetch = async function (urlForStub, initForStub) {
    bodiesForTest.push(JSON.parse(initForStub.body));
    if (gateForTest) await gateForTest;
    if (okForTest === false) return { ok: false, status: 500, json: async function () { return {}; } };
    return {
      ok: true,
      status: 200,
      json: async function () {
        return { model: 'stub-small', choices: [{ message: { content: 'The user asked for reports.' } }], usage: { cost: 0.001 } };
      }
    };
  };
  return bodiesForTest;
}

function installEnvironmentForTest(store) {
  const logsForTest = [];
  globalThis.ABChatShared = { panelDataRepo: store.repo, secondaryModels: secondaryModels };
  globalThis.ABChatContent = { apiLogger: { writeLog: async function (record) { logsForTest.push(record); } } };
  return logsForTest;
}

function deliverForTest(message, sender) {
  return new Promise(function (resolve) {
    let answered = false;
    let keptOpen = false;
    runtimeStubForTest.listeners.forEach(function (listener) {
      const kept = listener(message, sender || {}, function (response) { answered = true; resolve(response); });
      if (kept === true) keptOpen = true;
    });
    if (!keptOpen && !answered) resolve(undefined);
  });
}

function compactForTest(sender) {
  return deliverForTest({
    action: 'agentCompactNowOffscreen',
    params: { chatId: 1, apiKey: 'k', model: 'chat/model', cheapModel: '' }
  }, sender);
}

// Starts a run and resolves with its requests at stream_end. respond(index) answers each request.
function startRunForTest(respond) {
  const requests = [];
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push(copyForTest(params.messages));
      return respond(requests.length - 1);
    }
  };
  const ended = new Promise(function (resolve) {
    runtimeStubForTest.handler = function (messageForRun) {
      if (messageForRun.action === 'offscreenStreamBroadcast' && messageForRun.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.client = realClientForTest;
          resolve(requests);
        }, 0);
      }
      return { ok: true };
    };
  });
  deliverForTest({ action: 'agentRunStart', params: { chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } } }, {});
  return ended;
}

test('a /compact folds the chat, saves the summary, the skills and the divider, and logs the call', { timeout: 10000 }, async function () {
  const store = createStoreForTest();
  const logs = installEnvironmentForTest(store);
  const bodies = installFetchForTest();

  const answer = await compactForTest();
  assert.deepStrictEqual(answer, { ok: true });
  assert.strictEqual(bodies.length, 1);
  assert.strictEqual(store.chat.compactionSummary, 'The user asked for reports.');
  assert.strictEqual(store.chat.compactedThroughMessageId, 4, 'the last two user turns stay');
  assert.deepStrictEqual(store.chat.compactionSkillsRead, [{ slug: 'weekly-report', id: 41, title: 'Weekly report' }]);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].requestType, 'compaction');
  assert.strictEqual(logs[0].status, 'success');
  assert.strictEqual(logs[0].model, 'stub-small');

  const again = await compactForTest();
  assert.deepStrictEqual(again, { ok: false, reason: 'nothing-new' });
  assert.strictEqual(bodies.length, 1, 'nothing new to fold, so no second summary');
  assert.strictEqual(logs.length, 1, 'no call, so nothing logged');
});

test('a failed summary saves nothing, answers why, and is logged as an error', { timeout: 10000 }, async function () {
  const store = createStoreForTest();
  const logs = installEnvironmentForTest(store);
  installFetchForTest(false);

  const answer = await compactForTest();
  assert.deepStrictEqual(answer, { ok: false, reason: 'summary-failed' });
  assert.strictEqual(store.chat.compactionSummary, undefined);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].status, 'error');
});

test('the panel\'s own copy of the request is left to the worker, which relays it', { timeout: 10000 }, async function () {
  const store = createStoreForTest();
  installEnvironmentForTest(store);
  const bodies = installFetchForTest();
  const answer = await compactForTest({ tab: { id: 812 } });
  assert.strictEqual(answer, undefined);
  assert.strictEqual(bodies.length, 0);
  const panelAction = await deliverForTest({ action: 'agentCompactNow', params: { chatId: 1, apiKey: 'k', model: 'chat/model' } }, {});
  assert.strictEqual(panelAction, undefined, 'the offscreen document does not answer the panel action');
});

test('a /compact refuses a chat with a run, and a second /compact while the first is running', { timeout: 10000 }, async function () {
  const store = createStoreForTest();
  installEnvironmentForTest(store);
  installFetchForTest();
  let releaseRun;
  const runGate = new Promise(function (resolve) { releaseRun = resolve; });
  const runEnded = startRunForTest(async function () {
    await runGate;
    return { message: { role: 'assistant', content: 'Done.' }, usage: null };
  });
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  assert.deepStrictEqual(await compactForTest(), { ok: false, reason: 'running' });
  releaseRun();
  await runEnded;

  let releaseSummary;
  const summaryGate = new Promise(function (resolve) { releaseSummary = resolve; });
  installFetchForTest(true, summaryGate);
  const first = compactForTest();
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  assert.deepStrictEqual(await compactForTest(), { ok: false, reason: 'busy' });
  releaseSummary();
  assert.deepStrictEqual(await first, { ok: true });
});

test('a run started during a /compact reads the chat after the summary is saved, and sends it', { timeout: 10000 }, async function () {
  const store = createStoreForTest();
  installEnvironmentForTest(store);
  let releaseSummary;
  const summaryGate = new Promise(function (resolve) { releaseSummary = resolve; });
  installFetchForTest(true, summaryGate);

  const compaction = compactForTest();
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  store.records.push({ id: 9, chatId: 1, role: 'user', content: 'one more thing', md: 'one more thing' });
  const runEnded = startRunForTest(function () {
    return { message: { role: 'assistant', content: 'Sure.' }, usage: null };
  });
  await new Promise(function (resolve) { setTimeout(resolve, 20); });
  releaseSummary();

  assert.deepStrictEqual(await compaction, { ok: true });
  const requests = await runEnded;
  const runReadAt = store.events.lastIndexOf('getChat');
  assert.ok(store.events.indexOf('saveSummary') < runReadAt, store.events.join(', '));
  assert.strictEqual(requests[0][1].role, 'user');
  assert.ok(requests[0][1].content.indexOf('The user asked for reports.') !== -1, 'the run sends the new summary');
});

test('the skill tool will not create a skill named after the command', { timeout: 10000 }, async function () {
  let createdForTest = 0;
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    panelDataRepo: {
      listNotes: async function () { return []; },
      createNote: async function () { createdForTest++; return { id: 1 }; }
    }
  };
  const resultForTest = await agentNsForTest.executeTool('skill', { operation: 'create', slug: 'compact', title: 'Compact', body: 'Do it.' }, {});
  assert.strictEqual(resultForTest.ok, false);
  assert.ok(/built-in command/.test(resultForTest.error), resultForTest.error);
  assert.strictEqual(createdForTest, 0);
});

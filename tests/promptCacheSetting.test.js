// The "Keep Claude's prompt cache for an hour" setting: its stored default, and what the agent loop
// hands the client. The client's own handling of systemCacheTtl is in tests/promptCache.test.js.
//
// Verified against the code before the setting: the default test fails there (the key is not in
// the merged settings, so it reads undefined), and both loop tests fail because the loop passed no
// systemCacheTtl.

const test = require('node:test');
const assert = require('node:assert');

const chromeStubForTest = {
  listener: null,
  syncItems: {},
  sendMessage: function () { return { ok: true }; }
};
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { chromeStubForTest.listener = fn; } },
    sendMessage: function (messageForStub, callbackForStub) {
      const responseForStub = chromeStubForTest.sendMessage(messageForStub);
      if (typeof callbackForStub === 'function') setTimeout(function () { callbackForStub(responseForStub); }, 0);
    }
  },
  storage: {
    sync: {
      get: function (keys, callback) {
        const out = {};
        (Array.isArray(keys) ? keys : [keys]).forEach(function (k) { if (k in chromeStubForTest.syncItems) out[k] = chromeStubForTest.syncItems[k]; });
        setTimeout(function () { callback(out); }, 0);
      },
      set: function (items, callback) {
        Object.assign(chromeStubForTest.syncItems, JSON.parse(JSON.stringify(items)));
        setTimeout(function () { if (callback) callback(); }, 0);
      }
    }
  }
};

require('../shared/storage.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
require('../agent/hooks/registry.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);

const storageManagerForTest = globalThis.ABChatShared.storageManager;
const agentNsForTest = globalThis.ABChatAgent;
const realClientForTest = agentNsForTest.client;
const realToolDefsForTest = agentNsForTest.toolDefs;

test('the hour-long cache is on by default, and turning it off is kept', async function () {
  chromeStubForTest.syncItems = {};
  assert.strictEqual((await storageManagerForTest.getSettings()).longPromptCache, true);
  const saved = await storageManagerForTest.saveSettingsWithStatus({ longPromptCache: false });
  assert.strictEqual(saved.ok, true);
  assert.strictEqual((await storageManagerForTest.getSettings()).longPromptCache, false);
  // Saving another setting leaves it off.
  await storageManagerForTest.saveSettings({ alertSound: false });
  assert.strictEqual((await storageManagerForTest.getSettings()).longPromptCache, false);
  await storageManagerForTest.saveSettings({ longPromptCache: true });
  assert.strictEqual((await storageManagerForTest.getSettings()).longPromptCache, true);
});

// Runs one agent run that answers at once, and returns the params of its one model request.
function requestParamsForRun(extraParams) {
  const store = [{ id: 1, chatId: 1, role: 'user', content: 'hi', md: 'hi' }];
  globalThis.ABChatShared.panelDataRepo = {
    getChat: async function () { return { id: 1, messages: store.map(function (m) { return Object.assign({}, m); }) }; },
    createMessage: async function (chatId, record) {
      const saved = Object.assign({ id: store.length + 1, chatId: chatId }, record);
      store.push(saved);
      return Object.assign({}, saved);
    },
    updateMessage: async function () { return null; },
    updateChat: async function () { return null; }
  };
  agentNsForTest.toolDefs = [];
  const seen = [];
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      seen.push(params);
      return { message: { role: 'assistant', content: 'Hello.' }, usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, cost: 0.0001 } };
    }
  };
  return new Promise(function (resolve) {
    chromeStubForTest.sendMessage = function (message) {
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.client = realClientForTest;
          agentNsForTest.toolDefs = realToolDefsForTest;
          chromeStubForTest.sendMessage = function () { return { ok: true }; };
          resolve(seen);
        }, 0);
      }
      return { ok: true };
    };
    chromeStubForTest.listener({
      action: 'agentRunStart',
      params: Object.assign({ chatId: 1, model: 'anthropic/claude-haiku-5.5', apiKey: 'k', pricing: { completionCostPerMillion: 1 } }, extraParams)
    }, {}, function () {});
  });
}

test('the agent loop asks for the hour-long system cache when the setting is on or not sent', async function () {
  const on = await requestParamsForRun({ longPromptCache: true });
  assert.strictEqual(on.length, 1);
  assert.strictEqual(on[0].systemCacheTtl, '1h');
  // A panel copy from before the setting sends nothing, and gets the default.
  const unset = await requestParamsForRun({});
  assert.strictEqual(unset[0].systemCacheTtl, '1h');
});

test('the agent loop asks for the five-minute cache when the setting is off', async function () {
  const off = await requestParamsForRun({ longPromptCache: false });
  assert.strictEqual(off.length, 1);
  assert.strictEqual(off[0].systemCacheTtl, '');
});

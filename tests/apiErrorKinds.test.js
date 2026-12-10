// The kind of a failed model request, from the client's error to the notice the loop saves: the
// classifier in agent/apiErrorKinds.js, the status and body agent/client.js puts on the error, the
// loop saving the kind on the error notice and sending it with stream_system_notice, and the
// repository's message copier keeping it.
//
// Checked against the code before this change, with only agent/apiErrorKinds.js and
// panel/panelHints.js added: 6 of the 11 tests fail. The client test fails (the error had no status
// or bodyText), both loop tests fail (the notice had no errorKind and the event carried only text),
// the repository test fails (createMessage dropped the field), and the panel source and load order
// tests fail. The classifier tests pass there because the module is new, and the no-kind loop test
// passes there as it should, since it pins what a notice with no kind looks like.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_FOR_TEST = path.join(__dirname, '..');

const chromeStubForTest = {
  listener: null,
  sendMessage: function () {}
};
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

const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
const apiErrorKinds = require('../agent/apiErrorKinds.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);
const hints = require('../panel/panelHints.js');

const agentNsForTest = globalThis.ABChatAgent;
const realClientForTest = agentNsForTest.client;

// ---------------------------------------------------------------------------
// agent/apiErrorKinds.js
// ---------------------------------------------------------------------------

test('each status OpenRouter fails with maps to the kind whose fix applies', function () {
  const kindOf = function (info) { return apiErrorKinds.classify(info); };
  assert.strictEqual(kindOf({ status: 401, body: '{"error":{"message":"No auth credentials found"}}' }), 'key-refused');
  assert.strictEqual(kindOf({ status: 402 }), 'out-of-credits');
  assert.strictEqual(kindOf({ isCreditsError: true }), 'out-of-credits');
  assert.strictEqual(kindOf({ status: 403, body: 'Input flagged by moderation' }), 'content-refused');
  assert.strictEqual(kindOf({ status: 404, body: 'No endpoints found matching your data policy (Free model publication)' }), 'free-data-policy');
  assert.strictEqual(kindOf({ status: 404, body: 'No endpoints found for x/y' }), 'model-unavailable');
  assert.strictEqual(kindOf({ status: 503, body: 'No available model provider' }), 'model-unavailable');
  assert.strictEqual(kindOf({ status: 429, model: 'meta/llama:free' }), 'rate-limited-free');
  assert.strictEqual(kindOf({ status: 429, model: 'openrouter/free' }), 'rate-limited-free');
  assert.strictEqual(kindOf({ status: 429, model: 'anthropic/claude-sonnet-5.5' }), 'provider-busy');
  assert.strictEqual(kindOf({ status: 502 }), 'provider-busy');
  assert.strictEqual(kindOf({ status: 504 }), 'provider-busy');
  assert.strictEqual(kindOf({ status: 400, body: "This endpoint's maximum context length is 128000 tokens. However, you requested about 140000 tokens" }), 'context-too-long');
  assert.strictEqual(kindOf({ status: 413 }), 'context-too-long');
});

test('an error with no status, or one with no fix, has no kind', function () {
  assert.strictEqual(apiErrorKinds.classify({}), '');
  assert.strictEqual(apiErrorKinds.classify(null), '');
  assert.strictEqual(apiErrorKinds.classify({ status: 400, body: 'Invalid tool schema' }), '');
  assert.strictEqual(apiErrorKinds.classify({ status: 'abc' }), '');
});

test('every kind the classifier returns has a fix in the panel, and every fix has a kind', function () {
  assert.deepStrictEqual(Object.keys(hints.FIX_HINTS).sort(), apiErrorKinds.KINDS.slice().sort());
});

// The test above compares KINDS with FIX_HINTS, so a kind classify() returns but KINDS leaves out
// passes it and shows the error with no fix. This reads the kinds off classify()'s returns instead.
// Checked in a scratch copy by making classify() return 'teapot' for a 418: this test fails there
// and the one above passes.
test('every kind classify() can return is listed in KINDS', function () {
  const source = fs.readFileSync(path.join(ROOT_FOR_TEST, 'agent', 'apiErrorKinds.js'), 'utf8');
  const at = source.indexOf('function classifyForApiErrorKinds(');
  const end = source.indexOf('\n  }\n', at);
  assert.ok(at !== -1 && end !== -1);
  const returned = new Set();
  source.slice(at, end).replace(/(?:return|\?|:)\s*'([a-z-]+)'/g, function (match, kind) {
    returned.add(kind);
    return match;
  });
  assert.ok(returned.size >= apiErrorKinds.KINDS.length, 'read ' + returned.size + ' kinds off classify()');
  returned.forEach(function (kind) {
    assert.ok(apiErrorKinds.KINDS.indexOf(kind) !== -1, kind + ' is returned by classify() but missing from KINDS');
  });
});

test('the free model rule matches the panel\'s free model notice', function () {
  const panelSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelRuntime.js'), 'utf8');
  assert.ok(panelSource.indexOf("const FREE_ROUTER_MODEL_ID_FOR_PANEL_RUNTIME = 'openrouter/free';") !== -1);
  assert.ok(/const FREE_MODEL_VARIANT_SUFFIX_FOR_PANEL_RUNTIME = ':free';/.test(panelSource));
});

// ---------------------------------------------------------------------------
// agent/client.js
// ---------------------------------------------------------------------------

test('a refused request throws an error that carries its status and response text', async function () {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function () {
    return new Response('{"error":{"message":"No endpoints found matching your data policy"}}', { status: 404 });
  };
  try {
    await assert.rejects(
      realClientForTest.streamCompletion({ model: 'x/y:free', apiKey: 'k', messages: [{ role: 'user', content: 'hi' }] }),
      function (err) {
        assert.strictEqual(err.status, 404);
        assert.ok(/data policy/.test(err.bodyText));
        assert.ok(/^OpenRouter error 404: /.test(err.message), 'the message keeps its form for the API log');
        return true;
      }
    );
    globalThis.fetch = async function () { return new Response('', { status: 402 }); };
    await assert.rejects(
      realClientForTest.streamCompletion({ model: 'x/y', apiKey: 'k', messages: [{ role: 'user', content: 'hi' }] }),
      function (err) { return err.isCreditsError === true && err.status === 402; }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js
// ---------------------------------------------------------------------------

function runFailingLoopForTest(errorForRun, modelForRun) {
  const storeForLoop = [{ id: 1, chatId: 1, role: 'user', content: 'hello', md: 'hello' }];
  const noticeEvents = [];
  let nextIdForLoop = 2;
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: storeForLoop.slice() }; },
      createMessage: async function (chatId, record) {
        const saved = Object.assign({ id: nextIdForLoop++, chatId: chatId }, record);
        storeForLoop.push(saved);
        return saved;
      },
      updateMessage: async function () { return null; },
      updateChat: async function () { return null; }
    }
  };
  agentNsForTest.client = {
    streamCompletion: async function () { throw errorForRun; }
  };
  return new Promise(function (resolve) {
    chromeStubForTest.sendMessage = function (message) {
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_system_notice') {
        noticeEvents.push(message.payload);
      }
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.client = realClientForTest;
          resolve({ store: storeForLoop, noticeEvents: noticeEvents });
        }, 0);
      }
      return { ok: true };
    };
    chromeStubForTest.listener({
      action: 'agentRunStart',
      params: { chatId: 1, model: modelForRun, apiKey: 'k', pricing: { completionCostPerMillion: 1 } }
    }, {}, function () {});
  });
}

test('a run that ends on a refused request saves the error notice with its kind and sends the kind live', async function () {
  const refused = new Error('OpenRouter error 401: {"error":{"message":"User not found."}}');
  refused.status = 401;
  refused.bodyText = '{"error":{"message":"User not found."}}';
  const result = await runFailingLoopForTest(refused, 'anthropic/claude-haiku-5.5');
  const notices = result.store.filter(function (m) { return m.systemNotice; });
  assert.strictEqual(notices.length, 1);
  assert.ok(/^Error: OpenRouter error 401/.test(notices[0].content));
  assert.strictEqual(notices[0].errorKind, 'key-refused');
  const live = result.noticeEvents.filter(function (p) { return p && /^Error:/.test(p.text); });
  assert.strictEqual(live.length, 1);
  assert.strictEqual(live[0].errorKind, 'key-refused');
});

test('the run\'s model decides whether a rate limit is a free model\'s', async function () {
  const limited = new Error('OpenRouter error 429: rate limited');
  limited.status = 429;
  limited.bodyText = 'rate limited';
  const free = await runFailingLoopForTest(limited, 'meta/llama-4:free');
  assert.strictEqual(free.store.filter(function (m) { return m.systemNotice; })[0].errorKind, 'rate-limited-free');
  const paid = await runFailingLoopForTest(limited, 'openai/gpt-6-luna');
  assert.strictEqual(paid.store.filter(function (m) { return m.systemNotice; })[0].errorKind, 'provider-busy');
});

test('an error with no kind saves the notice without one', async function () {
  const unknown = new Error('Something else went wrong');
  const result = await runFailingLoopForTest(unknown, 'x/y');
  const notice = result.store.filter(function (m) { return m.systemNotice; })[0];
  assert.ok(notice);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(notice, 'errorKind'), false);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(result.noticeEvents[0], 'errorKind'), false);
});

// ---------------------------------------------------------------------------
// The two message copiers
// ---------------------------------------------------------------------------

test('the database keeps an error notice\'s kind and refuses junk in its place', async function () {
  require('../background/panelDataRepoImpl.js');
  const repo = globalThis.ABChatShared.panelDataRepo;
  const messages = {};
  let nextId = 1;
  globalThis.ABChatShared.db = {
    chats: {
      get: async function (id) { return { id: id }; },
      update: async function () { return 1; }
    },
    messages: {
      add: async function (record) { const id = nextId++; messages[id] = Object.assign(JSON.parse(JSON.stringify(record)), { id: id }); return id; },
      update: async function (id, patch) { Object.assign(messages[id], patch); return 1; },
      get: async function (id) { return messages[id] ? JSON.parse(JSON.stringify(messages[id])) : undefined; }
    }
  };
  const kept = await repo.createMessage(1, { role: 'assistant', content: 'Error: x', systemNotice: true, errorKind: 'key-refused' });
  assert.strictEqual(messages[kept.id].errorKind, 'key-refused');
  const junk = await repo.createMessage(1, { role: 'assistant', content: 'Error: y', systemNotice: true, errorKind: '<b>bad</b>' });
  assert.strictEqual(messages[junk.id].errorKind, '');
  const plain = await repo.createMessage(1, { role: 'user', content: 'hi' });
  assert.strictEqual(messages[plain.id].errorKind, '');
});

test('the panel\'s message copier keeps the kind, and the notice renders the fix from it', function () {
  const panelSource = fs.readFileSync(path.join(ROOT_FOR_TEST, 'panel', 'panelRuntime.js'), 'utf8');
  assert.ok(/errorKind: \(typeof safeMessageForPanelRuntime\.errorKind === 'string'/.test(panelSource), 'message copier');
  assert.ok(panelSource.indexOf('fixHintHtmlForPanelRuntime(msg.errorKind)') !== -1, 'saved notice');
  assert.ok(panelSource.indexOf('appendSystemMsgToContainerForPanelRuntime(noticeTextForRemote, noticeKindForRemote)') !== -1, 'live notice');
});

test('the classifier loads in the offscreen document before the loop', function () {
  const offscreen = fs.readFileSync(path.join(ROOT_FOR_TEST, 'offscreen', 'offscreen.html'), 'utf8');
  const at = offscreen.indexOf('../agent/apiErrorKinds.js');
  assert.ok(at !== -1 && at < offscreen.indexOf('src="agentRun.js"'));
});

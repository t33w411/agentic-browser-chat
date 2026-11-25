// Tests for the helper models picked in Settings (shared/secondaryModels.js): the defaults, what a
// stored value resolves to, which models each picker lists, the four script lists that load the
// module, and that each side job sends the picked model. OpenRouter and the service worker are
// stubbed, and each test reads back the request body.
//
// Checked against the code before this change, by running this file over a copy of HEAD with only
// shared/secondaryModels.js added: the seven tests that pass a picked model fail there, because each
// job sent its own hard-coded model whatever was passed, and the script-list test fails because no
// list loaded the module. The rest pass there and guard what must not change: the tests of the
// module alone, the two that expect the default with nothing picked, and the free-model title. The
// picker filter tests say what they were checked against.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/tools.js');
require('../agent/toolExec.js');
require('../agent/client.js');
require('../agent/compactor.js');

const agentNsForTest = globalThis.ABChatAgent;
const IMAGE_DATA_URL_FOR_TEST = 'data:image/png;base64,AAAA';
const PICKED_CHEAP_FOR_TEST = 'cheapvendor/picked-small';
const PICKED_VISION_FOR_TEST = 'visionvendor/picked-eyes';

// Stubs the service worker (answering each message by its action), OpenRouter, and the blob store.
// The shared namespace keeps the module, as every script list loads it. Returns the request bodies
// sent to OpenRouter.
function installStubsForTest(workerAnswersForTest) {
  const stateForTest = { completions: [] };
  globalThis.chrome = {
    runtime: {
      lastError: null,
      sendMessage: function (messageForStub, callbackForStub) {
        const answerForStub = (workerAnswersForTest || {})[messageForStub.action];
        const responseForStub = typeof answerForStub === 'function' ? answerForStub(messageForStub) : answerForStub;
        if (typeof callbackForStub === 'function') setTimeout(function () { callbackForStub(responseForStub); }, 0);
      }
    }
  };
  globalThis.fetch = async function (urlForStub, initForStub) {
    stateForTest.completions.push(JSON.parse(initForStub.body));
    return {
      ok: true,
      status: 200,
      json: async function () {
        return { model: 'stub-model', choices: [{ message: { content: 'Stub answer' } }], usage: { cost: 0.0001 } };
      }
    };
  };
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    panelDataRepo: {
      getAttachmentBlob: async function (idForStub) {
        if (idForStub !== 5) return null;
        return { id: 5, name: 'receipt.png', mimeType: 'image/png', size: 3, dataUrl: IMAGE_DATA_URL_FOR_TEST };
      }
    }
  };
  return stateForTest;
}

function contextForTest(extraForTest) {
  return Object.assign({
    apiKey: 'test-key',
    model: 'chat/model',
    chatId: 7,
    // web_fetch refuses a URL the conversation has not mentioned.
    messages: [{ role: 'user', content: 'see https://example.com/pricing and https://example.com/chart.png' }],
    captureScreenshot: async function () { return { ok: true, dataUrl: IMAGE_DATA_URL_FOR_TEST }; }
  }, extraForTest || {});
}

function firstModelOfBodyForTest(bodyForTest) {
  return bodyForTest.model || (Array.isArray(bodyForTest.models) ? bodyForTest.models[0] : '');
}

const TEXT_PAGE_FOR_TEST = { ok: true, url: 'https://example.com/pricing', title: 'Pricing', content: 'Basic plan: $8 per seat per month.', isHtml: false, mimeType: 'text/plain' };
const IMAGE_PAGE_FOR_TEST = { ok: true, url: 'https://example.com/chart.png', isImage: true, mimeType: 'image/png', dataUrl: IMAGE_DATA_URL_FOR_TEST, size: 3 };

// ---------------------------------------------------------------------------
// shared/secondaryModels.js
// ---------------------------------------------------------------------------

test('an empty or missing stored value means the default, and a picked model is used trimmed', function () {
  assert.strictEqual(secondaryModels.DEFAULT_CHEAP_MODEL, 'openai/gpt-4.1-nano');
  assert.strictEqual(secondaryModels.DEFAULT_VISION_MODEL, 'openai/gpt-4.1-mini');
  [undefined, null, '', '   ', 5, {}].forEach(function (storedForTest) {
    assert.strictEqual(secondaryModels.cheapModel(storedForTest), secondaryModels.DEFAULT_CHEAP_MODEL);
    assert.strictEqual(secondaryModels.visionModel(storedForTest), secondaryModels.DEFAULT_VISION_MODEL);
  });
  assert.strictEqual(secondaryModels.cheapModel('  ' + PICKED_CHEAP_FOR_TEST + ' '), PICKED_CHEAP_FOR_TEST);
  assert.strictEqual(secondaryModels.visionModel(PICKED_VISION_FOR_TEST), PICKED_VISION_FOR_TEST);
});

test('the two settings have their own storage keys', function () {
  assert.deepStrictEqual(secondaryModels.STORAGE_KEYS, {
    cheap: 'abchat_selected_cheap_model',
    vision: 'abchat_selected_vision_model'
  });
});

// The picker filters. Checked against the module before the filter: there cheapCandidates did not
// exist, so the first two tests fail on it, and visionCandidates listed every model that takes
// images, so the third fails because it lists the free, the small and the router models.
function pickerModelForTest(id, prompt, completion, contextLength, supportsVision) {
  return { id, promptCostPerMillion: prompt, completionCostPerMillion: completion, contextLength, supportsVision };
}

const PICKER_LIST_FOR_TEST = [
  pickerModelForTest('openai/gpt-4.1-nano', 0.1, 0.4, 1047576, true),
  pickerModelForTest('vendor/exactly-1m-text', 0.05, 0.2, 1000000, false),
  pickerModelForTest('vendor/output-priced-only', 0, 0.3, 1048576, true),
  pickerModelForTest('vendor/just-under-1m', 0.05, 0.2, 999999, true),
  pickerModelForTest('vendor/claude-like-200k', 1, 5, 200000, true),
  pickerModelForTest('vendor/no-context', 0.05, 0.2, null, true),
  pickerModelForTest('vendor/big-free:free', 0.1, 0.4, 1048576, true),
  pickerModelForTest('vendor/zero-priced', 0, 0, 1048576, true),
  pickerModelForTest('openrouter/auto', -1000000, -1000000, 2000000, true),
  pickerModelForTest('vendor/unknown-price', null, null, 1048576, true),
  null
];

test('the helper picker lists priced models with a context window of at least 1M tokens', function () {
  assert.deepStrictEqual(secondaryModels.MIN_CONTEXT_TOKENS, { cheap: 1000000, vision: 1000000 });
  assert.deepStrictEqual(secondaryModels.cheapCandidates(PICKER_LIST_FOR_TEST).map(function (m) { return m.id; }),
    ['openai/gpt-4.1-nano', 'vendor/exactly-1m-text', 'vendor/output-priced-only']);
});

test('the helper picker leaves out free variants, zero prices, router aliases and unknown prices', function () {
  const listedForTest = secondaryModels.cheapCandidates(PICKER_LIST_FOR_TEST).map(function (m) { return m.id; });
  ['vendor/big-free:free', 'vendor/zero-priced', 'openrouter/auto', 'vendor/unknown-price', 'vendor/no-context', 'vendor/just-under-1m', 'vendor/claude-like-200k']
    .forEach(function (idForTest) { assert.ok(listedForTest.indexOf(idForTest) === -1, idForTest); });
  assert.deepStrictEqual(secondaryModels.cheapCandidates(null), []);
});

test('the vision picker lists the same priced 1M models, only those that take images', function () {
  assert.deepStrictEqual(secondaryModels.visionCandidates(PICKER_LIST_FOR_TEST).map(function (m) { return m.id; }),
    ['openai/gpt-4.1-nano', 'vendor/output-priced-only']);
  assert.deepStrictEqual(secondaryModels.visionCandidates(null), []);
});

// ---------------------------------------------------------------------------
// The four script lists
// ---------------------------------------------------------------------------

function tabMessagingListForTest() {
  const sourceForTest = fs.readFileSync(path.join(REPO_ROOT, 'background/tabMessaging.js'), 'utf8');
  const blockForTest = sourceForTest.slice(sourceForTest.indexOf('injectableJsFilesForTabMessaging = ['));
  return blockForTest.slice(0, blockForTest.indexOf('];')).match(/"[^"]+"/g).map(function (q) { return q.slice(1, -1); });
}

function manifestListForTest() {
  const manifestForTest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
  return manifestForTest.content_scripts.find(function (entry) { return entry.js.indexOf('panel/panelRuntime.js') !== -1; }).js;
}

test('every script list loads the module once, right after shared/storage.js and before its readers', function () {
  const readersInContentForTest = ['agent/toolExec.js', 'agent/client.js', 'agent/compactor.js', 'panel/panelRuntime.js'];
  [['manifest.json', manifestListForTest()], ['background/tabMessaging.js', tabMessagingListForTest()]].forEach(function (pairForTest) {
    const listForTest = pairForTest[1];
    const atForTest = listForTest.indexOf('shared/secondaryModels.js');
    assert.strictEqual(listForTest.filter(function (f) { return f === 'shared/secondaryModels.js'; }).length, 1, pairForTest[0]);
    assert.strictEqual(listForTest[atForTest - 1], 'shared/storage.js', pairForTest[0]);
    readersInContentForTest.forEach(function (readerForTest) {
      assert.ok(atForTest < listForTest.indexOf(readerForTest), pairForTest[0] + ': before ' + readerForTest);
    });
  });

  const htmlForTest = fs.readFileSync(path.join(REPO_ROOT, 'offscreen/offscreen.html'), 'utf8');
  const tagForTest = '<script src="../shared/secondaryModels.js"></script>';
  assert.strictEqual(htmlForTest.split(tagForTest).length - 1, 1);
  assert.ok(htmlForTest.indexOf('../shared/storage.js') < htmlForTest.indexOf(tagForTest));
  ['pdfOcr.js', '../agent/toolExec.js', '../agent/client.js', '../agent/compactor.js', 'agentRun.js'].forEach(function (readerForTest) {
    assert.ok(htmlForTest.indexOf(tagForTest) < htmlForTest.indexOf('<script src="' + readerForTest + '">'), 'offscreen.html: before ' + readerForTest);
  });

  const workerForTest = fs.readFileSync(path.join(REPO_ROOT, 'background/service-worker.js'), 'utf8');
  const importsForTest = workerForTest.slice(0, workerForTest.indexOf(');'));
  assert.ok(/importScripts\(/.test(importsForTest));
  assert.ok(importsForTest.indexOf('"../shared/storage.js",\n  "../shared/secondaryModels.js",') !== -1);
});

// ---------------------------------------------------------------------------
// Each job sends the picked model
// ---------------------------------------------------------------------------

test('the web_fetch summarizer sends the picked helper model, with the chat model behind it', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: TEXT_PAGE_FOR_TEST });
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing' }, contextForTest({ cheapModel: PICKED_CHEAP_FOR_TEST }));
  assert.strictEqual(stateForTest.completions.length, 1);
  assert.deepStrictEqual(stateForTest.completions[0].models, [PICKED_CHEAP_FOR_TEST, 'chat/model']);
});

test('the web_fetch summarizer falls back to the default helper model when the context has none', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: TEXT_PAGE_FOR_TEST });
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing' }, contextForTest());
  assert.strictEqual(firstModelOfBodyForTest(stateForTest.completions[0]), secondaryModels.DEFAULT_CHEAP_MODEL);
});

test('a web_fetch image goes to the chat model first, then the picked vision model', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: IMAGE_PAGE_FOR_TEST });
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/chart.png' }, contextForTest({ visionModel: PICKED_VISION_FOR_TEST }));
  assert.deepStrictEqual(stateForTest.completions[0].models, ['chat/model', PICKED_VISION_FOR_TEST]);
});

test('take_screenshot sends the picked vision model behind the chat model', async function () {
  const stateForTest = installStubsForTest({});
  await agentNsForTest.executeTool('take_screenshot', {}, contextForTest({ visionModel: PICKED_VISION_FOR_TEST }));
  assert.deepStrictEqual(stateForTest.completions[0].models, ['chat/model', PICKED_VISION_FOR_TEST]);
});

test('reading an image attachment sends the picked vision model, or the default with none', async function () {
  const pickedStateForTest = installStubsForTest({});
  await agentNsForTest.executeTool('read', { type: 'attachment', id: 5 }, contextForTest({ visionModel: PICKED_VISION_FOR_TEST }));
  assert.deepStrictEqual(pickedStateForTest.completions[0].models, ['chat/model', PICKED_VISION_FOR_TEST]);

  const defaultStateForTest = installStubsForTest({});
  await agentNsForTest.executeTool('read', { type: 'attachment', id: 5 }, contextForTest());
  assert.deepStrictEqual(defaultStateForTest.completions[0].models, ['chat/model', secondaryModels.DEFAULT_VISION_MODEL]);
});

test('title generation sends the picked helper model first', async function () {
  const stateForTest = installStubsForTest({});
  const resultForTest = await agentNsForTest.client.generateTitle({
    apiKey: 'test-key', userMessage: 'how do heat pumps work', fallbackModel: 'chat/model', primaryModel: PICKED_CHEAP_FOR_TEST
  });
  assert.ok(resultForTest && resultForTest.title);
  assert.deepStrictEqual(stateForTest.completions[0].models, [PICKED_CHEAP_FOR_TEST, 'chat/model']);
});

test('title generation for a free chat model still uses only free models, whatever is picked', async function () {
  const stateForTest = installStubsForTest({});
  await agentNsForTest.client.generateTitle({
    apiKey: 'test-key', userMessage: 'how do heat pumps work', fallbackModel: 'openrouter/free', primaryModel: PICKED_CHEAP_FOR_TEST
  });
  assert.strictEqual(stateForTest.completions[0].models[0], 'openrouter/free');
  assert.ok(stateForTest.completions[0].models.indexOf(PICKED_CHEAP_FOR_TEST) === -1);
});

function longChatForTest() {
  const messagesForTest = [];
  for (let i = 0; i < 6; i++) {
    messagesForTest.push({ id: messagesForTest.length + 1, role: 'user', content: 'Question ' + i + ' ' + 'x'.repeat(400) });
    messagesForTest.push({ id: messagesForTest.length + 1, role: 'assistant', content: 'Answer ' + i + ' ' + 'y'.repeat(400) });
  }
  return messagesForTest;
}

test('compaction summarizes with the picked helper model, with the chat model behind it', async function () {
  const stateForTest = installStubsForTest({});
  const resultForTest = await agentNsForTest.compactor.maybeCompact({
    apiKey: 'test-key', model: 'chat/model', summarizerModel: PICKED_CHEAP_FOR_TEST,
    messages: longChatForTest(), existingSummary: '', compactedThroughMessageId: null,
    systemOverheadTokens: 0, contextWindow: 1000
  });
  assert.strictEqual(resultForTest.didCompact, true);
  assert.deepStrictEqual(stateForTest.completions[0].models, [PICKED_CHEAP_FOR_TEST, 'chat/model']);
});

test('compaction without a picked model uses the default helper model', async function () {
  const stateForTest = installStubsForTest({});
  await agentNsForTest.compactor.maybeCompact({
    apiKey: 'test-key', model: 'chat/model', messages: longChatForTest(), existingSummary: '',
    compactedThroughMessageId: null, systemOverheadTokens: 0, contextWindow: 1000
  });
  assert.strictEqual(firstModelOfBodyForTest(stateForTest.completions[0]), secondaryModels.DEFAULT_CHEAP_MODEL);
});

// Tests for the briefs that the models reading content for the agent are given (agent/toolExec.js):
// the summarizer behind web_fetch and read_tab, the vision model behind web_fetch images,
// take_screenshot and image attachments, and the search model behind web_search. Each is told what
// the agent needs and, when the agent gives one, its purpose. Also covers web_fetch returning an
// API answer as its raw body when no prompt is given, which its description promised and the code
// did not do: every non-image response went to the summarizer.
//
// The service worker and OpenRouter are stubbed; each test reads back what the secondary model
// was sent. Checked against the code before this change: every purpose test fails there (the
// purpose never reached any model, and the read tool's image path ignored prompt too), and the
// raw-body tests fail because the summarizer ran and its answer replaced the body. Six tests pass
// against that code too, and guard what must not change: the default questions with no prompt or
// purpose (screenshot and attachment), a GET page with no prompt, JSON with a prompt, an HTML
// answer to a POST, and the user's message staying out of every brief.

const test = require('node:test');
const assert = require('node:assert');

const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/tools.js');
require('../agent/toolExec.js');

const agentNsForTest = globalThis.ABChatAgent;
const USER_TEXT_FOR_TEST = 'Please compare https://example.com/pricing and https://api.example.com/items for my team';
const IMAGE_DATA_URL_FOR_TEST = 'data:image/png;base64,AAAA';

function contextForTest(extraForTest) {
  return Object.assign({
    apiKey: 'test-key',
    model: 'test-model',
    chatId: 7,
    messages: [{ role: 'user', content: USER_TEXT_FOR_TEST }],
    captureScreenshot: async function () { return { ok: true, dataUrl: IMAGE_DATA_URL_FOR_TEST }; }
  }, extraForTest || {});
}

// Stubs the service worker (answering each message by its action), OpenRouter, and the blob store.
// Returns the messages sent to the worker and the request bodies sent to OpenRouter.
function installStubsForTest(workerAnswersForTest) {
  const stateForTest = { sent: [], completions: [] };
  globalThis.chrome = {
    runtime: {
      lastError: null,
      sendMessage: function (messageForStub, callbackForStub) {
        stateForTest.sent.push(messageForStub);
        const answerForStub = workerAnswersForTest[messageForStub.action];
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
        return { model: 'stub-model', choices: [{ message: { content: 'STUB ANSWER' } }], usage: { cost: 0.0001 } };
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

function textPageForTest(extraForTest) {
  return Object.assign({ ok: true, url: 'https://example.com/pricing', title: 'Pricing', content: 'Basic plan: $8 per seat per month. Pro plan: $15.', isHtml: false, mimeType: 'text/plain' }, extraForTest || {});
}

function userTextOfCompletionForTest(completionForTest) {
  const userMessageForTest = completionForTest.messages.find(function (m) { return m.role === 'user'; });
  if (typeof userMessageForTest.content === 'string') return userMessageForTest.content;
  return userMessageForTest.content.filter(function (p) { return p.type === 'text'; }).map(function (p) { return p.text; }).join('\n');
}

function systemTextOfCompletionForTest(completionForTest) {
  const systemMessageForTest = completionForTest.messages.find(function (m) { return m.role === 'system'; });
  return systemMessageForTest ? systemMessageForTest.content : '';
}

const PROMPT_FOR_TEST = 'What does each plan cost per seat?';
const PURPOSE_FOR_TEST = 'Comparing per-seat prices across three vendors to recommend one for a 5-person team.';

test('web_fetch gives the summarizer the prompt, the purpose, and the rules for using them', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: textPageForTest() });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', {
    url: 'https://example.com/pricing', prompt: PROMPT_FOR_TEST, purpose: PURPOSE_FOR_TEST
  }, contextForTest());
  assert.strictEqual(resultForTest.ok, true);
  assert.strictEqual(stateForTest.completions.length, 1);
  const userTextForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.ok(userTextForTest.endsWith(
    'What the agent needs: ' + PROMPT_FOR_TEST + '\nWhy it needs this and what it will do with your answer: ' + PURPOSE_FOR_TEST
  ), userTextForTest);
  const systemTextForTest = systemTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(systemTextForTest, /You are a web content extractor/);
  assert.match(systemTextForTest, /say so in your first sentence/);
  assert.match(resultForTest.content, /STUB ANSWER/);
  assert.strictEqual(resultForTest.raw, undefined);
});

test('web_fetch with a purpose and no prompt pairs the purpose with the default summary request', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: textPageForTest() });
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing', purpose: PURPOSE_FOR_TEST }, contextForTest());
  const userTextForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(userTextForTest, /What the agent needs: Summarize the key information from this web page/);
  assert.match(userTextForTest, new RegExp('what it will do with your answer: ' + PURPOSE_FOR_TEST.replace(/[.]/g, '\\.')));
});

test('web_fetch reads empty prompt and purpose strings as absent', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: textPageForTest() });
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing', prompt: '  ', purpose: '' }, contextForTest());
  const userTextForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(userTextForTest, /What the agent needs: Summarize the key information/);
  assert.doesNotMatch(userTextForTest, /Why it needs this/);
});

test('web_fetch of a GET page with no prompt is still summarized', async function () {
  const stateForTest = installStubsForTest({ agentWebFetch: textPageForTest() });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing' }, contextForTest());
  assert.strictEqual(stateForTest.completions.length, 1);
  assert.match(resultForTest.content, /STUB ANSWER/);
});

const JSON_BODY_FOR_TEST = '{"items":[{"id":9007199254740993,"name":"Order A"}],"next":null}';

test('web_fetch returns a JSON response with no prompt as its raw body, with no summarizer call', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: '', content: JSON_BODY_FOR_TEST, isHtml: false, mimeType: 'application/json' }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://api.example.com/items', purpose: PURPOSE_FOR_TEST }, contextForTest());
  assert.strictEqual(resultForTest.ok, true);
  assert.strictEqual(stateForTest.completions.length, 0);
  assert.strictEqual(resultForTest.raw, true);
  // The id is past 2^53, so the body must be passed on as text, never parsed and serialized again.
  assert.ok(resultForTest.content.includes(JSON_BODY_FOR_TEST), resultForTest.content);
  assert.match(resultForTest.content, /^\[EXTERNAL CONTENT/);
});

test('web_fetch recognises JSON by its body when the response carries no type', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: '', content: '\n' + JSON_BODY_FOR_TEST, isHtml: false }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://api.example.com/items' }, contextForTest());
  assert.strictEqual(stateForTest.completions.length, 0);
  assert.strictEqual(resultForTest.raw, true);
});

test('web_fetch of JSON with a prompt still goes to the summarizer', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: '', content: JSON_BODY_FOR_TEST, isHtml: false, mimeType: 'application/vnd.api+json' }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://api.example.com/items', prompt: 'List the order names.' }, contextForTest());
  assert.strictEqual(stateForTest.completions.length, 1);
  assert.strictEqual(resultForTest.raw, undefined);
});

test('web_fetch returns a non-HTML POST response with no prompt as its raw body', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: '', content: 'created 42', isHtml: false, mimeType: 'text/plain' }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', {
    url: 'https://api.example.com/items', method: 'POST', body: '{"name":"x"}'
  }, contextForTest());
  assert.strictEqual(stateForTest.completions.length, 0);
  assert.strictEqual(resultForTest.raw, true);
  assert.match(resultForTest.content, /created 42/);
});

test('web_fetch of an HTML response to POST with no prompt is still summarized', async function () {
  // Node has no DOMParser, so the flattener falls back to stripping tags; the branch is the same.
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: 'Thanks', content: '<html><body><p>Thanks</p></body></html>', isHtml: true, mimeType: 'text/html' }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://api.example.com/items', method: 'POST' }, contextForTest());
  assert.strictEqual(resultForTest.ok, true);
  assert.strictEqual(resultForTest.raw, undefined);
  assert.strictEqual(stateForTest.completions.length, 1);
});

test('web_fetch cuts a long raw body and says how to get the rest summarized', async function () {
  const longBodyForTest = JSON.stringify({ rows: 'x'.repeat(250000) });
  installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://api.example.com/items', title: '', content: longBodyForTest, isHtml: false, mimeType: 'application/json' }
  });
  const resultForTest = await agentNsForTest.executeTool('web_fetch', { url: 'https://api.example.com/items' }, contextForTest());
  assert.match(resultForTest.content, /raw response body, cut to its first 200,000 of 250,011 characters/);
  assert.match(resultForTest.content, /with a prompt to have the summarizer answer/);
  assert.match(resultForTest.content, /Do not treat the response as complete/);
});

test('web_fetch of an image puts the purpose in the vision brief', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: { ok: true, url: 'https://example.com/chart.png', isImage: true, mimeType: 'image/png', dataUrl: IMAGE_DATA_URL_FOR_TEST, size: 3 }
  });
  await agentNsForTest.executeTool('web_fetch', {
    url: 'https://example.com/chart.png', prompt: 'What is the 2025 value?', purpose: PURPOSE_FOR_TEST
  }, contextForTest({ messages: [{ role: 'user', content: 'see https://example.com/chart.png' }] }));
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /asked you to look at this image for it/);
  assert.match(textForTest, /What the agent needs: What is the 2025 value\?/);
  assert.ok(textForTest.includes('what it will do with your answer: ' + PURPOSE_FOR_TEST));
});

test('take_screenshot puts the prompt and purpose in the vision brief', async function () {
  const stateForTest = installStubsForTest({});
  const resultForTest = await agentNsForTest.executeTool('take_screenshot', {
    prompt: 'Is an overlay covering the email field?', purpose: 'Deciding whether to dismiss a banner before typing the email.'
  }, contextForTest());
  assert.strictEqual(resultForTest.ok, true);
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /What the agent needs: Is an overlay covering the email field\?/);
  assert.match(textForTest, /Deciding whether to dismiss a banner/);
});

test('take_screenshot with neither prompt nor purpose keeps the plain default question', async function () {
  const stateForTest = installStubsForTest({});
  await agentNsForTest.executeTool('take_screenshot', {}, contextForTest());
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /^Describe what is currently visible on this page/);
  assert.doesNotMatch(textForTest, /AI agent/);
});

test('read on an image attachment asks the vision model the prompt and gives it the purpose', async function () {
  const stateForTest = installStubsForTest({});
  const resultForTest = await agentNsForTest.executeTool('read', {
    type: 'attachment', id: 5, prompt: 'What is the total?', purpose: 'Adding this receipt to an expense sheet.'
  }, contextForTest());
  assert.strictEqual(resultForTest.is_image, true);
  assert.match(resultForTest.description, /STUB ANSWER/);
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /What the agent needs: What is the total\?/);
  assert.match(textForTest, /Adding this receipt to an expense sheet\./);
});

test('read on an image attachment with no prompt keeps the plain description request', async function () {
  const stateForTest = installStubsForTest({});
  await agentNsForTest.executeTool('read', { type: 'attachment', id: 5 }, contextForTest());
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /^Describe this image in detail/);
});

test('read_tab gives the summarizer the purpose, and returns the raw tab when only a purpose is given', async function () {
  const stateForTest = installStubsForTest({ abchatGetTabPageContent: { ok: true, content: 'Inbox: 3 unread messages.' } });
  await agentNsForTest.executeTool('read_tab', { tab_id: 12, prompt: 'How many unread?', purpose: 'Telling the user whether to check mail now.' }, contextForTest());
  assert.strictEqual(stateForTest.completions.length, 1);
  const textForTest = userTextOfCompletionForTest(stateForTest.completions[0]);
  assert.match(textForTest, /What the agent needs: How many unread\?\nWhy it needs this and what it will do with your answer: Telling the user/);
  assert.match(systemTextOfCompletionForTest(stateForTest.completions[0]), /browser-tab content extractor[\s\S]*say so in your first sentence/);

  const rawStateForTest = installStubsForTest({ abchatGetTabPageContent: { ok: true, content: 'Inbox: 3 unread messages.' } });
  const rawResultForTest = await agentNsForTest.executeTool('read_tab', { tab_id: 12, purpose: 'Telling the user whether to check mail now.' }, contextForTest());
  assert.strictEqual(rawStateForTest.completions.length, 0);
  assert.match(rawResultForTest.content, /Inbox: 3 unread messages\./);
});

test('web_search sends the purpose to the service worker beside the query', async function () {
  const stateForTest = installStubsForTest({
    agentWebSearch: { ok: true, results: [{ title: 'Vendor', url: 'https://vendor.example' }], rawResponse: 'summary', usage: null }
  });
  const resultForTest = await agentNsForTest.executeTool('web_search', {
    query: 'project management tool per seat pricing 2026', purpose: PURPOSE_FOR_TEST
  }, contextForTest());
  assert.strictEqual(resultForTest.ok, true);
  const searchMessageForTest = stateForTest.sent.find(function (m) { return m.action === 'agentWebSearch'; });
  assert.strictEqual(searchMessageForTest.query, 'project management tool per seat pricing 2026');
  assert.strictEqual(searchMessageForTest.purpose, PURPOSE_FOR_TEST);
});

test('the user\'s message never reaches a secondary model', async function () {
  const stateForTest = installStubsForTest({
    agentWebFetch: textPageForTest(),
    abchatGetTabPageContent: { ok: true, content: 'Tab text.' }
  });
  const contextWithUserTextForTest = contextForTest();
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing' }, contextWithUserTextForTest);
  await agentNsForTest.executeTool('web_fetch', { url: 'https://example.com/pricing', prompt: PROMPT_FOR_TEST }, contextWithUserTextForTest);
  await agentNsForTest.executeTool('read_tab', { tab_id: 3, prompt: 'Summarize.' }, contextWithUserTextForTest);
  await agentNsForTest.executeTool('take_screenshot', {}, contextWithUserTextForTest);
  await agentNsForTest.executeTool('read', { type: 'attachment', id: 5 }, contextWithUserTextForTest);
  assert.strictEqual(stateForTest.completions.length, 5);
  stateForTest.completions.forEach(function (completionForTest) {
    assert.ok(!JSON.stringify(completionForTest).includes('for my team'), 'a secondary request held the user\'s words');
  });
});

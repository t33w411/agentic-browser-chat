// Deep research: the rules in agent/researchMode.js, the agent loop that applies them
// (offscreen/agentRun.js), and the pieces the loop relies on: the latest-user-turn note in
// agent/contextBuilder.js, parallel_tool_calls in agent/client.js, web_search's search model in
// agent/toolExec.js, and the draft's research switch in panel/panelDraftSync.js. Also the Sources
// list the loop saves on the final reply, which marks the pages web_fetch read, and the chat's
// reasoning effort, which shares the loop's refusal fallback with the forced tool call.
//
// Checked against a copy of the code before this change with only this file and
// agent/researchMode.js added: 9 of the 13 tests fail. The loop tests fail on no tool_choice, no
// parallel calls, no note and no search model, and the client, note, web_search and draft tests
// fail too. The four researchMode unit tests pass there because the module is new. The
// ordinary-run test fails there only because the old loop passed no parallelToolCalls at all, and
// the test checks the value the loop passes; the client sent false either way. The floor test also caught a bug in the first version of this change: the step's
// tool_choice was a bare `var` in the loop body, so it kept "required" after the floor was met.
//
// The questions before the research, and the floor of 6 searches and 8 reads from 5 sites, were
// checked by putting back one piece of the old behaviour at a time in a copy of the code. Each of
// these fails its own test: the old floor of 3, a gate that ignores the site count, a round that
// asked and did not end the run, asking left open whenever the run is research (the
// question-beside-a-search test and the answer test both fail), no stamping of the answer,
// stamping under Guide me, and no plain-text fallback.

const test = require('node:test');
const assert = require('node:assert');

// The loop registers its message listener when it loads, and the service worker stubs below are
// swapped per test.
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
const researchMode = require('../agent/researchMode.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);
const draftSync = require('../panel/panelDraftSync.js');

const agentNsForTest = globalThis.ABChatAgent;
const realToolDefsForTest = agentNsForTest.toolDefs;
const realExecuteToolForTest = agentNsForTest.executeTool;
const realClientForTest = agentNsForTest.client;

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

function userMessageForTest(text, extra) {
  return Object.assign({ role: 'user', content: text, md: text }, extra || {});
}

// ---------------------------------------------------------------------------
// agent/researchMode.js
// ---------------------------------------------------------------------------

test('a run is a research run only when the latest user message asked for it', function () {
  assert.strictEqual(researchMode.isResearchRun([userMessageForTest('q', { research: true })]), true);
  assert.strictEqual(researchMode.isResearchRun([
    userMessageForTest('old', { research: true }),
    { role: 'assistant', content: 'answer' },
    userMessageForTest('thanks')
  ]), false);
  assert.strictEqual(researchMode.isResearchRun([userMessageForTest('q', { research: 'yes' })]), false);
  assert.strictEqual(researchMode.isResearchRun([]), false);
});

test('progress counts distinct successful searches and page reads since the latest user message', function () {
  const messagesForProgress = [
    userMessageForTest('earlier', { research: true }),
    { role: 'assistant', content: '', tool_calls: [toolCallForTest('old1', 'web_search', { query: 'before' })] },
    { role: 'tool', tool_call_id: 'old1', content: JSON.stringify({ ok: true, results: [] }) },
    userMessageForTest('now', { research: true }),
    { role: 'assistant', content: '', tool_calls: [
      toolCallForTest('s1', 'web_search', { query: 'Solar  panel prices 2026' }),
      toolCallForTest('s2', 'web_search', { query: 'solar panel prices 2026' }),
      toolCallForTest('s3', 'web_search', { query: 'panel efficiency' }),
      toolCallForTest('s4', 'web_search', { query: 'failed one' })
    ] },
    // result_ref is stamped onto the saved JSON; it must still parse.
    { role: 'tool', tool_call_id: 's1', content: JSON.stringify({ ok: true, results: [], result_ref: 7 }) },
    { role: 'tool', tool_call_id: 's2', content: JSON.stringify({ ok: true, results: [] }) },
    { role: 'tool', tool_call_id: 's3', content: JSON.stringify({ ok: true, text: 'raw' }) },
    { role: 'tool', tool_call_id: 's4', content: JSON.stringify({ ok: false, error: 'Web search API error 500' }) },
    { role: 'assistant', content: '', tool_calls: [
      toolCallForTest('f1', 'web_fetch', { url: 'https://a.example/x#top', prompt: 'p' }),
      toolCallForTest('f2', 'web_fetch', { url: 'https://a.example/x', prompt: 'p' }),
      toolCallForTest('f3', 'web_fetch', { url: 'https://b.example/', prompt: 'p' }),
      toolCallForTest('r1', 'read', { type: 'note', id: 1 })
    ] },
    { role: 'tool', tool_call_id: 'f1', content: JSON.stringify({ ok: true, content: 'page' }) },
    { role: 'tool', tool_call_id: 'f2', content: JSON.stringify({ ok: true, content: 'page' }) },
    { role: 'tool', tool_call_id: 'f3', content: JSON.stringify({ ok: false, error: 'Blocked' }) },
    { role: 'tool', tool_call_id: 'r1', content: JSON.stringify({ ok: true }) }
  ];
  assert.deepStrictEqual(researchMode.progress(messagesForProgress), { searches: 2, pageReads: 1, readSites: 1, failedSearches: 1 });
});

// More reads should mean more sources. Against the floor before this change, eight pages from one
// site met it.
test('progress counts the sites the pages read came from, with and without www', function () {
  const urlsForSites = [
    'https://www.a.example/1', 'https://a.example/2', 'https://A.example/3?x=1',
    'https://b.example/1', 'http://news.b.example/1', 'not a url'
  ];
  const messagesForSites = [
    userMessageForTest('q', { research: true }),
    { role: 'assistant', content: '', tool_calls: urlsForSites.map(function (url, i) { return toolCallForTest('f' + i, 'web_fetch', { url: url }); }) }
  ].concat(urlsForSites.map(function (url, i) {
    return { role: 'tool', tool_call_id: 'f' + i, content: JSON.stringify({ ok: true, content: 'page' }) };
  }));
  const progressForSites = researchMode.progress(messagesForSites);
  assert.strictEqual(progressForSites.pageReads, 6);
  // a.example, b.example and news.b.example; the address that does not parse names no site.
  assert.strictEqual(progressForSites.readSites, 3);
});

test('the floor is 6 searches and 8 page reads from 5 sites, forced for at most 20 rounds', function () {
  assert.strictEqual(researchMode.MIN_SEARCHES, 6);
  assert.strictEqual(researchMode.MIN_PAGE_READS, 8);
  assert.strictEqual(researchMode.MIN_READ_SITES, 5);
  assert.strictEqual(researchMode.MAX_REQUIRED_ROUNDS, 20);
  // A model making one call per step must still reach the floor before forcing stops.
  assert.ok(researchMode.MAX_REQUIRED_ROUNDS >= researchMode.MIN_SEARCHES + researchMode.MIN_PAGE_READS);
});

test('a tool call is required until the floor is met, the round cap is hit, or searching is broken', function () {
  const floorForGate = { searches: researchMode.MIN_SEARCHES, pageReads: researchMode.MIN_PAGE_READS, readSites: researchMode.MIN_READ_SITES, failedSearches: 0 };
  assert.strictEqual(researchMode.shouldRequireToolCall({ searches: 0, pageReads: 0, failedSearches: 0 }, 0), true);
  assert.strictEqual(researchMode.shouldRequireToolCall(Object.assign({}, floorForGate, { pageReads: researchMode.MIN_PAGE_READS - 1 }), 3), true);
  assert.strictEqual(researchMode.shouldRequireToolCall(Object.assign({}, floorForGate, { readSites: researchMode.MIN_READ_SITES - 1 }), 3), true);
  assert.strictEqual(researchMode.shouldRequireToolCall(floorForGate, 3), false);
  assert.strictEqual(researchMode.shouldRequireToolCall({ searches: 0, pageReads: 0, failedSearches: 0 }, researchMode.MAX_REQUIRED_ROUNDS), false);
  assert.strictEqual(researchMode.shouldRequireToolCall({ searches: 0, pageReads: 0, failedSearches: researchMode.BROKEN_SEARCH_FAILURES }, 2), false);
  // One search worked, so later failures do not count as broken.
  assert.strictEqual(researchMode.shouldRequireToolCall({ searches: 1, pageReads: 0, failedSearches: 5 }, 4), true);
});

test('the instructions state the same floor the loop enforces', function () {
  [researchMode.instructions(), researchMode.instructions({ answered: true })].forEach(function (textForInstructions) {
    assert.match(textForInstructions, /^<research_mode>/);
    assert.ok(textForInstructions.indexOf('at least ' + researchMode.MIN_SEARCHES + ' searches and ' + researchMode.MIN_PAGE_READS
      + ' page reads from ' + researchMode.MIN_READ_SITES + ' different sites') !== -1);
  });
});

// The old instructions told the model never to ask. A request that is not an answer may ask once,
// through the tool; the answer's instructions must not offer it again.
test('a research request may ask questions through the tool, and its answer is told not to ask again', function () {
  const askingForInstructions = researchMode.instructions();
  const answeredForInstructions = researchMode.instructions({ answered: true });
  assert.ok(askingForInstructions.indexOf('call ask_research_questions') !== -1);
  assert.ok(askingForInstructions.indexOf('Do not stop to ask the user a clarifying question') === -1);
  assert.ok(answeredForInstructions.indexOf('ask_research_questions') === -1);
  assert.ok(answeredForInstructions.indexOf('do not ask more') !== -1);
  assert.ok(answeredForInstructions.indexOf('this message answers those questions') !== -1);
  // Each version is one fixed text, so a message reads the same in every request.
  assert.strictEqual(researchMode.instructions({ answered: true }), answeredForInstructions);
  assert.strictEqual(researchMode.instructions({}), askingForInstructions);
});

test('questions are 1 to 4 short sentences, cleaned of extra spaces', function () {
  assert.deepStrictEqual(researchMode.normalizeQuestions(['  Which   region? ', '', 'For what purpose?']),
    { ok: true, questions: ['Which region?', 'For what purpose?'] });
  assert.strictEqual(researchMode.normalizeQuestions('Which region?').ok, false);
  assert.strictEqual(researchMode.normalizeQuestions([]).ok, false);
  assert.strictEqual(researchMode.normalizeQuestions(['', '  ']).ok, false);
  assert.strictEqual(researchMode.normalizeQuestions(['a?', 'b?', 'c?', 'd?', 'e?']).ok, false);
  const longForNormalize = researchMode.normalizeQuestions(['ok?', 'x'.repeat(researchMode.QUESTION_MAX_CHARS + 1)]);
  assert.strictEqual(longForNormalize.ok, false);
  assert.ok(longForNormalize.error.indexOf('questions[1]') === 0);
});

test('the questions reply numbers several questions and states one on its own', function () {
  const severalForReply = researchMode.questionsReply(['Which region?', 'Which years?']);
  assert.ok(severalForReply.indexOf('a few questions:\n\n1. Which region?\n2. Which years?\n\n') !== -1);
  const oneForReply = researchMode.questionsReply(['Which region?']);
  assert.ok(oneForReply.indexOf('one question:\n\nWhich region?\n\n') !== -1);
  assert.ok(oneForReply.indexOf('1.') === -1);
});

test('asking is open in a research request until its first web call, and never in an answer', function () {
  const requestForAsk = [userMessageForTest('compare heat pumps', { research: true })];
  assert.strictEqual(researchMode.canAskQuestions(requestForAsk), true);
  assert.strictEqual(researchMode.canAskQuestions([userMessageForTest('compare heat pumps')]), false);
  assert.strictEqual(researchMode.canAskQuestions([userMessageForTest('uk only', { research: true, researchAnswer: true })]), false);
  // Reading the current page first leaves it open; a search, even a failed one, closes it.
  const afterReadForAsk = requestForAsk.concat([
    { role: 'assistant', content: '', tool_calls: [toolCallForTest('p1', 'page_read', {})] },
    { role: 'tool', tool_call_id: 'p1', content: JSON.stringify({ ok: true }) }
  ]);
  assert.strictEqual(researchMode.canAskQuestions(afterReadForAsk), true);
  const afterSearchForAsk = afterReadForAsk.concat([
    { role: 'assistant', content: '', tool_calls: [toolCallForTest('s1', 'web_search', { query: 'heat pumps' })] },
    { role: 'tool', tool_call_id: 's1', content: JSON.stringify({ ok: false, error: 'down' }) }
  ]);
  assert.strictEqual(researchMode.canAskQuestions(afterSearchForAsk), false);
  // A web call from an earlier message does not count against this one.
  assert.strictEqual(researchMode.canAskQuestions(afterSearchForAsk.concat([
    { role: 'assistant', content: 'answer' },
    userMessageForTest('now the next one', { research: true })
  ])), true);
});

test('the latest message answers questions only when the reply right before it asked them', function () {
  const askedForAnswer = { role: 'assistant', content: 'Before I start...', researchQuestions: true };
  assert.strictEqual(researchMode.isAnswerToQuestions([
    userMessageForTest('compare heat pumps', { research: true }), askedForAnswer, userMessageForTest('uk, 2026')
  ]), true);
  // A stop notice after the questions does not hide them.
  assert.strictEqual(researchMode.isAnswerToQuestions([
    userMessageForTest('q', { research: true }), askedForAnswer,
    { role: 'assistant', content: 'Stopped.', systemNotice: true }, userMessageForTest('uk')
  ]), true);
  assert.strictEqual(researchMode.isAnswerToQuestions([
    userMessageForTest('q', { research: true }), askedForAnswer, userMessageForTest('uk'),
    { role: 'assistant', content: 'The research.' }, userMessageForTest('thanks')
  ]), false);
  assert.strictEqual(researchMode.isAnswerToQuestions([userMessageForTest('first message')]), false);
});

test('a plain reply reads as questions when a line other than a heading ends in a question mark', function () {
  assert.strictEqual(researchMode.looksLikeQuestions('Before I start:\n\n1. Which region?\n2. Which years?'), true);
  assert.strictEqual(researchMode.looksLikeQuestions('Which region do you mean? **'), true);
  assert.strictEqual(researchMode.looksLikeQuestions('## What is a heat pump?\n\nA heat pump moves heat.'), false);
  assert.strictEqual(researchMode.looksLikeQuestions('Heat pumps cost less to run.'), false);
});

// A test run had a search summary give one market share as 20% where the page it cited said 8.6%.
// Fails against the instructions before this rule was added.
test('the instructions say to flag a claim that rests only on a search summary', function () {
  const textForInstructions = researchMode.instructions();
  assert.ok(textForInstructions.indexOf('If a figure or claim in the answer rests only on a search summary') !== -1);
});

// ---------------------------------------------------------------------------
// agent/contextBuilder.js: each user turn's note is built from that saved message, in the request copy only
// ---------------------------------------------------------------------------

test('each user turn gets the note built from its own saved message, and the saved messages are untouched', async function () {
  const chatForNote = [
    userMessageForTest('first question', { research: true }),
    { role: 'assistant', content: 'first answer' },
    userMessageForTest('second question')
  ];
  const savedCopyForNote = JSON.stringify(chatForNote);
  const noteForTest = function (message) { return message.research === true ? '<research_mode>x</research_mode>' : ''; };
  const apiForNote = await agentNsForTest.contextBuilder.build(chatForNote, { userTurnNoteFor: noteForTest });
  const userTurnsForNote = apiForNote.filter(function (m) { return m.role === 'user'; });
  assert.strictEqual(userTurnsForNote[0].content, 'first question\n\n<research_mode>x</research_mode>');
  assert.strictEqual(userTurnsForNote[1].content, 'second question');
  assert.strictEqual(JSON.stringify(chatForNote), savedCopyForNote);

  const plainForNote = await agentNsForTest.contextBuilder.build(chatForNote, {});
  assert.strictEqual(plainForNote.filter(function (m) { return m.role === 'user'; })[0].content, 'first question');
});

test('a user turn with image parts gets the note in its text part', async function () {
  // Image parts are read from the attachment store by the chip's refId.
  globalThis.ABChatShared = {
    panelDataRepo: {
      getAttachmentBlob: async function (idForBlob) {
        return idForBlob === 5 ? { id: 5, dataUrl: 'data:image/png;base64,AAAA', mimeType: 'image/png' } : null;
      }
    }
  };
  const chatForParts = [userMessageForTest('what is this', {
    chips: [{ type: 'image', label: 'shot.png', refId: 5, mimeType: 'image/png' }]
  })];
  const apiForParts = await agentNsForTest.contextBuilder.build(chatForParts, { userTurnNoteFor: function () { return 'NOTE'; } });
  const contentForParts = apiForParts[apiForParts.length - 1].content;
  assert.ok(Array.isArray(contentForParts));
  const textPartsForParts = contentForParts.filter(function (p) { return p.type === 'text'; });
  assert.strictEqual(textPartsForParts.length, 1);
  assert.ok(textPartsForParts[0].text.endsWith('\n\nNOTE'));
});

// ---------------------------------------------------------------------------
// agent/client.js: tool_choice and parallel_tool_calls reach the request body
// ---------------------------------------------------------------------------

async function requestBodyForClientTest(paramsForClient) {
  const originalFetchForClient = globalThis.fetch;
  let bodyForClient = null;
  globalThis.fetch = async function (url, opts) {
    bodyForClient = JSON.parse(opts.body);
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
  };
  try {
    await realClientForTest.streamCompletion(Object.assign({
      model: 'openai/gpt-4.1', apiKey: 'k', messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'web_search', parameters: {} } }]
    }, paramsForClient));
  } finally {
    globalThis.fetch = originalFetchForClient;
  }
  return bodyForClient;
}

test('the client sends one tool call per step unless parallel calls are asked for', async function () {
  const defaultBody = await requestBodyForClientTest({});
  assert.strictEqual(defaultBody.parallel_tool_calls, false);
  assert.strictEqual(defaultBody.tool_choice, 'auto');
  const researchBody = await requestBodyForClientTest({ parallelToolCalls: true, tool_choice: 'required' });
  assert.strictEqual(researchBody.parallel_tool_calls, true);
  assert.strictEqual(researchBody.tool_choice, 'required');
});

test('the client sends the chat\'s reasoning effort only when there is one', async function () {
  assert.deepStrictEqual((await requestBodyForClientTest({ reasoningEffort: 'xhigh' })).reasoning, { effort: 'xhigh' });
  assert.strictEqual((await requestBodyForClientTest({})).reasoning, undefined);
  assert.strictEqual((await requestBodyForClientTest({ reasoningEffort: '' })).reasoning, undefined);
  assert.strictEqual((await requestBodyForClientTest({ reasoningEffort: 'high; drop' })).reasoning, undefined);
});

// ---------------------------------------------------------------------------
// agent/toolExec.js: web_search runs on the research search model, falling back to the chat model
// ---------------------------------------------------------------------------

function searchStubForTest(responsesByModel) {
  const sentForSearch = [];
  chromeStubForTest.sendMessage = function (messageForSearch) {
    if (messageForSearch.action !== 'agentWebSearch') return { ok: true };
    sentForSearch.push(messageForSearch.model);
    return responsesByModel[messageForSearch.model];
  };
  return sentForSearch;
}

test('web_search uses the search model it is given, and the chat model otherwise', async function () {
  const okForSearch = { ok: true, results: [{ title: 'A', url: 'https://a.example/' }], rawResponse: 'summary', usage: { cost: 0.001 } };
  let sentForSearch = searchStubForTest({ 'cheap/model': okForSearch, 'chat/model': okForSearch });
  const researchResult = await realExecuteToolForTest('web_search', { query: 'solar panel prices in 2026 by region' }, { apiKey: 'k', model: 'chat/model', searchModel: 'cheap/model' });
  assert.strictEqual(researchResult.ok, true);
  assert.deepStrictEqual(sentForSearch, ['cheap/model']);

  sentForSearch = searchStubForTest({ 'chat/model': okForSearch });
  await realExecuteToolForTest('web_search', { query: 'solar panel prices in 2026 by region' }, { apiKey: 'k', model: 'chat/model' });
  assert.deepStrictEqual(sentForSearch, ['chat/model']);
});

test('a failed search on the search model is run again on the chat model, and both costs are kept', async function () {
  const sentForSearch = searchStubForTest({
    // The cheap model answered without searching: no sources, so it does not count.
    'cheap/model': { ok: false, error: 'Web search returned no results', rawResponse: 'from memory', usage: { cost: 0.002 } },
    'chat/model': { ok: true, results: [{ title: 'A', url: 'https://a.example/' }], rawResponse: 'summary', usage: { cost: 0.01 } }
  });
  const resultForFallback = await realExecuteToolForTest('web_search', { query: 'solar panel prices in 2026 by region' }, { apiKey: 'k', model: 'chat/model', searchModel: 'cheap/model' });
  assert.deepStrictEqual(sentForSearch, ['cheap/model', 'chat/model']);
  assert.strictEqual(resultForFallback.ok, true);
  assert.strictEqual(resultForFallback.results.length, 1);
  assert.ok(Math.abs(resultForFallback._usage.cost - 0.012) < 1e-9);
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js: the loop end to end, with the model, the store and the tools stubbed
// ---------------------------------------------------------------------------

// Runs one agent run over `history` and answers each model request with `respond(requestIndex,
// params)`. Resolves once the run emits stream_end.
function runLoopForTest(history, respond, toolForTest, startParamsForTest, chatFieldsForTest) {
  const requestsForLoop = [];
  const toolContextsForLoop = [];
  const chatUpdatesForLoop = [];
  const messageUpdatesForLoop = [];
  const storeForLoop = history.map(function (m, i) { return Object.assign({ id: i + 1, chatId: 1 }, m); });
  let nextIdForLoop = storeForLoop.length + 1;
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    panelDataRepo: {
      getChat: async function () { return Object.assign({}, chatFieldsForTest || {}, { id: 1, messages: storeForLoop.slice() }); },
      createMessage: async function (chatId, record) {
        const savedForLoop = Object.assign({ id: nextIdForLoop++, chatId: chatId }, record);
        storeForLoop.push(savedForLoop);
        return savedForLoop;
      },
      updateMessage: async function (id, updates) { messageUpdatesForLoop.push({ id: id, updates: updates }); return null; },
      updateChat: async function (chatId, patch) { chatUpdatesForLoop.push(patch); return null; }
    }
  };
  agentNsForTest.toolDefs = [
    { type: 'function', function: { name: 'web_search', parameters: {} } },
    { type: 'function', function: { name: 'web_fetch', parameters: {} } },
    { type: 'function', function: { name: 'ask_research_questions', parameters: {} } }
  ];
  agentNsForTest.executeTool = async function (name, args, context) {
    toolContextsForLoop.push({ name: name, searchModel: context.searchModel, cheapModel: context.cheapModel, visionModel: context.visionModel, researchQuestions: context.researchQuestions });
    return toolForTest(name, args, context);
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requestsForLoop.push({
        tool_choice: params.tool_choice,
        parallelToolCalls: params.parallelToolCalls,
        reasoningEffort: params.reasoningEffort,
        userContents: params.messages.filter(function (m) { return m.role === 'user'; }).map(function (m) { return m.content; }),
        lastUserContent: (function () {
          for (let i = params.messages.length - 1; i >= 0; i--) {
            if (params.messages[i].role === 'user') return params.messages[i].content;
          }
          return '';
        })()
      });
      return respond(requestsForLoop.length - 1, params);
    }
  };
  return new Promise(function (resolve) {
    chromeStubForTest.sendMessage = function (messageForLoop) {
      if (messageForLoop.action === 'offscreenStreamBroadcast' && messageForLoop.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.executeTool = realExecuteToolForTest;
          agentNsForTest.client = realClientForTest;
          resolve({ requests: requestsForLoop, toolContexts: toolContextsForLoop, store: storeForLoop, chatUpdates: chatUpdatesForLoop, messageUpdates: messageUpdatesForLoop });
        }, 0);
      }
      return { ok: true };
    };
    chromeStubForTest.listener({ action: 'agentRunStart', params: Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } }, startParamsForTest || {}) }, {}, function () {});
  });
}

function answerForTest(text) {
  return { message: { role: 'assistant', content: text }, usage: null };
}

function callsForTest(prefix, name, argsList) {
  return {
    message: {
      role: 'assistant',
      content: '',
      tool_calls: argsList.map(function (args, i) { return toolCallForTest(prefix + i, name, args); })
    },
    usage: null
  };
}

// The real tool for ask_research_questions, so the loop's context decides whether it is refused.
function okToolForTest(name, args, context) {
  if (name === 'ask_research_questions') return realExecuteToolForTest(name, args, context);
  return name === 'web_search'
    ? { ok: true, results: [{ title: args.query, url: 'https://' + args.query.length + '.example/' }] }
    : { ok: true, content: 'page text' };
}

// Enough distinct searches, and page reads from enough sites, to meet the floor.
function floorSearchesForTest() {
  const argsForSearches = [];
  for (let i = 0; i < researchMode.MIN_SEARCHES; i++) argsForSearches.push({ query: 'heat pump question number ' + i });
  return callsForTest('s', 'web_search', argsForSearches);
}

function floorFetchesForTest() {
  const argsForFetches = [];
  for (let i = 0; i < researchMode.MIN_PAGE_READS; i++) {
    argsForFetches.push({ url: 'https://site' + (i % researchMode.MIN_READ_SITES) + '.example/page' + i });
  }
  return callsForTest('f', 'web_fetch', argsForFetches);
}

function askForTest(id, questions) {
  return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest(id, 'ask_research_questions', { questions: questions })] }, usage: null };
}

test('a research run must call tools until the floor is met, then may answer', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) return floorSearchesForTest();
    if (index === 1) return floorFetchesForTest();
    return answerForTest('The answer, with sources.');
  }, okToolForTest);

  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.tool_choice; }), ['required', 'required', undefined]);
  assert.ok(outcome.requests.every(function (r) { return r.parallelToolCalls === true; }));
  assert.ok(outcome.requests.every(function (r) { return String(r.lastUserContent).indexOf('<research_mode>') !== -1; }));
  assert.ok(outcome.toolContexts.filter(function (c) { return c.name === 'web_search'; }).every(function (c) { return c.searchModel === secondaryModels.DEFAULT_CHEAP_MODEL; }));
  const savedUserForRun = outcome.store.find(function (m) { return m.role === 'user'; });
  assert.ok(String(savedUserForRun.content).indexOf('<research_mode>') === -1, 'the note is never saved');
  assert.strictEqual(outcome.store[outcome.store.length - 1].content, 'The answer, with sources.');
});

// Checked against the loop before the helper model setting: there the search model was
// researchMode.SEARCH_MODEL whatever the panel sent, the tool context had no cheapModel or
// visionModel, and compaction got no summarizerModel, so every assertion below on the picked
// models fails.
test('the helper models the panel sends reach the tools, the research search and compaction', async function () {
  const compactorCallsForTest = [];
  const realCompactorForTest = agentNsForTest.compactor;
  agentNsForTest.compactor = {
    maybeCompact: async function (paramsForCompact) {
      compactorCallsForTest.push(paramsForCompact);
      return { didCompact: false, summaryText: '', compactedThroughMessageId: null, startIndex: 0 };
    }
  };
  let outcome;
  try {
    outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
      if (index === 0) return callsForTest('s', 'web_search', [{ query: 'heat pump efficiency 2026' }, { query: 'heat pump running cost' }, { query: 'heat pump criticism' }]);
      if (index === 1) return callsForTest('f', 'web_fetch', [{ url: 'https://a.example/' }, { url: 'https://b.example/' }, { url: 'https://c.example/' }]);
      return answerForTest('The answer, with sources.');
    }, okToolForTest, { cheapModel: ' cheapvendor/picked-small ', visionModel: 'visionvendor/picked-eyes' });
  } finally {
    agentNsForTest.compactor = realCompactorForTest;
  }
  assert.ok(outcome.toolContexts.length > 0);
  outcome.toolContexts.forEach(function (c) {
    assert.strictEqual(c.cheapModel, 'cheapvendor/picked-small');
    assert.strictEqual(c.visionModel, 'visionvendor/picked-eyes');
  });
  assert.ok(outcome.toolContexts.filter(function (c) { return c.name === 'web_search'; }).every(function (c) { return c.searchModel === 'cheapvendor/picked-small'; }));
  assert.ok(compactorCallsForTest.length > 0);
  assert.ok(compactorCallsForTest.every(function (p) { return p.summarizerModel === 'cheapvendor/picked-small'; }));
});

test('a run started with no helper models gives the tools the defaults', async function () {
  const outcome = await runLoopForTest([userMessageForTest('look this up')], function (index) {
    if (index === 0) return callsForTest('s', 'web_search', [{ query: 'one ordinary search query here' }]);
    return answerForTest('Done.');
  }, okToolForTest);
  assert.deepStrictEqual(outcome.toolContexts.map(function (c) { return [c.cheapModel, c.visionModel]; }),
    [[secondaryModels.DEFAULT_CHEAP_MODEL, secondaryModels.DEFAULT_VISION_MODEL]]);
});

test('when a provider refuses the forced tool call, the step is sent again without it and forcing stops', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) throw new Error('OpenRouter error 400: tool_choice is not supported with extended thinking');
    return answerForTest('Answered without forcing.');
  }, okToolForTest);
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.tool_choice; }), ['required', undefined]);
  assert.strictEqual(outcome.store[outcome.store.length - 1].content, 'Answered without forcing.');
});

// ---------------------------------------------------------------------------
// Questions before the research: ask_research_questions, the reply it ends on, and the answer
// ---------------------------------------------------------------------------

test('ask_research_questions runs only when the loop has opened asking, and returns the cleaned questions', async function () {
  const askedForTool = await realExecuteToolForTest('ask_research_questions', { questions: [' Which  region? ', 'Which years?'] }, { researchQuestions: 'allowed' });
  assert.strictEqual(askedForTool.ok, true);
  assert.strictEqual(askedForTool.asked, true);
  assert.deepStrictEqual(askedForTool.questions, ['Which region?', 'Which years?']);

  const closedForTool = await realExecuteToolForTest('ask_research_questions', { questions: ['Which region?'] }, { researchQuestions: 'closed' });
  assert.strictEqual(closedForTool.ok, false);
  assert.ok(closedForTool.error.indexOf('only once per Deep research request') !== -1);
  const offForTool = await realExecuteToolForTest('ask_research_questions', { questions: ['Which region?'] }, {});
  assert.strictEqual(offForTool.ok, false);
  assert.ok(offForTool.error.indexOf('only for a Deep research request') !== -1);
  // The model cannot open asking through its own arguments.
  const forgedForTool = await realExecuteToolForTest('ask_research_questions', { questions: ['Which region?'], researchQuestions: 'allowed' }, {});
  assert.strictEqual(forgedForTool.ok, false);
  const badForTool = await realExecuteToolForTest('ask_research_questions', { questions: [] }, { researchQuestions: 'allowed' });
  assert.strictEqual(badForTool.ok, false);
});

test('the tool is in every tool list, research or not, so the list never changes within a chat', function () {
  // The loop tests swap in a short list; this reads the real one.
  const stubDefsForList = agentNsForTest.toolDefs;
  agentNsForTest.toolDefs = realToolDefsForTest;
  try {
    ['cheap', 'standard', 'expensive', 'extreme'].forEach(function (categoryForList) {
      [true, false].forEach(function (visionForList) {
        const namesForList = agentNsForTest.resolveAgentConfig({ costCategory: categoryForList, vision: visionForList }).toolDefs.map(function (d) { return d.function.name; });
        assert.ok(namesForList.indexOf('ask_research_questions') !== -1, categoryForList);
      });
    });
  } finally {
    agentNsForTest.toolDefs = stubDefsForList;
  }
});

test('a research request that asks questions ends the run with them as the reply', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) return askForTest('q0', ['Which country are you in?', 'Air source or ground source?']);
    return answerForTest('This request must never be sent.');
  }, okToolForTest);

  assert.strictEqual(outcome.requests.length, 1, 'asking ends the run without another request');
  // The first step is still forced, so asking is a tool call and the model cannot answer early.
  assert.strictEqual(outcome.requests[0].tool_choice, 'required');
  assert.ok(String(outcome.requests[0].lastUserContent).indexOf('call ask_research_questions') !== -1);
  assert.deepStrictEqual(outcome.toolContexts.map(function (c) { return [c.name, c.researchQuestions]; }), [['ask_research_questions', 'allowed']]);
  const replyForAsk = outcome.store[outcome.store.length - 1];
  assert.strictEqual(replyForAsk.role, 'assistant');
  assert.strictEqual(replyForAsk.researchQuestions, true);
  assert.strictEqual(replyForAsk.content, researchMode.questionsReply(['Which country are you in?', 'Air source or ground source?']));
});

test('the answer to the questions runs the research with the answered note, and may not ask again', async function () {
  const outcome = await runLoopForTest([
    userMessageForTest('compare heat pumps', { research: true }),
    askForTest('q0', ['Which country are you in?']).message,
    { role: 'tool', tool_call_id: 'q0', content: JSON.stringify({ ok: true, asked: true, questions: ['Which country are you in?'] }) },
    { role: 'assistant', content: researchMode.questionsReply(['Which country are you in?']), md: '', researchQuestions: true },
    // Sent without the composer's switch: the loop makes it the answer.
    userMessageForTest('The UK')
  ], function (index) {
    if (index === 0) return askForTest('q1', ['And which years?']);
    if (index === 1) return floorSearchesForTest();
    if (index === 2) return floorFetchesForTest();
    return answerForTest('Heat pumps in the UK, compared.');
  }, okToolForTest);

  const answerForRun = outcome.store.find(function (m) { return m.role === 'user' && m.content === 'The UK'; });
  assert.strictEqual(answerForRun.research, true);
  assert.strictEqual(answerForRun.researchAnswer, true);
  assert.deepStrictEqual(outcome.messageUpdates.filter(function (u) { return u.id === answerForRun.id && 'researchAnswer' in u.updates; }).map(function (u) { return u.updates; }),
    [{ research: true, researchAnswer: true }]);
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.tool_choice; }), ['required', 'required', 'required', undefined]);
  // The answer gets the answered version; the request keeps the version it was sent with.
  outcome.requests.forEach(function (r) {
    assert.ok(String(r.lastUserContent).indexOf('this message answers those questions') !== -1);
    assert.ok(String(r.userContents[0]).indexOf('call ask_research_questions') !== -1);
  });
  // The second round of questions was refused, and the run went on to research.
  assert.strictEqual(outcome.toolContexts[0].researchQuestions, 'closed');
  const refusalForRun = outcome.store.find(function (m) { return m.role === 'tool' && m.tool_call_id === 'q1'; });
  assert.strictEqual(JSON.parse(refusalForRun.content).ok, false);
  const finalForRun = outcome.store[outcome.store.length - 1];
  assert.strictEqual(finalForRun.content, 'Heat pumps in the UK, compared.');
  assert.notStrictEqual(finalForRun.researchQuestions, true);
});

test('a question beside a search in the same response is refused, and the research goes on', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) {
      return { message: { role: 'assistant', content: '', tool_calls: [
        toolCallForTest('q0', 'ask_research_questions', { questions: ['Which country?'] }),
        toolCallForTest('s0', 'web_search', { query: 'heat pump efficiency 2026' })
      ] }, usage: null };
    }
    return answerForTest('Researched without asking.');
  }, okToolForTest);
  assert.ok(outcome.requests.length > 1, 'the run did not end on the refused question');
  assert.strictEqual(outcome.toolContexts.find(function (c) { return c.name === 'ask_research_questions'; }).researchQuestions, 'closed');
  assert.ok(outcome.store.every(function (m) { return m.researchQuestions !== true; }));
});

test('outside Deep research the tool is refused and the run goes on', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps')], function (index) {
    if (index === 0) return askForTest('q0', ['Which country?']);
    return answerForTest('Which country do you mean?');
  }, okToolForTest);
  assert.strictEqual(outcome.toolContexts[0].researchQuestions, '');
  assert.strictEqual(outcome.requests.length, 2);
  // An ordinary reply is never taken for research questions, even one that asks.
  assert.ok(outcome.store.every(function (m) { return m.researchQuestions !== true; }));
});

test('with Guide me on, an answer to research questions is not made a research run', async function () {
  const outcome = await runLoopForTest([
    userMessageForTest('compare heat pumps', { research: true }),
    { role: 'assistant', content: researchMode.questionsReply(['Which country are you in?']), md: '', researchQuestions: true },
    userMessageForTest('The UK')
  ], function () {
    return answerForTest('Guided instead.');
  }, okToolForTest, null, { guideMe: true });
  const answerForGuide = outcome.store.find(function (m) { return m.content === 'The UK'; });
  assert.notStrictEqual(answerForGuide.researchAnswer, true);
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.tool_choice; }), [undefined]);
});

// Anthropic refuses the forced first step while extended thinking is on, and the model may then ask
// in plain text. Without the guard the answer to those questions ran as an ordinary chat.
test('when forcing is refused, questions written as text are saved as the questions reply', async function () {
  const askedOutcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) throw new Error('OpenRouter error 400: tool_choice is not supported with extended thinking');
    return answerForTest('Before I start:\n\n1. Which country are you in?\n2. Air source or ground source?');
  }, okToolForTest);
  assert.strictEqual(askedOutcome.store[askedOutcome.store.length - 1].researchQuestions, true);

  // An answer written from memory, with no question in it, is not taken for questions.
  const answeredOutcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) throw new Error('OpenRouter error 400: tool_choice is not supported with extended thinking');
    return answerForTest('## Which is cheaper?\n\nAir source heat pumps cost less to fit.');
  }, okToolForTest);
  assert.notStrictEqual(answeredOutcome.store[answeredOutcome.store.length - 1].researchQuestions, true);
});

test('an ordinary run is sent no tool_choice, one call per step, no note and no search model', async function () {
  const outcome = await runLoopForTest([
    userMessageForTest('earlier research question', { research: true }),
    { role: 'assistant', content: 'earlier answer' },
    userMessageForTest('thanks')
  ], function (index) {
    if (index === 0) return callsForTest('s', 'web_search', [{ query: 'one ordinary search query here' }]);
    return answerForTest('You are welcome.');
  }, okToolForTest);
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.tool_choice; }), [undefined, undefined]);
  assert.ok(outcome.requests.every(function (r) { return r.parallelToolCalls === false; }));
  assert.ok(outcome.requests.every(function (r) { return String(r.lastUserContent).indexOf('<research_mode>') === -1; }));
  // The earlier research message keeps its instructions, so it reads as it did when it was sent.
  assert.ok(outcome.requests.every(function (r) { return String(r.userContents[0]).indexOf('<research_mode>') !== -1; }));
  assert.deepStrictEqual(outcome.toolContexts.map(function (c) { return c.searchModel; }), ['']);
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js: the chat's reasoning effort
// ---------------------------------------------------------------------------
// The refusal tests fail against the loop without the effort fallback (the run ends in an error
// notice and no answer), and the research one fails when the effort is dropped before forcing.

test('the chat\'s reasoning effort is sent on every step and saved with the reply', async function () {
  const outcome = await runLoopForTest([userMessageForTest('plan my week')], function (index) {
    if (index === 0) return callsForTest('s', 'web_search', [{ query: 'weekly planning methods' }]);
    return answerForTest('Here is a plan.');
  }, okToolForTest, { reasoningEffort: 'high' });
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.reasoningEffort; }), ['high', 'high']);
  const replyForEffort = outcome.store[outcome.store.length - 1];
  assert.strictEqual(replyForEffort.content, 'Here is a plan.');
  assert.strictEqual(replyForEffort.reasoningEffort, 'high');
});

test('a run with no effort sends none, and junk from the panel is not passed on', async function () {
  const outcome = await runLoopForTest([userMessageForTest('hello')], function () {
    return answerForTest('Hi.');
  }, okToolForTest, { reasoningEffort: 'max"}' });
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.reasoningEffort; }), ['']);
  assert.strictEqual(outcome.store[outcome.store.length - 1].reasoningEffort, '');
});

test('when the provider refuses the effort, the step is sent again at the model default and the run keeps it', async function () {
  const outcome = await runLoopForTest([userMessageForTest('plan my week')], function (index) {
    if (index === 0) throw new Error('OpenRouter error 400: reasoning effort "max" is not supported for this model');
    if (index === 1) return callsForTest('s', 'web_search', [{ query: 'weekly planning methods' }]);
    return answerForTest('Here is a plan.');
  }, okToolForTest, { reasoningEffort: 'max' });
  assert.deepStrictEqual(outcome.requests.map(function (r) { return r.reasoningEffort; }), ['max', '', '']);
  const replyForRefusal = outcome.store[outcome.store.length - 1];
  assert.strictEqual(replyForRefusal.content, 'Here is a plan.');
  assert.strictEqual(replyForRefusal.reasoningEffort, '');
});

test('in a research run a refusal drops the forced tool call first and keeps the effort', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare heat pumps', { research: true })], function (index) {
    if (index === 0) throw new Error('OpenRouter error 400: tool_choice is not supported with extended thinking');
    return answerForTest('Answered without forcing.');
  }, okToolForTest, { reasoningEffort: 'low' });
  assert.deepStrictEqual(outcome.requests.map(function (r) { return [r.tool_choice, r.reasoningEffort]; }), [['required', 'low'], [undefined, 'low']]);
  assert.strictEqual(outcome.store[outcome.store.length - 1].reasoningEffort, 'low');
});

// The update after the loop called its summary helper by a name that did not exist, and the catch
// around it swallowed the ReferenceError, so it never landed. Fails against that name.
test('the chat is updated after the run with its summary, time, model and level', async function () {
  const outcome = await runLoopForTest([userMessageForTest('plan my week')], function () {
    return answerForTest('Here is a plan.');
  }, okToolForTest, { reasoningEffort: 'medium' });
  const finalUpdate = outcome.chatUpdates.find(function (u) { return Object.prototype.hasOwnProperty.call(u, 'summary'); });
  assert.ok(finalUpdate, 'the end-of-run update was written');
  assert.strictEqual(finalUpdate.summary, 'plan my week');
  assert.strictEqual(finalUpdate.lastModel, 'chat/model');
  assert.strictEqual(finalUpdate.lastReasoningEffort, 'medium');
  assert.ok(!Number.isNaN(Date.parse(finalUpdate.updatedAt)));
});

// The Sources list on the final reply marks each page web_fetch read, whatever kind of run it is.
// Fails against the loop before it marked pages read, which saved the three hits with no flag and
// left out the page no search found.
test('the final reply lists every search hit and marks the pages read, including one no search found', async function () {
  const outcome = await runLoopForTest([userMessageForTest('compare tablets')], function (index) {
    if (index === 0) return callsForTest('s', 'web_search', [{ query: 'tablet market share' }]);
    if (index === 1) {
      return callsForTest('f', 'web_fetch', [
        { url: 'https://a.example/read-one' },
        { url: 'https://c.example/read-two/' },
        { url: 'https://b.example/gone' },
        { url: 'https://user.example/given' }
      ]);
    }
    return answerForTest('The answer.');
  }, function (name, args) {
    if (name === 'web_search') {
      return { ok: true, results: [
        { title: 'Read one', url: 'https://a.example/read-one#top' },
        { title: 'Gone', url: 'https://b.example/gone' },
        { title: 'Read two', url: 'https://c.example/read-two' }
      ] };
    }
    if (args.url === 'https://b.example/gone') return { ok: false, error: 'HTTP error: 404 ' };
    if (args.url === 'https://user.example/given') return { ok: true, url: 'https://user.example/given-final', title: 'Given page', content: 'text' };
    return { ok: true, url: args.url, title: 'fetched', content: 'text' };
  });
  const replyForSources = outcome.store[outcome.store.length - 1];
  assert.strictEqual(replyForSources.content, 'The answer.');
  assert.deepStrictEqual(replyForSources.searchSources, [
    { url: 'https://a.example/read-one#top', title: 'Read one', read: true },
    { url: 'https://b.example/gone', title: 'Gone', read: false },
    { url: 'https://c.example/read-two', title: 'Read two', read: true },
    { url: 'https://user.example/given-final', title: 'Given page', read: true }
  ]);
});

// ---------------------------------------------------------------------------
// panel/panelDraftSync.js: the switch is part of the draft
// ---------------------------------------------------------------------------

test('the draft keeps the research switch, and an old draft without it reads as off', function () {
  assert.strictEqual(draftSync.normalizeDraft({ text: 'q', research: true, chips: [] }).research, true);
  assert.strictEqual(draftSync.normalizeDraft({ text: 'q', research: 'true', chips: [] }).research, false);
  assert.strictEqual(draftSync.normalizeDraft({ text: 'q', chips: [] }).research, false);
  assert.notStrictEqual(
    draftSync.serializeDraft({ text: 'q', research: true, chips: [] }),
    draftSync.serializeDraft({ text: 'q', chips: [] })
  );
  assert.strictEqual(
    draftSync.serializeDraft({ text: 'q', research: false, chips: [] }),
    draftSync.serializeDraft({ text: 'q', chips: [] })
  );
});

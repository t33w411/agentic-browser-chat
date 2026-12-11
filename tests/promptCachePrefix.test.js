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
//
// The attached video test was checked against a copy of agent/videoRules.js whose attachmentAttrs
// marks the sound as transcribed once the row has a transcript: it fails at message 1.
//
// The compaction test was checked the same way. Over HEAD it fails because there is no summary
// message, the summary being in the system message. Over the new code with the skills list left
// out of the loop's updateChat it fails at message 1, because the next run builds the summary
// message without the list.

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
require('../agent/compactor.js');
require('../agent/videoRules.js');
const pageGuideRules = require('../agent/pageGuideRules.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);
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
  const chat = {};
  let nextId = 1;
  return {
    records: records,
    chat: chat,
    addMessage: function (fields) {
      const record = Object.assign({ id: nextId++, chatId: 1 }, fields);
      records.push(record);
      return record;
    },
    addUserMessage: function (fields) {
      return this.addMessage(Object.assign({ role: 'user' }, fields));
    },
    repo: {
      getChat: async function () { return Object.assign(copyForTest(chat), { id: 1, messages: copyForTest(records) }); },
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
        Object.assign(chat, copyForTest(patch));
        return null;
      }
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
  agentNsForTest.executeTool = async function (name, args, context) {
    // The real tool, so the loop's context decides whether the questions are accepted.
    if (name === 'ask_research_questions') return realExecuteToolForTest(name, args, context);
    return { ok: true, tool: name, query: args.query || '', url: args.url || '', text: 'Result text for ' + name + '.' };
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push(copyForTest(params.messages));
      return respond(requests.length - 1);
    },
    routingFields: realClientForTest.routingFields
  };
  return new Promise(function (resolve) {
    runtimeStubForTest.handler = function (messageForRun) {
      // The tab's answer to a delegated page tool. Only the guided step test calls one.
      if (messageForRun.action === 'delegatePageTool') return { ok: true, result: { ok: true, shown: true } };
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

test('an attached video reads the same after it is transcribed and its poster changes', async function () {
  const store = createStoreForTest();
  const videoRow = { id: 41, name: 'talk.mp4', kind: 'video', mediaState: 'ready', media: { duration: 65.5, hasVideo: true, hasAudio: true, width: 1920, height: 1080, poster: 'data:image/jpeg;base64,AAAA' } };
  store.repo.getAttachmentBlob = async function (id) { return id === 41 ? copyForTest(videoRow) : null; };
  store.addUserMessage({ content: 'what is said in this', md: 'what is said in this', chips: [{ type: 'video', label: 'talk.mp4', refId: 41 }] });
  const firstRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'It is a talk.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  // The video tool saves a transcript on the row, and a later probe can give it another poster.
  videoRow.transcript = { words: [['Hello', 0, 0.4]], segments: [[0, 0.4, 'Hello']], source: 'stt' };
  videoRow.media.poster = 'data:image/jpeg;base64,BBBB';
  store.addUserMessage({ content: 'and at the end?', md: 'and at the end?' });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'A thank you.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(secondRun[0], firstRun[firstRun.length - 1]);
  assert.ok(JSON.stringify(firstRun[0]).indexOf('<video name=\\"talk.mp4\\" blob_id=\\"41\\" duration=\\"1:05.5\\" size=\\"1920x1080\\" sound=\\"yes\\" />') !== -1,
    'the video is described in the first request');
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

// A Deep research request that asks questions ends its run with them as the reply, and the user's
// answer is saved with research and researchAnswer when its run starts, which picks its note.
// Checked against a copy of the loop that kept those two fields on its in-memory message without
// writing them back: the third request fails at the answer, which lost its note when "thanks"
// arrived. The database's half is the test after the tab id one below.
test('the answer to research questions keeps its note when the next message follows', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'compare heat pumps', md: 'compare heat pumps', research: true });
  const firstRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('q1', 'ask_research_questions', { questions: ['Which country are you in?'] })] }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assert.strictEqual(firstRun.length, 1, 'asking ends the run without another request');
  assert.strictEqual(store.records[store.records.length - 1].researchQuestions, true);

  store.addUserMessage({ content: 'The UK', md: 'The UK' });
  const secondRun = await runOnceForTest(store, function (index) {
    if (index === 0) {
      return { message: { role: 'assistant', content: '', tool_calls: [
        toolCallForTest('s1', 'web_search', { query: 'heat pump running cost uk 2026' }),
        toolCallForTest('f1', 'web_fetch', { url: 'https://a.example/costs', prompt: 'running costs' })
      ] }, usage: null };
    }
    return { message: { role: 'assistant', content: 'Heat pumps in the UK, compared.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(secondRun[0], firstRun[0]);
  const answerRecord = store.records.find(function (r) { return r.content === 'The UK'; });
  assert.strictEqual(answerRecord.research, true);
  assert.strictEqual(answerRecord.researchAnswer, true);

  store.addUserMessage({ content: 'thanks', md: 'thanks' });
  const thirdRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'Any time.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(thirdRun[0], secondRun[secondRun.length - 1]);
  const userTurns = thirdRun[0].filter(function (m) { return m.role === 'user'; });
  assert.ok(userTurns[0].content.indexOf('call ask_research_questions') !== -1);
  assert.ok(userTurns[1].content.indexOf('this message answers those questions') !== -1);
  assert.ok(userTurns[2].content.indexOf('<research_mode>') === -1);
});

// A guided step ends its run with the instruction saved as the reply, and the user's answer carries
// the step's comparison as a note. Checked against a copy of the loop that built that note only for
// the newest user message, as the old research note was: the third request fails at message 5, the
// answer, which lost its note when "thanks" arrived. With the clicks dropped from the record, the
// clicks assertion fails.
test('the reply that ended a guided step keeps its note when the next message follows', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: 'sign me in', md: 'sign me in' });
  const firstRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Type your password into Password.' })] }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assert.strictEqual(firstRun.length, 1, 'the step ends the run without another request');

  store.addUserMessage({
    content: 'Done',
    md: 'Done',
    guideStep: pageGuideRules.buildGuideStep({
      how: 'done', instruction: 'Type your password into Password.', target: 'textbox "Password"',
      before: { url: 'https://a.example/login', title: 'Sign in' }, after: { url: 'https://a.example/home', title: 'Inbox' },
      targetNow: 'gone', startedAt: 0, endedAt: 31000,
      clicks: [{ role: 'button', label: 'Show password' }]
    })
  });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'You are signed in.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(secondRun[0], firstRun[0]);

  store.addUserMessage({ content: 'thanks', md: 'thanks' });
  const thirdRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'Any time.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(thirdRun[0], secondRun[secondRun.length - 1]);
  const userTurns = thirdRun[0].filter(function (m) { return m.role === 'user'; });
  assert.ok(userTurns[1].content.indexOf('<guide_step_result how="done">') !== -1);
  assert.ok(userTurns[1].content.indexOf('button "Show password"') !== -1, 'the clicks are read from the saved record too');
  assert.ok(userTurns[2].content.indexOf('<guide_step_result') === -1);
});

// Guide me is a switch on the chat, read at each run's start and saved on the message that started it.
// Checked against a copy of the loop that built the Guide me note from the run's own state instead
// of the saved message: the third request fails at message 1, which lost its note when the switch
// went off before "thanks".
test('a message sent with Guide me keeps its note after the switch is turned off', async function () {
  const store = createStoreForTest();
  store.chat.guideMe = true;
  store.addUserMessage({ content: 'teach me to sign in', md: 'teach me to sign in' });
  const firstRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest('g1', 'page_guide', { ref: 4, instruction: 'Click Sign in.' })] }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assert.strictEqual(firstRun.length, 1);
  assert.strictEqual(store.records[0].guideMe, true);

  store.addUserMessage({ content: 'Done', md: 'Done' });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'You are in.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(secondRun[0], firstRun[0]);

  store.chat.guideMe = false;
  store.addUserMessage({ content: 'thanks', md: 'thanks' });
  const thirdRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'Any time.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assertStartsWithForTest(thirdRun[0], secondRun[secondRun.length - 1]);
  const userTurns = thirdRun[0].filter(function (m) { return m.role === 'user'; });
  assert.ok(userTurns[0].content.indexOf('<guide_me>') !== -1);
  assert.ok(userTurns[1].content.indexOf('<guide_me>') !== -1);
  assert.ok(userTurns[2].content.indexOf('<guide_me>') === -1);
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

test('a compacted chat keeps the system message every chat shares, and its summary message is the same in the next run', async function () {
  const store = createStoreForTest();
  store.addUserMessage({ content: '/weekly-report', md: '/weekly-report' });
  store.addMessage({ role: 'assistant', content: '', tool_calls: [toolCallForTest('k1', 'skill', { operation: 'read', slug: 'weekly-report' })] });
  store.addMessage({ role: 'tool', tool_call_id: 'k1', content: JSON.stringify({ ok: true, operation: 'read', id: 41, title: 'Weekly report', body: 'Step 1.' }) });
  store.addMessage({ role: 'assistant', content: 'Report drafted. ' + 'x'.repeat(3200), md: 'Report drafted.' });
  store.addUserMessage({ content: 'now the monthly one', md: 'now the monthly one' });
  store.addMessage({ role: 'assistant', content: 'Monthly drafted.', md: 'Monthly drafted.' });
  store.addUserMessage({ content: 'and a summary', md: 'and a summary' });

  const realFetchForTest = globalThis.fetch;
  globalThis.fetch = async function () {
    return { ok: true, status: 200, json: async function () { return { model: 'stub', choices: [{ message: { content: 'The user asked for reports.' } }], usage: null }; } };
  };
  let firstRun;
  try {
    // A small window makes this run compact; the next run passes none, so it only reads what was saved.
    firstRun = await runOnceForTest(store, function () {
      return { message: { role: 'assistant', content: 'Summary written.' }, usage: null };
    }, { targetTabId: 812, initiatorTabId: 812, contextWindow: 1000 });
  } finally {
    globalThis.fetch = realFetchForTest;
  }
  const summaryMessage = firstRun[0][1];
  assert.strictEqual(summaryMessage.role, 'user');
  assert.ok(summaryMessage.content.indexOf('The user asked for reports.') !== -1, 'the run that compacted sends the summary');
  assert.ok(summaryMessage.content.indexOf('- /weekly-report: Weekly report (note id: 41)') !== -1, 'and lists the skill');
  assert.ok(firstRun[0][0].content.indexOf('The user asked for reports.') === -1, 'the summary stays out of the system message');

  // A chat that was never compacted sends the same system message, so both read one cache entry.
  const freshStore = createStoreForTest();
  freshStore.addUserMessage({ content: 'hello', md: 'hello' });
  const freshRun = await runOnceForTest(freshStore, function () {
    return { message: { role: 'assistant', content: 'Hi.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });
  assert.strictEqual(firstRun[0][0].content, freshRun[0][0].content);

  store.addUserMessage({ content: 'shorter please', md: 'shorter please' });
  const secondRun = await runOnceForTest(store, function () {
    return { message: { role: 'assistant', content: 'Shorter.' }, usage: null };
  }, { targetTabId: 812, initiatorTabId: 812 });

  assertStartsWithForTest(secondRun[0], firstRun[firstRun.length - 1]);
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

  // The research answer's flags, saved by the loop when the answer's run starts, and the flag on
  // the reply that asked. Checked against the copier and updateMessage without them: every
  // assertion on true below fails.
  const asked = await realRepoForTest.createMessage(1, { role: 'assistant', content: 'Before I start...', researchQuestions: true });
  assert.strictEqual(messages[asked.id].researchQuestions, true);
  const answer = await realRepoForTest.createMessage(1, { role: 'user', content: 'The UK' });
  assert.strictEqual(messages[answer.id].researchAnswer, false);
  const stamped = await realRepoForTest.updateMessage(answer.id, { research: true, researchAnswer: true });
  assert.strictEqual(stamped.research, true);
  assert.strictEqual(stamped.researchAnswer, true);
  await realRepoForTest.updateMessage(answer.id, { research: 'yes', researchAnswer: 1 });
  assert.strictEqual(messages[answer.id].researchAnswer, true, 'a value that is not a boolean never reaches the store');
  const copied = await realRepoForTest.createMessage(1, Object.assign({}, messages[answer.id], { id: undefined }));
  assert.strictEqual(messages[copied.id].researchAnswer, true, 'a fork or rewrite keeps it');
});

// The API log records how the client routed the request. It used to record the throughput sort for
// every model, so an Anthropic request that missed the cache read as one OpenRouter had moved to
// another provider, when the client had pinned the provider with session_id. Against that code the
// three Anthropic checks fail; the two OpenAI checks are guards and pass on both.
test('the API log records the routing the client sends for the model', async function () {
  const contentNsForTest = globalThis.ABChatContent = globalThis.ABChatContent || {};
  const previousLoggerForTest = contentNsForTest.apiLogger;
  const loggedForTest = [];
  contentNsForTest.apiLogger = { writeLog: function (record) { loggedForTest.push(copyForTest(record)); return Promise.resolve(); } };
  try {
    for (const modelForTest of ['anthropic/claude-haiku-5.5', 'openai/gpt-6-luna']) {
      const store = createStoreForTest();
      store.addUserMessage({ content: 'hello', md: 'hello' });
      await runOnceForTest(store, function () {
        return { message: { role: 'assistant', content: 'Hi.' }, usage: null };
      }, { model: modelForTest, targetTabId: 812, initiatorTabId: 812 });
    }
  } finally {
    contentNsForTest.apiLogger = previousLoggerForTest;
  }
  const chatLogsForTest = loggedForTest.filter(function (r) { return r.requestType === 'chat'; });
  assert.strictEqual(chatLogsForTest.length, 2);
  const anthropicParams = chatLogsForTest[0].apiParams;
  const openaiParams = chatLogsForTest[1].apiParams;
  assert.strictEqual(anthropicParams.session_id, 'abchat-1');
  assert.deepStrictEqual(anthropicParams.cache_control, { type: 'ephemeral' });
  assert.strictEqual(anthropicParams.provider, undefined);
  assert.deepStrictEqual(openaiParams.provider, { sort: 'throughput' });
  assert.strictEqual(openaiParams.session_id, undefined);
});

// A run stopped while its tools are running, by the user or by the step time limit. The call
// message is saved before the tools run, so the loop must save a result for every call in the
// round before it ends, or the next request carries a tool call with no result after it, which
// providers refuse, and the results of the calls that had finished are lost. Covers
// offscreen/agentRun.js with the model, the tools, the worker and the store stubbed.
//
// The first test also checks that the stop is passed on to the tab where the sheet write is still
// running, since the tab never sees the loop's abort; the browser suite observe covers the tab's
// side. Checked against the loop before this change, which left the round on the abort: both tests
// fail there, with no tool message saved. Checked too against a version that saves the results but
// keeps the old rollback of a file saved after the abort: the second test fails there, with the
// generated image's blob deleted. A screenshot never reaches that rollback, which is why the round
// holds an image.

const test = require('node:test');
const assert = require('node:assert');

const stubForTest = { listener: null, onMessage: null };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { stubForTest.listener = fn; } },
    sendMessage: function (message, callback) {
      const reply = stubForTest.onMessage ? stubForTest.onMessage(message) : { ok: true };
      if (reply === HANG_FOR_TEST) return;
      if (typeof callback === 'function') setTimeout(function () { callback(reply); }, 0);
    }
  }
};
const HANG_FOR_TEST = Symbol('hang');

const fileRules = require('../agent/fileViewRules.js');
const secondaryModels = require('../shared/secondaryModels.js');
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
const SHOT_FOR_TEST = 'data:image/jpeg;base64,/9j/SHOTBYTES';
const IMAGE_FOR_TEST = 'data:image/png;base64,iVBORw0KGgoIMAGEBYTES';
const PAGE_CHANGES_FOR_TEST = { origin: 'https://example.com', changes: [{ id: 'c1', key: 'hide:aside', op: 'hide' }] };

function callForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args || {}) } };
}

// Runs one reply over a stored chat. `tools` answers each call by name (HANG_FOR_TEST never
// answers); `pageTools` answers the page tools the loop delegates to the tab. The run is stopped
// `stopAfterMs` after it starts, and the promise resolves when the run has ended.
function runForTest(state, options) {
  const requests = [];
  const executed = [];
  const sent = [];
  agentNsForTest.toolDefs = options.toolNames.map(function (name) {
    return { type: 'function', function: { name: name, parameters: { type: 'object', properties: {} } } };
  });
  agentNsForTest.executeTool = function (name, args) {
    executed.push(name);
    const answer = options.tools[name];
    if (answer === HANG_FOR_TEST) return new Promise(function () {});
    return Promise.resolve(typeof answer === 'function' ? answer(args) : answer);
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push(JSON.parse(JSON.stringify(params.messages)));
      return options.respond(requests.length - 1);
    }
  };
  return new Promise(function (resolve) {
    stubForTest.onMessage = function (message) {
      sent.push(message);
      if (message.action === 'delegatePageTool') {
        executed.push(message.tool);
        const answer = (options.pageTools || {})[message.tool];
        return answer === HANG_FOR_TEST ? HANG_FOR_TEST : { ok: true, result: answer };
      }
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_end') {
        setTimeout(function () { resolve({ requests: requests, executed: executed, sent: sent }); }, 0);
      }
      return { ok: true };
    };
    stubForTest.listener({ action: 'agentRunStart', params: Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } }, options.params || {}) }, {}, function () {});
    if (options.stopAfterMs != null) {
      setTimeout(function () { stubForTest.listener({ action: 'offscreenCancelRequest', chatId: 1 }, {}, function () {}); }, options.stopAfterMs);
    }
  });
}

function storeForTest() {
  const state = { messages: [{ id: 1, chatId: 1, role: 'user', content: 'fill the sheet', md: 'fill the sheet' }], blobs: new Map(), nextId: 2, nextBlobId: 50 };
  globalThis.ABChatShared = Object.assign({}, globalThis.ABChatShared || {}, {
    secondaryModels: secondaryModels,
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: state.messages.slice() }; },
      createMessage: async function (chatId, record) {
        const saved = Object.assign({ id: state.nextId++, chatId: chatId }, record);
        state.messages.push(saved);
        return Object.assign({}, saved);
      },
      updateMessage: async function (id, patch) {
        const saved = state.messages.find(function (m) { return m.id === id; });
        if (saved) Object.assign(saved, patch);
        return saved || null;
      },
      updateChat: async function () { return null; },
      createAttachmentBlob: async function (record) {
        const id = state.nextBlobId++;
        state.blobs.set(id, Object.assign({ id: id }, record));
        return { id: id };
      },
      deleteAttachmentBlob: async function (id) { state.blobs.delete(Number(id)); return true; },
      getAttachmentBlob: async function (id) { return state.blobs.get(Number(id)) || null; }
    }
  });
  return state;
}

function toolMessagesForTest(state) {
  return state.messages.filter(function (m) { return m.role === 'tool'; });
}

function unansweredForTest(messages) {
  const answered = new Set();
  const calls = [];
  messages.forEach(function (m) {
    (m.tool_calls || []).forEach(function (c) { calls.push(c.id); });
    if (m.role === 'tool') answered.add(m.tool_call_id);
  });
  return calls.filter(function (id) { return !answered.has(id); });
}

test('a stop saves a result for every call, and the next request has no unanswered call', async function () {
  const state = storeForTest();
  const first = await runForTest(state, {
    toolNames: ['grep', 'page_spreadsheet'],
    tools: { grep: { ok: true, matches: [{ ln: 3, lc: 'Q3 totals' }] } },
    pageTools: { page_spreadsheet: HANG_FOR_TEST },
    params: { targetTabId: 77 },
    respond: function () {
      return { message: { role: 'assistant', content: '', tool_calls: [callForTest('g0', 'grep', { pattern: 'Q3' }), callForTest('s1', 'page_spreadsheet', { intent: 'set_range', range: 'A1:C9' })] }, usage: null };
    },
    stopAfterMs: 300
  });
  assert.strictEqual(first.requests.length, 1, 'the stop starts no other model turn');
  const cancels = first.sent.filter(function (m) { return m.action === 'cancelDelegatedPageTools'; });
  const delegated = first.sent.find(function (m) { return m.action === 'delegatePageTool' && m.tool === 'page_spreadsheet'; });
  assert.strictEqual(cancels.length, 1, 'the stop is passed on to the tab running the sheet write');
  assert.deepStrictEqual(cancels[0].tabIds, [77]);
  assert.strictEqual(cancels[0].runId, delegated.runId, 'for this run only');
  const saved = toolMessagesForTest(state);
  assert.deepStrictEqual(saved.map(function (m) { return m.tool_call_id; }), ['g0', 's1'], 'one result per call, in order');
  const finished = JSON.parse(saved[0].content);
  assert.strictEqual(finished.ok, true);
  assert.deepStrictEqual(finished.matches, [{ ln: 3, lc: 'Q3 totals' }], 'a call that finished keeps its real result');
  const cut = JSON.parse(saved[1].content);
  assert.strictEqual(cut.ok, false);
  assert.strictEqual(cut.cancelled, true);
  assert.match(cut.error, /the user stopped the reply/);
  assert.match(cut.error, /read the range before writing it again/);
  assert.doesNotMatch(finished.error || '', /range/, 'the spreadsheet sentence goes on the cut call only');

  state.messages.push({ id: state.nextId++, chatId: 1, role: 'user', content: 'try again', md: 'try again' });
  const second = await runForTest(state, {
    toolNames: ['grep', 'page_spreadsheet'],
    tools: {},
    respond: function () { return { message: { role: 'assistant', content: 'I will read the range first.' }, usage: null }; }
  });
  assert.deepStrictEqual(unansweredForTest(second.requests[0]), []);
});

test('a stopped round keeps what came back: no picture bytes, the undo record, and a finished image', async function () {
  const state = storeForTest();
  const outcome = await runForTest(state, {
    toolNames: ['take_screenshot', 'page_layout', 'generate_image', 'web_fetch', 'view_file'],
    tools: {
      take_screenshot: {
        ok: true, is_image: true, captured_at: '2026-11-29T10:00:00.000Z', width: 1400, height: 913,
        pictures: fileRules.PICTURE_STATES.pending,
        _viewImages: [{ label: 'Screenshot of the tab, what is on screen', dataUrl: SHOT_FOR_TEST, origin: 'screen' }]
      },
      generate_image: { ok: true, dataUrl: IMAGE_FOR_TEST, prompt: 'a red tile', aspectRatio: '1:1' },
      web_fetch: HANG_FOR_TEST,
      view_file: { ok: true }
    },
    pageTools: { page_layout: { ok: true, summary: 'Hid the sidebar.', _pageChanges: PAGE_CHANGES_FOR_TEST } },
    respond: function () {
      return {
        message: {
          role: 'assistant', content: '', tool_calls: [
            callForTest('t0', 'take_screenshot', {}),
            callForTest('l1', 'page_layout', { operation: 'apply' }),
            callForTest('i2', 'generate_image', { prompt: 'a red tile' }),
            callForTest('w3', 'web_fetch', { url: 'https://example.com' })
          ]
        },
        usage: null
      };
    },
    stopAfterMs: 300
  });
  assert.strictEqual(outcome.requests.length, 1, 'the stop starts no other model turn');
  assert.ok(outcome.executed.indexOf('view_file') === -1, 'no look at the image after a stop');
  const saved = toolMessagesForTest(state);
  assert.deepStrictEqual(saved.map(function (m) { return m.tool_call_id; }), ['t0', 'l1', 'i2', 'w3']);

  const savedText = JSON.stringify(state.messages);
  assert.ok(savedText.indexOf(SHOT_FOR_TEST) === -1 && savedText.indexOf('_viewImages') === -1, 'no picture bytes are saved');
  const unsentImageForTest = JSON.parse(fileRules.markPictures(JSON.stringify({ is_image: true, pictures: fileRules.PICTURE_STATES.pending }), 'unsent')).pictures;
  assert.strictEqual(JSON.parse(saved[0].content).pictures, unsentImageForTest, 'the screenshot is marked as never shown');

  assert.deepStrictEqual(saved[1].pageChanges, PAGE_CHANGES_FOR_TEST, 'the undo record is kept');
  assert.ok(saved[1].content.indexOf('_pageChanges') === -1);

  assert.strictEqual(state.blobs.size, 1, 'the finished image keeps its blob');
  const blobId = Array.from(state.blobs.keys())[0];
  assert.ok(state.messages.some(function (m) { return m.displayOnly === true && m.tool_call_id === 'i2' && m.md.indexOf('__blob:' + blobId + '__') !== -1; }), 'and is shown in the chat');
  assert.ok(JSON.parse(saved[2].content).ok === true && saved[2].content.indexOf(IMAGE_FOR_TEST) === -1, 'its result holds no image bytes');

  const cut = JSON.parse(saved[3].content);
  assert.strictEqual(cut.cancelled, true);
  assert.doesNotMatch(cut.error, /range/);
});

// The window between saving the call message and starting the tools: the hooks and the debugger
// attach. The stop is fired from inside the attach, so it lands there every time. Checked against
// the loop that handed the wrapper an already-running tool: the image was generated and the sheet
// write was sent to the tab, under results that said cancelled.
test('a stop before the tools start runs none of them, and saves each as cancelled', async function () {
  const state = storeForTest();
  agentNsForTest.cdpClient = {
    acquire: async function () {
      stubForTest.listener({ action: 'offscreenCancelRequest', chatId: 1 }, {}, function () {});
      await new Promise(function (resolve) { setTimeout(resolve, 10); });
      return { ok: true };
    },
    release: async function () { return true; }
  };
  let outcome;
  try {
    outcome = await runForTest(state, {
      toolNames: ['page_spreadsheet', 'generate_image'],
      tools: { generate_image: { ok: true, dataUrl: IMAGE_FOR_TEST, prompt: 'a red tile', aspectRatio: '1:1' } },
      pageTools: { page_spreadsheet: { ok: true, filled: 9 } },
      params: { targetTabId: 77, automationEnabled: true },
      respond: function () {
        return { message: { role: 'assistant', content: '', tool_calls: [callForTest('s0', 'page_spreadsheet', { intent: 'set_range', range: 'A1:C3' }), callForTest('i1', 'generate_image', { prompt: 'a red tile' })] }, usage: null };
      }
    });
  } finally {
    delete agentNsForTest.cdpClient;
  }
  assert.deepStrictEqual(outcome.executed, [], 'no tool started: no image was generated and nothing was sent to the tab');
  assert.strictEqual(outcome.requests.length, 1);
  const saved = toolMessagesForTest(state);
  assert.deepStrictEqual(saved.map(function (m) { return m.tool_call_id; }), ['s0', 'i1']);
  saved.forEach(function (m) { assert.strictEqual(JSON.parse(m.content).cancelled, true); });
  assert.match(JSON.parse(saved[0].content).error, /read the range before writing it again/);
  assert.strictEqual(state.blobs.size, 0);
});

// A cut-off read changed nothing, so it is not told to read the range before writing it again. In
// a real chat a read_range ended by the step limit carried that sentence. Checked against the loop
// that added it to every page_spreadsheet call.
test('a cut-off sheet read is not told that cells may be written', async function () {
  const state = storeForTest();
  await runForTest(state, {
    toolNames: ['page_spreadsheet'],
    pageTools: { page_spreadsheet: HANG_FOR_TEST },
    params: { targetTabId: 77 },
    respond: function () {
      return { message: { role: 'assistant', content: '', tool_calls: [callForTest('r0', 'page_spreadsheet', { intent: 'read_range', range: 'A1:D13' })] }, usage: null };
    },
    stopAfterMs: 300
  });
  const cut = JSON.parse(toolMessagesForTest(state)[0].content);
  assert.strictEqual(cut.cancelled, true);
  assert.match(cut.error, /the user stopped the reply/);
  assert.doesNotMatch(cut.error, /written|writing/);
});

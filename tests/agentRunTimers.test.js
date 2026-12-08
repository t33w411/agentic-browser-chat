// The agent loop (offscreen/agentRun.js) must not leave a timer running once a run has ended.
//
// A model request that threw used to skip the clearTimeout after the stream loop, so the step's
// 180-second idle timer outlived the run. It kept the run's whole closure alive, message list
// included, and then aborted a controller nothing used any more.
//
// The 90-second tool-round timer had the same shape. It was cleared only when every call in the
// round settled, so a round that rejected left it armed on the way to the error path.
//
// Checked against the loop before each fix. The first test failed with one 180000ms timer still
// pending after stream_end, and the third with one 90000ms timer.

const test = require('node:test');
const assert = require('node:assert');

// The loop registers its message listener when it loads.
const chromeStubForTimersTest = {
  listener: null,
  sendMessage: function () { return { ok: true }; }
};
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { chromeStubForTimersTest.listener = fn; } },
    sendMessage: function (messageForStub, callbackForStub) {
      const responseForStub = chromeStubForTimersTest.sendMessage(messageForStub);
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
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);

const agentNsForTimersTest = globalThis.ABChatAgent;
const realClientForTimersTest = agentNsForTimersTest.client;

// Tracks every timer of a second or longer from the moment it is armed until it fires or is
// cleared. Shorter ones are left out, since the stubs here answer through 0ms timers and the text
// debounce is short and flushed at the end of every run.
function trackLongTimersForTest() {
  const realSetTimeoutForTrack = globalThis.setTimeout;
  const realClearTimeoutForTrack = globalThis.clearTimeout;
  const pendingForTrack = new Map();
  globalThis.setTimeout = function (callbackForTrack, msForTrack) {
    const restForTrack = Array.prototype.slice.call(arguments, 2);
    let handleForTrack = null;
    handleForTrack = realSetTimeoutForTrack.apply(null, [function () {
      pendingForTrack.delete(handleForTrack);
      return callbackForTrack.apply(this, arguments);
    }, msForTrack].concat(restForTrack));
    if (Number(msForTrack) >= 1000) pendingForTrack.set(handleForTrack, Number(msForTrack));
    return handleForTrack;
  };
  globalThis.clearTimeout = function (handleForTrack) {
    pendingForTrack.delete(handleForTrack);
    return realClearTimeoutForTrack(handleForTrack);
  };
  return {
    pendingDelays: function () { return Array.from(pendingForTrack.values()); },
    // Clears whatever is still pending, so a failure does not hold the test process open.
    restore: function () {
      globalThis.setTimeout = realSetTimeoutForTrack;
      globalThis.clearTimeout = realClearTimeoutForTrack;
      pendingForTrack.forEach(function (msForTrack, handleForTrack) { realClearTimeoutForTrack(handleForTrack); });
      pendingForTrack.clear();
    }
  };
}

// Runs one agent run whose model requests go to `streamCompletionForTest`, with `hooksForTest` as
// the hook registry when one is given. Tool calls go to `executeToolForTest`, or get a stub success.
// Resolves once the run has emitted stream_end and its finally block has finished.
function runLoopForTimersTest(streamCompletionForTest, hooksForTest, toolNamesForTest, executeToolForTest) {
  const previousHooksForTimersTest = agentNsForTimersTest.hooks;
  const previousExecuteToolForTimersTest = agentNsForTimersTest.executeTool;
  agentNsForTimersTest.hooks = hooksForTest || previousHooksForTimersTest;
  agentNsForTimersTest.executeTool = executeToolForTest || async function () { return { ok: true, results: [] }; };
  const storeForTimersTest = [{ id: 1, chatId: 1, role: 'user', content: 'hello', md: 'hello' }];
  const signalsForTimersTest = [];
  globalThis.ABChatShared = {
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: storeForTimersTest.slice() }; },
      createMessage: async function (chatId, record) {
        const savedForTimersTest = Object.assign({ id: storeForTimersTest.length + 1, chatId: chatId }, record);
        storeForTimersTest.push(savedForTimersTest);
        return savedForTimersTest;
      },
      updateMessage: async function () { return null; },
      updateChat: async function () { return null; }
    }
  };
  agentNsForTimersTest.toolDefs = (toolNamesForTest || ['web_search']).map(function (nameForDef) { return { type: 'function', function: { name: nameForDef, parameters: {} } }; });
  agentNsForTimersTest.client = {
    streamCompletion: async function (params) {
      signalsForTimersTest.push(params.signal);
      return streamCompletionForTest(params);
    }
  };
  return new Promise(function (resolve) {
    chromeStubForTimersTest.sendMessage = function (messageForLoop) {
      // The worker answers a delegated page tool with the tab's result.
      if (messageForLoop.action === 'delegatePageTool') return { ok: true, result: { ok: true } };
      if (messageForLoop.action === 'offscreenStreamBroadcast' && messageForLoop.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTimersTest.client = realClientForTimersTest;
          agentNsForTimersTest.hooks = previousHooksForTimersTest;
          agentNsForTimersTest.executeTool = previousExecuteToolForTimersTest;
          resolve({ store: storeForTimersTest, signals: signalsForTimersTest });
        }, 0);
      }
      return { ok: true };
    };
    chromeStubForTimersTest.listener({ action: 'agentRunStart', params: { chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } } }, {}, function () {});
  });
}

test('a run whose model request throws leaves no timer running', async function () {
  const timersForTest = trackLongTimersForTest();
  try {
    const outcome = await runLoopForTimersTest(async function () {
      throw new Error('OpenRouter error 500: upstream unavailable');
    });
    const lastForTest = outcome.store[outcome.store.length - 1];
    assert.ok(lastForTest.systemNotice && String(lastForTest.content).indexOf('OpenRouter error 500') !== -1, 'the run took its error path');
    assert.deepStrictEqual(timersForTest.pendingDelays(), []);
    assert.strictEqual(outcome.signals[0].aborted, false);
  } finally {
    timersForTest.restore();
  }
});

test('a run that answers leaves no timer running', async function () {
  const timersForTest = trackLongTimersForTest();
  try {
    const outcome = await runLoopForTimersTest(async function () {
      return { message: { role: 'assistant', content: 'Hi.' }, usage: null };
    });
    assert.strictEqual(outcome.store[outcome.store.length - 1].content, 'Hi.');
    assert.deepStrictEqual(timersForTest.pendingDelays(), []);
  } finally {
    timersForTest.restore();
  }
});

// Nothing in a tool round throws past its own catch today: the hook registry catches handler
// errors, and each call's own errors are caught by the abort wrapper. A dispatch that throws
// stands in for whatever might one day, and rejects the round the same way.
test('a tool round that throws leaves no timer running', async function () {
  const hooksThatThrowForTest = {
    createTurnContext: function (initForTest) {
      // The shape createTurnContext in agent/hooks/registry.js returns.
      return { chatId: initForTest.chatId, sendId: 'snd_test', userText: initForTest.userText || '', iterIndex: 0, toolCallsThisTurn: [], annotations: {}, firedCounts: new Map() };
    },
    dispatch: async function (eventNameForTest) {
      if (eventNameForTest === 'PreToolUse') throw new Error('hook dispatch failed');
      return { block: null, continueWithSystemNote: null, annotate: null, firings: [] };
    }
  };
  const timersForTest = trackLongTimersForTest();
  try {
    const outcome = await runLoopForTimersTest(async function () {
      return {
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: 'q' }) } }]
        },
        usage: null
      };
    }, hooksThatThrowForTest);
    const lastForTest = outcome.store[outcome.store.length - 1];
    assert.ok(lastForTest.systemNotice && String(lastForTest.content).indexOf('hook dispatch failed') !== -1, 'the run took its error path');
    assert.deepStrictEqual(timersForTest.pendingDelays(), []);
  } finally {
    timersForTest.restore();
  }
});

// A page_spreadsheet round gets a step limit sized to its cells. The tool moves by key and falls
// back to a trip through the sheet's Name Box for every cell, and that way a 50-cell write takes
// about 3 minutes in a real sheet, which the flat 90 s cut off partway. The limit is sized for the
// fallback. Checked against the loop before the change: both rounds armed 90000 ms.
test('a spreadsheet round gets a step limit sized to its cells', async function () {
  const limitForTest = agentNsForTimersTest.spreadsheetStepLimitMs;
  const row = ['2026-01-05', 'North', 'Widget A', 120, 'x'];
  const fiftyCells = Array.from({ length: 10 }, function () { return row; });
  assert.strictEqual(limitForTest({ intent: 'set_range', anchor: 'A1', values: fiftyCells }), 300000, '50 cells: about 330 s by the rule, held to the 5-minute cap');
  assert.strictEqual(limitForTest({ intent: 'set_range', anchor: 'A1', values: fiftyCells.slice(0, 3) }), 30000 + 15 * 4000 + 15 * 2500);
  assert.strictEqual(limitForTest({ intent: 'read_range', range: 'A1:D13' }), 30000 + 52 * 2500);
  assert.strictEqual(limitForTest({ intent: 'read_range', range: 'A1:Z99' }), 30000 + 60 * 2500, 'a read stops at 60 cells');
  assert.strictEqual(limitForTest({ intent: 'set_cell', cell: 'B2', value: '4' }), 90000, 'never below the 90 s every step gets');
  assert.strictEqual(limitForTest({ intent: 'set_range', anchor: 'A1', values: fiftyCells.concat([row]) }), 90000, 'a call the tool refuses before touching a cell');

  const armedForTest = [];
  const realSetTimeoutForTest = globalThis.setTimeout;
  globalThis.setTimeout = function (callbackForArm, msForArm) {
    if (Number(msForArm) >= 60000) armedForTest.push(Number(msForArm));
    return realSetTimeoutForTest.apply(null, arguments);
  };
  let replyForTest = 0;
  try {
    await runLoopForTimersTest(async function () {
      replyForTest++;
      if (replyForTest === 1) return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'w1', type: 'function', function: { name: 'page_spreadsheet', arguments: JSON.stringify({ intent: 'set_range', anchor: 'A1', values: fiftyCells }) } }] }, usage: null };
      if (replyForTest === 2) return { message: { role: 'assistant', content: '', tool_calls: [{ id: 'r1', type: 'function', function: { name: 'page_spreadsheet', arguments: JSON.stringify({ intent: 'read_range', range: 'A1:D13' }) } }] }, usage: null };
      return { message: { role: 'assistant', content: 'Done.' }, usage: null };
    }, null, ['page_spreadsheet']);
  } finally {
    globalThis.setTimeout = realSetTimeoutForTest;
  }
  assert.ok(armedForTest.indexOf(300000) !== -1, 'the 50-cell write round: ' + armedForTest.join(', '));
  assert.ok(armedForTest.indexOf(160000) !== -1, 'the 52-cell read round: ' + armedForTest.join(', '));
  assert.strictEqual(armedForTest.indexOf(90000), -1, 'neither round got the flat 90 s');
});

// After a tool round the loop holds the next request until the round's chips have been on screen
// for a set time, 1.5 s in the extension. Every other loop test sets it to 0, so these two are the
// only ones that run the wait. Checked against two broken copies of the loop. With the wait removed,
// the first test failed (the request came 0 ms after the tool) and so did the second (no wait was
// armed to stop). With the wait ignoring the stop, the second test failed: the run ended 4325 ms
// after the stop.
const offscreenNsForTimersTest = globalThis.ABChatOffscreen;
const TOOL_CALL_REPLY_FOR_TIMERS_TEST = {
  message: { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: 'q' }) } }] },
  usage: null
};

test('the request after a tool round waits until the round has been on screen for the set time', async function () {
  const waitMsForTest = 300;
  const requestAtForTest = [];
  let toolDoneAtForTest = 0;
  offscreenNsForTimersTest.setToolDisplayWaitForTest(waitMsForTest);
  try {
    await runLoopForTimersTest(async function () {
      requestAtForTest.push(Date.now());
      if (requestAtForTest.length === 1) return TOOL_CALL_REPLY_FOR_TIMERS_TEST;
      return { message: { role: 'assistant', content: 'Done.' }, usage: null };
    }, null, null, async function () {
      toolDoneAtForTest = Date.now();
      return { ok: true, results: [] };
    });
  } finally {
    offscreenNsForTimersTest.setToolDisplayWaitForTest(0);
  }
  assert.strictEqual(requestAtForTest.length, 2);
  const heldMsForTest = requestAtForTest[1] - toolDoneAtForTest;
  // A few ms of slack for timer rounding; the loop counts from a moment after the tool returned.
  assert.ok(heldMsForTest >= waitMsForTest - 10, 'the second request came ' + heldMsForTest + ' ms after the tool');
});

test('a stop during the on-screen wait ends the run without waiting it out', async function () {
  // An odd length, so the wait's timer is the only one armed between 4000 and 4321 ms.
  const waitMsForTest = 4321;
  const realSetTimeoutForTest = globalThis.setTimeout;
  let stoppedAtForTest = 0;
  let laterRequestLiveForTest = false;
  globalThis.setTimeout = function (callbackForArm, msForArm) {
    if (!stoppedAtForTest && Number(msForArm) > 4000 && Number(msForArm) <= waitMsForTest) {
      stoppedAtForTest = Date.now();
      realSetTimeoutForTest(function () {
        chromeStubForTimersTest.listener({ action: 'offscreenCancelRequest', chatId: 1 }, {}, function () {});
      }, 0);
    }
    return realSetTimeoutForTest.apply(null, arguments);
  };
  offscreenNsForTimersTest.setToolDisplayWaitForTest(waitMsForTest);
  let requestsForTest = 0;
  try {
    await runLoopForTimersTest(async function (params) {
      requestsForTest++;
      if (requestsForTest === 1) return TOOL_CALL_REPLY_FOR_TIMERS_TEST;
      // The real client's fetch throws at once on a signal that is already stopped.
      if (params.signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      laterRequestLiveForTest = true;
      return { message: { role: 'assistant', content: 'Done.' }, usage: null };
    });
  } finally {
    globalThis.setTimeout = realSetTimeoutForTest;
    offscreenNsForTimersTest.setToolDisplayWaitForTest(0);
  }
  const endedAtForTest = Date.now();
  assert.ok(stoppedAtForTest > 0, 'the loop armed its on-screen wait');
  assert.ok(endedAtForTest - stoppedAtForTest < 1000, 'the run ended ' + (endedAtForTest - stoppedAtForTest) + ' ms after the stop');
  assert.strictEqual(laterRequestLiveForTest, false, 'no request went out unstopped after the stop');
});

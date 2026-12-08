// Kept screenshots ("Keep screenshots for debugging"): the rules in agent/debugScreenshotsRules.js,
// the refusals in the worker's handler (background/debugScreenshotsImpl.js) that run before the
// database is opened, and the loop in offscreen/agentRun.js with the real take_screenshot and a real
// page_observe look, the worker, the tab and the renderer stubbed. The store itself needs IndexedDB,
// so it and the log viewer are covered by the browser suite tests/browser/extension/debugScreenshots.mjs.
//
// Checked against the loop before this change, by running this file with offscreen/agentRun.js
// swapped for its earlier copy: the three loop tests that expect a kept copy fail there (no
// debugScreenshotsOp message is ever sent). The loop test with the setting off passes there on
// purpose, and the rules and handler tests do not touch the loop.

process.env.TZ = 'UTC';

const test = require('node:test');
const assert = require('node:assert');

const chromeStubForTest = { listener: null, sendMessage: function () { return { ok: true }; } };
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

const shotRules = require('../agent/debugScreenshotsRules.js');
const fileRules = require('../agent/fileViewRules.js');
require('../agent/pageLookRules.js');
const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/siteNotesRules.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/client.js');
require('../agent/apiLogger.js');
require('../agent/apiLogTurns.js');
require('../shared/debugScreenshots.js');
require('../background/debugScreenshotsImpl.js');
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);

const shotProxyForTest = globalThis.ABChatShared.debugScreenshots;
const shotStoreForTest = globalThis.ABChatBackground.debugScreenshotsStore;
const agentNsForTest = globalThis.ABChatAgent;
const realExecuteToolForTest = agentNsForTest.executeTool;
const realClientForTest = agentNsForTest.client;
const realToolDefsForTest = agentNsForTest.toolDefs;

const RAW_FOR_TEST = 'data:image/png;base64,iVBORw0KGgoRAWCAPTURE';
const SCALED_FOR_TEST = 'data:image/jpeg;base64,/9j/SCALEDSHOT';
const LOOK_CAPTURE_FOR_TEST = 'data:image/jpeg;base64,/9j/LOOKCAPTURE';
const DRAWN_FOR_TEST = 'data:image/jpeg;base64,/9j/DRAWNLOOK';

// ---------------------------------------------------------------------------
// agent/debugScreenshotsRules.js
// ---------------------------------------------------------------------------

test('a screenshot record keeps its run, call and picture, and states the file size', function () {
  // 400 base64 characters with two of padding decode to 298 bytes.
  const dataUrl = 'data:image/jpeg;base64,' + 'A'.repeat(398) + '==';
  const record = shotRules.normalizeRecord({
    runId: '12-abc', chatId: 12, toolName: 'take_screenshot', toolCallId: 'call_1', step: 3, origin: 'screen',
    label: 'Screenshot of the tab', width: 1536, height: 822, capturedAt: '2026-11-30T14:05:09.000Z', dataUrl: dataUrl
  }, '2026-11-30T15:00:00.000Z');
  assert.deepStrictEqual(Object.assign({}, record, { dataUrl: undefined }), {
    runId: '12-abc', chatId: 12, toolName: 'take_screenshot', toolCallId: 'call_1', step: 3, origin: 'screen',
    label: 'Screenshot of the tab', width: 1536, height: 822, mimeType: 'image/jpeg', capturedAt: '2026-11-30T14:05:09.000Z',
    bytes: 298, dataUrl: undefined
  });
  assert.strictEqual(record.dataUrl, dataUrl);
});

test('a record is refused without a picture, a run id or a known origin, or when it is too large', function () {
  const base = { runId: 'r', origin: 'look', dataUrl: 'data:image/jpeg;base64,/9j/x' };
  assert.ok(shotRules.normalizeRecord(Object.assign({}, base, { dataUrl: 'data:text/html;base64,PGI+' })).error);
  assert.ok(shotRules.normalizeRecord(Object.assign({}, base, { dataUrl: 'https://x.test/a.jpg' })).error);
  assert.ok(shotRules.normalizeRecord(Object.assign({}, base, { runId: '' })).error);
  assert.ok(shotRules.normalizeRecord(Object.assign({}, base, { origin: 'page' })).error, 'page_view pictures are not kept');
  assert.ok(shotRules.normalizeRecord(Object.assign({}, base, { dataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(shotRules.LIMITS.dataUrlChars) })).error);
  assert.ok(!shotRules.normalizeRecord(base).error);
});

test('a long label is cut, a missing time is stamped now, and junk numbers become 0', function () {
  const record = shotRules.normalizeRecord({ runId: 'r', origin: 'screen', dataUrl: 'data:image/png;base64,iVBO', label: 'x'.repeat(900), step: -2, width: 'wide', capturedAt: 'yesterday' }, '2026-11-30T15:00:00.000Z');
  assert.strictEqual(record.label.length, shotRules.LIMITS.labelChars);
  assert.strictEqual(record.capturedAt, '2026-11-30T15:00:00.000Z');
  assert.strictEqual(record.step, 0);
  assert.strictEqual(record.width, 0);
  assert.strictEqual(record.mimeType, 'image/png');
});

test('the trim drops the oldest past the count or the bytes, never the newest', function () {
  const many = Array.from({ length: 52 }, function (_, i) { return [i + 1, 10]; }).reverse();
  assert.deepStrictEqual(shotRules.trimPlan(many, { count: 50, bytes: 1e9 }), [1, 2]);
  assert.deepStrictEqual(shotRules.trimPlan([[3, 40], [1, 40], [2, 40]], { count: 50, bytes: 90 }), [1]);
  assert.deepStrictEqual(shotRules.trimPlan([[7, 500]], { count: 50, bytes: 90 }), [], 'a single picture over the cap is kept');
  assert.deepStrictEqual(shotRules.trimPlan([[1, 10], [2, 10]], { count: 50, bytes: 90 }), []);
});

test('a download is named by local time, turn, tool and kind', function () {
  assert.strictEqual(shotRules.fileName({ capturedAt: '2026-11-30T14:05:09.000Z', step: 3, toolName: 'page_act', origin: 'look', mimeType: 'image/jpeg' }),
    'abchat-screenshot-2026-11-30_14-05-09-turn3-page-act-look.jpg');
  assert.strictEqual(shotRules.fileName({ capturedAt: '2026-01-02T03:04:05.000Z', step: 0, toolName: 'take_screenshot', origin: 'screen', mimeType: 'image/png' }),
    'abchat-screenshot-2026-01-02_03-04-05-take-screenshot.png');
});

test('a listed record carries no picture', function () {
  const listed = shotRules.summary({ id: 4, runId: 'r', dataUrl: 'data:image/jpeg;base64,/9j/x' });
  assert.deepStrictEqual(listed, { id: 4, runId: 'r' });
});

// ---------------------------------------------------------------------------
// background/debugScreenshotsImpl.js: the refusals before the database
// ---------------------------------------------------------------------------

function handleForTest(message, sender, settings) {
  globalThis.ABChatShared.storageManager = { getSettings: async function () { return settings || {}; } };
  return new Promise(function (resolve) { shotStoreForTest.handleOp(message, sender, resolve); });
}

test('the store refuses an add from a tab, and an add while the setting is off', async function () {
  const picture = { runId: 'r', origin: 'screen', dataUrl: 'data:image/jpeg;base64,/9j/x' };
  const fromTab = await handleForTest({ fn: 'add', args: [picture] }, { tab: { id: 4 } }, { keepDebugScreenshots: true });
  assert.deepStrictEqual(fromTab, { ok: false, error: 'Screenshots are kept only by the agent loop.' });
  const off = await handleForTest({ fn: 'add', args: [picture] }, {}, { keepDebugScreenshots: false });
  assert.deepStrictEqual(off, { ok: true, result: { kept: false, error: 'Keep screenshots for debugging is off.' } });
  const unset = await handleForTest({ fn: 'add', args: [picture] }, {}, {});
  assert.strictEqual(unset.result.kept, false, 'unset is off');
  const junk = await handleForTest({ fn: 'add', args: [{ runId: 'r', origin: 'screen', dataUrl: 'nope' }] }, {}, { keepDebugScreenshots: true });
  assert.strictEqual(junk.ok, true);
  assert.strictEqual(junk.result.kept, false);
  assert.match(junk.result.error, /not a base64/);
  const unknown = await handleForTest({ fn: 'drop', args: [] }, {}, {});
  assert.strictEqual(unknown.ok, false);
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js
// ---------------------------------------------------------------------------

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

function callsForTest(id, name, args) {
  return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest(id, name, args)] }, usage: null };
}

function answerForTest(text) {
  return { message: { role: 'assistant', content: text }, usage: null };
}

function imagePartsForTest(messages) {
  const urls = [];
  messages.forEach(function (message) {
    if (!Array.isArray(message.content)) return;
    message.content.forEach(function (part) { if (part && part.type === 'image_url') urls.push(part.image_url.url); });
  });
  return urls;
}

// Runs the loop. take_screenshot runs for real, its capture delegated to the stubbed tab; page tools
// are answered by the stubbed tab too. Returns the requests, the saved messages, the API log record,
// the kept screenshot adds and the pictures the renderer was asked to scale.
function runLoopForTest(respond, options) {
  const opts = options || {};
  const requests = [];
  const adds = [];
  const scaled = [];
  const logs = [];
  const store = [{ id: 1, chatId: 1, role: 'user', content: 'is the form showing an error', md: 'is the form showing an error' }];
  let nextId = 2;
  globalThis.ABChatOffscreen = {
    fileViewRender: {
      scaleImage: async function (dataUrl) {
        scaled.push(dataUrl);
        return { dataUrl: SCALED_FOR_TEST, width: 3072, height: 1644, pictureWidth: 1536, pictureHeight: 822 };
      },
      labelRefs: async function (dataUrl, labels) {
        return { dataUrl: DRAWN_FOR_TEST, width: 1500, height: 900, cropped: false, drawn: labels.map(function (l) { return l.ref; }) };
      }
    }
  };
  globalThis.ABChatShared = {
    secondaryModels: secondaryModels,
    debugScreenshots: shotProxyForTest,
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: store.slice() }; },
      createMessage: async function (chatId, record) {
        const saved = Object.assign({ id: nextId++, chatId: chatId }, record);
        store.push(saved);
        return Object.assign({}, saved);
      },
      updateMessage: async function (id, patch) {
        const saved = store.find(function (m) { return m.id === id; });
        if (saved) Object.assign(saved, patch);
        return saved || null;
      },
      updateChat: async function () { return null; }
    }
  };
  agentNsForTest.toolDefs = ['take_screenshot', 'page_observe', 'get_environment'].map(function (name) {
    return { type: 'function', function: { name: name, parameters: { type: 'object', properties: {} } } };
  });
  agentNsForTest.executeTool = async function (name, args, context) {
    if (name === 'take_screenshot') return realExecuteToolForTest(name, args, context);
    return { ok: true, date: '2026-11-30' };
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requests.push({ messages: JSON.parse(JSON.stringify(params.messages)) });
      return respond(requests.length - 1, params);
    }
  };
  if (opts.fetch) globalThis.fetch = opts.fetch;
  return new Promise(function (resolve) {
    chromeStubForTest.sendMessage = function (message) {
      if (message.action === 'delegatePageTool') {
        if (message.tool === '__capture_screenshot__') return { ok: true, result: { ok: true, dataUrl: RAW_FOR_TEST } };
        if (message.tool === '__page_look__') {
          return { ok: true, result: { ok: true, dataUrl: LOOK_CAPTURE_FOR_TEST, viewport: { width: 1000, height: 600 }, labels: (message.args.refs || []).map(function (ref, i) { return { ref: ref, x: 10, y: 10 + i * 30, width: 80, height: 24 }; }), obstacles: [], moved: 0 } };
        }
        return { ok: true, result: { ok: true, snapshotId: 2, page: { url: 'https://x.test/form' }, items: [{ ref: 12, role: 'button', name: 'Save' }] } };
      }
      if (message.action === 'debugScreenshotsOp') {
        adds.push(message);
        return opts.addAnswer || { ok: true, result: { kept: true, id: adds.length } };
      }
      if (message.action === 'apiLogOp' && message.fn === 'writeLog') {
        logs.push(message.args[0]);
        return { ok: true, result: null };
      }
      if (message.action === 'siteNotesOp') return { ok: true, result: null };
      if (message.action === 'offscreenStreamBroadcast' && message.event === 'stream_end') {
        // The kept copy is fire and forget, so give its scale and send a moment to land.
        setTimeout(function () {
          agentNsForTest.executeTool = realExecuteToolForTest;
          agentNsForTest.client = realClientForTest;
          agentNsForTest.toolDefs = realToolDefsForTest;
          chromeStubForTest.sendMessage = function () { return { ok: true }; };
          resolve({ requests: requests, store: store, logs: logs, adds: adds, scaled: scaled });
        }, 30);
      }
      return { ok: true };
    };
    chromeStubForTest.listener({ action: 'agentRunStart', params: Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', targetTabId: 5, initiatorTabId: 5, pricing: { completionCostPerMillion: 1 } }, opts.params || {}) }, {}, function () {});
  });
}

function screenshotThenLookForTest(index) {
  if (index === 0) return callsForTest('s0', 'take_screenshot', {});
  if (index === 1) return callsForTest('o0', 'page_observe', { look: true });
  return answerForTest('The email field shows an error.');
}

test('with the setting on, the screenshot and the look are kept under the run id of the log record, and nothing else changes', async function () {
  const outcome = await runLoopForTest(screenshotThenLookForTest, { params: { keepScreenshots: true } });
  assert.strictEqual(outcome.logs.length, 1);
  const runId = outcome.logs[0].runId;
  assert.ok(typeof runId === 'string' && runId.indexOf('1-') === 0, runId);
  const pictures = outcome.adds.map(function (m) { assert.strictEqual(m.fn, 'add'); return m.args[0]; });
  assert.strictEqual(pictures.length, 2);
  const [shot, look] = pictures;
  assert.deepStrictEqual(Object.assign({}, shot, { capturedAt: undefined }), {
    runId: runId, chatId: 1, toolName: 'take_screenshot', toolCallId: 's0', step: 1, origin: 'screen',
    label: 'Screenshot of the tab', capturedAt: undefined, dataUrl: SCALED_FOR_TEST, width: 1536, height: 822
  });
  assert.deepStrictEqual(Object.assign({}, look, { capturedAt: undefined, label: undefined }), {
    runId: runId, chatId: 1, toolName: 'page_observe', toolCallId: 'o0', step: 2, origin: 'look',
    label: undefined, capturedAt: undefined, dataUrl: DRAWN_FOR_TEST, width: 1500, height: 900
  });
  assert.match(look.label, /ref of each listed control/);
  assert.ok(!Number.isNaN(Date.parse(shot.capturedAt)));
  assert.deepStrictEqual(outcome.scaled, [RAW_FOR_TEST, RAW_FOR_TEST], 'the raw capture is scaled for the model and for the kept copy; the drawn look is not scaled again');
  // The model is still shown each picture once, in the next request.
  assert.deepStrictEqual(imagePartsForTest(outcome.requests[1].messages), [SCALED_FOR_TEST]);
  assert.deepStrictEqual(imagePartsForTest(outcome.requests[2].messages), [DRAWN_FOR_TEST]);
  // No copy lands in a saved message or in the API log.
  const savedText = JSON.stringify(outcome.store);
  const logText = JSON.stringify(outcome.logs);
  [RAW_FOR_TEST, SCALED_FOR_TEST, LOOK_CAPTURE_FOR_TEST, DRAWN_FOR_TEST].forEach(function (picture) {
    assert.strictEqual(savedText.indexOf(picture), -1, 'not saved: ' + picture);
    assert.strictEqual(logText.indexOf(picture), -1, 'not logged: ' + picture);
  });
  const savedShot = outcome.store.find(function (m) { return m.role === 'tool' && m.tool_call_id === 's0'; });
  assert.strictEqual(JSON.parse(savedShot.content).pictures, fileRules.PICTURE_STATES.shown);
});

test('with the setting off, which is the default, nothing is kept and the capture is scaled once', async function () {
  const outcome = await runLoopForTest(screenshotThenLookForTest);
  assert.deepStrictEqual(outcome.adds, []);
  assert.deepStrictEqual(outcome.scaled, [RAW_FOR_TEST]);
  assert.deepStrictEqual(imagePartsForTest(outcome.requests[1].messages), [SCALED_FOR_TEST]);
});

test('a screenshot described to a model that cannot see is kept too', async function () {
  const outcome = await runLoopForTest(function (index) {
    if (index === 0) return callsForTest('s0', 'take_screenshot', {});
    return answerForTest('The form shows an error.');
  }, {
    params: { keepScreenshots: true, modelKnownNonVision: true },
    fetch: async function () {
      return { ok: true, status: 200, json: async function () { return { model: 'stub', choices: [{ message: { content: 'A form with an empty email field.' } }], usage: { cost: 0.0001 } }; } };
    }
  });
  const pictures = outcome.adds.map(function (m) { return m.args[0]; });
  assert.strictEqual(pictures.length, 1);
  assert.strictEqual(pictures[0].origin, 'screen');
  assert.strictEqual(pictures[0].toolCallId, 's0');
  assert.strictEqual(pictures[0].dataUrl, SCALED_FOR_TEST);
  const savedShot = outcome.store.find(function (m) { return m.role === 'tool' && m.tool_call_id === 's0'; });
  assert.match(JSON.parse(savedShot.content).content, /A form with an empty email field\./);
  assert.deepStrictEqual(imagePartsForTest(outcome.requests[1].messages), []);
});

test('a kept copy the worker refuses leaves the run untouched', async function () {
  const outcome = await runLoopForTest(screenshotThenLookForTest, { params: { keepScreenshots: true }, addAnswer: { ok: false, error: 'disk full' } });
  assert.strictEqual(outcome.adds.length, 2);
  const answer = outcome.store.filter(function (m) { return m.role === 'assistant' && m.content === 'The email field shows an error.'; });
  assert.strictEqual(answer.length, 1);
  assert.strictEqual(outcome.logs[0].status, 'success');
});

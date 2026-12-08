// Which tab the agent is on, and which it was on before: the switch_tab, create_tab and close_tab
// results in agent/toolExec.js, and in offscreen/agentRun.js the start-tab note, the create_tab
// rebind, and the report of a tab a page action opened. The worker's side (naming the tabs, and
// watching for a tab the acting tab opens) needs chrome.tabs and is stubbed here by its replies.
//
// Checked against the code before this change: 8 of the 9 tests fail. The tool results had no
// current_tab or previous_tab, close_tab dropped the worker's fallback and said nothing, the
// loop sent no start-tab note and passed _openedTabs to the model as it came. The create_tab
// rebind test was also run against this change's loop with only the rebind put back to reading
// `tab`: page tools stayed on tab 812 instead of 901. The last test passes on both, by design:
// it guards against the report stripping the no-change flag from a click that opened nothing.

const test = require('node:test');
const assert = require('node:assert');

// The worker's replies, swapped per test. Each message the tools or the loop send is recorded.
const runtimeStubForTest = {
  listener: null,
  sent: [],
  handler: function () { return { ok: true }; }
};
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function (fn) { runtimeStubForTest.listener = fn; } },
    sendMessage: function (messageForStub, callbackForStub) {
      runtimeStubForTest.sent.push(messageForStub);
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
require('../offscreen/agentRun.js');
// Tool rounds skip the loop's 1.5 s on-screen wait. agentRunTimers.test.js covers the wait.
globalThis.ABChatOffscreen.setToolDisplayWaitForTest(0);

const agentNsForTest = globalThis.ABChatAgent;
const realExecuteToolForTest = agentNsForTest.executeTool;
const realClientForTest = agentNsForTest.client;

function replyForTest(action, reply) {
  runtimeStubForTest.sent = [];
  runtimeStubForTest.handler = function (messageForReply) {
    return messageForReply.action === action ? reply : { ok: true };
  };
}

function sentForTest(action) {
  return runtimeStubForTest.sent.find(function (m) { return m.action === action; });
}

const docsTabForTest = { id: 790, title: 'Docs', url: 'https://docs.example/' };
const inboxTabForTest = { id: 812, title: 'Inbox', url: 'https://mail.example/' };
const newTabForTest = { id: 901, title: 'Search', url: 'https://search.example/' };

// ---------------------------------------------------------------------------
// agent/toolExec.js: the tab tools' results
// ---------------------------------------------------------------------------

test('switch_tab names the tab it moved to and the tab it left, and sends the run\'s target', async function () {
  replyForTest('abchatSwitchTab', { ok: true, tab: inboxTabForTest, previous_tab: docsTabForTest, panel_showing_chat: true });
  const result = await realExecuteToolForTest('switch_tab', { tab_id: 812 }, { chatId: 1, tabId: 790 });
  assert.strictEqual(sentForTest('abchatSwitchTab').fromTabId, 790);
  assert.deepStrictEqual(result.current_tab, inboxTabForTest);
  assert.deepStrictEqual(result.previous_tab, docsTabForTest);
  assert.strictEqual(result.tab, undefined);
  assert.match(result.note, /You are now on tab 812/);
  assert.match(result.note, /You left tab 790; switch_tab with tab_id 790 goes back/);
  assert.match(result.note, /Page tools now act on tab 812/);
});

test('switch_tab to the tab already in use names no previous tab, and a closed one is not offered back', async function () {
  replyForTest('abchatSwitchTab', { ok: true, tab: inboxTabForTest, previous_tab: null, panel_showing_chat: false });
  const same = await realExecuteToolForTest('switch_tab', { tab_id: 812 }, { chatId: 1, tabId: 812 });
  assert.strictEqual('previous_tab' in same, false);
  assert.doesNotMatch(same.note, /You left/);

  replyForTest('abchatSwitchTab', { ok: true, tab: inboxTabForTest, previous_tab: { id: 790, closed: true }, panel_showing_chat: true });
  const fromClosed = await realExecuteToolForTest('switch_tab', { tab_id: 812 }, { chatId: 1, tabId: 790 });
  assert.deepStrictEqual(fromClosed.previous_tab, { id: 790, closed: true });
  assert.match(fromClosed.note, /You left tab 790, which has since closed\./);
  assert.doesNotMatch(fromClosed.note, /tab_id 790/);
});

test('create_tab in the foreground makes the new tab current_tab and names the tab left', async function () {
  replyForTest('abchatCreateTab', { ok: true, active: true, panel_showing_chat: true, tab: newTabForTest, from_tab: inboxTabForTest });
  const result = await realExecuteToolForTest('create_tab', { url: 'https://search.example/' }, { chatId: 1, tabId: 812 });
  assert.strictEqual(sentForTest('abchatCreateTab').fromTabId, 812);
  assert.deepStrictEqual(result.current_tab, newTabForTest);
  assert.deepStrictEqual(result.previous_tab, inboxTabForTest);
  assert.strictEqual('tab' in result, false);
  assert.match(result.note, /Opened tab 901 and moved to it\. You left tab 812; switch_tab with tab_id 812 goes back/);
});

test('create_tab in the background names the new tab apart from current_tab, which is unchanged', async function () {
  replyForTest('abchatCreateTab', { ok: true, active: false, panel_showing_chat: false, tab: newTabForTest, from_tab: inboxTabForTest });
  const result = await realExecuteToolForTest('create_tab', { url: 'https://search.example/', active: false }, { chatId: 1, tabId: 812 });
  assert.deepStrictEqual(result.tab, newTabForTest);
  assert.deepStrictEqual(result.current_tab, inboxTabForTest);
  assert.strictEqual('previous_tab' in result, false);
  assert.match(result.note, /Page tools still act on tab 812\. Call switch_tab with tab_id 901/);
});

test('close_tab says where page tools went, including when there is no tab left to fall back to', async function () {
  replyForTest('abchatCloseTab', { ok: true, closed: 901, was_current_tab: true, reverted_target_to: 812, current_tab: inboxTabForTest });
  const reverted = await realExecuteToolForTest('close_tab', { tab_id: 901 }, { chatId: 1, tabId: 901, startTabId: 812 });
  const sentClose = sentForTest('abchatCloseTab');
  assert.strictEqual(sentClose.fromTabId, 901);
  assert.strictEqual(sentClose.startTabId, 812);
  assert.deepStrictEqual(reverted.current_tab, inboxTabForTest);
  assert.match(reverted.note, /moved back to tab 812, the tab this run started on/);

  replyForTest('abchatCloseTab', { ok: true, closed: 905, was_current_tab: false, reverted_target_to: null, current_tab: inboxTabForTest });
  const other = await realExecuteToolForTest('close_tab', { tab_id: 905 }, { chatId: 1, tabId: 812, startTabId: 812 });
  assert.strictEqual(other.note, 'Closed tab 905. Page tools still act on tab 812.');

  // A run started from a tab an earlier run created, which then closes that tab.
  replyForTest('abchatCloseTab', { ok: true, closed: 901, was_current_tab: true, reverted_target_to: null, current_tab: null });
  const none = await realExecuteToolForTest('close_tab', { tab_id: 901 }, { chatId: 1, tabId: 901, startTabId: 901 });
  assert.strictEqual(none.current_tab, null);
  assert.match(none.note, /Page tools have no tab now; call list_tabs, then switch_tab/);
});

// ---------------------------------------------------------------------------
// offscreen/agentRun.js: the loop, with the model, the store and the worker stubbed
// ---------------------------------------------------------------------------

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

function callForTest(id, name, args) {
  return { message: { role: 'assistant', content: '', tool_calls: [toolCallForTest(id, name, args)] }, usage: null };
}

function answerForTest(text) {
  return { message: { role: 'assistant', content: text }, usage: null };
}

function latestUserTextForTest(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    const content = messages[i].content;
    if (typeof content === 'string') return content;
    return content.filter(function (p) { return p.type === 'text'; }).map(function (p) { return p.text; }).join('\n');
  }
  return '';
}

// One run over `history`. respond(index, params) answers each model request, toolForTest answers
// tools the loop runs itself, and pageReplyForTest answers the worker's delegatePageTool.
function runLoopForTest(history, respond, options) {
  const optionsForLoop = options || {};
  const requestsForLoop = [];
  const toolContextsForLoop = [];
  const messageUpdatesForLoop = [];
  const storeForLoop = history.map(function (m, i) { return Object.assign({ id: i + 1, chatId: 1 }, m); });
  let nextIdForLoop = storeForLoop.length + 1;
  globalThis.ABChatShared = {
    panelDataRepo: {
      getChat: async function () { return { id: 1, messages: storeForLoop.slice() }; },
      createMessage: async function (chatId, record) {
        const savedForLoop = Object.assign({ id: nextIdForLoop++, chatId: chatId }, record);
        storeForLoop.push(savedForLoop);
        return savedForLoop;
      },
      updateMessage: async function (id, updates) {
        messageUpdatesForLoop.push({ id: id, updates: updates });
        return null;
      },
      updateChat: async function () { return null; }
    }
  };
  agentNsForTest.executeTool = async function (name, args, context) {
    toolContextsForLoop.push({ name: name, tabId: context.tabId, startTabId: context.startTabId });
    return optionsForLoop.toolForTest ? optionsForLoop.toolForTest(name, args) : { ok: true };
  };
  agentNsForTest.client = {
    streamCompletion: async function (params) {
      requestsForLoop.push({ messages: params.messages, lastUserText: latestUserTextForTest(params.messages) });
      return respond(requestsForLoop.length - 1, params);
    }
  };
  return new Promise(function (resolve) {
    runtimeStubForTest.sent = [];
    runtimeStubForTest.handler = function (messageForLoop) {
      if (messageForLoop.action === 'delegatePageTool') {
        return optionsForLoop.pageReplyForTest ? optionsForLoop.pageReplyForTest(messageForLoop) : { ok: true, result: { ok: true } };
      }
      if (messageForLoop.action === 'offscreenStreamBroadcast' && messageForLoop.event === 'stream_end') {
        setTimeout(function () {
          agentNsForTest.executeTool = realExecuteToolForTest;
          agentNsForTest.client = realClientForTest;
          resolve({ requests: requestsForLoop, toolContexts: toolContextsForLoop, messageUpdates: messageUpdatesForLoop, store: storeForLoop, sent: runtimeStubForTest.sent.slice() });
        }, 0);
      }
      return { ok: true };
    };
    const paramsForLoop = Object.assign({ chatId: 1, model: 'chat/model', apiKey: 'k', pricing: { completionCostPerMillion: 1 } }, optionsForLoop.startParams || {});
    if (optionsForLoop.panelCopyFromTab) {
      // The panel's own sendMessage reaches the offscreen document too, ahead of the worker's
      // copy, and carries no tab ids: the worker adds those from sender.tab.
      const panelParamsForLoop = Object.assign({}, paramsForLoop);
      delete panelParamsForLoop.targetTabId;
      delete panelParamsForLoop.initiatorTabId;
      runtimeStubForTest.listener({ action: 'agentRunStart', params: panelParamsForLoop }, { tab: { id: optionsForLoop.panelCopyFromTab } }, function () {});
    }
    runtimeStubForTest.listener({ action: 'agentRunStart', params: paramsForLoop }, {}, function () {});
  });
}

test('every request of a run names the tab the message was sent from, and only the tab id is saved', async function () {
  const outcome = await runLoopForTest([{ role: 'user', content: 'what is on this page', md: 'what is on this page' }], function (index) {
    if (index === 0) return callForTest('r0', 'page_read', { mode: 'content' });
    return answerForTest('A recipe.');
  }, { startParams: { targetTabId: 812, initiatorTabId: 812 } });
  assert.strictEqual(outcome.requests.length, 2);
  outcome.requests.forEach(function (request) {
    assert.ok(request.lastUserText.endsWith('what is on this page\n\n<sent_from_tab id="812" />'));
  });
  const savedUser = outcome.store.find(function (m) { return m.role === 'user'; });
  assert.strictEqual(savedUser.content, 'what is on this page');
  assert.strictEqual(savedUser.sentFromTabId, 812);
  const tabUpdates = outcome.messageUpdates.filter(function (u) { return 'sentFromTabId' in u.updates; });
  assert.deepStrictEqual(tabUpdates, [{ id: savedUser.id, updates: { sentFromTabId: 812 } }]);

  const noTab = await runLoopForTest([{ role: 'user', content: 'hi', md: 'hi' }], function () {
    return answerForTest('Hello.');
  });
  assert.doesNotMatch(noTab.requests[0].lastUserText, /sent_from_tab/);
  assert.ok(noTab.messageUpdates.every(function (u) { return !('sentFromTabId' in u.updates); }));
});

test('a run starts from the worker\'s copy of agentRunStart, never from the panel\'s copy without tab ids', async function () {
  // Checked against the loop before this change: the panel's copy started the run, the worker's
  // copy was dropped as a duplicate, and the request carried no sent_from_tab note.
  const outcome = await runLoopForTest([{ role: 'user', content: 'and on this tab?', md: 'and on this tab?' }], function () {
    return answerForTest('A roster.');
  }, { startParams: { targetTabId: 812, initiatorTabId: 812 }, panelCopyFromTab: 812 });
  assert.strictEqual(outcome.requests.length, 1);
  assert.ok(outcome.requests[0].lastUserText.endsWith('<sent_from_tab id="812" />'));
  assert.strictEqual(outcome.store[0].sentFromTabId, 812);
});

test('an earlier message keeps the note of the tab it was sent from', async function () {
  const outcome = await runLoopForTest([
    { role: 'user', content: 'first, from the docs tab', md: 'first, from the docs tab', sentFromTabId: 790 },
    { role: 'assistant', content: 'First answer.' },
    { role: 'user', content: 'second, from the inbox', md: 'second, from the inbox' }
  ], function () {
    return answerForTest('Second answer.');
  }, { startParams: { targetTabId: 812, initiatorTabId: 812 } });
  const userTurns = outcome.requests[0].messages.filter(function (m) { return m.role === 'user'; });
  assert.strictEqual(userTurns[0].content, 'first, from the docs tab\n\n<sent_from_tab id="790" />');
  assert.strictEqual(userTurns[1].content, 'second, from the inbox\n\n<sent_from_tab id="812" />');
});

test('the agent prompt explains the tab tag once, and the prompt for a call with no tools does not', async function () {
  const withTools = (await agentNsForTest.contextBuilder.build([], {}))[0].content;
  const noTools = (await agentNsForTest.contextBuilder.build([], { toolsAvailable: false }))[0].content;
  assert.strictEqual(withTools.split('<sent_from_tab id=').length - 1, 1);
  assert.match(withTools, /Each run starts on the tab its message was sent from, and moves only when a tool result in that run gives a different current_tab\./);
  assert.doesNotMatch(noTools, /sent_from_tab/);
});

test('create_tab in the foreground moves the page tools to the new tab, and tools are told the start tab', async function () {
  const outcome = await runLoopForTest([{ role: 'user', content: 'search for flights', md: 'search for flights' }], function (index) {
    if (index === 0) return callForTest('c0', 'create_tab', { url: 'https://search.example/' });
    if (index === 1) return callForTest('r1', 'page_read', { mode: 'content' });
    return answerForTest('Done.');
  }, {
    startParams: { targetTabId: 812, initiatorTabId: 812 },
    toolForTest: function (name) {
      return name === 'create_tab'
        ? { ok: true, active: true, current_tab: newTabForTest, previous_tab: inboxTabForTest, note: 'x' }
        : { ok: true };
    }
  });
  assert.deepStrictEqual(outcome.toolContexts, [{ name: 'create_tab', tabId: 812, startTabId: 812 }]);
  const delegated = outcome.sent.filter(function (m) { return m.action === 'delegatePageTool'; });
  assert.strictEqual(delegated.length, 1);
  assert.strictEqual(delegated[0].targetTabId, 901);
});

test('a page action that opened a tab is reported in words, and its private facts never reach the model', async function () {
  const outcome = await runLoopForTest([{ role: 'user', content: 'open the help link', md: 'open the help link' }], function (index) {
    if (index === 0) return callForTest('a0', 'page_act', { action: 'click', ref: 4 });
    return answerForTest('Opened it.');
  }, {
    startParams: { targetTabId: 812, initiatorTabId: 812 },
    pageReplyForTest: function () {
      return {
        ok: true,
        result: {
          ok: true,
          action: 'click',
          no_observable_change: true,
          no_observable_change_note: 'Do not assume it succeeded.',
          _openedTabs: {
            tabs: [{ id: 905, title: 'Help', url: 'https://help.example/', active: true }],
            actingTabInFront: false
          }
        }
      };
    }
  });
  const savedTool = outcome.store.find(function (m) { return m.role === 'tool'; });
  const savedResult = JSON.parse(savedTool.content);
  assert.strictEqual('_openedTabs' in savedResult, false);
  assert.strictEqual('no_observable_change' in savedResult, false);
  assert.strictEqual('no_observable_change_note' in savedResult, false);
  assert.deepStrictEqual(savedResult.opened_tabs, [{ id: 905, title: 'Help', url: 'https://help.example/', active: true }]);
  assert.match(savedResult.tab_note, /This action opened tab 905, and Chrome brought it to the front\./);
  assert.match(savedResult.tab_note, /repeating it would open another tab/);
  assert.match(savedResult.tab_note, /Page tools still act on tab 812, which is now behind another tab, so take_screenshot and page_view cannot capture it/);
  assert.match(savedResult.tab_note, /call switch_tab with tab_id 905\.$/);

  const sentToModel = outcome.requests[1].messages.find(function (m) { return m.role === 'tool'; });
  assert.match(sentToModel.content, /tab_note/);
  assert.doesNotMatch(sentToModel.content, /_openedTabs/);
});

test('a page action that opened no tab is passed on unchanged', async function () {
  const outcome = await runLoopForTest([{ role: 'user', content: 'click save', md: 'click save' }], function (index) {
    if (index === 0) return callForTest('a0', 'page_act', { action: 'click', ref: 2 });
    return answerForTest('Saved.');
  }, {
    startParams: { targetTabId: 812, initiatorTabId: 812 },
    pageReplyForTest: function () {
      return { ok: true, result: { ok: true, action: 'click', no_observable_change: true } };
    }
  });
  const savedResult = JSON.parse(outcome.store.find(function (m) { return m.role === 'tool'; }).content);
  assert.strictEqual(savedResult.no_observable_change, true);
  assert.strictEqual('opened_tabs' in savedResult, false);
  assert.strictEqual('tab_note' in savedResult, false);
});

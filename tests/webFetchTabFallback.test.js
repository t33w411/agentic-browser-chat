// Tests for web_fetch's background-tab retry and its thin-page error (agent/toolExec.js, with the
// rules in agent/webFetchRules.js). The service worker and OpenRouter are stubbed; each test reads
// back which worker actions were sent and what the summarizer was given.
//
// The case behind this: PayPal's Messaging Center is built by its scripts, so fetching it gave 26
// characters of text, and web_fetch handed that to the summarizer, which answered that the page was
// empty. The agent took that as the page lacking the answer, and the research floor and the Sources
// list counted it as read.
//
// Checked against the code before this change, by running this file with the old agent/toolExec.js:
// 11 of the 12 tests fail there. No agentWebFetchViaTab was ever sent, a thin page came back
// ok: true after a summary, a 403 came back with no tab tried and no note, and the empty page
// counted as a Deep research read. The one that passes on both guards what must not change: a 404,
// a POST and a full page never ask for a tab.
//
// A tab's text was later found to be flattened a second time with the fetch rules, which dropped
// PayPal's collapsed FAQ answers and the buttons holding the questions. Node has no DOMParser, so
// here the fetch flattener only strips tags and cannot show that loss; the browser case faqTab in
// tests/browser/pages/flattener.html does, and failed 6 of its 9 checks against the double flatten.
// The test here that checks a tab's links and markup reach the summarizer fails against it too,
// because the tags were stripped.

const test = require('node:test');
const assert = require('node:assert');

const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/tools.js');
require('../agent/webFetchRules.js');
require('../agent/toolExec.js');
const researchMode = require('../agent/researchMode.js');

const agentNsForTest = globalThis.ABChatAgent;
const PAGE_URL_FOR_TEST = 'https://docs.example.com/guide';
const SHELL_HTML_FOR_TEST = '<!doctype html><html><head><title>Docs</title><script src="/app.js"></script></head><body><div id="root"></div></body></html>';
const ARTICLE_TEXT_FOR_TEST = 'Pay Later messaging needs a PayPal Checkout integration and the messages component. '.repeat(6);
const FULL_HTML_FOR_TEST = '<!doctype html><html><head><title>Docs</title></head><body><main><p>' + ARTICLE_TEXT_FOR_TEST + '</p></main></body></html>';
const TAB_CONTENT_FOR_TEST = 'Note: The following content is a flattened, simplified representation of the page DOM. It is not an exact copy of the source HTML.\n\nPage Title: Docs\nPage URL: ' + PAGE_URL_FOR_TEST + '\n\n<main><p>' + ARTICLE_TEXT_FOR_TEST + '</p></main>';

function fromSearchForTest(urlForSearch) {
  return [
    { role: 'user', content: 'How do I turn on Pay Later messaging?' },
    { role: 'assistant', content: '', tool_calls: [{ id: 's1', type: 'function', function: { name: 'web_search', arguments: '{"query":"pay later messaging"}' } }] },
    { role: 'tool', tool_call_id: 's1', content: JSON.stringify({ ok: true, summary: 'See the guide.', results: [{ title: 'Guide', url: urlForSearch }] }) }
  ];
}

function fromPageTextForTest(urlForPage) {
  return [
    { role: 'user', content: 'Summarize this page' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'p1', type: 'function', function: { name: 'page_read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'p1', content: JSON.stringify({ ok: true, content: '<a href="' + urlForPage + '">guide</a>' }) }
  ];
}

function contextForTest(messagesForContext, extraForContext) {
  return Object.assign({ apiKey: 'test-key', model: 'test-model', chatId: 7, tabId: 41, messages: messagesForContext }, extraForContext || {});
}

// Stubs the worker (answering each message by its action) and OpenRouter. An answer may be a
// function of the message, or null to leave the message unanswered.
function installStubsForTest(workerAnswersForTest) {
  const stateForTest = { sent: [], completions: [] };
  globalThis.chrome = {
    runtime: {
      lastError: null,
      sendMessage: function (messageForStub, callbackForStub) {
        stateForTest.sent.push(messageForStub);
        const answerForStub = workerAnswersForTest[messageForStub.action];
        const responseForStub = typeof answerForStub === 'function' ? answerForStub(messageForStub) : answerForStub;
        if (responseForStub !== null && typeof callbackForStub === 'function') {
          setTimeout(function () { callbackForStub(responseForStub || { ok: true }); }, 0);
        }
      }
    }
  };
  globalThis.fetch = async function (urlForStub, initForStub) {
    stateForTest.completions.push(JSON.parse(initForStub.body));
    return {
      ok: true,
      status: 200,
      json: async function () {
        return { model: 'stub-model', choices: [{ message: { content: 'STUB SUMMARY' } }], usage: { cost: 0.0001 } };
      }
    };
  };
  globalThis.ABChatShared = { secondaryModels: secondaryModels };
  return stateForTest;
}

function sentActionsForTest(stateForTest) {
  return stateForTest.sent.map(function (m) { return m.action; });
}

function summarizerInputForTest(stateForTest) {
  const completionForTest = stateForTest.completions[0];
  const userForTest = completionForTest && completionForTest.messages.find(function (m) { return m.role === 'user'; });
  return userForTest ? String(userForTest.content) : '';
}

const SHELL_PAGE_REPLY_FOR_TEST = { ok: true, url: PAGE_URL_FOR_TEST, title: 'Docs', content: SHELL_HTML_FOR_TEST, isHtml: true, mimeType: 'text/html' };
const TAB_REPLY_FOR_TEST = { ok: true, url: PAGE_URL_FOR_TEST, title: 'Docs', content: TAB_CONTENT_FOR_TEST, isHtml: true, fromTab: true, viaBackgroundTab: true };

test('a page its scripts build, from a web_search result, is read in a background tab and summarized once', async () => {
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST, prompt: 'How is it enabled?' }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  const tabAsk = state.sent.find(function (m) { return m.action === 'agentWebFetchViaTab'; });
  assert.ok(tabAsk, 'the worker was asked for a tab: ' + sentActionsForTest(state).join(', '));
  assert.strictEqual(tabAsk.url, PAGE_URL_FOR_TEST);
  assert.strictEqual(tabAsk.nearTabId, 41, 'the tab opens next to the run\'s tab');
  assert.strictEqual(tabAsk.enoughTextChars, 200);
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.via, 'background_tab');
  assert.ok(result.content.includes('STUB SUMMARY'));
  assert.strictEqual(state.completions.length, 1, 'the summarizer ran once, on the page the tab read');
  const input = summarizerInputForTest(state);
  assert.ok(input.includes('Pay Later messaging needs a PayPal Checkout integration'), 'the summarizer got the tab\'s text');
  assert.strictEqual(input.split('Note: The following content').length, 2, 'the tab text goes over as the live flattener wrote it, its header once');
});

test('a page read in a tab keeps its collapsed answers and buttons, and its links are made absolute', async () => {
  const faqContent = TAB_CONTENT_FOR_TEST.replace(/<main>[\s\S]*$/, '<header><a href="/home">Home</a></header><main><h1>FAQ</h1>'
    + '<div><button>How do I know if I am eligible?</button><div hidden=""><p>' + ARTICLE_TEXT_FOR_TEST + '</p></div></div>'
    + '<a href="/pay-later/overview?country=US&amp;tab=eligibility">Pay Later overview</a><a href="#top">Top</a></main>');
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: Object.assign({}, TAB_REPLY_FOR_TEST, { content: faqContent }) });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  const input = summarizerInputForTest(state);
  assert.ok(input.includes('<button>How do I know if I am eligible?</button><div hidden=""><p>Pay Later messaging needs'), 'the question and its collapsed answer');
  assert.ok(input.includes('href="https://docs.example.com/pay-later/overview?country=US&amp;tab=eligibility"'), 'a path is resolved against the page\'s URL');
  assert.ok(input.includes('href="https://docs.example.com/home"'));
  assert.ok(input.includes('href="#top"'), 'an anchor stays as written');
});

test('the same page from a URL the user typed is read in a tab too', async () => {
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest([{ role: 'user', content: 'Read ' + PAGE_URL_FOR_TEST }]));
  assert.ok(sentActionsForTest(state).includes('agentWebFetchViaTab'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.via, 'background_tab');
});

test('a thin page from a link in page text is not loaded, and comes back as not read with a way to open it', async () => {
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromPageTextForTest(PAGE_URL_FOR_TEST)));
  assert.ok(!sentActionsForTest(state).includes('agentWebFetchViaTab'), 'no tab for a link a page could have planted');
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /gave only \d+ characters of text without its scripts run, so it was not read/);
  assert.match(result.error, /create_tab \(active: false\).*read_tab.*close_tab/);
  assert.ok(result.page_text.startsWith('[EXTERNAL CONTENT'), 'the little text there was still comes back, marked as page data');
  assert.strictEqual(state.completions.length, 0, 'the summarizer is not paid to say the page is empty');
});

test('a page still thin in the tab is reported as not read, saying the tab was tried', async () => {
  const thinTabReply = Object.assign({}, TAB_REPLY_FOR_TEST, { content: TAB_CONTENT_FOR_TEST.replace(/<main>[\s\S]*$/, '<main><p>Sign in to continue.</p></main>') });
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: thinTabReply });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /even loaded in a background tab with its scripts run/);
  assert.ok(result.page_text.includes('Sign in to continue.'));
  assert.strictEqual(state.completions.length, 0);
});

test('a tab that fails leaves the thin page reported as not read, with the reason', async () => {
  const state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST, agentWebFetchViaTab: { ok: false, error: 'In the tab the page went to accounts.example.com instead, often a sign-in page, so it was not read.' } });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.ok(sentActionsForTest(state).includes('agentWebFetchViaTab'));
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /without its scripts run.*Loading it in a background tab failed: In the tab the page went to accounts\.example\.com/);
});

test('a 403 from a search result is read in a tab', async () => {
  const state = installStubsForTest({ agentWebFetch: { ok: false, status: 403, error: 'HTTP error: 403 Forbidden' }, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.ok(sentActionsForTest(state).includes('agentWebFetchViaTab'));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.via, 'background_tab');
});

test('a 403 from a link in page text keeps its error and says how to open the page', async () => {
  const state = installStubsForTest({ agentWebFetch: { ok: false, status: 403, error: 'HTTP error: 403 Forbidden' }, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromPageTextForTest(PAGE_URL_FOR_TEST)));
  assert.ok(!sentActionsForTest(state).includes('agentWebFetchViaTab'));
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /^HTTP error: 403 Forbidden It was not loaded in a background tab/);
});

test('a 404, a POST and a full page never ask for a tab', async () => {
  let state = installStubsForTest({ agentWebFetch: { ok: false, status: 404, error: 'HTTP error: 404 Not Found' } });
  let result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.deepStrictEqual(sentActionsForTest(state), ['agentWebFetch']);
  assert.strictEqual(result.error, 'HTTP error: 404 Not Found', 'a 404 comes back unchanged');

  state = installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST });
  result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST, method: 'POST', body: '{}' }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.deepStrictEqual(sentActionsForTest(state), ['agentWebFetch']);
  assert.strictEqual(result.ok, true, 'a short answer to a POST is an answer');

  state = installStubsForTest({ agentWebFetch: Object.assign({}, SHELL_PAGE_REPLY_FOR_TEST, { content: FULL_HTML_FOR_TEST }) });
  result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.deepStrictEqual(sentActionsForTest(state), ['agentWebFetch']);
  assert.strictEqual(result.ok, true);
  assert.ok(!('via' in result));
  assert.strictEqual(state.completions.length, 1);
});

test('a thin page read from the tab it is open in is not loaded again', async () => {
  const openTabReply = { ok: true, url: PAGE_URL_FOR_TEST, title: 'Docs', content: TAB_CONTENT_FOR_TEST.replace(/<main>[\s\S]*$/, '<main></main>'), isHtml: true, fromTab: true };
  const state = installStubsForTest({ agentWebFetch: openTabReply, agentWebFetchViaTab: TAB_REPLY_FOR_TEST });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
  assert.deepStrictEqual(sentActionsForTest(state), ['agentWebFetch']);
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /read from the tab it is open in/);
});

test('a fetch that used most of the round skips the tab and says to fetch again', async () => {
  const realNowForTest = Date.now;
  let shiftForTest = 0;
  Date.now = function () { return realNowForTest() + shiftForTest; };
  try {
    const state = installStubsForTest({
      agentWebFetch: function () { shiftForTest = 40000; return SHELL_PAGE_REPLY_FOR_TEST; },
      agentWebFetchViaTab: TAB_REPLY_FOR_TEST
    });
    const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST)));
    assert.ok(!sentActionsForTest(state).includes('agentWebFetchViaTab'));
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /no time left in this round of tools.*Call web_fetch on it again/);
  } finally {
    Date.now = realNowForTest;
  }
});

test('a stop while the tab loads cancels the call and tells the worker to stop that tab', async () => {
  const controller = new AbortController();
  const state = installStubsForTest({
    agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST,
    agentWebFetchViaTab: function () { setTimeout(function () { controller.abort(); }, 5); return null; },
    cancelAgentToolRequest: { ok: true }
  });
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(fromSearchForTest(PAGE_URL_FOR_TEST), { signal: controller.signal }));
  assert.strictEqual(result.cancelled, true);
  const tabAsk = state.sent.find(function (m) { return m.action === 'agentWebFetchViaTab'; });
  const stop = state.sent.find(function (m) { return m.action === 'cancelAgentToolRequest'; });
  assert.ok(tabAsk && stop && stop.agentToolRequestId === tabAsk.agentToolRequestId, 'the stop names the tab request');
});

test('a page that was not read does not count toward Deep research\'s page reads', async () => {
  installStubsForTest({ agentWebFetch: SHELL_PAGE_REPLY_FOR_TEST });
  const messages = fromPageTextForTest(PAGE_URL_FOR_TEST);
  const result = await agentNsForTest.executeTool('web_fetch', { url: PAGE_URL_FOR_TEST }, contextForTest(messages));
  messages.push({ role: 'assistant', content: '', tool_calls: [{ id: 'f1', type: 'function', function: { name: 'web_fetch', arguments: JSON.stringify({ url: PAGE_URL_FOR_TEST }) } }] });
  messages.push({ role: 'tool', tool_call_id: 'f1', content: JSON.stringify(result) });
  assert.strictEqual(researchMode.progress(messages).pageReads, 0);
});

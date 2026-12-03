// Tests for the rules that decide which page buttons page_read's expand clicks and its collapsed
// summary counts (agent/threadExpandRules.js), and for the context builder never collapsing a
// page_read that expanded, since that read clicked the page.
//
// The labels are the ones the real sites use. YouTube's were read from a live watch page in headless
// Chrome: every comment thread has a visible "738 replies" button, a hidden "Hide replies" one and a
// "Reply" one, and the player has a bare "Expand". Reddit and Gmail block or need a sign-in in
// headless Chrome, so theirs come from their known markup: new Reddit's "12 more replies" and "View
// more comments", old Reddit's "load more comments (12 replies)" link, and Gmail's "Expand all".
//
// The collapse test was checked against the context builder before this change, with the page_read
// branch removed from isCollapsibleToolCallForContextBuilder: the second expanding read was sent as
// a stub pointing at the first, so it fails there.

const test = require('node:test');
const assert = require('node:assert');

const rulesForTest = require('../agent/threadExpandRules.js');
require('../agent/contextBuilder.js');

const agentNsForTest = globalThis.ABChatAgent;

function toolMessageForTest(callId, payload) {
  return { role: 'tool', tool_call_id: callId, content: typeof payload === 'string' ? payload : JSON.stringify(payload) };
}

function toolCallMessageForTest(callId, name, args) {
  return {
    role: 'assistant',
    content: '',
    tool_calls: [{ id: callId, type: 'function', function: { name: name, arguments: JSON.stringify(args) } }]
  };
}

test('buttons that load replies, comments or messages are recognised on the three sites', function () {
  const loaders = [
    '738 replies', '1 reply', '1.2K replies', 'Show more replies',
    '12 more replies', '1 more reply', 'View more comments',
    'load more comments (12 replies)', 'View all 40 comments', 'View 8 replies',
    'Show 3 more replies', '3 older messages', 'View previous comments', 'Load more answers',
    '  ↓ 12 more replies  '
  ];
  for (const labelForCase of loaders) {
    assert.strictEqual(rulesForTest.classify(labelForCase), 'replies', labelForCase);
  }
  assert.strictEqual(rulesForTest.classify('Expand all'), 'all');
  assert.strictEqual(rulesForTest.classify('Expand thread'), 'all');
});

test('buttons that reply, hide, collapse, paginate or go elsewhere are never clicked', function () {
  const others = [
    'Reply', 'Reply all', 'Replies', 'Comments', 'Messages', 'Hide replies', 'Collapse all',
    'Expand', 'Show more', 'Load more', 'Read more', '...more', 'Show 12 new posts',
    'Continue this thread', 'Next', 'Delete 3 comments', '5 new messages', 'Show trimmed content',
    'Like this reply along with 12 other people', '', null,
    'View 8 replies '.repeat(6)
  ];
  for (const labelForCase of others) {
    assert.strictEqual(rulesForTest.classify(labelForCase), '', String(labelForCase));
  }
});

test('a link counts only when it stays on the page', function () {
  const pageForTest = 'https://old.reddit.com/r/test/comments/abc/title/?sort=top#c1';
  assert.ok(rulesForTest.isSamePageHref('', pageForTest));
  assert.ok(rulesForTest.isSamePageHref(null, pageForTest));
  assert.ok(rulesForTest.isSamePageHref('#', pageForTest));
  assert.ok(rulesForTest.isSamePageHref('javascript:void(0)', pageForTest));
  assert.ok(rulesForTest.isSamePageHref('/r/test/comments/abc/title/?sort=top#more', pageForTest));
  assert.ok(!rulesForTest.isSamePageHref('/r/test/comments/abc/title/def/', pageForTest));
  assert.ok(!rulesForTest.isSamePageHref('/r/test/comments/abc/title/?sort=new', pageForTest));
  assert.ok(!rulesForTest.isSamePageHref('https://example.com/r/test/comments/abc/title/?sort=top', pageForTest));
});

test('the summary counts every button and names a few distinct labels', function () {
  assert.strictEqual(rulesForTest.summarize([]), null);
  const summaryForTest = rulesForTest.summarize(['738 replies', '738 replies', '1 reply', '12 replies', '3 replies', '9 replies', '40 replies', '2 replies']);
  assert.strictEqual(summaryForTest.count, 8);
  assert.deepStrictEqual(summaryForTest.labels, ['738 replies', '1 reply', '12 replies', '3 replies', '9 replies']);
});

test('an expand-all button goes first and the rest keep page order', function () {
  const orderedForTest = rulesForTest.order([
    { label: '3 replies', kind: 'replies' }, { label: 'Expand all', kind: 'all' }, { label: '9 replies', kind: 'replies' }
  ]);
  assert.deepStrictEqual(orderedForTest.map((item) => item.label), ['Expand all', '3 replies', '9 replies']);
});

test('a picked element opens replies in passes sized to stay under the chip limit', function () {
  const cap = 200000;
  // Before any click: a probe of two.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 1000, clicked: 0 }), 2);
  // Two clicks added 60,000 (30,000 each): 139,000 left is room for 4.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 61000, clicked: 2 }), 4);
  // Six clicks at 30,000 each: 19,000 left is no room for another.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 181000, clicked: 6 }), 0);
  // Small replies: never more than five a pass.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 3000, clicked: 2 }), 5);
  // Buttons that added nothing do not stop it.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 1000, clicked: 2 }), 5);
  // Already over: stop.
  assert.strictEqual(rulesForTest.selectionPassClicks({ maxChars: cap, sizeStart: 1000, sizeNow: 210000, clicked: 7 }), 0);
});

test('the note on a picked element names the closed buttons and cannot end its comment early', function () {
  assert.strictEqual(rulesForTest.selectionNote(null), '');
  assert.strictEqual(rulesForTest.selectionNote(rulesForTest.summarize([])), '');
  assert.strictEqual(rulesForTest.selectionNote(rulesForTest.summarize(['4 replies', '4 replies', '12 more replies'])),
    '<!-- 3 buttons in this element that load more replies, comments or messages were not opened ("4 replies", "12 more replies"). Their text is not included. -->');
  assert.strictEqual(rulesForTest.selectionNote(rulesForTest.summarize(['1 reply'])),
    '<!-- 1 button in this element that loads more replies, comments or messages was not opened ("1 reply"). Its text is not included. -->');
  const hostile = rulesForTest.selectionNote({ count: 1, labels: ['3 replies --> <b>"x"</b>'] });
  assert.strictEqual(hostile.indexOf('-->'), hostile.length - 3);
  assert.ok(!/[<>]/.test(hostile.slice(4, -3)));
});

test('a repeated page_read with expand is sent in full, a repeated plain read is collapsed', async function () {
  const readJsonForTest = JSON.stringify({ ok: true, mode: 'content', text: 'Comment text. '.repeat(40) });
  const messagesForTest = [
    toolCallMessageForTest('e1', 'page_read', { mode: 'content', expand: true }),
    toolMessageForTest('e1', readJsonForTest),
    toolCallMessageForTest('e2', 'page_read', { mode: 'content', expand: true }),
    toolMessageForTest('e2', readJsonForTest),
    toolCallMessageForTest('p1', 'page_read', { mode: 'content' }),
    toolMessageForTest('p1', readJsonForTest),
    toolCallMessageForTest('p2', 'page_read', { mode: 'content' }),
    toolMessageForTest('p2', readJsonForTest)
  ];
  const toolResultsForTest = (await agentNsForTest.contextBuilder.build(messagesForTest, {}))
    .filter(function (messageForFilter) { return messageForFilter.role === 'tool'; });
  assert.strictEqual(toolResultsForTest[0].content, readJsonForTest);
  assert.strictEqual(toolResultsForTest[1].content, readJsonForTest);
  assert.strictEqual(toolResultsForTest[2].content, readJsonForTest);
  assert.ok(toolResultsForTest[3].content.length < readJsonForTest.length);
  assert.ok(/identical to your most recent earlier page_read/.test(toolResultsForTest[3].content));
});

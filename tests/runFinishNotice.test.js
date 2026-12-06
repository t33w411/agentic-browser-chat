// Tests for the run-finish notification rules (shared/runFinishNotice.js): which endings notify,
// when the user counts as watching the chat, what the notification says, the notification id, the
// badge text, and the unseen map. The last test checks that the service worker loads the module,
// since a worker that does not has no rules and shows nothing, with no error.
//
// This is a new feature, so there is no earlier behaviour to check the tests against. Instead, each
// of the eight checks in isWatching was deleted in turn from a copy of the module, and the watching
// tests fail for every one. The null check first passed that way, since Number(null) never equals
// chat 7, which is why the chat id 0 case is there.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const rules = require('../shared/runFinishNotice.js');

// A view where the user is looking at chat 7: Chrome in front, panel open on Chats, chat 7 shown.
function watchingViewOfChat7() {
  return {
    chromeFocused: true,
    panelOpen: true,
    activeTabCanShowPanel: true,
    panelTab: 'chats',
    activeChatId: 7,
    mode: 'reduced',
    paneChats: 'detail'
  };
}

test('a stop the user pressed never notifies, whatever else is set', () => {
  assert.strictEqual(rules.outcomeOf({ stopReason: 'user' }), '');
  assert.strictEqual(rules.outcomeOf({ stopReason: 'user', failed: true }), '');
  assert.strictEqual(rules.outcomeOf({ stopReason: 'user', awaitingUser: true }), '');
});

test('each other ending maps to its outcome', () => {
  assert.strictEqual(rules.outcomeOf({}), 'finished');
  assert.strictEqual(rules.outcomeOf(null), 'finished');
  assert.strictEqual(rules.outcomeOf({ awaitingUser: true }), 'waiting');
  assert.strictEqual(rules.outcomeOf({ stopReason: 'iteration-limit' }), 'stopped');
  assert.strictEqual(rules.outcomeOf({ stopReason: 'total' }), 'stopped');
  assert.strictEqual(rules.outcomeOf({ failed: true }), 'failed');
  // An error is the more useful thing to report than the limit a failing run also hit.
  assert.strictEqual(rules.outcomeOf({ failed: true, stopReason: 'stream' }), 'failed');
});

test('watching needs every condition', () => {
  assert.strictEqual(rules.isWatching(watchingViewOfChat7(), 7), true);
  assert.strictEqual(rules.isWatching(watchingViewOfChat7(), '7'), true);

  const cases = [
    ['another app in front', { chromeFocused: false }],
    ['panel closed', { panelOpen: false }],
    ['active tab cannot show the panel', { activeTabCanShowPanel: false }],
    ['panel on Notes', { panelTab: 'notes' }],
    ['panel on Settings', { panelTab: 'settings' }],
    ['another chat shown', { activeChatId: 8 }],
    ['no chat shown', { activeChatId: null }],
    ['reduced mode on the chat list', { paneChats: 'list' }]
  ];
  cases.forEach(([label, override]) => {
    const view = Object.assign(watchingViewOfChat7(), override);
    assert.strictEqual(rules.isWatching(view, 7), false, label);
  });
  // Number(null) is 0, so without its own check a missing chat would match a chat id of 0.
  assert.strictEqual(rules.isWatching(Object.assign(watchingViewOfChat7(), { activeChatId: null }), 0), false);
});

test('a run that ended on a guide step is watched from the step\'s tab, panel or not', () => {
  // Guide me keeps the panel closed while a step shows, so the closed panel must not count.
  const onStepTab = { chromeFocused: true, panelOpen: false, activeTabCanShowPanel: true, activeTabId: 31, activeChatId: null };
  assert.strictEqual(rules.isWatching(onStepTab, 7, 31), true);
  assert.strictEqual(rules.isWatching(onStepTab, 7, 32), false, 'another tab in front');
  assert.strictEqual(rules.isWatching(onStepTab, 7), false, 'not a guide step');
  assert.strictEqual(rules.isWatching(Object.assign({}, onStepTab, { chromeFocused: false }), 7, 31), false, 'another app in front');
  // The chat itself still counts.
  assert.strictEqual(rules.isWatching(watchingViewOfChat7(), 7, 99), true);
});

test('expanded mode shows the messages beside the list', () => {
  const view = Object.assign(watchingViewOfChat7(), { mode: 'expanded', paneChats: 'list' });
  assert.strictEqual(rules.isWatching(view, 7), true);
});

test('a field never stored falls back to the panel default', () => {
  const view = watchingViewOfChat7();
  delete view.panelTab;
  delete view.paneChats;
  delete view.mode;
  assert.strictEqual(rules.isWatching(view, 7), true);
});

test('a view the worker could not read counts as not watching', () => {
  assert.strictEqual(rules.isWatching(null, 7), false);
  assert.strictEqual(rules.isWatching({}, 7), false);
});

test('the notification carries the chat title and the outcome, never the reply', () => {
  assert.deepStrictEqual(
    rules.buildNotice({ outcome: 'finished', chatTitle: 'Book a flight' }),
    { title: 'Book a flight', message: 'Finished. Click to see the reply.' }
  );
  assert.strictEqual(rules.buildNotice({ outcome: 'waiting', chatTitle: 'x' }).message, 'Waiting for your answer.');
  assert.strictEqual(rules.buildNotice({ outcome: 'waiting', chatTitle: 'x', guideStep: true }).message, 'A step is waiting for you on the page.');
  assert.strictEqual(rules.buildNotice({ outcome: 'finished', chatTitle: '   ' }).title, 'New chat');
  assert.strictEqual(rules.buildNotice({ outcome: 'finished' }).title, 'New chat');
});

test('a long title or error is cut to one line', () => {
  const longTitle = 'word '.repeat(40);
  const notice = rules.buildNotice({ outcome: 'failed', chatTitle: longTitle, errorText: 'line one\nline two ' + 'x'.repeat(300) });
  assert.ok(notice.title.length <= 80, 'title length ' + notice.title.length);
  assert.ok(notice.title.endsWith('...'));
  assert.ok(notice.message.startsWith('Failed: line one line two '));
  assert.ok(notice.message.length <= 'Failed: '.length + 120);
  assert.strictEqual(rules.buildNotice({ outcome: 'failed', errorText: '' }).message, 'Failed.');
});

test('each stop reason gets its own short line', () => {
  const line = (stopReason, extra) => rules.buildNotice(Object.assign({ outcome: 'stopped', stopReason }, extra)).message;
  assert.strictEqual(line('total', { timeoutMs: 600000 }), 'Stopped: hit the 10-minute time limit.');
  assert.strictEqual(line('total'), 'Stopped: hit the time limit.');
  assert.strictEqual(line('stream'), 'Stopped: the model stopped responding.');
  assert.strictEqual(line('tool'), 'Stopped: a tool took too long.');
  assert.strictEqual(line('iteration-limit', { stopLimit: 60 }), 'Stopped: reached the 60-step limit.');
  assert.strictEqual(line('tool-call-limit', { stopLimit: 80 }), 'Stopped: reached the 80-tool limit.');
  assert.strictEqual(line('no-progress', { stopLimit: 20 }), 'Stopped: recent steps were not making progress.');
  assert.strictEqual(line('repeated-tools'), 'Stopped: it kept repeating the same steps.');
  assert.strictEqual(line('cancelled'), 'Stopped before finishing.');
});

test('the notification id round-trips and rejects other ids', () => {
  assert.strictEqual(rules.noticeId(42), 'abchat-run-42');
  assert.strictEqual(rules.chatIdFromNoticeId('abchat-run-42'), 42);
  assert.strictEqual(rules.chatIdFromNoticeId('abchat-reminder-42'), null);
  assert.strictEqual(rules.chatIdFromNoticeId('abchat-run-'), null);
  assert.strictEqual(rules.chatIdFromNoticeId('abchat-run-4x'), null);
  assert.strictEqual(rules.chatIdFromNoticeId(undefined), null);
});

test('badge text is empty at zero and capped at 99+', () => {
  assert.strictEqual(rules.badgeText(0), '');
  assert.strictEqual(rules.badgeText(-1), '');
  assert.strictEqual(rules.badgeText(3), '3');
  assert.strictEqual(rules.badgeText(99), '99');
  assert.strictEqual(rules.badgeText(100), '99+');
});

test('the unseen map replaces a chat entry and drops the oldest past the cap', () => {
  let map = rules.addUnseen({}, 5, { tabId: 11, stepTabId: 40, at: 100 });
  map = rules.addUnseen(map, 5, { tabId: 12, at: 200 });
  assert.deepStrictEqual(map, { 5: { tabId: 12, stepTabId: null, at: 200 } });
  assert.deepStrictEqual(rules.addUnseen({}, 6, { tabId: 1, stepTabId: 40, at: 1 }), { 6: { tabId: 1, stepTabId: 40, at: 1 } });

  let full = {};
  for (let i = 1; i <= rules.maxUnseenChats; i++) full = rules.addUnseen(full, i, { tabId: null, at: i });
  const over = rules.addUnseen(full, 999, { tabId: 1, at: 10000 });
  assert.strictEqual(Object.keys(over).length, rules.maxUnseenChats);
  assert.ok(!Object.prototype.hasOwnProperty.call(over, '1'), 'oldest entry dropped');
  assert.ok(Object.prototype.hasOwnProperty.call(over, '999'));
});

test('removing reports no change when nothing matched', () => {
  const map = { 5: { tabId: 1, at: 1 }, 6: { tabId: 2, at: 2 } };
  assert.strictEqual(rules.removeUnseen(map, [9]), null);
  assert.deepStrictEqual(rules.removeUnseen(map, ['5']), { 6: { tabId: 2, at: 2 } });
  assert.deepStrictEqual(rules.removeUnseen(map, 6), { 5: { tabId: 1, at: 1 } });
  assert.deepStrictEqual(map, { 5: { tabId: 1, at: 1 }, 6: { tabId: 2, at: 2 } }, 'input untouched');
});

test('the service worker loads the module', () => {
  const workerSource = fs.readFileSync(path.join(REPO_ROOT, 'background/service-worker.js'), 'utf8');
  const importBlock = workerSource.slice(0, workerSource.indexOf(');'));
  assert.ok(importBlock.includes('"../shared/runFinishNotice.js"'), 'missing from importScripts');
});

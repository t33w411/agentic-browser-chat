// page_save in agent/toolExec.js: the agent saves a section of the page, or all of it, as a clip or a
// note. The tab copies (context.copyPage, which sends a macro copy step's __macro_copy__) and the
// loop saves, so the saved text is the page's own, never text the model typed, and the change
// is not taken for the acting tab's own echo. The result carries no page text.
//
// Checked against agent/toolExec.js before this change: every test fails there, since page_save was
// not a tool and executeTool answered it as unknown.

const test = require('node:test');
const assert = require('node:assert');

require('../agent/tools.js');
require('../agent/toolExec.js');

const agentNsForTest = globalThis.ABChatAgent;
const MARKDOWN_FOR_TEST = '## Transcript\n\n0:00 Hello and welcome.\n0:05 UNIQUE-PAGE-TEXT-MARKER today we look at clips.';

function installRepoForTest(options) {
  const calls = { createClip: [], createNote: [] };
  globalThis.ABChatShared = globalThis.ABChatShared || {};
  globalThis.ABChatShared.panelDataRepo = {
    createClip: async function (input) {
      calls.createClip.push(input);
      return { clip: { id: 31, title: input.title }, duplicate: !!(options && options.duplicate) };
    },
    createNote: async function (input) {
      calls.createNote.push(input);
      return Object.assign({ id: 32 }, input);
    }
  };
  return calls;
}

function copyPageForTest(reply, seen) {
  return async function (args) {
    seen.push(args);
    return typeof reply === 'function' ? reply(args) : reply;
  };
}

const COPIED_FOR_TEST = {
  ok: true,
  markdown: MARKDOWN_FOR_TEST,
  chars: MARKDOWN_FOR_TEST.length,
  truncated: false,
  scrolled: true,
  scrollCapped: false,
  title: 'A talk - Video',
  url: 'https://video.example/watch?v=1'
};

test('a clip is saved from the copy exactly, and the result holds no page text', async function () {
  const calls = installRepoForTest();
  const seen = [];
  const result = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: '  Transcript:   A talk ', section: ' Transcript ' }, { copyPage: copyPageForTest(COPIED_FOR_TEST, seen) });
  assert.deepStrictEqual(seen, [{ from: 'Transcript', timeoutMs: 3000 }]);
  assert.strictEqual(calls.createClip.length, 1);
  assert.strictEqual(calls.createNote.length, 0);
  const input = calls.createClip[0];
  assert.strictEqual(input.payloadText, MARKDOWN_FOR_TEST);
  assert.strictEqual(input.title, 'Transcript: A talk');
  assert.strictEqual(input.mimeType, 'text/markdown');
  assert.strictEqual(input.sourceSelector, 'Transcript');
  assert.strictEqual(input.clipKind, 'page', 'a section keeps the element kind');
  assert.strictEqual(input.sourceUrl, 'https://video.example/watch?v=1');
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.saved_as, 'clip');
  assert.strictEqual(result.id, 31);
  assert.strictEqual(result.chars, MARKDOWN_FOR_TEST.length);
  assert.deepStrictEqual(result.page, { title: 'A talk - Video', url: 'https://video.example/watch?v=1' });
  assert.strictEqual(result.scrolled, true);
  assert.ok(JSON.stringify(result).indexOf('UNIQUE-PAGE-TEXT-MARKER') === -1, 'page text never goes back to the model');
});

test('a note holds the copy as its text, and a blank section saves the whole page', async function () {
  const calls = installRepoForTest();
  const seen = [];
  const result = await agentNsForTest.executeTool('page_save', { save_as: 'note', title: 'Talk', section: '   ' }, { copyPage: copyPageForTest(COPIED_FOR_TEST, seen) });
  assert.strictEqual(seen[0].from, '', 'blank means the whole page, never a heading named ""');
  assert.strictEqual(calls.createNote.length, 1);
  assert.strictEqual(calls.createNote[0].body, MARKDOWN_FOR_TEST);
  assert.strictEqual(calls.createNote[0].noteType, 'user');
  assert.strictEqual(result.saved_as, 'note');
  assert.strictEqual(result.id, 32);
});

test('a missing, doubled or empty section saves nothing and says why', async function () {
  const calls = installRepoForTest();
  const notFound = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T', section: 'Transcrpt' }, { copyPage: copyPageForTest({ ok: false, not_found: true, similar: ['Transcript'] }, []) });
  assert.strictEqual(notFound.ok, false);
  assert.match(notFound.error, /No heading named "Transcrpt"/);
  assert.match(notFound.error, /"Transcript"/);
  const doubled = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T', section: 'Replies' }, { copyPage: copyPageForTest({ ok: false, ambiguous: true, count: 3 }, []) });
  assert.match(doubled.error, /3 headings named "Replies"/);
  const empty = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T' }, { copyPage: copyPageForTest({ ok: false, empty: true }, []) });
  assert.match(empty.error, /no text to save/);
  assert.strictEqual(calls.createClip.length + calls.createNote.length, 0);
});

test('a stop that lands while the copy is out saves nothing', async function () {
  const calls = installRepoForTest();
  const controller = new AbortController();
  const result = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T' }, {
    signal: controller.signal,
    copyPage: async function () { controller.abort(); return COPIED_FOR_TEST; }
  });
  assert.strictEqual(result.cancelled, true);
  assert.strictEqual(calls.createClip.length, 0);
});

test('bad arguments are refused before the page is copied', async function () {
  installRepoForTest();
  const seen = [];
  const copyPage = copyPageForTest(COPIED_FOR_TEST, seen);
  assert.match((await agentNsForTest.executeTool('page_save', { save_as: 'file', title: 'T' }, { copyPage: copyPage })).error, /save_as must be/);
  assert.match((await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: '  ' }, { copyPage: copyPage })).error, /title is required/);
  assert.match((await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T', section: 'x'.repeat(121) }, { copyPage: copyPage })).error, /120 characters or fewer/);
  assert.strictEqual(seen.length, 0);
  assert.match((await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T' }, {})).error, /runs in the agent loop/);
});

// Checked against the code before the whole-page kind: it saved every clip as 'page', which the
// Clips list labels "page element", and this test failed on that.
test('a whole page is saved with its own kind, so the Clips list does not call it an element', async function () {
  const calls = installRepoForTest();
  await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'A talk' }, { copyPage: copyPageForTest(COPIED_FOR_TEST, []) });
  assert.strictEqual(calls.createClip[0].clipKind, 'whole-page');
  assert.strictEqual(calls.createClip[0].sourceSelector, '');
});

test('a clip already saved is reported as a duplicate', async function () {
  installRepoForTest({ duplicate: true });
  const result = await agentNsForTest.executeTool('page_save', { save_as: 'clip', title: 'T' }, { copyPage: copyPageForTest(COPIED_FOR_TEST, []) });
  assert.strictEqual(result.duplicate, true);
  assert.match(result.notice, /already saved as clip 31/);
});

test('the tool is defined with the arguments it reads', function () {
  const def = agentNsForTest.toolDefs.find(function (entry) { return entry && entry.function && entry.function.name === 'page_save'; });
  assert.ok(def, 'page_save is in the tool list');
  assert.deepStrictEqual(def.function.parameters.required, ['save_as', 'title']);
  assert.deepStrictEqual(def.function.parameters.properties.save_as.enum, ['clip', 'note']);
  assert.ok(agentNsForTest.buildToolDefs().some(function (entry) { return entry.function.name === 'page_save'; }), 'and in what a request sends');
});

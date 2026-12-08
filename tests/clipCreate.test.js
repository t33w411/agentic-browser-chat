// createClip in background/panelDataRepoImpl.js makes every clip: the panel's capture surfaces, the
// agent's page_save and a macro's Save clip step. It stores the payload as a blob and an excerpt in
// the row, and skips a capture it already holds, so a macro run again on an unchanged page adds
// nothing. Before it, the duplicate check lived in the panel and scanned that tab's notes in memory,
// which the agent loop and the macro runner do not have.
//
// Checked against the repo before this change: every test fails there, since createClip did not
// exist (the panel wrote the blob and called createNote itself).

const test = require('node:test');
const assert = require('node:assert');

require('../background/panelDataRepoImpl.js');
const repoForTest = globalThis.ABChatShared.panelDataRepo;

// A Dexie stand-in with the calls createClip makes: notes.where().equals().filter().toArray(),
// notes.add/get, attachmentBlobs.add, and a transaction that runs its callback.
function installDbForTest() {
  const notes = new Map();
  const blobs = new Map();
  let nextNoteId = 1;
  let nextBlobId = 100;
  globalThis.ABChatShared.db = {
    notes: {
      add: async function (row) { const id = nextNoteId++; notes.set(id, Object.assign({}, row, { id: id })); return id; },
      get: async function (id) { return notes.get(id); },
      where: function (field) {
        return {
          equals: function (value) {
            const tests = [function (row) { return row[field] === value; }];
            const collection = {
              filter: function (fn) { tests.push(fn); return collection; },
              toArray: async function () {
                return Array.from(notes.values()).filter(function (row) { return tests.every(function (t) { return t(row); }); });
              }
            };
            return collection;
          }
        };
      }
    },
    attachmentBlobs: {
      add: async function (row) { const id = nextBlobId++; blobs.set(id, Object.assign({}, row, { id: id })); return id; }
    },
    transaction: async function () { return arguments[arguments.length - 1](); }
  };
  return { notes: notes, blobs: blobs };
}

const TRANSCRIPT_FOR_TEST = '## Transcript\n\n' + Array.from({ length: 60 }, function (_, i) { return '[0:' + i + '] line ' + i + ' of the talk'; }).join('\n');

function pageClipForTest(overrides) {
  return Object.assign({
    title: 'Transcript: A talk',
    payloadText: TRANSCRIPT_FOR_TEST,
    mimeType: 'text/markdown',
    clipKind: 'page',
    sourceUrl: 'https://video.example/watch?v=1',
    sourceTitle: 'A talk - Video',
    sourceSelector: 'Transcript'
  }, overrides || {});
}

test('a text capture is stored as a blob, with a short excerpt in the row', async function () {
  const store = installDbForTest();
  const created = await repoForTest.createClip(pageClipForTest());
  assert.strictEqual(created.duplicate, false);
  const clip = created.clip;
  assert.strictEqual(clip.noteType, 'clip');
  assert.strictEqual(clip.title, 'Transcript: A talk');
  assert.strictEqual(clip.clipPayloadSize, TRANSCRIPT_FOR_TEST.length);
  assert.ok(clip.body.length <= 500 && clip.body.endsWith('...'), 'the row holds an excerpt, not the payload');
  assert.strictEqual(clip.sourceSelector, 'Transcript');
  assert.ok(clip.capturedAt, 'capturedAt starts the retention window');
  assert.strictEqual(clip.attachments.length, 1);
  const blob = store.blobs.get(clip.attachments[0].refId);
  assert.strictEqual(blob.textContent, TRANSCRIPT_FOR_TEST, 'the payload is kept exactly');
  assert.strictEqual(blob.kind, 'clip');
  assert.strictEqual(blob.mimeType, 'text/markdown');
  assert.strictEqual(clip.attachments[0].name, 'clip-page.md');
});

test('the same capture again adds nothing, and another section is a new clip', async function () {
  const store = installDbForTest();
  const first = await repoForTest.createClip(pageClipForTest());
  const again = await repoForTest.createClip(pageClipForTest({ title: 'A second title' }));
  assert.strictEqual(again.duplicate, true);
  assert.strictEqual(again.clip.id, first.clip.id);
  assert.strictEqual(store.notes.size, 1);
  assert.strictEqual(store.blobs.size, 1, 'no orphan blob for the duplicate');
  const other = await repoForTest.createClip(pageClipForTest({ sourceSelector: 'Comments' }));
  assert.strictEqual(other.duplicate, false);
  assert.strictEqual(store.notes.size, 2);
  const changed = await repoForTest.createClip(pageClipForTest({ payloadText: TRANSCRIPT_FOR_TEST + '\n[1:00] one more line' }));
  assert.strictEqual(changed.duplicate, false, 'a page whose text changed is saved again');
});

test('a chip\'s existing blob is reused, with the size and excerpt the caller gives', async function () {
  const store = installDbForTest();
  const created = await repoForTest.createClip({
    title: 'screenshot.png',
    blobId: 7,
    payloadSize: 52000,
    excerpt: 'screenshot.png (image/png)',
    payloadName: 'screenshot.png',
    mimeType: 'image/png',
    clipKind: 'screenshot',
    sourceUrl: 'https://example.com/'
  });
  assert.strictEqual(store.blobs.size, 0, 'no copy of the bytes');
  assert.deepStrictEqual(created.clip.attachments, [{ name: 'screenshot.png', refId: 7 }]);
  assert.strictEqual(created.clip.clipPayloadSize, 52000);
  assert.strictEqual(created.clip.body, 'screenshot.png (image/png)');
});

test('blank text with no blob is refused, and a missing title gets one', async function () {
  installDbForTest();
  await assert.rejects(repoForTest.createClip(pageClipForTest({ payloadText: ' \n\t ' })), /nothing to save/);
  const untitled = await repoForTest.createClip(pageClipForTest({ title: '   ' }));
  assert.strictEqual(untitled.clip.title, 'Clip');
});

// Checked against the repo before excerpts kept line breaks: this test fails there, since the
// excerpt was put on one line and the preview could not find the later headings.
test('the excerpt keeps line breaks, with runs of spaces and blank lines cut down', async function () {
  installDbForTest();
  const created = await repoForTest.createClip(pageClipForTest({ payloadText: '## Transcript\r\n\r\n\r\n\r\n### Chapter   1 \n\n0:00 Fill\ta pot.  \n' }));
  assert.strictEqual(created.clip.body, '## Transcript\n\n### Chapter 1\n\n0:00 Fill a pot.');
});

// These two pass against the old repo as well. They guard the duplicate check against the change
// above: a clip saved with a one-line excerpt is still found, and a looser match finds nothing new.
test('a clip saved with a one-line excerpt is still found as the same capture', async function () {
  const store = installDbForTest();
  const oneLine = TRANSCRIPT_FOR_TEST.replace(/\s+/g, ' ').trim();
  await globalThis.ABChatShared.db.notes.add({
    title: 'Old', body: oneLine.slice(0, 497) + '...', noteType: 'clip', sourceUrl: 'https://video.example/watch?v=1',
    sourceSelector: 'Transcript', clipPayloadSize: TRANSCRIPT_FOR_TEST.length, attachments: []
  });
  const again = await repoForTest.createClip(pageClipForTest());
  assert.strictEqual(again.duplicate, true);
  assert.strictEqual(store.notes.size, 1);
});

test('a different text of the same length on the same section is a new clip', async function () {
  const store = installDbForTest();
  await repoForTest.createClip(pageClipForTest());
  const changed = await repoForTest.createClip(pageClipForTest({ payloadText: TRANSCRIPT_FOR_TEST.replace('line 0 of', 'LINE 0 OF') }));
  assert.strictEqual(changed.duplicate, false);
  assert.strictEqual(store.notes.size, 2);
});

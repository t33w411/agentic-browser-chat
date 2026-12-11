// Blob pruning when the stored drafts cannot be read. A blob attached to a message not sent yet, or
// to a note edit not saved yet, is referenced only by a draft in chrome.storage.local. The draft
// read used to resolve {} when it failed, which is also what an empty store returns, so the sweep
// and the targeted delete took every such blob for an orphan and deleted it.
//
// Checked against the code before the fix: the failed-read tests fail there, because the sweep
// deleted blobs 2, 3 and 4 and the targeted delete removed blob 2. The first test passes there too,
// as it should: it pins which blobs count as referenced when the read works.

const test = require('node:test');
const assert = require('node:assert');

require('../background/panelDataRepoImpl.js');
const repoForTest = globalThis.ABChatShared.panelDataRepo;

// Blob 1 is on a sent message's chip, blob 2 on a chip in the unsent new-chat draft, blob 3 on an
// unsaved note edit's attachment, and blob 4 is referenced by nothing.
function installStoreForTest(optionsForStore) {
  const blobIdsForStore = new Set([1, 2, 3, 4]);
  globalThis.ABChatShared.db = {
    messages: { toArray: async function () { return [{ id: 10, chatId: 7, md: 'Here it is', chips: [{ refId: 1 }] }]; } },
    notes: { toArray: async function () { return []; } },
    noteVersions: { toArray: async function () { return []; } },
    chats: { bulkGet: async function (ids) { return ids.map(function (id) { return id === 7 ? { id: 7 } : undefined; }); } },
    attachmentBlobs: {
      toCollection: function () { return { primaryKeys: async function () { return Array.from(blobIdsForStore); } }; },
      bulkDelete: async function (ids) { ids.forEach(function (id) { blobIdsForStore.delete(id); }); },
      delete: async function (id) { blobIdsForStore.delete(id); }
    }
  };
  const storedForStore = {
    'abchat_input_draft_sync:new': { text: 'see attached', chips: [{ refId: 2 }] },
    'abchat_input_draft_sync:7': { text: '', chips: [] },
    'abchat_note_draft_sync:9': { body: 'draft', attachments: [{ refId: 3 }] }
  };
  if (optionsForStore.noStorageApi) {
    delete globalThis.chrome;
  } else {
    globalThis.chrome = {
      runtime: { lastError: undefined },
      storage: {
        local: {
          get: function (keysForGet, callbackForGet) {
            if (optionsForStore.readFails) {
              // Chrome sets lastError only for the duration of the callback, and passes no items.
              globalThis.chrome.runtime.lastError = { message: 'IO error: storage is busy' };
              callbackForGet(undefined);
              globalThis.chrome.runtime.lastError = undefined;
              return;
            }
            callbackForGet(JSON.parse(JSON.stringify(storedForStore)));
          },
          remove: function (keysForRemove, callbackForRemove) { if (callbackForRemove) callbackForRemove(); }
        }
      }
    };
  }
  return blobIdsForStore;
}

test('a prune frees only the blobs nothing references, drafts included', async function () {
  const blobIdsForTest = installStoreForTest({});
  const resultForTest = await repoForTest.pruneOrphanedBlobs([]);
  assert.deepStrictEqual(resultForTest, { deleted: 1, draftsReclaimed: 0, mediaFilesDeleted: 0 });
  assert.deepStrictEqual(Array.from(blobIdsForTest).sort(), [1, 2, 3]);
});

test('a prune whose draft read fails deletes nothing and says why', async function () {
  const blobIdsForTest = installStoreForTest({ readFails: true });
  const resultForTest = await repoForTest.pruneOrphanedBlobs([]);
  assert.strictEqual(resultForTest.deleted, 0);
  assert.strictEqual(resultForTest.skipped, true);
  assert.match(resultForTest.error, /IO error: storage is busy/);
  assert.deepStrictEqual(Array.from(blobIdsForTest).sort(), [1, 2, 3, 4]);
});

test('a prune with no storage API to read deletes nothing', async function () {
  const blobIdsForTest = installStoreForTest({ noStorageApi: true });
  const resultForTest = await repoForTest.pruneOrphanedBlobs([]);
  assert.strictEqual(resultForTest.skipped, true);
  assert.deepStrictEqual(Array.from(blobIdsForTest).sort(), [1, 2, 3, 4]);
});

test('a targeted delete keeps the blob when the draft read fails', async function () {
  let blobIdsForTest = installStoreForTest({ readFails: true });
  assert.deepStrictEqual(await repoForTest.deleteAttachmentBlobIfUnreferenced(2, []), { deleted: false, reason: 'unreadable' });
  assert.ok(blobIdsForTest.has(2));

  blobIdsForTest = installStoreForTest({});
  assert.deepStrictEqual(await repoForTest.deleteAttachmentBlobIfUnreferenced(2, []), { deleted: false, reason: 'referenced' });
  assert.deepStrictEqual(await repoForTest.deleteAttachmentBlobIfUnreferenced(4, []), { deleted: true, reason: '' });
  assert.deepStrictEqual(Array.from(blobIdsForTest).sort(), [1, 2, 3]);
});

// A video the agent made is shown by a `#abchat-mediablob-N` link in a saved message, and a media
// file on its way to a chip or a message is held by a pending mark in chrome.storage.local for an
// hour. Both count as references, a mark an hour old does not, and the prune deletes the file in
// the extension's file storage along with its row.
//
// Checked against copies of panelDataRepoImpl.js: with the media link left out of the reference
// scan, blob 5 is deleted; with pending marks not read, blob 6 is deleted; with every mark counted
// whatever its age, blob 7 is kept.
test('a prune keeps media files a chat card or a fresh pending mark holds, and deletes their files with their rows', async function () {
  const blobIdsForTest = new Set([5, 6, 7]);
  const filesForTest = new Set([5, 6, 7]);
  const removedKeysForTest = [];
  globalThis.ABChatShared.db = {
    messages: { toArray: async function () { return [{ id: 20, chatId: 7, md: '[Short reel.mp4](#abchat-mediablob-5)', displayOnly: true }]; } },
    notes: { toArray: async function () { return []; } },
    noteVersions: { toArray: async function () { return []; } },
    chats: { bulkGet: async function (ids) { return ids.map(function () { return { id: 7 }; }); } },
    attachmentBlobs: {
      toCollection: function () { return { primaryKeys: async function () { return Array.from(blobIdsForTest); } }; },
      where: function () { return { anyOf: function (ids) { return { primaryKeys: async function () { return ids.filter(function (id) { return blobIdsForTest.has(id); }); } }; } }; },
      bulkDelete: async function (ids) { ids.forEach(function (id) { blobIdsForTest.delete(id); }); }
    }
  };
  globalThis.ABChatShared.mediaFiles = {
    isAvailable: function () { return true; },
    listIds: async function () { return Array.from(filesForTest); },
    remove: async function (id) { return filesForTest.delete(id); }
  };
  const storedForTest = {
    'abchat_media_pending:6': { at: Date.now() - 5 * 60 * 1000 },
    'abchat_media_pending:7': { at: Date.now() - 2 * 60 * 60 * 1000 }
  };
  globalThis.chrome = {
    runtime: { lastError: undefined },
    storage: {
      local: {
        get: function (keysForGet, callbackForGet) { callbackForGet(JSON.parse(JSON.stringify(storedForTest))); },
        remove: function (keysForRemove, callbackForRemove) {
          [].concat(keysForRemove).forEach(function (key) { removedKeysForTest.push(key); delete storedForTest[key]; });
          if (callbackForRemove) callbackForRemove();
        }
      }
    }
  };
  try {
    const resultForTest = await repoForTest.pruneOrphanedBlobs([]);
    assert.deepStrictEqual(resultForTest, { deleted: 1, draftsReclaimed: 0, mediaFilesDeleted: 1 });
    assert.deepStrictEqual(Array.from(blobIdsForTest).sort(), [5, 6]);
    assert.deepStrictEqual(Array.from(filesForTest).sort(), [5, 6]);
    assert.deepStrictEqual(removedKeysForTest, ['abchat_media_pending:7']);
  } finally {
    delete globalThis.ABChatShared.mediaFiles;
  }
});

// A video the agent made keeps the plan it was made from in media.plan, so the agent can change it
// later. The repo copies media field by field, so a field it does not list is dropped on every
// write. The plan names its sources, but it is not a reference: a source only a plan names is
// pruned like any other, and the recipe says it is gone.
//
// Checked against a copy of panelDataRepoImpl.js whose media copy has no plan field: the plan is
// missing after the first update.
test('a made video keeps its plan through every update, the plan is not a reference, and an oversized one is not kept', async function () {
  const rowsForTest = new Map([
    [5, { id: 5, kind: 'generated_video', mediaState: 'writing', media: { duration: 4, hasVideo: true, source: 'make' } }],
    [8, { id: 8, kind: 'video', mediaState: 'ready', media: { duration: 10, hasVideo: true } }]
  ]);
  const filesForTest = new Set([5, 8]);
  globalThis.ABChatShared.db = {
    messages: { toArray: async function () { return [{ id: 20, chatId: 7, md: '[reel.mp4](#abchat-mediablob-5)', displayOnly: true }]; } },
    notes: { toArray: async function () { return []; } },
    noteVersions: { toArray: async function () { return []; } },
    chats: { bulkGet: async function (ids) { return ids.map(function () { return { id: 7 }; }); } },
    attachmentBlobs: {
      get: async function (id) { const row = rowsForTest.get(id); return row ? JSON.parse(JSON.stringify(row)) : undefined; },
      update: async function (id, changes) { Object.assign(rowsForTest.get(id), JSON.parse(JSON.stringify(changes))); return 1; },
      toCollection: function () { return { primaryKeys: async function () { return Array.from(rowsForTest.keys()); } }; },
      where: function () { return { anyOf: function (ids) { return { primaryKeys: async function () { return ids.filter(function (id) { return rowsForTest.has(id); }); } }; } }; },
      bulkDelete: async function (ids) { ids.forEach(function (id) { rowsForTest.delete(id); }); }
    }
  };
  globalThis.ABChatShared.mediaFiles = {
    isAvailable: function () { return true; },
    listIds: async function () { return Array.from(filesForTest); },
    remove: async function (id) { return filesForTest.delete(id); }
  };
  globalThis.chrome = {
    runtime: { lastError: undefined },
    storage: { local: { get: function (keys, callback) { callback({}); }, remove: function (keys, callback) { if (callback) callback(); } } }
  };
  const planForTest = { title: 'reel', scenes: [{ blob_id: 8, from: 0, to: 4 }], texts: [{ text: 'Hi', style: 'banner' }] };
  try {
    await repoForTest.updateMediaBlob(5, { mediaState: 'ready', media: { duration: 4, source: 'make', prompt: 'reel', plan: planForTest } });
    assert.deepStrictEqual(rowsForTest.get(5).media.plan, planForTest);
    await repoForTest.updateMediaBlob(5, { media: { poster: 'data:image/jpeg;base64,AAAA' } });
    assert.deepStrictEqual(rowsForTest.get(5).media.plan, planForTest, 'a later update keeps the plan');

    const resultForTest = await repoForTest.pruneOrphanedBlobs([]);
    assert.strictEqual(resultForTest.deleted, 1);
    assert.deepStrictEqual(Array.from(rowsForTest.keys()), [5], 'the source only the plan names is pruned');

    await repoForTest.updateMediaBlob(5, { media: { plan: { scenes: [{ color: 'black', note: 'x'.repeat(100001) }] } } });
    assert.deepStrictEqual(rowsForTest.get(5).media.plan, undefined, 'an oversized plan is not kept');
  } finally {
    delete globalThis.ABChatShared.mediaFiles;
  }
});

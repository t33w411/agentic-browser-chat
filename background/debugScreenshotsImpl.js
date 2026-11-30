// The store behind "Keep screenshots for debugging", in its own IndexedDB database
// (ABChatDebugScreenshots), loaded only in the service worker through importScripts after
// agent/debugScreenshotsRules.js, which decides what a record holds and what is trimmed. The agent
// loop adds pictures and the panel's API log viewer and settings view read and delete them, both
// through the shared/debugScreenshots.js proxy, which sends debugScreenshotsOp messages.
//
// Its own database, like the log stores, so a fault here cannot touch chats or the logs, and
// clearing it is one call. Records are joined to an API log record by its runId.
//
// Bounded at any volume: the write that adds a picture trims the store to the rules' count and
// byte limits, reading only [id, bytes] pairs from an index, and every read by run goes through
// the runId index.
(function () {
  const globalScopeForShotStore = globalThis;
  const nsForShotStore = globalScopeForShotStore.ABChatBackground || {};

  const DB_NAME_FOR_SHOT_STORE = 'ABChatDebugScreenshots';
  const DB_VERSION_FOR_SHOT_STORE = 1;
  const STORE_NAME_FOR_SHOT_STORE = 'shots';

  let dbPromiseForShotStore = null;

  function rulesForShotStore() {
    const rules = (globalScopeForShotStore.ABChatAgent || {}).debugScreenshotsRules;
    if (!rules) throw new Error('The kept screenshot rules are not loaded.');
    return rules;
  }

  function openDbForShotStore() {
    if (dbPromiseForShotStore) return dbPromiseForShotStore;
    dbPromiseForShotStore = new Promise(function (resolve, reject) {
      const request = indexedDB.open(DB_NAME_FOR_SHOT_STORE, DB_VERSION_FOR_SHOT_STORE);
      request.onupgradeneeded = function (event) {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME_FOR_SHOT_STORE)) {
          const store = db.createObjectStore(STORE_NAME_FOR_SHOT_STORE, { keyPath: 'id', autoIncrement: true });
          // runId: the pictures of one API log record, and deleting them with it.
          store.createIndex('runId', 'runId', { unique: false });
          // bytes: the trim and the settings total, read as [id, bytes] pairs without the pictures.
          store.createIndex('bytes', 'bytes', { unique: false });
        }
      };
      request.onsuccess = function (event) { resolve(event.target.result); };
      request.onerror = function (event) {
        dbPromiseForShotStore = null;
        reject(event.target.error);
      };
    });
    return dbPromiseForShotStore;
  }

  function requestPromiseForShotStore(requestForPromise) {
    return new Promise(function (resolve, reject) {
      requestForPromise.onsuccess = function () { resolve(requestForPromise.result); };
      requestForPromise.onerror = function () { reject(requestForPromise.error); };
    });
  }

  function transactionDoneForShotStore(txForDone) {
    return new Promise(function (resolve, reject) {
      txForDone.oncomplete = function () { resolve(); };
      txForDone.onerror = function () { reject(txForDone.error); };
      txForDone.onabort = function () { reject(txForDone.error || new Error('The kept screenshot write was aborted.')); };
    });
  }

  // Every [id, bytes] pair, read from the index so no picture is loaded.
  function sizePairsForShotStore(storeForPairs) {
    return new Promise(function (resolve, reject) {
      const pairs = [];
      const cursorRequest = storeForPairs.index('bytes').openKeyCursor();
      cursorRequest.onsuccess = function () {
        const cursor = cursorRequest.result;
        if (!cursor) { resolve(pairs); return; }
        pairs.push([cursor.primaryKey, Number(cursor.key) || 0]);
        cursor.continue();
      };
      cursorRequest.onerror = function () { reject(cursorRequest.error); };
    });
  }

  // Adds one picture and trims the oldest past the limits, in one transaction.
  async function addForShotStore(inputForAdd) {
    const rules = rulesForShotStore();
    const record = rules.normalizeRecord(inputForAdd, new Date().toISOString());
    if (record.error) return { kept: false, error: record.error };
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readwrite');
    const done = transactionDoneForShotStore(tx);
    const store = tx.objectStore(STORE_NAME_FOR_SHOT_STORE);
    const id = await requestPromiseForShotStore(store.add(record));
    const deleteIds = rules.trimPlan(await sizePairsForShotStore(store), rules.LIMITS);
    deleteIds.forEach(function (idForDelete) { store.delete(idForDelete); });
    await done;
    return { kept: true, id: id, trimmed: deleteIds.length };
  }

  // The pictures of one run, oldest first, without their data.
  async function listForRunForShotStore(runIdForList) {
    if (typeof runIdForList !== 'string' || !runIdForList) return [];
    const rules = rulesForShotStore();
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readonly');
    const records = await requestPromiseForShotStore(
      tx.objectStore(STORE_NAME_FOR_SHOT_STORE).index('runId').getAll(IDBKeyRange.only(runIdForList), rules.LIMITS.count));
    return records
      .sort(function (aForSort, bForSort) { return aForSort.id - bForSort.id; })
      .map(rules.summary);
  }

  // One picture with its data and the name to download it under, or null.
  async function getForShotStore(idForGet) {
    const id = Number(idForGet);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const rules = rulesForShotStore();
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readonly');
    const record = await requestPromiseForShotStore(tx.objectStore(STORE_NAME_FOR_SHOT_STORE).get(id));
    if (!record) return null;
    return Object.assign({}, record, { fileName: rules.fileName(record) });
  }

  // How many pictures are kept and their decoded sizes added up, for the settings view.
  async function statsForShotStore() {
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readonly');
    const pairs = await sizePairsForShotStore(tx.objectStore(STORE_NAME_FOR_SHOT_STORE));
    let bytes = 0;
    pairs.forEach(function (pairForStats) { bytes += pairForStats[1]; });
    return { count: pairs.length, bytes: bytes };
  }

  // Deletes the pictures of the given runs, as when their API log records are deleted.
  async function deleteRunsForShotStore(runIdsForDelete) {
    const runIds = (Array.isArray(runIdsForDelete) ? runIdsForDelete : [])
      .filter(function (runIdForFilter) { return typeof runIdForFilter === 'string' && runIdForFilter; });
    if (!runIds.length) return { deleted: 0 };
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readwrite');
    const done = transactionDoneForShotStore(tx);
    const index = tx.objectStore(STORE_NAME_FOR_SHOT_STORE).index('runId');
    let deleted = 0;
    for (let i = 0; i < runIds.length; i++) {
      await new Promise(function (resolve, reject) {
        const cursorRequest = index.openCursor(IDBKeyRange.only(runIds[i]));
        cursorRequest.onsuccess = function () {
          const cursor = cursorRequest.result;
          if (!cursor) { resolve(); return; }
          cursor.delete();
          deleted += 1;
          cursor.continue();
        };
        cursorRequest.onerror = function () { reject(cursorRequest.error); };
      });
    }
    await done;
    return { deleted: deleted };
  }

  async function clearAllForShotStore() {
    const db = await openDbForShotStore();
    const tx = db.transaction(STORE_NAME_FOR_SHOT_STORE, 'readwrite');
    const done = transactionDoneForShotStore(tx);
    tx.objectStore(STORE_NAME_FOR_SHOT_STORE).clear();
    await done;
    return { cleared: true };
  }

  const STORE_FUNCTIONS_FOR_SHOT_STORE = {
    add: addForShotStore,
    listForRun: listForRunForShotStore,
    get: getForShotStore,
    stats: statsForShotStore,
    deleteRuns: deleteRunsForShotStore,
    clearAll: clearAllForShotStore
  };

  // Is the setting on now? Read at each write, so turning it off stops a run that started with it
  // on. A failed read counts as off.
  async function keepingIsOnForShotStore() {
    const storageManager = (globalScopeForShotStore.ABChatShared || {}).storageManager;
    if (!storageManager || typeof storageManager.getSettings !== 'function') return false;
    try {
      const settings = await storageManager.getSettings();
      return !!settings && settings.keepDebugScreenshots === true;
    } catch (errForSetting) {
      return false;
    }
  }

  // Only the agent loop in the offscreen document adds, and only while the setting is on. A content
  // script may list, read and delete, which is all the log viewer and the settings view do.
  function handleDebugScreenshotsOpForShotStore(messageForOp, senderForOp, sendResponseForOp) {
    const fn = messageForOp && typeof messageForOp.fn === 'string' ? messageForOp.fn : '';
    const args = Array.isArray(messageForOp && messageForOp.args) ? messageForOp.args : [];
    const run = STORE_FUNCTIONS_FOR_SHOT_STORE[fn];
    if (typeof run !== 'function') {
      sendResponseForOp({ ok: false, error: 'Unknown kept screenshot function: ' + fn });
      return;
    }
    if (fn === 'add' && senderForOp && senderForOp.tab) {
      sendResponseForOp({ ok: false, error: 'Screenshots are kept only by the agent loop.' });
      return;
    }
    Promise.resolve().then(async function () {
      if (fn === 'add' && !(await keepingIsOnForShotStore())) return { kept: false, error: 'Keep screenshots for debugging is off.' };
      return run.apply(null, args);
    }).then(function (result) {
      sendResponseForOp({ ok: true, result: result });
    }, function (err) {
      sendResponseForOp({ ok: false, error: (err && err.message) || String(err) });
    });
  }

  nsForShotStore.debugScreenshotsStore = Object.assign({ handleOp: handleDebugScreenshotsOpForShotStore }, STORE_FUNCTIONS_FOR_SHOT_STORE);
  globalScopeForShotStore.ABChatBackground = nsForShotStore;
})();

// The store behind site notes, in its own IndexedDB database (ABChatSiteNotes), loaded only in the
// service worker through importScripts. The agent loop and the panel reach it through the
// shared/siteNotes.js proxy, which sends siteNotesOp messages. Which steps are recorded, merged,
// offered and how a note reads is decided in agent/siteNotesRules.js; this file only keeps records.
//
// Its own database, like the two log stores, so a fault here can never touch chats or notes, and
// clearing it is one call.
//
// Bounded at any volume: a site keeps its LIMITS.stepsPerSite most recently updated steps and the
// store its LIMITS.sites most recently updated sites, both trimmed in the write that grows them, and
// every read is by an index on the site, never a scan of the store.
(function () {
  const globalScopeForSiteNotesStore = globalThis;
  const nsForSiteNotesStore = globalScopeForSiteNotesStore.ABChatBackground || {};

  const DB_NAME_FOR_SITE_NOTES_STORE = 'ABChatSiteNotes';
  const DB_VERSION_FOR_SITE_NOTES_STORE = 1;
  const STEPS_FOR_SITE_NOTES_STORE = 'steps';
  const SITES_FOR_SITE_NOTES_STORE = 'sites';

  let dbPromiseForSiteNotesStore = null;

  function rulesForSiteNotesStore() {
    const rules = (globalScopeForSiteNotesStore.ABChatAgent || {}).siteNotesRules;
    if (!rules) throw new Error('The site notes rules are not loaded.');
    return rules;
  }

  function openDbForSiteNotesStore() {
    if (dbPromiseForSiteNotesStore) return dbPromiseForSiteNotesStore;
    dbPromiseForSiteNotesStore = new Promise(function (resolve, reject) {
      const request = indexedDB.open(DB_NAME_FOR_SITE_NOTES_STORE, DB_VERSION_FOR_SITE_NOTES_STORE);
      request.onupgradeneeded = function (event) {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STEPS_FOR_SITE_NOTES_STORE)) {
          const steps = db.createObjectStore(STEPS_FOR_SITE_NOTES_STORE, { keyPath: 'key' });
          // origin: a note's read and a site's delete. origin + updatedAt: the per-site trim, oldest first.
          steps.createIndex('origin', 'origin', { unique: false });
          steps.createIndex('origin_updatedAt', ['origin', 'updatedAt'], { unique: false });
        }
        if (!db.objectStoreNames.contains(SITES_FOR_SITE_NOTES_STORE)) {
          const sites = db.createObjectStore(SITES_FOR_SITE_NOTES_STORE, { keyPath: 'origin' });
          // updatedAt: the settings list, newest first, and the store-wide trim, oldest first.
          sites.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
      };
      request.onsuccess = function (event) { resolve(event.target.result); };
      request.onerror = function (event) {
        dbPromiseForSiteNotesStore = null;
        reject(event.target.error);
      };
    });
    return dbPromiseForSiteNotesStore;
  }

  function requestPromiseForSiteNotesStore(requestForPromise) {
    return new Promise(function (resolve, reject) {
      requestForPromise.onsuccess = function () { resolve(requestForPromise.result); };
      requestForPromise.onerror = function () { reject(requestForPromise.error); };
    });
  }

  function transactionDoneForSiteNotesStore(txForDone) {
    return new Promise(function (resolve, reject) {
      txForDone.oncomplete = function () { resolve(); };
      txForDone.onerror = function () { reject(txForDone.error); };
      txForDone.onabort = function () { reject(txForDone.error || new Error('The site notes write was aborted.')); };
    });
  }

  // Deletes the oldest steps of one site until it holds at most keep. Runs inside the caller's
  // transaction. Returns how many it deleted.
  function trimSiteStepsForSiteNotesStore(stepsStore, originForTrim, countForTrim, keepForTrim) {
    let excess = countForTrim - keepForTrim;
    if (excess <= 0) return Promise.resolve(0);
    const range = IDBKeyRange.bound([originForTrim, ''], [originForTrim, '￿']);
    return new Promise(function (resolve, reject) {
      let deleted = 0;
      const cursorRequest = stepsStore.index('origin_updatedAt').openCursor(range);
      cursorRequest.onsuccess = function () {
        const cursor = cursorRequest.result;
        if (!cursor || excess <= 0) { resolve(deleted); return; }
        cursor.delete();
        deleted += 1;
        excess -= 1;
        cursor.continue();
      };
      cursorRequest.onerror = function () { reject(cursorRequest.error); };
    });
  }

  function deleteSiteStepsForSiteNotesStore(stepsStore, originForDelete) {
    return new Promise(function (resolve, reject) {
      const cursorRequest = stepsStore.index('origin').openKeyCursor(IDBKeyRange.only(originForDelete));
      cursorRequest.onsuccess = function () {
        const cursor = cursorRequest.result;
        if (!cursor) { resolve(); return; }
        stepsStore.delete(cursor.primaryKey);
        cursor.continue();
      };
      cursorRequest.onerror = function () { reject(cursorRequest.error); };
    });
  }

  // Deletes the least recently updated sites, with their steps, until at most keep remain.
  async function trimSitesForSiteNotesStore(stepsStore, sitesStore, keepForTrim) {
    const total = await requestPromiseForSiteNotesStore(sitesStore.count());
    let excess = total - keepForTrim;
    if (excess <= 0) return;
    const oldest = [];
    await new Promise(function (resolve, reject) {
      const cursorRequest = sitesStore.index('updatedAt').openCursor();
      cursorRequest.onsuccess = function () {
        const cursor = cursorRequest.result;
        if (!cursor || excess <= 0) { resolve(); return; }
        oldest.push(cursor.value.origin);
        excess -= 1;
        cursor.continue();
      };
      cursorRequest.onerror = function () { reject(cursorRequest.error); };
    });
    for (let i = 0; i < oldest.length; i++) {
      sitesStore.delete(oldest[i]);
      await deleteSiteStepsForSiteNotesStore(stepsStore, oldest[i]);
    }
  }

  // Adds one observation. observed: { kind: 'ok' | 'fail', step } from siteNotesRules.stepFromAct.
  // after: the step the run took just before on the same site, or null. A failure of a step never
  // seen to work is not stored: it would only take up a slot until it is trimmed.
  async function recordStepForSiteNotesStore(observedForRecord, afterForRecord) {
    const rules = rulesForSiteNotesStore();
    const observed = observedForRecord || {};
    const step = observed.step;
    if (!step || !step.origin || (observed.kind !== 'ok' && observed.kind !== 'fail')) return { recorded: false };
    const db = await openDbForSiteNotesStore();
    const tx = db.transaction([STEPS_FOR_SITE_NOTES_STORE, SITES_FOR_SITE_NOTES_STORE], 'readwrite');
    const done = transactionDoneForSiteNotesStore(tx);
    const stepsStore = tx.objectStore(STEPS_FOR_SITE_NOTES_STORE);
    const sitesStore = tx.objectStore(SITES_FOR_SITE_NOTES_STORE);
    const key = rules.keyOfStep(step);
    const existing = await requestPromiseForSiteNotesStore(stepsStore.get(key));
    if (!existing && observed.kind !== 'ok') {
      tx.abort();
      await done.catch(function () {});
      return { recorded: false };
    }
    const now = new Date().toISOString();
    const record = rules.mergeStep(existing || null, observed, afterForRecord || null, now);
    stepsStore.put(record);
    const site = (await requestPromiseForSiteNotesStore(sitesStore.get(step.origin))) || { origin: step.origin, steps: 0, updatedAt: '' };
    let count = (site.steps || 0) + (existing ? 0 : 1);
    if (count > rules.LIMITS.stepsPerSite) {
      count -= await trimSiteStepsForSiteNotesStore(stepsStore, step.origin, count, rules.LIMITS.stepsPerSite);
    }
    sitesStore.put({ origin: step.origin, steps: count, updatedAt: now });
    if (!existing && !site.updatedAt) await trimSitesForSiteNotesStore(stepsStore, sitesStore, rules.LIMITS.sites);
    await done;
    return { recorded: true, kind: observed.kind };
  }

  // The site_notes field for a page on this origin, or null.
  async function getNoteForSiteNotesStore(originForNote, pathForNote) {
    const rules = rulesForSiteNotesStore();
    if (typeof originForNote !== 'string' || !originForNote) return null;
    const db = await openDbForSiteNotesStore();
    const tx = db.transaction(STEPS_FOR_SITE_NOTES_STORE, 'readonly');
    const records = await requestPromiseForSiteNotesStore(
      tx.objectStore(STEPS_FOR_SITE_NOTES_STORE).index('origin').getAll(IDBKeyRange.only(originForNote), rules.LIMITS.stepsPerSite));
    return rules.note(records, { origin: originForNote, path: String(pathForNote || '/') }, Date.now());
  }

  // For the settings list: one page of sites, newest first, with the total.
  async function listSitesForSiteNotesStore(limitForList, offsetForList) {
    const limit = Math.max(1, Math.min(100, Math.floor(Number(limitForList) || 20)));
    let skip = Math.max(0, Math.floor(Number(offsetForList) || 0));
    const db = await openDbForSiteNotesStore();
    const tx = db.transaction(SITES_FOR_SITE_NOTES_STORE, 'readonly');
    const store = tx.objectStore(SITES_FOR_SITE_NOTES_STORE);
    const total = await requestPromiseForSiteNotesStore(store.count());
    const sites = [];
    await new Promise(function (resolve, reject) {
      const cursorRequest = store.index('updatedAt').openCursor(null, 'prev');
      let advanced = skip === 0;
      cursorRequest.onsuccess = function () {
        const cursor = cursorRequest.result;
        if (!cursor) { resolve(); return; }
        if (!advanced) {
          advanced = true;
          cursor.advance(skip);
          return;
        }
        sites.push({ origin: cursor.value.origin, steps: cursor.value.steps || 0, updatedAt: cursor.value.updatedAt || '' });
        if (sites.length >= limit) { resolve(); return; }
        cursor.continue();
      };
      cursorRequest.onerror = function () { reject(cursorRequest.error); };
    });
    return { sites: sites, total: total };
  }

  async function deleteSiteForSiteNotesStore(originForDelete) {
    if (typeof originForDelete !== 'string' || !originForDelete) return { deleted: false };
    const db = await openDbForSiteNotesStore();
    const tx = db.transaction([STEPS_FOR_SITE_NOTES_STORE, SITES_FOR_SITE_NOTES_STORE], 'readwrite');
    const done = transactionDoneForSiteNotesStore(tx);
    tx.objectStore(SITES_FOR_SITE_NOTES_STORE).delete(originForDelete);
    await deleteSiteStepsForSiteNotesStore(tx.objectStore(STEPS_FOR_SITE_NOTES_STORE), originForDelete);
    await done;
    return { deleted: true };
  }

  async function clearAllForSiteNotesStore() {
    const db = await openDbForSiteNotesStore();
    const tx = db.transaction([STEPS_FOR_SITE_NOTES_STORE, SITES_FOR_SITE_NOTES_STORE], 'readwrite');
    const done = transactionDoneForSiteNotesStore(tx);
    tx.objectStore(STEPS_FOR_SITE_NOTES_STORE).clear();
    tx.objectStore(SITES_FOR_SITE_NOTES_STORE).clear();
    await done;
    return { cleared: true };
  }

  const STORE_FUNCTIONS_FOR_SITE_NOTES_STORE = {
    recordStep: recordStepForSiteNotesStore,
    getNote: getNoteForSiteNotesStore,
    listSites: listSitesForSiteNotesStore,
    deleteSite: deleteSiteForSiteNotesStore,
    clearAll: clearAllForSiteNotesStore
  };

  // Writes come only from the agent loop in the offscreen document, which has no tab. A content
  // script may list, delete and clear, which is all the settings view does.
  const WRITE_FUNCTIONS_FOR_SITE_NOTES_STORE = { recordStep: true };

  function handleSiteNotesOpForSiteNotesStore(messageForOp, senderForOp, sendResponseForOp) {
    const fn = messageForOp && typeof messageForOp.fn === 'string' ? messageForOp.fn : '';
    const args = Array.isArray(messageForOp && messageForOp.args) ? messageForOp.args : [];
    const run = STORE_FUNCTIONS_FOR_SITE_NOTES_STORE[fn];
    if (typeof run !== 'function') {
      sendResponseForOp({ ok: false, error: 'Unknown site notes function: ' + fn });
      return;
    }
    if (WRITE_FUNCTIONS_FOR_SITE_NOTES_STORE[fn] && senderForOp && senderForOp.tab) {
      sendResponseForOp({ ok: false, error: 'Site notes are written only by the agent loop.' });
      return;
    }
    Promise.resolve().then(function () { return run.apply(null, args); }).then(function (result) {
      sendResponseForOp({ ok: true, result: result });
    }, function (err) {
      sendResponseForOp({ ok: false, error: (err && err.message) || String(err) });
    });
  }

  nsForSiteNotesStore.siteNotesStore = Object.assign({ handleOp: handleSiteNotesOpForSiteNotesStore }, STORE_FUNCTIONS_FOR_SITE_NOTES_STORE);
  globalScopeForSiteNotesStore.ABChatBackground = nsForSiteNotesStore;
})();

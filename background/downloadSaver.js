(function () {
  var globalScopeForDownloads = globalThis;
  var nsForDownloads = globalScopeForDownloads.ABChatBackground || {};

  // The saves of page_download and of a macro's Save images step (agent/toolExec.js, in the
  // offscreen document), when the user lets the extension manage downloads. The permission is
  // optional in manifest.json, so an update that brought it disabled no one's extension. It is
  // asked for in a small window (downloadsConsent.html) the first time images are saved, because
  // chrome.permissions.request needs a click in an extension page and the panel is a content script.
  //
  // The answers: allowed (Chrome holds the permission), or declined (abchatDownloadsDeclined, so the
  // window does not open on every save; Settings turns it on). Closing the window answers for that
  // save only. abchatDownloadsAllowed mirrors the permission for the panel's Settings switch, which
  // cannot read chrome.permissions. chrome.permissions is the truth, checked before every save.

  var DECLINED_KEY_FOR_DOWNLOADS = 'abchatDownloadsDeclined';
  var ANSWER_TS_KEY_FOR_DOWNLOADS = 'abchatDownloadsAnswerTs';
  var ALLOWED_KEY_FOR_DOWNLOADS = 'abchatDownloadsAllowed';
  var CONSENT_PAGE_PATH_FOR_DOWNLOADS = 'downloadsConsent.html';
  // The same wait as a page_act's for the advanced automation window. No answer by then saves the
  // files without the permission; the window stays open, so the answer applies to the next save.
  var CONSENT_WAIT_MS_FOR_DOWNLOADS = 60000;
  var SAVE_WAIT_MS_FOR_DOWNLOADS = 60000;
  var PERMISSION_FOR_DOWNLOADS = { permissions: ['downloads'] };

  var consentWaitForDownloads = null;
  var consentWindowIdForDownloads = null;

  function hasPermissionForDownloads() {
    return new Promise(function (resolveForHas) {
      try {
        chrome.permissions.contains(PERMISSION_FOR_DOWNLOADS, function (heldForHas) {
          if (chrome.runtime.lastError) { resolveForHas(false); return; }
          resolveForHas(heldForHas === true);
        });
      } catch (errForHas) {
        resolveForHas(false);
      }
    });
  }

  function readDeclinedForDownloads() {
    return new Promise(function (resolveForRead) {
      try {
        chrome.storage.local.get(DECLINED_KEY_FOR_DOWNLOADS, function (itemsForRead) {
          if (chrome.runtime.lastError) { resolveForRead(false); return; }
          resolveForRead(Boolean(itemsForRead && itemsForRead[DECLINED_KEY_FOR_DOWNLOADS] === true));
        });
      } catch (errForRead) {
        resolveForRead(false);
      }
    });
  }

  function setLocalForDownloads(itemsForSet) {
    return new Promise(function (resolveForSet) {
      try {
        chrome.storage.local.set(itemsForSet, function () {
          void chrome.runtime.lastError;
          resolveForSet();
        });
      } catch (errForSet) {
        resolveForSet();
      }
    });
  }

  // Writes the mirror only when it differs, so a worker start does not wake every tab's listener.
  function mirrorPermissionForDownloads() {
    return hasPermissionForDownloads().then(function (heldForMirror) {
      return new Promise(function (resolveForMirror) {
        try {
          chrome.storage.local.get(ALLOWED_KEY_FOR_DOWNLOADS, function (itemsForMirror) {
            void chrome.runtime.lastError;
            var shownForMirror = Boolean(itemsForMirror && itemsForMirror[ALLOWED_KEY_FOR_DOWNLOADS] === true);
            if (shownForMirror === heldForMirror) { resolveForMirror(heldForMirror); return; }
            var payloadForMirror = {};
            payloadForMirror[ALLOWED_KEY_FOR_DOWNLOADS] = heldForMirror;
            setLocalForDownloads(payloadForMirror).then(function () { resolveForMirror(heldForMirror); });
          });
        } catch (errForMirror) {
          resolveForMirror(heldForMirror);
        }
      });
    });
  }

  try {
    if (chrome.permissions && chrome.permissions.onAdded) chrome.permissions.onAdded.addListener(function () { mirrorPermissionForDownloads(); });
    if (chrome.permissions && chrome.permissions.onRemoved) chrome.permissions.onRemoved.addListener(function () { mirrorPermissionForDownloads(); });
  } catch (errForListeners) { /* ignore */ }
  mirrorPermissionForDownloads();

  // Opens the consent window, or brings forward the one already open, and resolves with the answer:
  // 'allowed', 'declined', 'closed' (the window was closed without one) or 'timeout'. Calls made
  // while it is open share the one wait.
  function waitForConsentForDownloads() {
    if (consentWaitForDownloads) return consentWaitForDownloads;
    consentWaitForDownloads = new Promise(function (resolveForConsent) {
      var windowIdForConsent = null;
      var settledForConsent = false;
      var timerForConsent = null;
      function finishForConsent(answerForConsent) {
        if (settledForConsent) return;
        settledForConsent = true;
        clearTimeout(timerForConsent);
        try { chrome.storage.onChanged.removeListener(onStorageChangedForConsent); } catch (errRemoveStorage) { /* ignore */ }
        try { chrome.windows.onRemoved.removeListener(onWindowRemovedForConsent); } catch (errRemoveWindow) { /* ignore */ }
        consentWaitForDownloads = null;
        mirrorPermissionForDownloads();
        resolveForConsent(answerForConsent);
      }
      function answerNowForConsent(otherwiseForConsent) {
        return hasPermissionForDownloads().then(function (heldForAnswer) {
          if (heldForAnswer) return 'allowed';
          return readDeclinedForDownloads().then(function (declinedForAnswer) { return declinedForAnswer ? 'declined' : otherwiseForConsent; });
        });
      }
      function onStorageChangedForConsent(changesForConsent, areaForConsent) {
        if (areaForConsent !== 'local' || !changesForConsent[ANSWER_TS_KEY_FOR_DOWNLOADS]) return;
        answerNowForConsent('declined').then(finishForConsent);
      }
      function onWindowRemovedForConsent(removedIdForConsent) {
        if (removedIdForConsent !== windowIdForConsent) return;
        consentWindowIdForDownloads = null;
        answerNowForConsent('closed').then(finishForConsent);
      }
      chrome.storage.onChanged.addListener(onStorageChangedForConsent);
      chrome.windows.onRemoved.addListener(onWindowRemovedForConsent);
      timerForConsent = setTimeout(function () { finishForConsent('timeout'); }, CONSENT_WAIT_MS_FOR_DOWNLOADS);
      function openWindowForConsent() {
        try {
          chrome.windows.create(
            { type: 'popup', url: chrome.runtime.getURL(CONSENT_PAGE_PATH_FOR_DOWNLOADS), width: 480, height: 440, focused: true },
            function (windowForConsent) {
              if (chrome.runtime.lastError || !windowForConsent) { finishForConsent('closed'); return; }
              windowIdForConsent = windowForConsent.id;
              consentWindowIdForDownloads = windowForConsent.id;
            }
          );
        } catch (errCreateForConsent) {
          finishForConsent('closed');
        }
      }
      if (consentWindowIdForDownloads == null) { openWindowForConsent(); return; }
      chrome.windows.update(consentWindowIdForDownloads, { focused: true }, function (windowForReuse) {
        if (chrome.runtime.lastError || !windowForReuse) { consentWindowIdForDownloads = null; openWindowForConsent(); return; }
        windowIdForConsent = windowForReuse.id;
      });
    });
    return consentWaitForDownloads;
  }

  // 'allowed', 'declined', 'not-asked' (no answer yet and ask was false), or the consent window's
  // answer when ask is true: 'allowed', 'declined', 'closed' or 'timeout'.
  function permissionStateForDownloads(askForState) {
    return hasPermissionForDownloads().then(function (heldForState) {
      if (heldForState) return 'allowed';
      return readDeclinedForDownloads().then(function (declinedForState) {
        if (declinedForState) return 'declined';
        if (askForState !== true) return 'not-asked';
        return waitForConsentForDownloads();
      });
    });
  }

  function startDownloadForDownloads(fileForStart) {
    return new Promise(function (resolveForStart) {
      try {
        chrome.downloads.download({ url: fileForStart.url, filename: fileForStart.filename, conflictAction: 'uniquify' }, function (idForStart) {
          if (chrome.runtime.lastError || typeof idForStart !== 'number') {
            resolveForStart({ error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'Chrome did not start the download.' });
            return;
          }
          resolveForStart({ id: idForStart });
        });
      } catch (errForStart) {
        resolveForStart({ error: (errForStart && errForStart.message) || 'Chrome did not start the download.' });
      }
    });
  }

  // Hands each file to chrome.downloads and waits, up to SAVE_WAIT_MS, for each to finish. files:
  // [{ url, filename }]. Resolves to [{ state: 'complete' | 'interrupted' | 'in_progress', error }]
  // in the files' order, or null when the permission is not held.
  async function saveFilesForDownloads(filesForSave) {
    if (!chrome.downloads || typeof chrome.downloads.download !== 'function' || !(await hasPermissionForDownloads())) return null;
    var files = Array.isArray(filesForSave) ? filesForSave : [];
    var states = files.map(function () { return { state: 'in_progress', error: '' }; });
    var indexById = new Map();
    var pending = 0;
    var finishWait = null;
    var waitDone = new Promise(function (resolveForWait) { finishWait = resolveForWait; });
    function settle(idForSettle, stateForSettle, errorForSettle) {
      if (!indexById.has(idForSettle)) return;
      var indexForSettle = indexById.get(idForSettle);
      indexById.delete(idForSettle);
      states[indexForSettle] = { state: stateForSettle, error: errorForSettle || '' };
      pending--;
      if (pending <= 0) finishWait();
    }
    function onChanged(deltaForChange) {
      if (!deltaForChange || !deltaForChange.state || !indexById.has(deltaForChange.id)) return;
      var current = deltaForChange.state.current;
      if (current === 'complete') settle(deltaForChange.id, 'complete', '');
      else if (current === 'interrupted') settle(deltaForChange.id, 'interrupted', deltaForChange.error && deltaForChange.error.current);
    }
    chrome.downloads.onChanged.addListener(onChanged);
    try {
      for (var i = 0; i < files.length; i++) {
        var started = await startDownloadForDownloads(files[i]);
        if (started.error) { states[i] = { state: 'interrupted', error: started.error }; continue; }
        indexById.set(started.id, i);
        pending++;
      }
      if (pending > 0) {
        // A small file can finish before the listener hears of it, so each is looked up once.
        indexById.forEach(function (indexForLookup, idForLookup) {
          chrome.downloads.search({ id: idForLookup }, function (foundForLookup) {
            void chrome.runtime.lastError;
            var item = foundForLookup && foundForLookup[0];
            if (!item) return;
            if (item.state === 'complete') settle(idForLookup, 'complete', '');
            else if (item.state === 'interrupted') settle(idForLookup, 'interrupted', item.error);
          });
        });
        var timerForSave = null;
        await Promise.race([waitDone, new Promise(function (resolveForTimer) { timerForSave = setTimeout(resolveForTimer, SAVE_WAIT_MS_FOR_DOWNLOADS); })]);
        clearTimeout(timerForSave);
      }
    } finally {
      chrome.downloads.onChanged.removeListener(onChanged);
    }
    return states;
  }

  // The Settings switch. On opens the consent window, whose Allow asks Chrome; nothing is assumed
  // until Chrome holds the permission. Off gives the permission back and remembers the no.
  function turnOffForDownloads() {
    return new Promise(function (resolveForOff) {
      try {
        chrome.permissions.remove(PERMISSION_FOR_DOWNLOADS, function () {
          void chrome.runtime.lastError;
          resolveForOff();
        });
      } catch (errForOff) {
        resolveForOff();
      }
    }).then(function () {
      var payloadForOff = {};
      payloadForOff[DECLINED_KEY_FOR_DOWNLOADS] = true;
      return setLocalForDownloads(payloadForOff);
    }).then(mirrorPermissionForDownloads);
  }

  // A file the offscreen document asks the worker to save: a blob: address of this extension and a
  // name under the ABChat folder. Anything else is refused, so the message cannot download an
  // arbitrary address or write outside the folder.
  function isSafeFileForDownloads(fileForCheck) {
    if (!fileForCheck || typeof fileForCheck !== 'object') return false;
    var urlForCheck = String(fileForCheck.url || '');
    var nameForCheck = String(fileForCheck.filename || '');
    if (urlForCheck.indexOf('blob:' + chrome.runtime.getURL('')) !== 0) return false;
    if (nameForCheck.indexOf('ABChat/') !== 0 || nameForCheck.length > 260) return false;
    return nameForCheck.split('/').every(function (partForCheck) {
      return partForCheck && partForCheck !== '.' && partForCheck !== '..' && !/[\\:*?"<>|\u0000-\u001f]/.test(partForCheck);
    });
  }

  nsForDownloads.downloadSaver = {
    DECLINED_KEY: DECLINED_KEY_FOR_DOWNLOADS,
    ALLOWED_KEY: ALLOWED_KEY_FOR_DOWNLOADS,
    ANSWER_TS_KEY: ANSWER_TS_KEY_FOR_DOWNLOADS,
    permissionState: permissionStateForDownloads,
    askNow: waitForConsentForDownloads,
    saveFiles: saveFilesForDownloads,
    turnOff: turnOffForDownloads,
    isSafeFile: isSafeFileForDownloads
  };

  globalScopeForDownloads.ABChatBackground = nsForDownloads;
})();

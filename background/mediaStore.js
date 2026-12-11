(function () {
  var globalScopeForMediaStore = globalThis;
  var nsForMediaStore = globalScopeForMediaStore.ABChatBackground || {};

  // Video and audio files reach the extension through the attach window (media/attach.html), an
  // extension page, because their bytes go to the extension's private file storage
  // (shared/mediaFiles.js) and a content script can neither open that storage nor send a file of
  // gigabytes in messages. This file routes the requests around it:
  //   mediaAttachOpen  from a tab's panel: open the window for that tab.
  //   mediaAttachDone  from the window: add the stored file's chip to that tab's panel.
  //   mediaOpenPlayer  from a panel or the window: open the player page for a stored file.
  //   mediaDownload    from a panel: save a stored file to Downloads. The player page opens with
  //                    download=1 and clicks a link to the file itself, since only an extension
  //                    page can make a link to it and a hidden document cannot start a download.
  //   mediaModelList   from a panel: the speech-to-text, video or music models Settings offers,
  //                    built from OpenRouter's catalogs by agent/videoRules.js and kept for 6 hours.
  //                    Speech-to-text prices come from a second list, since its catalog has none.
  //                    The video list carries what each model can do, and the notes below.
  //   mediaModelNote   from the offscreen document: whether a video model's provider accepted or
  //                    refused pictures of people, which OpenRouter's catalog does not say. Kept
  //                    in abchat_video_model_notes so Settings can show it and offer models that
  //                    accepted them.
  // The window and the player are not web-accessible, so a page cannot open or frame them, and
  // mediaAttachDone is accepted only from the window's own address.

  var ATTACH_PAGE_PATH_FOR_MEDIA_STORE = 'media/attach.html';
  var PLAYER_PAGE_PATH_FOR_MEDIA_STORE = 'media/player.html';
  var ACTIONS_FOR_MEDIA_STORE = {
    mediaAttachOpen: 'mediaAttachOpen',
    mediaAttachDone: 'mediaAttachDone',
    addMediaToChat: 'addMediaToChat',
    mediaOpenPlayer: 'mediaOpenPlayer',
    mediaDownload: 'mediaDownload',
    mediaModelList: 'mediaModelList',
    mediaModelNote: 'mediaModelNote'
  };
  // v2 added speech-to-text prices and v3 what each video model can do; older lists are removed on
  // the first write.
  var MODEL_CACHE_KEY_FOR_MEDIA_STORE = 'abchat_media_model_cache_v3';
  var OLD_MODEL_CACHE_KEYS_FOR_MEDIA_STORE = ['abchat_media_model_cache_v1', 'abchat_media_model_cache_v2'];
  var VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE = 'abchat_video_model_notes';
  var MAX_VIDEO_MODEL_NOTES_FOR_MEDIA_STORE = 200;
  var OFFSCREEN_PAGE_PATH_FOR_MEDIA_STORE = 'offscreen/offscreen.html';
  var MODEL_CACHE_TTL_MS_FOR_MEDIA_STORE = 6 * 60 * 60 * 1000;
  var CATALOGS_FOR_MEDIA_STORE = {
    stt: { path: '/audio/transcriptions/models', pricePath: '/models?output_modalities=transcription', options: 'transcriptionModelOptions' },
    video: { path: '/videos/models', options: 'videoModelOptions' },
    music: { path: '/models?output_modalities=audio', options: 'musicModelOptions' }
  };
  var MEDIA_KINDS_FOR_MEDIA_STORE = { video: true, audio: true, generated_video: true, generated_audio: true };

  // The attach window open for each tab, so a second click brings it forward instead of opening
  // another. Lost with the worker, which only means a second window can open.
  var attachWindowByTabForMediaStore = new Map();

  function repoForMediaStore() {
    var sharedForRepo = globalScopeForMediaStore.ABChatShared || {};
    return sharedForRepo.panelDataRepo || null;
  }

  function isFromExtensionPageForMediaStore(senderForCheck, pathForCheck) {
    if (!senderForCheck || senderForCheck.id !== chrome.runtime.id) return false;
    var urlForCheck = String(senderForCheck.url || '');
    return urlForCheck.indexOf(chrome.runtime.getURL(pathForCheck)) === 0;
  }

  function isFromOwnContentScriptForMediaStore(senderForCheck) {
    return !!(senderForCheck && senderForCheck.id === chrome.runtime.id && senderForCheck.tab && typeof senderForCheck.tab.id === 'number');
  }

  function handlesForMediaStore(actionForHandles) {
    return actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaAttachOpen
      || actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaAttachDone
      || actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaOpenPlayer
      || actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaDownload
      || actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaModelList
      || actionForHandles === ACTIONS_FOR_MEDIA_STORE.mediaModelNote;
  }

  function storageGetForMediaStore(keysForGet) {
    return new Promise(function (resolveForGet) {
      try {
        chrome.storage.local.get(keysForGet, function (itemsForGet) { void chrome.runtime.lastError; resolveForGet(itemsForGet || {}); });
      } catch (errForGet) { resolveForGet({}); }
    });
  }

  function storageSetForMediaStore(itemsForSet) {
    return new Promise(function (resolveForSet) {
      try {
        chrome.storage.local.set(itemsForSet, function () { void chrome.runtime.lastError; resolveForSet(); });
      } catch (errForSet) { resolveForSet(); }
    });
  }

  // { ok, options: [{ id, label }], stale? } for one catalog. A failed fetch falls back to the last
  // list kept, however old, so Settings still shows the saved model's neighbours offline.
  // The video list's answer carries the notes, read fresh, since they change between list fetches.
  async function modelListForMediaStore(catalogForList, refreshForList) {
    var answer = await catalogListForMediaStore(catalogForList, refreshForList);
    if (catalogForList === 'video' && answer && answer.ok) {
      var storedNotes = (await storageGetForMediaStore([VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE]))[VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE];
      answer.notes = storedNotes && typeof storedNotes === 'object' ? storedNotes : {};
    }
    return answer;
  }

  // Notes are written one at a time, so two clips finishing together do not drop one.
  var noteWritesForMediaStore = Promise.resolve();
  function saveVideoModelNoteForMediaStore(messageForNote) {
    var choice = (globalScopeForMediaStore.ABChatShared || {}).videoModelChoice;
    var model = String((messageForNote && messageForNote.model) || '');
    var pictures = messageForNote && messageForNote.pictures;
    if (!choice || !model || (pictures !== 'accepted' && pictures !== 'refused')) return Promise.resolve({ ok: false, error: 'Not a note.' });
    noteWritesForMediaStore = noteWritesForMediaStore.then(async function () {
      var stored = (await storageGetForMediaStore([VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE]))[VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE];
      var item = {};
      item[VIDEO_MODEL_NOTES_KEY_FOR_MEDIA_STORE] = choice.mergeNote(stored, model, pictures, new Date().toISOString(), MAX_VIDEO_MODEL_NOTES_FOR_MEDIA_STORE);
      await storageSetForMediaStore(item);
    }).catch(function () {});
    return noteWritesForMediaStore.then(function () { return { ok: true }; });
  }

  async function catalogListForMediaStore(catalogForList, refreshForList) {
    var catalog = CATALOGS_FOR_MEDIA_STORE[catalogForList];
    var rules = (globalScopeForMediaStore.ABChatAgent || {}).videoRules;
    if (!catalog || !rules || typeof rules[catalog.options] !== 'function') return { ok: false, error: 'Unknown model list.' };
    var stored = await storageGetForMediaStore([MODEL_CACHE_KEY_FOR_MEDIA_STORE, 'abchat_api_key']);
    var cache = stored[MODEL_CACHE_KEY_FOR_MEDIA_STORE] && typeof stored[MODEL_CACHE_KEY_FOR_MEDIA_STORE] === 'object' ? stored[MODEL_CACHE_KEY_FOR_MEDIA_STORE] : {};
    var entry = cache[catalogForList];
    if (!refreshForList && entry && Array.isArray(entry.options) && Date.now() - Number(entry.at) < MODEL_CACHE_TTL_MS_FOR_MEDIA_STORE) {
      return { ok: true, options: entry.options };
    }
    var apiKey = String(stored.abchat_api_key || '');
    try {
      var headers = { 'HTTP-Referer': 'chrome-extension://agentic-browser-chat', 'X-Title': 'Agentic Browser Chat' };
      if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
      // A failed price list only leaves the prices out.
      var priceRequest = catalog.pricePath
        ? fetch('https://openrouter.ai/api/v1' + catalog.pricePath, { headers: headers })
          .then(function (priceResponse) { return priceResponse.ok ? priceResponse.json() : null; })
          .catch(function () { return null; })
        : Promise.resolve(null);
      var response = await fetch('https://openrouter.ai/api/v1' + catalog.path, { headers: headers });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      var json = await response.json();
      var priceJson = await priceRequest;
      var options = rules[catalog.options](json && json.data, priceJson && priceJson.data);
      var latest = (await storageGetForMediaStore([MODEL_CACHE_KEY_FOR_MEDIA_STORE]))[MODEL_CACHE_KEY_FOR_MEDIA_STORE] || {};
      latest[catalogForList] = { at: Date.now(), options: options };
      var item = {};
      item[MODEL_CACHE_KEY_FOR_MEDIA_STORE] = latest;
      await storageSetForMediaStore(item);
      try { chrome.storage.local.remove(OLD_MODEL_CACHE_KEYS_FOR_MEDIA_STORE, function () { void chrome.runtime.lastError; }); } catch (errForOldCache) { /* ignore */ }
      return { ok: true, options: options };
    } catch (errForList) {
      if (entry && Array.isArray(entry.options) && entry.options.length) return { ok: true, options: entry.options, stale: true };
      return { ok: false, error: 'The model list could not be loaded (' + ((errForList && errForList.message) || 'network error') + ').' };
    }
  }

  function openAttachWindowForMediaStore(tabIdForOpen) {
    return new Promise(function (resolveForOpen) {
      var existingWindowIdForOpen = attachWindowByTabForMediaStore.get(tabIdForOpen);
      function createForOpen() {
        try {
          chrome.windows.create({
            type: 'popup',
            url: chrome.runtime.getURL(ATTACH_PAGE_PATH_FOR_MEDIA_STORE) + '?tab=' + encodeURIComponent(String(tabIdForOpen)),
            width: 520,
            height: 600,
            focused: true
          }, function (windowForOpen) {
            if (chrome.runtime.lastError || !windowForOpen) {
              resolveForOpen({ ok: false, error: 'The attach window could not be opened.' });
              return;
            }
            attachWindowByTabForMediaStore.set(tabIdForOpen, windowForOpen.id);
            resolveForOpen({ ok: true, windowId: windowForOpen.id });
          });
        } catch (errForCreate) {
          resolveForOpen({ ok: false, error: 'The attach window could not be opened.' });
        }
      }
      if (existingWindowIdForOpen == null) { createForOpen(); return; }
      chrome.windows.update(existingWindowIdForOpen, { focused: true }, function (windowForReuse) {
        if (chrome.runtime.lastError || !windowForReuse) {
          attachWindowByTabForMediaStore.delete(tabIdForOpen);
          createForOpen();
          return;
        }
        resolveForOpen({ ok: true, windowId: windowForReuse.id });
      });
    });
  }

  try {
    chrome.windows.onRemoved.addListener(function (windowIdForRemoved) {
      attachWindowByTabForMediaStore.forEach(function (windowIdForTab, tabIdForWindow) {
        if (windowIdForTab === windowIdForRemoved) attachWindowByTabForMediaStore.delete(tabIdForWindow);
      });
    });
  } catch (errForWindowsListener) { /* windows API missing in tests */ }

  // The chip a panel adds for a stored media row. Only what identifies the file goes in it; the
  // context builder reads the rest from the row.
  function chipForRowForMediaStore(rowForChip) {
    var isAudioForChip = rowForChip.kind === 'audio' || rowForChip.kind === 'generated_audio'
      || !(rowForChip.media && rowForChip.media.hasVideo);
    return {
      type: isAudioForChip ? 'audio' : 'video',
      kind: rowForChip.kind,
      label: String(rowForChip.name || (isAudioForChip ? 'Audio' : 'Video')),
      refId: rowForChip.id,
      mimeType: String(rowForChip.mimeType || ''),
      size: Number(rowForChip.size) || 0,
      duration: rowForChip.media ? Number(rowForChip.media.duration) || 0 : 0
    };
  }

  async function attachDoneForMediaStore(messageForDone) {
    var tabIdForDone = Number(messageForDone.tabId);
    var blobIdForDone = Number(messageForDone.blobId);
    if (!Number.isFinite(tabIdForDone) || !Number.isFinite(blobIdForDone) || blobIdForDone <= 0) {
      return { ok: false, error: 'The file could not be added: the tab or file is missing.' };
    }
    var repoForDone = repoForMediaStore();
    if (!repoForDone) return { ok: false, error: 'The extension storage is not ready.' };
    var rowForDone = await repoForDone.getAttachmentBlob(blobIdForDone, { bytes: false });
    if (!rowForDone || !MEDIA_KINDS_FOR_MEDIA_STORE[rowForDone.kind] || rowForDone.mediaState !== 'ready') {
      return { ok: false, error: 'The stored file was not found.' };
    }
    var tabMessagingForDone = (globalScopeForMediaStore.ABChatBackground || {}).tabMessaging;
    if (!tabMessagingForDone || typeof tabMessagingForDone.sendActionToTab !== 'function') {
      return { ok: false, error: 'The tab cannot be reached.' };
    }
    var resultForDone = await tabMessagingForDone.sendActionToTab(
      tabIdForDone,
      ACTIONS_FOR_MEDIA_STORE.addMediaToChat,
      'mediaAttach',
      { chip: chipForRowForMediaStore(rowForDone) }
    );
    if (!resultForDone || resultForDone.ok === false) {
      return { ok: false, error: (resultForDone && resultForDone.error) || 'The chat in that tab could not be reached. Is the tab still open?' };
    }
    try {
      chrome.tabs.update(tabIdForDone, { active: true });
    } catch (errForFocus) { /* tab may be gone */ }
    return { ok: true };
  }

  function openPlayerForMediaStore(blobIdForPlayer, senderForPlayer, downloadForPlayer) {
    return new Promise(function (resolveForPlayer) {
      var blobIdNumberForPlayer = Number(blobIdForPlayer);
      if (!Number.isFinite(blobIdNumberForPlayer) || blobIdNumberForPlayer <= 0) {
        resolveForPlayer({ ok: false, error: 'No such file.' });
        return;
      }
      var createInfoForPlayer = {
        url: chrome.runtime.getURL(PLAYER_PAGE_PATH_FOR_MEDIA_STORE) + '?id=' + blobIdNumberForPlayer + (downloadForPlayer ? '&download=1' : ''),
        active: true
      };
      var senderTabForPlayer = senderForPlayer && senderForPlayer.tab;
      if (senderTabForPlayer && typeof senderTabForPlayer.id === 'number') {
        createInfoForPlayer.openerTabId = senderTabForPlayer.id;
        if (typeof senderTabForPlayer.index === 'number') createInfoForPlayer.index = senderTabForPlayer.index + 1;
        if (typeof senderTabForPlayer.windowId === 'number') createInfoForPlayer.windowId = senderTabForPlayer.windowId;
      }
      try {
        chrome.tabs.create(createInfoForPlayer, function () {
          if (chrome.runtime.lastError) { resolveForPlayer({ ok: false, error: 'The player could not be opened.' }); return; }
          resolveForPlayer({ ok: true });
        });
      } catch (errForPlayer) {
        resolveForPlayer({ ok: false, error: 'The player could not be opened.' });
      }
    });
  }

  async function downloadForMediaStore(blobIdForDownload, senderForDownload) {
    var repoForDownload = repoForMediaStore();
    var blobIdNumberForDownload = Number(blobIdForDownload);
    if (!repoForDownload || !Number.isFinite(blobIdNumberForDownload) || blobIdNumberForDownload <= 0) {
      return { ok: false, error: 'No such file.' };
    }
    var rowForDownload = await repoForDownload.getAttachmentBlob(blobIdNumberForDownload, { bytes: false });
    if (!rowForDownload || !MEDIA_KINDS_FOR_MEDIA_STORE[rowForDownload.kind] || rowForDownload.mediaState !== 'ready') return { ok: false, error: 'No such file.' };
    return openPlayerForMediaStore(blobIdNumberForDownload, senderForDownload, true);
  }

  // Returns true when sendResponse will be called later, as a runtime.onMessage listener does.
  function handleMessageForMediaStore(messageForHandle, senderForHandle, sendResponseForHandle) {
    var actionForHandle = messageForHandle && messageForHandle.action;
    function replyForHandle(promiseForReply) {
      Promise.resolve(promiseForReply).then(function (answerForReply) {
        sendResponseForHandle(answerForReply);
      }, function (errForReply) {
        sendResponseForHandle({ ok: false, error: (errForReply && errForReply.message) || 'The request failed.' });
      });
      return true;
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaAttachOpen) {
      if (!isFromOwnContentScriptForMediaStore(senderForHandle)) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(openAttachWindowForMediaStore(senderForHandle.tab.id));
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaAttachDone) {
      if (!isFromExtensionPageForMediaStore(senderForHandle, ATTACH_PAGE_PATH_FOR_MEDIA_STORE)) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(attachDoneForMediaStore(messageForHandle));
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaOpenPlayer) {
      if (!isFromOwnContentScriptForMediaStore(senderForHandle) && !(senderForHandle && senderForHandle.id === chrome.runtime.id)) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(openPlayerForMediaStore(messageForHandle.blobId, senderForHandle));
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaDownload) {
      if (!senderForHandle || senderForHandle.id !== chrome.runtime.id) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(downloadForMediaStore(messageForHandle.blobId, senderForHandle));
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaModelList) {
      if (!senderForHandle || senderForHandle.id !== chrome.runtime.id) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(modelListForMediaStore(String(messageForHandle.catalog || ''), messageForHandle.refresh === true));
    }
    if (actionForHandle === ACTIONS_FOR_MEDIA_STORE.mediaModelNote) {
      if (!isFromExtensionPageForMediaStore(senderForHandle, OFFSCREEN_PAGE_PATH_FOR_MEDIA_STORE)) {
        sendResponseForHandle({ ok: false, error: 'Not allowed.' });
        return false;
      }
      return replyForHandle(saveVideoModelNoteForMediaStore(messageForHandle));
    }
    return false;
  }

  // Collects files left by a crash or a closed window, a while after the worker starts so it does
  // not compete with the work that woke it.
  try {
    setTimeout(function () {
      var repoForSweep = repoForMediaStore();
      if (repoForSweep && typeof repoForSweep.sweepMediaFiles === 'function') {
        repoForSweep.sweepMediaFiles().catch(function () {});
      }
    }, 20000);
  } catch (errForSweepTimer) { /* ignore */ }

  nsForMediaStore.mediaStore = {
    ACTIONS: ACTIONS_FOR_MEDIA_STORE,
    ATTACH_PAGE_PATH: ATTACH_PAGE_PATH_FOR_MEDIA_STORE,
    PLAYER_PAGE_PATH: PLAYER_PAGE_PATH_FOR_MEDIA_STORE,
    handles: handlesForMediaStore,
    handleMessage: handleMessageForMediaStore,
    chipForRow: chipForRowForMediaStore,
    modelList: modelListForMediaStore
  };
  globalScopeForMediaStore.ABChatBackground = nsForMediaStore;
})();

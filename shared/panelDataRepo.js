// Content-script proxy. Delegates all calls to background/panelDataRepoImpl.js via chrome.runtime.sendMessage.
// Do not load this file in the service worker — use background/panelDataRepoImpl.js there instead.
// When adding a new function to background/panelDataRepoImpl.js, add a matching entry here and in background/dbHandler.js (if it needs special handling like seedIfEmpty).
(function () {
  var globalScopeForPanelDataRepo = globalThis;
  var nsForPanelDataRepo = globalScopeForPanelDataRepo.ABChatShared || {};

  // Per-tab stable identifier. Stamped into every dbOp so the service worker
  // can include it in the cross-tab DB signal, letting the originating tab
  // skip its own echo (storage.onChanged fires on the writer too).
  // Mirrors the pattern used by panelStateSync for UI-state sync.
  function getSourceIdForPanelDataRepo() {
    var globalKeyForSourceId = '__abchatDbSyncSourceId';
    if (globalScopeForPanelDataRepo[globalKeyForSourceId]) {
      return globalScopeForPanelDataRepo[globalKeyForSourceId];
    }
    var sourceIdForPanelDataRepo = '';
    try {
      sourceIdForPanelDataRepo = sessionStorage.getItem('abchat_db_sync_source_id') || '';
    } catch (errorForPanelDataRepo) {
      sourceIdForPanelDataRepo = '';
    }
    if (!sourceIdForPanelDataRepo) {
      sourceIdForPanelDataRepo = 'db_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2);
      try { sessionStorage.setItem('abchat_db_sync_source_id', sourceIdForPanelDataRepo); } catch (e) {}
    }
    globalScopeForPanelDataRepo[globalKeyForSourceId] = sourceIdForPanelDataRepo;
    return sourceIdForPanelDataRepo;
  }

  function sendDbOpForPanelDataRepo(fn, args) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage(
        { action: 'dbOp', fn: fn, args: args || [], sourceId: getSourceIdForPanelDataRepo() },
        function (response) {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message || 'DB operation failed'));
            return;
          }
          if (!response || !response.ok) {
            reject(new Error(response && response.error ? response.error : 'DB operation failed'));
            return;
          }
          resolve(response.result);
        }
      );
    });
  }

  // A stored file can be past the 64 MiB one extension message may carry (a 50 MB file is about 70
  // million characters as a dataUrl), so neither its write nor its read may go in one message.
  // These two functions are the only place the proxy deals with that, so every caller of
  // createAttachmentBlob and getAttachmentBlob is covered.

  function runtimeAnswerForPanelDataRepo(messageForAnswer) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(messageForAnswer, function (answer) {
          if (chrome.runtime.lastError) { resolve(null); return; }
          resolve(answer || null);
        });
      } catch (err) {
        resolve(null);
      }
    });
  }

  // The large text fields go ahead as transfers (shared/byteTransfer.js), and background/dbHandler.js
  // puts them back before the row is written.
  async function createAttachmentBlobForPanelDataRepo(input) {
    var transferForCreate = (globalScopeForPanelDataRepo.ABChatShared || {}).byteTransfer;
    var packedForCreate = transferForCreate && typeof transferForCreate.packFields === 'function'
      ? await transferForCreate.packFields(input, ['dataUrl', 'textContent', 'inlineText'], { to: 'worker', sendMessage: runtimeAnswerForPanelDataRepo })
      : input;
    return sendDbOpForPanelDataRepo('createAttachmentBlob', [packedForCreate]);
  }

  // A clip's payload becomes a blob in the worker, so it goes ahead the same way.
  async function createClipForPanelDataRepo(input) {
    var transferForClip = (globalScopeForPanelDataRepo.ABChatShared || {}).byteTransfer;
    var packedForClip = transferForClip && typeof transferForClip.packFields === 'function'
      ? await transferForClip.packFields(input, ['payloadText'], { to: 'worker', sendMessage: runtimeAnswerForPanelDataRepo })
      : input;
    return sendDbOpForPanelDataRepo('createClip', [packedForClip]);
  }

  // background/dbHandler.js leaves a large dataUrl out of the row and says so with dataUrlInSlices;
  // it is then read in slices, each its own message.
  async function getAttachmentBlobForPanelDataRepo(id, options) {
    var rowForGet = await sendDbOpForPanelDataRepo('getAttachmentBlob', [id, options]);
    if (!rowForGet || !rowForGet.dataUrlInSlices) return rowForGet;
    var partsForGet = [];
    var readForGet = 0;
    var totalForGet = Number(rowForGet.dataUrlLength) || 0;
    while (readForGet < totalForGet) {
      var pieceForGet = await sendDbOpForPanelDataRepo('getAttachmentBlobDataUrlSlice', [id, readForGet]);
      if (!pieceForGet || typeof pieceForGet.slice !== 'string' || !pieceForGet.slice.length) {
        throw new Error('The file could not be read whole.');
      }
      partsForGet.push(pieceForGet.slice);
      readForGet += pieceForGet.slice.length;
      totalForGet = Number(pieceForGet.total) || 0;
    }
    var wholeForGet = Object.assign({}, rowForGet);
    delete wholeForGet.dataUrlInSlices;
    wholeForGet.dataUrl = partsForGet.join('');
    return wholeForGet;
  }

  nsForPanelDataRepo.panelDataRepo = {
    listChats:                    function ()                                         { return sendDbOpForPanelDataRepo('listChats',                    []); },
    listChatsMeta:                function ()                                         { return sendDbOpForPanelDataRepo('listChatsMeta',                []); },
    getChat:                      function (id)                                       { return sendDbOpForPanelDataRepo('getChat',                      [id]); },
    getChatMeta:                  function (id)                                       { return sendDbOpForPanelDataRepo('getChatMeta',                  [id]); },
    createChat:                   function (input)                                    { return sendDbOpForPanelDataRepo('createChat',                   [input]); },
    updateChat:                   function (id, patch)                                { return sendDbOpForPanelDataRepo('updateChat',                   [id, patch]); },
    deleteChat:                   function (id, protectedBlobIds)                     { return sendDbOpForPanelDataRepo('deleteChat',                   [id, protectedBlobIds]); },
    deleteChats:                  function (ids, protectedBlobIds)                    { return sendDbOpForPanelDataRepo('deleteChats',                  [ids, protectedBlobIds]); },
    listMessagesByChatId:         function (chatId)                                   { return sendDbOpForPanelDataRepo('listMessagesByChatId',         [chatId]); },
    getMessage:                   function (id)                                       { return sendDbOpForPanelDataRepo('getMessage',                   [id]); },
    createMessage:                function (chatId, input, options)                   { return sendDbOpForPanelDataRepo('createMessage',                [chatId, input, options]); },
    updateMessage:                function (id, patch)                                { return sendDbOpForPanelDataRepo('updateMessage',                [id, patch]); },
    bulkReplaceMessagesFromIndex: function (chatId, fromId, replacements, options)    { return sendDbOpForPanelDataRepo('bulkReplaceMessagesFromIndex', [chatId, fromId, replacements, options]); },
    listNotes:                    function (noteType)                                 { return sendDbOpForPanelDataRepo('listNotes',                    [noteType]); },
    createNote:                   function (input)                                    { return sendDbOpForPanelDataRepo('createNote',                   [input]); },
    createClip:                   createClipForPanelDataRepo,
    updateNote:                   function (id, patch, options)                       { return sendDbOpForPanelDataRepo('updateNote',                   [id, patch, options]); },
    deleteNote:                   function (id, protectedBlobIds)                     { return sendDbOpForPanelDataRepo('deleteNote',                   [id, protectedBlobIds]); },
    listNoteVersions:             function (noteId)                                   { return sendDbOpForPanelDataRepo('listNoteVersions',             [noteId]); },
    listTasks:                    function ()                                         { return sendDbOpForPanelDataRepo('listTasks',                    []); },
    createTask:                   function (input)                                    { return sendDbOpForPanelDataRepo('createTask',                   [input]); },
    updateTask:                   function (id, patch, options)                       { return sendDbOpForPanelDataRepo('updateTask',                   [id, patch, options]); },
    toggleTaskCompleted:          function (id, nextCompleted)                        { return sendDbOpForPanelDataRepo('toggleTaskCompleted',          [id, nextCompleted]); },
    deleteTask:                   function (id)                                       { return sendDbOpForPanelDataRepo('deleteTask',                   [id]); },
    listQuestions:                function ()                                         { return sendDbOpForPanelDataRepo('listQuestions',                []); },
    createQuestion:               function (input)                                    { return sendDbOpForPanelDataRepo('createQuestion',               [input]); },
    updateQuestion:               function (id, patch, options)                       { return sendDbOpForPanelDataRepo('updateQuestion',               [id, patch, options]); },
    deleteQuestion:               function (id)                                       { return sendDbOpForPanelDataRepo('deleteQuestion',               [id]); },
    deleteQuestions:              function (ids)                                      { return sendDbOpForPanelDataRepo('deleteQuestions',              [ids]); },
    createAttachmentBlob:         createAttachmentBlobForPanelDataRepo,
    getAttachmentBlob:            getAttachmentBlobForPanelDataRepo,
    getAttachmentBlobDataUrlSlice: function (id, start, length)                       { return sendDbOpForPanelDataRepo('getAttachmentBlobDataUrlSlice', [id, start, length]); },
    findAttachmentBlobByContentHash: function (hash, criteria)                        { return sendDbOpForPanelDataRepo('findAttachmentBlobByContentHash', [hash, criteria]); },
    deleteAttachmentBlob:         function (id)                                       { return sendDbOpForPanelDataRepo('deleteAttachmentBlob',         [id]); },
    deleteAttachmentBlobIfUnreferenced:
                                  function (id, protectedBlobIds)                     { return sendDbOpForPanelDataRepo('deleteAttachmentBlobIfUnreferenced', [id, protectedBlobIds]); },
    updateMediaBlob:              function (id, patch)                                { return sendDbOpForPanelDataRepo('updateMediaBlob',              [id, patch]); },
    sweepMediaFiles:              function ()                                         { return sendDbOpForPanelDataRepo('sweepMediaFiles',              []); },
    clearMediaPending:            function (id)                                       { return sendDbOpForPanelDataRepo('clearMediaPending',            [id]); },
    seedIfEmpty:                  function (data)                                     { return sendDbOpForPanelDataRepo('seedIfEmpty',                  [data]); },
    getNote:                      function (id)                                       { return sendDbOpForPanelDataRepo('getNote',                      [id]); },
    getTask:                      function (id)                                       { return sendDbOpForPanelDataRepo('getTask',                      [id]); },
    getQuestion:                  function (id)                                       { return sendDbOpForPanelDataRepo('getQuestion',                  [id]); },
    pruneOrphanedBlobs:           function (protectedBlobIds)                         { return sendDbOpForPanelDataRepo('pruneOrphanedBlobs',           [protectedBlobIds]); },
    deleteChatsOlderThan:         function (days, protectedBlobIds)                   { return sendDbOpForPanelDataRepo('deleteChatsOlderThan',         [days, protectedBlobIds]); },
    deleteClipsOlderThan:         function (days, protectedBlobIds)                   { return sendDbOpForPanelDataRepo('deleteClipsOlderThan',         [days, protectedBlobIds]); },
    listMacros:                   function (options)                                  { return sendDbOpForPanelDataRepo('listMacros',                   [options]); },
    getMacro:                     function (id)                                       { return sendDbOpForPanelDataRepo('getMacro',                     [id]); },
    getMacroBySlug:               function (slug)                                     { return sendDbOpForPanelDataRepo('getMacroBySlug',               [slug]); },
    createMacro:                  function (input)                                    { return sendDbOpForPanelDataRepo('createMacro',                  [input]); },
    updateMacro:                  function (id, input)                                { return sendDbOpForPanelDataRepo('updateMacro',                  [id, input]); },
    deleteMacro:                  function (id)                                       { return sendDbOpForPanelDataRepo('deleteMacro',                  [id]); },
    addMacroRun:                  function (run)                                      { return sendDbOpForPanelDataRepo('addMacroRun',                  [run]); },
    listMacroRuns:                function (macroId, limit)                           { return sendDbOpForPanelDataRepo('listMacroRuns',                [macroId, limit]); },
    // Cross-tab DB-sync identifier. Receivers compare incoming signal sourceId
    // against this to skip their own echoes. NOT a DB function; the SW handles
    // it via the dbOp envelope, so no entry is required in dbHandler.js.
    getSourceId:                  getSourceIdForPanelDataRepo
  };

  globalScopeForPanelDataRepo.ABChatShared = nsForPanelDataRepo;
})();

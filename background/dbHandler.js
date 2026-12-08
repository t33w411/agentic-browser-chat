(function () {
  var globalScopeForDbHandler = globalThis;
  var nsForDbHandler = globalScopeForDbHandler.ABChatBackground || {};

  function getRepoForDbHandler() {
    return (globalScopeForDbHandler.ABChatShared || {}).panelDataRepo || null;
  }

  function getApiLoggerForDbHandler() {
    return (globalScopeForDbHandler.ABChatContent || {}).apiLogger || null;
  }

  function getPageActionLoggerForDbHandler() {
    return (globalScopeForDbHandler.ABChatContent || {}).pageActionLogger || null;
  }

  async function seedIfEmptyForDbHandler(data) {
    var db = (globalScopeForDbHandler.ABChatShared || {}).db;
    if (!db) throw new Error('Database not ready');

    var chatCount = await db.chats.count();
    var noteCount = await db.notes.count();
    if (chatCount > 0 || noteCount > 0) return { seeded: false };

    var chats     = Array.isArray(data && data.chats)     ? data.chats     : [];
    var notes     = Array.isArray(data && data.notes)     ? data.notes     : [];
    var tasks     = Array.isArray(data && data.tasks)     ? data.tasks     : [];
    var questions = Array.isArray(data && data.questions) ? data.questions : [];

    var hasAttachmentFnForDbHandler = (globalScopeForDbHandler.ABChatShared || {}).messageHasAttachment;
    await db.transaction('rw', [db.chats, db.messages, db.notes, db.tasks, db.questions], async function () {
      for (var i = 0; i < chats.length; i++) {
        var chat = chats[i];
        var msgs = Array.isArray(chat.messages) ? chat.messages : [];
        var chatRecord = Object.assign({}, chat);
        delete chatRecord.messages;
        // seedIfEmpty bypasses createMessage, so derive the attachment flag here.
        chatRecord.hasAttachments = typeof hasAttachmentFnForDbHandler === 'function'
          ? msgs.some(function (mForSeed) { return mForSeed && mForSeed.role !== '_loading' && hasAttachmentFnForDbHandler(mForSeed); })
          : Boolean(chatRecord.hasAttachments);
        await db.chats.add(chatRecord);
        for (var j = 0; j < msgs.length; j++) {
          if (msgs[j] && msgs[j].role !== '_loading') {
            await db.messages.add(msgs[j]);
          }
        }
      }
      for (var k = 0; k < notes.length; k++) {
        await db.notes.add(notes[k]);
      }
      for (var l = 0; l < tasks.length; l++) {
        await db.tasks.add(tasks[l]);
      }
      for (var m = 0; m < questions.length; m++) {
        await db.questions.add(questions[m]);
      }
    });

    return { seeded: true };
  }

  // A stored file can be past the 64 MiB one extension message may carry: a 50 MB file is about 70
  // million characters as a dataUrl. shared/panelDataRepo.js sends a large field of a new row
  // ahead as a transfer (shared/byteTransfer.js), and it is put back here.
  function blobInputWithTransfersForDbHandler(inputForTransfers) {
    var transfer = (globalScopeForDbHandler.ABChatShared || {}).byteTransfer;
    if (!inputForTransfers || !inputForTransfers.__transfers) return inputForTransfers;
    if (!transfer || typeof transfer.unpackFields !== 'function') throw new Error('The file could not be received.');
    return transfer.unpackFields(inputForTransfers, transfer.receiverFor('worker'));
  }

  // Every caller of createAttachmentBlob reads only the new row's id, and a reply carrying the
  // file, or a page's source, would fail the same way the request did, after the row was written.
  function withoutBytesForDbHandler(rowForReply) {
    if (!rowForReply || typeof rowForReply !== 'object') return rowForReply;
    var reply = Object.assign({}, rowForReply);
    reply.hasBytes = typeof rowForReply.dataUrl === 'string' && rowForReply.dataUrl.indexOf('data:') === 0;
    reply.dataUrl = '';
    reply.textContent = '';
    reply.inlineText = '';
    return reply;
  }

  // A row whose dataUrl is longer than this goes back without it, marked dataUrlInSlices, and the
  // proxy reads the dataUrl with getAttachmentBlobDataUrlSlice. The rest of a row is bounded (a
  // parsed file's text is at most 5 million characters, an HTML page's source 16 MB), so a row
  // under it fits one message.
  var WHOLE_ROW_MAX_DATA_URL_CHARS_FOR_DB_HANDLER = 16 * 1024 * 1024;
  function rowForReplyForDbHandler(rowForSlices) {
    if (!rowForSlices || typeof rowForSlices !== 'object' || typeof rowForSlices.dataUrl !== 'string') return rowForSlices;
    if (rowForSlices.dataUrl.length <= WHOLE_ROW_MAX_DATA_URL_CHARS_FOR_DB_HANDLER) return rowForSlices;
    var reply = Object.assign({}, rowForSlices);
    reply.hasBytes = true;
    reply.dataUrlLength = rowForSlices.dataUrl.length;
    reply.dataUrlInSlices = true;
    reply.dataUrl = '';
    return reply;
  }

  async function handleDbOpForDbHandler(msg, sendResponse) {
    var fn   = msg && typeof msg.fn === 'string' ? msg.fn : '';
    var args = Array.isArray(msg && msg.args)    ? msg.args : [];

    if (fn === 'seedIfEmpty') {
      try {
        var seedResult = await seedIfEmptyForDbHandler(args[0]);
        sendResponse({ ok: true, result: seedResult });
      } catch (errForSeed) {
        sendResponse({ ok: false, error: errForSeed && errForSeed.message ? errForSeed.message : String(errForSeed) });
      }
      return;
    }

    var repo = getRepoForDbHandler();
    if (!repo || typeof repo[fn] !== 'function') {
      sendResponse({ ok: false, error: 'Unknown DB function: ' + fn });
      return;
    }

    if (fn === 'createAttachmentBlob') {
      try {
        var createdForDbHandler = await repo.createAttachmentBlob(blobInputWithTransfersForDbHandler(args[0]));
        sendResponse({ ok: true, result: withoutBytesForDbHandler(createdForDbHandler) });
      } catch (errForCreate) {
        sendResponse({ ok: false, error: errForCreate && errForCreate.message ? errForCreate.message : String(errForCreate) });
      }
      return;
    }

    // A clip's payload may come ahead as a transfer, like a blob's text. The reply is the clip's
    // row, which holds only an excerpt.
    if (fn === 'createClip') {
      try {
        sendResponse({ ok: true, result: await repo.createClip(blobInputWithTransfersForDbHandler(args[0])) });
      } catch (errForClip) {
        sendResponse({ ok: false, error: errForClip && errForClip.message ? errForClip.message : String(errForClip) });
      }
      return;
    }

    if (fn === 'getAttachmentBlob') {
      try {
        sendResponse({ ok: true, result: rowForReplyForDbHandler(await repo.getAttachmentBlob.apply(repo, args)) });
      } catch (errForGet) {
        sendResponse({ ok: false, error: errForGet && errForGet.message ? errForGet.message : String(errForGet) });
      }
      return;
    }
    try {
      var result = await repo[fn].apply(repo, args);
      sendResponse({ ok: true, result: result });
    } catch (errForDbOp) {
      sendResponse({ ok: false, error: errForDbOp && errForDbOp.message ? errForDbOp.message : String(errForDbOp) });
    }
  }

  async function handleApiLogOpForDbHandler(msg, sendResponse) {
    var fn   = msg && typeof msg.fn === 'string' ? msg.fn : '';
    var args = Array.isArray(msg && msg.args)    ? msg.args : [];

    var logger = getApiLoggerForDbHandler();
    if (!logger || typeof logger[fn] !== 'function') {
      sendResponse({ ok: false, error: 'Unknown apiLogger function: ' + fn });
      return;
    }
    try {
      var result = await logger[fn].apply(logger, args);
      sendResponse({ ok: true, result: result });
    } catch (errForApiLogOp) {
      sendResponse({ ok: false, error: errForApiLogOp && errForApiLogOp.message ? errForApiLogOp.message : String(errForApiLogOp) });
    }
  }

  async function handlePageActionLogOpForDbHandler(msg, sendResponse) {
    var fn   = msg && typeof msg.fn === 'string' ? msg.fn : '';
    var args = Array.isArray(msg && msg.args)    ? msg.args : [];

    var logger = getPageActionLoggerForDbHandler();
    if (!logger || typeof logger[fn] !== 'function') {
      sendResponse({ ok: false, error: 'Unknown pageActionLogger function: ' + fn });
      return;
    }
    try {
      var result = await logger[fn].apply(logger, args);
      sendResponse({ ok: true, result: result });
    } catch (errForPageActionLogOp) {
      sendResponse({ ok: false, error: errForPageActionLogOp && errForPageActionLogOp.message ? errForPageActionLogOp.message : String(errForPageActionLogOp) });
    }
  }

  nsForDbHandler.dbHandler = {
    handleDbOp:    handleDbOpForDbHandler,
    handleApiLogOp: handleApiLogOpForDbHandler,
    handlePageActionLogOp: handlePageActionLogOpForDbHandler
  };

  globalScopeForDbHandler.ABChatBackground = nsForDbHandler;
})();

// Real panelDataRepo implementation for the service worker. Reads and writes ABChatDB via Dexie.
// Loaded only in background/service-worker.js via importScripts — never in content scripts.
// When adding a new function here, also add a matching proxy entry in shared/panelDataRepo.js,
// and add a handler case in background/dbHandler.js if the function needs special routing (e.g. seedIfEmpty).
(function () {
  var globalScopeForPanelDataRepo = globalThis;
  var nsForPanelDataRepo = globalScopeForPanelDataRepo.ABChatShared || {};

  function getDbForPanelDataRepo() {
    return (globalScopeForPanelDataRepo.ABChatShared || {}).db || null;
  }

  function requireDbForPanelDataRepo() {
    var dbForPanelDataRepo = getDbForPanelDataRepo();
    if (!dbForPanelDataRepo) {
      throw new Error('Database not ready');
    }
    return dbForPanelDataRepo;
  }

  function getIsoNowForPanelDataRepo() {
    return new Date().toISOString();
  }

  function getLocalDateStringForPanelDataRepo(dateObjForLocal) {
    var yForLocal = dateObjForLocal.getFullYear();
    var mForLocal = String(dateObjForLocal.getMonth() + 1).padStart(2, '0');
    var dForLocal = String(dateObjForLocal.getDate()).padStart(2, '0');
    return yForLocal + '-' + mForLocal + '-' + dForLocal;
  }

  function normalizeTimestampForPanelDataRepo(rawTimestampForPanelDataRepo, fallbackTimestampForPanelDataRepo) {
    var fallbackForPanelDataRepo = String(fallbackTimestampForPanelDataRepo || getIsoNowForPanelDataRepo());
    if (rawTimestampForPanelDataRepo == null || rawTimestampForPanelDataRepo === '') {
      return fallbackForPanelDataRepo;
    }
    var parsedTimestampForPanelDataRepo = new Date(rawTimestampForPanelDataRepo);
    if (!Number.isFinite(parsedTimestampForPanelDataRepo.getTime())) {
      return fallbackForPanelDataRepo;
    }
    return parsedTimestampForPanelDataRepo.toISOString();
  }

  function normalizeTaskDateTimeForPanelDataRepo(rawDateTimeForPanelDataRepo, fallbackDateTimeForPanelDataRepo) {
    var fallbackForPanelDataRepo = String(fallbackDateTimeForPanelDataRepo || getIsoNowForPanelDataRepo());
    if (rawDateTimeForPanelDataRepo == null || rawDateTimeForPanelDataRepo === '') {
      return fallbackForPanelDataRepo;
    }
    var dateTimeTextForPanelDataRepo = String(rawDateTimeForPanelDataRepo).trim();
    if (!dateTimeTextForPanelDataRepo) {
      return fallbackForPanelDataRepo;
    }

    var parsedDateTimeForPanelDataRepo;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dateTimeTextForPanelDataRepo)) {
      parsedDateTimeForPanelDataRepo = new Date(dateTimeTextForPanelDataRepo);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(dateTimeTextForPanelDataRepo)) {
      parsedDateTimeForPanelDataRepo = new Date(dateTimeTextForPanelDataRepo + 'T00:00');
    } else {
      parsedDateTimeForPanelDataRepo = new Date(dateTimeTextForPanelDataRepo);
    }

    if (!Number.isFinite(parsedDateTimeForPanelDataRepo.getTime())) {
      return fallbackForPanelDataRepo;
    }
    return parsedDateTimeForPanelDataRepo.toISOString();
  }

  function normalizeDateOnlyForPanelDataRepo(rawDateForPanelDataRepo, fallbackDateForPanelDataRepo) {
    var fallbackForPanelDataRepo = String(fallbackDateForPanelDataRepo || getQuestionDueDateForPanelDataRepo());
    if (rawDateForPanelDataRepo == null || rawDateForPanelDataRepo === '') {
      return fallbackForPanelDataRepo;
    }
    var dateTextForPanelDataRepo = String(rawDateForPanelDataRepo).trim();
    if (!dateTextForPanelDataRepo) {
      return fallbackForPanelDataRepo;
    }

    var directMatchForPanelDataRepo = dateTextForPanelDataRepo.match(/^(\d{4}-\d{2}-\d{2})/);
    if (directMatchForPanelDataRepo) {
      return directMatchForPanelDataRepo[1];
    }

    var parsedDateForPanelDataRepo = new Date(dateTextForPanelDataRepo);
    if (!Number.isFinite(parsedDateForPanelDataRepo.getTime())) {
      return fallbackForPanelDataRepo;
    }
    return getLocalDateStringForPanelDataRepo(parsedDateForPanelDataRepo);
  }

  function normalizeTagsForPanelDataRepo(tagsForPanelDataRepo) {
    if (!Array.isArray(tagsForPanelDataRepo)) return [];
    return tagsForPanelDataRepo
      .map(function (tagForPanelDataRepo) {
        return String(tagForPanelDataRepo || '').trim();
      })
      .filter(Boolean);
  }

  function normalizeAttachmentsForPanelDataRepo(attachmentsForPanelDataRepo) {
    if (!Array.isArray(attachmentsForPanelDataRepo)) return [];
    return attachmentsForPanelDataRepo
      .map(function (attachmentForPanelDataRepo) {
        if (!attachmentForPanelDataRepo || typeof attachmentForPanelDataRepo !== 'object') {
          return null;
        }
        var parsedRefIdForAttach = Number(attachmentForPanelDataRepo.refId);
        return {
          name: String(attachmentForPanelDataRepo.name || ''),
          refId: Number.isFinite(parsedRefIdForAttach) ? parsedRefIdForAttach : null
        };
      })
      .filter(Boolean);
  }

  function normalizeMcqOptionsForPanelDataRepo(optionsForPanelDataRepo) {
    if (!Array.isArray(optionsForPanelDataRepo)) return [];
    return optionsForPanelDataRepo
      .map(function (optionForPanelDataRepo) {
        if (!optionForPanelDataRepo || typeof optionForPanelDataRepo !== 'object') {
          return null;
        }
        return {
          text: String(optionForPanelDataRepo.text || ''),
          isCorrect: Boolean(optionForPanelDataRepo.isCorrect)
        };
      })
      .filter(Boolean);
  }

  function normalizeAlternativeAnswersForPanelDataRepo(alternativesForPanelDataRepo) {
    if (!Array.isArray(alternativesForPanelDataRepo)) return [];
    return alternativesForPanelDataRepo
      .map(function (answerForPanelDataRepo) {
        return String(answerForPanelDataRepo || '').trim();
      })
      .filter(Boolean);
  }

  function getTomorrowIsoForPanelDataRepo() {
    return new Date(Date.now() + 86400000).toISOString();
  }

  function getTomorrowMinusHourIsoForPanelDataRepo() {
    return new Date(Date.now() + 82800000).toISOString();
  }

  function getQuestionDueDateForPanelDataRepo() {
    return getLocalDateStringForPanelDataRepo(new Date(Date.now() + 2 * 86400000));
  }

  function normalizeChatTypeForPanelDataRepo(rawTypeForPanelDataRepo) {
    return rawTypeForPanelDataRepo === 'quickq' ? 'quickq' : 'chat';
  }

  function normalizeChatTimestampForPanelDataRepo(rawTimestampForPanelDataRepo, fallbackTimestampForPanelDataRepo) {
    return normalizeTimestampForPanelDataRepo(rawTimestampForPanelDataRepo, fallbackTimestampForPanelDataRepo);
  }

  function normalizeMessageRoleForPanelDataRepo(rawRoleForPanelDataRepo) {
    var roleForPanelDataRepo = String(rawRoleForPanelDataRepo || '').trim();
    if (!roleForPanelDataRepo) return 'user';
    return roleForPanelDataRepo;
  }

  function normalizeMessageChipsForPanelDataRepo(chipsForPanelDataRepo) {
    if (!Array.isArray(chipsForPanelDataRepo)) return [];
    return chipsForPanelDataRepo
      .map(function (chipForPanelDataRepo) {
        if (!chipForPanelDataRepo || typeof chipForPanelDataRepo !== 'object') return null;
        var typeForPanelDataRepo = String(chipForPanelDataRepo.type || '').trim();
        var labelForPanelDataRepo = String(chipForPanelDataRepo.label || '').trim();
        if (!typeForPanelDataRepo || !labelForPanelDataRepo) return null;
        var parsedRefIdForPanelDataRepo = Number(chipForPanelDataRepo.refId);
        return {
          type: typeForPanelDataRepo,
          label: labelForPanelDataRepo,
          content: String(chipForPanelDataRepo.content || ''),
          mimeType: String(chipForPanelDataRepo.mimeType || ''),
          refId: Number.isFinite(parsedRefIdForPanelDataRepo) ? parsedRefIdForPanelDataRepo : null,
          size: Number.isFinite(Number(chipForPanelDataRepo.size)) ? Number(chipForPanelDataRepo.size) : 0,
          kind: String(chipForPanelDataRepo.kind || ''),
          pageUrl: String(chipForPanelDataRepo.pageUrl || ''),
          pageTitle: String(chipForPanelDataRepo.pageTitle || ''),
          elementSelector: String(chipForPanelDataRepo.elementSelector || ''),
          htmlFormat: String(chipForPanelDataRepo.htmlFormat || ''),
          frameUrl: String(chipForPanelDataRepo.frameUrl || ''),
          sourceHash: String(chipForPanelDataRepo.sourceHash || '')
        };
      })
      .filter(Boolean);
  }

  // Whether a message carries a file-type chip or an embedded generated image/document.
  // Defined once in shared/db.js (loaded before this file in the service worker) so the
  // upgrade backfill, seeding, and runtime writes all share one predicate.
  function messageHasAttachmentForPanelDataRepo(messageForPanelDataRepo) {
    var sharedNsForPanelDataRepo = globalThis.ABChatShared || {};
    return typeof sharedNsForPanelDataRepo.messageHasAttachment === 'function'
      ? sharedNsForPanelDataRepo.messageHasAttachment(messageForPanelDataRepo)
      : false;
  }

  // A video or audio row's details. Its bytes are not in the row: they are the OPFS file named for
  // the row's id (shared/mediaFiles.js). poster is a small JPEG of an early frame for the chat card.
  var MEDIA_KINDS_FOR_PANEL_DATA_REPO = { video: true, audio: true, generated_video: true, generated_audio: true };
  var MAX_POSTER_CHARS_FOR_PANEL_DATA_REPO = 400000;
  // A made video keeps the plan it was made from, so the agent can change and remake it later.
  // The plan names other blobs, but it is not a reference: a recipe whose sources are pruned says
  // so, rather than pinning every clip it names after their chats are deleted.
  var MAX_PLAN_CHARS_FOR_PANEL_DATA_REPO = 100000;
  function planCopyForPanelDataRepo(planForCopy) {
    if (!planForCopy || typeof planForCopy !== 'object' || Array.isArray(planForCopy)) return null;
    var textForPlan = '';
    try { textForPlan = JSON.stringify(planForCopy); } catch (errForPlan) { return null; }
    if (!textForPlan || textForPlan.length > MAX_PLAN_CHARS_FOR_PANEL_DATA_REPO) return null;
    return JSON.parse(textForPlan);
  }
  function normalizeMediaInfoForPanelDataRepo(mediaForNormalize) {
    if (!mediaForNormalize || typeof mediaForNormalize !== 'object') return null;
    function nonNegativeForMedia(valueForNumber) {
      var numberForMedia = Number(valueForNumber);
      return Number.isFinite(numberForMedia) && numberForMedia > 0 ? numberForMedia : 0;
    }
    var posterForMedia = typeof mediaForNormalize.poster === 'string'
      && mediaForNormalize.poster.indexOf('data:image/') === 0
      && mediaForNormalize.poster.length <= MAX_POSTER_CHARS_FOR_PANEL_DATA_REPO
      ? mediaForNormalize.poster : '';
    var normalizedForMedia = {
      duration: nonNegativeForMedia(mediaForNormalize.duration),
      width: Math.round(nonNegativeForMedia(mediaForNormalize.width)),
      height: Math.round(nonNegativeForMedia(mediaForNormalize.height)),
      fps: nonNegativeForMedia(mediaForNormalize.fps),
      hasVideo: Boolean(mediaForNormalize.hasVideo),
      hasAudio: Boolean(mediaForNormalize.hasAudio),
      videoCodec: String(mediaForNormalize.videoCodec || '').slice(0, 60),
      audioCodec: String(mediaForNormalize.audioCodec || '').slice(0, 60),
      source: String(mediaForNormalize.source || '').slice(0, 40),
      model: String(mediaForNormalize.model || '').slice(0, 200),
      prompt: String(mediaForNormalize.prompt || '').slice(0, 2000),
      poster: posterForMedia
    };
    var planForMedia = planCopyForPanelDataRepo(mediaForNormalize.plan);
    if (planForMedia) normalizedForMedia.plan = planForMedia;
    return normalizedForMedia;
  }

  // Speech in a media file, with a time for each word: words are [text, start, end] and segments
  // [start, end, text], in seconds from the start of the file.
  var MAX_TRANSCRIPT_WORDS_FOR_PANEL_DATA_REPO = 80000;
  var MAX_TRANSCRIPT_SEGMENTS_FOR_PANEL_DATA_REPO = 8000;
  function normalizeTranscriptForPanelDataRepo(transcriptForNormalize) {
    if (!transcriptForNormalize || typeof transcriptForNormalize !== 'object') return null;
    function timeForTranscript(valueForTime) {
      var numberForTime = Number(valueForTime);
      return Number.isFinite(numberForTime) && numberForTime >= 0 ? Math.round(numberForTime * 1000) / 1000 : 0;
    }
    var wordsForTranscript = (Array.isArray(transcriptForNormalize.words) ? transcriptForNormalize.words : [])
      .slice(0, MAX_TRANSCRIPT_WORDS_FOR_PANEL_DATA_REPO)
      .filter(function (wordForTranscript) { return Array.isArray(wordForTranscript) && String(wordForTranscript[0] || '').trim(); })
      .map(function (wordForTranscript) {
        return [String(wordForTranscript[0]).slice(0, 80), timeForTranscript(wordForTranscript[1]), timeForTranscript(wordForTranscript[2])];
      });
    var segmentsForTranscript = (Array.isArray(transcriptForNormalize.segments) ? transcriptForNormalize.segments : [])
      .slice(0, MAX_TRANSCRIPT_SEGMENTS_FOR_PANEL_DATA_REPO)
      .filter(function (segmentForTranscript) { return Array.isArray(segmentForTranscript); })
      .map(function (segmentForTranscript) {
        return [timeForTranscript(segmentForTranscript[0]), timeForTranscript(segmentForTranscript[1]), String(segmentForTranscript[2] || '').slice(0, 2000)];
      });
    return {
      model: String(transcriptForNormalize.model || '').slice(0, 200),
      language: String(transcriptForNormalize.language || '').slice(0, 20),
      source: String(transcriptForNormalize.source || '').slice(0, 40),
      words: wordsForTranscript,
      segments: segmentsForTranscript,
      createdAt: normalizeTimestampForPanelDataRepo(transcriptForNormalize.createdAt, getIsoNowForPanelDataRepo())
    };
  }

  function normalizeAttachmentBlobRecordForPanelDataRepo(blobInputForPanelDataRepo) {
    var inputForPanelDataRepo = blobInputForPanelDataRepo || {};
    var recordForPanelDataRepo = normalizeBaseAttachmentBlobRecordForPanelDataRepo(inputForPanelDataRepo);
    // Only media rows carry these, so every other row keeps the shape it always had.
    if (MEDIA_KINDS_FOR_PANEL_DATA_REPO[recordForPanelDataRepo.kind]) {
      recordForPanelDataRepo.mediaState = inputForPanelDataRepo.mediaState === 'ready' ? 'ready' : 'writing';
      recordForPanelDataRepo.media = normalizeMediaInfoForPanelDataRepo(inputForPanelDataRepo.media) || normalizeMediaInfoForPanelDataRepo({});
      recordForPanelDataRepo.transcript = normalizeTranscriptForPanelDataRepo(inputForPanelDataRepo.transcript);
    }
    return recordForPanelDataRepo;
  }

  function normalizeBaseAttachmentBlobRecordForPanelDataRepo(inputForPanelDataRepo) {
    return {
      name: String(inputForPanelDataRepo.name || ''),
      kind: String(inputForPanelDataRepo.kind || ''),
      mimeType: String(inputForPanelDataRepo.mimeType || ''),
      size: Number.isFinite(Number(inputForPanelDataRepo.size)) ? Number(inputForPanelDataRepo.size) : 0,
      dataUrl: String(inputForPanelDataRepo.dataUrl || ''),
      // textContent is the whole extracted document. inlineText is the excerpt the context layer
      // sends; when inlineTruncated is set, the rest is still here in textContent and is reachable
      // through read(type:"attachment") paging or eval's blob_ids. Blobs written before excerpts
      // existed have an empty inlineText, and readers fall back to textContent.
      textContent: String(inputForPanelDataRepo.textContent || ''),
      inlineText: String(inputForPanelDataRepo.inlineText || ''),
      inlineTruncated: Boolean(inputForPanelDataRepo.inlineTruncated),
      inlineNote: String(inputForPanelDataRepo.inlineNote || ''),
      // Whether textContent itself is short of the document, as opposed to inlineTruncated, which
      // is only about the excerpt. Recorded so a reused row can report the same thing the original
      // attach did instead of quietly presenting a cut document as whole.
      truncated: Boolean(inputForPanelDataRepo.truncated),
      truncationNote: String(inputForPanelDataRepo.truncationNote || ''),
      // SHA-256 of the source bytes, present only when this row is safe to reuse for a later
      // attachment of the same file. Empty means "parse again": either the bytes were never
      // hashed, or the parse left content it could not recover and must not be served forever.
      contentHash: String(inputForPanelDataRepo.contentHash || ''),
      createdAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, getIsoNowForPanelDataRepo())
    };
  }

  function normalizePageContextForPanelDataRepo(pageContextInputForPanelDataRepo) {
    if (!pageContextInputForPanelDataRepo || typeof pageContextInputForPanelDataRepo !== 'object') return null;
    var urlForPageContext = String(pageContextInputForPanelDataRepo.url || '').trim().slice(0, 2048);
    if (!urlForPageContext) return null;
    var titleForPageContext = String(pageContextInputForPanelDataRepo.title || '').trim().slice(0, 512);
    return { url: urlForPageContext, title: titleForPageContext };
  }

  // page_layout's record of what one tool call changed on the page, kept on its tool message for the
  // chat's per-reply Apply and Undo buttons. Only the envelope is checked here; the page runtime
  // checks every change again before it replays one. A malformed or oversized record is dropped
  // whole rather than cut, since a cut record could replay part of a change.
  var MAX_PAGE_CHANGES_CHARS_FOR_PANEL_DATA_REPO = 64000;
  function normalizePageChangesForPanelDataRepo(valueForPageChanges) {
    if (!valueForPageChanges || typeof valueForPageChanges !== 'object' || Array.isArray(valueForPageChanges)) return undefined;
    var opForPageChanges = valueForPageChanges.op;
    if (opForPageChanges !== 'apply' && opForPageChanges !== 'undo' && opForPageChanges !== 'reset') return undefined;
    var jsonForPageChanges;
    try { jsonForPageChanges = JSON.stringify(valueForPageChanges); } catch (errForPageChanges) { return undefined; }
    if (!jsonForPageChanges || jsonForPageChanges.length > MAX_PAGE_CHANGES_CHARS_FOR_PANEL_DATA_REPO) return undefined;
    return JSON.parse(jsonForPageChanges);
  }

  // The blob ids of the pictures a generated document holds, kept on its display-only message so
  // the chat can leave out a generated image the document already shows. A document holds at most
  // 50 different pictures.
  var MAX_PICTURE_BLOB_IDS_FOR_PANEL_DATA_REPO = 50;
  function normalizePictureBlobIdsForPanelDataRepo(valueForPictureIds) {
    if (!Array.isArray(valueForPictureIds)) return undefined;
    var idsForPictures = [];
    valueForPictureIds.forEach(function (rawIdForPicture) {
      var idForPicture = Number(rawIdForPicture);
      if (Number.isInteger(idForPicture) && idForPicture > 0 && idsForPictures.indexOf(idForPicture) === -1) idsForPictures.push(idForPicture);
    });
    return idsForPictures.length ? idsForPictures.slice(0, MAX_PICTURE_BLOB_IDS_FOR_PANEL_DATA_REPO) : undefined;
  }

  // A reasoning effort level from OpenRouter's model list ("high", "xhigh", "none"), or '' for the
  // model's default. The pattern matches the one in panel/panelReasoningEffort.js and only keeps
  // junk out; a new level OpenRouter adds still passes.
  function normalizeReasoningEffortForPanelDataRepo(valueForEffort) {
    var textForEffort = typeof valueForEffort === 'string' ? valueForEffort.trim().toLowerCase() : '';
    return /^[a-z][a-z0-9_-]{0,23}$/.test(textForEffort) ? textForEffort : '';
  }

  // An error notice's kind, such as "key-refused", or ''. The list of kinds lives in
  // agent/apiErrorKinds.js, which the worker does not load, so this only keeps junk out; the panel
  // shows nothing for a kind it has no hint for.
  function normalizeErrorKindForPanelDataRepo(valueForErrorKind) {
    var textForErrorKind = typeof valueForErrorKind === 'string' ? valueForErrorKind.trim() : '';
    return /^[a-z][a-z0-9-]{0,39}$/.test(textForErrorKind) ? textForErrorKind : '';
  }

  // A user message that ended a guided step carries the comparison the agent loop turns into a note
  // on it. The shape is agent/pageGuideRules.js's, which the worker imports before this file. null on
  // every other message, and on a record that is not a step's.
  function normalizeGuideStepForPanelDataRepo(valueForGuideStep) {
    var rulesForGuideStep = (globalThis.ABChatAgent || {}).pageGuideRules;
    if (!rulesForGuideStep || typeof rulesForGuideStep.normalizeGuideStep !== 'function') return null;
    return rulesForGuideStep.normalizeGuideStep(valueForGuideStep);
  }

  function normalizeMacroRepairForPanelDataRepo(valueForMacroRepair) {
    var rulesForMacroRepair = (globalThis.ABChatAgent || {}).macroRules;
    if (!rulesForMacroRepair || typeof rulesForMacroRepair.normalizeRepairLink !== 'function') return null;
    return rulesForMacroRepair.normalizeRepairLink(valueForMacroRepair);
  }

  function normalizeMessageRecordForPanelDataRepo(chatIdForPanelDataRepo, messageInputForPanelDataRepo, fallbackTimestampForPanelDataRepo) {
    var inputForPanelDataRepo = messageInputForPanelDataRepo || {};
    var normalizedRoleForPanelDataRepo = normalizeMessageRoleForPanelDataRepo(inputForPanelDataRepo.role);
    var normalizedContentForPanelDataRepo = String(inputForPanelDataRepo.content || '');
    var hasMdForPanelDataRepo = inputForPanelDataRepo.md != null;
    var normalizedMdForPanelDataRepo = hasMdForPanelDataRepo
      ? String(inputForPanelDataRepo.md)
      : (normalizedRoleForPanelDataRepo === 'user' ? normalizedContentForPanelDataRepo : '');
    return {
      chatId: Number(chatIdForPanelDataRepo),
      role: normalizedRoleForPanelDataRepo,
      content: normalizedContentForPanelDataRepo,
      md: normalizedMdForPanelDataRepo,
      chips: normalizeMessageChipsForPanelDataRepo(inputForPanelDataRepo.chips),
      pageContext: normalizePageContextForPanelDataRepo(inputForPanelDataRepo.pageContext),
      tool_calls: Array.isArray(inputForPanelDataRepo.tool_calls) ? inputForPanelDataRepo.tool_calls : undefined,
      tool_call_id: inputForPanelDataRepo.tool_call_id != null ? String(inputForPanelDataRepo.tool_call_id) : undefined,
      pageChanges: normalizePageChangesForPanelDataRepo(inputForPanelDataRepo.pageChanges),
      pictureBlobIds: normalizePictureBlobIdsForPanelDataRepo(inputForPanelDataRepo.pictureBlobIds),
      isHidden: Boolean(inputForPanelDataRepo.isHidden),
      usagePromptTokens: Number.isFinite(Number(inputForPanelDataRepo.usagePromptTokens)) ? Number(inputForPanelDataRepo.usagePromptTokens) : 0,
      usageCompletionTokens: Number.isFinite(Number(inputForPanelDataRepo.usageCompletionTokens)) ? Number(inputForPanelDataRepo.usageCompletionTokens) : 0,
      usageTotalTokens: Number.isFinite(Number(inputForPanelDataRepo.usageTotalTokens)) ? Number(inputForPanelDataRepo.usageTotalTokens) : 0,
      usageReasoningTokens: Number.isFinite(Number(inputForPanelDataRepo.usageReasoningTokens)) ? Number(inputForPanelDataRepo.usageReasoningTokens) : 0,
      usageCost: Number.isFinite(Number(inputForPanelDataRepo.usageCost)) ? Number(inputForPanelDataRepo.usageCost) : 0,
      searchSources: Array.isArray(inputForPanelDataRepo.searchSources)
        ? inputForPanelDataRepo.searchSources.map(function(s) {
            // A source marked read is a page web_fetch read, not only a search hit. The Sources list groups by it.
            return { url: String((s && s.url) || ''), title: String((s && s.title) || ''), read: Boolean(s && s.read === true) };
          }).filter(function(s) { return Boolean(s.url); })
        : [],
      incomplete: Boolean(inputForPanelDataRepo.incomplete),
      systemNotice: Boolean(inputForPanelDataRepo.systemNotice),
      // On an error notice, the failed request's kind (agent/apiErrorKinds.js). The panel shows that
      // error's fix under the notice from it; a copy that drops it loses the fix on reload.
      errorKind: normalizeErrorKindForPanelDataRepo(inputForPanelDataRepo.errorKind),
      displayOnly: Boolean(inputForPanelDataRepo.displayOnly),
      // A user message sent with Deep research on. The agent loop reads it from here.
      research: inputForPanelDataRepo.research === true,
      // A user message that answers Deep research questions, saved by the agent loop when its run
      // starts. Its research note says not to ask again, so a copy that drops it changes that message.
      researchAnswer: inputForPanelDataRepo.researchAnswer === true,
      // A reply that asked Deep research questions. The loop reads it to make the next user message
      // their answer; a copy that drops it turns that answer into an ordinary message.
      researchQuestions: inputForPanelDataRepo.researchQuestions === true,
      // The browser tab a user message was sent from, saved by the agent loop when its run starts.
      // The loop rebuilds the message's tab note from it in every later request; a copy that drops
      // it changes that message's text and the provider's prompt cache stops matching there.
      sentFromTabId: (typeof inputForPanelDataRepo.sentFromTabId === 'number' && Number.isInteger(inputForPanelDataRepo.sentFromTabId) && inputForPanelDataRepo.sentFromTabId > 0)
        ? inputForPanelDataRepo.sentFromTabId
        : 0,
      // The reasoning effort the request for an assistant reply asked for, '' for the model default.
      // A cost in a transcript reads differently at Max than at the default.
      reasoningEffort: normalizeReasoningEffortForPanelDataRepo(inputForPanelDataRepo.reasoningEffort),
      // The loop rebuilds this message's guide note from it in every later request, so a copy that
      // drops it changes the message and the provider's prompt cache stops matching there.
      guideStep: normalizeGuideStepForPanelDataRepo(inputForPanelDataRepo.guideStep),
      // A user message sent while the chat's Guide me switch was on, saved by the agent loop when its
      // run starts. The loop adds the Guide me note from it in every later request and refuses page
      // actions in its run; a copy that drops it turns those off for that message.
      guideMe: inputForPanelDataRepo.guideMe === true,
      // On the message "Let the agent finish" filled: which macro failed and where, so the chat's
      // reply can update that macro. A copy that drops it leaves only Save as macro, which makes a
      // second macro from the steps after the failure.
      macroRepair: normalizeMacroRepairForPanelDataRepo(inputForPanelDataRepo.macroRepair),
      createdAt: normalizeChatTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, fallbackTimestampForPanelDataRepo || getIsoNowForPanelDataRepo())
    };
  }

  function sortMessagesForPanelDataRepo(messagesForPanelDataRepo) {
    messagesForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      var aTimeForPanelDataRepo = new Date(aForPanelDataRepo.createdAt || 0).getTime();
      var bTimeForPanelDataRepo = new Date(bForPanelDataRepo.createdAt || 0).getTime();
      if (!Number.isFinite(aTimeForPanelDataRepo)) aTimeForPanelDataRepo = 0;
      if (!Number.isFinite(bTimeForPanelDataRepo)) bTimeForPanelDataRepo = 0;
      if (aTimeForPanelDataRepo !== bTimeForPanelDataRepo) return aTimeForPanelDataRepo - bTimeForPanelDataRepo;
      return Number(aForPanelDataRepo.id || 0) - Number(bForPanelDataRepo.id || 0);
    });
    return messagesForPanelDataRepo;
  }

  async function listMessagesByChatIdForPanelDataRepo(chatIdForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericChatIdForPanelDataRepo = Number(chatIdForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    var messagesForPanelDataRepo = await dbForPanelDataRepo.messages
      .where('chatId')
      .equals(numericChatIdForPanelDataRepo)
      .toArray();
    return sortMessagesForPanelDataRepo(messagesForPanelDataRepo);
  }

  async function listChatsForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var chatsForPanelDataRepo = await dbForPanelDataRepo.chats.toArray();
    chatsForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      return new Date(bForPanelDataRepo.updatedAt || 0) - new Date(aForPanelDataRepo.updatedAt || 0);
    });
    for (var iForPanelDataRepo = 0; iForPanelDataRepo < chatsForPanelDataRepo.length; iForPanelDataRepo++) {
      var chatForPanelDataRepo = chatsForPanelDataRepo[iForPanelDataRepo];
      chatForPanelDataRepo.messages = await listMessagesByChatIdForPanelDataRepo(chatForPanelDataRepo.id);
    }
    return chatsForPanelDataRepo;
  }

  // Returns all chats sorted by updatedAt descending, without fetching their messages
  // from the messages table. Used at startup so the panel loads metadata only and
  // defers message fetching to the first time each chat is opened.
  // SCALABILITY: do not replace calls to this with listChats() at startup; listChats()
  // joins the messages table and would load all message data into memory at once.
  async function listChatsMetaForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var chatsForPanelDataRepo = await dbForPanelDataRepo.chats.toArray();
    chatsForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      return new Date(bForPanelDataRepo.updatedAt || 0) - new Date(aForPanelDataRepo.updatedAt || 0);
    });
    return chatsForPanelDataRepo;
  }

  async function getChatForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericChatIdForPanelDataRepo = Number(idForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    var chatForPanelDataRepo = await dbForPanelDataRepo.chats.get(numericChatIdForPanelDataRepo);
    if (!chatForPanelDataRepo) {
      throw new Error('Item not found: chat ' + numericChatIdForPanelDataRepo);
    }
    chatForPanelDataRepo.messages = await listMessagesByChatIdForPanelDataRepo(numericChatIdForPanelDataRepo);
    return chatForPanelDataRepo;
  }

  // Per-id chat metadata fetcher, no messages join. Used by the cross-tab
  // incremental-ops apply path on receiver tabs that aren't viewing the chat
  // being updated — they only need the row to update the sidebar entry, not
  // the message stream. Saves a wasted listMessagesByChatId round-trip per
  // cross-tab chat-row mutation when the receiver has a different active chat.
  async function getChatMetaForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericChatIdForPanelDataRepo = Number(idForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    var chatForPanelDataRepo = await dbForPanelDataRepo.chats.get(numericChatIdForPanelDataRepo);
    if (!chatForPanelDataRepo) {
      throw new Error('Item not found: chat ' + numericChatIdForPanelDataRepo);
    }
    return chatForPanelDataRepo;
  }

  function normalizeCompactedThroughMessageIdForPanelDataRepo(rawIdForPanelDataRepo) {
    if (rawIdForPanelDataRepo == null) return null;
    var numericIdForPanelDataRepo = Number(rawIdForPanelDataRepo);
    if (Number.isFinite(numericIdForPanelDataRepo)) return numericIdForPanelDataRepo;
    var stringIdForPanelDataRepo = String(rawIdForPanelDataRepo).trim();
    return stringIdForPanelDataRepo ? stringIdForPanelDataRepo : null;
  }

  // The skills compaction found read in folded turns: { slug, id, title } each. The compactor caps
  // and orders the list; this keeps only well-formed entries, so a bad write cannot reach the prompt.
  function normalizeCompactionSkillsReadForPanelDataRepo(rawListForPanelDataRepo) {
    if (!Array.isArray(rawListForPanelDataRepo)) return [];
    var keptForPanelDataRepo = [];
    for (var iForPanelDataRepo = 0; iForPanelDataRepo < rawListForPanelDataRepo.length && keptForPanelDataRepo.length < 50; iForPanelDataRepo++) {
      var entryForPanelDataRepo = rawListForPanelDataRepo[iForPanelDataRepo];
      if (!entryForPanelDataRepo || typeof entryForPanelDataRepo !== 'object') continue;
      var slugForPanelDataRepo = typeof entryForPanelDataRepo.slug === 'string' ? entryForPanelDataRepo.slug.trim().slice(0, 60) : '';
      var idForPanelDataRepo = Number(entryForPanelDataRepo.id);
      if (!Number.isInteger(idForPanelDataRepo) || idForPanelDataRepo <= 0) idForPanelDataRepo = 0;
      if (!slugForPanelDataRepo && !idForPanelDataRepo) continue;
      keptForPanelDataRepo.push({
        slug: slugForPanelDataRepo,
        id: idForPanelDataRepo,
        title: typeof entryForPanelDataRepo.title === 'string' ? entryForPanelDataRepo.title.trim().slice(0, 120) : ''
      });
    }
    return keptForPanelDataRepo;
  }

  async function createChatForPanelDataRepo(chatInputForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var inputForPanelDataRepo = chatInputForPanelDataRepo || {};
    var nowForPanelDataRepo = getIsoNowForPanelDataRepo();
    var recordForPanelDataRepo = {
      title: String(inputForPanelDataRepo.title || ''),
      summary: String(inputForPanelDataRepo.summary || ''),
      type: normalizeChatTypeForPanelDataRepo(inputForPanelDataRepo.type),
      isPinned: Boolean(inputForPanelDataRepo.isPinned),
      hasAttachments: Boolean(inputForPanelDataRepo.hasAttachments),
      hasCustomTitle: Boolean(inputForPanelDataRepo.hasCustomTitle),
      lastModel: inputForPanelDataRepo.lastModel ? String(inputForPanelDataRepo.lastModel) : '',
      // The chat's reasoning effort, '' for the model default. Written with lastModel.
      lastReasoningEffort: normalizeReasoningEffortForPanelDataRepo(inputForPanelDataRepo.lastReasoningEffort),
      // The chat's Guide me switch. Stays on until the user turns it off; the agent loop copies it onto
      // each user message when that message's run starts.
      guideMe: inputForPanelDataRepo.guideMe === true,
      compactionSummary: String(inputForPanelDataRepo.compactionSummary || ''),
      compactionSkillsRead: normalizeCompactionSkillsReadForPanelDataRepo(inputForPanelDataRepo.compactionSkillsRead),
      compactedThroughMessageId: normalizeCompactedThroughMessageIdForPanelDataRepo(inputForPanelDataRepo.compactedThroughMessageId),
      compactionUpdatedAt: inputForPanelDataRepo.compactionUpdatedAt
        ? normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.compactionUpdatedAt, nowForPanelDataRepo)
        : '',
      createdAt: normalizeChatTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, nowForPanelDataRepo),
      updatedAt: normalizeChatTimestampForPanelDataRepo(inputForPanelDataRepo.updatedAt, nowForPanelDataRepo)
    };
    var chatIdForPanelDataRepo = await dbForPanelDataRepo.chats.add(recordForPanelDataRepo);
    return getChatForPanelDataRepo(chatIdForPanelDataRepo);
  }

  async function updateChatForPanelDataRepo(idForPanelDataRepo, patchForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericChatIdForPanelDataRepo = Number(idForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    var existingForPanelDataRepo = await dbForPanelDataRepo.chats.get(numericChatIdForPanelDataRepo);
    if (!existingForPanelDataRepo) {
      throw new Error('Item not found: chat ' + numericChatIdForPanelDataRepo);
    }
    var patchForUpdate = patchForPanelDataRepo || {};
    var updateForPanelDataRepo = {
      updatedAt: normalizeChatTimestampForPanelDataRepo(patchForUpdate.updatedAt, getIsoNowForPanelDataRepo())
    };
    if (patchForUpdate.title != null) {
      updateForPanelDataRepo.title = String(patchForUpdate.title);
    }
    if (patchForUpdate.summary != null) {
      updateForPanelDataRepo.summary = String(patchForUpdate.summary);
    }
    if (patchForUpdate.type != null) {
      updateForPanelDataRepo.type = normalizeChatTypeForPanelDataRepo(patchForUpdate.type);
    }
    if (patchForUpdate.isPinned != null) {
      updateForPanelDataRepo.isPinned = Boolean(patchForUpdate.isPinned);
    }
    if (patchForUpdate.hasAttachments != null) {
      updateForPanelDataRepo.hasAttachments = Boolean(patchForUpdate.hasAttachments);
    }
    if (patchForUpdate.hasCustomTitle != null) {
      updateForPanelDataRepo.hasCustomTitle = Boolean(patchForUpdate.hasCustomTitle);
    }
    if (patchForUpdate.lastModel != null) {
      updateForPanelDataRepo.lastModel = String(patchForUpdate.lastModel);
    }
    if (patchForUpdate.lastReasoningEffort != null) {
      updateForPanelDataRepo.lastReasoningEffort = normalizeReasoningEffortForPanelDataRepo(patchForUpdate.lastReasoningEffort);
    }
    if (patchForUpdate.guideMe != null) {
      updateForPanelDataRepo.guideMe = patchForUpdate.guideMe === true;
    }
    if (patchForUpdate.compactionSummary != null) {
      updateForPanelDataRepo.compactionSummary = String(patchForUpdate.compactionSummary);
    }
    if (Object.prototype.hasOwnProperty.call(patchForUpdate, 'compactionSkillsRead')) {
      updateForPanelDataRepo.compactionSkillsRead = normalizeCompactionSkillsReadForPanelDataRepo(patchForUpdate.compactionSkillsRead);
    }
    if (Object.prototype.hasOwnProperty.call(patchForUpdate, 'compactedThroughMessageId')) {
      updateForPanelDataRepo.compactedThroughMessageId = normalizeCompactedThroughMessageIdForPanelDataRepo(patchForUpdate.compactedThroughMessageId);
    }
    if (patchForUpdate.compactionUpdatedAt != null) {
      updateForPanelDataRepo.compactionUpdatedAt = normalizeTimestampForPanelDataRepo(patchForUpdate.compactionUpdatedAt, getIsoNowForPanelDataRepo());
    }
    if (existingForPanelDataRepo.createdAt == null || existingForPanelDataRepo.createdAt === '') {
      updateForPanelDataRepo.createdAt = normalizeChatTimestampForPanelDataRepo(existingForPanelDataRepo.createdAt, getIsoNowForPanelDataRepo());
    }
    await dbForPanelDataRepo.chats.update(numericChatIdForPanelDataRepo, updateForPanelDataRepo);
    return getChatForPanelDataRepo(numericChatIdForPanelDataRepo);
  }

  async function deleteChatForPanelDataRepo(idForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericChatIdForPanelDataRepo = Number(idForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.chats, dbForPanelDataRepo.messages, async function () {
      await dbForPanelDataRepo.messages.where('chatId').equals(numericChatIdForPanelDataRepo).delete();
      await dbForPanelDataRepo.chats.delete(numericChatIdForPanelDataRepo);
    });
    await removeChatInputDraftsForPanelDataRepo([numericChatIdForPanelDataRepo]);
    pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo).catch(function () {});
    return true;
  }

  // Bulk sibling of deleteChat for the panel's multi-select delete. Deletes every chat's
  // messages and record in one transaction and runs the orphaned-blob sweep exactly once,
  // rather than one full sweep per chat.
  async function deleteChatsForPanelDataRepo(idsForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericIdsForPanelDataRepo = (Array.isArray(idsForPanelDataRepo) ? idsForPanelDataRepo : [])
      .map(Number)
      .filter(function (idForPanelDataRepo) { return Number.isFinite(idForPanelDataRepo); })
      .filter(function (idForPanelDataRepo, indexForPanelDataRepo, allIdsForPanelDataRepo) {
        return allIdsForPanelDataRepo.indexOf(idForPanelDataRepo) === indexForPanelDataRepo;
      });

    if (numericIdsForPanelDataRepo.length > 0) {
      await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.chats, dbForPanelDataRepo.messages, async function () {
        for (var iForPanelDataRepo = 0; iForPanelDataRepo < numericIdsForPanelDataRepo.length; iForPanelDataRepo++) {
          await dbForPanelDataRepo.messages.where('chatId').equals(numericIdsForPanelDataRepo[iForPanelDataRepo]).delete();
        }
        await dbForPanelDataRepo.chats.bulkDelete(numericIdsForPanelDataRepo);
      });
      await removeChatInputDraftsForPanelDataRepo(numericIdsForPanelDataRepo);
    }

    var pruneResultForPanelDataRepo = await pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo);
    return { deleted: numericIdsForPanelDataRepo.length, blobsDeleted: pruneResultForPanelDataRepo.deleted };
  }

  // Draft keys in chrome.storage.local that carry blob references. Kept in step with the panel
  // constants of the same value: one input draft per chat (chips[].refId) and one key per note
  // being edited (attachments[].refId). The legacy input key remains readable during migration.
  var LEGACY_INPUT_DRAFT_STORAGE_KEY_FOR_PANEL_DATA_REPO = 'abchat_input_draft';
  var INPUT_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO = 'abchat_input_draft_sync:';
  var NOTE_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO = 'abchat_note_draft_sync:';
  var NEW_CHAT_INPUT_DRAFT_SCOPE_FOR_PANEL_DATA_REPO = 'new';

  function removeChatInputDraftsForPanelDataRepo(chatIdsForPanelDataRepo) {
    var keysForDraftRemoval = Array.isArray(chatIdsForPanelDataRepo)
      ? chatIdsForPanelDataRepo.map(Number).filter(function (chatIdForDraftRemoval) {
          return Number.isFinite(chatIdForDraftRemoval) && chatIdForDraftRemoval > 0;
        }).map(function (chatIdForDraftRemoval) {
          return INPUT_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO + String(chatIdForDraftRemoval);
        }).filter(function (keyForDraftRemoval, indexForDraftRemoval, allKeysForDraftRemoval) {
          return allKeysForDraftRemoval.indexOf(keyForDraftRemoval) === indexForDraftRemoval;
        })
      : [];
    if (keysForDraftRemoval.length === 0) return Promise.resolve();
    return new Promise(function (resolveForDraftRemoval) {
      try {
        chrome.storage.local.remove(keysForDraftRemoval, function () {
          resolveForDraftRemoval();
        });
      } catch (errorForDraftRemoval) {
        resolveForDraftRemoval();
      }
    });
  }

  // Reads every key in chrome.storage.local, and rejects when the read fails. It must not resolve
  // {} on failure: an empty store returns {} too, and the blob reference scan would read a failed
  // read as "no drafts" and delete every blob that only a draft holds, such as a file attached to a
  // message not sent yet. chrome.storage reports a failure only through chrome.runtime.lastError.
  function readAllLocalStorageForPanelDataRepo() {
    return new Promise(function (resolveForStorageRead, rejectForStorageRead) {
      try {
        if (typeof chrome === 'undefined' || !chrome || !chrome.storage || !chrome.storage.local) {
          rejectForStorageRead(new Error('chrome.storage.local is not available'));
          return;
        }
        chrome.storage.local.get(null, function (itemsForStorageRead) {
          var lastErrorForStorageRead = chrome.runtime && chrome.runtime.lastError;
          if (lastErrorForStorageRead) {
            rejectForStorageRead(new Error(lastErrorForStorageRead.message || 'chrome.storage.local.get failed'));
            return;
          }
          if (!itemsForStorageRead || typeof itemsForStorageRead !== 'object') {
            rejectForStorageRead(new Error('chrome.storage.local.get returned no items'));
            return;
          }
          resolveForStorageRead(itemsForStorageRead);
        });
      } catch (errForStorageRead) {
        rejectForStorageRead(errForStorageRead);
      }
    });
  }

  // Drops input-draft keys whose chat no longer exists. The blob reference scan below trusts the
  // mere presence of an abchat_input_draft_sync:<id> key, so a draft left behind by a chat that was
  // removed without its draft (a partial delete, or a failed storage.remove) would pin its chips'
  // blobs forever with nothing left to ever collect them. Running this before the reference scan lets
  // the same sweep reclaim those blobs. The unsaved new-chat scope has no chat id and is always kept;
  // a non-numeric or non-positive scope is left alone rather than guessed at.
  async function reconcileOrphanedChatInputDraftsForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var storedItemsForReconcile = await readAllLocalStorageForPanelDataRepo();
    var storedKeysForReconcile = Object.keys(storedItemsForReconcile);
    var candidatesForReconcile = [];
    for (var keyIndexForReconcile = 0; keyIndexForReconcile < storedKeysForReconcile.length; keyIndexForReconcile++) {
      var keyForReconcile = storedKeysForReconcile[keyIndexForReconcile];
      if (keyForReconcile.indexOf(INPUT_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO) !== 0) continue;
      var scopeForReconcile = keyForReconcile.slice(INPUT_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO.length);
      if (scopeForReconcile === NEW_CHAT_INPUT_DRAFT_SCOPE_FOR_PANEL_DATA_REPO) continue;
      var chatIdForReconcile = Number(scopeForReconcile);
      if (!Number.isInteger(chatIdForReconcile) || chatIdForReconcile <= 0) continue;
      candidatesForReconcile.push({ key: keyForReconcile, chatId: chatIdForReconcile });
    }
    if (candidatesForReconcile.length === 0) return { reclaimed: 0 };

    var chatIdsForReconcile = candidatesForReconcile.map(function (candidateForReconcile) {
      return candidateForReconcile.chatId;
    });
    var existingChatsForReconcile = await dbForPanelDataRepo.chats.bulkGet(chatIdsForReconcile);
    var staleKeysForReconcile = candidatesForReconcile
      .filter(function (candidateForReconcile, indexForReconcile) {
        return !existingChatsForReconcile[indexForReconcile];
      })
      .map(function (candidateForReconcile) { return candidateForReconcile.key; });
    if (staleKeysForReconcile.length === 0) return { reclaimed: 0 };

    await new Promise(function (resolveForReconcile) {
      try {
        chrome.storage.local.remove(staleKeysForReconcile, function () { resolveForReconcile(); });
      } catch (errForReconcile) {
        resolveForReconcile();
      }
    });
    return { reclaimed: staleKeysForReconcile.length };
  }

  function addBlobRefIdsFromEntryListForPanelDataRepo(targetSetForRefIds, entryListForRefIds) {
    if (!Array.isArray(entryListForRefIds)) return;
    for (var iForRefIds = 0; iForRefIds < entryListForRefIds.length; iForRefIds++) {
      var entryForRefIds = entryListForRefIds[iForRefIds];
      var refIdForRefIds = Number(entryForRefIds && entryForRefIds.refId);
      if (Number.isFinite(refIdForRefIds) && refIdForRefIds > 0) {
        targetSetForRefIds.add(refIdForRefIds);
      }
    }
  }

  // Every reference to an attachment blob that exists anywhere: the three tables that persist
  // refIds, the two markdown markers that name a blob inline, and the synced drafts. A blob
  // absent from this set is referenced by nothing and is safe to delete.
  //
  // The drafts belong here because a chip that has been attached but not sent, and a note
  // attachment that has not been saved, are real references that no table records yet. Reading
  // them from storage (rather than trusting a caller-supplied list scraped from one tab's DOM)
  // is what makes the set complete for every tab, including tabs with no panel mounted and
  // callers running in the service worker.
  //
  // A failed read of the tables or the drafts rejects, so the set is never partial: a set missing
  // the drafts would mark every draft-only blob as free. Both deletion paths delete nothing when it
  // rejects. Callers still pass their own protected ids as a second line.
  async function collectReferencedBlobIdsForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var referencedBlobIdsForRefs = new Set();
    var imageBlobRefRegexForRefs = /__blob:(\d+)__/g;
    var docBlobRefRegexForRefs = /#abchat-docblob-(\d+)/g;
    var mediaBlobRefRegexForRefs = /#abchat-mediablob-(\d+)/g;

    var allMessagesForRefs = await dbForPanelDataRepo.messages.toArray();
    for (var msgIndexForRefs = 0; msgIndexForRefs < allMessagesForRefs.length; msgIndexForRefs++) {
      var msgForRefs = allMessagesForRefs[msgIndexForRefs];
      if (msgForRefs && msgForRefs.md) {
        var matchForRefs;
        imageBlobRefRegexForRefs.lastIndex = 0;
        while ((matchForRefs = imageBlobRefRegexForRefs.exec(msgForRefs.md)) !== null) {
          referencedBlobIdsForRefs.add(Number(matchForRefs[1]));
        }
        docBlobRefRegexForRefs.lastIndex = 0;
        while ((matchForRefs = docBlobRefRegexForRefs.exec(msgForRefs.md)) !== null) {
          referencedBlobIdsForRefs.add(Number(matchForRefs[1]));
        }
        mediaBlobRefRegexForRefs.lastIndex = 0;
        while ((matchForRefs = mediaBlobRefRegexForRefs.exec(msgForRefs.md)) !== null) {
          referencedBlobIdsForRefs.add(Number(matchForRefs[1]));
        }
      }
      if (msgForRefs) {
        addBlobRefIdsFromEntryListForPanelDataRepo(referencedBlobIdsForRefs, msgForRefs.chips);
      }
    }

    var allNotesForRefs = await dbForPanelDataRepo.notes.toArray();
    for (var noteIndexForRefs = 0; noteIndexForRefs < allNotesForRefs.length; noteIndexForRefs++) {
      var noteForRefs = allNotesForRefs[noteIndexForRefs];
      if (noteForRefs) {
        addBlobRefIdsFromEntryListForPanelDataRepo(referencedBlobIdsForRefs, noteForRefs.attachments);
      }
    }

    var allNoteVersionsForRefs = await dbForPanelDataRepo.noteVersions.toArray();
    for (var nvIndexForRefs = 0; nvIndexForRefs < allNoteVersionsForRefs.length; nvIndexForRefs++) {
      var nvForRefs = allNoteVersionsForRefs[nvIndexForRefs];
      if (nvForRefs) {
        addBlobRefIdsFromEntryListForPanelDataRepo(referencedBlobIdsForRefs, nvForRefs.attachments);
      }
    }

    var storedItemsForRefs = await readAllLocalStorageForPanelDataRepo();
    var storedKeysForRefs = Object.keys(storedItemsForRefs);
    for (var keyIndexForRefs = 0; keyIndexForRefs < storedKeysForRefs.length; keyIndexForRefs++) {
      var keyForRefs = storedKeysForRefs[keyIndexForRefs];
      var valueForRefs = storedItemsForRefs[keyForRefs];
      if (!valueForRefs || typeof valueForRefs !== 'object') continue;
      if (
        keyForRefs === LEGACY_INPUT_DRAFT_STORAGE_KEY_FOR_PANEL_DATA_REPO
        || keyForRefs.indexOf(INPUT_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO) === 0
      ) {
        addBlobRefIdsFromEntryListForPanelDataRepo(referencedBlobIdsForRefs, valueForRefs.chips);
      } else if (keyForRefs.indexOf(NOTE_DRAFT_STORAGE_KEY_PREFIX_FOR_PANEL_DATA_REPO) === 0) {
        addBlobRefIdsFromEntryListForPanelDataRepo(referencedBlobIdsForRefs, valueForRefs.attachments);
      } else if (keyForRefs.indexOf(MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO) === 0) {
        if (isMediaPendingFreshForPanelDataRepo(valueForRefs)) {
          referencedBlobIdsForRefs.add(Number(keyForRefs.slice(MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO.length)));
        }
      }
    }

    return referencedBlobIdsForRefs;
  }

  // A media file being copied in, or just copied and on its way to a chip, or a video the agent is
  // still rendering, is in no table and no draft yet, so its row is marked under this key when it
  // is made (createAttachmentBlob) until a chip's draft or a saved message holds it.
  // A mark older than MEDIA_PENDING_MAX_AGE_MS stops counting, so a window closed mid-copy leaves
  // nothing pinned for good.
  var MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO = 'abchat_media_pending:';
  var MEDIA_PENDING_MAX_AGE_MS_FOR_PANEL_DATA_REPO = 60 * 60 * 1000;
  function isMediaPendingFreshForPanelDataRepo(valueForPending) {
    var atForPending = Number(valueForPending && valueForPending.at);
    return Number.isFinite(atForPending) && Date.now() - atForPending < MEDIA_PENDING_MAX_AGE_MS_FOR_PANEL_DATA_REPO;
  }

  function mediaFilesForPanelDataRepo() {
    var sharedForMedia = globalThis.ABChatShared || {};
    return sharedForMedia.mediaFiles && sharedForMedia.mediaFiles.isAvailable() ? sharedForMedia.mediaFiles : null;
  }

  // Deletes the media files of rows that were just deleted, and any file whose row is gone. Never
  // throws: a file left behind is collected by the next sweep, and a delete that already landed
  // must not be reported as failed.
  async function sweepMediaFilesForPanelDataRepo(deletedBlobIdsForSweep) {
    var filesForSweep = mediaFilesForPanelDataRepo();
    if (!filesForSweep) return 0;
    try {
      var dbForSweep = requireDbForPanelDataRepo();
      var presentIdsForSweep = await filesForSweep.listIds();
      if (!presentIdsForSweep.length) return 0;
      var deletedSetForSweep = new Set((deletedBlobIdsForSweep || []).map(Number));
      var keptIdsForSweep = await dbForSweep.attachmentBlobs.where(':id').anyOf(presentIdsForSweep).primaryKeys();
      var keptSetForSweep = new Set(keptIdsForSweep.map(Number));
      var removedForSweep = 0;
      for (var i = 0; i < presentIdsForSweep.length; i++) {
        var idForSweep = presentIdsForSweep[i];
        if (keptSetForSweep.has(idForSweep) && !deletedSetForSweep.has(idForSweep)) continue;
        if (await filesForSweep.remove(idForSweep)) removedForSweep++;
      }
      return removedForSweep;
    } catch (errForSweep) {
      return 0;
    }
  }

  function buildProtectedBlobIdSetForPanelDataRepo(protectedBlobIdsForPanelDataRepo) {
    return new Set(
      Array.isArray(protectedBlobIdsForPanelDataRepo)
        ? protectedBlobIdsForPanelDataRepo.map(Number).filter(function (n) { return Number.isFinite(n) && n > 0; })
        : []
    );
  }

  // Space reclaim for a single blob whose last visible reference the caller just removed. Deletes
  // only when nothing else points at it, so a blob shared between (for example) an input chip and
  // a clip saved from that chip survives the removal of either one.
  //
  // Callers must persist the removal before calling this: the stored draft is how pending chips
  // are seen here, so a chip still present in storage keeps its blob alive.
  async function deleteAttachmentBlobIfUnreferencedForPanelDataRepo(blobIdForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericBlobIdForPanelDataRepo = Number(blobIdForPanelDataRepo);
    if (!Number.isFinite(numericBlobIdForPanelDataRepo) || numericBlobIdForPanelDataRepo <= 0) {
      throw new Error('Invalid attachment blob id');
    }
    var referencedBlobIdsForDelete;
    try {
      referencedBlobIdsForDelete = await collectReferencedBlobIdsForPanelDataRepo();
    } catch (errForDeleteRefs) {
      // Without the full reference set nothing shows the blob is free, so it stays. A later sweep
      // frees it if it really is unreferenced.
      return { deleted: false, reason: 'unreadable' };
    }
    if (referencedBlobIdsForDelete.has(numericBlobIdForPanelDataRepo)) {
      return { deleted: false, reason: 'referenced' };
    }
    if (buildProtectedBlobIdSetForPanelDataRepo(protectedBlobIdsForPanelDataRepo).has(numericBlobIdForPanelDataRepo)) {
      return { deleted: false, reason: 'protected' };
    }
    await dbForPanelDataRepo.attachmentBlobs.delete(numericBlobIdForPanelDataRepo);
    await sweepMediaFilesForPanelDataRepo([numericBlobIdForPanelDataRepo]);
    return { deleted: true, reason: '' };
  }

  async function pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();

    // Reclaim stale draft keys first so their chips drop out of the reference set below and this
    // same sweep frees the blobs they were pinning. A failure here must not stop blob pruning.
    var reconcileResultForPrune = { reclaimed: 0 };
    try {
      reconcileResultForPrune = await reconcileOrphanedChatInputDraftsForPanelDataRepo();
    } catch (errForReconcilePrune) {
      reconcileResultForPrune = { reclaimed: 0 };
    }

    // When the references cannot be read, delete nothing and say so, instead of throwing: deleteChats
    // and the retention sweeps await this after their own deletes have landed, and a throw would
    // report those as failed.
    var referencedBlobIdsForPrune;
    try {
      referencedBlobIdsForPrune = await collectReferencedBlobIdsForPanelDataRepo();
    } catch (errForPruneRefs) {
      return {
        deleted: 0,
        draftsReclaimed: reconcileResultForPrune.reclaimed,
        skipped: true,
        error: (errForPruneRefs && errForPruneRefs.message) || 'The blob references could not be read'
      };
    }
    var protectedSetForPrune = buildProtectedBlobIdSetForPanelDataRepo(protectedBlobIdsForPanelDataRepo);

    var allBlobIdsForPrune = await dbForPanelDataRepo.attachmentBlobs.toCollection().primaryKeys();
    var orphanIdsForPrune = allBlobIdsForPrune.filter(function (blobIdForPrune) {
      return !referencedBlobIdsForPrune.has(blobIdForPrune) && !protectedSetForPrune.has(blobIdForPrune);
    });

    if (orphanIdsForPrune.length > 0) {
      await dbForPanelDataRepo.attachmentBlobs.bulkDelete(orphanIdsForPrune);
    }
    // Every prune also collects media files whose rows are gone, by whatever path they went.
    var mediaFilesDeletedForPrune = await sweepMediaFilesForPanelDataRepo(orphanIdsForPrune);
    await removeStaleMediaPendingKeysForPanelDataRepo();

    return { deleted: orphanIdsForPrune.length, draftsReclaimed: reconcileResultForPrune.reclaimed, mediaFilesDeleted: mediaFilesDeletedForPrune };
  }

  async function deleteChatsOlderThanForPanelDataRepo(daysForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numDaysForPanelDataRepo = Number(daysForPanelDataRepo);
    if (!Number.isFinite(numDaysForPanelDataRepo) || numDaysForPanelDataRepo <= 0) {
      throw new Error('Invalid days value');
    }

    var cutoffForPanelDataRepo = new Date(Date.now() - numDaysForPanelDataRepo * 86400000).toISOString();
    var oldChatsForPanelDataRepo = await dbForPanelDataRepo.chats
      .where('createdAt')
      .below(cutoffForPanelDataRepo)
      .filter(function (chatForPanelDataRepo) { return !chatForPanelDataRepo.isPinned; })
      .toArray();

    var oldChatIdsForPanelDataRepo = oldChatsForPanelDataRepo.map(function (c) { return c.id; });

    if (oldChatIdsForPanelDataRepo.length > 0) {
      await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.chats, dbForPanelDataRepo.messages, async function () {
        for (var i = 0; i < oldChatIdsForPanelDataRepo.length; i++) {
          await dbForPanelDataRepo.messages.where('chatId').equals(oldChatIdsForPanelDataRepo[i]).delete();
        }
        await dbForPanelDataRepo.chats.bulkDelete(oldChatIdsForPanelDataRepo);
      });
      await removeChatInputDraftsForPanelDataRepo(oldChatIdsForPanelDataRepo);
    }

    var pruneResultForPanelDataRepo = await pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo);
    return { deleted: oldChatIdsForPanelDataRepo.length, blobsDeleted: pruneResultForPanelDataRepo.deleted };
  }

  async function createMessageForPanelDataRepo(chatIdForPanelDataRepo, messageInputForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var optsForPanelDataRepo = optionsForPanelDataRepo || {};
    var numericChatIdForPanelDataRepo = Number(chatIdForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo)) {
      throw new Error('Invalid chat id');
    }
    var existingChatForPanelDataRepo = await dbForPanelDataRepo.chats.get(numericChatIdForPanelDataRepo);
    if (!existingChatForPanelDataRepo) {
      throw new Error('Item not found: chat ' + numericChatIdForPanelDataRepo);
    }
    var nowForPanelDataRepo = getIsoNowForPanelDataRepo();
    var messageRecordForPanelDataRepo = normalizeMessageRecordForPanelDataRepo(
      numericChatIdForPanelDataRepo,
      messageInputForPanelDataRepo,
      nowForPanelDataRepo
    );
    var messageIdForPanelDataRepo = await dbForPanelDataRepo.messages.add(messageRecordForPanelDataRepo);
    var chatPatchForPanelDataRepo = {};
    if (optsForPanelDataRepo.touchChat !== false) {
      chatPatchForPanelDataRepo.updatedAt = normalizeChatTimestampForPanelDataRepo(optsForPanelDataRepo.chatUpdatedAt, nowForPanelDataRepo);
    }
    if (!existingChatForPanelDataRepo.hasAttachments && messageHasAttachmentForPanelDataRepo(messageRecordForPanelDataRepo)) {
      chatPatchForPanelDataRepo.hasAttachments = true;
    }
    if (Object.keys(chatPatchForPanelDataRepo).length > 0) {
      await dbForPanelDataRepo.chats.update(numericChatIdForPanelDataRepo, chatPatchForPanelDataRepo);
    }
    return dbForPanelDataRepo.messages.get(messageIdForPanelDataRepo);
  }

  async function createAttachmentBlobForPanelDataRepo(blobInputForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var recordForPanelDataRepo = normalizeAttachmentBlobRecordForPanelDataRepo(blobInputForPanelDataRepo);
    var blobIdForPanelDataRepo = await dbForPanelDataRepo.attachmentBlobs.add(recordForPanelDataRepo);
    // A media row is made before its file is written and is referenced by nothing until a chip's
    // draft or a chat message holds it, so it is marked pending here, for every caller. The
    // offscreen document, which makes videos, cannot reach chrome.storage itself.
    if (MEDIA_KINDS_FOR_PANEL_DATA_REPO[recordForPanelDataRepo.kind] && recordForPanelDataRepo.mediaState === 'writing') {
      await markMediaPendingForPanelDataRepo(blobIdForPanelDataRepo);
    }
    return dbForPanelDataRepo.attachmentBlobs.get(blobIdForPanelDataRepo);
  }

  function markMediaPendingForPanelDataRepo(blobIdForMark) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return Promise.resolve();
    var itemForMark = {};
    itemForMark[MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO + Number(blobIdForMark)] = { at: Date.now() };
    return new Promise(function (resolveForMark) {
      chrome.storage.local.set(itemForMark, function () { void chrome.runtime.lastError; resolveForMark(); });
    });
  }

  // Called once a chip's draft or a saved message holds the row. A mark that is never cleared
  // stops counting after MEDIA_PENDING_MAX_AGE_MS.
  async function clearMediaPendingForPanelDataRepo(blobIdForClear) {
    var numericIdForClear = Number(blobIdForClear);
    if (!Number.isFinite(numericIdForClear) || numericIdForClear <= 0) return false;
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return false;
    await new Promise(function (resolveForClear) {
      chrome.storage.local.remove(MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO + numericIdForClear, function () { void chrome.runtime.lastError; resolveForClear(); });
    });
    return true;
  }

  // Finds an existing blob holding exactly these bytes, so attaching the same file twice does not
  // parse it (or pay to transcribe it) twice. Reuse is safe because blob rows are never mutated
  // after creation and deletion is decided by the reference set, not by whoever created the row.
  // Media rows are the one kind that changes (updateMediaBlob), and they never carry a contentHash,
  // so they are never found here.
  //
  // Name and mimeType have to match as well. The bytes decide what the text is, but the row also
  // carries the file's identity, and reusing a row named report.pdf for a file the user attached
  // as report-final.pdf would show one name on the chip and report another to the model.
  //
  // criteria.withBytes is set for a file whose row keeps the file itself (a PDF or a DOCX). A match
  // that holds the bytes wins; a match without them, stored before that format kept its bytes, is
  // still returned so the caller can copy its text into a new row instead of parsing (or paying to
  // transcribe) the file again. Reusing it as it is would leave the file unviewable for good.
  async function findAttachmentBlobByContentHashForPanelDataRepo(contentHashForPanelDataRepo, criteriaForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var hashForPanelDataRepo = String(contentHashForPanelDataRepo || '');
    if (!hashForPanelDataRepo) return null;
    var criteriaObjForPanelDataRepo = criteriaForPanelDataRepo || {};
    var matchesForPanelDataRepo = await dbForPanelDataRepo.attachmentBlobs
      .where('contentHash')
      .equals(hashForPanelDataRepo)
      .toArray();
    var withoutBytesForPanelDataRepo = null;
    for (var iForPanelDataRepo = 0; iForPanelDataRepo < matchesForPanelDataRepo.length; iForPanelDataRepo++) {
      var candidateForPanelDataRepo = matchesForPanelDataRepo[iForPanelDataRepo];
      if (String(candidateForPanelDataRepo.name || '') !== String(criteriaObjForPanelDataRepo.name || '')) continue;
      if (String(candidateForPanelDataRepo.mimeType || '') !== String(criteriaObjForPanelDataRepo.mimeType || '')) continue;
      if (String(candidateForPanelDataRepo.kind || '') !== String(criteriaObjForPanelDataRepo.kind || '')) continue;
      if (criteriaObjForPanelDataRepo.withBytes === true && !hasStoredBytesForPanelDataRepo(candidateForPanelDataRepo)) {
        if (!withoutBytesForPanelDataRepo) withoutBytesForPanelDataRepo = candidateForPanelDataRepo;
        continue;
      }
      return candidateForPanelDataRepo;
    }
    return withoutBytesForPanelDataRepo;
  }

  function hasStoredBytesForPanelDataRepo(rowForBytes) {
    return !!rowForBytes && typeof rowForBytes.dataUrl === 'string' && rowForBytes.dataUrl.indexOf('data:') === 0;
  }

  // options.bytes === false returns the row without its dataUrl, with hasBytes saying whether it
  // has one. A caller outside the service worker gets the row as a message, so a stored PDF or
  // DOCX of tens of megabytes would cross the channel on every read; the context builder reads
  // each attachment's row on every request and needs only its text.
  async function getAttachmentBlobForPanelDataRepo(blobIdForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericBlobIdForPanelDataRepo = Number(blobIdForPanelDataRepo);
    if (!Number.isFinite(numericBlobIdForPanelDataRepo)) {
      throw new Error('Invalid attachment blob id');
    }
    var rowForPanelDataRepo = await dbForPanelDataRepo.attachmentBlobs.get(numericBlobIdForPanelDataRepo);
    if (!rowForPanelDataRepo || !optionsForPanelDataRepo || optionsForPanelDataRepo.bytes !== false) return rowForPanelDataRepo;
    var withoutBytesForPanelDataRepo = Object.assign({}, rowForPanelDataRepo);
    withoutBytesForPanelDataRepo.hasBytes = hasStoredBytesForPanelDataRepo(rowForPanelDataRepo);
    withoutBytesForPanelDataRepo.dataUrlLength = typeof rowForPanelDataRepo.dataUrl === 'string' ? rowForPanelDataRepo.dataUrl.length : 0;
    withoutBytesForPanelDataRepo.dataUrl = '';
    return withoutBytesForPanelDataRepo;
  }

  // One piece of a row's dataUrl, for a caller outside the worker that needs the file itself: a
  // 50 MB PDF's dataUrl is about 70 million characters, past the 64 MiB one message may carry, so
  // it is read in pieces of at most MAX_DATA_URL_SLICE_CHARS. Returns { total, slice }, or null
  // when there is no such row.
  var MAX_DATA_URL_SLICE_CHARS_FOR_PANEL_DATA_REPO = 16 * 1024 * 1024;
  async function getAttachmentBlobDataUrlSliceForPanelDataRepo(blobIdForSlice, startForSlice, lengthForSlice) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericBlobIdForSlice = Number(blobIdForSlice);
    if (!Number.isFinite(numericBlobIdForSlice)) {
      throw new Error('Invalid attachment blob id');
    }
    var rowForSlice = await dbForPanelDataRepo.attachmentBlobs.get(numericBlobIdForSlice);
    if (!rowForSlice) return null;
    var dataUrlForSlice = typeof rowForSlice.dataUrl === 'string' ? rowForSlice.dataUrl : '';
    var fromForSlice = Math.max(0, Math.floor(Number(startForSlice) || 0));
    var sizeForSlice = Math.min(MAX_DATA_URL_SLICE_CHARS_FOR_PANEL_DATA_REPO, Math.max(1, Math.floor(Number(lengthForSlice) || MAX_DATA_URL_SLICE_CHARS_FOR_PANEL_DATA_REPO)));
    return { total: dataUrlForSlice.length, slice: dataUrlForSlice.slice(fromForSlice, fromForSlice + sizeForSlice) };
  }

  async function deleteAttachmentBlobForPanelDataRepo(blobIdForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericBlobIdForPanelDataRepo = Number(blobIdForPanelDataRepo);
    if (!Number.isFinite(numericBlobIdForPanelDataRepo)) {
      throw new Error('Invalid attachment blob id');
    }
    await dbForPanelDataRepo.attachmentBlobs.delete(numericBlobIdForPanelDataRepo);
    await sweepMediaFilesForPanelDataRepo([numericBlobIdForPanelDataRepo]);
    return true;
  }

  // The one way a media row changes after it is made: the attach window or the agent marks it
  // ready once its file is written, and a transcript is added later. Only these fields can change,
  // and only on a media row. The context builder must not describe a media attachment from any of
  // them except what is set before the row is ready (name, duration, size), or an earlier message
  // would read differently once a transcript is added and break the prompt cache.
  async function updateMediaBlobForPanelDataRepo(blobIdForUpdate, patchForUpdate) {
    var dbForUpdate = requireDbForPanelDataRepo();
    var numericIdForUpdate = Number(blobIdForUpdate);
    if (!Number.isFinite(numericIdForUpdate) || numericIdForUpdate <= 0) throw new Error('Invalid attachment blob id');
    var rowForUpdate = await dbForUpdate.attachmentBlobs.get(numericIdForUpdate);
    if (!rowForUpdate) throw new Error('Item not found: attachment ' + numericIdForUpdate);
    if (!MEDIA_KINDS_FOR_PANEL_DATA_REPO[rowForUpdate.kind]) throw new Error('Not a media file: attachment ' + numericIdForUpdate);
    var patchInForUpdate = patchForUpdate || {};
    var changesForUpdate = {};
    if (patchInForUpdate.mediaState === 'ready') changesForUpdate.mediaState = 'ready';
    if (patchInForUpdate.media) changesForUpdate.media = normalizeMediaInfoForPanelDataRepo(Object.assign({}, rowForUpdate.media || {}, patchInForUpdate.media));
    if (Object.prototype.hasOwnProperty.call(patchInForUpdate, 'transcript')) changesForUpdate.transcript = normalizeTranscriptForPanelDataRepo(patchInForUpdate.transcript);
    if (Number.isFinite(Number(patchInForUpdate.size)) && Number(patchInForUpdate.size) >= 0) changesForUpdate.size = Number(patchInForUpdate.size);
    if (Object.keys(changesForUpdate).length) await dbForUpdate.attachmentBlobs.update(numericIdForUpdate, changesForUpdate);
    return dbForUpdate.attachmentBlobs.get(numericIdForUpdate);
  }

  // Drops pending marks that no longer count (see isMediaPendingFreshForPanelDataRepo).
  async function removeStaleMediaPendingKeysForPanelDataRepo() {
    try {
      var itemsForStale = await readAllLocalStorageForPanelDataRepo();
      var staleKeysForStale = Object.keys(itemsForStale).filter(function (keyForStale) {
        return keyForStale.indexOf(MEDIA_PENDING_KEY_PREFIX_FOR_PANEL_DATA_REPO) === 0 && !isMediaPendingFreshForPanelDataRepo(itemsForStale[keyForStale]);
      });
      if (!staleKeysForStale.length || typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return 0;
      await new Promise(function (resolveForStale) {
        chrome.storage.local.remove(staleKeysForStale, function () { void chrome.runtime.lastError; resolveForStale(); });
      });
      return staleKeysForStale.length;
    } catch (errForStale) {
      return 0;
    }
  }

  async function bulkReplaceMessagesFromIndexForPanelDataRepo(chatIdForPanelDataRepo, fromMessageIdForPanelDataRepo, replacementMessagesForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var optsForPanelDataRepo = optionsForPanelDataRepo || {};
    var numericChatIdForPanelDataRepo = Number(chatIdForPanelDataRepo);
    var numericFromMessageIdForPanelDataRepo = Number(fromMessageIdForPanelDataRepo);
    if (!Number.isFinite(numericChatIdForPanelDataRepo) || !Number.isFinite(numericFromMessageIdForPanelDataRepo)) {
      throw new Error('Invalid chat or message id');
    }
    if (!Array.isArray(replacementMessagesForPanelDataRepo)) {
      throw new Error('replacementMessages must be an array');
    }
    await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.chats, dbForPanelDataRepo.messages, async function () {
      var existingChatForPanelDataRepo = await dbForPanelDataRepo.chats.get(numericChatIdForPanelDataRepo);
      if (!existingChatForPanelDataRepo) {
        throw new Error('Item not found: chat ' + numericChatIdForPanelDataRepo);
      }
      var allMessagesForPanelDataRepo = await listMessagesByChatIdForPanelDataRepo(numericChatIdForPanelDataRepo);
      var startIndexForPanelDataRepo = -1;
      for (var iForPanelDataRepo = 0; iForPanelDataRepo < allMessagesForPanelDataRepo.length; iForPanelDataRepo++) {
        if (Number(allMessagesForPanelDataRepo[iForPanelDataRepo].id) === numericFromMessageIdForPanelDataRepo) {
          startIndexForPanelDataRepo = iForPanelDataRepo;
          break;
        }
      }
      if (startIndexForPanelDataRepo < 0) {
        throw new Error('Message not found in chat: ' + numericFromMessageIdForPanelDataRepo);
      }
      var messageIdsToDeleteForPanelDataRepo = allMessagesForPanelDataRepo
        .slice(startIndexForPanelDataRepo)
        .map(function (messageForPanelDataRepo) { return Number(messageForPanelDataRepo.id); })
        .filter(function (messageIdForPanelDataRepo) { return Number.isFinite(messageIdForPanelDataRepo); });
      if (messageIdsToDeleteForPanelDataRepo.length > 0) {
        await dbForPanelDataRepo.messages.bulkDelete(messageIdsToDeleteForPanelDataRepo);
      }
      // Replacing from an index can both add and remove attachment-bearing messages,
      // so recompute the flag over the kept prefix plus the replacements.
      var hasAttachmentsAfterReplaceForPanelDataRepo = allMessagesForPanelDataRepo
        .slice(0, startIndexForPanelDataRepo)
        .some(messageHasAttachmentForPanelDataRepo);
      for (var insertIndexForPanelDataRepo = 0; insertIndexForPanelDataRepo < replacementMessagesForPanelDataRepo.length; insertIndexForPanelDataRepo++) {
        var replacementForPanelDataRepo = replacementMessagesForPanelDataRepo[insertIndexForPanelDataRepo] || {};
        var replacementCreatedAtForPanelDataRepo = replacementForPanelDataRepo.createdAt;
        var normalizedReplacementForPanelDataRepo = normalizeMessageRecordForPanelDataRepo(
          numericChatIdForPanelDataRepo,
          replacementForPanelDataRepo,
          replacementCreatedAtForPanelDataRepo || getIsoNowForPanelDataRepo()
        );
        if (!hasAttachmentsAfterReplaceForPanelDataRepo && messageHasAttachmentForPanelDataRepo(normalizedReplacementForPanelDataRepo)) {
          hasAttachmentsAfterReplaceForPanelDataRepo = true;
        }
        await dbForPanelDataRepo.messages.add(normalizedReplacementForPanelDataRepo);
      }
      await dbForPanelDataRepo.chats.update(numericChatIdForPanelDataRepo, {
        updatedAt: normalizeChatTimestampForPanelDataRepo(optsForPanelDataRepo.chatUpdatedAt, getIsoNowForPanelDataRepo()),
        hasAttachments: hasAttachmentsAfterReplaceForPanelDataRepo
      });
    });
    return listMessagesByChatIdForPanelDataRepo(numericChatIdForPanelDataRepo);
  }

  var MAX_NOTE_VERSIONS_FOR_PANEL_DATA_REPO = 20;

  async function trimNoteVersionsForPanelDataRepo(dbForTrim, noteIdForTrim) {
    var versionsForTrim = await dbForTrim.noteVersions.where('noteId').equals(noteIdForTrim).sortBy('id');
    var excessCountForTrim = versionsForTrim.length - MAX_NOTE_VERSIONS_FOR_PANEL_DATA_REPO;
    if (excessCountForTrim > 0) {
      var idsToDeleteForTrim = versionsForTrim.slice(0, excessCountForTrim).map(function (vForTrim) { return vForTrim.id; });
      await dbForTrim.noteVersions.bulkDelete(idsToDeleteForTrim);
    }
  }

  var VALID_NOTE_TYPES_FOR_PANEL_DATA_REPO = { user: true, agent: true, clip: true };

  function normalizeNoteTypeForPanelDataRepo(rawNoteTypeForPanelDataRepo) {
    var noteTypeForPanelDataRepo = String(rawNoteTypeForPanelDataRepo || '');
    return VALID_NOTE_TYPES_FOR_PANEL_DATA_REPO[noteTypeForPanelDataRepo] ? noteTypeForPanelDataRepo : 'user';
  }

  // Clip provenance. Present on noteType 'clip' rows and empty everywhere else. Kept as
  // flat fields so both object literals below can merge them without a nested clone.
  function normalizeClipFieldsForPanelDataRepo(sourceForPanelDataRepo, fallbackForPanelDataRepo) {
    var srcForClip = sourceForPanelDataRepo || {};
    var fbForClip = fallbackForPanelDataRepo || {};
    function pickForClip(keyForClip) {
      return srcForClip[keyForClip] != null ? String(srcForClip[keyForClip]) : String(fbForClip[keyForClip] || '');
    }
    var rawPayloadSizeForClip = srcForClip.clipPayloadSize != null
      ? Number(srcForClip.clipPayloadSize)
      : Number(fbForClip.clipPayloadSize);
    return {
      clipKind: pickForClip('clipKind'),
      sourceUrl: pickForClip('sourceUrl'),
      sourceTitle: pickForClip('sourceTitle'),
      sourceSelector: pickForClip('sourceSelector'),
      sourceHtmlFormat: pickForClip('sourceHtmlFormat'),
      capturedAt: pickForClip('capturedAt'),
      // Payload byte/char length, kept on the row so duplicate detection never has to fetch
      // every clip's blob.
      clipPayloadSize: Number.isFinite(rawPayloadSizeForClip) ? rawPayloadSizeForClip : 0
    };
  }

  async function listNotesForPanelDataRepo(noteTypeForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var notesForPanelDataRepo = await dbForPanelDataRepo.notes.toArray();
    if (noteTypeForPanelDataRepo) {
      notesForPanelDataRepo = notesForPanelDataRepo.filter(function (noteForPanelDataRepo) {
        return noteForPanelDataRepo.noteType === noteTypeForPanelDataRepo;
      });
    }
    notesForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      return new Date(bForPanelDataRepo.updatedAt || 0) - new Date(aForPanelDataRepo.updatedAt || 0);
    });
    return notesForPanelDataRepo;
  }

  // The row a new note is stored as. createNote and createClip both build it here, so a field added
  // to notes is added once.
  function noteRecordForCreateForPanelDataRepo(inputForRecord) {
    var inputForPanelDataRepo = inputForRecord || {};
    var nowForPanelDataRepo = getIsoNowForPanelDataRepo();
    var clipFieldsForCreate = normalizeClipFieldsForPanelDataRepo(inputForPanelDataRepo, null);
    return {
      title: String(inputForPanelDataRepo.title || ''),
      body: String(inputForPanelDataRepo.body || ''),
      tags: normalizeTagsForPanelDataRepo(inputForPanelDataRepo.tags),
      attachments: normalizeAttachmentsForPanelDataRepo(inputForPanelDataRepo.attachments),
      noteType: normalizeNoteTypeForPanelDataRepo(inputForPanelDataRepo.noteType),
      sourceChatId: inputForPanelDataRepo.sourceChatId != null ? inputForPanelDataRepo.sourceChatId : null,
      starred: inputForPanelDataRepo.starred === true,
      clipKind: clipFieldsForCreate.clipKind,
      sourceUrl: clipFieldsForCreate.sourceUrl,
      sourceTitle: clipFieldsForCreate.sourceTitle,
      sourceSelector: clipFieldsForCreate.sourceSelector,
      sourceHtmlFormat: clipFieldsForCreate.sourceHtmlFormat,
      capturedAt: clipFieldsForCreate.capturedAt,
      clipPayloadSize: clipFieldsForCreate.clipPayloadSize,
      createdAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, nowForPanelDataRepo),
      updatedAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.updatedAt, nowForPanelDataRepo)
    };
  }

  async function createNoteForPanelDataRepo(noteInputForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var recordForPanelDataRepo = noteRecordForCreateForPanelDataRepo(noteInputForPanelDataRepo);
    var noteTypeForCreate = recordForPanelDataRepo.noteType;
    var noteIdForPanelDataRepo = await dbForPanelDataRepo.notes.add(recordForPanelDataRepo);
    // Clips are snapshots with a read-only body, so they never accumulate version history.
    if (noteTypeForCreate !== 'clip') {
      await dbForPanelDataRepo.noteVersions.add({
        noteId: noteIdForPanelDataRepo,
        title: recordForPanelDataRepo.title,
        body: recordForPanelDataRepo.body,
        attachments: recordForPanelDataRepo.attachments,
        savedAt: recordForPanelDataRepo.updatedAt
      });
      await trimNoteVersionsForPanelDataRepo(dbForPanelDataRepo, noteIdForPanelDataRepo);
    }
    return dbForPanelDataRepo.notes.get(noteIdForPanelDataRepo);
  }

  // ---- Clips ----
  //
  // Every clip is made by createClip: the panel's capture surfaces, the agent's page_save and a
  // macro's Save clip step. A clip's row holds a short excerpt in body, and the whole payload is an
  // attachment blob, so listing notes never ships a page's worth of text to every panel.

  var CLIP_EXCERPT_CHARS_FOR_PANEL_DATA_REPO = 500;
  var CLIP_TITLE_CHARS_FOR_PANEL_DATA_REPO = 200;

  // The excerpt keeps the payload's line breaks, with runs of spaces and of blank lines cut down, so
  // the list's preview can find each Markdown heading and drop its marks. On one line, every heading
  // after the first showed its "#". buildClipExcerptForPanelRuntime makes a chip's excerpt the same way.
  function clipExcerptForPanelDataRepo(payloadTextForExcerpt) {
    var textForExcerpt = String(payloadTextForExcerpt || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[^\S\n]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (textForExcerpt.length <= CLIP_EXCERPT_CHARS_FOR_PANEL_DATA_REPO) return textForExcerpt;
    return textForExcerpt.slice(0, CLIP_EXCERPT_CHARS_FOR_PANEL_DATA_REPO - 3) + '...';
  }

  // Excerpts are compared with their spacing collapsed. A clip saved before excerpts kept their line
  // breaks holds its text on one line, cut at another place, so when the shorter of the two was cut
  // it only has to start the longer one.
  function flatClipExcerptForPanelDataRepo(excerptForFlat) {
    var textForFlat = String(excerptForFlat || '').replace(/\s+/g, ' ').trim();
    var cutForFlat = textForFlat.length > 3 && textForFlat.slice(-3) === '...';
    return { text: cutForFlat ? textForFlat.slice(0, -3).trim() : textForFlat, cut: cutForFlat };
  }

  function sameClipExcerptForPanelDataRepo(firstExcerpt, secondExcerpt) {
    var firstFlat = flatClipExcerptForPanelDataRepo(firstExcerpt);
    var secondFlat = flatClipExcerptForPanelDataRepo(secondExcerpt);
    if (firstFlat.text === secondFlat.text && firstFlat.cut === secondFlat.cut) return true;
    var shorterFlat = firstFlat.text.length <= secondFlat.text.length ? firstFlat : secondFlat;
    var longerFlat = shorterFlat === firstFlat ? secondFlat : firstFlat;
    return shorterFlat.cut && shorterFlat.text.length > 0 && longerFlat.text.indexOf(shorterFlat.text) === 0;
  }

  function clipPayloadNameForPanelDataRepo(clipKindForName, mimeTypeForName) {
    var mimeForName = String(mimeTypeForName || '');
    var kindForName = String(clipKindForName || '');
    if (mimeForName.indexOf('image/') === 0) return 'clip-' + (kindForName || 'image') + '.' + (mimeForName.split('/')[1] || 'png');
    if (mimeForName === 'text/html') return 'clip-' + (kindForName || 'page') + '.html';
    if (mimeForName === 'text/markdown') return 'clip-' + (kindForName || 'page') + '.md';
    if (mimeForName === 'application/json') return 'clip-' + (kindForName || 'data') + '.json';
    return 'clip-' + (kindForName || 'text') + '.txt';
  }

  // The same capture saved twice is skipped: same source address, same section or selector, same
  // payload size and same excerpt. Matching on the row's own fields means no blob is read. Clips are
  // found through the noteType index, and the retention sweep keeps unstarred ones to 30 days.
  async function findDuplicateClipForPanelDataRepo(dbForDup, candidateForDup) {
    var sourceUrlForDup = String(candidateForDup.sourceUrl || '');
    var selectorForDup = String(candidateForDup.sourceSelector || '');
    var sizeForDup = Number(candidateForDup.clipPayloadSize) || 0;
    var excerptForDup = String(candidateForDup.body || '');
    if (!sourceUrlForDup && !selectorForDup && !excerptForDup) return null;
    var matchesForDup = await dbForDup.notes
      .where('noteType').equals('clip')
      .filter(function (clipForDup) {
        return String(clipForDup.sourceUrl || '') === sourceUrlForDup
          && String(clipForDup.sourceSelector || '') === selectorForDup
          && (Number(clipForDup.clipPayloadSize) || 0) === sizeForDup
          && sameClipExcerptForPanelDataRepo(clipForDup.body, excerptForDup);
      })
      .toArray();
    return matchesForDup.length ? matchesForDup[0] : null;
  }

  // input: { title, payloadText | blobId, payloadSize, excerpt, payloadName, mimeType, clipKind,
  // sourceUrl, sourceTitle, sourceSelector, sourceHtmlFormat }. payloadText is stored as a new blob;
  // blobId reuses a blob the caller already has (an attached chip's), with payloadSize and excerpt
  // from the caller, since its bytes are not read here. Resolves { clip, duplicate }: the new row,
  // or the clip already holding the same capture. The duplicate check and both writes share one
  // transaction, so two saves at once cannot both add, and a failed row leaves no blob behind.
  async function createClipForPanelDataRepo(clipInputForPanelDataRepo) {
    var dbForClip = requireDbForPanelDataRepo();
    var inputForClip = clipInputForPanelDataRepo || {};
    var payloadTextForClip = typeof inputForClip.payloadText === 'string' ? inputForClip.payloadText : '';
    var existingBlobIdForClip = Number(inputForClip.blobId);
    var hasBlobForClip = Number.isInteger(existingBlobIdForClip) && existingBlobIdForClip > 0;
    // Whitespace alone is no capture, and a clip of it would read as an empty page.
    if (!payloadTextForClip.trim() && !hasBlobForClip) throw new Error('There is nothing to save as a clip.');
    var clipKindForClip = String(inputForClip.clipKind || 'page');
    var mimeTypeForClip = String(inputForClip.mimeType || 'text/plain');
    var payloadSizeForClip = payloadTextForClip ? payloadTextForClip.length : (Number(inputForClip.payloadSize) || 0);
    var excerptForClip = payloadTextForClip
      ? clipExcerptForPanelDataRepo(payloadTextForClip)
      : String(inputForClip.excerpt || '');
    var titleForClip = String(inputForClip.title || '').replace(/\s+/g, ' ').trim().slice(0, CLIP_TITLE_CHARS_FOR_PANEL_DATA_REPO) || 'Clip';
    var payloadNameForClip = String(inputForClip.payloadName || '').trim() || clipPayloadNameForPanelDataRepo(clipKindForClip, mimeTypeForClip);
    var nowForClip = getIsoNowForPanelDataRepo();
    var recordForClip = {
      title: titleForClip,
      body: excerptForClip,
      tags: [],
      attachments: [],
      noteType: 'clip',
      sourceChatId: null,
      clipKind: clipKindForClip,
      sourceUrl: String(inputForClip.sourceUrl || ''),
      sourceTitle: String(inputForClip.sourceTitle || ''),
      sourceSelector: String(inputForClip.sourceSelector || ''),
      sourceHtmlFormat: String(inputForClip.sourceHtmlFormat || ''),
      capturedAt: nowForClip,
      clipPayloadSize: payloadSizeForClip,
      createdAt: nowForClip,
      updatedAt: nowForClip
    };
    var duplicateForClip = null;
    var newIdForClip = null;
    await dbForClip.transaction('rw', dbForClip.notes, dbForClip.attachmentBlobs, async function () {
      duplicateForClip = await findDuplicateClipForPanelDataRepo(dbForClip, recordForClip);
      if (duplicateForClip) return;
      var blobIdForClip = hasBlobForClip ? existingBlobIdForClip : await dbForClip.attachmentBlobs.add(normalizeAttachmentBlobRecordForPanelDataRepo({
        name: payloadNameForClip,
        kind: 'clip',
        mimeType: mimeTypeForClip,
        size: payloadTextForClip.length,
        textContent: payloadTextForClip,
        createdAt: nowForClip
      }));
      recordForClip.attachments = [{ name: payloadNameForClip, refId: blobIdForClip }];
      newIdForClip = await dbForClip.notes.add(noteRecordForCreateForPanelDataRepo(recordForClip));
    });
    if (duplicateForClip) return { clip: duplicateForClip, duplicate: true };
    return { clip: await dbForClip.notes.get(newIdForClip), duplicate: false };
  }

  async function updateNoteForPanelDataRepo(idForPanelDataRepo, patchForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var existingForPanelDataRepo = await dbForPanelDataRepo.notes.get(idForPanelDataRepo);
    if (!existingForPanelDataRepo) {
      throw new Error('Item not found: note ' + idForPanelDataRepo);
    }

    var patchForUpdate = patchForPanelDataRepo || {};
    var optsForPanelDataRepo = optionsForPanelDataRepo || {};
    if (optsForPanelDataRepo.baseUpdatedAt != null) {
      var baseUpdatedAtForPanelDataRepo = String(optsForPanelDataRepo.baseUpdatedAt || '');
      var existingUpdatedAtForPanelDataRepo = String(existingForPanelDataRepo.updatedAt || '');
      if (baseUpdatedAtForPanelDataRepo && existingUpdatedAtForPanelDataRepo && baseUpdatedAtForPanelDataRepo !== existingUpdatedAtForPanelDataRepo) {
        throw new Error('NOTE_CONFLICT: Note changed in another tab. Reload latest before saving.');
      }
    }
    var mergedForPanelDataRepo = {
      title: patchForUpdate.title != null ? String(patchForUpdate.title) : String(existingForPanelDataRepo.title || ''),
      body: patchForUpdate.body != null ? String(patchForUpdate.body) : String(existingForPanelDataRepo.body || ''),
      tags: patchForUpdate.tags != null
        ? normalizeTagsForPanelDataRepo(patchForUpdate.tags)
        : normalizeTagsForPanelDataRepo(existingForPanelDataRepo.tags),
      attachments: patchForUpdate.attachments != null
        ? normalizeAttachmentsForPanelDataRepo(patchForUpdate.attachments)
        : normalizeAttachmentsForPanelDataRepo(existingForPanelDataRepo.attachments),
      noteType: patchForUpdate.noteType != null
        ? normalizeNoteTypeForPanelDataRepo(patchForUpdate.noteType)
        : normalizeNoteTypeForPanelDataRepo(existingForPanelDataRepo.noteType),
      sourceChatId: patchForUpdate.sourceChatId !== undefined
        ? (patchForUpdate.sourceChatId != null ? patchForUpdate.sourceChatId : null)
        : (existingForPanelDataRepo.sourceChatId != null ? existingForPanelDataRepo.sourceChatId : null),
      starred: patchForUpdate.starred !== undefined ? patchForUpdate.starred === true : (existingForPanelDataRepo.starred === true),
      createdAt: normalizeTimestampForPanelDataRepo(existingForPanelDataRepo.createdAt, getIsoNowForPanelDataRepo()),
      updatedAt: normalizeTimestampForPanelDataRepo(patchForUpdate.updatedAt, getIsoNowForPanelDataRepo())
    };
    var clipFieldsForUpdate = normalizeClipFieldsForPanelDataRepo(patchForUpdate, existingForPanelDataRepo);
    mergedForPanelDataRepo.clipKind = clipFieldsForUpdate.clipKind;
    mergedForPanelDataRepo.sourceUrl = clipFieldsForUpdate.sourceUrl;
    mergedForPanelDataRepo.sourceTitle = clipFieldsForUpdate.sourceTitle;
    mergedForPanelDataRepo.sourceSelector = clipFieldsForUpdate.sourceSelector;
    mergedForPanelDataRepo.sourceHtmlFormat = clipFieldsForUpdate.sourceHtmlFormat;
    mergedForPanelDataRepo.capturedAt = clipFieldsForUpdate.capturedAt;
    mergedForPanelDataRepo.clipPayloadSize = clipFieldsForUpdate.clipPayloadSize;

    await dbForPanelDataRepo.notes.update(idForPanelDataRepo, mergedForPanelDataRepo);

    // A clip's body is read-only, so it never writes version history regardless of what the
    // caller passes. Converting a clip to a note (noteType patched away from 'clip') starts
    // history from that save onwards.
    if (optsForPanelDataRepo.saveVersion !== false && mergedForPanelDataRepo.noteType !== 'clip') {
      await dbForPanelDataRepo.noteVersions.add({
        noteId: idForPanelDataRepo,
        title: mergedForPanelDataRepo.title,
        body: mergedForPanelDataRepo.body,
        attachments: mergedForPanelDataRepo.attachments,
        savedAt: mergedForPanelDataRepo.updatedAt
      });
      await trimNoteVersionsForPanelDataRepo(dbForPanelDataRepo, idForPanelDataRepo);
    }

    return dbForPanelDataRepo.notes.get(idForPanelDataRepo);
  }

  async function deleteNoteForPanelDataRepo(idForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.notes, dbForPanelDataRepo.noteVersions, async function () {
      await dbForPanelDataRepo.noteVersions.where('noteId').equals(idForPanelDataRepo).delete();
      await dbForPanelDataRepo.notes.delete(idForPanelDataRepo);
    });
    // Pending (unsubmitted) chips hold blobs no table references yet. The prune scan reads the
    // stored drafts for exactly that reason; the caller's protected list is a second line for
    // anything not yet written there.
    pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo).catch(function () {});
    return true;
  }

  // Retention sweep for clips. Starred clips are excluded, mirroring how pinned chats are
  // excluded from deleteChatsOlderThan. Cutoff is measured from capturedAt when present so a
  // title or tag edit (which bumps updatedAt) never extends a clip's life.
  async function deleteClipsOlderThanForPanelDataRepo(daysForPanelDataRepo, protectedBlobIdsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numDaysForPanelDataRepo = Number(daysForPanelDataRepo);
    if (!Number.isFinite(numDaysForPanelDataRepo) || numDaysForPanelDataRepo <= 0) {
      throw new Error('Invalid days value');
    }

    var cutoffForPanelDataRepo = new Date(Date.now() - numDaysForPanelDataRepo * 86400000).toISOString();
    var oldClipsForPanelDataRepo = await dbForPanelDataRepo.notes
      .where('noteType').equals('clip')
      .filter(function (clipForPanelDataRepo) {
        if (clipForPanelDataRepo.starred === true) return false;
        var stampForPanelDataRepo = String(clipForPanelDataRepo.capturedAt || clipForPanelDataRepo.createdAt || '');
        if (!stampForPanelDataRepo) return false;
        return stampForPanelDataRepo < cutoffForPanelDataRepo;
      })
      .toArray();

    var oldClipIdsForPanelDataRepo = oldClipsForPanelDataRepo.map(function (cForPanelDataRepo) { return cForPanelDataRepo.id; });

    if (oldClipIdsForPanelDataRepo.length > 0) {
      await dbForPanelDataRepo.transaction('rw', dbForPanelDataRepo.notes, dbForPanelDataRepo.noteVersions, async function () {
        for (var iForPanelDataRepo = 0; iForPanelDataRepo < oldClipIdsForPanelDataRepo.length; iForPanelDataRepo++) {
          await dbForPanelDataRepo.noteVersions.where('noteId').equals(oldClipIdsForPanelDataRepo[iForPanelDataRepo]).delete();
        }
        await dbForPanelDataRepo.notes.bulkDelete(oldClipIdsForPanelDataRepo);
      });
    }

    var pruneResultForPanelDataRepo = await pruneOrphanedBlobsForPanelDataRepo(protectedBlobIdsForPanelDataRepo);
    return {
      deleted: oldClipIdsForPanelDataRepo.length,
      deletedIds: oldClipIdsForPanelDataRepo,
      blobsDeleted: pruneResultForPanelDataRepo.deleted
    };
  }

  async function listNoteVersionsForPanelDataRepo(noteIdForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericNoteIdForPanelDataRepo = Number(noteIdForPanelDataRepo);
    if (!Number.isFinite(numericNoteIdForPanelDataRepo)) return [];
    var versionsForPanelDataRepo = await dbForPanelDataRepo.noteVersions
      .where('noteId').equals(numericNoteIdForPanelDataRepo).sortBy('id');
    // Newest first (id is a monotonic autoincrement, so it mirrors save order).
    versionsForPanelDataRepo.reverse();
    return versionsForPanelDataRepo;
  }

  async function listTasksForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var tasksForPanelDataRepo = await dbForPanelDataRepo.tasks.toArray();
    tasksForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      return new Date(bForPanelDataRepo.updatedAt || 0) - new Date(aForPanelDataRepo.updatedAt || 0);
    });
    return tasksForPanelDataRepo;
  }

  async function createTaskForPanelDataRepo(taskInputForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var inputForPanelDataRepo = taskInputForPanelDataRepo || {};
    var nowForPanelDataRepo = getIsoNowForPanelDataRepo();
    var recordForPanelDataRepo = {
      title: String(inputForPanelDataRepo.title || ''),
      body: String(inputForPanelDataRepo.body || ''),
      dueAt: normalizeTaskDateTimeForPanelDataRepo(inputForPanelDataRepo.dueAt, getTomorrowIsoForPanelDataRepo()),
      reminderAt: normalizeTaskDateTimeForPanelDataRepo(inputForPanelDataRepo.reminderAt, getTomorrowMinusHourIsoForPanelDataRepo()),
      isCompleted: Boolean(inputForPanelDataRepo.isCompleted),
      createdAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, nowForPanelDataRepo),
      updatedAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.updatedAt, nowForPanelDataRepo)
    };
    var taskIdForPanelDataRepo = await dbForPanelDataRepo.tasks.add(recordForPanelDataRepo);
    return dbForPanelDataRepo.tasks.get(taskIdForPanelDataRepo);
  }

  async function updateTaskForPanelDataRepo(idForPanelDataRepo, patchForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var existingForPanelDataRepo = await dbForPanelDataRepo.tasks.get(idForPanelDataRepo);
    if (!existingForPanelDataRepo) {
      throw new Error('Item not found: task ' + idForPanelDataRepo);
    }

    var optsForPanelDataRepo = optionsForPanelDataRepo || {};
    if (optsForPanelDataRepo.baseUpdatedAt != null) {
      var baseUpdatedAtForPanelDataRepo = String(optsForPanelDataRepo.baseUpdatedAt || '');
      var existingUpdatedAtForPanelDataRepo = String(existingForPanelDataRepo.updatedAt || '');
      if (baseUpdatedAtForPanelDataRepo && existingUpdatedAtForPanelDataRepo && baseUpdatedAtForPanelDataRepo !== existingUpdatedAtForPanelDataRepo) {
        throw new Error('TASK_CONFLICT: Task changed in another tab. Reload latest before saving.');
      }
    }

    var patchForUpdate = patchForPanelDataRepo || {};
    var mergedForPanelDataRepo = {
      title: patchForUpdate.title != null ? String(patchForUpdate.title) : String(existingForPanelDataRepo.title || ''),
      body: patchForUpdate.body != null ? String(patchForUpdate.body) : String(existingForPanelDataRepo.body || ''),
      dueAt: normalizeTaskDateTimeForPanelDataRepo(
        patchForUpdate.dueAt != null ? patchForUpdate.dueAt : existingForPanelDataRepo.dueAt,
        getTomorrowIsoForPanelDataRepo()
      ),
      reminderAt: normalizeTaskDateTimeForPanelDataRepo(
        patchForUpdate.reminderAt != null ? patchForUpdate.reminderAt : existingForPanelDataRepo.reminderAt,
        getTomorrowMinusHourIsoForPanelDataRepo()
      ),
      isCompleted: patchForUpdate.isCompleted != null ? Boolean(patchForUpdate.isCompleted) : Boolean(existingForPanelDataRepo.isCompleted),
      createdAt: normalizeTimestampForPanelDataRepo(existingForPanelDataRepo.createdAt, getIsoNowForPanelDataRepo()),
      updatedAt: normalizeTimestampForPanelDataRepo(patchForUpdate.updatedAt, getIsoNowForPanelDataRepo())
    };

    await dbForPanelDataRepo.tasks.update(idForPanelDataRepo, mergedForPanelDataRepo);
    return dbForPanelDataRepo.tasks.get(idForPanelDataRepo);
  }

  async function toggleTaskCompletedForPanelDataRepo(idForPanelDataRepo, nextCompletedForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var existingForPanelDataRepo = await dbForPanelDataRepo.tasks.get(idForPanelDataRepo);
    if (!existingForPanelDataRepo) {
      throw new Error('Item not found: task ' + idForPanelDataRepo);
    }
    var resolvedCompletedForPanelDataRepo = typeof nextCompletedForPanelDataRepo === 'boolean'
      ? nextCompletedForPanelDataRepo
      : !Boolean(existingForPanelDataRepo.isCompleted);
    await dbForPanelDataRepo.tasks.update(idForPanelDataRepo, {
      isCompleted: resolvedCompletedForPanelDataRepo,
      updatedAt: getIsoNowForPanelDataRepo()
    });
    return dbForPanelDataRepo.tasks.get(idForPanelDataRepo);
  }

  async function deleteTaskForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    await dbForPanelDataRepo.tasks.delete(idForPanelDataRepo);
    return true;
  }

  async function listQuestionsForPanelDataRepo() {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var questionsForPanelDataRepo = await dbForPanelDataRepo.questions.toArray();
    questionsForPanelDataRepo.sort(function (aForPanelDataRepo, bForPanelDataRepo) {
      return new Date(bForPanelDataRepo.updatedAt || 0) - new Date(aForPanelDataRepo.updatedAt || 0);
    });
    return questionsForPanelDataRepo;
  }

  async function createQuestionForPanelDataRepo(questionInputForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var inputForPanelDataRepo = questionInputForPanelDataRepo || {};
    var nowForPanelDataRepo = getIsoNowForPanelDataRepo();
    var recordForPanelDataRepo = {
      title: String(inputForPanelDataRepo.title || ''),
      questionText: String(inputForPanelDataRepo.questionText || ''),
      type: inputForPanelDataRepo.type === 'fitb' ? 'fitb' : 'mcq',
      options: normalizeMcqOptionsForPanelDataRepo(inputForPanelDataRepo.options),
      correctAnswer: String(inputForPanelDataRepo.correctAnswer || ''),
      alternativeAnswers: normalizeAlternativeAnswersForPanelDataRepo(inputForPanelDataRepo.alternativeAnswers),
      caseSensitive: Boolean(inputForPanelDataRepo.caseSensitive),
      explanation: String(inputForPanelDataRepo.explanation || ''),
      sourceChatId: inputForPanelDataRepo.sourceChatId != null ? inputForPanelDataRepo.sourceChatId : null,
      intervalStage: Number.isFinite(inputForPanelDataRepo.intervalStage) ? Number(inputForPanelDataRepo.intervalStage) : 0,
      dueAt: normalizeDateOnlyForPanelDataRepo(inputForPanelDataRepo.dueAt, getQuestionDueDateForPanelDataRepo()),
      isPaused: Boolean(inputForPanelDataRepo.isPaused),
      pausedUntil: inputForPanelDataRepo.pausedUntil != null
        ? normalizeDateOnlyForPanelDataRepo(inputForPanelDataRepo.pausedUntil, getQuestionDueDateForPanelDataRepo())
        : null,
      createdAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.createdAt, nowForPanelDataRepo),
      updatedAt: normalizeTimestampForPanelDataRepo(inputForPanelDataRepo.updatedAt, nowForPanelDataRepo)
    };
    var questionIdForPanelDataRepo = await dbForPanelDataRepo.questions.add(recordForPanelDataRepo);
    return dbForPanelDataRepo.questions.get(questionIdForPanelDataRepo);
  }

  async function updateQuestionForPanelDataRepo(idForPanelDataRepo, patchForPanelDataRepo, optionsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var existingForPanelDataRepo = await dbForPanelDataRepo.questions.get(idForPanelDataRepo);
    if (!existingForPanelDataRepo) {
      throw new Error('Item not found: question ' + idForPanelDataRepo);
    }

    var optsForPanelDataRepo = optionsForPanelDataRepo || {};
    if (optsForPanelDataRepo.baseUpdatedAt != null) {
      var baseUpdatedAtForPanelDataRepo = String(optsForPanelDataRepo.baseUpdatedAt || '');
      var existingUpdatedAtForPanelDataRepo = String(existingForPanelDataRepo.updatedAt || '');
      if (baseUpdatedAtForPanelDataRepo && existingUpdatedAtForPanelDataRepo && baseUpdatedAtForPanelDataRepo !== existingUpdatedAtForPanelDataRepo) {
        throw new Error('QUESTION_CONFLICT: Question changed in another tab. Reload latest before saving.');
      }
    }

    var patchForUpdate = patchForPanelDataRepo || {};
    var mergedForPanelDataRepo = {
      title: patchForUpdate.title != null ? String(patchForUpdate.title) : String(existingForPanelDataRepo.title || ''),
      questionText: patchForUpdate.questionText != null ? String(patchForUpdate.questionText) : String(existingForPanelDataRepo.questionText || ''),
      type: patchForUpdate.type != null
        ? (patchForUpdate.type === 'fitb' ? 'fitb' : 'mcq')
        : (existingForPanelDataRepo.type === 'fitb' ? 'fitb' : 'mcq'),
      options: patchForUpdate.options != null
        ? normalizeMcqOptionsForPanelDataRepo(patchForUpdate.options)
        : normalizeMcqOptionsForPanelDataRepo(existingForPanelDataRepo.options),
      correctAnswer: patchForUpdate.correctAnswer != null
        ? String(patchForUpdate.correctAnswer)
        : String(existingForPanelDataRepo.correctAnswer || ''),
      alternativeAnswers: patchForUpdate.alternativeAnswers != null
        ? normalizeAlternativeAnswersForPanelDataRepo(patchForUpdate.alternativeAnswers)
        : normalizeAlternativeAnswersForPanelDataRepo(existingForPanelDataRepo.alternativeAnswers),
      caseSensitive: patchForUpdate.caseSensitive != null
        ? Boolean(patchForUpdate.caseSensitive)
        : Boolean(existingForPanelDataRepo.caseSensitive),
      explanation: patchForUpdate.explanation != null
        ? String(patchForUpdate.explanation)
        : String(existingForPanelDataRepo.explanation || ''),
      sourceChatId: patchForUpdate.sourceChatId !== undefined
        ? (patchForUpdate.sourceChatId != null ? patchForUpdate.sourceChatId : null)
        : (existingForPanelDataRepo.sourceChatId != null ? existingForPanelDataRepo.sourceChatId : null),
      intervalStage: patchForUpdate.intervalStage != null
        ? Number(patchForUpdate.intervalStage) || 0
        : (Number(existingForPanelDataRepo.intervalStage) || 0),
      dueAt: normalizeDateOnlyForPanelDataRepo(
        patchForUpdate.dueAt != null ? patchForUpdate.dueAt : existingForPanelDataRepo.dueAt,
        getQuestionDueDateForPanelDataRepo()
      ),
      isPaused: patchForUpdate.isPaused != null ? Boolean(patchForUpdate.isPaused) : Boolean(existingForPanelDataRepo.isPaused),
      pausedUntil: patchForUpdate.pausedUntil !== undefined
        ? (patchForUpdate.pausedUntil != null
          ? normalizeDateOnlyForPanelDataRepo(patchForUpdate.pausedUntil, getQuestionDueDateForPanelDataRepo())
          : null)
        : (existingForPanelDataRepo.pausedUntil != null
          ? normalizeDateOnlyForPanelDataRepo(existingForPanelDataRepo.pausedUntil, getQuestionDueDateForPanelDataRepo())
          : null),
      createdAt: normalizeTimestampForPanelDataRepo(existingForPanelDataRepo.createdAt, getIsoNowForPanelDataRepo()),
      updatedAt: normalizeTimestampForPanelDataRepo(patchForUpdate.updatedAt, getIsoNowForPanelDataRepo())
    };

    await dbForPanelDataRepo.questions.update(idForPanelDataRepo, mergedForPanelDataRepo);
    return dbForPanelDataRepo.questions.get(idForPanelDataRepo);
  }

  async function deleteQuestionForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    await dbForPanelDataRepo.questions.delete(idForPanelDataRepo);
    return true;
  }

  async function deleteQuestionsForPanelDataRepo(idsForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var normalizedIdsForPanelDataRepo = (Array.isArray(idsForPanelDataRepo) ? idsForPanelDataRepo : [])
      .map(Number)
      .filter(function (idForPanelDataRepo) { return Number.isFinite(idForPanelDataRepo); });
    if (normalizedIdsForPanelDataRepo.length === 0) return 0;
    await dbForPanelDataRepo.questions.bulkDelete(normalizedIdsForPanelDataRepo);
    return normalizedIdsForPanelDataRepo.length;
  }

  async function getNoteForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    return dbForPanelDataRepo.notes.get(Number(idForPanelDataRepo));
  }

  async function getTaskForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    return dbForPanelDataRepo.tasks.get(Number(idForPanelDataRepo));
  }

  async function getQuestionForPanelDataRepo(idForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    return dbForPanelDataRepo.questions.get(Number(idForPanelDataRepo));
  }

  async function getMessageForPanelDataRepo(messageIdForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericIdForPanelDataRepo = Number(messageIdForPanelDataRepo);
    if (!Number.isFinite(numericIdForPanelDataRepo)) throw new Error('Invalid message id');
    return dbForPanelDataRepo.messages.get(numericIdForPanelDataRepo);
  }

  async function updateMessageForPanelDataRepo(messageIdForPanelDataRepo, updatesForPanelDataRepo) {
    var dbForPanelDataRepo = requireDbForPanelDataRepo();
    var numericIdForPanelDataRepo = Number(messageIdForPanelDataRepo);
    if (!Number.isFinite(numericIdForPanelDataRepo)) throw new Error('Invalid message id');
    var safeUpdatesForPanelDataRepo = {};
    if (updatesForPanelDataRepo.content != null) safeUpdatesForPanelDataRepo.content = String(updatesForPanelDataRepo.content);
    if (updatesForPanelDataRepo.usagePromptTokens != null) safeUpdatesForPanelDataRepo.usagePromptTokens = Number(updatesForPanelDataRepo.usagePromptTokens) || 0;
    if (updatesForPanelDataRepo.usageCompletionTokens != null) safeUpdatesForPanelDataRepo.usageCompletionTokens = Number(updatesForPanelDataRepo.usageCompletionTokens) || 0;
    if (updatesForPanelDataRepo.usageTotalTokens != null) safeUpdatesForPanelDataRepo.usageTotalTokens = Number(updatesForPanelDataRepo.usageTotalTokens) || 0;
    if (updatesForPanelDataRepo.usageReasoningTokens != null) safeUpdatesForPanelDataRepo.usageReasoningTokens = Number(updatesForPanelDataRepo.usageReasoningTokens) || 0;
    if (updatesForPanelDataRepo.usageCost != null) safeUpdatesForPanelDataRepo.usageCost = Number(updatesForPanelDataRepo.usageCost) || 0;
    if (updatesForPanelDataRepo.isHidden != null) safeUpdatesForPanelDataRepo.isHidden = Boolean(updatesForPanelDataRepo.isHidden);
    if (typeof updatesForPanelDataRepo.sentFromTabId === 'number' && Number.isInteger(updatesForPanelDataRepo.sentFromTabId) && updatesForPanelDataRepo.sentFromTabId > 0) {
      safeUpdatesForPanelDataRepo.sentFromTabId = updatesForPanelDataRepo.sentFromTabId;
    }
    if (typeof updatesForPanelDataRepo.guideMe === 'boolean') safeUpdatesForPanelDataRepo.guideMe = updatesForPanelDataRepo.guideMe;
    // The agent loop saves both on a user message that answers Deep research questions.
    if (typeof updatesForPanelDataRepo.research === 'boolean') safeUpdatesForPanelDataRepo.research = updatesForPanelDataRepo.research;
    if (typeof updatesForPanelDataRepo.researchAnswer === 'boolean') safeUpdatesForPanelDataRepo.researchAnswer = updatesForPanelDataRepo.researchAnswer;
    await dbForPanelDataRepo.messages.update(numericIdForPanelDataRepo, safeUpdatesForPanelDataRepo);
    return dbForPanelDataRepo.messages.get(numericIdForPanelDataRepo);
  }

  // ---- Macros: saved page steps a user runs with one click ----

  var MACRO_PAGE_MAX_FOR_PANEL_DATA_REPO = 100;

  function macroRulesForPanelDataRepo() {
    var rulesForMacros = (globalScopeForPanelDataRepo.ABChatAgent || {}).macroRules;
    if (!rulesForMacros || typeof rulesForMacros.validateMacro !== 'function') throw new Error('Macro rules are not loaded.');
    return rulesForMacros;
  }

  // The macro's content checked and copied field by field, so a record never holds more than
  // agent/macroRules.js allows, whoever wrote it.
  function checkedMacroContentForPanelDataRepo(inputForCheck) {
    var checkedForMacro = macroRulesForPanelDataRepo().validateMacro(inputForCheck);
    if (!checkedForMacro.ok) throw new Error(checkedForMacro.errors.join(' '));
    return checkedForMacro.macro;
  }

  function isSlugTakenErrorForPanelDataRepo(errForSlug) {
    var nameForSlug = errForSlug && (errForSlug.name || (errForSlug.inner && errForSlug.inner.name));
    return nameForSlug === 'ConstraintError';
  }

  // options: { origin, scope: 'site' | 'others', limit, offset }. 'site' is the macros saved for
  // origin, newest first, as an index range. 'others' walks every macro newest first and skips
  // origin's, stopping once the page is full.
  async function listMacrosForPanelDataRepo(optionsForList) {
    var dbForList = requireDbForPanelDataRepo();
    var optsForList = optionsForList || {};
    var originForList = String(optsForList.origin || '');
    var limitForList = Math.min(MACRO_PAGE_MAX_FOR_PANEL_DATA_REPO, Math.max(1, Number(optsForList.limit) || 50));
    var offsetForList = Math.max(0, Number(optsForList.offset) || 0);
    if (optsForList.scope === 'site') {
      if (!originForList) return [];
      return dbForList.macros
        .where('[origin+updatedAt]').between([originForList, Dexie.minKey], [originForList, Dexie.maxKey])
        .reverse().offset(offsetForList).limit(limitForList).toArray();
    }
    var rowsForList = [];
    var skippedForList = 0;
    await dbForList.macros.orderBy('updatedAt').reverse()
      .until(function () { return rowsForList.length >= limitForList; })
      .each(function (rowForList) {
        if (originForList && rowForList.origin === originForList) return;
        if (skippedForList < offsetForList) { skippedForList++; return; }
        rowsForList.push(rowForList);
      });
    return rowsForList;
  }

  async function getMacroForPanelDataRepo(idForGet) {
    var dbForGet = requireDbForPanelDataRepo();
    var numericIdForGet = Number(idForGet);
    if (!Number.isFinite(numericIdForGet)) return null;
    return (await dbForGet.macros.get(numericIdForGet)) || null;
  }

  async function getMacroBySlugForPanelDataRepo(slugForGet) {
    var dbForGet = requireDbForPanelDataRepo();
    var slugTextForGet = String(slugForGet || '').trim().toLowerCase();
    if (!slugTextForGet) return null;
    return (await dbForGet.macros.where('slug').equals(slugTextForGet).first()) || null;
  }

  async function createMacroForPanelDataRepo(inputForCreate) {
    var dbForCreate = requireDbForPanelDataRepo();
    var contentForCreate = checkedMacroContentForPanelDataRepo(inputForCreate);
    var nowForCreate = getIsoNowForPanelDataRepo();
    var recordForCreate = Object.assign({}, contentForCreate, {
      createdAt: nowForCreate,
      updatedAt: nowForCreate,
      lastRunAt: '',
      lastRunStatus: '',
      lastRunReason: '',
      runCount: 0
    });
    try {
      recordForCreate.id = await dbForCreate.macros.add(recordForCreate);
    } catch (errForCreate) {
      if (isSlugTakenErrorForPanelDataRepo(errForCreate)) throw new Error('Another macro already uses /' + contentForCreate.slug + '.');
      throw errForCreate;
    }
    return recordForCreate;
  }

  // input: the macro's whole content, as the editor saves it. The run fields are kept.
  async function updateMacroForPanelDataRepo(idForUpdate, inputForUpdate) {
    var dbForUpdate = requireDbForPanelDataRepo();
    var existingForUpdate = await dbForUpdate.macros.get(Number(idForUpdate));
    if (!existingForUpdate) throw new Error('That macro no longer exists.');
    var contentForUpdate = checkedMacroContentForPanelDataRepo(inputForUpdate);
    var recordForUpdate = Object.assign({}, contentForUpdate, {
      id: existingForUpdate.id,
      createdAt: existingForUpdate.createdAt || getIsoNowForPanelDataRepo(),
      updatedAt: getIsoNowForPanelDataRepo(),
      lastRunAt: existingForUpdate.lastRunAt || '',
      lastRunStatus: existingForUpdate.lastRunStatus || '',
      lastRunReason: existingForUpdate.lastRunReason || '',
      runCount: Number(existingForUpdate.runCount) || 0
    });
    try {
      await dbForUpdate.macros.put(recordForUpdate);
    } catch (errForUpdate) {
      if (isSlugTakenErrorForPanelDataRepo(errForUpdate)) throw new Error('Another macro already uses /' + contentForUpdate.slug + '.');
      throw errForUpdate;
    }
    return recordForUpdate;
  }

  async function deleteMacroForPanelDataRepo(idForDelete) {
    var dbForDelete = requireDbForPanelDataRepo();
    var numericIdForDelete = Number(idForDelete);
    if (!Number.isFinite(numericIdForDelete)) return false;
    await dbForDelete.transaction('rw', dbForDelete.macros, dbForDelete.macroRuns, async function () {
      await dbForDelete.macroRuns.where('macroId').equals(numericIdForDelete).delete();
      await dbForDelete.macros.delete(numericIdForDelete);
    });
    return true;
  }

  function clipTextForPanelDataRepo(textForClip, capForClip) {
    var textForClipped = String(textForClip == null ? '' : textForClip);
    return textForClipped.length > capForClip ? textForClipped.slice(0, capForClip) : textForClipped;
  }

  // run: { macroId, startedAt, finishedAt, status, failedStep, reason, steps: [{ status, ms, detail }] }.
  // Saves the run, keeps the macro's newest runs only, and stamps the macro with how it went, in
  // one transaction. A run moves its macro to the top of the list, since updatedAt orders it.
  async function addMacroRunForPanelDataRepo(runForAdd) {
    var dbForAdd = requireDbForPanelDataRepo();
    var inputForAdd = runForAdd || {};
    var macroIdForAdd = Number(inputForAdd.macroId);
    if (!Number.isFinite(macroIdForAdd)) throw new Error('A run needs its macro.');
    var keptForAdd = (macroRulesForPanelDataRepo().LIMITS || {}).runsKept || 20;
    var statusForAdd = ['ok', 'failed', 'stopped'].indexOf(inputForAdd.status) !== -1 ? inputForAdd.status : 'failed';
    var recordForAdd = {
      macroId: macroIdForAdd,
      startedAt: String(inputForAdd.startedAt || getIsoNowForPanelDataRepo()),
      finishedAt: String(inputForAdd.finishedAt || getIsoNowForPanelDataRepo()),
      status: statusForAdd,
      failedStep: Number.isInteger(inputForAdd.failedStep) ? inputForAdd.failedStep : -1,
      reason: clipTextForPanelDataRepo(inputForAdd.reason, 400),
      steps: (Array.isArray(inputForAdd.steps) ? inputForAdd.steps : []).slice(0, 100).map(function (stepForAdd) {
        return {
          status: clipTextForPanelDataRepo(stepForAdd && stepForAdd.status, 20),
          ms: Math.max(0, Number(stepForAdd && stepForAdd.ms) || 0),
          detail: clipTextForPanelDataRepo(stepForAdd && stepForAdd.detail, 200)
        };
      })
    };
    await dbForAdd.transaction('rw', dbForAdd.macros, dbForAdd.macroRuns, async function () {
      var macroForAdd = await dbForAdd.macros.get(macroIdForAdd);
      if (!macroForAdd) return;
      recordForAdd.id = await dbForAdd.macroRuns.add(recordForAdd);
      var oldKeysForAdd = await dbForAdd.macroRuns
        .where('[macroId+startedAt]').between([macroIdForAdd, Dexie.minKey], [macroIdForAdd, Dexie.maxKey])
        .reverse().offset(keptForAdd).primaryKeys();
      if (oldKeysForAdd.length) await dbForAdd.macroRuns.bulkDelete(oldKeysForAdd);
      await dbForAdd.macros.update(macroIdForAdd, {
        lastRunAt: recordForAdd.finishedAt,
        lastRunStatus: recordForAdd.status,
        lastRunReason: recordForAdd.reason,
        runCount: (Number(macroForAdd.runCount) || 0) + 1,
        updatedAt: recordForAdd.finishedAt
      });
    });
    return recordForAdd;
  }

  async function listMacroRunsForPanelDataRepo(macroIdForRuns, limitForRuns) {
    var dbForRuns = requireDbForPanelDataRepo();
    var macroIdNumberForRuns = Number(macroIdForRuns);
    if (!Number.isFinite(macroIdNumberForRuns)) return [];
    var capForRuns = Math.min(MACRO_PAGE_MAX_FOR_PANEL_DATA_REPO, Math.max(1, Number(limitForRuns) || 20));
    return dbForRuns.macroRuns
      .where('[macroId+startedAt]').between([macroIdNumberForRuns, Dexie.minKey], [macroIdNumberForRuns, Dexie.maxKey])
      .reverse().limit(capForRuns).toArray();
  }

  nsForPanelDataRepo.panelDataRepo = {
    listChats:                    listChatsForPanelDataRepo,
    listChatsMeta:                listChatsMetaForPanelDataRepo,
    getChat:                      getChatForPanelDataRepo,
    getChatMeta:                  getChatMetaForPanelDataRepo,
    createChat:                   createChatForPanelDataRepo,
    updateChat:                   updateChatForPanelDataRepo,
    deleteChat:                   deleteChatForPanelDataRepo,
    deleteChats:                  deleteChatsForPanelDataRepo,
    listMessagesByChatId:         listMessagesByChatIdForPanelDataRepo,
    getMessage:                   getMessageForPanelDataRepo,
    createMessage:                createMessageForPanelDataRepo,
    updateMessage:                updateMessageForPanelDataRepo,
    bulkReplaceMessagesFromIndex: bulkReplaceMessagesFromIndexForPanelDataRepo,
    listNotes:                    listNotesForPanelDataRepo,
    createNote:                   createNoteForPanelDataRepo,
    createClip:                   createClipForPanelDataRepo,
    updateNote:                   updateNoteForPanelDataRepo,
    deleteNote:                   deleteNoteForPanelDataRepo,
    listNoteVersions:             listNoteVersionsForPanelDataRepo,
    listTasks:                    listTasksForPanelDataRepo,
    createTask:                   createTaskForPanelDataRepo,
    updateTask:                   updateTaskForPanelDataRepo,
    toggleTaskCompleted:          toggleTaskCompletedForPanelDataRepo,
    deleteTask:                   deleteTaskForPanelDataRepo,
    listQuestions:                listQuestionsForPanelDataRepo,
    createQuestion:               createQuestionForPanelDataRepo,
    updateQuestion:               updateQuestionForPanelDataRepo,
    deleteQuestion:               deleteQuestionForPanelDataRepo,
    deleteQuestions:              deleteQuestionsForPanelDataRepo,
    createAttachmentBlob:         createAttachmentBlobForPanelDataRepo,
    getAttachmentBlob:            getAttachmentBlobForPanelDataRepo,
    getAttachmentBlobDataUrlSlice: getAttachmentBlobDataUrlSliceForPanelDataRepo,
    findAttachmentBlobByContentHash: findAttachmentBlobByContentHashForPanelDataRepo,
    deleteAttachmentBlob:         deleteAttachmentBlobForPanelDataRepo,
    deleteAttachmentBlobIfUnreferenced: deleteAttachmentBlobIfUnreferencedForPanelDataRepo,
    updateMediaBlob:              updateMediaBlobForPanelDataRepo,
    sweepMediaFiles:              function () { return sweepMediaFilesForPanelDataRepo([]); },
    clearMediaPending:            clearMediaPendingForPanelDataRepo,
    getNote:                      getNoteForPanelDataRepo,
    getTask:                      getTaskForPanelDataRepo,
    getQuestion:                  getQuestionForPanelDataRepo,
    pruneOrphanedBlobs:           pruneOrphanedBlobsForPanelDataRepo,
    deleteChatsOlderThan:         deleteChatsOlderThanForPanelDataRepo,
    deleteClipsOlderThan:         deleteClipsOlderThanForPanelDataRepo,
    listMacros:                   listMacrosForPanelDataRepo,
    getMacro:                     getMacroForPanelDataRepo,
    getMacroBySlug:               getMacroBySlugForPanelDataRepo,
    createMacro:                  createMacroForPanelDataRepo,
    updateMacro:                  updateMacroForPanelDataRepo,
    deleteMacro:                  deleteMacroForPanelDataRepo,
    addMacroRun:                  addMacroRunForPanelDataRepo,
    listMacroRuns:                listMacroRunsForPanelDataRepo
  };

  globalScopeForPanelDataRepo.ABChatShared = nsForPanelDataRepo;
})();

// Offscreen-hosted agent orchestration loop.
//
// The orchestration loop runs here, in the offscreen document, instead of in the page
// content script (which is destroyed on page navigation, killing any in-flight run).
// The offscreen document is independent of any web page's lifecycle, so a run started
// here keeps going across a page reload; the reloaded panel re-subscribes to the run via
// the existing stream-snapshot catch-up path.
//
// This is a DOM-stripped port of sendChatForPanelRuntime in panel/panelRuntime.js. All
// per-tab UI work (live bubbles, rendering, scrolling, token counters) is removed: every
// tab — including the one that started the run — renders the live turn purely as a stream
// RECEIVER, driven by the stream_* events this loop emits via the service worker.
//
// What still runs here: context building, the LLM stream, tool execution, DB persistence,
// the API log, and the CDP run lease. The page tools (page_observe, page_read, page_act,
// page_spreadsheet, page_layout) are delegated to the target tab's content script, which reads the live
// DOM directly and, for trusted input, reaches the page through cdpClient (bound to the tab id).
(function () {
  var globalScopeForAgentRun = globalThis;
  var nsForAgentRun = globalScopeForAgentRun.ABChatOffscreen || {};

  // The worker sends a large answer to a tool here in pieces (an edited DOCX, a printed PDF, a
  // DOCX's pictures), since one message may carry at most 64 MiB, and agent/toolExec.js takes them
  // from this document's receiver. offscreen/pdfOcr.js registers the same receiver; listen() makes
  // only one, whichever file loads first.
  var byteTransferForAgentRun = (globalScopeForAgentRun.ABChatShared || {}).byteTransfer;
  if (byteTransferForAgentRun) byteTransferForAgentRun.listen('offscreen', chrome.runtime.onMessage);

  var STREAM_TEXT_DEBOUNCE_MS_FOR_AGENT_RUN = 200;
  var TURN_TOTAL_TIMEOUT_MS_FOR_AGENT_RUN = 20 * 60 * 1000;
  // Idle limit: re-armed by every text, tool-call or reasoning chunk, so it measures silence from
  // the model, not how long a reply takes.
  var ITER_STREAM_TIMEOUT_MS_FOR_AGENT_RUN = 180 * 1000;
  var ITER_TOOL_STD_TIMEOUT_MS_FOR_AGENT_RUN = 90 * 1000;
  var ITER_TOOL_IMAGE_TIMEOUT_MS_FOR_AGENT_RUN = 3 * 60 * 1000;
  // view_file on a Word file or a deck lays it out and has Chrome print it before drawing pages.
  var ITER_TOOL_VIEW_TIMEOUT_MS_FOR_AGENT_RUN = 3 * 60 * 1000;
  // generate_questions makes up to three rounds of model calls in one tool call: the questions,
  // a review of them, and a fix for each one that fails its checks.
  var ITER_TOOL_QUIZ_TIMEOUT_MS_FOR_AGENT_RUN = 3 * 60 * 1000;
  // page_save's copy waits for its section, then may scroll it for two minutes (the macro copy's
  // copyScrollMs) to load its rows, so the flat 90 s would cut a long transcript off unsaved.
  var ITER_TOOL_PAGE_SAVE_TIMEOUT_MS_FOR_AGENT_RUN = 3 * 60 * 1000;
  // page_download may wait up to a minute for the user's answer in the downloads consent window,
  // download up to 100 images (300 MB), and wait up to a minute for Chrome to save them.
  var ITER_TOOL_PAGE_DOWNLOAD_TIMEOUT_MS_FOR_AGENT_RUN = 5 * 60 * 1000;
  // The video tool's operations: a look decodes up to 36 frames, speech-to-text sends a long file
  // in five-minute pieces one after another, a generated clip can queue at the provider for
  // minutes, and make renders up to three minutes of 1080p frame by frame.
  var VIDEO_TIMEOUTS_MS_FOR_AGENT_RUN = {
    look: 3 * 60 * 1000, page_look: 2 * 60 * 1000, page_seek: 60 * 1000, transcribe: 12 * 60 * 1000, recipe: 60 * 1000,
    make: 15 * 60 * 1000, generate_clip: 10 * 60 * 1000, generate_music: 4 * 60 * 1000, voiceover: 3 * 60 * 1000
  };
  // The tools whose result may carry pictures for the chat model in _viewImages. The loop sends
  // them in the next request only and saves the result without them. A tool missing here has its
  // pictures dropped with no error; one that is here but should not be could put a page's bytes in
  // a request.
  // page_act and page_observe return a picture only when the loop adds a look to their result
  // (addPageLookForAgentRun), never from the tab.
  var VIEW_PICTURE_TOOL_NAMES_FOR_AGENT_RUN = { view_file: true, page_view: true, take_screenshot: true, web_fetch: true, read: true, page_act: true, page_observe: true, video: true };
  var SOFT_ITERATION_CHECKPOINT_FOR_AGENT_RUN = 20;
  var ITERATION_EXTENSION_SIZE_FOR_AGENT_RUN = 20;
  // Hard ceilings per run, by the model's cost tier. They exist to stop a runaway loop, and a
  // runaway on a cheap model costs little, so cheap models get more room. A model with no known
  // price gets the standard ceilings, because it may be a router such as openrouter/auto that can
  // hand the run to an expensive model.
  var RUN_LIMITS_BY_COST_CATEGORY_FOR_AGENT_RUN = {
    cheap: { maxIterations: 100, maxToolCalls: 100 },
    standard: { maxIterations: 60, maxToolCalls: 60 },
    expensive: { maxIterations: 60, maxToolCalls: 60 },
    extreme: { maxIterations: 60, maxToolCalls: 60 }
  };
  var PROGRESS_WINDOW_ROUNDS_FOR_AGENT_RUN = 5;
  var MIN_PROGRESS_ROUNDS_FOR_EXTENSION_FOR_AGENT_RUN = 2;
  var MAX_IDENTICAL_TOOL_ROUNDS_FOR_AGENT_RUN = 4;
  var MAX_CONSECUTIVE_ALL_FAILURE_ITERS_FOR_AGENT_RUN = 8;
  var MAX_IDENTICAL_FAILING_ROUNDS_FOR_AGENT_RUN = 3;
  var MAX_IDENTICAL_ERROR_ROUNDS_FOR_AGENT_RUN = 4;
  var IDENTICAL_ERROR_HINT_ROUND_FOR_AGENT_RUN = 2;
  var IDENTICAL_ERROR_DECAY_ROUNDS_FOR_AGENT_RUN = 2;
  var IDENTICAL_ERROR_TEXT_MAX_CHARS_FOR_AGENT_RUN = 300;
  var MAX_STREAM_RETRIES_FOR_AGENT_RUN = 3;
  var MAX_CONCURRENT_RUNS_FOR_AGENT_RUN = 3;
  var MIN_TOOL_DISPLAY_MS_FOR_AGENT_RUN = 1500;
  // Only setToolDisplayWaitForTest changes this. Node tests have no one watching the chips, and
  // the 1.5 s wait after every tool round was most of their run time.
  var minToolDisplayMsForAgentRun = MIN_TOOL_DISPLAY_MS_FOR_AGENT_RUN;
  var TOOL_RESULT_API_MAX_CHARS_FOR_AGENT_RUN = 512000;
  var ERROR_NOTICE_MAX_CHARS_FOR_AGENT_RUN = 500;

  var AGENT_NEUTRAL_COMPLETION_FOR_AGENT_RUN = 'I took some actions. Let me know if it looks right or needs more.';
  var AGENT_FALLBACK_RESPONSES_FOR_AGENT_RUN = [
    'Sorry, something went wrong. Please let me know if I should try again.',
    'I wasn\'t able to complete that. Feel free to ask me to try again.',
    'Something didn\'t go as expected. Let me know if you\'d like me to retry.',
    'I ran into an issue and couldn\'t respond. Please try again if you\'d like.',
    'Apologies, I couldn\'t finish my response. Let me know if you want me to give it another go.',
    'I hit a snag and couldn\'t send a reply. Let me know if you\'d like me to try again.'
  ];

  // Tools whose successful execution is a real state change (a create/edit, a generated artifact,
  // or a page mutation), as opposed to a read. A successful mutating call is what makes the neutral
  // "I took some actions" completion truthful; a turn where only reads succeeded, or where every
  // mutation failed, must not claim action was taken. memory always writes; skill and page_layout
  // mutate only for specific operations.
  var MUTATING_TOOL_NAMES_FOR_AGENT_RUN = {
    write: true, edit: true, create_document: true, edit_document: true, convert_document: true, generate_image: true,
    generate_questions: true, page_act: true, memory: true, page_spreadsheet: true, page_download: true
  };
  function isMutatingToolCallForAgentRun(nameForMutCheck, parsedArgsForMutCheck) {
    if (MUTATING_TOOL_NAMES_FOR_AGENT_RUN[nameForMutCheck]) return true;
    var argsForMutCheck = parsedArgsForMutCheck || {};
    if (nameForMutCheck === 'skill') {
      var opForMutCheck = String(argsForMutCheck.operation || '');
      return opForMutCheck === 'create' || opForMutCheck === 'update' || opForMutCheck === 'delete';
    }
    if (nameForMutCheck === 'page_layout') {
      return String(argsForMutCheck.operation || '') !== 'scan';
    }
    if (nameForMutCheck === 'video') {
      return VIDEO_MUTATING_OPERATIONS_FOR_AGENT_RUN[String(argsForMutCheck.operation || '')] === true;
    }
    return false;
  }
  // The video tool's operations that make a file or move the player. look and transcribe only read.
  var VIDEO_MUTATING_OPERATIONS_FOR_AGENT_RUN = { make: true, generate_clip: true, generate_music: true, voiceover: true, page_seek: true };

  // What the model sees after a document is made, by create_document, edit_document, convert_document, eval
  // returning __document__, or edit on an HTML file. The file itself (dataUrl) is saved and shown to the user, never sent back. The
  // generator's own note (images it could not re-embed), the theme it used and its warnings
  // (characters a PDF could not show, rows it left out) are passed on, so the model can tell the
  // user and reuse the theme for the next file. A PDF made in the same call (also_pdf) is described
  // under pdf, with only the note and warnings the first file did not already give; when it could
  // not be made, pdf_error says why and the first file still stands. Nothing here says how to look
  // at the file: the loop looks at every file it can draw (lookAtSavedFileForRun) and writes the
  // outcome into this result once the file is saved.
  // The formats the loop looks at when create_document or __document__ makes them. An HTML page is
  // also looked at when edit saves a new copy of it.
  var LOOKED_AT_FORMATS_FOR_AGENT_RUN = { pdf: true, docx: true, pptx: true, html: true };
  // generate_image's for_document flag: true only when the model set it to true.
  function isForDocumentImageCallForRun(toolCallForFlag) {
    var argsForFlag = {};
    try { argsForFlag = JSON.parse(String((toolCallForFlag && toolCallForFlag.function && toolCallForFlag.function.arguments) || '{}')) || {}; } catch (errForFlag) { argsForFlag = {}; }
    return argsForFlag.for_document === true;
  }
  function documentResultForModelForRun(documentForModel) {
    var safeDocumentForModel = documentForModel || {};
    var resultForModel = {
      ok: true,
      format: safeDocumentForModel.format || '',
      filename: safeDocumentForModel.filename || '',
      mimeType: safeDocumentForModel.mimeType || '',
      size: Number(safeDocumentForModel.size) || 0,
      note: (safeDocumentForModel.companion && typeof safeDocumentForModel.companion.dataUrl === 'string'
        ? 'The generated document and its PDF have been saved and displayed to the user.'
        : 'The generated document has been saved and displayed to the user.')
        + (safeDocumentForModel.note ? ' ' + String(safeDocumentForModel.note) : '')
    };
    if (safeDocumentForModel.theme) resultForModel.theme = String(safeDocumentForModel.theme);
    // A file saved with its source text (an HTML file) carries the rev that edit takes.
    if (typeof safeDocumentForModel.rev === 'string' && safeDocumentForModel.rev) resultForModel.rev = safeDocumentForModel.rev;
    if (Array.isArray(safeDocumentForModel.warnings) && safeDocumentForModel.warnings.length) {
      resultForModel.warnings = safeDocumentForModel.warnings.map(String);
    }
    var companionForModel = safeDocumentForModel.companion;
    if (companionForModel && typeof companionForModel.dataUrl === 'string') {
      resultForModel.pdf = {
        filename: companionForModel.filename || '',
        size: Number(companionForModel.size) || 0
      };
      if (companionForModel.note) resultForModel.pdf.note = String(companionForModel.note);
      if (Array.isArray(companionForModel.warnings) && companionForModel.warnings.length) {
        resultForModel.pdf.warnings = companionForModel.warnings.map(String);
      }
    } else if (safeDocumentForModel.companionError) {
      resultForModel.pdf_error = String(safeDocumentForModel.companionError);
    }
    return resultForModel;
  }

  // Appended when the assembled request would otherwise end on an assistant message. Google AI
  // Studio rejects those outright ("Requests ending with a model turn are not supported."), while
  // OpenAI- and Anthropic-backed models silently treat them as a prefill, so the same message list
  // works on one provider and 400s on another.
  var CONTINUATION_TURN_TEXT_FOR_AGENT_RUN = 'Continue.';

  // Enforced immediately before every completion call. Anything the loop appends after a tool
  // result (a display-only artifact message, a canned notice, a salvaged partial) can leave a
  // model turn last; ending on a user turn is accepted by every provider. Only a trailing
  // assistant message WITHOUT tool_calls is patched: an assistant message carrying tool_calls must
  // be answered by tool messages, and appending a user turn there would break a different rule.
  function ensureRequestDoesNotEndWithModelTurnForAgentRun(messagesForGuard) {
    if (!Array.isArray(messagesForGuard) || messagesForGuard.length === 0) return messagesForGuard;
    var lastForGuard = messagesForGuard[messagesForGuard.length - 1];
    if (!lastForGuard || lastForGuard.role !== 'assistant') return messagesForGuard;
    if (Array.isArray(lastForGuard.tool_calls) && lastForGuard.tool_calls.length > 0) return messagesForGuard;
    messagesForGuard.push({ role: 'user', content: CONTINUATION_TURN_TEXT_FOR_AGENT_RUN });
    return messagesForGuard;
  }

  // chatId -> { controller, toolsDoneAt, textDebounceTimer, pendingText }
  var runsForAgentRun = new Map();
  // chatId -> the promise of a /compact for that chat. A run that starts meanwhile waits for it
  // before reading the chat, and /compact refuses a chat with a run, so the two never overlap.
  var compactionsInFlightForAgentRun = new Map();
  // A /compact holds back any run on its chat, so a summarizer that never answers is cut off.
  var MANUAL_COMPACTION_TIMEOUT_MS_FOR_AGENT_RUN = 120000;

  function getRepoForAgentRun() {
    return (globalScopeForAgentRun.ABChatShared || {}).panelDataRepo || null;
  }
  function getAgentNsForAgentRun() {
    return globalScopeForAgentRun.ABChatAgent || {};
  }
  function getApiLoggerForAgentRun() {
    return (globalScopeForAgentRun.ABChatContent || {}).apiLogger || null;
  }

  // ---- compaction: shared by a run's own and the /compact command ----

  // Saves a compaction that folded something. Returns false when the chat could not be updated.
  async function persistCompactionForAgentRun(repoForPersist, chatIdForPersist, resultForPersist) {
    if (!repoForPersist || typeof repoForPersist.updateChat !== 'function') return false;
    try {
      await repoForPersist.updateChat(chatIdForPersist, {
        compactionSummary: resultForPersist.summaryText,
        compactionSkillsRead: resultForPersist.skillsRead,
        compactedThroughMessageId: resultForPersist.compactedThroughMessageId,
        compactionUpdatedAt: new Date().toISOString()
      });
      return true;
    } catch (errForPersist) {
      return false;
    }
  }

  // Logs the summarizer call of a compaction (section 30): success, error, or cancelled. Nothing is
  // logged when the compactor decided there was nothing to fold, since then no call was made.
  // statusForLog is 'cancelled' for a stopped run, or '' to take the status from the result.
  function logCompactionForAgentRun(chatIdForLog, resultForLog, startForLog, requestedModelForLog, statusForLog, errorTextForLog) {
    var calledForLog = !resultForLog || resultForLog.didCompact || resultForLog.reason === 'summary-failed';
    if (!calledForLog) return;
    var loggerForLog = getApiLoggerForAgentRun();
    if (!loggerForLog || typeof loggerForLog.writeLog !== 'function') return;
    var succeededForLog = !!(resultForLog && resultForLog.didCompact);
    var finalStatusForLog = succeededForLog ? 'success' : (statusForLog || 'error');
    try {
      loggerForLog.writeLog({
        requestType: 'compaction',
        timestamp: new Date(startForLog).toISOString(),
        chatId: chatIdForLog,
        model: (succeededForLog && resultForLog.summarizerModel) || requestedModelForLog || null,
        iterationCount: 1,
        totalLatencyMs: Date.now() - startForLog,
        status: finalStatusForLog,
        errorMessage: succeededForLog ? '' : (errorTextForLog || (finalStatusForLog === 'cancelled' ? 'Stopped before the summary came back.' : 'The summary request failed.')),
        responseContent: succeededForLog ? (resultForLog.summaryText || null) : null,
        usage: succeededForLog ? (resultForLog.summarizerUsage || null) : null
      }).catch(function () {});
    } catch (errForLog) { /* logging never breaks the call */ }
  }

  // The /compact command: folds everything before the chat's last two user turns into the summary,
  // whatever the chat's size. Its cost is in the API log only, like a title's, since no run saves a
  // message for it. Answers { ok: true } or { ok: false, reason } for the panel to word.
  async function compactNowForAgentRun(paramsForCompactNow) {
    var chatIdForCompactNow = Number(paramsForCompactNow && paramsForCompactNow.chatId);
    if (!Number.isFinite(chatIdForCompactNow)) return { ok: false, reason: 'unavailable' };
    if (runsForAgentRun.has(chatIdForCompactNow)) return { ok: false, reason: 'running' };
    if (compactionsInFlightForAgentRun.has(chatIdForCompactNow)) return { ok: false, reason: 'busy' };
    var promiseForCompactNow = runManualCompactionForAgentRun(chatIdForCompactNow, paramsForCompactNow || {});
    compactionsInFlightForAgentRun.set(chatIdForCompactNow, promiseForCompactNow);
    try {
      return await promiseForCompactNow;
    } catch (errForCompactNow) {
      return { ok: false, reason: 'summary-failed' };
    } finally {
      compactionsInFlightForAgentRun.delete(chatIdForCompactNow);
    }
  }

  async function runManualCompactionForAgentRun(chatIdForManual, paramsForManual) {
    var apiKeyForManual = String(paramsForManual.apiKey || '');
    var modelForManual = String(paramsForManual.model || '');
    if (!apiKeyForManual || !modelForManual) return { ok: false, reason: 'no-key' };
    var repoForManual = getRepoForAgentRun();
    var compactorForManual = getAgentNsForAgentRun().compactor;
    if (!repoForManual || typeof repoForManual.getChat !== 'function' || !compactorForManual || typeof compactorForManual.maybeCompact !== 'function') {
      return { ok: false, reason: 'unavailable' };
    }
    var secondaryModelsForManual = (globalScopeForAgentRun.ABChatShared || {}).secondaryModels || null;
    var cheapModelForManual = secondaryModelsForManual
      ? secondaryModelsForManual.cheapModel(paramsForManual.cheapModel)
      : String(paramsForManual.cheapModel || '');
    var chatForManual = null;
    try { chatForManual = await repoForManual.getChat(chatIdForManual); } catch (errForManualRead) { chatForManual = null; }
    if (!chatForManual) return { ok: false, reason: 'unavailable' };

    var controllerForManual = new AbortController();
    var timedOutForManual = false;
    var timerForManual = setTimeout(function () {
      timedOutForManual = true;
      controllerForManual.abort();
    }, MANUAL_COMPACTION_TIMEOUT_MS_FOR_AGENT_RUN);
    var startForManual = Date.now();
    var resultForManual = null;
    try {
      resultForManual = await compactorForManual.maybeCompact({
        force: true,
        apiKey: apiKeyForManual,
        model: modelForManual,
        summarizerModel: cheapModelForManual,
        messages: Array.isArray(chatForManual.messages) ? chatForManual.messages : [],
        existingSummary: typeof chatForManual.compactionSummary === 'string' ? chatForManual.compactionSummary : '',
        existingSkillsRead: Array.isArray(chatForManual.compactionSkillsRead) ? chatForManual.compactionSkillsRead : [],
        loadSkillNotes: function () {
          return loadAgentMemoryContextForAgentRun(repoForManual).then(function (memCtxForManual) {
            return memCtxForManual.agentSkills;
          });
        },
        compactedThroughMessageId: chatForManual.compactedThroughMessageId != null ? chatForManual.compactedThroughMessageId : null,
        signal: controllerForManual.signal
      });
    } catch (errForManual) {
      resultForManual = null;
    } finally {
      clearTimeout(timerForManual);
    }
    logCompactionForAgentRun(chatIdForManual, resultForManual, startForManual, cheapModelForManual, '',
      timedOutForManual ? 'No summary came back within ' + Math.round(MANUAL_COMPACTION_TIMEOUT_MS_FOR_AGENT_RUN / 1000) + ' seconds.' : '');
    if (!resultForManual) return { ok: false, reason: 'summary-failed' };
    if (!resultForManual.didCompact) return { ok: false, reason: resultForManual.reason || 'nothing-new' };
    if (!(await persistCompactionForAgentRun(repoForManual, chatIdForManual, resultForManual))) {
      return { ok: false, reason: 'save-failed' };
    }
    return { ok: true };
  }

  // ---- stream event emission (offscreen -> SW -> all tabs) ----

  function emitForAgentRun(eventForEmit, chatIdForEmit, payloadForEmit) {
    try {
      chrome.runtime.sendMessage({
        action: 'offscreenStreamBroadcast',
        event: eventForEmit,
        chatId: Number(chatIdForEmit),
        payload: payloadForEmit || null
      }, function () { void chrome.runtime.lastError; });
    } catch (errForEmit) { /* best effort */ }
  }

  // Tells the service worker how a run ended. The worker decides whether the user gets a system
  // notification, which this document cannot show itself.
  function reportRunFinishedForAgentRun(reportForFinish) {
    try {
      chrome.runtime.sendMessage({ action: 'agentRunFinished', report: reportForFinish }, function () { void chrome.runtime.lastError; });
    } catch (errForFinish) { /* best effort */ }
  }

  function emitStreamTextDebouncedForAgentRun(chatIdForText, accTextForText) {
    var runForText = runsForAgentRun.get(Number(chatIdForText));
    if (!runForText) return;
    runForText.pendingText = accTextForText;
    if (runForText.textDebounceTimer) return;
    runForText.textDebounceTimer = setTimeout(function () {
      runForText.textDebounceTimer = null;
      var textForFlush = runForText.pendingText;
      runForText.pendingText = null;
      if (textForFlush != null) {
        emitForAgentRun('stream_text', chatIdForText, { accText: textForFlush });
      }
    }, STREAM_TEXT_DEBOUNCE_MS_FOR_AGENT_RUN);
  }

  function flushStreamTextForAgentRun(chatIdForFlush) {
    var runForFlush = runsForAgentRun.get(Number(chatIdForFlush));
    if (!runForFlush) return;
    if (runForFlush.textDebounceTimer) {
      clearTimeout(runForFlush.textDebounceTimer);
      runForFlush.textDebounceTimer = null;
    }
    if (runForFlush.pendingText != null) {
      emitForAgentRun('stream_text', chatIdForFlush, { accText: runForFlush.pendingText });
      runForFlush.pendingText = null;
    }
  }

  // ---- page-DOM tool delegation (offscreen -> SW -> target tab content script) ----

  function delegatePageToolForAgentRun(toolForDelegate, argsForDelegate, chatIdForDelegate, identityForDelegate) {
    return new Promise(function (resolveForDelegate) {
      try {
        // The SW resolves the target tab from an in-memory map that an MV3 recycle can wipe
        // mid-run. Carry the authoritative targetTabId (held in the run state) so the SW can
        // re-seed that map instead of failing every page tool with "No target tab".
        var runForDelegate = runsForAgentRun.get(Number(chatIdForDelegate));
        var targetTabIdForDelegate = runForDelegate && typeof runForDelegate.targetTabId === 'number'
          ? runForDelegate.targetTabId
          : null;
        // Run/tool-call identity for page-action telemetry, carried to the content script that
        // executes the tool so its record joins back to the LLM turn. Absent for the screenshot
        // capture delegation, which is not a logged page mutator.
        var idForDelegate = identityForDelegate || {};
        // A stop is passed on only to tabs with a page_act, a page_spreadsheet or a page_read with
        // expand still running, the page tools that click, or a page_save's copy, which can scroll a
        // section for two minutes.
        var stoppableForDelegate = toolForDelegate === 'page_act' || toolForDelegate === 'page_spreadsheet' || toolForDelegate === '__macro_copy__'
          || (toolForDelegate === 'page_read' && !!argsForDelegate && argsForDelegate.expand === true);
        var tabsInFlightForDelegate = stoppableForDelegate
          && runForDelegate && runForDelegate.pageToolTabsInFlight instanceof Map && typeof targetTabIdForDelegate === 'number'
          ? runForDelegate.pageToolTabsInFlight
          : null;
        if (tabsInFlightForDelegate) tabsInFlightForDelegate.set(targetTabIdForDelegate, (tabsInFlightForDelegate.get(targetTabIdForDelegate) || 0) + 1);
        var doneInFlightForDelegate = function () {
          if (!tabsInFlightForDelegate) return;
          var leftForDelegate = (tabsInFlightForDelegate.get(targetTabIdForDelegate) || 1) - 1;
          if (leftForDelegate > 0) tabsInFlightForDelegate.set(targetTabIdForDelegate, leftForDelegate);
          else tabsInFlightForDelegate.delete(targetTabIdForDelegate);
          tabsInFlightForDelegate = null;
        };
        chrome.runtime.sendMessage({
          action: 'delegatePageTool',
          tool: toolForDelegate,
          args: argsForDelegate || {},
          chatId: Number(chatIdForDelegate),
          targetTabId: targetTabIdForDelegate,
          runId: idForDelegate.runId != null ? idForDelegate.runId : (runForDelegate && runForDelegate.runId) || null,
          toolCallId: idForDelegate.toolCallId != null ? idForDelegate.toolCallId : null,
          iteration: idForDelegate.iteration != null ? idForDelegate.iteration : null
        }, function (responseForDelegate) {
          doneInFlightForDelegate();
          if (chrome.runtime.lastError) {
            resolveForDelegate({ ok: false, error: 'The page could not be reached to run this action (' + (chrome.runtime.lastError.message || 'no response') + '). The tab may have been closed or be mid-navigation.' });
            return;
          }
          if (!responseForDelegate || responseForDelegate.ok !== true) {
            resolveForDelegate((responseForDelegate && responseForDelegate.result) || { ok: false, error: (responseForDelegate && responseForDelegate.error) || 'The page tool could not be run on the target tab.' });
            return;
          }
          resolveForDelegate(responseForDelegate.result);
        });
      } catch (errForDelegate) {
        if (typeof doneInFlightForDelegate === 'function') doneInFlightForDelegate();
        resolveForDelegate({ ok: false, error: 'Failed to delegate page tool: ' + ((errForDelegate && errForDelegate.message) || String(errForDelegate)) });
      }
    });
  }

  function buildCaptureScreenshotForAgentRun(chatIdForCapture) {
    // take_screenshot calls context.captureScreenshot() and expects { ok, dataUrl }.
    // The capture (which must hide the panel first) can only happen in the target tab's
    // content script, so it is delegated there.
    return function captureScreenshotDelegatedForAgentRun() {
      return delegatePageToolForAgentRun('__capture_screenshot__', {}, chatIdForCapture);
    };
  }

  // page_view's collector runs in the target tab's content script, which can see the page and
  // capture its screen; the tool that draws the pictures runs here (agent/toolExec.js).
  // page_download's collector runs in the target tab too (tools/pageView.js): it lists the images
  // and their addresses, and the tool downloads and saves them here.
  function buildCollectPageImagesForAgentRun(chatIdForCollect) {
    return function collectPageImagesDelegatedForAgentRun(argsForCollect) {
      return delegatePageToolForAgentRun('__page_download_collect__', argsForCollect || {}, chatIdForCollect);
    };
  }

  // The video tool's page_look and page_seek work on the <video> in the target tab
  // (tools/pageVideo.js); the frames come back here to be drawn and shown.
  function buildPageVideoForAgentRun(chatIdForVideo) {
    return function pageVideoDelegatedForAgentRun(argsForVideo) {
      return delegatePageToolForAgentRun('__page_video__', argsForVideo || {}, chatIdForVideo);
    };
  }

  function buildCollectPageMediaForAgentRun(chatIdForCollect) {
    return function collectPageMediaDelegatedForAgentRun(argsForCollect) {
      return delegatePageToolForAgentRun('__page_view_collect__', argsForCollect || {}, chatIdForCollect);
    };
  }

  // The page tools all run in the target tab's content script, where `document` is the live
  // page: that is what makes the ref snapshot, the panel click-through occlusion, the
  // elementFromPoint target probe, the mutation/URL/title observation, and the focus readback
  // work. Run from the offscreen document they would target the empty offscreen DOM instead,
  // so the panel would silently occlude clicks and the observability fields would be meaningless.
  var PAGE_DELEGATED_TOOLS_FOR_AGENT_RUN = {
    page_observe: true, page_act: true, page_read: true, page_spreadsheet: true, page_layout: true, page_guide: true
  };

  // page_save copies in the target tab, with a macro copy step's __macro_copy__ (the tab hands only
  // page_ and __macro_ names to its page-tool runner), and saves here. Saved from the tab, the new
  // clip or note would carry that tab's sync id, and its own panel would skip the change as its echo.
  function buildCopyPageForAgentRun(chatIdForCopy, identityForCopy) {
    return function copyPageDelegatedForAgentRun(argsForCopy) {
      return delegatePageToolForAgentRun('__macro_copy__', argsForCopy || {}, chatIdForCopy, identityForCopy);
    };
  }

  // The instruction of a page_guide call in this round that put a step on the page, or ''. A step
  // on the page ends the run, since the user acts next and their reply starts the next run.
  function guideInstructionShownInRoundForAgentRun(toolCallsForGuide, toolResultsForGuide) {
    if (!Array.isArray(toolCallsForGuide) || !Array.isArray(toolResultsForGuide)) return '';
    for (var guideIdxForRound = 0; guideIdxForRound < toolCallsForGuide.length; guideIdxForRound++) {
      var callForGuide = toolCallsForGuide[guideIdxForRound];
      var nameForGuide = callForGuide && callForGuide.function ? callForGuide.function.name : '';
      var resultForGuide = toolResultsForGuide[guideIdxForRound];
      if (nameForGuide !== 'page_guide' || !resultForGuide || resultForGuide.ok !== true || resultForGuide.shown !== true) continue;
      var argsForGuide = {};
      try { argsForGuide = JSON.parse(String(callForGuide.function.arguments || '{}')) || {}; } catch (eArgsForGuide) { argsForGuide = {}; }
      var instructionForGuide = typeof argsForGuide.instruction === 'string' ? argsForGuide.instruction.replace(/\s+/g, ' ').trim() : '';
      if (instructionForGuide) return instructionForGuide;
    }
    return '';
  }

  // The questions of an ask_research_questions call in this round that the tool accepted, or null.
  // Asking ends the run, since the user answers next and their answer starts the research.
  function researchQuestionsAskedInRoundForAgentRun(toolCallsForAsk, toolResultsForAsk) {
    if (!Array.isArray(toolCallsForAsk) || !Array.isArray(toolResultsForAsk)) return null;
    for (var askIdxForRound = 0; askIdxForRound < toolCallsForAsk.length; askIdxForRound++) {
      var callForAsk = toolCallsForAsk[askIdxForRound];
      var nameForAsk = callForAsk && callForAsk.function ? callForAsk.function.name : '';
      var resultForAsk = toolResultsForAsk[askIdxForRound];
      if (nameForAsk !== 'ask_research_questions' || !resultForAsk || resultForAsk.ok !== true || resultForAsk.asked !== true) continue;
      if (Array.isArray(resultForAsk.questions) && resultForAsk.questions.length > 0) return resultForAsk.questions;
    }
    return null;
  }

  // Order-independent signature of a round's tool calls (name + canonicalized arguments),
  // used to detect a degenerate loop where the model re-issues the identical failing call
  // without adapting. Arguments are re-stringified with sorted keys so a pure key reorder
  // still compares equal; unparseable arguments fall back to the raw string.
  function canonicalizeJsonForAgentRun(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonicalizeJsonForAgentRun).join(',') + ']';
    var keys = Object.keys(value).sort();
    return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + canonicalizeJsonForAgentRun(value[k]); }).join(',') + '}';
  }

  function computeToolRoundSignatureForAgentRun(toolCalls) {
    if (!toolCalls || !toolCalls.length) return '';
    var parts = toolCalls.map(function (tc) {
      var fn = tc && tc.function ? tc.function : {};
      var nameForSig = fn.name || '';
      var argsRaw = typeof fn.arguments === 'string' ? fn.arguments : '';
      var argsCanon;
      try { argsCanon = canonicalizeJsonForAgentRun(JSON.parse(argsRaw || '{}')); }
      catch (e) { argsCanon = argsRaw; }
      return nameForSig + '\x00' + argsCanon;
    });
    parts.sort();
    return parts.join('\x01');
  }

  // Is this tool result a failure? Single definition, shared by the all-failed check, the
  // mutating-progress scan, and the error signature, so those three cannot disagree about what
  // counts as an error.
  function isFailedToolResultForAgentRun(resultForFail) {
    return !resultForFail || resultForFail.ok === false
      || (typeof resultForFail === 'object' && typeof resultForFail.error === 'string');
  }

  // Order-independent signature of the ERRORS a round produced (tool name + error text), plus
  // the distinct error texts for the corrective note. This catches the degenerate loop the
  // argument signature above misses: a model that keeps hitting the same rejection while
  // varying the values it sends, so no two rounds are ever byte-identical. Error text is the
  // stable part of a failed result (a snapshot or ids around it change every call), so it is
  // the only part signed.
  function computeToolErrorSignatureForAgentRun(toolCalls, toolResults) {
    var partsForErrSig = [];
    var textsForErrSig = [];
    for (var iForErrSig = 0; iForErrSig < toolCalls.length; iForErrSig++) {
      var resultForErrSig = toolResults[iForErrSig];
      if (!isFailedToolResultForAgentRun(resultForErrSig)) continue;
      var fnForErrSig = toolCalls[iForErrSig] && toolCalls[iForErrSig].function
        ? toolCalls[iForErrSig].function : {};
      var nameForErrSig = fnForErrSig.name || '';
      var errorForErrSig = resultForErrSig && typeof resultForErrSig.error === 'string'
        ? resultForErrSig.error : '(no error text)';
      if (errorForErrSig.length > IDENTICAL_ERROR_TEXT_MAX_CHARS_FOR_AGENT_RUN) {
        errorForErrSig = errorForErrSig.slice(0, IDENTICAL_ERROR_TEXT_MAX_CHARS_FOR_AGENT_RUN);
      }
      partsForErrSig.push(nameForErrSig + '\x00' + errorForErrSig);
      var labelForErrSig = (nameForErrSig ? nameForErrSig + ': ' : '') + errorForErrSig;
      if (textsForErrSig.indexOf(labelForErrSig) === -1) textsForErrSig.push(labelForErrSig);
    }
    partsForErrSig.sort();
    return { signature: partsForErrSig.join('\x01'), texts: textsForErrSig };
  }

  // Rebind the run's active target tab to newTargetTabId, releasing any CDP lease held on the
  // previous target so the next trusted page_act re-acquires it on the new tab. Called after a
  // successful switch_tab / create_tab(active) / close_tab(of the current target).
  function applyTabRebindForAgentRun(runStateForRebind, newTargetTabId) {
    if (!runStateForRebind) return;
    if (typeof newTargetTabId !== 'number' || !isFinite(newTargetTabId)) return;
    if (runStateForRebind.targetTabId === newTargetTabId) return;
    if (runStateForRebind.cdpLeaseHeld && runStateForRebind.cdpClient && typeof runStateForRebind.cdpClient.release === 'function') {
      try { runStateForRebind.cdpClient.release(runStateForRebind.targetTabId, true); } catch (eRelForRebind) { /* old tab may be gone */ }
      runStateForRebind.cdpLeaseHeld = false;
    }
    runStateForRebind.targetTabId = newTargetTabId;
  }

  // The worker lists the tabs a page action opened (a link with target="_blank", window.open) in
  // the private _openedTabs field. Page tools stay on the tab they were acting on, so the result
  // says that in words and names the new tab's id for switch_tab. Without it the model reads the
  // unchanged page as a click that did nothing, clicks again, and opens another tab.
  function openedTabsNoteForAgentRun(openedTabs, actingTabId, actingTabInFront) {
    var idsForNote = openedTabs.map(function (tabForNote) { return tabForNote.id; });
    var frontForNote = openedTabs.filter(function (tabForNote) { return tabForNote.active; });
    var namedForNote = idsForNote.length === 1 ? 'tab ' + idsForNote[0] : 'tabs ' + idsForNote.join(', ');
    var actingForNote = typeof actingTabId === 'number' ? 'tab ' + actingTabId : 'the tab it ran on';
    var noteForOpened = 'This action opened ' + namedForNote;
    if (frontForNote.length) {
      noteForOpened += idsForNote.length === 1
        ? ', and Chrome brought it to the front.'
        : ', and Chrome brought tab ' + frontForNote[0].id + ' to the front.';
    } else {
      noteForOpened += ' in the background.';
    }
    noteForOpened += ' The action worked even if ' + actingForNote + ' looks unchanged; repeating it would open another tab.';
    noteForOpened += ' Page tools still act on ' + actingForNote;
    if (actingTabInFront === false && typeof actingTabId === 'number') {
      noteForOpened += ', which is now behind another tab, so take_screenshot and page_view cannot capture it until switch_tab brings it back to the front';
    }
    noteForOpened += '. To work on the new page, call switch_tab with tab_id ' + (frontForNote.length ? frontForNote[0].id : idsForNote[0]) + '.';
    return noteForOpened;
  }

  function reportOpenedTabsForAgentRun(resultForOpened, actingTabIdForOpened) {
    if (!resultForOpened || typeof resultForOpened !== 'object' || !('_openedTabs' in resultForOpened)) return resultForOpened;
    var copyForOpened = Object.assign({}, resultForOpened);
    var factsForOpened = copyForOpened._openedTabs;
    delete copyForOpened._openedTabs;
    var rawTabsForOpened = factsForOpened && Array.isArray(factsForOpened.tabs) ? factsForOpened.tabs : [];
    var tabsForOpened = [];
    for (var iForOpened = 0; iForOpened < rawTabsForOpened.length; iForOpened++) {
      var rawForOpened = rawTabsForOpened[iForOpened];
      if (!rawForOpened || !isFinite(Number(rawForOpened.id))) continue;
      tabsForOpened.push({
        id: Number(rawForOpened.id),
        title: String(rawForOpened.title || ''),
        url: String(rawForOpened.url || ''),
        active: rawForOpened.active === true
      });
    }
    if (!tabsForOpened.length) return copyForOpened;
    copyForOpened.opened_tabs = tabsForOpened;
    // The page did respond, by opening a tab. The no-change flag tells the model to doubt the
    // action and re-check, which here would end in a second click and a second tab.
    delete copyForOpened.no_observable_change;
    delete copyForOpened.no_observable_change_note;
    copyForOpened.tab_note = openedTabsNoteForAgentRun(tabsForOpened, actingTabIdForOpened, factsForOpened.actingTabInFront);
    return copyForOpened;
  }

  // Names the tab a user message was sent from, in that message, in every request. A chat whose
  // last run moved to another tab otherwise reads as still being on that tab, and switch_tab,
  // create_tab and close_tab results (which name current_tab and previous_tab) have a starting
  // point to compare with. Built from the message's saved sentFromTabId, so an older message keeps
  // its note word for word after newer ones arrive. The tag carries no explanation. The agent's
  // system prompt explains it once, so each message pays for the id only. The id only: a tab's
  // title and URL go out with a message only when the user has page context turned on, as
  // <current_page>.
  function sentFromTabNoteForAgentRun(tabIdForNote) {
    if (typeof tabIdForNote !== 'number' || !Number.isInteger(tabIdForNote) || tabIdForNote <= 0) return '';
    return '<sent_from_tab id="' + tabIdForNote + '" />';
  }

  function latestUserMessageIndexForAgentRun(messagesForIndex) {
    for (var iForIndex = messagesForIndex.length - 1; iForIndex >= 0; iForIndex--) {
      var messageForIndex = messagesForIndex[iForIndex];
      if (messageForIndex && messageForIndex.role === 'user' && !messageForIndex.systemNotice) return iForIndex;
    }
    return -1;
  }

  // ---- page_act and page_observe looks (agent/pageLookRules.js) ----

  // Takes the tab's private _lookHint off the result in every case, decides whether to look, and when
  // it does, asks the tab for the capture and the boxes of the refs the result listed, draws them
  // (offscreen/fileViewRender.js), and puts the picture in _viewImages, which the round's result
  // handling queues like any other picture. A picture is reserved before the tab is asked, as
  // page_view does, so two calls in one response cannot both pass the limit; it is given back when
  // nothing is shown. A look the model asked for that cannot be shown says why in the result's look
  // field. One taken on its own that fails adds nothing.
  async function addPageLookForAgentRun(nameForLook, argsForLook, resultForLook, contextForLook) {
    var resultOutForLook = resultForLook;
    if (resultOutForLook && typeof resultOutForLook === 'object' && '_lookHint' in resultOutForLook) {
      resultOutForLook = Object.assign({}, resultOutForLook);
      delete resultOutForLook._lookHint;
    }
    var agentNsForLook = getAgentNsForAgentRun();
    var lookRulesForLook = agentNsForLook.pageLookRules;
    if (!lookRulesForLook) return resultOutForLook;
    var reasonForLook = lookRulesForLook.lookReason(nameForLook, argsForLook, resultForLook);
    if (!reasonForLook) return resultOutForLook;
    var askedForLook = reasonForLook === 'asked';
    var ctxForLook = contextForLook || {};
    var notShownForLook = function (whyForNotShown) {
      if (!askedForLook) return resultOutForLook;
      var copyForNotShown = Object.assign({}, resultOutForLook);
      copyForNotShown.look = lookRulesForLook.notShownNote(whyForNotShown);
      return copyForNotShown;
    };
    var fileRulesForLook = agentNsForLook.fileViewRules;
    var renderForLook = (globalScopeForAgentRun.ABChatOffscreen || {}).fileViewRender;
    var budgetForLook = ctxForLook.viewBudget;
    if (ctxForLook.vision === false) return notShownForLook(lookRulesForLook.NOT_SHOWN.blind);
    if (!fileRulesForLook || !renderForLook || typeof renderForLook.labelRefs !== 'function' || !budgetForLook) {
      return notShownForLook('the look is not available in this run');
    }
    if (budgetForLook.refused) return notShownForLook(lookRulesForLook.NOT_SHOWN.refused);
    var runStateForLook = runsForAgentRun.get(Number(ctxForLook.chatId)) || null;
    if (!askedForLook && (!runStateForLook || (runStateForLook.autoLooksUsed || 0) >= lookRulesForLook.LIMITS.autoPerRun)) return resultOutForLook;
    var stepForLook = ctxForLook.iteration != null ? ctxForLook.iteration : '';
    if (fileRulesForLook.reserve(budgetForLook, { step: stepForLook, fileKey: '', images: 1 }).error) {
      return notShownForLook(lookRulesForLook.NOT_SHOWN.budget);
    }
    var shownForLook = false;
    try {
      if (ctxForLook.signal && ctxForLook.signal.aborted) return resultOutForLook;
      var lookArgsForLook = { refs: lookRulesForLook.lookRefs(resultForLook), maxObstacles: lookRulesForLook.LIMITS.maxObstacles };
      // A look taken on its own after a page_act is about the control acted on, so it may be cropped
      // to the area around it (pageLookRules.planPicture). One the model asked for shows the whole
      // screen. A control the page drew again is found under acted.centered_on.
      if (!askedForLook && nameForLook === 'page_act') {
        var actedForLook = resultForLook && resultForLook.acted;
        var focusRefForLook = actedForLook && Number.isInteger(actedForLook.centered_on) ? actedForLook.centered_on : Number(argsForLook && argsForLook.ref);
        if (Number.isInteger(focusRefForLook) && focusRefForLook > 0) lookArgsForLook.focusRef = focusRefForLook;
      }
      var capturedForLook = await delegatePageToolForAgentRun('__page_look__', lookArgsForLook, ctxForLook.chatId);
      if (!capturedForLook || capturedForLook.ok !== true || typeof capturedForLook.dataUrl !== 'string' || !capturedForLook.dataUrl) {
        return notShownForLook(capturedForLook && capturedForLook.code === 'not-active'
          ? lookRulesForLook.NOT_SHOWN.notActive
          : String((capturedForLook && capturedForLook.error) || 'the screen could not be captured'));
      }
      if (ctxForLook.signal && ctxForLook.signal.aborted) return resultOutForLook;
      var drawnForLook = await renderForLook.labelRefs(capturedForLook.dataUrl, capturedForLook.labels || [], capturedForLook.viewport || {}, {
        focus: capturedForLook.focus || null,
        obstacles: Array.isArray(capturedForLook.obstacles) ? capturedForLook.obstacles : []
      });
      if (!drawnForLook || typeof drawnForLook.dataUrl !== 'string' || !drawnForLook.dataUrl) return notShownForLook('the screen could not be drawn');
      if (!askedForLook && runStateForLook) runStateForLook.autoLooksUsed = (runStateForLook.autoLooksUsed || 0) + 1;
      var withLookForLook = Object.assign({}, resultOutForLook);
      withLookForLook.look = lookRulesForLook.shownNote(reasonForLook, (drawnForLook.drawn || []).length, capturedForLook.moved, drawnForLook.cropped === true,
        lookRulesForLook.offScreenCount(resultForLook));
      // Unique to its capture, so the context builder never collapses a page_observe look into an
      // earlier one with the same controls.
      withLookForLook.captured_at = new Date().toISOString();
      withLookForLook.pictures = fileRulesForLook.PICTURE_STATES.pending;
      var lookLabelForLook = lookRulesForLook.pictureLabel(nameForLook, argsForLook, drawnForLook.cropped === true);
      withLookForLook._viewImages = [{ label: lookLabelForLook, dataUrl: drawnForLook.dataUrl, origin: 'look' }];
      shownForLook = true;
      keepScreenshotForAgentRun(ctxForLook, {
        toolName: nameForLook, origin: 'look', label: lookLabelForLook, drawn: true,
        dataUrl: drawnForLook.dataUrl, width: drawnForLook.width, height: drawnForLook.height
      });
      return withLookForLook;
    } catch (errForLook) {
      return notShownForLook('the screen could not be drawn');
    } finally {
      if (!shownForLook) fileRulesForLook.release(budgetForLook, stepForLook, 1);
    }
  }

  // ---- Kept screenshots (agent/debugScreenshotsRules.js decides, background/debugScreenshotsImpl.js keeps) ----

  // Sends one picture of the screen to the kept screenshot store, when the run started with "Keep
  // screenshots for debugging" on. It is a copy for the user: the picture the model gets still goes
  // only in _viewImages, and this copy never enters a saved message, a request or the API log. The
  // record carries the run's id, which is also on the run's API log record, and the tool call's id
  // and step, so the viewer can say which call took it.
  //
  // Fire and forget: it returns nothing, never throws and is never awaited, so a slow or failed
  // write costs only the copy. A capture is scaled the way take_screenshot scales a picture for the
  // model; a look (drawn: true) is already at that size and goes as it is.
  function keepScreenshotForAgentRun(contextForKeep, pictureForKeep) {
    var ctxForKeep = contextForKeep || {};
    var pictureInForKeep = pictureForKeep || {};
    var runStateForKeep = runsForAgentRun.get(Number(ctxForKeep.chatId)) || null;
    if (!runStateForKeep || runStateForKeep.keepScreenshots !== true) return;
    var storeForKeep = (globalScopeForAgentRun.ABChatShared || {}).debugScreenshots;
    if (!storeForKeep || typeof storeForKeep.add !== 'function') return;
    if (typeof pictureInForKeep.dataUrl !== 'string' || pictureInForKeep.dataUrl.indexOf('data:image/') !== 0) return;
    var recordForKeep = {
      runId: runStateForKeep.runId,
      chatId: Number(ctxForKeep.chatId) || 0,
      toolName: String(pictureInForKeep.toolName || ''),
      toolCallId: String(ctxForKeep.toolCallId || ''),
      step: Number(ctxForKeep.iteration) || 0,
      origin: pictureInForKeep.origin,
      label: String(pictureInForKeep.label || ''),
      capturedAt: new Date().toISOString()
    };
    try {
      Promise.resolve().then(function () {
        if (pictureInForKeep.drawn === true) {
          return { dataUrl: pictureInForKeep.dataUrl, pictureWidth: pictureInForKeep.width, pictureHeight: pictureInForKeep.height };
        }
        var renderForKeep = (globalScopeForAgentRun.ABChatOffscreen || {}).fileViewRender;
        if (!renderForKeep || typeof renderForKeep.scaleImage !== 'function') return null;
        return renderForKeep.scaleImage(pictureInForKeep.dataUrl, {});
      }).then(function (scaledForKeep) {
        if (!scaledForKeep || typeof scaledForKeep.dataUrl !== 'string' || !scaledForKeep.dataUrl) return null;
        recordForKeep.dataUrl = scaledForKeep.dataUrl;
        recordForKeep.width = Number(scaledForKeep.pictureWidth) || 0;
        recordForKeep.height = Number(scaledForKeep.pictureHeight) || 0;
        return storeForKeep.add(recordForKeep);
      }).catch(function () { /* the copy is lost; the run is not touched */ });
    } catch (errForKeep) { /* as above */ }
  }

  // take_screenshot's capture, with each picture it captures also sent to keepScreenshotForAgentRun.
  // Called per tool call, so the kept copy names the call. The tool gets the capture unchanged.
  function keepingCaptureForAgentRun(captureForKeeping, contextForKeeping) {
    return function captureAndKeepForAgentRun() {
      return Promise.resolve(captureForKeeping()).then(function (capturedForKeeping) {
        if (capturedForKeeping && capturedForKeeping.ok === true && typeof capturedForKeeping.dataUrl === 'string') {
          keepScreenshotForAgentRun(contextForKeeping, {
            toolName: 'take_screenshot', origin: 'screen', label: 'Screenshot of the tab', dataUrl: capturedForKeeping.dataUrl
          });
        }
        return capturedForKeeping;
      });
    };
  }

  // ---- Site notes (agent/siteNotesRules.js decides, background/siteNotesImpl.js keeps) ----

  // Per run. controls: the controls the model was shown, by tab and ref, each with the page it was
  // on, so a page_act can be named after its click loaded a new page. lastOk: the last step that
  // worked on each site, so the next one records what it followed. delivered: the sites whose
  // notes were already handed over in this run.
  function createSiteNotesStateForAgentRun(enabledForNotes) {
    return { enabled: enabledForNotes !== false, controls: {}, lastOk: {}, delivered: {} };
  }

  function siteNoteControlKeyForAgentRun(tabIdForKey, refForKey) {
    return String(tabIdForKey == null ? '' : tabIdForKey) + ':' + String(refForKey);
  }

  // Records what a page_act showed about the site, remembers the controls a result listed, and adds
  // site_notes to the first page tool result on each site in the run, unless the live window already
  // holds them. Recording is fire and forget: a failed write costs a note, never the tool call.
  async function applySiteNotesForAgentRun(nameForNotes, argsForNotes, resultForNotes, contextForNotes) {
    var ctxForNotes = contextForNotes || {};
    var runStateForNotes = runsForAgentRun.get(Number(ctxForNotes.chatId)) || null;
    var notesForRun = runStateForNotes && runStateForNotes.siteNotes;
    var rulesForNotes = getAgentNsForAgentRun().siteNotesRules;
    var storeForNotes = (globalScopeForAgentRun.ABChatShared || {}).siteNotes;
    if (!notesForRun || !notesForRun.enabled || !rulesForNotes || !storeForNotes) return resultForNotes;
    if (!resultForNotes || typeof resultForNotes !== 'object' || resultForNotes.cancelled === true) return resultForNotes;

    if (nameForNotes === 'page_act' && argsForNotes && Number.isInteger(Number(argsForNotes.ref))) {
      var knownForNotes = notesForRun.controls[siteNoteControlKeyForAgentRun(ctxForNotes.tabId, Number(argsForNotes.ref))];
      if (knownForNotes) {
        var observedForNotes = null;
        try {
          observedForNotes = rulesForNotes.stepFromAct({ args: argsForNotes, control: knownForNotes.control, beforeUrl: knownForNotes.url, result: resultForNotes });
        } catch (eStepForNotes) { observedForNotes = null; }
        if (observedForNotes) {
          var originForStep = observedForNotes.step.origin;
          var afterForStep = observedForNotes.kind === 'ok' ? (notesForRun.lastOk[originForStep] || null) : null;
          storeForNotes.recordStep(observedForNotes, afterForStep).catch(function () {});
          if (observedForNotes.kind === 'ok') notesForRun.lastOk[originForStep] = observedForNotes.step;
        }
      }
    }

    var urlForNotes = rulesForNotes.pageUrlOfResult(resultForNotes);
    // A new page numbers its controls afresh, so refs from the page before mean nothing on it.
    if (resultForNotes.navigated === true) notesForRun.controls = {};
    var controlsForNotes = rulesForNotes.controlsOfResult(resultForNotes);
    Object.keys(controlsForNotes).forEach(function (refForNotes) {
      notesForRun.controls[siteNoteControlKeyForAgentRun(ctxForNotes.tabId, refForNotes)] = { control: controlsForNotes[refForNotes], url: urlForNotes };
    });

    var siteForNotes = rulesForNotes.siteOf(urlForNotes);
    if (!siteForNotes || notesForRun.delivered[siteForNotes.origin]) return resultForNotes;
    notesForRun.delivered[siteForNotes.origin] = true;
    if (rulesForNotes.windowHasNote(ctxForNotes.messages, siteForNotes.origin)) return resultForNotes;
    var noteForNotes = null;
    try {
      noteForNotes = await Promise.race([
        storeForNotes.getNote(siteForNotes.origin, siteForNotes.path),
        new Promise(function (resolveForTimeout) { setTimeout(function () { resolveForTimeout(null); }, 1500); })
      ]);
    } catch (eNoteForNotes) { noteForNotes = null; }
    if (!noteForNotes || !Array.isArray(noteForNotes.steps) || !noteForNotes.steps.length) return resultForNotes;
    var withNotesForNotes = Object.assign({}, resultForNotes);
    withNotesForNotes.site_notes = noteForNotes;
    return withNotesForNotes;
  }

  async function executeToolForAgentRun(nameForExec, argsForExec, contextForExec) {
    if (PAGE_DELEGATED_TOOLS_FOR_AGENT_RUN[nameForExec]) {
      // The tab learns the run's Guide me state through page_guide's arguments, set here and never by
      // the model, since the saved call keeps the model's own arguments.
      if (nameForExec === 'page_guide') {
        argsForExec = Object.assign({}, argsForExec || {});
        delete argsForExec._guideMe;
        if (contextForExec && contextForExec.guideMe === true) argsForExec._guideMe = true;
      }
      // Likewise page_act learns that this turn makes a macro and must ask before a commit click.
      if (nameForExec === 'page_act') {
        argsForExec = Object.assign({}, argsForExec || {});
        delete argsForExec._macroAskFirst;
        if (contextForExec && contextForExec.macroAskFirst === true) argsForExec._macroAskFirst = true;
      }
      var pageResultForExec = await delegatePageToolForAgentRun(nameForExec, argsForExec, contextForExec.chatId, {
        runId: contextForExec.runId,
        toolCallId: contextForExec.toolCallId,
        iteration: contextForExec.iteration
      });
      pageResultForExec = reportOpenedTabsForAgentRun(pageResultForExec, contextForExec.tabId);
      pageResultForExec = await addPageLookForAgentRun(nameForExec, argsForExec, pageResultForExec, contextForExec);
      return applySiteNotesForAgentRun(nameForExec, argsForExec, pageResultForExec, contextForExec);
    }
    var executeToolLocalForAgentRun = getAgentNsForAgentRun().executeTool;
    if (typeof executeToolLocalForAgentRun !== 'function') {
      return { ok: false, error: 'Tool executor not available.' };
    }
    var resultForExec = await executeToolLocalForAgentRun(nameForExec, argsForExec, contextForExec);

    // Cross-tab tools change the run's active target tab. The chrome.tabs.* mutation already
    // happened in the SW (via toolExec); mirror it onto the run state + CDP lease so the page
    // tools and lease follow the new tab. Only on success.
    if (resultForExec && resultForExec.ok === true
        && (nameForExec === 'switch_tab' || nameForExec === 'create_tab' || nameForExec === 'close_tab')) {
      var runStateForRebind = runsForAgentRun.get(Number(contextForExec && contextForExec.chatId)) || null;
      if (runStateForRebind) {
        if (nameForExec === 'switch_tab') {
          applyTabRebindForAgentRun(runStateForRebind, Number(argsForExec && argsForExec.tab_id));
        } else if (nameForExec === 'create_tab') {
          // An active create names the new tab as current_tab; a background one leaves the target.
          if (resultForExec.active !== false && resultForExec.current_tab && typeof resultForExec.current_tab.id === 'number') {
            applyTabRebindForAgentRun(runStateForRebind, resultForExec.current_tab.id);
          }
        } else if (nameForExec === 'close_tab') {
          // Closing the tab we are currently acting on reverts the target to the initiator.
          if (Number(argsForExec && argsForExec.tab_id) === runStateForRebind.targetTabId
              && typeof runStateForRebind.initiatorTabId === 'number') {
            applyTabRebindForAgentRun(runStateForRebind, runStateForRebind.initiatorTabId);
          }
        }
      }
    }
    return resultForExec;
  }

  // ---- helpers ----

  async function loadAgentMemoryContextForAgentRun(repoForMemCtx) {
    if (!repoForMemCtx || typeof repoForMemCtx.listNotes !== 'function') {
      return { agentMemory: null, agentMemoryId: null, agentSkills: [] };
    }
    try {
      var agentNotesForMemCtx = await repoForMemCtx.listNotes('agent');
      var memoryNoteForMemCtx = null;
      var skillNotesForMemCtx = [];
      for (var iForMemCtx = 0; iForMemCtx < agentNotesForMemCtx.length; iForMemCtx++) {
        var noteForMemCtx = agentNotesForMemCtx[iForMemCtx];
        var tagsForMemCtx = Array.isArray(noteForMemCtx.tags) ? noteForMemCtx.tags : [];
        if (!memoryNoteForMemCtx && tagsForMemCtx.indexOf('memory') !== -1 && tagsForMemCtx.indexOf('skills') === -1) {
          memoryNoteForMemCtx = noteForMemCtx;
        } else if (tagsForMemCtx.indexOf('skills') !== -1) {
          var slugForMemCtx = '';
          for (var jForMemCtx = 0; jForMemCtx < tagsForMemCtx.length; jForMemCtx++) {
            if (tagsForMemCtx[jForMemCtx] !== 'skills' && tagsForMemCtx[jForMemCtx] !== 'memory') {
              slugForMemCtx = tagsForMemCtx[jForMemCtx];
              break;
            }
          }
          skillNotesForMemCtx.push({ id: noteForMemCtx.id, title: String(noteForMemCtx.title || ''), slug: slugForMemCtx });
        }
      }
      return {
        agentMemory: memoryNoteForMemCtx ? String(memoryNoteForMemCtx.body || '') : null,
        agentMemoryId: memoryNoteForMemCtx ? memoryNoteForMemCtx.id : null,
        agentSkills: skillNotesForMemCtx
      };
    } catch (errForMemCtx) {
      return { agentMemory: null, agentMemoryId: null, agentSkills: [] };
    }
  }

  // Strip base64 image data before a messages array is stored in the API log, which never
  // keeps image bytes. Non-mutating: the real messages sent to the API are untouched.
  function sanitizeMessagesForLogForAgentRun(messagesForSanitize) {
    if (!Array.isArray(messagesForSanitize)) return messagesForSanitize;
    return messagesForSanitize.map(function (msgForSanitize) {
      if (!msgForSanitize || !Array.isArray(msgForSanitize.content)) return msgForSanitize;
      var copyForSanitize = {};
      for (var keyForSanitize in msgForSanitize) {
        if (Object.prototype.hasOwnProperty.call(msgForSanitize, keyForSanitize)) {
          copyForSanitize[keyForSanitize] = msgForSanitize[keyForSanitize];
        }
      }
      copyForSanitize.content = msgForSanitize.content.map(function (partForSanitize) {
        if (partForSanitize && partForSanitize.type === 'image_url') {
          return { type: 'image_url', image_url: { url: '[image data omitted from log]' } };
        }
        return partForSanitize;
      });
      return copyForSanitize;
    });
  }

  function chatSummaryFromMessagesForAgentRun(messagesForSummary) {
    var listForSummary = Array.isArray(messagesForSummary) ? messagesForSummary : [];
    for (var iForSummary = 0; iForSummary < listForSummary.length; iForSummary++) {
      var mForSummary = listForSummary[iForSummary];
      if (mForSummary && mForSummary.role === 'user') {
        var textForSummary = String(mForSummary.content || mForSummary.md || '').trim();
        if (textForSummary) return textForSummary.length > 140 ? textForSummary.slice(0, 137) + '...' : textForSummary;
      }
    }
    return '';
  }

  function isAbortedForAgentRun(runForAbort) {
    return Boolean(runForAbort && runForAbort.controller && runForAbort.controller.signal.aborted);
  }

  function delayForAgentRun(msForDelay, signalForDelay) {
    return new Promise(function (resolveForDelay) {
      var timerForDelay = setTimeout(resolveForDelay, msForDelay);
      if (signalForDelay) {
        signalForDelay.addEventListener('abort', function () { clearTimeout(timerForDelay); resolveForDelay(); }, { once: true });
      }
    });
  }

  // A source's identity for matching a fetched page to a search hit. A #fragment and a trailing
  // slash name the same page.
  function sourceKeyForAgentRun(urlForKey) {
    return String(urlForKey || '').trim().replace(/#.*$/, '').replace(/\/+$/, '');
  }

  // The Sources list saved on the final reply. Every web_search hit is listed, and each one a
  // web_fetch call read successfully is marked read. A hit is known only through the search
  // model's summary, while a read page went to the summarizer with the main model's own question.
  // A page read that no search found, such as a URL the user gave, is listed after the hits.
  function sourcesForReplyForAgentRun(searchHitsForReply, readPagesForReply) {
    var readKeysForReply = new Set();
    readPagesForReply.forEach(function (pageForKeys) {
      pageForKeys.keys.forEach(function (keyForRead) { readKeysForReply.add(keyForRead); });
    });
    var listedKeysForReply = new Set();
    var sourcesForReply = searchHitsForReply.map(function (hitForReply) {
      var keyForHit = sourceKeyForAgentRun(hitForReply.url);
      listedKeysForReply.add(keyForHit);
      return { url: hitForReply.url, title: hitForReply.title, read: readKeysForReply.has(keyForHit) };
    });
    readPagesForReply.forEach(function (pageForReply) {
      if (pageForReply.keys.some(function (keyForPage) { return listedKeysForReply.has(keyForPage); })) return;
      pageForReply.keys.forEach(function (keyForPage) { listedKeysForReply.add(keyForPage); });
      sourcesForReply.push({ url: pageForReply.url, title: pageForReply.title, read: true });
    });
    return sourcesForReply;
  }

  // ---- main loop ----

  async function sendChatForOffscreen(paramsForRun) {
    var chatId = Number(paramsForRun.chatId);
    if (!Number.isFinite(chatId)) return;
    // A run for this chat is already in flight in this offscreen document (e.g. a retried
    // agentRunStart delivery, or two tabs racing). The live run owns the stream lifecycle, so
    // return silently without emitting stream_end — doing so would tear down the receiver UI
    // for the in-flight run.
    if (runsForAgentRun.has(chatId)) return;

    // Recover the initiator's UI for a run refused before it starts. The panel has already
    // flipped to the sending state and added the chat to its streaming sets, so a run that
    // never emits stream_start must still emit stream_end (optionally with a notice) or the
    // send button, working flag, and chat-list streaming dot stay stuck.
    function refuseRunForOffscreen(noticeTextForRefuse) {
      if (noticeTextForRefuse) emitForAgentRun('stream_system_notice', chatId, { text: noticeTextForRefuse });
      emitForAgentRun('stream_end', chatId, null);
    }

    // Global concurrent-run cap. runsForAgentRun lives in the single shared offscreen
    // document, so its size is the true cross-tab count of active offscreen runs (this chat
    // is not among them — the duplicate guard above already returned). The panel enforces the
    // same cap before handoff for immediate feedback; this is the authoritative backstop for
    // two tabs racing past that pre-check.
    if (runsForAgentRun.size >= MAX_CONCURRENT_RUNS_FOR_AGENT_RUN) {
      refuseRunForOffscreen('Too many active agent sessions (max ' + MAX_CONCURRENT_RUNS_FOR_AGENT_RUN + '). Wait for another chat to finish before starting this one.');
      return;
    }

    var model = String(paramsForRun.model || '');
    var apiKey = String(paramsForRun.apiKey || '');
    var imageModelForRun = String(paramsForRun.imageModel || '');
    // The video tool's models from Settings. '' means none is chosen: every one of these calls is
    // billed, so none has a default.
    var mediaModelsForRun = {
      transcriptionModel: String(paramsForRun.transcriptionModel || ''),
      videoModel: String(paramsForRun.videoModel || ''),
      musicModel: String(paramsForRun.musicModel || ''),
      // Settings, Voiceover: its own model and voice, apart from Read aloud's.
      voiceoverModel: String(paramsForRun.voiceoverModel || ''),
      voiceoverVoice: String(paramsForRun.voiceoverVoice || ''),
      // Dollars per million characters, or null when the panel does not know it.
      voiceoverPricePerMillion: Number.isFinite(paramsForRun.voiceoverPricePerMillion) && paramsForRun.voiceoverPricePerMillion >= 0 ? paramsForRun.voiceoverPricePerMillion : null
    };
    // The helper models from Settings, as the panel stored them ('' means the default). A panel copy
    // from before the setting sends neither, which gives the defaults.
    var secondaryModelsForRun = (globalScopeForAgentRun.ABChatShared || {}).secondaryModels || null;
    var cheapModelForRun = secondaryModelsForRun
      ? secondaryModelsForRun.cheapModel(paramsForRun.cheapModel)
      : String(paramsForRun.cheapModel || '');
    var visionModelForRun = secondaryModelsForRun
      ? secondaryModelsForRun.visionModel(paramsForRun.visionModel)
      : String(paramsForRun.visionModel || '');
    var automationEnabledForRun = Boolean(paramsForRun.automationEnabled);
    var aboutUserForRun = String(paramsForRun.aboutUser || '');
    var agentRulesForRun = String(paramsForRun.agentRules || '');
    // The settings toggle "Keep Claude's prompt cache for an hour", on unless the panel says false,
    // so a run started by a panel copy from before the setting keeps the default.
    var systemCacheTtlForRun = paramsForRun.longPromptCache === false ? '' : '1h';
    // The settings toggle "Learn how sites work", on unless the panel says false. Off, the run
    // neither records site notes nor hands them over.
    var learnSiteNotesForRun = paramsForRun.learnSiteNotes !== false;
    // The settings toggle "Keep screenshots for debugging", off unless the panel says true. On, each
    // screenshot and look the run takes goes to the kept screenshot store, never into a message.
    var keepScreenshotsForRun = paramsForRun.keepScreenshots === true;
    // The chat's reasoning effort from the composer, '' for the chat's default. Saved on the chat
    // at the end of the run. The panel sends only a level the model lists in OpenRouter's model
    // list; the pattern keeps junk out.
    var chatReasoningEffortForRun = (typeof paramsForRun.reasoningEffort === 'string' && /^[a-z][a-z0-9_-]{0,23}$/.test(paramsForRun.reasoningEffort))
      ? paramsForRun.reasoningEffort
      : '';
    // The level the requests carry, '' for nothing. The chat's level, except that a chat on its
    // default is sent High when the model's own default is above it. Never saved as the chat's
    // level: a chat saved at High would keep High on a switch to a model whose default is lower.
    var reasoningEffortForRun = (typeof paramsForRun.reasoningEffortToSend === 'string' && /^[a-z][a-z0-9_-]{0,23}$/.test(paramsForRun.reasoningEffortToSend))
      ? paramsForRun.reasoningEffortToSend
      : chatReasoningEffortForRun;
    // Set when the provider refuses the level. The run carries on at the model's default.
    var reasoningEffortRefusedForRun = false;
    var targetTabIdForRun = (typeof paramsForRun.targetTabId === 'number') ? paramsForRun.targetTabId : null;
    var initiatorTabIdForRun = (typeof paramsForRun.initiatorTabId === 'number') ? paramsForRun.initiatorTabId : targetTabIdForRun;
    var userTextForRun = String(paramsForRun.userText || '');
    var contextWindowForRun = Number(paramsForRun.contextWindow) || null;
    var pricingForRun = paramsForRun.pricing || {};
    var completionCostPerMillionForRun = Number(pricingForRun.completionCostPerMillion) || 0;
    // The panel sends null when the price is unknown, so a free model (0) can be told apart from one
    // whose price never loaded.
    var completionCostKnownForRun = typeof pricingForRun.completionCostPerMillion === 'number'
      && Number.isFinite(pricingForRun.completionCostPerMillion)
      && pricingForRun.completionCostPerMillion >= 0;
    var imageGenCostForRun = Number(pricingForRun.imageGenCost) || 0;

    if (!apiKey || !model) { refuseRunForOffscreen('Could not start the agent run: missing API key or model.'); return; }

    var repoForRun = getRepoForAgentRun();
    if (!repoForRun || typeof repoForRun.getChat !== 'function' || typeof repoForRun.createMessage !== 'function') { refuseRunForOffscreen('Could not start the agent run: storage is unavailable. Please try again.'); return; }

    var agentNsForRun = getAgentNsForAgentRun();
    var costFromUsageForRun = typeof agentNsForRun.costFromUsage === 'function' ? agentNsForRun.costFromUsage : null;
    var clientForRun = agentNsForRun.client || {};
    // OpenRouter's sticky routing key for this chat, sent with every request and recorded in the log.
    var sessionIdForRun = 'abchat-' + chatId;
    var contextBuilderForRun = agentNsForRun.contextBuilder || {};
    var compactorForRun = agentNsForRun.compactor || null;
    var cdpClientForRun = agentNsForRun.cdpClient || null;
    if (typeof clientForRun.streamCompletion !== 'function') { refuseRunForOffscreen('Could not start the agent run: the agent is not ready. Please try again.'); return; }

    var controllerForRun = new AbortController();
    // targetTabId is mutable: switch_tab / create_tab / close_tab rebind it mid-run (see
    // applyTabRebindForAgentRun). initiatorTabId is fixed (the panel that started the run) and
    // is the fallback target when the agent closes the tab it is currently acting on. The CDP
    // lease is tracked here (not as a closure local) so the rebind can release it on the old
    // tab; the next trusted page_act re-acquires it on the new target.
    // Stable per-run identifier. Threaded to the content script on every delegated page tool so a
    // page-action telemetry record can be joined back to the LLM turn that caused it (chatId alone
    // cannot disambiguate parallel tool calls or a retried action). Also stamped on API log records
    // so the two stores share a join key.
    var runIdForRun = chatId + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    var runStateForRun = { runId: runIdForRun, controller: controllerForRun, toolsDoneAt: 0, textDebounceTimer: null, userStopRequested: false, pendingText: null, targetTabId: targetTabIdForRun, initiatorTabId: initiatorTabIdForRun, cdpClient: cdpClientForRun, cdpLeaseHeld: false, pageToolTabsInFlight: new Map(),
      // Looks the loop took on its own after an unclear page_act (agent/pageLookRules.js caps them).
      autoLooksUsed: 0,
      siteNotes: createSiteNotesStateForAgentRun(learnSiteNotesForRun),
      keepScreenshots: keepScreenshotsForRun };
    runsForAgentRun.set(chatId, runStateForRun);
    // A page_act or page_spreadsheet runs in the tab, which never sees this controller. When the run
    // stops, tell each tab that still has one running, so it sends no more clicks or keystrokes.
    controllerForRun.signal.addEventListener('abort', function () {
      var tabIdsForCancel = Array.from(runStateForRun.pageToolTabsInFlight.keys());
      if (!tabIdsForCancel.length) return;
      try {
        chrome.runtime.sendMessage({ action: 'cancelDelegatedPageTools', chatId: chatId, runId: runIdForRun, tabIds: tabIdsForCancel }, function () { void chrome.runtime.lastError; });
      } catch (eCancelForRun) { /* the worker is restarting; the call ends at its next step limit */ }
    }, { once: true });

    var timeoutReasonForRun = null;
    var turnTotalTimeoutIdForRun = setTimeout(function () {
      if (!timeoutReasonForRun) timeoutReasonForRun = 'total';
      controllerForRun.abort();
    }, TURN_TOTAL_TIMEOUT_MS_FOR_AGENT_RUN);

    // The limit that a timeout stop reason ran into, for the notice and the API log.
    function timeoutMsForStopReasonForRun(reasonForTimeout) {
      if (reasonForTimeout === 'tool') return lastToolTimeoutMsForRun;
      if (reasonForTimeout === 'stream') return ITER_STREAM_TIMEOUT_MS_FOR_AGENT_RUN;
      if (reasonForTimeout === 'total') return TURN_TOTAL_TIMEOUT_MS_FOR_AGENT_RUN;
      return undefined;
    }

    function buildTimeoutNoticeForRun(reasonForNotice, timeoutMsForNotice, stopLimitForNotice) {
      var agentRunStopForNotice = (globalThis.ABChatShared || {}).agentRunStop;
      if (agentRunStopForNotice && typeof agentRunStopForNotice.buildNotice === 'function') {
        return agentRunStopForNotice.buildNotice(reasonForNotice, timeoutMsForNotice, stopLimitForNotice);
      }
      return '';
    }

    // A notice that explains why a run ended (a provider error, a failure cap, a blocked hook)
    // must survive the end of the stream. The stream_system_notice event only appends a DOM node,
    // and the stream_end handler re-renders the chat from the database, so an emit-only notice is
    // painted over milliseconds after it appears and the run looks like it simply stopped.
    // Persisting it as a systemNotice message keeps it in the timeline; contextBuilder skips
    // systemNotice messages, so it never re-enters the model's context.
    // errorKindForNotice names a failed request's kind (agent/apiErrorKinds.js), saved on the notice
    // so the chat shows that error's fix under it, live and after a reload.
    async function emitAndPersistSystemNoticeForRun(noticeTextForRun, errorKindForNotice) {
      var trimmedNoticeForRun = String(noticeTextForRun || '').trim();
      if (!trimmedNoticeForRun) return;
      var kindForNotice = typeof errorKindForNotice === 'string' ? errorKindForNotice : '';
      var noticePayloadForRun = { text: trimmedNoticeForRun };
      if (kindForNotice) noticePayloadForRun.errorKind = kindForNotice;
      emitForAgentRun('stream_system_notice', chatId, noticePayloadForRun);
      try {
        var noticeInputForRun = {
          role: 'assistant',
          content: trimmedNoticeForRun,
          md: trimmedNoticeForRun,
          systemNotice: true
        };
        if (kindForNotice) noticeInputForRun.errorKind = kindForNotice;
        var noticeRecordForRun = await repoForRun.createMessage(chatId, noticeInputForRun, { touchChat: false });
        if (noticeRecordForRun) messagesForRun.push(noticeRecordForRun);
        persistedSystemNoticeCountForRun++;
      } catch (noticePersistErrForRun) { /* the emitted notice is still on screen for this tab */ }
    }

    // Side calls (an image, a summary, a tool's own model call) are saved on the reply that ends
    // the run. A run that ends without one (stopped, at the step limit, on an error or an empty
    // reply) would otherwise drop them from the chat total, which is the sum of the assistant
    // messages' usageCost, though the live counter showed them. They go on the last assistant
    // message the run saved, or, when it saved none, the chat's last earlier one. That case arises
    // only when compaction ran and the run was stopped before its first reply, and compaction
    // needs a long chat, so an earlier reply is there.
    async function saveUnsavedSideCostForRun() {
      var unsavedForSweep = sideCallCostForRun - sideCallCostSavedForRun;
      if (!(unsavedForSweep > 0) || typeof repoForRun.updateMessage !== 'function') return;
      for (var iForSweep = messagesForRun.length - 1; iForSweep >= 0; iForSweep--) {
        var recordForSweep = messagesForRun[iForSweep];
        if (!recordForSweep || recordForSweep.role !== 'assistant' || recordForSweep.id == null) continue;
        var totalForSweep = (Number(recordForSweep.usageCost) || 0) + unsavedForSweep;
        try {
          await repoForRun.updateMessage(recordForSweep.id, { usageCost: totalForSweep });
          recordForSweep.usageCost = totalForSweep;
          sideCallCostSavedForRun = sideCallCostForRun;
        } catch (errForSweep) { /* best effort: the live counter showed the cost during the run */ }
        return;
      }
    }

    function markRunStoppedForRun() {
      if (logStopReasonForRun) return;
      var agentRunStopForMark = (globalThis.ABChatShared || {}).agentRunStop;
      logStopReasonForRun = agentRunStopForMark && typeof agentRunStopForMark.resolveStopReason === 'function'
        ? agentRunStopForMark.resolveStopReason({
            timeoutReason: timeoutReasonForRun,
            userStopRequested: !!(runStateForRun && runStateForRun.userStopRequested),
            wasAborted: controllerForRun.signal.aborted
          })
        : (timeoutReasonForRun || 'cancelled');
    }

    // Once a round's tools have returned, every result is saved, even when the run was stopped while
    // they ran or while they are being saved. The call message is already saved, so a call left
    // without a result makes the provider refuse the next request, and a call that finished would
    // lose its work. The save steps never leave early on the abort signal and never roll back a file
    // that came back; they ask this only to skip work that would carry the run on (a look at a file),
    // and the run leaves the loop after the saves.
    function stoppedInRoundForRun() {
      if (!controllerForRun.signal.aborted) return false;
      markRunStoppedForRun();
      return true;
    }

    // A call's arguments as an object, or {} when they are missing or not valid JSON.
    function toolCallArgsForRun(toolCallForArgs) {
      try {
        var parsedForArgs = JSON.parse((toolCallForArgs && toolCallForArgs.function && toolCallForArgs.function.arguments) || '{}');
        return parsedForArgs && typeof parsedForArgs === 'object' ? parsedForArgs : {};
      } catch (errForArgs) {
        return {};
      }
    }

    // What a call cut off by a stop tells the model. The loop never hears how far a page tool got,
    // and the tab may go on acting after the stop, so a sheet write is to be read before it is
    // repeated. A read changes nothing, so it gets no such sentence.
    function cancelledResultForModelForRun(toolNameForCut, toolArgsForCut) {
      var whyForCut = 'the reply was stopped';
      if (timeoutReasonForRun === 'tool') whyForCut = 'it ran past the ' + Math.round(lastToolTimeoutMsForRun / 1000) + '-second limit for a step';
      else if (timeoutReasonForRun === 'total') whyForCut = 'the reply ran past its ' + Math.round(TURN_TOTAL_TIMEOUT_MS_FOR_AGENT_RUN / 60000) + '-minute limit';
      else if (runStateForRun && runStateForRun.userStopRequested) whyForCut = 'the user stopped the reply';
      var errorForCut = 'Stopped before this call finished, because ' + whyForCut + '. What it did is unknown.';
      var sheetIntentForCut = String((toolArgsForCut && (toolArgsForCut.intent || toolArgsForCut.mode)) || '').trim().toLowerCase();
      if (toolNameForCut === 'page_spreadsheet' && sheetIntentForCut !== 'read_range') errorForCut += ' Some cells may already be written, so read the range before writing it again.';
      else if (toolNameForCut === 'page_act') errorForCut += ' It may already have acted on the page, so check the page before repeating it.';
      else if (toolNameForCut === 'page_read' && toolArgsForCut && toolArgsForCut.expand === true) errorForCut += ' It may already have opened some replies on the page.';
      else if (toolNameForCut === 'page_save') errorForCut += ' It may already have saved, so check the clips or notes before saving again.';
      else if (toolNameForCut === 'page_download') errorForCut += ' Chrome may already have been handed some of the images, so ask the user before saving them again.';
      else if (toolNameForCut === 'video') {
        var videoOpForCut = String((toolArgsForCut && toolArgsForCut.operation) || '');
        if (videoOpForCut === 'generate_clip' || videoOpForCut === 'generate_music' || videoOpForCut === 'voiceover') errorForCut += ' It may already have been billed, so ask the user before making it again.';
        else if (videoOpForCut === 'transcribe') errorForCut += ' Some of the speech may already have been sent for transcription and billed.';
        else if (videoOpForCut === 'page_seek' || videoOpForCut === 'page_look') errorForCut += ' The video on the page may have been left at another time.';
      }
      return { ok: false, cancelled: true, error: errorForCut };
    }

    var iterCount = 0;
    var currentIterationLimitForRun = SOFT_ITERATION_CHECKPOINT_FOR_AGENT_RUN;
    var extensionCountForRun = 0;
    var recentProgressRoundsForRun = [];
    var lastToolRoundSignatureForRun = null;
    var identicalToolRoundCountForRun = 0;
    var consecutiveEmptyItersForRun = 0;
    var identicalFailingRoundCountForRun = 0;
    var lastFailingRoundSignatureForRun = null;
    var lastToolErrorSignatureForRun = null;
    var identicalErrorRoundCountForRun = 0;
    var errorFreeRoundsSinceErrorForRun = 0;
    var sideCallCostForRun = 0;
    // How much of sideCallCostForRun is already on a saved message.
    var sideCallCostSavedForRun = 0;
    var turnMainCostAccumForRun = 0;
    var prevTurnMainCostForRun = 0;
    var preSendCostForRun = 0;

    // Push the live session token/cost counter to the panel once per turn. The receiver
    // updates only when this chat is active.
    function emitUsageDisplayForRun() {
      emitForAgentRun('stream_usage', chatId, {
        usage: logUsageForRun,
        cumulativeCost: preSendCostForRun + turnMainCostAccumForRun + sideCallCostForRun
      });
    }
    var accumulatedSearchSourcesForRun = [];
    var seenSearchUrlsForRun = new Set();
    // Pages web_fetch read successfully in this send, as { url, title, keys }, for the Sources list.
    var readPagesForRun = [];
    // Generated images actually shown to the user in this send, counted in the display phase after
    // the blob persists rather than on API success, so a generation whose blob store failed never
    // makes the next result claim an earlier image is on screen. A non-zero count tells the model
    // its new image is an addition, not a replacement, and that it owes the user an explanation.
    var imagesShownToUserCountForRun = 0;

    var hooksForRun = agentNsForRun.hooks || null;
    var turnContextForRun = (hooksForRun && typeof hooksForRun.createTurnContext === 'function')
      ? hooksForRun.createTurnContext({ chatId: chatId, userText: userTextForRun })
      : null;
    var pendingSystemNotesForRun = [];
    var turnHookFiringsByIterForRun = [];
    async function dispatchHookForRun(eventNameForDispatch, payloadForDispatch) {
      if (!hooksForRun || typeof hooksForRun.dispatch !== 'function' || !turnContextForRun) {
        return { block: null, continueWithSystemNote: null, annotate: null, firings: [] };
      }
      var resultForDispatch = await hooksForRun.dispatch(eventNameForDispatch, payloadForDispatch, turnContextForRun);
      if (resultForDispatch && Array.isArray(resultForDispatch.firings) && resultForDispatch.firings.length > 0) {
        turnHookFiringsByIterForRun.push({ iter: turnContextForRun.iterIndex, event: eventNameForDispatch, firings: resultForDispatch.firings });
      }
      if (resultForDispatch && typeof resultForDispatch.continueWithSystemNote === 'string' && resultForDispatch.continueWithSystemNote) {
        pendingSystemNotesForRun.push(resultForDispatch.continueWithSystemNote);
      }
      return resultForDispatch;
    }

    var logStartTimeForRun = Date.now();
    var logFirstMessagesForRun = null;
    var logApiParamsForRun = null;
    var logAllToolCallsForRun = [];
    var logTurnsForRun = [];
    // The previous turn's request, so a turn that only adds messages is logged as those messages.
    var logPreviousTurnMessagesForRun = null;
    var logFinalResponseForRun = '';
    var logUsageForRun = null;
    var logResolvedModelForRun = null;
    var logStatusForRun = 'success';
    var logErrorMsgForRun = '';
    var logStopReasonForRun = null;
    var logStopLimitForRun = null;
    var stopNoticeAlreadyPersistedForRun = false;
    var lastToolTimeoutMsForRun = ITER_TOOL_STD_TIMEOUT_MS_FOR_AGENT_RUN;
    var hasAppendedRenderableAssistantMessageForRun = false;
    var persistedSystemNoticeCountForRun = 0;
    // Set when the run ends because the user acts next (a guide step on the page, or questions
    // before a Deep research), so a notification says the run is waiting for them.
    var endedAwaitingUserForRun = false;
    // The tab showing the guide step the run ended on, or null. Looking at that tab counts as
    // looking at the run, since Guide me keeps the panel closed while a step shows.
    var guideStepTabIdForRun = null;
    // The error as the chat shows it, for the notification.
    var failureTextForRun = '';
    // Set true once any tool call this turn returned a non-error result (reads included); only used
    // to suppress the alarming "empty response" note.
    var hadSuccessfulToolCallForRun = false;
    // draft_macro: the calls this run made, and the message holding the last one that drafted. The
    // tab that sent the request opens the review screen for that draft when the run ends.
    var draftMacroCallsForRun = 0;
    var macroDraftMessageIdForRun = 0;
    // Set true once a MUTATING tool call (a create/edit, generated artifact, or page mutation)
    // succeeded this turn. Drives the empty-final-turn recovery: only when real action landed do we
    // retry for a confirmation or show the neutral "I took some actions" completion; a read-only or
    // all-failed turn gets the apologetic fallback so we never imply changes that did not happen.
    var hadSuccessfulMutatingToolCallForRun = false;
    var didRetryEmptyFinalTurnForRun = false;

    // In-memory copy of the chat's messages, seeded from the DB (the initiator already
    // persisted the user message before starting this run). contextBuilder reads this on
    // each iteration; we push every message we persist back onto it.
    var messagesForRun = [];
    var compactionSummaryForRun = '';
    var compactedThroughMessageIdForRun = null;
    // Skills read in the folded turns, saved on the chat with the summary and listed after it.
    var compactionSkillsReadForRun = [];

    // Every tool is advertised on every run. The trusted page tools (page_act, page_spreadsheet)
    // are no longer hidden when advanced automation is off; the first trusted action prompts the
    // user inline and the same action continues once approved. The model's cost tier trims verbose
    // tool descriptions (and the system prompt) for expensive/extreme models.
    var costCategoryForRun = (contextBuilderForRun && typeof contextBuilderForRun.costCategoryFor === 'function')
      ? contextBuilderForRun.costCategoryFor(completionCostPerMillionForRun)
      : 'cheap';
    // The panel sends true only for a model its list marks as taking no images. An unknown model
    // is offered view_file, as an unknown model may be sent attached images.
    var visionForRun = paramsForRun.modelKnownNonVision !== true;
    var toolDefsForRun = (agentNsForRun && typeof agentNsForRun.resolveAgentConfig === 'function')
      ? agentNsForRun.resolveAgentConfig({ costCategory: costCategoryForRun, agentProfile: 'main', vision: visionForRun }).toolDefs
      : (agentNsForRun.toolDefs || []).slice();
    var viewFileOfferedForRun = toolDefsForRun.some(function (defForView) {
      return defForView && defForView.function && defForView.function.name === 'view_file';
    });

    // view_file (agent/fileViewRules.js). The budget counts the pictures this reply has looked at.
    // viewSources maps a deck's saved blob id to the drawing it was written from, which only this
    // run holds. The pictures a round's view_file calls returned wait in pendingViewImages for the
    // next request, and go into that request only; viewImagesMessageForIter is the message that
    // carried them, so a provider's refusal can take it back out.
    var fileViewRulesForRun = agentNsForRun.fileViewRules || null;
    var viewBudgetForRun = fileViewRulesForRun ? fileViewRulesForRun.createBudget() : null;
    var viewSourcesForRun = new Map();
    var pendingViewImagesForRun = [];
    var viewImagesMessageForIterForRun = null;
    // The saved view_file results whose pictures are queued, and those whose pictures are in the
    // request being sent. Each is saved saying its pictures are pending, and its `pictures` field
    // is rewritten once the outcome is known: shown, refused, or never sent. Later requests leave
    // the pictures out, so without that the model reads "the pictures follow" with nothing after
    // it, decides it never saw them, and retracts a check it did make.
    var pendingViewRecordsForRun = [];
    var inFlightViewRecordsForRun = [];
    var markViewRecordsForRun = async function (recordsForMark, stateForMark) {
      if (!fileViewRulesForRun || !Array.isArray(recordsForMark)) return;
      for (var iForMark = 0; iForMark < recordsForMark.length; iForMark++) {
        var recordForMark = recordsForMark[iForMark];
        if (!recordForMark) continue;
        var updatedForMark = fileViewRulesForRun.markPictures(recordForMark.content, stateForMark);
        if (updatedForMark === recordForMark.content) continue;
        // The record is the one in messagesForRun, so the next build reads the new text.
        recordForMark.content = updatedForMark;
        if (Number.isFinite(Number(recordForMark.id)) && repoForRun && typeof repoForRun.updateMessage === 'function') {
          try {
            await repoForRun.updateMessage(recordForMark.id, { content: updatedForMark });
          } catch (errForMark) { /* best effort: the in-memory copy still serves this reply */ }
        }
      }
    };
    // Looks at a file this run just saved, as if the model had called view_file on it: every DOCX,
    // PDF, PPTX and HTML page that create_document or __document__ makes (LOOKED_AT_FORMATS_FOR_AGENT_RUN),
    // every HTML copy edit saves, and every generated image not marked for_document. Left
    // to the guide, a model skipped the look at a deck, whose slides can be drawn only in the reply
    // that made it, and then offered the user a check the next reply would have refused; it also
    // skipped the look at a "one-page" brief that prints on two pages. tool_choice cannot force the
    // call, because Anthropic refuses a forced tool while extended thinking is on, so the loop makes
    // it. The outcome goes into the file's saved result (fileViewRules.addFileLook), and its pictures
    // join the round's other view_file pictures in the next request. The look has the same limit as
    // a view_file call but its own timer, so a print that hangs costs the look, not the run.
    var lookAtSavedFileForRun = async function (blobIdForLook, toolCallIdForLook, stepForLook) {
      if (!fileViewRulesForRun || typeof fileViewRulesForRun.addFileLook !== 'function') return;
      var recordForLook = null;
      for (var iForLook = messagesForRun.length - 1; iForLook >= 0; iForLook--) {
        var candidateForLook = messagesForRun[iForLook];
        if (candidateForLook && candidateForLook.role === 'tool' && candidateForLook.tool_call_id === toolCallIdForLook) {
          recordForLook = candidateForLook;
          break;
        }
      }
      if (!recordForLook) return;
      var lookControllerForRun = new AbortController();
      var onRunAbortForLook = function () { lookControllerForRun.abort(); };
      controllerForRun.signal.addEventListener('abort', onRunAbortForLook, { once: true });
      if (controllerForRun.signal.aborted) lookControllerForRun.abort();
      var lookTimedOutForRun = false;
      var lookTimerForRun = setTimeout(function () {
        lookTimedOutForRun = true;
        lookControllerForRun.abort();
      }, ITER_TOOL_VIEW_TIMEOUT_MS_FOR_AGENT_RUN);
      var lookResultForRun = null;
      try {
        lookResultForRun = await new Promise(function (resolveForLook) {
          var settledForLook = false;
          var settleForLook = function (valueForLook) {
            if (settledForLook) return;
            settledForLook = true;
            lookControllerForRun.signal.removeEventListener('abort', onLookAbortForRun);
            resolveForLook(valueForLook);
          };
          var onLookAbortForRun = function () { settleForLook({ ok: false, cancelled: true, error: 'Cancelled' }); };
          if (lookControllerForRun.signal.aborted) { onLookAbortForRun(); return; }
          lookControllerForRun.signal.addEventListener('abort', onLookAbortForRun, { once: true });
          Promise.resolve(executeToolForAgentRun('view_file', { blob_id: blobIdForLook }, {
            chatId: chatId,
            runId: runIdForRun,
            iteration: stepForLook,
            signal: lookControllerForRun.signal,
            viewBudget: viewBudgetForRun,
            viewSources: viewSourcesForRun
          })).then(settleForLook, function (errForLook) {
            settleForLook({ ok: false, error: (errForLook && errForLook.message) || 'view_file failed.' });
          });
        });
      } finally {
        clearTimeout(lookTimerForRun);
        controllerForRun.signal.removeEventListener('abort', onRunAbortForLook);
      }
      // A stopped run says nothing more to the model.
      if (controllerForRun.signal.aborted) return;
      if (lookTimedOutForRun) {
        lookResultForRun = { ok: false, error: 'Drawing its slides took longer than ' + Math.round(ITER_TOOL_VIEW_TIMEOUT_MS_FOR_AGENT_RUN / 60000) + ' minutes.' };
      }
      var lookForFileForRun = Object.assign({}, lookResultForRun || { ok: false, error: 'view_file gave no answer.' });
      var imagesForLookForRun = Array.isArray(lookForFileForRun._viewImages) ? lookForFileForRun._viewImages : [];
      delete lookForFileForRun._viewImages;
      var updatedForLook = fileViewRulesForRun.addFileLook(recordForLook.content, lookForFileForRun);
      if (updatedForLook !== recordForLook.content) {
        // The record is the one in messagesForRun, so the next build reads the new text.
        recordForLook.content = updatedForLook;
        if (Number.isFinite(Number(recordForLook.id)) && repoForRun && typeof repoForRun.updateMessage === 'function') {
          try {
            await repoForRun.updateMessage(recordForLook.id, { content: updatedForLook });
          } catch (errForLookUpdate) { /* best effort: the in-memory copy still serves this reply */ }
        }
      }
      if (lookForFileForRun.ok && imagesForLookForRun.length > 0) {
        Array.prototype.push.apply(pendingViewImagesForRun, imagesForLookForRun);
        pendingViewRecordsForRun.push(recordForLook);
      }
    };
    var runLimitsForRun = (completionCostKnownForRun && RUN_LIMITS_BY_COST_CATEGORY_FOR_AGENT_RUN[costCategoryForRun])
      || RUN_LIMITS_BY_COST_CATEGORY_FOR_AGENT_RUN.standard;
    // Read by the tool-call-cap PostModelResponse hook.
    if (turnContextForRun) turnContextForRun.maxToolCalls = runLimitsForRun.maxToolCalls;

    // Deep research, read from the latest user message once the chat has loaded (agent/researchMode.js).
    var researchModeApiForRun = agentNsForRun.researchMode || null;
    var researchModeForRun = false;
    var researchRequiredRoundsForRun = 0;
    // Set when a provider refuses tool_choice "required" (Anthropic does while extended thinking
    // is on). The run carries on with the instructions alone.
    var researchToolChoiceRefusedForRun = false;
    // Guide me, read from the latest user message once the chat has loaded (see below).
    var guideMeRunForRun = false;
    // A request that names a macro: page_act asks before a click that sends, saves, pays or
    // deletes (askFirstForMacroRequest), read once the chat has loaded.
    var macroAskFirstForRun = false;

    // The app's notes for one user message: the tab it was sent from, the Deep research instructions
    // when it was sent with research on, and the Guide me note when it was sent with the chat's Guide
    // me switch on. Built from the saved message alone, never
    // from run state, so a message reads the same in every request of the chat and the provider's
    // prompt cache still matches it after newer messages arrive.
    var pageGuideRulesForRun = agentNsForRun.pageGuideRules || null;
    var userTurnNoteForRun = function (messageForNote) {
      if (!messageForNote) return '';
      return [
        sentFromTabNoteForAgentRun(messageForNote.sentFromTabId),
        // A message that answers the research questions gets the version that says not to ask again.
        (messageForNote.research === true && researchModeApiForRun && typeof researchModeApiForRun.instructions === 'function')
          ? researchModeApiForRun.instructions({ answered: messageForNote.researchAnswer === true })
          : '',
        // The comparison a guided step left on the reply that ended it (agent/pageGuideRules.js).
        (messageForNote.guideStep && pageGuideRulesForRun && typeof pageGuideRulesForRun.noteForGuideStep === 'function')
          ? pageGuideRulesForRun.noteForGuideStep(messageForNote.guideStep)
          : '',
        (messageForNote.guideMe === true && pageGuideRulesForRun && typeof pageGuideRulesForRun.guideMeNote === 'function')
          ? pageGuideRulesForRun.guideMeNote()
          : ''
      ].filter(Boolean).join('\n\n');
    };

    try {
      // A /compact may be folding this chat; read it once that has saved.
      var compactionInFlightForRun = compactionsInFlightForAgentRun.get(chatId);
      if (compactionInFlightForRun) {
        try { await compactionInFlightForRun; } catch (errForInFlightCompaction) { /* the chat is read as it stands */ }
      }
      var chatRecordForRun = await repoForRun.getChat(chatId);
      messagesForRun = (chatRecordForRun && Array.isArray(chatRecordForRun.messages)) ? chatRecordForRun.messages : [];
      compactionSummaryForRun = (chatRecordForRun && typeof chatRecordForRun.compactionSummary === 'string') ? chatRecordForRun.compactionSummary : '';
      compactedThroughMessageIdForRun = (chatRecordForRun && chatRecordForRun.compactedThroughMessageId != null) ? chatRecordForRun.compactedThroughMessageId : null;
      compactionSkillsReadForRun = (chatRecordForRun && Array.isArray(chatRecordForRun.compactionSkillsRead)) ? chatRecordForRun.compactionSkillsRead : [];
      researchModeForRun = Boolean(researchModeApiForRun
        && typeof researchModeApiForRun.isResearchRun === 'function'
        && researchModeApiForRun.isResearchRun(messagesForRun));

      // Save the tab this run was started from on the message that started it, before the first
      // build, so that message's tab note comes from the message in this request and in every later
      // one. A resend from another tab updates it, since page tools now start on that tab.
      var latestUserIndexForTabStamp = latestUserMessageIndexForAgentRun(messagesForRun);
      if (latestUserIndexForTabStamp >= 0
          && typeof initiatorTabIdForRun === 'number' && Number.isInteger(initiatorTabIdForRun) && initiatorTabIdForRun > 0
          && messagesForRun[latestUserIndexForTabStamp].sentFromTabId !== initiatorTabIdForRun) {
        var latestUserForTabStamp = messagesForRun[latestUserIndexForTabStamp];
        latestUserForTabStamp.sentFromTabId = initiatorTabIdForRun;
        if (Number.isFinite(Number(latestUserForTabStamp.id)) && typeof repoForRun.updateMessage === 'function') {
          try {
            await repoForRun.updateMessage(latestUserForTabStamp.id, { sentFromTabId: initiatorTabIdForRun });
          } catch (errForTabStamp) { /* best effort: the in-memory copy still serves this run */ }
        }
      }

      // Guide me is a switch on the chat, but each message keeps the state it was sent in, so turning
      // the switch off later does not change what earlier requests said. Saved here, before the first
      // build, which covers every way a message is sent: the composer, a step's Done or Continue, and
      // an edit or resend. A run reads it from the message, like Deep research, and the two never
      // apply together.
      if (latestUserIndexForTabStamp >= 0) {
        var latestUserForGuideMe = messagesForRun[latestUserIndexForTabStamp];
        var guideMeOnChatForRun = !!(chatRecordForRun && chatRecordForRun.guideMe === true);
        if ((latestUserForGuideMe.guideMe === true) !== guideMeOnChatForRun) {
          latestUserForGuideMe.guideMe = guideMeOnChatForRun;
          if (Number.isFinite(Number(latestUserForGuideMe.id)) && typeof repoForRun.updateMessage === 'function') {
            try {
              await repoForRun.updateMessage(latestUserForGuideMe.id, { guideMe: guideMeOnChatForRun });
            } catch (errForGuideMeStamp) { /* best effort: the in-memory copy still serves this run */ }
          }
        }
        guideMeRunForRun = latestUserForGuideMe.guideMe === true;
      }
      var macroRulesForAskFirst = agentNsForRun.macroRules;
      macroAskFirstForRun = !!(macroRulesForAskFirst && typeof macroRulesForAskFirst.askFirstForMacroRequest === 'function'
        && macroRulesForAskFirst.askFirstForMacroRequest(messagesForRun));

      // A reply that asked Deep research questions makes the next message their answer, sent with or
      // without the composer's switch: saved here with research and researchAnswer, before the first
      // build, so it runs the research, its note comes from the message in every later request, and
      // its label shows. Not under Guide me, which runs without research.
      if (latestUserIndexForTabStamp >= 0 && !guideMeRunForRun
          && researchModeApiForRun && typeof researchModeApiForRun.isAnswerToQuestions === 'function'
          && researchModeApiForRun.isAnswerToQuestions(messagesForRun)) {
        var latestUserForResearchAnswer = messagesForRun[latestUserIndexForTabStamp];
        if (latestUserForResearchAnswer.research !== true || latestUserForResearchAnswer.researchAnswer !== true) {
          latestUserForResearchAnswer.research = true;
          latestUserForResearchAnswer.researchAnswer = true;
          if (Number.isFinite(Number(latestUserForResearchAnswer.id)) && typeof repoForRun.updateMessage === 'function') {
            try {
              await repoForRun.updateMessage(latestUserForResearchAnswer.id, { research: true, researchAnswer: true });
            } catch (errForResearchAnswerStamp) { /* best effort: the in-memory copy still serves this run */ }
          }
        }
        researchModeForRun = true;
      }
      if (guideMeRunForRun) researchModeForRun = false;
      // The guide-me-gate hook refuses page and tab actions while this is set.
      if (turnContextForRun) turnContextForRun.guideMe = guideMeRunForRun;

      // Cost already persisted on this chat before this run, for the live token/cost counter.
      // Mirrors the panel's sumPersistedChatCost baseline used by the stream_usage display.
      for (var pscIForRun = 0; pscIForRun < messagesForRun.length; pscIForRun++) {
        var pscMsgForRun = messagesForRun[pscIForRun];
        if (pscMsgForRun && pscMsgForRun.role === 'assistant' && Number(pscMsgForRun.usageCost) > 0) {
          preSendCostForRun += Number(pscMsgForRun.usageCost);
        }
      }

      // Compaction (best effort)
      if (compactorForRun && typeof compactorForRun.maybeCompact === 'function' && chatRecordForRun) {
        try {
          emitForAgentRun('stream_compacting', chatId, { active: true });
          var compactionLogStartForRun = Date.now();
          var systemOverheadTokensForRun = 10000;
          if (typeof contextBuilderForRun.estimateSystemOverheadTokens === 'function') {
            var systemOverheadEstimateForRun = contextBuilderForRun.estimateSystemOverheadTokens({
              aboutUser: aboutUserForRun,
              agentRules: agentRulesForRun,
              automationEnabled: automationEnabledForRun,
              pageNavigationAllowed: true,
              costCategory: costCategoryForRun
            }, toolDefsForRun);
            systemOverheadTokensForRun = Math.max(10000, Number(systemOverheadEstimateForRun) || 0);
          }
          var compactionResultForRun = await compactorForRun.maybeCompact({
            apiKey: apiKey,
            model: model,
            summarizerModel: cheapModelForRun,
            messages: messagesForRun,
            existingSummary: compactionSummaryForRun,
            existingSkillsRead: compactionSkillsReadForRun,
            // Called only when a folded turn read a note, to tell a skill note from any other.
            loadSkillNotes: function () {
              return loadAgentMemoryContextForAgentRun(repoForRun).then(function (memCtxForSkills) {
                return memCtxForSkills.agentSkills;
              });
            },
            compactedThroughMessageId: compactedThroughMessageIdForRun,
            systemOverheadTokens: systemOverheadTokensForRun,
            contextWindow: contextWindowForRun,
            signal: controllerForRun.signal
          });
          compactionSummaryForRun = (compactionResultForRun && typeof compactionResultForRun.summaryText === 'string') ? compactionResultForRun.summaryText : compactionSummaryForRun;
          compactedThroughMessageIdForRun = (compactionResultForRun && compactionResultForRun.compactedThroughMessageId != null) ? compactionResultForRun.compactedThroughMessageId : compactedThroughMessageIdForRun;
          compactionSkillsReadForRun = (compactionResultForRun && Array.isArray(compactionResultForRun.skillsRead)) ? compactionResultForRun.skillsRead : compactionSkillsReadForRun;
          if (compactionResultForRun && compactionResultForRun.didCompact) {
            if (compactionResultForRun.summarizerUsage && costFromUsageForRun) {
              sideCallCostForRun += costFromUsageForRun(compactionResultForRun.summarizerUsage);
            }
            await persistCompactionForAgentRun(repoForRun, chatId, {
              summaryText: compactionSummaryForRun,
              skillsRead: compactionSkillsReadForRun,
              compactedThroughMessageId: compactedThroughMessageIdForRun
            });
          }
          logCompactionForAgentRun(chatId, compactionResultForRun, compactionLogStartForRun, cheapModelForRun,
            controllerForRun.signal.aborted ? 'cancelled' : '', '');
        } catch (compactionErrForRun) {
        } finally {
          emitForAgentRun('stream_compacting', chatId, { active: false });
        }
      }

      // UserPromptSubmit hook (once, before the loop).
      var userPromptBlockedForRun = false;
      if (hooksForRun && turnContextForRun) {
        var userPromptResultForRun = await dispatchHookForRun('UserPromptSubmit', { userText: turnContextForRun.userText, chatId: chatId });
        if (userPromptResultForRun && userPromptResultForRun.block) {
          userPromptBlockedForRun = true;
          await emitAndPersistSystemNoticeForRun(userPromptResultForRun.block.reason);
        }
      }

      emitForAgentRun('stream_start', chatId, null);

      while (!userPromptBlockedForRun) {
        if (iterCount >= currentIterationLimitForRun) {
          var progressRoundCountForExtension = recentProgressRoundsForRun.filter(Boolean).length;
          var canExtendForRun = currentIterationLimitForRun < runLimitsForRun.maxIterations
            && progressRoundCountForExtension >= MIN_PROGRESS_ROUNDS_FOR_EXTENSION_FOR_AGENT_RUN
            && identicalToolRoundCountForRun < MAX_IDENTICAL_TOOL_ROUNDS_FOR_AGENT_RUN
            && consecutiveEmptyItersForRun < MAX_CONSECUTIVE_ALL_FAILURE_ITERS_FOR_AGENT_RUN;
          if (canExtendForRun) {
            currentIterationLimitForRun = Math.min(
              runLimitsForRun.maxIterations,
              currentIterationLimitForRun + ITERATION_EXTENSION_SIZE_FOR_AGENT_RUN
            );
            extensionCountForRun++;
            pendingSystemNotesForRun.push(
              'You reached a bounded execution checkpoint, and recent tool calls show continued progress. '
              + 'Continue only the unfinished parts of the user\'s request. Do not repeat completed actions. '
              + 'You now have up to ' + currentIterationLimitForRun + ' total model steps for this run.'
            );
          } else {
            logStopReasonForRun = currentIterationLimitForRun >= runLimitsForRun.maxIterations
              ? 'iteration-limit'
              : 'no-progress';
            logStopLimitForRun = currentIterationLimitForRun;
            break;
          }
        }
        iterCount++;
        var turnStartTimeForRun = Date.now();

        var memCtxForRun = await loadAgentMemoryContextForAgentRun(repoForRun);
        var apiMessages = contextBuilderForRun.build
          ? await contextBuilderForRun.build(messagesForRun, {
              aboutUser: aboutUserForRun,
              agentRules: agentRulesForRun,
              agentMemory: memCtxForRun.agentMemory,
              agentMemoryId: memCtxForRun.agentMemoryId,
              agentSkills: memCtxForRun.agentSkills,
              compactionSummary: compactionSummaryForRun,
              compactionSkillsRead: compactionSkillsReadForRun,
              compactedThroughMessageId: compactedThroughMessageIdForRun,
              automationEnabled: automationEnabledForRun,
              pageNavigationAllowed: true,
              costCategory: costCategoryForRun,
              userTurnNoteFor: userTurnNoteForRun
            })
          : (function () {
              var msgsForFallbackForRun = messagesForRun.map(function (mForFallback) {
                if (!mForFallback || mForFallback.role === '_loading' || mForFallback.role === '_hidden_pair_indicator') return null;
                if (mForFallback.role === 'tool') return { role: 'tool', tool_call_id: mForFallback.tool_call_id, content: mForFallback.content || '' };
                return { role: mForFallback.role === 'user' ? 'user' : 'assistant', content: mForFallback.content || mForFallback.md || '' };
              }).filter(Boolean);
              if (agentRulesForRun) {
                msgsForFallbackForRun.unshift({ role: 'system', content: agentRulesForRun });
              }
              if (aboutUserForRun) {
                msgsForFallbackForRun.unshift({ role: 'system', content: 'About the user:\n' + aboutUserForRun });
              }
              return msgsForFallbackForRun;
            }());

        // The pictures the last round's view_file calls returned, right after their tool results.
        // This request only: the next build starts from the saved messages, which never hold them.
        // Assigned every iteration, so a refusal later in this step never reaches back to an older one.
        viewImagesMessageForIterForRun = null;
        if (pendingViewImagesForRun.length > 0) {
          viewImagesMessageForIterForRun = fileViewRulesForRun ? fileViewRulesForRun.imagesMessage(pendingViewImagesForRun) : null;
          pendingViewImagesForRun = [];
          inFlightViewRecordsForRun = pendingViewRecordsForRun;
          pendingViewRecordsForRun = [];
          if (viewImagesMessageForIterForRun) {
            apiMessages.push(viewImagesMessageForIterForRun);
          } else {
            await markViewRecordsForRun(inFlightViewRecordsForRun, 'unsent');
            inFlightViewRecordsForRun = [];
          }
        }

        if (pendingSystemNotesForRun.length > 0) {
          apiMessages.push({ role: 'system', content: pendingSystemNotesForRun.join('\n\n') });
          pendingSystemNotesForRun = [];
        }

        ensureRequestDoesNotEndWithModelTurnForAgentRun(apiMessages);

        if (turnContextForRun) turnContextForRun.iterIndex = iterCount - 1;

        // A research run below its floor of searches and page reads must call a tool this step,
        // so the model cannot answer before it has researched. Decided from the saved tool results.
        // Assigned every iteration: a bare `var` here would keep the previous step's value.
        var toolChoiceForIterForRun = undefined;
        if (researchModeForRun && !researchToolChoiceRefusedForRun && toolDefsForRun.length > 0
            && researchModeApiForRun.shouldRequireToolCall(researchModeApiForRun.progress(messagesForRun), researchRequiredRoundsForRun)) {
          toolChoiceForIterForRun = 'required';
          researchRequiredRoundsForRun++;
        }

        if (iterCount === 1) {
          logFirstMessagesForRun = sanitizeMessagesForLogForAgentRun(apiMessages);
          logApiParamsForRun = {
            stream: true,
            tool_choice: toolDefsForRun.length > 0 ? (toolChoiceForIterForRun || 'auto') : undefined,
            parallel_tool_calls: toolDefsForRun.length > 0 ? researchModeForRun : undefined,
            research: researchModeForRun || undefined,
            reasoning: reasoningEffortForRun ? { effort: reasoningEffortForRun } : undefined,
            tools: toolDefsForRun.map(function (t) { return t && t.function ? t.function.name : (t.type || t.name || ''); })
          };
          // The routing the client sends for this model: a pinned provider (session_id) on Anthropic
          // and Gemini, the throughput sort elsewhere. A fixed throughput sort here read as a
          // provider switch when an Anthropic request missed the cache.
          if (typeof clientForRun.routingFields === 'function') {
            Object.assign(logApiParamsForRun, clientForRun.routingFields(model, sessionIdForRun));
          }
        }

        // Keep tool-step chips visible for a minimum window before the next model call.
        if (runStateForRun.toolsDoneAt > 0) {
          var toolsRemainingForRun = minToolDisplayMsForAgentRun - (Date.now() - runStateForRun.toolsDoneAt);
          if (toolsRemainingForRun > 0) await delayForAgentRun(toolsRemainingForRun, controllerForRun.signal);
        }

        var accTextForLoop = '';
        var iterStreamTimeoutIdForRun = null;
        var armStreamIdleTimeoutForRun = function () {
          if (iterStreamTimeoutIdForRun) clearTimeout(iterStreamTimeoutIdForRun);
          iterStreamTimeoutIdForRun = setTimeout(function () {
            if (!timeoutReasonForRun) timeoutReasonForRun = 'stream';
            controllerForRun.abort();
          }, ITER_STREAM_TIMEOUT_MS_FOR_AGENT_RUN);
        };
        armStreamIdleTimeoutForRun();
        var streamRetryCountForRun = 0;
        var resultForLoop;
        // Cleared in a finally. A request that throws leaves the loop without reaching the code
        // after it, and a timer left armed would hold this run for 180 seconds after it ended and
        // then abort its controller.
        try {
          do {
            accTextForLoop = '';
            try {
              resultForLoop = await clientForRun.streamCompletion({
                model: model,
                apiKey: apiKey,
                messages: apiMessages,
                sessionId: sessionIdForRun,
                systemCacheTtl: systemCacheTtlForRun,
                tools: toolDefsForRun.length > 0 ? toolDefsForRun : undefined,
                tool_choice: toolChoiceForIterForRun,
                parallelToolCalls: researchModeForRun,
                reasoningEffort: reasoningEffortRefusedForRun ? '' : reasoningEffortForRun,
                signal: controllerForRun.signal,
                onDelta: function (deltaForLoop) {
                  armStreamIdleTimeoutForRun();
                  if (deltaForLoop.type === 'text' && deltaForLoop.text) {
                    accTextForLoop += deltaForLoop.text;
                    emitStreamTextDebouncedForAgentRun(chatId, accTextForLoop);
                  } else if (deltaForLoop.type === 'retry_notice') {
                    emitForAgentRun('stream_retry_notice', chatId, { attempt: deltaForLoop.attempt, maxAttempts: deltaForLoop.maxAttempts });
                  }
                }
              });
            } catch (streamErrForRun) {
              var streamErrTextForRun = String((streamErrForRun && streamErrForRun.message) || '');
              // A provider that refuses pictures in this place (or the size of them) rejects the
              // request before streaming. Send the step again with a note in their place, and turn
              // view_file off for the rest of the run so the model does not keep paying to be refused.
              if (viewImagesMessageForIterForRun && fileViewRulesForRun && /^OpenRouter error (400|404|413|422)\b/.test(streamErrTextForRun)) {
                var viewIndexForRun = apiMessages.indexOf(viewImagesMessageForIterForRun);
                if (viewIndexForRun !== -1) {
                  apiMessages.splice(viewIndexForRun, 1, {
                    role: 'user',
                    content: fileViewRulesForRun.refusedNote(streamErrTextForRun, fileViewRulesForRun.imagesMessageOrigins(viewImagesMessageForIterForRun))
                  });
                }
                if (viewBudgetForRun) {
                  viewBudgetForRun.refused = 'view_file is off for the rest of this reply: the model\'s provider refused the pictures it sent earlier. Do not tell the user you checked how the file looks.';
                }
                await markViewRecordsForRun(inFlightViewRecordsForRun, 'refused');
                inFlightViewRecordsForRun = [];
                viewImagesMessageForIterForRun = null;
                continue;
              }
              var refusedBeforeStreamForRun = /^OpenRouter error (400|404|422)\b/.test(streamErrTextForRun);
              // A provider that cannot force a tool call rejects the request before streaming. Send
              // the same step again without forcing, and stop forcing for the rest of the run.
              // Checked before the effort: Anthropic refuses forcing while thinking is on, so
              // dropping the user's level first would cost a round trip and the level as well.
              if (toolChoiceForIterForRun === 'required' && refusedBeforeStreamForRun) {
                researchToolChoiceRefusedForRun = true;
                toolChoiceForIterForRun = undefined;
                continue;
              }
              // A provider that refuses the chat's reasoning effort (a model whose levels changed
              // since the panel's model list was cached) rejects the request the same way. Send the
              // step again at the model's default, and keep the default for the rest of the run.
              // Any other error, or a second failure, goes to the run's normal error path.
              if (reasoningEffortForRun && !reasoningEffortRefusedForRun && refusedBeforeStreamForRun) {
                reasoningEffortRefusedForRun = true;
                continue;
              }
              throw streamErrForRun;
            }
            if (resultForLoop && typeof resultForLoop.resolvedModel === 'string' && resultForLoop.resolvedModel) {
              logResolvedModelForRun = resultForLoop.resolvedModel;
            }
            if (resultForLoop && !resultForLoop.cancelled && resultForLoop.incompleteStream && streamRetryCountForRun < MAX_STREAM_RETRIES_FOR_AGENT_RUN) {
              streamRetryCountForRun++;
              emitForAgentRun('stream_retry_notice', chatId, { attempt: streamRetryCountForRun, maxAttempts: MAX_STREAM_RETRIES_FOR_AGENT_RUN });
            } else {
              break;
            }
          } while (true);
        } finally {
          clearTimeout(iterStreamTimeoutIdForRun);
        }

        // The request that carried the pictures was answered, so the model saw them. A cancelled
        // stream leaves them marked unsent by the run's end, which never claims a look.
        if (inFlightViewRecordsForRun.length > 0 && resultForLoop && !resultForLoop.cancelled) {
          await markViewRecordsForRun(inFlightViewRecordsForRun, 'shown');
          inFlightViewRecordsForRun = [];
        }

        var turnMessagesForLog = sanitizeMessagesForLogForAgentRun(apiMessages);
        var apiLogTurnsForRun = (globalThis.ABChatContent || {}).apiLogTurns;
        var turnRequestForLog = apiLogTurnsForRun && typeof apiLogTurnsForRun.encodeTurnRequest === 'function'
          ? apiLogTurnsForRun.encodeTurnRequest(logPreviousTurnMessagesForRun, turnMessagesForLog)
          : { requestMessages: turnMessagesForLog };
        logPreviousTurnMessagesForRun = turnMessagesForLog;
        logTurnsForRun.push(Object.assign({
          turnIndex: iterCount,
          latencyMs: Date.now() - turnStartTimeForRun,
          toolChoice: toolChoiceForIterForRun || undefined,
          reasoningEffort: (reasoningEffortForRun && !reasoningEffortRefusedForRun) ? reasoningEffortForRun : undefined
        }, turnRequestForLog, {
          responseText: resultForLoop && resultForLoop.message ? (resultForLoop.message.content || '') : '',
          responseToolCalls: resultForLoop && resultForLoop.message ? (resultForLoop.message.tool_calls || []) : [],
          usage: resultForLoop ? (resultForLoop.usage || null) : null
        }));

        if (!resultForLoop || resultForLoop.cancelled) {
          markRunStoppedForRun();
          var salvagedPartialTextForRun = (resultForLoop && resultForLoop.message && typeof resultForLoop.message.content === 'string' && resultForLoop.message.content.trim())
            ? resultForLoop.message.content
            : ((accTextForLoop && accTextForLoop.trim()) ? accTextForLoop : '');
          if (salvagedPartialTextForRun && salvagedPartialTextForRun.trim().length > 0) {
            var salvageRecordForRun = await repoForRun.createMessage(chatId, {
              role: 'assistant', content: salvagedPartialTextForRun, md: salvagedPartialTextForRun, incomplete: true
            }, { touchChat: false });
            if (salvageRecordForRun) messagesForRun.push(salvageRecordForRun);
            hasAppendedRenderableAssistantMessageForRun = true;
            emitForAgentRun('stream_message_persisted', chatId, null);
          }
          break;
        }

        if (resultForLoop.usage) {
          logUsageForRun = resultForLoop.usage;
          var actualMainCostForRun = Number(logUsageForRun.cost);
          turnMainCostAccumForRun += (Number.isFinite(actualMainCostForRun) && actualMainCostForRun > 0)
            ? actualMainCostForRun
            : (Number(logUsageForRun.total_tokens) || 0) * completionCostPerMillionForRun / 1000000;
          // Push the counter as soon as usage arrives so an empty final turn — which breaks
          // below before the post-persist emit — still reflects its tokens.
          emitUsageDisplayForRun();
        }

        var assistantMsg = resultForLoop.message;
        if (!assistantMsg) break;
        var toolCallsForLoop = assistantMsg.tool_calls;
        var hasContent = assistantMsg.content && assistantMsg.content.trim().length > 0;
        var hasToolCalls = toolCallsForLoop && toolCallsForLoop.length > 0;

        if (!hasContent && !hasToolCalls) {
          // Gated on the mutating flag so the note only asserts "you have already completed the
          // requested actions" when a real action actually succeeded; a read-only or all-failed
          // turn must not be told it finished.
          if (hadSuccessfulMutatingToolCallForRun && !didRetryEmptyFinalTurnForRun) {
            didRetryEmptyFinalTurnForRun = true;
            pendingSystemNotesForRun.push('Your previous response was empty. You have already completed the requested actions. Briefly confirm to the user, in plain language, what you did.');
            continue;
          }
          if (!hadSuccessfulToolCallForRun) {
            await emitAndPersistSystemNoticeForRun('The model returned an empty response.');
          }
          break;
        }

        var thisLLMCostForRun = turnMainCostAccumForRun - prevTurnMainCostForRun;
        // The reply that ends the run carries the side calls not saved yet, so each is counted
        // once even when a hook sends the model back after a reply and a second one follows.
        var unsavedSideCostForRecordForRun = !hasToolCalls ? Math.max(0, sideCallCostForRun - sideCallCostSavedForRun) : 0;
        var asstRecord = {
          role: 'assistant',
          content: assistantMsg.content || '',
          md: assistantMsg.content || '',
          tool_calls: assistantMsg.tool_calls,
          usagePromptTokens: logUsageForRun ? (Number(logUsageForRun.prompt_tokens) || 0) : 0,
          usageCompletionTokens: logUsageForRun ? (Number(logUsageForRun.completion_tokens) || 0) : 0,
          usageTotalTokens: logUsageForRun ? (Number(logUsageForRun.total_tokens) || 0) : 0,
          usageReasoningTokens: (logUsageForRun && logUsageForRun.completion_tokens_details) ? (Number(logUsageForRun.completion_tokens_details.reasoning_tokens) || 0) : 0,
          usageCost: thisLLMCostForRun + unsavedSideCostForRecordForRun,
          searchSources: !hasToolCalls ? sourcesForReplyForAgentRun(accumulatedSearchSourcesForRun, readPagesForRun) : [],
          // The level this request asked for, '' for the model default (or after a refusal).
          reasoningEffort: reasoningEffortRefusedForRun ? '' : reasoningEffortForRun
        };
        // A research request whose provider refused the forced first step may get its questions as
        // text instead of through ask_research_questions. A reply that reads as questions before any
        // web call is saved as the questions reply, so the user's answer still runs the research.
        if (researchModeForRun && !hasToolCalls && hasContent
            && researchModeApiForRun.canAskQuestions(messagesForRun)
            && researchModeApiForRun.looksLikeQuestions(assistantMsg.content)) {
          asstRecord.researchQuestions = true;
        }
        var asstRecordPersisted = await repoForRun.createMessage(chatId, asstRecord, { touchChat: false });
        if (asstRecordPersisted) {
          messagesForRun.push(asstRecordPersisted);
          sideCallCostSavedForRun += unsavedSideCostForRecordForRun;
        }
        prevTurnMainCostForRun = turnMainCostAccumForRun;
        if (hasContent) hasAppendedRenderableAssistantMessageForRun = true;
        emitForAgentRun('stream_message_persisted', chatId, null);

        // At most one page_act / page_spreadsheet per assistant tool batch, and nothing that acts
        // on a page or changes tabs beside a page_guide, since the calls of a round all run at
        // once. A skipped call gets the gate's result instead; reads and non-page tools run.
        var pageMutatorGateForRun = getAgentNsForAgentRun().pageMutatorBatchGate;
        var skippedCallsInRoundForRun = (hasToolCalls
            && pageMutatorGateForRun
            && typeof pageMutatorGateForRun.getSkippedCalls === 'function')
          ? pageMutatorGateForRun.getSkippedCalls(toolCallsForLoop)
          : new Map();

        if (turnContextForRun && hasToolCalls) {
          for (var tcPushIdxForRun = 0; tcPushIdxForRun < toolCallsForLoop.length; tcPushIdxForRun++) {
            if (skippedCallsInRoundForRun.has(tcPushIdxForRun)) continue;
            turnContextForRun.toolCallsThisTurn.push(toolCallsForLoop[tcPushIdxForRun]);
          }
        }

        var postModelResponseResultForRun = await dispatchHookForRun('PostModelResponse', {
          assistantMessage: assistantMsg, toolCalls: toolCallsForLoop || [], isFinalReply: !hasToolCalls, chatId: chatId
        });
        if (postModelResponseResultForRun && postModelResponseResultForRun.block) {
          var stopNoticeCountBeforeBlockForRun = persistedSystemNoticeCountForRun;
          if (postModelResponseResultForRun.block.code === 'tool-call-limit') {
            logStopReasonForRun = 'tool-call-limit';
            logStopLimitForRun = Number(postModelResponseResultForRun.block.limit) || null;
          }
          await emitAndPersistSystemNoticeForRun(postModelResponseResultForRun.block.reason);
          if (logStopReasonForRun === 'tool-call-limit') {
            stopNoticeAlreadyPersistedForRun = persistedSystemNoticeCountForRun > stopNoticeCountBeforeBlockForRun;
          }
          break;
        }
        if (postModelResponseResultForRun && postModelResponseResultForRun.continueWithSystemNote) continue;

        if (!hasToolCalls) {
          var stopResultForRun = await dispatchHookForRun('Stop', { assistantMessage: assistantMsg, toolCalls: [], isFinalReply: true, chatId: chatId });
          if (stopResultForRun && stopResultForRun.block) {
            await emitAndPersistSystemNoticeForRun(stopResultForRun.block.reason);
            break;
          }
          if (stopResultForRun && stopResultForRun.continueWithSystemNote) continue;
          if (assistantMsg.content) logFinalResponseForRun = assistantMsg.content;
          break;
        }

        // The names behind each call's refs travel beside the calls, never in their saved arguments,
        // so every tab can label the step and the request is unchanged.
        var refNamesForSteps = {};
        try {
          var siteNotesRulesForSteps = getAgentNsForAgentRun().siteNotesRules;
          if (siteNotesRulesForSteps && typeof siteNotesRulesForSteps.refNamesOfCalls === 'function') {
            refNamesForSteps = siteNotesRulesForSteps.refNamesOfCalls(toolCallsForLoop, messagesForRun);
          }
        } catch (errRefNamesForSteps) { refNamesForSteps = {}; }
        emitForAgentRun('stream_tool_steps', chatId, { toolCalls: toolCallsForLoop, refNames: refNamesForSteps });

        // Acquire the run-scoped CDP lease before the trusted page tools (page_act, page_spreadsheet).
        // The lease is acquired on the CURRENT target tab (which a mid-run switch_tab/create_tab
        // may have changed); the rebind released any lease on the previous tab, so this re-acquires.
        if (!runStateForRun.cdpLeaseHeld && automationEnabledForRun && cdpClientForRun && typeof cdpClientForRun.acquire === 'function'
            && toolCallsForLoop.some(function (tcForLease, idxForLease) {
              if (skippedCallsInRoundForRun.has(idxForLease)) return false;
              var tcNameForLease = tcForLease.function && tcForLease.function.name;
              return tcNameForLease === 'page_act' || tcNameForLease === 'page_spreadsheet';
            })) {
          try {
            var runLeaseResForRun = await cdpClientForRun.acquire(runStateForRun.targetTabId);
            if (runLeaseResForRun && runLeaseResForRun.ok) {
              runStateForRun.cdpLeaseHeld = true;
              await delayForAgentRun(400, controllerForRun.signal);
            }
          } catch (eRunLeaseForRun) {}
        }

        // Starts a tool only while the run is still going, and settles as cancelled the moment it
        // stops. It takes the call as a function so the check comes before the tool starts. Given the
        // tool's promise instead, the tool is already running by the time the check is made, so a
        // stop during the hooks or the debugger attach above still started every tool in the round:
        // a sheet write typed its range and an image was generated and billed, under a saved result
        // that said cancelled.
        var runToolUnlessStoppedForRun = function (startToolForRun) {
          return new Promise(function (resolveForToolAbort) {
            if (controllerForRun.signal.aborted) { resolveForToolAbort({ ok: false, cancelled: true, error: 'Cancelled' }); return; }
            var settledForToolAbort = false;
            var onAbortForToolAbort = function () {
              if (settledForToolAbort) return;
              settledForToolAbort = true;
              resolveForToolAbort({ ok: false, cancelled: true, error: 'Cancelled' });
            };
            controllerForRun.signal.addEventListener('abort', onAbortForToolAbort, { once: true });
            var toolPromiseForRun;
            try { toolPromiseForRun = startToolForRun(); } catch (errStartForRun) { toolPromiseForRun = Promise.reject(errStartForRun); }
            Promise.resolve(toolPromiseForRun).then(function (resultForToolAbort) {
              if (settledForToolAbort) return;
              settledForToolAbort = true;
              controllerForRun.signal.removeEventListener('abort', onAbortForToolAbort);
              resolveForToolAbort(resultForToolAbort);
            }).catch(function (errorForToolAbort) {
              if (settledForToolAbort) return;
              settledForToolAbort = true;
              controllerForRun.signal.removeEventListener('abort', onAbortForToolAbort);
              resolveForToolAbort({ error: errorForToolAbort && errorForToolAbort.message ? errorForToolAbort.message : 'Tool execution failed.' });
            });
          });
        };

        var captureScreenshotForRun = buildCaptureScreenshotForAgentRun(chatId);
        var collectPageMediaForRun = buildCollectPageMediaForAgentRun(chatId);
        // What ask_research_questions may do this round: 'allowed' in a research request before its
        // first web call, 'closed' in a research run past that point or answering questions, and ''
        // outside research. Read after this round's calls are saved, so a web call beside the
        // question in the same response closes it.
        var researchQuestionsForRound = !researchModeForRun
          ? ''
          : (researchModeApiForRun.canAskQuestions(messagesForRun) ? 'allowed' : 'closed');
        var toolExecPromisesForRun = toolCallsForLoop.map(async function (tc, tcIdxForExec) {
          var tcNameForExec = tc.function ? tc.function.name : '';
          var rawToolArgsForExec = (tc.function && typeof tc.function.arguments === 'string') ? tc.function.arguments : '';
          var toolArgs = {};
          var toolArgsParseErrorForExec = null;
          if (rawToolArgsForExec.trim() !== '') {
            try { toolArgs = JSON.parse(rawToolArgsForExec); } catch (parseErrForExec) { toolArgsParseErrorForExec = parseErrForExec; }
          }
          var logToolCallForExec = {
            name: tcNameForExec,
            args: toolArgsParseErrorForExec ? { _rawArguments: rawToolArgsForExec } : toolArgs
          };
          logAllToolCallsForRun.push(logToolCallForExec);
          if (skippedCallsInRoundForRun.has(tcIdxForExec)) {
            return Object.assign({}, skippedCallsInRoundForRun.get(tcIdxForExec));
          }
          if (toolArgsParseErrorForExec) {
            return { ok: false, error: 'Tool call arguments were not valid JSON and could not be parsed: ' + (toolArgsParseErrorForExec.message || String(toolArgsParseErrorForExec)) + '. The "arguments" field must be a single valid JSON object with every string value properly escaped (newlines as \\n, quotes as \\", backslashes as \\\\); do not split strings using + concatenation. Re-issue this tool call with corrected JSON.' };
          }
          var preToolUseResultForRun = await dispatchHookForRun('PreToolUse', {
            toolName: tcNameForExec, args: toolArgs, callId: tc.id, chatId: chatId, iterIndex: turnContextForRun ? turnContextForRun.iterIndex : 0,
            messages: apiMessages
          });
          if (preToolUseResultForRun && preToolUseResultForRun.block) {
            logToolCallForExec.blocked = true;
            return Object.assign({}, preToolUseResultForRun.block.result || {}, { ok: false, error: preToolUseResultForRun.block.reason });
          }
          return runToolUnlessStoppedForRun(function () {
            return executeToolForAgentRun(tcNameForExec, toolArgs, {
              apiKey: apiKey,
              imageModel: imageModelForRun,
              messages: apiMessages,
              model: model,
              cheapModel: cheapModelForRun,
              visionModel: visionModelForRun,
              searchModel: researchModeForRun ? cheapModelForRun : '',
              researchQuestions: researchQuestionsForRound,
              chatId: chatId,
              runId: runIdForRun,
              toolCallId: tc.id,
              iteration: iterCount,
              tabId: runStateForRun.targetTabId,
              // close_tab falls back to this tab when it closes the one page tools act on.
              startTabId: runStateForRun.initiatorTabId,
              signal: controllerForRun.signal,
              captureScreenshot: keepScreenshotsForRun
                ? keepingCaptureForAgentRun(captureScreenshotForRun, { chatId: chatId, toolCallId: tc.id, iteration: iterCount })
                : captureScreenshotForRun,
              collectPageMedia: collectPageMediaForRun,
              collectPageImages: buildCollectPageImagesForAgentRun(chatId),
              pageVideo: tcNameForExec === 'video' ? buildPageVideoForAgentRun(chatId) : null,
              transcriptionModel: mediaModelsForRun.transcriptionModel,
              videoModel: mediaModelsForRun.videoModel,
              musicModel: mediaModelsForRun.musicModel,
              voiceoverModel: mediaModelsForRun.voiceoverModel,
              voiceoverVoice: mediaModelsForRun.voiceoverVoice,
              voiceoverPricePerMillion: mediaModelsForRun.voiceoverPricePerMillion,
              // A make call's render takes minutes; its step shows how far it has got.
              reportProgress: tcNameForExec === 'video' ? (function (toolCallIdForProgress) {
                var lastPercentForProgress = -1;
                return function (fractionForProgress) {
                  var percentForProgress = Math.floor(Math.max(0, Math.min(1, Number(fractionForProgress) || 0)) * 20) * 5;
                  if (percentForProgress === lastPercentForProgress) return;
                  lastPercentForProgress = percentForProgress;
                  emitForAgentRun('stream_tool_step_status', chatId, { toolCallId: toolCallIdForProgress, status: 'loading', statusText: 'Rendering ' + percentForProgress + '%' });
                };
              })(tc.id) : null,
              copyPage: buildCopyPageForAgentRun(chatId, { runId: runIdForRun, toolCallId: tc.id, iteration: iterCount }),
              // draft_macro reads the steps from the chat's saved messages, up to the message that
              // holds the call, which was saved before the round's tools ran.
              draftMacro: tcNameForExec === 'draft_macro' ? {
                messages: messagesForRun.slice(),
                messageId: asstRecordPersisted ? asstRecordPersisted.id : null,
                callsInMessage: toolCallsForLoop.length,
                earlierCalls: draftMacroCallsForRun++
              } : null,
              // page_view, take_screenshot, web_fetch and read have a picture described in words for a
              // model that cannot see it, and show it through viewBudget to one that can.
              vision: visionForRun,
              viewBudget: viewBudgetForRun,
              viewSources: viewSourcesForRun,
              // page_guide keeps the card up between steps when Guide me is on.
              guideMe: guideMeRunForRun,
              macroAskFirst: macroAskFirstForRun
            });
          });
        });

        // The batch gets the longest timeout any of its calls needs.
        var toolExecTimeoutMsForRun = ITER_TOOL_STD_TIMEOUT_MS_FOR_AGENT_RUN;
        toolCallsForLoop.forEach(function (tcForTimeout) {
          var nameForTimeout = tcForTimeout.function && tcForTimeout.function.name;
          if (nameForTimeout === 'generate_image') {
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, ITER_TOOL_IMAGE_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'view_file' || nameForTimeout === 'page_view') {
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, ITER_TOOL_VIEW_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'page_save') {
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, ITER_TOOL_PAGE_SAVE_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'page_download') {
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, ITER_TOOL_PAGE_DOWNLOAD_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'video') {
            var videoOpForTimeout = String(toolCallArgsForRun(tcForTimeout).operation || '');
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, VIDEO_TIMEOUTS_MS_FOR_AGENT_RUN[videoOpForTimeout] || ITER_TOOL_STD_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'generate_questions') {
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, ITER_TOOL_QUIZ_TIMEOUT_MS_FOR_AGENT_RUN);
          } else if (nameForTimeout === 'page_spreadsheet' && agentNsForRun && typeof agentNsForRun.spreadsheetStepLimitMs === 'function') {
            // One Name Box trip per cell: a 50-cell write takes about 3 minutes, so a flat 90 s cut
            // every large call off partway.
            toolExecTimeoutMsForRun = Math.max(toolExecTimeoutMsForRun, agentNsForRun.spreadsheetStepLimitMs(toolCallArgsForRun(tcForTimeout)));
          }
        });
        lastToolTimeoutMsForRun = toolExecTimeoutMsForRun;
        var iterToolTimeoutIdForRun = setTimeout(function () {
          if (!timeoutReasonForRun) timeoutReasonForRun = 'tool';
          controllerForRun.abort();
        }, toolExecTimeoutMsForRun);
        // Cleared in a finally, like the stream timer. A round that rejects would otherwise go to
        // the run's error path with this timer still armed.
        var toolResultsForRun;
        try {
          toolResultsForRun = await Promise.all(toolExecPromisesForRun);
        } finally {
          clearTimeout(iterToolTimeoutIdForRun);
        }
        // Side-call cost from each tool's own model call (usage.cost only), counted before anything
        // can leave the round: a tool that finished while the user pressed Stop was still billed.
        // Read from the raw result, since generators replace the model-facing object and drop _usage.
        toolResultsForRun.forEach(function (toolResultForCost) {
          if (toolResultForCost && typeof toolResultForCost === 'object' && toolResultForCost._usage && costFromUsageForRun) {
            sideCallCostForRun += costFromUsageForRun(toolResultForCost._usage);
          }
        });

        for (var ti = 0; ti < toolCallsForLoop.length; ti++) {
          var tc = toolCallsForLoop[ti];
          var tcNameForResult = tc.function && tc.function.name;
          var toolResult = toolResultsForRun[ti];
          var toolResultForModel = toolResult;
          if (toolResult && typeof toolResult === 'object' && toolResult.cancelled === true) {
            toolResultForModel = cancelledResultForModelForRun(tcNameForResult, toolCallArgsForRun(tc));
          } else if (tcNameForResult === 'generate_image' && toolResult && toolResult.ok && typeof toolResult.dataUrl === 'string') {
            toolResultForModel = { ok: true, prompt: toolResult.prompt || '', aspect_ratio: toolResult.aspectRatio || '' };
            if (Number(toolResult.width) > 0 && Number(toolResult.height) > 0) {
              toolResultForModel.width = Number(toolResult.width);
              toolResultForModel.height = Number(toolResult.height);
            }
            if (imagesShownToUserCountForRun > 0) {
              toolResultForModel.note = 'You had already generated and shown the user '
                + imagesShownToUserCountForRun + ' image' + (imagesShownToUserCountForRun === 1 ? '' : 's')
                + ' earlier in this turn. This one did NOT replace them: each one was billed, and every image stays in the chat unless a document you make in this turn uses it. If you made this one to replace an earlier image, your reply must say so, why, and which of the images shown is the final one.';
            }
          } else if ((tcNameForResult === 'create_document' || tcNameForResult === 'edit_document' || tcNameForResult === 'convert_document' || tcNameForResult === 'edit') && toolResult && toolResult.ok && typeof toolResult.dataUrl === 'string') {
            toolResultForModel = documentResultForModelForRun(toolResult);
          } else if (tcNameForResult === 'eval' && toolResult && toolResult.ok && toolResult._generatedDocument && typeof toolResult._generatedDocument.dataUrl === 'string') {
            toolResultForModel = { ok: true, result: toolResult.result, document: documentResultForModelForRun(toolResult._generatedDocument) };
          }
          // Pictures for the chat model wait for the next request and are never saved with the result.
          var viewPicturesQueuedForCallForRun = false;
          if (toolResultForModel && typeof toolResultForModel === 'object' && '_viewImages' in toolResultForModel) {
            if (VIEW_PICTURE_TOOL_NAMES_FOR_AGENT_RUN[tcNameForResult] === true && Array.isArray(toolResultForModel._viewImages)) {
              Array.prototype.push.apply(pendingViewImagesForRun, toolResultForModel._viewImages);
              viewPicturesQueuedForCallForRun = toolResultForModel._viewImages.length > 0;
            }
            toolResultForModel = Object.assign({}, toolResultForModel);
            delete toolResultForModel._viewImages;
          }
          // _usage was counted when the round returned; strip it before the model sees the result.
          if (toolResultForModel && typeof toolResultForModel === 'object' && '_usage' in toolResultForModel) {
            toolResultForModel = Object.assign({}, toolResultForModel);
            delete toolResultForModel._usage;
          }
          // The files the video tool made are saved as chat messages below; the list is not for the model.
          if (toolResultForModel && typeof toolResultForModel === 'object' && '_mediaOutputs' in toolResultForModel) {
            toolResultForModel = Object.assign({}, toolResultForModel);
            delete toolResultForModel._mediaOutputs;
          }
          // page_layout's record of what it changed, for the chat's per-reply Apply and Undo
          // buttons. It is saved on the tool message beside the result and never sent to the model.
          var pageChangesForToolMsg = null;
          if (tcNameForResult === 'page_layout' && toolResult && typeof toolResult === 'object' && toolResult._pageChanges && typeof toolResult._pageChanges === 'object') {
            pageChangesForToolMsg = toolResult._pageChanges;
          }
          if (toolResultForModel && typeof toolResultForModel === 'object' && '_pageChanges' in toolResultForModel) {
            toolResultForModel = Object.assign({}, toolResultForModel);
            delete toolResultForModel._pageChanges;
          }
          if (tcNameForResult === 'web_search' && toolResult && Array.isArray(toolResult.results)) {
            toolResult.results.forEach(function (r) {
              if (r && r.url && !seenSearchUrlsForRun.has(String(r.url))) {
                seenSearchUrlsForRun.add(String(r.url));
                accumulatedSearchSourcesForRun.push({ url: String(r.url), title: String(r.title || '') });
              }
            });
          }
          // A page counts as read on the same test the research floor uses. Both the URL asked for
          // and the one the result reports are kept, so a redirected page still matches its hit.
          if (tcNameForResult === 'web_fetch' && toolResult && typeof toolResult === 'object' && toolResult.ok !== false && !toolResult.error) {
            var fetchArgsForSources = {};
            try { fetchArgsForSources = JSON.parse(String((tc.function && tc.function.arguments) || '{}')) || {}; } catch (eFetchArgsForSources) {}
            var requestedUrlForSources = String(fetchArgsForSources.url || '').trim();
            var resultUrlForSources = typeof toolResult.url === 'string' ? toolResult.url.trim() : '';
            var pageUrlForSources = resultUrlForSources || requestedUrlForSources;
            if (/^https?:\/\//i.test(pageUrlForSources)) {
              var pageKeysForSources = [sourceKeyForAgentRun(requestedUrlForSources), sourceKeyForAgentRun(resultUrlForSources)]
                .filter(function (keyForSources, idxForSources, allForSources) { return keyForSources && allForSources.indexOf(keyForSources) === idxForSources; });
              var alreadyReadForSources = readPagesForRun.some(function (pageForSources) {
                return pageForSources.keys.some(function (keyForSources) { return pageKeysForSources.indexOf(keyForSources) !== -1; });
              });
              if (!alreadyReadForSources) {
                readPagesForRun.push({ url: pageUrlForSources, title: String(toolResult.title || ''), keys: pageKeysForSources });
              }
            }
          }
          var toolResultStr = typeof toolResultForModel === 'string' ? toolResultForModel : JSON.stringify(toolResultForModel);
          var isToolErrorForRun = toolResult && typeof toolResult === 'object' && toolResult.error;
          var isSkippedInRoundForRun = isToolErrorForRun && toolResult.skipped === true;
          var toolStepStatusForRun = isToolErrorForRun ? 'error' : 'success';
          var toolStepStatusTextForRun = isSkippedInRoundForRun
            ? 'Skipped'
            : (isToolErrorForRun ? String(toolResult.error) : 'Done');
          emitForAgentRun('stream_tool_step_status', chatId, { toolCallId: tc.id, status: toolStepStatusForRun, statusText: toolStepStatusTextForRun });
          var toolResultStrForApi = toolResultStr.length > TOOL_RESULT_API_MAX_CHARS_FOR_AGENT_RUN
            ? JSON.stringify({ ok: false, error: 'Tool result too large to send (' + toolResultStr.length + ' bytes; max 500 KB). The tool produced too much output; try a more targeted request.' })
            : toolResultStr;
          var toolMsgInputForRun = { role: 'tool', tool_call_id: tc.id, content: toolResultStrForApi, md: '' };
          if (pageChangesForToolMsg) toolMsgInputForRun.pageChanges = pageChangesForToolMsg;
          var toolMsgPersisted = await repoForRun.createMessage(chatId, toolMsgInputForRun, { touchChat: false });
          // Stamp result_ref (= message id) so the model can pass it to eval vars_from
          // instead of retyping the payload. Mirror the panel-loop stamp path.
          if (toolMsgPersisted && Number.isFinite(Number(toolMsgPersisted.id))) {
            var stampFnForRun = getAgentNsForAgentRun().stampToolResultRef;
            if (typeof stampFnForRun === 'function') {
              var stampedContentForRun = stampFnForRun(toolResultStrForApi, Number(toolMsgPersisted.id));
              if (stampedContentForRun && stampedContentForRun !== toolResultStrForApi) {
                toolMsgPersisted.content = stampedContentForRun;
                if (repoForRun && typeof repoForRun.updateMessage === 'function') {
                  try {
                    await repoForRun.updateMessage(toolMsgPersisted.id, { content: stampedContentForRun });
                  } catch (stampUpdateErrForRun) { /* best-effort; in-memory stamp still helps this turn */ }
                }
              }
            }
          }
          if (toolMsgPersisted) messagesForRun.push(toolMsgPersisted);
          if (tcNameForResult === 'draft_macro' && toolMsgPersisted && asstRecordPersisted
              && toolResult && toolResult.ok === true && toolResult.drafted === true) {
            macroDraftMessageIdForRun = Number(asstRecordPersisted.id) || 0;
          }
          if (toolMsgPersisted && viewPicturesQueuedForCallForRun) pendingViewRecordsForRun.push(toolMsgPersisted);
          var parsedToolArgsForPostHook = {};
          try { parsedToolArgsForPostHook = JSON.parse(tc.function.arguments || '{}'); } catch (e) {}
          await dispatchHookForRun('PostToolUse', {
            toolName: tcNameForResult, args: parsedToolArgsForPostHook, result: toolResultForModel, callId: tc.id, chatId: chatId,
            iterIndex: turnContextForRun ? turnContextForRun.iterIndex : 0, ok: !(toolResult && typeof toolResult === 'object' && toolResult.error)
          });
        }

        // OpenAI aspect-ratio canned message (sole tool call).
        var openaiAspectRatioErrorForRun = toolCallsForLoop.length === 1 ? toolResultsForRun.find(function (r) { return r && r.errorCode === 'OPENAI_ASPECT_RATIO_UNSUPPORTED'; }) : null;
        if (openaiAspectRatioErrorForRun) {
          var cannedRatioForRun = openaiAspectRatioErrorForRun.aspectRatio || 'non-square';
          var cannedMsgForRun = 'Your current image model (OpenAI) doesn\'t support ' + cannedRatioForRun + ' images — it can only generate square (1:1) images. To generate a ' + cannedRatioForRun + ' image, go to **Settings** and switch your image model to a Gemini model, then try again.';
          var cannedPersistedForRun = await repoForRun.createMessage(chatId, { role: 'assistant', content: cannedMsgForRun, md: cannedMsgForRun }, { touchChat: false });
          if (cannedPersistedForRun) messagesForRun.push(cannedPersistedForRun);
          hasAppendedRenderableAssistantMessageForRun = true;
          emitForAgentRun('stream_message_persisted', chatId, null);
          break;
        }

        // Persist generated image blobs + display messages.
        for (var gi = 0; gi < toolCallsForLoop.length; gi++) {
          var tcNameForImage = toolCallsForLoop[gi].function && toolCallsForLoop[gi].function.name;
          var toolResultForImage = toolResultsForRun[gi];
          if (tcNameForImage !== 'generate_image' || !toolResultForImage || !toolResultForImage.ok) continue;
          if (typeof toolResultForImage.dataUrl !== 'string' || toolResultForImage.dataUrl.indexOf('data:image/') !== 0) continue;
          if (typeof repoForRun.createAttachmentBlob !== 'function') continue;
          try {
            var blobRecordForImage = await repoForRun.createAttachmentBlob({ name: 'generated-image', kind: 'generated_image', mimeType: 'image/png', dataUrl: toolResultForImage.dataUrl, size: toolResultForImage.dataUrl.length });
            if (blobRecordForImage && blobRecordForImage.id != null) {
              var blobIdForImage = Number(blobRecordForImage.id);
              // Prefer OpenRouter usage.cost (already added via _usage above). Fall back to
              // catalog imageCost only when usage.cost was absent, to avoid double-counting.
              var countedImageUsageCostForRun = costFromUsageForRun ? costFromUsageForRun(toolResultForImage._usage) : 0;
              if (countedImageUsageCostForRun <= 0 && imageGenCostForRun > 0) {
                sideCallCostForRun += imageGenCostForRun;
              }
              var imgMsgPersisted = await repoForRun.createMessage(chatId, {
                role: 'assistant',
                content: '',
                md: '![Generated image](__blob:' + blobIdForImage + '__)',
                // Rendering-only: contextBuilder folds this marker into the generate_image tool
                // result rather than sending it as its own model turn.
                displayOnly: true,
                tool_call_id: toolCallsForLoop[gi].id
              }, { touchChat: false });
              if (imgMsgPersisted) {
                messagesForRun.push(imgMsgPersisted);
                imagesShownToUserCountForRun++;
              }
              hasAppendedRenderableAssistantMessageForRun = true;
              emitForAgentRun('stream_message_persisted', chatId, null);
              // An image for the user is looked at as soon as it is saved. One the model marked
              // for_document is seen in the look at the file it goes into, so it is not paid for twice.
              if (viewFileOfferedForRun && !isForDocumentImageCallForRun(toolCallsForLoop[gi]) && !stoppedInRoundForRun()) {
                await lookAtSavedFileForRun(blobIdForImage, toolCallsForLoop[gi].id, iterCount);
              }
            }
          } catch (e) {}
        }

        // The video tool's new files: each is shown in the chat by a display message whose link
        // names its row, and that message is what keeps the row and its file from being pruned,
        // so the row's pending mark is cleared only once the message is saved.
        for (var gmi = 0; gmi < toolCallsForLoop.length; gmi++) {
          var tcNameForMedia = toolCallsForLoop[gmi].function && toolCallsForLoop[gmi].function.name;
          var toolResultForMedia = toolResultsForRun[gmi];
          if (tcNameForMedia !== 'video' || !toolResultForMedia || !Array.isArray(toolResultForMedia._mediaOutputs)) continue;
          for (var gmo = 0; gmo < toolResultForMedia._mediaOutputs.length; gmo++) {
            var outputForMedia = toolResultForMedia._mediaOutputs[gmo] || {};
            var blobIdForMedia = Number(outputForMedia.blobId);
            if (!Number.isFinite(blobIdForMedia) || blobIdForMedia <= 0) continue;
            var labelForMedia = String(outputForMedia.name || 'video').replace(/[\[\]\r\n]+/g, ' ').trim() || 'video';
            try {
              var mediaMsgPersisted = await repoForRun.createMessage(chatId, {
                role: 'assistant',
                content: '',
                md: '[' + labelForMedia + '](#abchat-mediablob-' + blobIdForMedia + ')',
                displayOnly: true,
                tool_call_id: toolCallsForLoop[gmi].id
              }, { touchChat: false });
              if (mediaMsgPersisted) {
                messagesForRun.push(mediaMsgPersisted);
                if (typeof repoForRun.clearMediaPending === 'function') repoForRun.clearMediaPending(blobIdForMedia).catch(function () {});
              }
              hasAppendedRenderableAssistantMessageForRun = true;
              emitForAgentRun('stream_message_persisted', chatId, null);
            } catch (eMediaMsgForRun) { /* the pending mark keeps the file for an hour */ }
          }
        }

        // Persist generated document blobs + display messages.
        for (var gdi = 0; gdi < toolCallsForLoop.length; gdi++) {
          var tcNameForDoc = toolCallsForLoop[gdi].function && toolCallsForLoop[gdi].function.name;
          var toolResultForDoc = toolResultsForRun[gdi];
          if (!toolResultForDoc || !toolResultForDoc.ok) continue;
          // edit makes a file only when it changed an HTML file; a note edit has no dataUrl and is
          // skipped below.
          var docPayloadForRun = (tcNameForDoc === 'create_document' || tcNameForDoc === 'edit_document' || tcNameForDoc === 'convert_document' || tcNameForDoc === 'edit')
            ? toolResultForDoc
            : (tcNameForDoc === 'eval' ? toolResultForDoc._generatedDocument : null);
          if (!docPayloadForRun || typeof docPayloadForRun.dataUrl !== 'string' || docPayloadForRun.dataUrl.indexOf('data:') !== 0) continue;
          if (typeof repoForRun.createAttachmentBlob !== 'function') continue;
          // A PDF made in the same call (also_pdf) is saved as a second file under the same tool
          // call, after the first.
          var docPayloadsForRun = [docPayloadForRun];
          var companionPayloadForRun = docPayloadForRun.companion;
          if (companionPayloadForRun && typeof companionPayloadForRun.dataUrl === 'string' && companionPayloadForRun.dataUrl.indexOf('data:') === 0) {
            docPayloadsForRun.push(companionPayloadForRun);
          }
          for (var gdpi = 0; gdpi < docPayloadsForRun.length; gdpi++) {
            docPayloadForRun = docPayloadsForRun[gdpi];
            try {
              var filenameForDoc = String(docPayloadForRun.filename || 'generated-document');
              var blobRecordForDoc = await repoForRun.createAttachmentBlob({ name: filenameForDoc, kind: 'generated_document', mimeType: String(docPayloadForRun.mimeType || ''), dataUrl: docPayloadForRun.dataUrl, size: Number(docPayloadForRun.size) || docPayloadForRun.dataUrl.length, textContent: typeof docPayloadForRun.textContent === 'string' ? docPayloadForRun.textContent : '' });
              if (blobRecordForDoc && blobRecordForDoc.id != null) {
                var blobIdForDoc = Number(blobRecordForDoc.id);
                // A deck's drawing, so view_file can print its slides later in this reply.
                if (docPayloadForRun._slideDrawing && typeof docPayloadForRun._slideDrawing === 'object') {
                  viewSourcesForRun.set(blobIdForDoc, docPayloadForRun._slideDrawing);
                }
                var docMsgPersisted = await repoForRun.createMessage(chatId, {
                  role: 'assistant',
                  content: '',
                  md: '[' + filenameForDoc.replace(/[\[\]]/g, '') + '](#abchat-docblob-' + blobIdForDoc + ')',
                  // Rendering-only: contextBuilder folds this marker into the tool result that
                  // generated the document rather than sending it as its own model turn.
                  displayOnly: true,
                  tool_call_id: toolCallsForLoop[gdi].id,
                  // The pictures the document holds. The chat leaves out a generated image from the
                  // same reply that is listed here, since the user sees it in the document.
                  pictureBlobIds: Array.isArray(docPayloadForRun.pictureBlobIds) ? docPayloadForRun.pictureBlobIds : undefined
                }, { touchChat: false });
                if (docMsgPersisted) messagesForRun.push(docMsgPersisted);
                hasAppendedRenderableAssistantMessageForRun = true;
                emitForAgentRun('stream_message_persisted', chatId, null);
                // One look per call, at the file the user asked for: a PDF made beside it (also_pdf)
                // is not looked at, and neither is a file edit_document or convert_document made
                // from the user's own document. A deck can be drawn only from the drawing it kept.
                // An HTML page changed with edit is looked at again, since an edit can break it.
                var formatForLookForRun = String(docPayloadForRun.format || '').toLowerCase();
                if (viewFileOfferedForRun && gdpi === 0
                    && (tcNameForDoc === 'create_document' || tcNameForDoc === 'eval' || (tcNameForDoc === 'edit' && formatForLookForRun === 'html'))
                    && LOOKED_AT_FORMATS_FOR_AGENT_RUN[formatForLookForRun]
                    && (formatForLookForRun !== 'pptx' || (docPayloadForRun._slideDrawing && typeof docPayloadForRun._slideDrawing === 'object'))
                    && !stoppedInRoundForRun()) {
                  await lookAtSavedFileForRun(blobIdForDoc, toolCallsForLoop[gdi].id, iterCount);
                }
              }
            } catch (e) {}
          }
        }
        // The round is saved. A stopped run ends here: the loop's own condition does not read the
        // abort signal, so going on would ask the model for another turn.
        if (stoppedInRoundForRun()) break;

        var allToolsFailedForRun = toolResultsForRun.every(function (r) { return isFailedToolResultForAgentRun(r); });
        var roundSignatureForRun = computeToolRoundSignatureForAgentRun(toolCallsForLoop);
        if (roundSignatureForRun && roundSignatureForRun === lastToolRoundSignatureForRun) {
          identicalToolRoundCountForRun++;
        } else {
          identicalToolRoundCountForRun = roundSignatureForRun ? 1 : 0;
          lastToolRoundSignatureForRun = roundSignatureForRun || null;
        }
        if (allToolsFailedForRun) {
          consecutiveEmptyItersForRun++;
          if (roundSignatureForRun && roundSignatureForRun === lastFailingRoundSignatureForRun) {
            identicalFailingRoundCountForRun++;
          } else {
            identicalFailingRoundCountForRun = 1;
            lastFailingRoundSignatureForRun = roundSignatureForRun;
          }
        } else {
          consecutiveEmptyItersForRun = 0;
          identicalFailingRoundCountForRun = 0;
          lastFailingRoundSignatureForRun = null;
          hadSuccessfulToolCallForRun = true;
        }
        var roundHadSuccessfulMutatingToolCallForRun = false;
        for (var muIdxForRun = 0; muIdxForRun < toolCallsForLoop.length; muIdxForRun++) {
          var muResultForRun = toolResultsForRun[muIdxForRun];
          if (isFailedToolResultForAgentRun(muResultForRun)) continue;
          var muTcForRun = toolCallsForLoop[muIdxForRun];
          var muNameForRun = muTcForRun && muTcForRun.function && muTcForRun.function.name ? muTcForRun.function.name : '';
          var muParsedForRun = {};
          var muRawForRun = muTcForRun && muTcForRun.function && typeof muTcForRun.function.arguments === 'string' ? muTcForRun.function.arguments : '';
          if (muRawForRun.trim() !== '') { try { muParsedForRun = JSON.parse(muRawForRun); } catch (muParseErrForRun) { muParsedForRun = {}; } }
          if (isMutatingToolCallForAgentRun(muNameForRun, muParsedForRun)) {
            roundHadSuccessfulMutatingToolCallForRun = true;
            hadSuccessfulMutatingToolCallForRun = true;
            break;
          }
        }
        // Track repetition of the ERROR rather than of the arguments. A single error-free round
        // deliberately does NOT reset this: a model that alternates a successful read with the
        // same failing write (re-observing the page between every retry) would otherwise clear
        // the counter every other round and loop forever. The counter clears on a different
        // error, on real forward progress on the world (a successful mutating call), or once
        // enough consecutive clean rounds show the run genuinely moved on.
        var errorSignatureForRun = computeToolErrorSignatureForAgentRun(toolCallsForLoop, toolResultsForRun);
        if (errorSignatureForRun.signature) {
          errorFreeRoundsSinceErrorForRun = 0;
          if (errorSignatureForRun.signature === lastToolErrorSignatureForRun) {
            identicalErrorRoundCountForRun++;
          } else {
            identicalErrorRoundCountForRun = 1;
            lastToolErrorSignatureForRun = errorSignatureForRun.signature;
          }
          // One corrective nudge before the stop, because the usual cause is a call whose SHAPE
          // is wrong while the model keeps rewriting the values. Fired here, in the branch that
          // just incremented the counter, so an error-free round in between cannot repeat it.
          if (identicalErrorRoundCountForRun === IDENTICAL_ERROR_HINT_ROUND_FOR_AGENT_RUN
              && IDENTICAL_ERROR_HINT_ROUND_FOR_AGENT_RUN < MAX_IDENTICAL_ERROR_ROUNDS_FOR_AGENT_RUN) {
            pendingSystemNotesForRun.push(
              'The last ' + identicalErrorRoundCountForRun + ' rounds of tool calls returned the identical error:\n'
              + errorSignatureForRun.texts.join('\n') + '\n'
              + 'Changing the values you pass will not help if the call itself is malformed. Re-read that error '
              + 'text and the tool\'s parameter descriptions, then fix the STRUCTURE of the call (which parameters '
              + 'you include and which you omit) or switch to a different tool or approach. Do not send the same '
              + 'shape of call again. If you cannot resolve it, stop and tell the user what is blocking you.'
            );
          }
        } else {
          errorFreeRoundsSinceErrorForRun++;
          if (roundHadSuccessfulMutatingToolCallForRun
              || errorFreeRoundsSinceErrorForRun >= IDENTICAL_ERROR_DECAY_ROUNDS_FOR_AGENT_RUN) {
            identicalErrorRoundCountForRun = 0;
            lastToolErrorSignatureForRun = null;
          }
        }
        var roundMadeProgressForRun = !allToolsFailedForRun
          && identicalToolRoundCountForRun < MAX_IDENTICAL_TOOL_ROUNDS_FOR_AGENT_RUN
          && identicalErrorRoundCountForRun < IDENTICAL_ERROR_HINT_ROUND_FOR_AGENT_RUN;
        recentProgressRoundsForRun.push(roundMadeProgressForRun || roundHadSuccessfulMutatingToolCallForRun);
        if (recentProgressRoundsForRun.length > PROGRESS_WINDOW_ROUNDS_FOR_AGENT_RUN) {
          recentProgressRoundsForRun.shift();
        }
        if (identicalToolRoundCountForRun >= MAX_IDENTICAL_TOOL_ROUNDS_FOR_AGENT_RUN) {
          logStopReasonForRun = 'repeated-tools';
          logStopLimitForRun = identicalToolRoundCountForRun;
          var stopNoticeCountBeforeRepeatForRun = persistedSystemNoticeCountForRun;
          await emitAndPersistSystemNoticeForRun(
            'Agent stopped: the same tool calls were repeated ' + identicalToolRoundCountForRun
            + ' rounds in a row without a different step. Completed actions remain saved; review the latest result before continuing.'
          );
          stopNoticeAlreadyPersistedForRun = persistedSystemNoticeCountForRun > stopNoticeCountBeforeRepeatForRun;
          break;
        }
        if (identicalFailingRoundCountForRun >= MAX_IDENTICAL_FAILING_ROUNDS_FOR_AGENT_RUN) {
          await emitAndPersistSystemNoticeForRun('Agent stopped: the same tool call failed ' + identicalFailingRoundCountForRun + ' times in a row with identical arguments. Retrying without changing the call will not help; review the error above and try a different approach.');
          break;
        }
        if (identicalErrorRoundCountForRun >= MAX_IDENTICAL_ERROR_ROUNDS_FOR_AGENT_RUN) {
          await emitAndPersistSystemNoticeForRun(
            'Agent stopped: the same tool error came back ' + identicalErrorRoundCountForRun
            + ' rounds in a row despite the arguments changing each time:\n'
            + errorSignatureForRun.texts.join('\n')
            + '\nThat points at the call being malformed rather than at the values. Completed actions remain saved.'
          );
          break;
        }
        if (consecutiveEmptyItersForRun >= MAX_CONSECUTIVE_ALL_FAILURE_ITERS_FOR_AGENT_RUN) {
          await emitAndPersistSystemNoticeForRun('Agent stopped: ' + MAX_CONSECUTIVE_ALL_FAILURE_ITERS_FOR_AGENT_RUN + ' consecutive rounds of tool calls all returned errors. Review the results above and try a different approach.');
          break;
        }

        // Tell every tab's panel which data stores this round mutated so their sidebars
        // refresh live. The offscreen loop cannot call scheduleStoreRefresh directly, so it
        // signals via a stream event instead.
        var mutatedStoresForRound = {};
        for (var msi = 0; msi < toolCallsForLoop.length; msi++) {
          var tcNameForMutate = toolCallsForLoop[msi].function && toolCallsForLoop[msi].function.name;
          var tcResultForMutate = toolResultsForRun[msi];
          if (!tcResultForMutate || tcResultForMutate.ok !== true) continue;
          if (tcNameForMutate === 'write' || tcNameForMutate === 'edit') {
            if (tcResultForMutate.type === 'note') mutatedStoresForRound.notes = true;
            else if (tcResultForMutate.type === 'task') mutatedStoresForRound.tasks = true;
            else if (tcResultForMutate.type === 'question') mutatedStoresForRound.questions = true;
          } else if (tcNameForMutate === 'generate_questions') {
            mutatedStoresForRound.questions = true;
          }
        }
        var mutatedStoreNamesForRound = Object.keys(mutatedStoresForRound);
        if (mutatedStoreNamesForRound.length > 0) {
          emitForAgentRun('stream_stores_mutated', chatId, { stores: mutatedStoreNamesForRound });
        }

        // Side-call costs (web_search/web_fetch/image gen) accrue during tool execution, so
        // re-emit the counter after the tool round to reflect them.
        emitUsageDisplayForRun();

        runStateForRun.toolsDoneAt = Date.now();

        // A step is on the page, so the user acts next and the run ends here, without another
        // request. The instruction is saved as the reply: the chat shows it, and every later request
        // sends it as the model's own turn, built from the call's arguments alone so it never changes.
        var guideInstructionForRun = guideInstructionShownInRoundForAgentRun(toolCallsForLoop, toolResultsForRun);
        if (guideInstructionForRun && pageGuideRulesForRun && typeof pageGuideRulesForRun.closingReply === 'function') {
          var guideReplyTextForRun = pageGuideRulesForRun.closingReply(guideInstructionForRun, { guideMe: guideMeRunForRun });
          try {
            var guideReplyRecordForRun = await repoForRun.createMessage(chatId, {
              role: 'assistant',
              content: guideReplyTextForRun,
              md: guideReplyTextForRun,
              searchSources: sourcesForReplyForAgentRun(accumulatedSearchSourcesForRun, readPagesForRun)
            }, { touchChat: false });
            if (guideReplyRecordForRun) messagesForRun.push(guideReplyRecordForRun);
          } catch (errForGuideReply) { /* the step is on the page; the chat still has the tool call */ }
          hasAppendedRenderableAssistantMessageForRun = true;
          logFinalResponseForRun = guideReplyTextForRun;
          endedAwaitingUserForRun = true;
          guideStepTabIdForRun = typeof runStateForRun.targetTabId === 'number' ? runStateForRun.targetTabId : null;
          emitForAgentRun('stream_message_persisted', chatId, null);
          break;
        }

        // The model asked the user questions before its Deep research, so the user answers next and
        // the run ends here, without another request. The questions are saved as the reply, built
        // from the tool's result alone, with researchQuestions so the next message runs the research.
        var researchQuestionsAskedForRun = researchQuestionsAskedInRoundForAgentRun(toolCallsForLoop, toolResultsForRun);
        if (researchQuestionsAskedForRun && researchModeApiForRun && typeof researchModeApiForRun.questionsReply === 'function') {
          var questionsReplyTextForRun = researchModeApiForRun.questionsReply(researchQuestionsAskedForRun);
          try {
            var questionsReplyRecordForRun = await repoForRun.createMessage(chatId, {
              role: 'assistant',
              content: questionsReplyTextForRun,
              md: questionsReplyTextForRun,
              researchQuestions: true
            }, { touchChat: false });
            if (questionsReplyRecordForRun) messagesForRun.push(questionsReplyRecordForRun);
          } catch (errForQuestionsReply) { /* the chat still has the tool call and its questions */ }
          hasAppendedRenderableAssistantMessageForRun = true;
          logFinalResponseForRun = questionsReplyTextForRun;
          endedAwaitingUserForRun = true;
          emitForAgentRun('stream_message_persisted', chatId, null);
          break;
        }
      }

      // Update chat summary/metadata after the loop.
      if (typeof repoForRun.updateChat === 'function') {
        try {
          await repoForRun.updateChat(chatId, {
            summary: chatSummaryFromMessagesForAgentRun(messagesForRun),
            updatedAt: new Date().toISOString(),
            lastModel: model,
            lastReasoningEffort: chatReasoningEffortForRun
          });
        } catch (chatSyncErrForRun) {}
      }
    } catch (sendErrForRun) {
      if (sendErrForRun && sendErrForRun.name === 'AbortError') {
        markRunStoppedForRun();
      } else {
        logStatusForRun = 'error';
        logErrorMsgForRun = sendErrForRun ? (sendErrForRun.message || 'Unknown error') : 'Unknown error';
        var rawErrMsgForRun = (sendErrForRun && sendErrForRun.message) ? sendErrForRun.message : 'An error occurred.';
        var friendlyErrForRun;
        if (sendErrForRun && sendErrForRun.isCreditsError) {
          friendlyErrForRun = rawErrMsgForRun;
        } else {
          var rawErrLowerForRun = rawErrMsgForRun.toLowerCase();
          var isNetworkErrForRun = rawErrLowerForRun.indexOf('failed to fetch') !== -1 ||
            rawErrLowerForRun.indexOf('networkerror') !== -1 ||
            rawErrLowerForRun.indexOf('network error') !== -1 ||
            rawErrLowerForRun.indexOf('load failed') !== -1;
          friendlyErrForRun = isNetworkErrForRun
            ? (navigator.onLine ? 'Request failed. The server may be temporarily unreachable.' : 'No internet connection.')
            : rawErrMsgForRun;
        }
        // Provider errors carry the whole upstream response body, which is unreadable in a chat
        // bubble; the full text is preserved on the API log record either way.
        if (friendlyErrForRun.length > ERROR_NOTICE_MAX_CHARS_FOR_AGENT_RUN) {
          friendlyErrForRun = friendlyErrForRun.slice(0, ERROR_NOTICE_MAX_CHARS_FOR_AGENT_RUN) + '...';
        }
        failureTextForRun = friendlyErrForRun;
        var apiErrorKindsForRun = (globalScopeForAgentRun.ABChatAgent || {}).apiErrorKinds;
        var errorKindForRun = apiErrorKindsForRun && typeof apiErrorKindsForRun.classify === 'function'
          ? apiErrorKindsForRun.classify({
              status: sendErrForRun && sendErrForRun.status,
              body: sendErrForRun && sendErrForRun.bodyText,
              isCreditsError: Boolean(sendErrForRun && sendErrForRun.isCreditsError),
              model: model
            })
          : '';
        await emitAndPersistSystemNoticeForRun('Error: ' + friendlyErrForRun, errorKindForRun);
      }
    } finally {
      // Pictures queued or in a request that never got an answer were not seen.
      if (inFlightViewRecordsForRun.length > 0 || pendingViewRecordsForRun.length > 0) {
        try {
          await markViewRecordsForRun(inFlightViewRecordsForRun.concat(pendingViewRecordsForRun), 'unsent');
        } catch (errForUnsentForRun) { /* best effort */ }
        inFlightViewRecordsForRun = [];
        pendingViewRecordsForRun = [];
      }
      if (runStateForRun.cdpLeaseHeld && cdpClientForRun && typeof cdpClientForRun.release === 'function') {
        try { cdpClientForRun.release(runStateForRun.targetTabId, true); } catch (eRelForRun) {}
        runStateForRun.cdpLeaseHeld = false;
      }
      if (controllerForRun.signal.aborted && !logStopReasonForRun) {
        markRunStoppedForRun();
      }
      var agentRunStopFinallyForRun = (globalThis.ABChatShared || {}).agentRunStop;
      if (logStopReasonForRun && logStatusForRun !== 'error') {
        logStatusForRun = agentRunStopFinallyForRun && typeof agentRunStopFinallyForRun.logStatusFromStopReason === 'function'
          ? agentRunStopFinallyForRun.logStatusFromStopReason(logStopReasonForRun, logStatusForRun)
          : 'cancelled';
      }
      if (logStopReasonForRun && !stopNoticeAlreadyPersistedForRun) {
        var stopNoticeTextForRun = buildTimeoutNoticeForRun(logStopReasonForRun, timeoutMsForStopReasonForRun(logStopReasonForRun), logStopLimitForRun);
        if (stopNoticeTextForRun) {
          try {
            var stopNoticeRecordForRun = await repoForRun.createMessage(chatId, {
              role: 'assistant',
              content: stopNoticeTextForRun,
              md: stopNoticeTextForRun,
              systemNotice: true
            }, { touchChat: false });
            if (stopNoticeRecordForRun) messagesForRun.push(stopNoticeRecordForRun);
          } catch (eStopNoticeForRun) {}
        }
      }
      var apiLoggerForRun = getApiLoggerForAgentRun();
      if (apiLoggerForRun && typeof apiLoggerForRun.writeLog === 'function') {
        apiLoggerForRun.writeLog({
          requestType: 'chat',
          timestamp: new Date(logStartTimeForRun).toISOString(),
          chatId: chatId,
          runId: runIdForRun,
          model: logResolvedModelForRun || model,
          iterationCount: iterCount,
          totalLatencyMs: Date.now() - logStartTimeForRun,
          status: logStatusForRun,
          stopReason: logStopReasonForRun || undefined,
          stopLimit: logStopLimitForRun || undefined,
          extensionCount: extensionCountForRun || undefined,
          timeoutMs: timeoutMsForStopReasonForRun(logStopReasonForRun),
          errorMessage: logErrorMsgForRun,
          requestMessages: logFirstMessagesForRun,
          apiParams: logApiParamsForRun,
          responseContent: logFinalResponseForRun,
          toolCalls: logAllToolCallsForRun,
          turns: logTurnsForRun,
          hookFirings: turnHookFiringsByIterForRun,
          usage: logUsageForRun
        }).catch(function () {});
      }
      // A persisted notice already explains why the run ended, so the generic apology would only
      // repeat it less accurately.
      if (!hasAppendedRenderableAssistantMessageForRun && !logStopReasonForRun && persistedSystemNoticeCountForRun === 0) {
        var fallbackTextForRun = hadSuccessfulMutatingToolCallForRun
          ? AGENT_NEUTRAL_COMPLETION_FOR_AGENT_RUN
          : AGENT_FALLBACK_RESPONSES_FOR_AGENT_RUN[Math.floor(Math.random() * AGENT_FALLBACK_RESPONSES_FOR_AGENT_RUN.length)];
        try { await repoForRun.createMessage(chatId, { role: 'assistant', content: fallbackTextForRun, md: fallbackTextForRun }); } catch (fallbackErrForRun) {}
      }
      // Before stream_end, which makes every tab rebuild the chat total from the saved messages.
      await saveUnsavedSideCostForRun();
      flushStreamTextForAgentRun(chatId);
      // A draft from a run the user stopped is not opened for them; Review macro under the reply
      // still opens it.
      emitForAgentRun('stream_end', chatId, (macroDraftMessageIdForRun && !runStateForRun.userStopRequested)
        ? { macroDraftMessageId: macroDraftMessageIdForRun }
        : null);
      reportRunFinishedForAgentRun({
        chatId: chatId,
        initiatorTabId: typeof runStateForRun.initiatorTabId === 'number' ? runStateForRun.initiatorTabId : null,
        stopReason: logStopReasonForRun || '',
        stopLimit: Number(logStopLimitForRun) || 0,
        timeoutMs: Number(timeoutMsForStopReasonForRun(logStopReasonForRun)) || 0,
        failed: logStatusForRun === 'error',
        errorText: failureTextForRun,
        awaitingUser: endedAwaitingUserForRun,
        guideStepTabId: guideStepTabIdForRun
      });
      clearTimeout(turnTotalTimeoutIdForRun);
      runsForAgentRun.delete(chatId);
    }
  }

  function cancelRunForAgentRun(chatIdForCancel) {
    var runForCancel = runsForAgentRun.get(Number(chatIdForCancel));
    if (runForCancel && runForCancel.controller) {
      runForCancel.userStopRequested = true;
      try { runForCancel.controller.abort(); } catch (eForCancel) {}
    }
  }

  chrome.runtime.onMessage.addListener(function (msgForAgentRun, senderForAgentRun, sendResponseForAgentRun) {
    if (!msgForAgentRun || !msgForAgentRun.action) return;
    if (msgForAgentRun.action === 'agentRunStart' && msgForAgentRun.params) {
      // Only the service worker's copy starts a run. The panel's chrome.runtime.sendMessage reaches
      // every extension page, this one included, and its copy has no targetTabId or initiatorTabId:
      // the worker adds them from sender.tab and sends its own copy. While this document stayed
      // open, the panel's copy arrived first, started the run with no start tab, and the duplicate
      // guard then dropped the worker's copy, so every run after the first had no tab note.
      if (senderForAgentRun && senderForAgentRun.tab) return;
      // Acknowledge so the service worker knows the offscreen listener is live and the run
      // was received. The SW retries agentRunStart until it gets this ack, covering the
      // window right after the offscreen document is created when scripts are still loading.
      sendChatForOffscreen(msgForAgentRun.params);
      try { sendResponseForAgentRun({ ok: true }); } catch (eAckForAgentRun) {}
      return false;
    }
    if (msgForAgentRun.action === 'offscreenCancelRequest') {
      cancelRunForAgentRun(msgForAgentRun.chatId);
      return false;
    }
    // The /compact command, relayed by the service worker. Only the worker's copy is answered; the
    // panel sends agentCompactNow, which this document does not handle.
    if (msgForAgentRun.action === 'agentCompactNowOffscreen') {
      if (senderForAgentRun && senderForAgentRun.tab) return;
      compactNowForAgentRun(msgForAgentRun.params).then(function (resultForCompactNow) {
        try { sendResponseForAgentRun(resultForCompactNow); } catch (eForCompactNow) {}
      });
      return true;
    }
  });

  nsForAgentRun.ready = true;
  nsForAgentRun.activeRunCount = function () { return runsForAgentRun.size; };
  nsForAgentRun.compactNow = compactNowForAgentRun;
  // Sets how long a tool round stays on screen before the next request. Tests only; the extension
  // never calls it. It changes a variable in this closure, so it holds even after a test replaces
  // globalThis.ABChatOffscreen with a stub.
  nsForAgentRun.setToolDisplayWaitForTest = function (msForWait) {
    if (typeof msForWait !== 'number' || !Number.isFinite(msForWait) || msForWait < 0) {
      throw new TypeError('setToolDisplayWaitForTest needs a number of milliseconds, 0 or more');
    }
    minToolDisplayMsForAgentRun = msForWait;
  };
  globalScopeForAgentRun.ABChatOffscreen = nsForAgentRun;
})();

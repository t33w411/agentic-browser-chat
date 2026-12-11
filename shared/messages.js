(function () {
  if (typeof window === "undefined") {
    return;
  }
  var runtimeIdForAbChatInit = "";
  try {
    runtimeIdForAbChatInit = (chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : "";
  } catch (errForAbChatInit) {
    runtimeIdForAbChatInit = "";
  }
  if (runtimeIdForAbChatInit) {
    // Bootstrap only. Re-injection generation ownership lives in content/preInit.js.
    if (!window.abchatListenerGeneration) {
      window.abchatListenerGeneration = 1;
    }
    window.abchatExtensionRuntimeId = runtimeIdForAbChatInit;
  }
})();

(function () {
  const globalScopeForMessages = globalThis;
  const existingNamespaceForMessages = globalScopeForMessages.ABChatShared || {};

  const actionsForMessages = {
    checkInjected: "checkInjected",
    checkReady: "checkReady",
    contentScriptReady: "contentScriptReady",
    ping: "ping",
    quickQuestionSelection: "quickQuestionSelection",
    toggleFloatingPanel: "toggleFloatingPanel",
    panelVisibilityChanged: "panelVisibilityChanged",
    panelVisibilityCommand: "panelVisibilityCommand",
    agentWebFetch: "agentWebFetch",
    captureVisibleTabScreenshot: "captureVisibleTabScreenshot",
    parseUploadedFile: "parseUploadedFile",
    parseAttachmentStructure: "parseAttachmentStructure",
    extractDocxImages: "extractDocxImages",
    // edit_document: apply edits to an attached DOCX in place, where its bytes already are.
    editDocx: "editDocx",
    // create_document (offscreen) asks the service worker to print a PDF with Chrome.
    printDocumentPdf: "printDocumentPdf",
    // view_file (offscreen) asks the service worker to load an HTML page made in this chat in a
    // blank background tab and draw it.
    snapshotHtmlPage: "snapshotHtmlPage",
    // Scanned-PDF transcription, run as a job in the offscreen document. The pages of a PDF
    // that yielded no extractable text are transcribed by an OCR or vision model, which takes
    // long enough that hosting it in the service worker gets the worker killed mid-flight.
    // SW → offscreen: start / cancel. offscreen → SW: progress and completion, which the SW
    // relays to the initiating tab as pdfOcrJobDeliver.
    pdfOcrJobRun: "pdfOcrJobRun",
    pdfOcrJobCancel: "pdfOcrJobCancel",
    pdfOcrJobEvent: "pdfOcrJobEvent",
    pdfOcrJobDeliver: "pdfOcrJobDeliver",
    addImageToChat: "addImageToChat",
    addSelectionToChat: "addSelectionToChat",
    saveSelectionToClips: "saveSelectionToClips",
    // Video and audio files. Their bytes live in the extension's private file storage, which a
    // content script cannot open, so the panel asks the worker and the worker uses extension pages.
    //   mediaAttachOpen:  panel → SW. Open the attach window for the sender's tab.
    //   mediaAttachDone:  attach window → SW. A file is stored; add its chip to that tab's panel.
    //   addMediaToChat:   SW → content. Add the chip for a stored media row.
    //   mediaOpenPlayer:  panel → SW. Open the player page for a media row.
    //   mediaDownload:    panel → SW. Open the player, which saves the file to Downloads.
    //   mediaModelList:   panel → SW. The speech-to-text, video or music models Settings offers.
    mediaAttachOpen: "mediaAttachOpen",
    mediaAttachDone: "mediaAttachDone",
    addMediaToChat: "addMediaToChat",
    mediaOpenPlayer: "mediaOpenPlayer",
    mediaDownload: "mediaDownload",
    mediaModelList: "mediaModelList",
    // Cross-tab live chat streaming relay.
    //   receiverDeliver: SW → content. Receivers process and render the stream
    //                    events the offscreen loop emits (see offscreenStreamBroadcast).
    streamReceiverDeliver: "streamReceiverDeliver",
    // Cancel routing: a tab requests cancel; the SW signals the offscreen loop
    // hosting the run to abort it.
    streamCancelRequest: "streamCancelRequest",
    // Catch-up: a receiver tab asks the SW for the current snapshot of a chat
    // that may be mid-stream on another tab. SW responds synchronously with
    // the cumulative text, tool steps + statuses, and retry notice.
    streamSnapshotRequest: "streamSnapshotRequest",
    // Background-mediated active-tab tracking. The SW maintains a single
    // "currently active tab" id that survives focus moving to another app
    // (window focus → WINDOW_ID_NONE is ignored).
    //   activeTabChanged:        SW → content. A trigger telling the tab to
    //                            re-pull its panel visibility decision.
    //   resolvePanelStateForTab: content → SW. Authoritative answer to "should
    //                            THIS tab show the panel?" = global isOpen AND
    //                            this tab is the active tab. The single source of
    //                            truth for panel visibility; content applies it.
    activeTabChanged: "activeTabChanged",
    resolvePanelStateForTab: "resolvePanelStateForTab",
    // Advanced automation (chrome.debugger / CDP) behavioral toggle. The
    // debugger permission is required at install (Chrome forbids it as
    // optional), so these gate use, not the permission. The enabled flag lives
    // in storage and syncs across tabs via storage.onChanged.
    //   cdpAutomationStatus:  content → SW, returns { enabled }.
    //   cdpAutomationEnable:  content → SW, opens the consent window.
    //   cdpAutomationDisable: content → SW, turns the feature off and detaches.
    cdpAutomationStatus: "cdpAutomationStatus",
    cdpAutomationEnable: "cdpAutomationEnable",
    cdpAutomationDisable: "cdpAutomationDisable",
    // Saving a page's images (page_download, a macro's Save images step) with the optional
    // downloads permission (background/downloadSaver.js). The switch's state reaches the panel
    // through the local key abchatDownloadsAllowed.
    //   downloadsPermission:  offscreen → SW, { ask }, returns { state }; ask may open the consent window.
    //   downloadsSave:        offscreen → SW, { files: [{ url, filename }] }, returns { ok, states }.
    //   downloadsSettingOn:   content → SW, opens the consent window.
    //   downloadsSettingOff:  content → SW, gives the permission back and remembers the no.
    //   downloadsAskForMacro: content → SW, opens the consent window unless the user has answered.
    downloadsPermission: "downloadsPermission",
    downloadsSave: "downloadsSave",
    downloadsSettingOn: "downloadsSettingOn",
    downloadsSettingOff: "downloadsSettingOff",
    downloadsAskForMacro: "downloadsAskForMacro",
    // Umbrella action for agent-driven CDP session ops, dispatched by op in the
    // service worker: acquire | release | detach | state | command.
    cdpAutomation: "cdpAutomation",
    // Offscreen-hosted agent run. The orchestration loop runs in the offscreen
    // document so an in-flight run survives a page reload (the content script
    // dies on navigation, the offscreen document does not).
    //   agentRunStart:           content → SW. SW ensures the offscreen doc and
    //                            forwards the run params; SW maps chatId → targetTabId.
    //   offscreenStreamBroadcast: offscreen → SW. The stream is sourced from the offscreen
    //                            doc (which has no sender.tab); SW fans out
    //                            streamReceiverDeliver to ALL tabs.
    //   agentRunFinished:        offscreen → SW. How a run ended. The SW shows a system
    //                            notification when the user was not looking at the chat.
    //   offscreenCancelRequest:  SW → offscreen. Aborts the run's controller.
    //   delegatePageTool:        offscreen → SW. SW relays a page-DOM-bound tool call
    //                            to the target tab's content script.
    //   runDelegatedPageTool:    SW → content. The content script runs the page-DOM
    //                            tool body against its live document and returns the result.
    //   cancelDelegatedPageTools: offscreen → SW → content. A run stopped while a page_act or
    //                            page_spreadsheet was running in the tab; the call stops
    //                            before its next click or keystroke.
    //   agentCompactNow:         content → SW. The /compact command. SW ensures the offscreen
    //                            doc, relays it, and answers { ok, reason } when it ends.
    //   agentCompactNowOffscreen: SW → offscreen. The relayed /compact; the offscreen doc
    //                            refuses a chat with a run and answers when the summary is saved.
    //   guideStepSet:            content → SW. A guided step went on this tab's page
    //                            (tools/pageGuide.js); the SW keeps it for the tab.
    //   guideStepTouch:          content → SW. The user clicked, submitted or pressed Enter in
    //                            the page while the step showed; onTarget when the click was on
    //                            the step's own control, after which a tab the page opens takes
    //                            the step; click { role, label } for a step with no control to
    //                            point at, kept on the record for the next document.
    //   guideStepClear:          content → SW. The user ended the step.
    //   guideStepTakePending:    content → SW. A new document asks for the step the one before
    //                            it left; the SW answers it once and forgets it.
    //   guideStepCheck:          content → SW. Before a click on the step's control answers the
    //                            chat: { moved } says the step went to a tab the click opened.
    guideStepSet: "guideStepSet",
    guideStepTouch: "guideStepTouch",
    guideStepClear: "guideStepClear",
    guideStepTakePending: "guideStepTakePending",
    guideStepCheck: "guideStepCheck",
    agentCompactNow: "agentCompactNow",
    agentCompactNowOffscreen: "agentCompactNowOffscreen",
    agentRunStart: "agentRunStart",
    offscreenStreamBroadcast: "offscreenStreamBroadcast",
    agentRunFinished: "agentRunFinished",
    offscreenCancelRequest: "offscreenCancelRequest",
    delegatePageTool: "delegatePageTool",
    runDelegatedPageTool: "runDelegatedPageTool",
    cancelDelegatedPageTools: "cancelDelegatedPageTools"
  };

  const messageTypesForMessages = {
    getSettings: "getSettings",
    saveSettings: "saveSettings",
    runAction: "runAction",
    getStorageEstimate: "getStorageEstimate"
  };

  const communicationForMessages = {
    protocolVersion: 1,
    statuses: {
      handled: "handled",
      notReady: "notReady",
      error: "error",
      unsupportedAction: "unsupportedAction",
      contextInvalid: "contextInvalid"
    },
    errorCodes: {
      noReceiver: "NO_RECEIVER",
      portClosed: "PORT_CLOSED",
      timeout: "REQUEST_TIMEOUT",
      csNotReady: "CS_NOT_READY",
      unknownAction: "UNKNOWN_ACTION",
      unsupportedUrl: "UNSUPPORTED_URL",
      toolDisabled: "TOOL_DISABLED",
      contextInvalidated: "CONTEXT_INVALIDATED",
      handlerException: "HANDLER_EXCEPTION",
      injectionFailed: "INJECTION_FAILED",
      invalidRequest: "INVALID_REQUEST"
    }
  };

  globalScopeForMessages.ABChatShared = {
    ...existingNamespaceForMessages,
    actions: actionsForMessages,
    messageTypes: messageTypesForMessages,
    communication: communicationForMessages
  };
})();

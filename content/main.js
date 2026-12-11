(function () {
  // Generate a unique nonce for this injection. A new random value is produced on
  // every script execution, so it reliably signals "a new injection is running".
  // chrome.runtime.id is NOT used as the injection marker — it is a stable extension
  // identifier that never changes between reloads, making it useless for distinguishing
  // separate injections.
  var injectionNonceForContentMain = Math.random().toString(36).slice(2);

  try {
    if (!chrome.runtime || !chrome.runtime.id) {
      return;
    }
  } catch (errForContentMain) {
    return;
  }

  // Migration-safe detection for "a previous injection already ran in this page":
  //   - abchatMainInitNonce (current marker)
  //   - abchatMainInitRuntimeId (legacy marker from prior builds)
  //   - data-abchat-content-main-initialized="1" on <html> (DOM marker)
  //   - ABChatContent.state presence (defensive fallback for older in-page state)
  //
  // Lessons learned:
  // - Re-init detection must be backward-compatible during rollout.
  // - A DOM marker helps detect prior injections even when global state is partially reset.
  var initialDocumentRootForContentMain =
    document && document.documentElement && document.documentElement.getAttribute
      ? document.documentElement
      : null;
  var hasDomInjectionMarkerForContentMain = Boolean(
    initialDocumentRootForContentMain &&
    initialDocumentRootForContentMain.getAttribute("data-abchat-content-main-initialized") === "1"
  );
  var hadPreviousInjectionForContentMain =
    hasDomInjectionMarkerForContentMain ||
    Boolean(window.abchatMainInitNonce) ||
    Boolean(window.abchatMainInitRuntimeId) ||
    Boolean(globalThis.ABChatContent && globalThis.ABChatContent.state);
  var isReInitForContentMain = hadPreviousInjectionForContentMain;
  window.abchatMainInitNonce = injectionNonceForContentMain;
  if (initialDocumentRootForContentMain && initialDocumentRootForContentMain.setAttribute) {
    initialDocumentRootForContentMain.setAttribute("data-abchat-content-main-initialized", "1");
  }
  // Clear legacy marker after migration-safe detection to keep one source of truth.
  window.abchatMainInitRuntimeId = "";

  // --- Extension-reload recovery (re-injection clean-up) ---
  //
  // When the extension reloads (developer reloads via chrome://extensions/, or an
  // update is installed), Chrome invalidates the runtime context of every content
  // script already running in open tabs. Without intervention the user would need
  // to manually refresh every tab before the extension works again.
  //
  // The service worker prevents this by re-running all content scripts into a tab:
  // straight after the reload for the tab in view, and when the user reaches it for
  // every other tab. This IIFE is therefore executed a second time in the same page,
  // so it must clean up after the previous run.
  //
  // After a genuine reload that second run is in a NEW isolated world. The DOM is
  // shared with the previous copy; globalThis is not. So the DOM steps below (the
  // highlight classes, removing the old panel host) do the work, while the steps that
  // go through globalThis.ABChatContent find nothing there and only apply when a
  // second injection lands in the same world. The previous copy cleans up its own
  // world by itself (content/staleCopyRelease.js).
  //
  // Four things happen in the re-init block below:
  //
  //   1. window.abchatListenerGeneration is incremented — by content/preInit.js, NOT here.
  //      preInit.js is the FIRST file in the injection list and increments the counter
  //      before any tool script executes. Every tool IIFE and this file capture this
  //      counter at load time as their own "capturedGeneration" variable. Every DOM
  //      listener (mousemove, click, contextmenu) and Chrome API listener (onMessage,
  //      storage.onChanged, visibilitychange) compare window.abchatListenerGeneration
  //      against that snapshot at call time. A mismatch means "I am from a stale
  //      injection" and the listener skips processing (and self-deregisters where
  //      possible).
  //      CRITICAL: the increment must happen in preInit.js (first file), not here
  //      (last file). If incremented here, tool scripts would have already captured
  //      the old value, causing every new handler to immediately fail its own stale
  //      check on first fire and self-deregister — breaking all features after reload.
  //
  //   2. Mode-enabled flags are reset to false.
  //      Re-injected tool scripts start in the OFF state regardless of what was
  //      active before the reload. The shared ABChatContent.state object persists across
  //      injections because it lives on globalThis, so it must be zeroed explicitly.
  //
  //   3. "Already-bound" guard flags are reset to false.
  //      Tools that register a persistent listener once (e.g. the contextmenu
  //      listeners in flattenedContent, contentSelector) guard
  //      against double-registration with a boolean on state. Those flags must be
  //      cleared here so each tool's ensureBinding() call registers a fresh listener
  //      under the new generation. Omitting any flag causes that feature to become
  //      silently unavailable after a reload because the new instance sees the flag
  //      still set and skips re-binding.
  //
  //   4. Visual highlight classes are stripped from the DOM.
  //      These are cosmetic markers that belong to the previous tool state. They
  //      would persist on the page as visible artefacts if not removed here.
  //
  // IMPORTANT — ping path must never toast on context invalidation:
  //   pingServiceWorkerForContentMain() is called from the visibilitychange listener
  //   as a silent background health check. It must NOT call isContextValidForContentMain()
  //   (which unconditionally shows a toast). The toast is reserved for
  //   dispatchActionForContentMain(), which runs only on explicit user actions.

  if (isReInitForContentMain) {
    // NOTE: window.abchatListenerGeneration was already incremented by content/preInit.js,
    // which runs FIRST in the injection list. preInit.js detects re-injection using
    // current + legacy markers that are present before this file runs. Do NOT increment
    // the generation here — tool scripts have already captured the new value.
    if (document && document.querySelectorAll) {
      document.querySelectorAll(
        ".abchat-content-selector-highlight"
      ).forEach(function (elForContentMain) {
        if (elForContentMain && elForContentMain.classList) {
          elForContentMain.classList.remove(
            "abchat-content-selector-highlight"
          );
          // The old copy's record of which elements had no class attribute went with it. An
          // attribute holding only the outline was almost always added by it.
          if (elForContentMain.classList.length === 0) {
            elForContentMain.removeAttribute("class");
          }
        }
      });
    }

    var oldStateForContentMain = globalThis.ABChatContent && globalThis.ABChatContent.state;
    if (oldStateForContentMain) {
      // (2) Reset mode flags so re-injected tools start in the OFF state.
      oldStateForContentMain.isContentSelectorEnabled = false;
      var documentRootForContentMain =
        document && document.documentElement && document.documentElement.setAttribute
          ? document.documentElement
          : null;
      if (documentRootForContentMain) {
        documentRootForContentMain.setAttribute("data-abchat-content-selector-active", "0");
      }
      // (3) Reset once-bound listener guards so each tool re-registers its persistent
      // listener under the new generation. Any flag omitted here will silently prevent
      // that tool's feature from working after a reload.
      oldStateForContentMain.contextMenuTrackingBoundForFlattenedContent = false;
      oldStateForContentMain.contextMenuTrackingBoundForContentSelector = false;
    }

    // (4) Tear down the floating panel so it reinitialises cleanly on next open.
    //
    // After re-injection every panel button click handler is a closure from the
    // previous (now-invalidated) extension context, so chrome.runtime calls inside
    // them silently fail. The __abchatPanelRuntimeInitialized guard prevents
    // panelRuntime.js from re-registering fresh handlers. Removing the shadow host
    // and clearing the guard here forces a full rebuild on the next panel open,
    // which is when all lib scripts are already loaded and the extension context is
    // valid again. This also eliminates the "rendering libraries failed to load"
    // error that surfaces when the gate check runs against a stale shadow DOM.
    globalThis.__abchatPanelRuntimeInitialized = false;
    var oldUiForContentMain = globalThis.ABChatContent && globalThis.ABChatContent.ui;
    if (oldUiForContentMain) {
      // Explicitly tear down the previous panel runtime before removing its DOM host.
      // This cancels pending timers and removes the storage listener so they cannot
      // fire against the stale shadow DOM after re-injection.
      // REGRESSION RISK: if you add a new long-lived resource in panelRuntime.js (timer,
      // storage listener, MutationObserver, etc.) you must also cancel it in
      // teardownForPanelRuntime, which the exported teardown() relays to.
      var oldPanelRuntimeForContentMain = oldUiForContentMain.panelRuntime;
      if (oldPanelRuntimeForContentMain && typeof oldPanelRuntimeForContentMain.teardown === 'function') {
        try { oldPanelRuntimeForContentMain.teardown(); } catch (e) {}
      }
      oldUiForContentMain.panelShadowRoot = null;
    }
    var oldPanelHostForContentMain = document && document.getElementById
      ? document.getElementById('abchat-panel-shadow-host')
      : null;
    if (oldPanelHostForContentMain && oldPanelHostForContentMain.parentNode) {
      oldPanelHostForContentMain.parentNode.removeChild(oldPanelHostForContentMain);
    }
  }

  const globalScopeForContentMain = globalThis;
  const contentNamespaceForContentMain = globalScopeForContentMain.ABChatContent || {};
  const sharedNamespaceForContentMain = globalScopeForContentMain.ABChatShared || {};
  const actionsForContentMain = sharedNamespaceForContentMain.actions || {};
  const communicationForContentMain = sharedNamespaceForContentMain.communication || {};
  const statusesForContentMain = communicationForContentMain.statuses || {};
  const errorCodesForContentMain = communicationForContentMain.errorCodes || {};
  const protocolVersionForContentMain = communicationForContentMain.protocolVersion || 1;
  const storageManagerForContentMain = sharedNamespaceForContentMain.storageManager;
  const domUtilsForContentMain =
    contentNamespaceForContentMain.utils && contentNamespaceForContentMain.utils.dom
      ? contentNamespaceForContentMain.utils.dom
      : null;
  const cachedResponsesForContentMain = new Map();
  const responseCacheTtlMsForContentMain = 8000;

  contentNamespaceForContentMain.state = contentNamespaceForContentMain.state || {};
  contentNamespaceForContentMain.state.runtimeSettings = contentNamespaceForContentMain.state.runtimeSettings || {};
  contentNamespaceForContentMain.state.isReady = false;
  contentNamespaceForContentMain.state.contextInvalidatedForContentMain = false;
  contentNamespaceForContentMain.actionHandlers = contentNamespaceForContentMain.actionHandlers || {};

  const toastForContentMain =
    contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.toast
      ? contentNamespaceForContentMain.ui.toast
      : null;

  function hasRuntimeContextForContentMain() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (errForContentMain) {
      return false;
    }
  }

  function isContextValidForContentMain() {
    if (contentNamespaceForContentMain.state.contextInvalidatedForContentMain) {
      return false;
    }
    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        throw new Error("no id");
      }
    } catch (errForContentMain) {
      contentNamespaceForContentMain.state.contextInvalidatedForContentMain = true;
      if (toastForContentMain) {
        toastForContentMain.show("Extension was updated or reloaded. Please refresh this page.", { durationMs: 3400 });
      }
      return false;
    }
    return true;
  }

  async function refreshRuntimeSettingsForContentMain() {
    if (!storageManagerForContentMain) {
      return;
    }

    const globalSettingsForContentMain = await storageManagerForContentMain.getSettings();
    contentNamespaceForContentMain.state.runtimeSettings = globalSettingsForContentMain || {};
  }

  function dispatchActionForContentMain(actionNameForContentMain, actionPayloadForContentMain) {
    if (!actionNameForContentMain) {
      return {
        ok: false,
        status: statusesForContentMain.error || "error",
        errorCode: errorCodesForContentMain.invalidRequest || "INVALID_REQUEST",
        errorMessage: "Missing action name.",
        retryable: false
      };
    }
    if (!isContextValidForContentMain()) {
      return {
        ok: false,
        status: statusesForContentMain.contextInvalid || "contextInvalid",
        errorCode: errorCodesForContentMain.contextInvalidated || "CONTEXT_INVALIDATED",
        errorMessage: "Extension context is invalid. Refresh page and retry.",
        retryable: false
      };
    }
    const handlerForContentMain = contentNamespaceForContentMain.actionHandlers[actionNameForContentMain];
    if (typeof handlerForContentMain !== "function") {
      return {
        ok: false,
        status: statusesForContentMain.unsupportedAction || "unsupportedAction",
        errorCode: errorCodesForContentMain.unknownAction || "UNKNOWN_ACTION",
        errorMessage: "No action handler is registered.",
        retryable: false
      };
    }
    try {
      handlerForContentMain(actionPayloadForContentMain || {});
      return {
        ok: true,
        status: statusesForContentMain.handled || "handled",
        errorCode: "",
        errorMessage: "",
        retryable: false
      };
    } catch (errorForContentMain) {
      return {
        ok: false,
        status: statusesForContentMain.error || "error",
        errorCode: errorCodesForContentMain.handlerException || "HANDLER_EXCEPTION",
        errorMessage:
          errorForContentMain && errorForContentMain.message
            ? errorForContentMain.message
            : "Action handler failed.",
        retryable: false
      };
    }
  }

  function pruneCachedResponsesForContentMain() {
    const nowForContentMain = Date.now();
    cachedResponsesForContentMain.forEach((entryForContentMain, keyForContentMain) => {
      if (!entryForContentMain || nowForContentMain - entryForContentMain.createdAtMs > responseCacheTtlMsForContentMain) {
        cachedResponsesForContentMain.delete(keyForContentMain);
      }
    });
  }

  function getCachedResponseForContentMain(requestIdForContentMain) {
    if (!requestIdForContentMain) {
      return null;
    }
    pruneCachedResponsesForContentMain();
    const cachedEntryForContentMain = cachedResponsesForContentMain.get(requestIdForContentMain);
    return cachedEntryForContentMain ? cachedEntryForContentMain.response : null;
  }

  function cacheResponseForContentMain(requestIdForContentMain, responseForContentMain) {
    if (!requestIdForContentMain || !responseForContentMain) {
      return;
    }
    pruneCachedResponsesForContentMain();
    cachedResponsesForContentMain.set(requestIdForContentMain, {
      createdAtMs: Date.now(),
      response: responseForContentMain
    });
  }

  function buildActionResponseForContentMain(requestIdForContentMain, dispatchResultForContentMain) {
    return {
      protocolVersion: protocolVersionForContentMain,
      requestId: requestIdForContentMain || "",
      ok: Boolean(dispatchResultForContentMain && dispatchResultForContentMain.ok),
      status:
        dispatchResultForContentMain && dispatchResultForContentMain.status
          ? dispatchResultForContentMain.status
          : (statusesForContentMain.error || "error"),
      errorCode:
        dispatchResultForContentMain && dispatchResultForContentMain.errorCode
          ? dispatchResultForContentMain.errorCode
          : "",
      errorMessage:
        dispatchResultForContentMain && dispatchResultForContentMain.errorMessage
          ? dispatchResultForContentMain.errorMessage
          : "",
      retryable: Boolean(dispatchResultForContentMain && dispatchResultForContentMain.retryable),
      handledAtMs: Date.now()
    };
  }

  function checkReadinessForContentMain() {
    const hasClipboardUtilsForContentMain =
      contentNamespaceForContentMain.utils &&
      contentNamespaceForContentMain.utils.clipboard &&
      typeof contentNamespaceForContentMain.utils.clipboard.copyText === "function";
    const hasDomUtilsForContentMain =
      contentNamespaceForContentMain.utils &&
      contentNamespaceForContentMain.utils.dom &&
      typeof contentNamespaceForContentMain.registerActionHandler === "function";
    const hasToastForContentMain =
      contentNamespaceForContentMain.ui &&
      contentNamespaceForContentMain.ui.toast &&
      typeof contentNamespaceForContentMain.ui.toast.show === "function";

    return hasClipboardUtilsForContentMain && hasDomUtilsForContentMain && hasToastForContentMain;
  }

  function signalReadyToServiceWorkerForContentMain() {
    if (contentNamespaceForContentMain.state.isReady) {
      return;
    }

    if (!checkReadinessForContentMain()) {
      return;
    }

    if (!isContextValidForContentMain()) {
      return;
    }

    contentNamespaceForContentMain.state.isReady = true;

    chrome.runtime.sendMessage(
      { action: actionsForContentMain.contentScriptReady || "contentScriptReady" },
      () => {
        if (chrome.runtime.lastError) {
          // Service worker might not be ready yet, ignore
        }
      }
    );
  }

  function pingServiceWorkerForContentMain() {
    if (!contentNamespaceForContentMain.state.isReady) {
      return;
    }

    if (contentNamespaceForContentMain.state.contextInvalidatedForContentMain) {
      return;
    }

    try {
      if (!chrome.runtime || !chrome.runtime.id) {
        contentNamespaceForContentMain.state.contextInvalidatedForContentMain = true;
        return;
      }
    } catch (errForContentMain) {
      contentNamespaceForContentMain.state.contextInvalidatedForContentMain = true;
      return;
    }

    chrome.runtime.sendMessage({ action: actionsForContentMain.ping || "ping" }, () => {
      if (chrome.runtime.lastError) {
        // Service worker might not be ready yet, ignore
      }
    });
  }

  // Feature flag: must match the value in background/service-worker.js.
  var USE_STORAGE_BROADCAST_FOR_DB_SYNC = true;
  var DB_CHANGE_SIGNAL_KEY_PREFIX_FOR_CONTENT_MAIN = 'abchat_db_sig_';

  // Capture the generation at injection time. All listeners below compare
  // window.abchatListenerGeneration at call time; a mismatch means a newer injection
  // has run and this instance is stale — listeners return/skip without processing.
  var capturedGenerationForContentMain = window.abchatListenerGeneration || 0;

  // Panel-independent screenshot capture, used when the offscreen loop delegates
  // __capture_screenshot__ to a tab whose panel runtime is not initialized (the panel was
  // never opened here, common right after a navigation). The routine itself is shared with
  // the panel's own screenshot attachment path: when the panel is mounted/visible its host
  // is hidden for the capture and restored after; when it is not visible there is nothing
  // to hide and the page is captured as-is.
  function captureScreenshotForDelegationForContentMain() {
    var captureNsForCapture = contentNamespaceForContentMain.screenshotCapture;
    if (!captureNsForCapture || typeof captureNsForCapture.captureWithoutPanelUi !== 'function') {
      return Promise.resolve({ ok: false, error: 'Screenshot capture is unavailable in this tab.' });
    }
    return captureNsForCapture.captureWithoutPanelUi();
  }

  // Runs and stops the delegated DOM page tools (content/pageToolRunner.js, shared with the iframe
  // copies of the page tools in content/frameMain.js). It keeps the list of running calls a stop
  // aborts. Read per call, like every other module this file reaches.
  function pageToolRunnerForContentMain() {
    var runnerForContentMain = contentNamespaceForContentMain.pageToolRunner;
    return runnerForContentMain && typeof runnerForContentMain.runDomTool === 'function' ? runnerForContentMain : null;
  }

  chrome.runtime.onMessage.addListener((messageForContentMain, senderForContentMain, sendResponseForContentMain) => {
    // Stale-generation guard. Without this, every re-injection stacks a new onMessage
    // listener. Since cachedResponsesForContentMain is IIFE-local (not shared across
    // injections), each stale listener would independently dispatch the same action,
    // causing tools to toggle on then immediately off (or execute N times after N reloads).
    if ((window.abchatListenerGeneration || 0) !== capturedGenerationForContentMain) {
      return false;
    }

    if (!messageForContentMain || !messageForContentMain.action) {
      return false;
    }

    if (messageForContentMain.action === (actionsForContentMain.checkInjected || "checkInjected")) {
      var hasRuntimeContextForInjectedCheck = hasRuntimeContextForContentMain();
      sendResponseForContentMain({
        injected: hasRuntimeContextForInjectedCheck,
        contextValid: hasRuntimeContextForInjectedCheck,
        protocolVersion: protocolVersionForContentMain,
        ok: hasRuntimeContextForInjectedCheck,
        status: hasRuntimeContextForInjectedCheck
          ? (statusesForContentMain.handled || "handled")
          : (statusesForContentMain.notReady || "notReady"),
        errorCode: hasRuntimeContextForInjectedCheck ? "" : (errorCodesForContentMain.csNotReady || "CS_NOT_READY"),
        errorMessage: hasRuntimeContextForInjectedCheck ? "" : "Content runtime context is not available.",
        retryable: !hasRuntimeContextForInjectedCheck
      });
      return true;
    }

    if (messageForContentMain.action === (actionsForContentMain.checkReady || "checkReady")) {
      const hasRuntimeContextForReadyCheck = hasRuntimeContextForContentMain();
      const isReadyForContentMain = hasRuntimeContextForReadyCheck && checkReadinessForContentMain();
      if (isReadyForContentMain && !contentNamespaceForContentMain.state.isReady) {
        contentNamespaceForContentMain.state.isReady = true;
      }
      sendResponseForContentMain({
        ready: isReadyForContentMain,
        protocolVersion: protocolVersionForContentMain,
        ok: isReadyForContentMain,
        status: isReadyForContentMain ? (statusesForContentMain.handled || "handled") : (statusesForContentMain.notReady || "notReady"),
        errorCode: isReadyForContentMain ? "" : (errorCodesForContentMain.csNotReady || "CS_NOT_READY"),
        errorMessage: isReadyForContentMain
          ? ""
          : (hasRuntimeContextForReadyCheck
            ? "Content script dependencies are not ready."
            : "Content runtime context is not available."),
        retryable: !isReadyForContentMain
      });
      return true;
    }

    if (messageForContentMain.action === (actionsForContentMain.pdfOcrJobDeliver || "pdfOcrJobDeliver")) {
      var panelRuntimeNsForPdfOcr = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeNsForPdfOcr && typeof panelRuntimeNsForPdfOcr.handlePdfOcrJobEvent === 'function') {
        panelRuntimeNsForPdfOcr.handlePdfOcrJobEvent(
          messageForContentMain.jobId,
          messageForContentMain.event,
          messageForContentMain.payload
        );
      }
      return false;
    }

    if (messageForContentMain.action === (actionsForContentMain.streamReceiverDeliver || "streamReceiverDeliver")) {
      var panelRuntimeNsForStreamReceive = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeNsForStreamReceive && typeof panelRuntimeNsForStreamReceive.handleRemoteStreamEvent === 'function') {
        panelRuntimeNsForStreamReceive.handleRemoteStreamEvent(
          messageForContentMain.event,
          messageForContentMain.chatId,
          messageForContentMain.payload,
          { fromThisTab: messageForContentMain.fromThisTab === true }
        );
      }
      return false;
    }

    // The agent switched/created this tab and foregrounded it; show the ongoing run here so the
    // user sees what the agent is doing on this tab instead of a blank/new-chat panel. Responds
    // once the panel is confirmed showing that chat (forceOpen opens it even if it was closed),
    // so the switch_tab / create_tab tool can gate the next action on the run being visible.
    if (messageForContentMain.action === "abchatFollowRunInPanel") {
      var panelRuntimeNsForFollowRun = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeNsForFollowRun && typeof panelRuntimeNsForFollowRun.followRun === 'function') {
        panelRuntimeNsForFollowRun.followRun(
          messageForContentMain.chatId,
          { forceOpen: messageForContentMain.forceOpen === true },
          function (showingForFollow) { sendResponseForContentMain({ ok: true, showing: !!showingForFollow }); }
        );
        return true;
      }
      sendResponseForContentMain({ ok: false, showing: false });
      return false;
    }

    // A task reminder's notification was clicked. Open the panel first, which starts the runtime in
    // a tab that never showed it, then hand it the task; the relay holds the id until it is ready.
    if (messageForContentMain.action === "abchatOpenTaskInPanel") {
      var panelUiForOpenTask = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
      if (panelUiForOpenTask) {
        try {
          if (typeof panelUiForOpenTask.ensureReady === 'function') panelUiForOpenTask.ensureReady();
          if (typeof panelUiForOpenTask.setVisible === 'function') panelUiForOpenTask.setVisible(true);
        } catch (errForOpenTask) { /* the relay below still tries */ }
      }
      var panelRuntimeNsForOpenTask = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeNsForOpenTask && typeof panelRuntimeNsForOpenTask.openTask === 'function') {
        panelRuntimeNsForOpenTask.openTask(messageForContentMain.taskId);
      }
      return false;
    }

    // The agent loop stopped a run that has a page_act, page_spreadsheet or expanding page_read
    // running here. Only the worker forwards this, and it matches on the run, so a stop never reaches
    // another run's call.
    if (messageForContentMain.action === (actionsForContentMain.cancelDelegatedPageTools || 'cancelDelegatedPageTools')) {
      var runnerForCancel = pageToolRunnerForContentMain();
      var cancelledCountForContentMain = runnerForCancel ? runnerForCancel.cancel(messageForContentMain) : 0;
      sendResponseForContentMain({ ok: true, cancelled: cancelledCountForContentMain });
      return false;
    }

    // Page-DOM-bound tool delegated by the offscreen-hosted agent loop (which cannot
    // touch the page). Runs against this tab's live document and responds with the tool
    // result. The read-only page tools (page_observe, page_read) go straight to the tool
    // executor, which is available as soon as the content scripts load — they do NOT require
    // the panel to be mounted (after a navigation the panel may not be open yet). Only screenshot capture
    // needs the panel (to hide it during capture). Async: keep the channel open (return true).
    // A macro run's progress, for this tab's run card (offscreen/macroRun.js, through the worker).
    if (messageForContentMain.action === "macroRunUpdate") {
      var panelRuntimeForMacroUpdate = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeForMacroUpdate && typeof panelRuntimeForMacroUpdate.handleMacroRunUpdate === "function") {
        panelRuntimeForMacroUpdate.handleMacroRunUpdate(messageForContentMain.update || null);
      }
      return false;
    }

    if (messageForContentMain.action === (actionsForContentMain.runDelegatedPageTool || "runDelegatedPageTool")) {
      var delegatedToolForContentMain = messageForContentMain.tool;
      var delegatedArgsForContentMain = messageForContentMain.args || {};
      // page_view's collector (tools/pageView.js): finds and numbers the page's images and videos
      // and takes the screen capture they are cut from. The tool itself runs in the offscreen
      // document, which draws the pictures. It hides the panel for the capture on its own, so it
      // needs no mounted panel either.
      if (delegatedToolForContentMain === '__page_view_collect__') {
        var pageViewNsForDelegate = contentNamespaceForContentMain.pageView;
        if (!pageViewNsForDelegate || typeof pageViewNsForDelegate.collect !== 'function') {
          sendResponseForContentMain({ ok: false, error: 'page_view is not available in this tab yet. The page may still be loading.' });
          return true;
        }
        Promise.resolve(pageViewNsForDelegate.collect(delegatedArgsForContentMain))
          .then(function (resultForPageView) { sendResponseForContentMain(resultForPageView); })
          .catch(function (errForPageView) {
            sendResponseForContentMain({ ok: false, error: (errForPageView && errForPageView.message) || 'page_view could not read the page.' });
          });
        return true;
      }
      // The video tool's page_look and page_seek (tools/pageVideo.js): reads frames from the
      // page's <video> or moves it. It needs no mounted panel.
      if (delegatedToolForContentMain === '__page_video__') {
        var pageVideoNsForDelegate = contentNamespaceForContentMain.pageVideo;
        if (!pageVideoNsForDelegate || typeof pageVideoNsForDelegate.run !== 'function') {
          sendResponseForContentMain({ ok: false, error: 'The page video tool is not available in this tab yet. The page may still be loading.' });
          return true;
        }
        Promise.resolve(pageVideoNsForDelegate.run(delegatedArgsForContentMain))
          .then(function (resultForPageVideo) { sendResponseForContentMain(resultForPageVideo); })
          .catch(function (errForPageVideo) {
            sendResponseForContentMain({ ok: false, error: (errForPageVideo && errForPageVideo.message) || 'The video on the page could not be read.' });
          });
        return true;
      }
      // page_download's collector, and a macro's Save images step's (tools/pageView.js): the images
      // to save and their addresses. The offscreen document downloads and saves them. It reads the
      // page only, so it needs no mounted panel.
      if (delegatedToolForContentMain === '__page_download_collect__') {
        var pageViewNsForDownload = contentNamespaceForContentMain.pageView;
        if (!pageViewNsForDownload || typeof pageViewNsForDownload.collectForDownload !== 'function') {
          sendResponseForContentMain({ ok: false, error: 'page_download is not available in this tab yet. The page may still be loading.' });
          return true;
        }
        Promise.resolve(pageViewNsForDownload.collectForDownload(delegatedArgsForContentMain))
          .then(function (resultForDownload) { sendResponseForContentMain(resultForDownload); })
          .catch(function (errForDownload) {
            sendResponseForContentMain({ ok: false, error: (errForDownload && errForDownload.message) || 'page_download could not read the page.' });
          });
        return true;
      }
      // A page_act or page_observe look: the screen and the box of each ref the result listed. The
      // agent loop asks for it after the tool's result and draws the boxes itself. It hides the
      // panel for the capture on its own, so it needs no mounted panel.
      if (delegatedToolForContentMain === '__page_look__') {
        var agentNsForLook = (typeof globalThis !== 'undefined' ? globalThis : self).ABChatAgent || {};
        if (typeof agentNsForLook.capturePageLook !== 'function') {
          sendResponseForContentMain({ ok: false, error: 'The look is not available in this tab yet. The page may still be loading.' });
          return true;
        }
        Promise.resolve(agentNsForLook.capturePageLook(delegatedArgsForContentMain))
          .then(function (resultForLook) { sendResponseForContentMain(resultForLook); })
          .catch(function (errForLook) {
            sendResponseForContentMain({ ok: false, error: (errForLook && errForLook.message) || 'The screen could not be captured.' });
          });
        return true;
      }
      // page_* tools from the agent loop, and a macro run's find and wait steps.
      if (/^page_/.test(String(delegatedToolForContentMain || '')) || /^__macro_/.test(String(delegatedToolForContentMain || ''))) {
        var runnerForDelegate = pageToolRunnerForContentMain();
        if (!runnerForDelegate || !runnerForDelegate.isDomTool(delegatedToolForContentMain)) {
          sendResponseForContentMain({ ok: false, error: 'The page tool executor is not available in this tab yet. The page may still be loading.' });
          return true;
        }
        runnerForDelegate.runDomTool(messageForContentMain)
          .then(function (resultForDelegate) { sendResponseForContentMain(resultForDelegate); });
        return true;
      }
      // __capture_screenshot__: prefer the panel runtime's capture (it has proper
      // hide-and-confirm logic) when the panel is mounted/initialized. If the panel was
      // never opened in this tab (common right after a navigation), the runtime isn't
      // initialized, so fall back to a direct capture. The panel is not visible in that
      // case, so there is nothing to hide and no DOM is touched.
      var panelRuntimeNsForDelegate = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
      if (panelRuntimeNsForDelegate && typeof panelRuntimeNsForDelegate.runDelegatedPageTool === 'function' &&
          typeof panelRuntimeNsForDelegate.isRuntimeReady === 'function' && panelRuntimeNsForDelegate.isRuntimeReady()) {
        Promise.resolve(panelRuntimeNsForDelegate.runDelegatedPageTool(delegatedToolForContentMain, delegatedArgsForContentMain))
          .then(function (resultForDelegate) { sendResponseForContentMain(resultForDelegate); })
          .catch(function (errForDelegate) {
            sendResponseForContentMain({ ok: false, error: (errForDelegate && errForDelegate.message) || 'Delegated page tool failed.' });
          });
        return true;
      }
      captureScreenshotForDelegationForContentMain()
        .then(function (resultForCaptureDelegate) { sendResponseForContentMain(resultForCaptureDelegate); })
        .catch(function (errForCaptureDelegate) {
          sendResponseForContentMain({ ok: false, error: (errForCaptureDelegate && errForCaptureDelegate.message) || 'Screenshot capture failed.' });
        });
      return true;
    }

    if (messageForContentMain.action === (actionsForContentMain.panelVisibilityCommand || "panelVisibilityCommand")) {
      var requestedVisibleForPanelCommand = Boolean(messageForContentMain.isOpen);
      var panelStateSyncNsForPanelCommand =
        contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelStateSync;
      if (panelStateSyncNsForPanelCommand && typeof panelStateSyncNsForPanelCommand.applyVisibilityCommand === 'function') {
        panelStateSyncNsForPanelCommand.applyVisibilityCommand(requestedVisibleForPanelCommand);
      } else if (panelStateSyncNsForPanelCommand && typeof panelStateSyncNsForPanelCommand.applyState === 'function') {
        panelStateSyncNsForPanelCommand.applyState({ isOpen: requestedVisibleForPanelCommand }, new Set(['isOpen']));
      } else {
        var panelUiForPanelCommand = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
        if (panelUiForPanelCommand) {
          // A close targets the panel proper. With only the Quick Question
          // overlay up the panel is already closed, so honouring the close
          // here would hide the overlay instead of a panel.
          var isPanelOpenForPanelCommand =
            typeof panelUiForPanelCommand.isPanelOpen === 'function'
              ? Boolean(panelUiForPanelCommand.isPanelOpen())
              : true;
          if (requestedVisibleForPanelCommand || isPanelOpenForPanelCommand) {
            if (requestedVisibleForPanelCommand && typeof panelUiForPanelCommand.ensureReady === 'function') {
              panelUiForPanelCommand.ensureReady();
            }
            if (typeof panelUiForPanelCommand.setVisible === 'function') {
              panelUiForPanelCommand.setVisible(requestedVisibleForPanelCommand);
            }
          }
        }
      }
      return false;
    }

    if (messageForContentMain.action === 'dbDataChanged') {
      var storeNameForDbChanged = typeof messageForContentMain.store === 'string' ? messageForContentMain.store : '';
      if (storeNameForDbChanged) {
        var panelRuntimeNsForDbChanged = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
        if (panelRuntimeNsForDbChanged && typeof panelRuntimeNsForDbChanged.refreshStore === 'function') {
          panelRuntimeNsForDbChanged.refreshStore(storeNameForDbChanged);
        }
      }
      return false;
    }

    const requestIdForContentMain =
      typeof messageForContentMain.requestId === "string" ? messageForContentMain.requestId : "";
    if (requestIdForContentMain) {
      const cachedResponseForContentMain = getCachedResponseForContentMain(requestIdForContentMain);
      if (cachedResponseForContentMain) {
        sendResponseForContentMain(cachedResponseForContentMain);
        return true;
      }
    }

    const dispatchResultForContentMain = dispatchActionForContentMain(messageForContentMain.action, messageForContentMain);
    const actionResponseForContentMain = buildActionResponseForContentMain(
      requestIdForContentMain,
      dispatchResultForContentMain
    );
    if (requestIdForContentMain) {
      cacheResponseForContentMain(requestIdForContentMain, actionResponseForContentMain);
    }
    sendResponseForContentMain(actionResponseForContentMain);
    return true;
  });

  if (chrome.storage && chrome.storage.onChanged) {
    var storageChangedHandlerForContentMain = function storageChangedHandlerForContentMain(changesForContentMain, areaNameForContentMain) {
      if ((window.abchatListenerGeneration || 0) !== capturedGenerationForContentMain) {
        chrome.storage.onChanged.removeListener(storageChangedHandlerForContentMain);
        return;
      }
      if (areaNameForContentMain === "sync") {
        if (changesForContentMain.abchatSettings) {
          refreshRuntimeSettingsForContentMain();
        }
        return;
      }
      if (areaNameForContentMain === "local" && USE_STORAGE_BROADCAST_FOR_DB_SYNC) {
        var panelRuntimeNsForStorageSync = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
        if (panelRuntimeNsForStorageSync && typeof panelRuntimeNsForStorageSync.refreshStore === 'function') {
          var repoForStorageSync =
            (globalScopeForContentMain.ABChatShared && globalScopeForContentMain.ABChatShared.panelDataRepo) || null;
          var localSourceIdForStorageSync = repoForStorageSync && typeof repoForStorageSync.getSourceId === 'function'
            ? (repoForStorageSync.getSourceId() || '')
            : '';
          Object.keys(changesForContentMain).forEach(function (keyForStorageSync) {
            if (keyForStorageSync.indexOf(DB_CHANGE_SIGNAL_KEY_PREFIX_FOR_CONTENT_MAIN) !== 0) return;
            var storeForStorageSync = keyForStorageSync.slice(DB_CHANGE_SIGNAL_KEY_PREFIX_FOR_CONTENT_MAIN.length);
            if (!storeForStorageSync) return;
            // Self-echo skip: storage.onChanged fires on the writing tab too.
            // The SW now stamps an originator sourceId into the signal record;
            // if it matches this tab's, we already refreshed in-process and
            // can ignore the storage echo.
            // Tolerate legacy primitive values (pre-sourceId records).
            var changeEntryForStorageSync = changesForContentMain[keyForStorageSync];
            var newValueForStorageSync = changeEntryForStorageSync ? changeEntryForStorageSync.newValue : null;
            var incomingSourceIdForStorageSync = '';
            var opsForStorageSync = null;
            if (newValueForStorageSync && typeof newValueForStorageSync === 'object') {
              incomingSourceIdForStorageSync = typeof newValueForStorageSync.sourceId === 'string'
                ? newValueForStorageSync.sourceId
                : '';
              // Pass through the record-level ops payload when present. An
              // empty array (or missing array) signals "no per-id info; do a
              // full refresh", which is the same semantic as the manual sync
              // button. Anything containing a 'bulk' marker also forces full
              // refresh on the panelRuntime side.
              if (Array.isArray(newValueForStorageSync.ops)) {
                opsForStorageSync = newValueForStorageSync.ops;
              }
            }
            if (incomingSourceIdForStorageSync && localSourceIdForStorageSync &&
                incomingSourceIdForStorageSync === localSourceIdForStorageSync) {
              return;
            }
            panelRuntimeNsForStorageSync.refreshStore(storeForStorageSync, opsForStorageSync);
          });
        }
      }
    };
    chrome.storage.onChanged.addListener(storageChangedHandlerForContentMain);
  }

  if (document && typeof document.addEventListener === "function") {
    // Generation guard: only the current injection should ping the service worker.
    // This is a silent background health check — pingServiceWorkerForContentMain()
    // intentionally does NOT call isContextValidForContentMain() here, so no toast
    // is shown when the user switches back to a tab after a reload.
    document.addEventListener("visibilitychange", () => {
      if ((window.abchatListenerGeneration || 0) !== capturedGenerationForContentMain) {
        return;
      }
      if (document.visibilityState === "visible") {
        pingServiceWorkerForContentMain();
        var panelRuntimeNsForVisibility = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
        if (panelRuntimeNsForVisibility && typeof panelRuntimeNsForVisibility.refreshStore === 'function') {
          panelRuntimeNsForVisibility.refreshStore('chats');
          panelRuntimeNsForVisibility.refreshStore('notes');
          panelRuntimeNsForVisibility.refreshStore('tasks');
          panelRuntimeNsForVisibility.refreshStore('questions');
        }
      }
    });
  }

  if (typeof contentNamespaceForContentMain.registerActionHandler === 'function') {
    contentNamespaceForContentMain.registerActionHandler(
      actionsForContentMain.addImageToChat || 'addImageToChat',
      function handleAddImageToChatForContentMain(payloadForContentMain) {
        var innerPayloadForContentMain = payloadForContentMain && payloadForContentMain.payload
          ? payloadForContentMain.payload
          : (payloadForContentMain || {});
        var srcUrlForContentMain = typeof innerPayloadForContentMain.srcUrl === 'string'
          ? innerPayloadForContentMain.srcUrl
          : '';

        var floatingPanelNsForAddImage = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.floatingPanel;
        if (floatingPanelNsForAddImage && typeof floatingPanelNsForAddImage.open === 'function') {
          floatingPanelNsForAddImage.open();
        }

        // Defer chip-adding until the panel is actually visible so that
        // panelRuntime.initialize() has had a chance to set the _exposed relay.
        var panelUiNsForAddImage = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
        if (!panelUiNsForAddImage || typeof panelUiNsForAddImage.whenVisible !== 'function') return;
        panelUiNsForAddImage.whenVisible(function () {
          var panelRuntimeNsForAddImage = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
          if (panelRuntimeNsForAddImage && typeof panelRuntimeNsForAddImage.addImageChipFromContextMenu === 'function') {
            panelRuntimeNsForAddImage.addImageChipFromContextMenu(srcUrlForContentMain);
          }
        });
      }
    );

    // A video or audio file the attach window stored for this tab (background/mediaStore.js).
    contentNamespaceForContentMain.registerActionHandler(
      actionsForContentMain.addMediaToChat || 'addMediaToChat',
      function handleAddMediaToChatForContentMain(payloadForContentMain) {
        var innerPayloadForAddMedia = payloadForContentMain && payloadForContentMain.payload
          ? payloadForContentMain.payload
          : (payloadForContentMain || {});
        var chipForAddMedia = innerPayloadForAddMedia.chip && typeof innerPayloadForAddMedia.chip === 'object'
          ? innerPayloadForAddMedia.chip
          : null;
        if (!chipForAddMedia) return;
        var floatingPanelNsForAddMedia = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.floatingPanel;
        if (floatingPanelNsForAddMedia && typeof floatingPanelNsForAddMedia.open === 'function') {
          floatingPanelNsForAddMedia.open();
        }
        var panelUiNsForAddMedia = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
        if (!panelUiNsForAddMedia || typeof panelUiNsForAddMedia.whenVisible !== 'function') return;
        panelUiNsForAddMedia.whenVisible(function () {
          var panelRuntimeNsForAddMedia = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
          if (panelRuntimeNsForAddMedia && typeof panelRuntimeNsForAddMedia.addMediaChip === 'function') {
            panelRuntimeNsForAddMedia.addMediaChip(chipForAddMedia);
          }
        });
      }
    );

    contentNamespaceForContentMain.registerActionHandler(
      actionsForContentMain.saveSelectionToClips || 'saveSelectionToClips',
      function handleSaveSelectionToClipsForContentMain(payloadForContentMain) {
        var innerPayloadForSaveClip = payloadForContentMain && payloadForContentMain.payload
          ? payloadForContentMain.payload
          : (payloadForContentMain || {});
        var textForSaveClip = typeof innerPayloadForSaveClip.selectedText === 'string'
          ? innerPayloadForSaveClip.selectedText
          : '';
        if (!textForSaveClip) return;

        // Saving does not need the panel visible, but it does need the runtime initialised,
        // since the clip write goes through it. Open the panel only when the relay is missing.
        var panelRuntimeNsForSaveClip = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
        if (panelRuntimeNsForSaveClip && typeof panelRuntimeNsForSaveClip.saveTextClip === 'function') {
          panelRuntimeNsForSaveClip.saveTextClip(textForSaveClip);
          return;
        }
        var floatingPanelNsForSaveClip = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.floatingPanel;
        if (floatingPanelNsForSaveClip && typeof floatingPanelNsForSaveClip.open === 'function') {
          floatingPanelNsForSaveClip.open();
        }
        var panelUiNsForSaveClip = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
        if (!panelUiNsForSaveClip || typeof panelUiNsForSaveClip.whenVisible !== 'function') return;
        panelUiNsForSaveClip.whenVisible(function () {
          var runtimeAfterVisibleForSaveClip = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
          if (runtimeAfterVisibleForSaveClip && typeof runtimeAfterVisibleForSaveClip.saveTextClip === 'function') {
            runtimeAfterVisibleForSaveClip.saveTextClip(textForSaveClip);
          }
        });
      }
    );

    contentNamespaceForContentMain.registerActionHandler(
      actionsForContentMain.addSelectionToChat || 'addSelectionToChat',
      function handleAddSelectionToChatForContentMain(payloadForContentMain) {
        var innerPayloadForContentMain = payloadForContentMain && payloadForContentMain.payload
          ? payloadForContentMain.payload
          : (payloadForContentMain || {});
        var textForContentMain = typeof innerPayloadForContentMain.selectedText === 'string'
          ? innerPayloadForContentMain.selectedText
          : '';

        var floatingPanelNsForAddSelection = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.floatingPanel;
        if (floatingPanelNsForAddSelection && typeof floatingPanelNsForAddSelection.open === 'function') {
          floatingPanelNsForAddSelection.open();
        }

        var panelUiNsForAddSelection = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panel;
        if (!panelUiNsForAddSelection || typeof panelUiNsForAddSelection.whenVisible !== 'function') return;
        panelUiNsForAddSelection.whenVisible(function () {
          var panelRuntimeNsForAddSelection = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.panelRuntime;
          if (panelRuntimeNsForAddSelection && typeof panelRuntimeNsForAddSelection.addTextChipFromContextMenu === 'function') {
            panelRuntimeNsForAddSelection.addTextChipFromContextMenu(textForContentMain);
          }
        });
      }
    );
  }

  contentNamespaceForContentMain.registerActionHandler(
    'playReminderSound',
    function handlePlayReminderSoundForContentMain(payloadForContentMain) {
      var taskTitleForReminder = (payloadForContentMain && typeof payloadForContentMain.taskTitle === 'string')
        ? payloadForContentMain.taskTitle
        : 'Task reminder';
      var toastNsForReminder = contentNamespaceForContentMain.ui && contentNamespaceForContentMain.ui.toast;
      if (toastNsForReminder && typeof toastNsForReminder.show === 'function') {
        toastNsForReminder.show('Reminder: ' + taskTitleForReminder);
      }
    }
  );

  refreshRuntimeSettingsForContentMain();

  setTimeout(() => {
    signalReadyToServiceWorkerForContentMain();
  }, 100);

  globalScopeForContentMain.ABChatContent = contentNamespaceForContentMain;
})();

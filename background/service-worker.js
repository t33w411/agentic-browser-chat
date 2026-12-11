importScripts(
  "../lib/dexie.min.js",
  "../shared/db.js",
  "../agent/pageGuideRules.js",
  "../agent/macroRules.js",
  "./panelDataRepoImpl.js",
  "./apiLoggerImpl.js",
  "./pageActionLoggerImpl.js",
  "../shared/messages.js",
  "../shared/byteTransfer.js",
  "../agent/docxFormat.js",
  "../agent/docxTextFromHtml.js",
  "../agent/pdfLinks.js",
  "../agent/docxEdit.js",
  "../agent/fileParsing.js",
  "../shared/toolRegistry.js",
  "../shared/domainConfig.js",
  "../shared/panelShortcutRules.js",
  "../shared/storage.js",
  "../shared/secondaryModels.js",
  "../shared/runFinishNotice.js",
  "../agent/siteNotesRules.js",
  "./siteNotesImpl.js",
  "../agent/debugScreenshotsRules.js",
  "./debugScreenshotsImpl.js",
  "./injectionIndicator.js",
  "./tabMessaging.js",
  "./contextMenus.js",
  "./commands.js",
  "./dbHandler.js",
  "./crossFrameAx.js",
  "../agent/embeddedRegions.js",
  "./frameRules.js",
  "./frameCopies.js",
  "./cdpAutomation.js",
  "./documentPrinter.js",
  "./downloadSaver.js",
  "./fetchBody.js",
  "../shared/mediaFiles.js",
  "../agent/videoRules.js",
  "../shared/videoModelChoice.js",
  "./mediaStore.js"
);

const sharedNamespaceForServiceWorker = globalThis.ABChatShared || {};
const backgroundNamespaceForServiceWorker = globalThis.ABChatBackground || {};
const messageTypesForServiceWorker = sharedNamespaceForServiceWorker.messageTypes || {};
const actionsForServiceWorker = sharedNamespaceForServiceWorker.actions || {};
const communicationForServiceWorker = sharedNamespaceForServiceWorker.communication || {};
const errorCodesForServiceWorker = communicationForServiceWorker.errorCodes || {};
const toolRegistryForServiceWorker = sharedNamespaceForServiceWorker.toolRegistry;
const storageManagerForServiceWorker = sharedNamespaceForServiceWorker.storageManager;
const panelShortcutRulesForServiceWorker = globalThis.ABChatPanelShortcutRules || null;
const tabMessagingForServiceWorker = backgroundNamespaceForServiceWorker.tabMessaging;
const contextMenusForServiceWorker = backgroundNamespaceForServiceWorker.contextMenus;
const commandsForServiceWorker = backgroundNamespaceForServiceWorker.commands;
const dbHandlerForServiceWorker = backgroundNamespaceForServiceWorker.dbHandler;
const cdpAutomationForServiceWorker = backgroundNamespaceForServiceWorker.cdpAutomation || {};
const crossFrameAxForServiceWorker = backgroundNamespaceForServiceWorker.crossFrameAx || {};
// Page tools inside a page's iframes: the routing and merge rules, and the frames' copies.
const frameRulesForServiceWorker = backgroundNamespaceForServiceWorker.frameRules || {};
const frameCopiesForServiceWorker = backgroundNamespaceForServiceWorker.frameCopies || {};
const fetchBodyForServiceWorker = backgroundNamespaceForServiceWorker.fetchBody || {};
// Files arrive from the panel in pieces (shared/byteTransfer.js). The listener is registered here,
// at the top level, so a piece that wakes the worker is still heard.
const byteTransferForServiceWorker = sharedNamespaceForServiceWorker.byteTransfer;
const byteReceiverForServiceWorker = byteTransferForServiceWorker
  ? byteTransferForServiceWorker.listen('worker', chrome.runtime.onMessage)
  : null;

// A request whose large fields the sender sent ahead as transfers, whole again. Throws when one
// did not arrive.
function unpackRequestForServiceWorker(messageForUnpack) {
  if (!messageForUnpack || !messageForUnpack.__transfers) return messageForUnpack;
  if (!byteTransferForServiceWorker) throw new Error("The request could not be received.");
  return byteTransferForServiceWorker.unpackFields(messageForUnpack, byteReceiverForServiceWorker);
}

// An answer for the offscreen document with its large fields sent ahead as transfers, since a
// document can be past the 64 MiB one message may carry. Only an extension page can be sent to
// this way; an answer for a tab goes as it is.
function packAnswerForOffscreenForServiceWorker(senderForPack, answerForPack, fieldsForPack) {
  if (!byteTransferForServiceWorker || (senderForPack && senderForPack.tab)) return Promise.resolve(answerForPack);
  return byteTransferForServiceWorker.packFields(answerForPack, fieldsForPack, {
    to: "offscreen",
    sendMessage: sendOffscreenMessageForServiceWorker
  }).catch(function (errForPack) {
    return { ok: false, code: "failed", error: "The result could not be handed back (" + ((errForPack && errForPack.message) || "unknown error") + ")." };
  });
}
const agentNamespaceForServiceWorker = globalThis.ABChatAgent || {};
const fileParsingForServiceWorker = agentNamespaceForServiceWorker.fileParsing || {};
const runtimeRequestResponseCacheForServiceWorker = new Map();

function dataUrlToUint8ForServiceWorker(dataUrlForServiceWorker) {
  var rawForServiceWorker = String(dataUrlForServiceWorker || '');
  var commaIndexForServiceWorker = rawForServiceWorker.indexOf(',');
  var base64ForServiceWorker = commaIndexForServiceWorker >= 0
    ? rawForServiceWorker.slice(commaIndexForServiceWorker + 1)
    : rawForServiceWorker;
  var binaryForServiceWorker = atob(base64ForServiceWorker);
  var lengthForServiceWorker = binaryForServiceWorker.length;
  var bytesForServiceWorker = new Uint8Array(lengthForServiceWorker);
  for (var byteIndexForServiceWorker = 0; byteIndexForServiceWorker < lengthForServiceWorker; byteIndexForServiceWorker++) {
    bytesForServiceWorker[byteIndexForServiceWorker] = binaryForServiceWorker.charCodeAt(byteIndexForServiceWorker);
  }
  return bytesForServiceWorker;
}
const runtimeRequestInflightForServiceWorker = new Map();
const runtimeRequestResponseCacheTtlMsForServiceWorker = 10000;
const runtimeRequestInflightMaxAgeMsForServiceWorker = 30000;
// Time-gated periodic cleanup state. Service workers cannot use setInterval reliably
// (the SW may be suspended between messages). Instead, each incoming message checks
// whether enough time has elapsed and runs cleanup if so. This prevents unbounded
// growth of the runtime request cache and the web-fetch DB cache across long sessions.
// SCALABILITY: if you add another cache, add its own lastXxxAt + intervalMs pair here
// and a matching time-gated block in the onMessage handler below.
let lastPeriodicPruneAtMsForServiceWorker = 0;
const periodicPruneIntervalMsForServiceWorker = 60 * 1000;
const periodicWebFetchCleanIntervalMsForServiceWorker = 10 * 60 * 1000;
let lastWebFetchCleanAtMsForServiceWorker = 0;
const startupRecoverySessionKeyForServiceWorker = "abchatStartupRecoveryCompletedForSession";
const webFetchCacheTtlMsForServiceWorker = 15 * 60 * 1000;
const cancellableAgentToolRequestsForServiceWorker = new Map();
const panelVisibilityFieldKeyForServiceWorker = "abchat_panel_ui_state_field_isOpen";
const legacyPanelUiStateKeyForServiceWorker = "abchat_panel_ui_state";
let desiredPanelOpenForServiceWorker = null;
let panelVisibilityEnforceSeqForServiceWorker = 0;
// The one tab this SW last told (or confirmed) to show the panel. Lets enforce
// send a single targeted close instead of broadcasting to every tab on each
// switch. null after a cold start; the broadcast fallback covers that, and any
// tab the tracking misses heals via its own reconcile pull.
let lastPanelShownTabIdForServiceWorker = null;
// True once a close-all broadcast has run while the desired state is closed, so
// repeated enforce calls (every tab switch) stop re-broadcasting to all tabs.
// Reset whenever the panel opens again.
let panelCloseBroadcastDoneForServiceWorker = false;
// Background-mediated active-tab tracking. A single "currently active tab" id
// that survives the browser losing OS-level focus to another app (focusChanged
// to WINDOW_ID_NONE is ignored). Content scripts use the pushed value to gate
// cross-tab state sync, rather than document.hasFocus() which flips false the
// moment any other app takes focus, even partially.
let currentActiveTabIdForServiceWorker = null;

function pushActiveTabStatusForServiceWorker(tabIdForActiveTabPush, isActiveForActiveTabPush) {
  if (typeof tabIdForActiveTabPush !== "number") return;
  try {
    chrome.tabs.sendMessage(
      tabIdForActiveTabPush,
      {
        action: actionsForServiceWorker.activeTabChanged || "activeTabChanged",
        isActive: Boolean(isActiveForActiveTabPush)
      }, { frameId: 0 },
      function () { void chrome.runtime.lastError; }
    );
  } catch (errorForActiveTabPush) {}
}

function setCurrentActiveTabForServiceWorker(nextTabIdForActiveTab) {
  var normalizedNextForActiveTab = typeof nextTabIdForActiveTab === "number" ? nextTabIdForActiveTab : null;
  if (normalizedNextForActiveTab === currentActiveTabIdForServiceWorker) return;
  var previousTabIdForActiveTab = currentActiveTabIdForServiceWorker;
  currentActiveTabIdForServiceWorker = normalizedNextForActiveTab;
  if (typeof previousTabIdForActiveTab === "number") {
    pushActiveTabStatusForServiceWorker(previousTabIdForActiveTab, false);
  }
  if (typeof normalizedNextForActiveTab === "number") {
    pushActiveTabStatusForServiceWorker(normalizedNextForActiveTab, true);
  }
}

function setActiveTabFromWindowForServiceWorker(windowIdForActiveTab) {
  if (typeof windowIdForActiveTab !== "number" || windowIdForActiveTab === chrome.windows.WINDOW_ID_NONE) return;
  try {
    chrome.tabs.query({ active: true, windowId: windowIdForActiveTab }, function (tabsForActiveTab) {
      if (chrome.runtime.lastError) return;
      if (!Array.isArray(tabsForActiveTab) || tabsForActiveTab.length === 0) return;
      var tabForActiveTab = tabsForActiveTab[0];
      if (!tabForActiveTab || typeof tabForActiveTab.id !== "number") return;
      setCurrentActiveTabForServiceWorker(tabForActiveTab.id);
      // A window coming to the front shows a tab that tabs.onActivated never reported.
      ensureInjectedOnActivationForServiceWorker(tabForActiveTab.id);
    });
  } catch (errorForActiveTab) {}
}

function initActiveTabTrackingForServiceWorker() {
  try {
    chrome.windows.getLastFocused({}, function (windowForActiveTabInit) {
      if (chrome.runtime.lastError || !windowForActiveTabInit) return;
      if (windowForActiveTabInit.id === chrome.windows.WINDOW_ID_NONE) return;
      setActiveTabFromWindowForServiceWorker(windowForActiveTabInit.id);
    });
  } catch (errorForActiveTabInit) {}
}

function registerCancellableAgentToolRequestForServiceWorker(requestId) {
  if (!requestId || typeof requestId !== 'string') return null;
  var controllerForToolRequest = new AbortController();
  var recordForToolRequest = {
    requestId: requestId,
    controller: controllerForToolRequest,
    signal: controllerForToolRequest.signal,
    finished: false
  };
  cancellableAgentToolRequestsForServiceWorker.set(requestId, recordForToolRequest);
  return recordForToolRequest;
}

function finishCancellableAgentToolRequestForServiceWorker(recordForToolRequest) {
  if (!recordForToolRequest || recordForToolRequest.finished) return;
  recordForToolRequest.finished = true;
  cancellableAgentToolRequestsForServiceWorker.delete(recordForToolRequest.requestId);
}

function wrapCancellableSendResponseForServiceWorker(sendResponseForToolRequest, recordForToolRequest) {
  return function wrappedSendResponseForToolRequest(responseForToolRequest) {
    finishCancellableAgentToolRequestForServiceWorker(recordForToolRequest);
    sendResponseForToolRequest(responseForToolRequest);
  };
}

function cancelAgentToolRequestForServiceWorker(requestId) {
  if (!requestId || typeof requestId !== 'string') return false;
  var recordForToolRequest = cancellableAgentToolRequestsForServiceWorker.get(requestId);
  if (!recordForToolRequest) return false;
  try {
    recordForToolRequest.controller.abort();
  } catch (e) {}
  return true;
}

function isSupportedPanelTabForServiceWorker(tabForPanelVisibility) {
  if (!tabForPanelVisibility || typeof tabForPanelVisibility.id !== "number") return false;
  if (!tabMessagingForServiceWorker || typeof tabMessagingForServiceWorker.isSupportedUrl !== "function") return true;
  return tabMessagingForServiceWorker.isSupportedUrl(tabForPanelVisibility.url || "");
}

function readDesiredPanelOpenForServiceWorker(callbackForPanelVisibility) {
  // Trust the in-memory value once it is known. The content side sets it via the
  // panelVisibilityChanged notification, which is always sent BEFORE the debounced
  // storage write of the same change, so the in-memory value is never staler than
  // storage (and is fresher during the ~50ms write-debounce window). Re-reading
  // storage here would resolve a just-opened panel as closed within that window:
  // the residual flash race. Storage is consulted only to hydrate the value after a
  // cold service-worker start, while it is still null. desiredPanelOpenForServiceWorker
  // is only ever assigned a boolean (never reset to null), so once set it stays the
  // source of truth until the next explicit open/close notification updates it.
  if (typeof desiredPanelOpenForServiceWorker === "boolean") {
    callbackForPanelVisibility(desiredPanelOpenForServiceWorker);
    return;
  }
  try {
    chrome.storage.local.get(
      [panelVisibilityFieldKeyForServiceWorker, legacyPanelUiStateKeyForServiceWorker],
      function (resForPanelVisibility) {
        var desiredForPanelVisibility = false;
        var fieldRecordForPanelVisibility = resForPanelVisibility && resForPanelVisibility[panelVisibilityFieldKeyForServiceWorker];
        if (
          fieldRecordForPanelVisibility &&
          typeof fieldRecordForPanelVisibility === "object" &&
          typeof fieldRecordForPanelVisibility.value === "boolean"
        ) {
          desiredForPanelVisibility = fieldRecordForPanelVisibility.value;
        } else {
          var legacyStateForPanelVisibility = resForPanelVisibility && resForPanelVisibility[legacyPanelUiStateKeyForServiceWorker];
          if (legacyStateForPanelVisibility && typeof legacyStateForPanelVisibility.isOpen === "boolean") {
            desiredForPanelVisibility = legacyStateForPanelVisibility.isOpen;
          }
        }
        desiredPanelOpenForServiceWorker = desiredForPanelVisibility;
        callbackForPanelVisibility(desiredForPanelVisibility);
      }
    );
  } catch (errorForPanelVisibility) {
    callbackForPanelVisibility(Boolean(desiredPanelOpenForServiceWorker));
  }
}

function getActiveFocusedTabForPanelVisibilityForServiceWorker(callbackForPanelVisibility) {
  try {
    chrome.windows.getLastFocused({}, function (windowForPanelVisibility) {
      if (
        chrome.runtime.lastError ||
        !windowForPanelVisibility ||
        windowForPanelVisibility.id === chrome.windows.WINDOW_ID_NONE ||
        windowForPanelVisibility.focused === false
      ) {
        callbackForPanelVisibility(null);
        return;
      }
      chrome.tabs.query({ active: true, windowId: windowForPanelVisibility.id }, function (tabsForPanelVisibility) {
        if (chrome.runtime.lastError || !Array.isArray(tabsForPanelVisibility) || tabsForPanelVisibility.length === 0) {
          callbackForPanelVisibility(null);
          return;
        }
        callbackForPanelVisibility(tabsForPanelVisibility[0] || null);
      });
    });
  } catch (errorForPanelVisibility) {
    callbackForPanelVisibility(null);
  }
}

function sendPanelVisibilityCommandForServiceWorker(tabIdForPanelVisibility, isOpenForPanelVisibility) {
  if (typeof tabIdForPanelVisibility !== "number") return;
  try {
    chrome.tabs.sendMessage(
      tabIdForPanelVisibility,
      {
        action: actionsForServiceWorker.panelVisibilityCommand || "panelVisibilityCommand",
        isOpen: Boolean(isOpenForPanelVisibility)
      }, { frameId: 0 },
      function () {
        void chrome.runtime.lastError;
      }
    );
  } catch (errorForPanelVisibility) {}
}

// Record which tab is now confirmed to show the panel, and close the
// previously tracked one if it differs. Without the close here, a resolve
// confirming the NEW tab overwrites the tracked id before enforce ever closed
// the old tab, so the old panel lingered until its own pull got around to
// closing it — visibly late.
function markPanelShownTabForServiceWorker(tabIdForPanelShown) {
  if (typeof tabIdForPanelShown !== "number") return;
  if (
    typeof lastPanelShownTabIdForServiceWorker === "number" &&
    lastPanelShownTabIdForServiceWorker !== tabIdForPanelShown
  ) {
    sendPanelVisibilityCommandForServiceWorker(lastPanelShownTabIdForServiceWorker, false);
  }
  lastPanelShownTabIdForServiceWorker = tabIdForPanelShown;
  panelCloseBroadcastDoneForServiceWorker = false;
}

function closePanelInTabsExceptForServiceWorker(activeTabIdForPanelVisibility) {
  try {
    chrome.tabs.query({}, function (tabsForPanelVisibility) {
      if (!Array.isArray(tabsForPanelVisibility)) return;
      tabsForPanelVisibility.forEach(function (tabForPanelVisibility) {
        if (!isSupportedPanelTabForServiceWorker(tabForPanelVisibility)) return;
        if (typeof activeTabIdForPanelVisibility === "number" && tabForPanelVisibility.id === activeTabIdForPanelVisibility) return;
        sendPanelVisibilityCommandForServiceWorker(tabForPanelVisibility.id, false);
      });
    });
  } catch (errorForPanelVisibility) {}
}

function openPanelInActiveTabForServiceWorker(tabForPanelVisibility, enforceSeqForPanelVisibility) {
  if (!isSupportedPanelTabForServiceWorker(tabForPanelVisibility)) return;
  if (!tabMessagingForServiceWorker || typeof tabMessagingForServiceWorker.ensureContentInjected !== "function") {
    if (enforceSeqForPanelVisibility !== panelVisibilityEnforceSeqForServiceWorker) return;
    sendPanelVisibilityCommandForServiceWorker(tabForPanelVisibility.id, true);
    return;
  }
  tabMessagingForServiceWorker.ensureContentInjected(tabForPanelVisibility.id)
    .then(function (isInjectedForPanelVisibility) {
      if (!isInjectedForPanelVisibility) return;
      if (enforceSeqForPanelVisibility !== panelVisibilityEnforceSeqForServiceWorker) return;
      sendPanelVisibilityCommandForServiceWorker(tabForPanelVisibility.id, true);
    })
    .catch(function () {});
}

function enforceSingleVisiblePanelForServiceWorker(desiredOpenForPanelVisibility) {
  panelVisibilityEnforceSeqForServiceWorker += 1;
  var enforceSeqForPanelVisibility = panelVisibilityEnforceSeqForServiceWorker;
  desiredPanelOpenForServiceWorker = Boolean(desiredOpenForPanelVisibility);
  if (!desiredPanelOpenForServiceWorker) {
    // Closed: target the one tab known to show the panel; fall back to a
    // single all-tab broadcast when it is unknown (cold start), then stay
    // quiet on later enforce calls until the panel opens again. Tabs neither
    // path reaches heal via their own reconcile pull on activation.
    if (typeof lastPanelShownTabIdForServiceWorker === "number") {
      sendPanelVisibilityCommandForServiceWorker(lastPanelShownTabIdForServiceWorker, false);
      lastPanelShownTabIdForServiceWorker = null;
      panelCloseBroadcastDoneForServiceWorker = true;
      return;
    }
    if (panelCloseBroadcastDoneForServiceWorker) return;
    panelCloseBroadcastDoneForServiceWorker = true;
    closePanelInTabsExceptForServiceWorker(null);
    return;
  }
  panelCloseBroadcastDoneForServiceWorker = false;
  getActiveFocusedTabForPanelVisibilityForServiceWorker(function (activeTabForPanelVisibility) {
    if (enforceSeqForPanelVisibility !== panelVisibilityEnforceSeqForServiceWorker) return;
    if (!isSupportedPanelTabForServiceWorker(activeTabForPanelVisibility)) {
      // Panel is open but the active tab cannot host it: close the shown tab
      // without clearing the desired-open intent.
      if (typeof lastPanelShownTabIdForServiceWorker === "number") {
        sendPanelVisibilityCommandForServiceWorker(lastPanelShownTabIdForServiceWorker, false);
        lastPanelShownTabIdForServiceWorker = null;
      } else {
        closePanelInTabsExceptForServiceWorker(null);
      }
      return;
    }
    if (lastPanelShownTabIdForServiceWorker === null) {
      closePanelInTabsExceptForServiceWorker(activeTabForPanelVisibility.id);
    }
    markPanelShownTabForServiceWorker(activeTabForPanelVisibility.id);
    openPanelInActiveTabForServiceWorker(activeTabForPanelVisibility, enforceSeqForPanelVisibility);
  });
}

function enforceStoredPanelVisibilityForServiceWorker() {
  if (typeof desiredPanelOpenForServiceWorker === "boolean") {
    enforceSingleVisiblePanelForServiceWorker(desiredPanelOpenForServiceWorker);
    return;
  }
  readDesiredPanelOpenForServiceWorker(function (desiredOpenForPanelVisibility) {
    enforceSingleVisiblePanelForServiceWorker(desiredOpenForPanelVisibility);
  });
}

function delayForServiceWorker(ms, signalForDelay) {
  return new Promise(function (resolve) {
    if (signalForDelay && signalForDelay.aborted) {
      resolve();
      return;
    }
    var delayTimerForServiceWorker = setTimeout(resolve, ms);
    if (signalForDelay) {
      signalForDelay.addEventListener('abort', function () {
        clearTimeout(delayTimerForServiceWorker);
        resolve();
      }, { once: true });
    }
  });
}

async function getWebFetchCacheEntryForServiceWorker(url) {
  try {
    var db = globalThis.ABChatShared && globalThis.ABChatShared.db;
    if (!db) return null;
    var entry = await db.webFetchCache.get(url);
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) {
      db.webFetchCache.delete(url).catch(function () {});
      return null;
    }
    return entry.data;
  } catch (e) {
    return null;
  }
}

async function setWebFetchCacheEntryForServiceWorker(url, data) {
  try {
    var db = globalThis.ABChatShared && globalThis.ABChatShared.db;
    if (!db) return;
    await db.webFetchCache.put({ url: url, data: data, expiresAt: Date.now() + webFetchCacheTtlMsForServiceWorker });
  } catch (e) {}
}

async function cleanExpiredWebFetchCacheForServiceWorker() {
  try {
    var db = globalThis.ABChatShared && globalThis.ABChatShared.db;
    if (!db) return;
    var now = Date.now();
    await db.webFetchCache.filter(function (entry) { return entry.expiresAt < now; }).delete();
  } catch (e) {}
}
const academicDomainsForServiceWorker = [
  'arxiv.org', 'pubmed.ncbi.nlm.nih.gov', 'ncbi.nlm.nih.gov', 'scholar.google.com',
  'semanticscholar.org', 'jstor.org', 'researchgate.net', 'biorxiv.org', 'medrxiv.org',
  'ssrn.com', 'ieeexplore.ieee.org', 'ieee.org', 'dl.acm.org', 'acm.org',
  'nature.com', 'science.org', 'cell.com', 'nejm.org', 'bmj.com', 'thelancet.com',
  'plos.org', 'frontiersin.org', 'mdpi.com', 'pnas.org',
  'link.springer.com', 'springer.com', 'onlinelibrary.wiley.com', 'wiley.com',
  'tandfonline.com', 'journals.sagepub.com', 'academic.oup.com', 'oup.com',
  'journals.cambridge.org', 'cambridge.org', 'royalsocietypublishing.org'
];
let isReloadRecoveryRunningForServiceWorker = false;

// ---------------------------------------------------------------------------
// Live-stream snapshots for cross-tab catch-up. Map<chatId, snapshot> where
// snapshot = {
//   originatorTabId,         // tab that owns the AbortController
//   accText,                 // cumulative text from current iteration
//   toolCalls,               // most recent tool_calls array (per-iteration)
//   toolStatuses,            // { [toolCallId]: { status, statusText } }
//   retryNotice              // { attempt, maxAttempts } | null
// }
// In-memory only. If the SW terminates mid-stream, the next originator event
// re-populates the entry. Cleared on stream_end.
// ---------------------------------------------------------------------------
const streamSnapshotsForServiceWorker = new Map();

// chatId -> targetTabId for runs hosted in the offscreen document. The offscreen doc
// has no sender.tab, so the SW records which tab each run targets (from the initiator's
// agentRunStart) and uses it to: stamp the snapshot's originatorTabId, relay page-DOM
// tool calls (delegatePageTool) to the right tab, and (deliberately) NOT kill the run
// when that tab navigates/reloads. Cleared on stream_end.
const offscreenRunTargetTabsForServiceWorker = new Map();

// ---- Cross-frame (embedded-app) observation and action ----
//
// Refs for controls inside a cross-origin iframe are minted and owned here, not in the content
// script, which cannot address that frame's nodes. One registry per TAB (a backend node id
// belongs to a document); reset when the tab navigates so stale ids never resolve.
const crossFrameRegistriesForServiceWorker = new Map();

// A cross-origin embed is reached into (a CDP accessibility pull) only when it dominates the
// viewport. Smaller embeds are merely flagged by the C signal; a higher escalation threshold than
// the C detection threshold keeps a routine observe over a page with a tiny embed from attaching
// the debugger.
const CROSS_FRAME_ESCALATION_MIN_FRACTION_FOR_SERVICE_WORKER = 0.5;

function getCrossFrameRegistryForServiceWorker(tabIdForRegistry) {
  if (typeof crossFrameAxForServiceWorker.createCrossFrameRefRegistry !== "function") return null;
  let registryForTab = crossFrameRegistriesForServiceWorker.get(tabIdForRegistry);
  if (!registryForTab) {
    registryForTab = crossFrameAxForServiceWorker.createCrossFrameRefRegistry();
    crossFrameRegistriesForServiceWorker.set(tabIdForRegistry, registryForTab);
  }
  return registryForTab;
}

function resetCrossFrameRegistryForServiceWorker(tabIdForReset) {
  const registryForReset = crossFrameRegistriesForServiceWorker.get(tabIdForReset);
  if (registryForReset && typeof registryForReset.reset === "function") registryForReset.reset();
}

// Send one runDelegatedPageTool call to a tab's content script, resolving with { ok, result } or
// { ok:false, error }. A thin wrapper so the observe-merge and cross-frame page_act paths can drive
// the content script without duplicating the generic delegate machinery (nav-watch, grace window),
// which page_observe does not need and a cross-frame click does not trigger.
function sendRunDelegatedPageToolForServiceWorker(tabIdForSend, toolForSend, argsForSend, chatIdForSend, extraForSend) {
  return new Promise(function (resolveForSend) {
    (async function () {
      try {
        if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
          await tabMessagingForServiceWorker.ensureContentInjected(tabIdForSend);
        }
      } catch (eInjectForSend) { /* proceed; sendMessage reports genuine unreachability */ }
      const msgForSend = Object.assign(
        { action: "runDelegatedPageTool", tool: toolForSend, args: argsForSend || {}, chatId: chatIdForSend },
        extraForSend || {}
      );
      chrome.tabs.sendMessage(tabIdForSend, msgForSend, { frameId: 0 }, function (respForSend) {
        if (chrome.runtime.lastError) {
          resolveForSend({ ok: false, error: chrome.runtime.lastError.message || "The target tab could not be reached." });
          return;
        }
        resolveForSend({ ok: true, result: respForSend });
      });
    })();
  });
}

// Lowercase "|"-separated fragments of a page_observe name_filter, matching page_observe's own split.
function nameFilterAltsForServiceWorker(argsForFilter) {
  const rawForFilter = (argsForFilter && typeof argsForFilter.name_filter === "string") ? argsForFilter.name_filter.trim() : "";
  if (!rawForFilter) return null;
  const partsForFilter = rawForFilter.split("|").map(function (pForFilter) { return pForFilter.trim().toLowerCase(); }).filter(Boolean);
  return partsForFilter.length ? partsForFilter : [rawForFilter.toLowerCase()];
}

// Pull the dominant cross-origin embed's actionable controls over CDP and merge them into an
// observe result as ordinary refs. Returns the number of rows merged, or 0 for any bail path (no
// embed field, nothing dominant, automation off, attach/collect fails, empty tree, no rows).
// Mutates resultForCollect.items/returned/counts only on success; the caller owns the note.
function collectAndMergeEmbeddedControlsForServiceWorker(tabIdForCollect, argsForCollect, resultForCollect) {
  return (async function () {
    if (!resultForCollect || !Array.isArray(resultForCollect.embedded_cross_origin_regions)) return 0;
    const dominantForCollect = resultForCollect.embedded_cross_origin_regions.filter(function (rForCollect) {
      return rForCollect && Number(rForCollect.fraction) >= CROSS_FRAME_ESCALATION_MIN_FRACTION_FOR_SERVICE_WORKER;
    });
    if (!dominantForCollect.length) return 0;
    if (typeof cdpAutomationForServiceWorker.isAutomationEnabled !== "function") return 0;
    const enabledForCollect = await cdpAutomationForServiceWorker.isAutomationEnabled();
    if (!enabledForCollect) return 0;
    const originsForCollect = [];
    dominantForCollect.forEach(function (rForCollect) {
      if (rForCollect.origin && originsForCollect.indexOf(rForCollect.origin) === -1) originsForCollect.push(rForCollect.origin);
    });
    const collectForCollect = await cdpAutomationForServiceWorker.collectCrossFrameControls(tabIdForCollect, { origins: originsForCollect });
    if (!collectForCollect || !collectForCollect.ok || !Array.isArray(collectForCollect.controls) || !collectForCollect.controls.length) {
      return 0;
    }
    const registryForCollect = getCrossFrameRegistryForServiceWorker(tabIdForCollect);
    if (!registryForCollect) return 0;
    const rowsForCollect = crossFrameAxForServiceWorker.buildCrossFrameRows(collectForCollect.controls, registryForCollect, {
      maxRows: 120,
      nameFilterAlts: nameFilterAltsForServiceWorker(argsForCollect)
    });
    if (!rowsForCollect.length) return 0;
    resultForCollect.items = (Array.isArray(resultForCollect.items) ? resultForCollect.items : []).concat(rowsForCollect);
    resultForCollect.returned = resultForCollect.items.length;
    if (resultForCollect.counts) {
      resultForCollect.counts.total_interactive = (resultForCollect.counts.total_interactive || 0) + rowsForCollect.length;
    }
    return rowsForCollect.length;
  })();
}

// Run the content script's page_observe, then, when the page has a dominant cross-origin embed and
// advanced automation is on, merge that frame's actionable controls in as ordinary refs. The
// service worker is the single writer of the embedded-region note: the content script computes the
// give-up wording but carries it in embedded_region_note rather than applying it, because only the
// worker knows whether the merge below actually reached the frame's controls. Exactly one note is
// applied, so the "cannot target these by ref" and "these are refs" wordings can never both reach
// the model. Any failure leaves the merge at zero rows and the give-up note stands.
function runMergedObserveForServiceWorker(tabIdForMerged, chatIdForMerged, argsForMerged, extraForMerged) {
  return (async function () {
    const baseForMerged = await sendRunDelegatedPageToolForServiceWorker(tabIdForMerged, "page_observe", argsForMerged, chatIdForMerged, extraForMerged);
    if (!baseForMerged.ok) return baseForMerged;
    let resultForMerged = baseForMerged.result;
    if (!resultForMerged || resultForMerged.ok === false) return { ok: true, result: resultForMerged };

    let regionNoteForMerged = typeof resultForMerged.embedded_region_note === "string" ? resultForMerged.embedded_region_note : "";
    delete resultForMerged.embedded_region_note;

    // The page's frames, each listed by its own copy of the page tools, unless the call is scoped
    // to one part of the top page. A region a frame copy read is no longer an unreadable one, so
    // it loses the hand-off note and the CDP fallback below.
    const scopedForMerged = !!argsForMerged && (argsForMerged.within != null || argsForMerged.after != null);
    if (!scopedForMerged) {
      let frameEntriesForMerged = [];
      try {
        frameEntriesForMerged = await runToolInReadableFramesForServiceWorker(tabIdForMerged, "page_observe", argsForMerged || {}, chatIdForMerged, extraForMerged);
      } catch (eFramesForMerged) { frameEntriesForMerged = []; }
      if (frameEntriesForMerged.length) {
        const unreadForMerged = unreadEmbeddedRegionsForServiceWorker(resultForMerged, frameEntriesForMerged);
        resultForMerged = frameRulesForServiceWorker.mergeObserve(resultForMerged, frameEntriesForMerged).result;
        if (unreadForMerged.length) {
          resultForMerged.embedded_cross_origin_regions = unreadForMerged;
          const rulesForMerged = embeddedRegionRulesForServiceWorker();
          regionNoteForMerged = rulesForMerged && typeof rulesForMerged.describeObserveNote === "function"
            ? rulesForMerged.describeObserveNote(unreadForMerged) : regionNoteForMerged;
        } else {
          delete resultForMerged.embedded_cross_origin_regions;
          regionNoteForMerged = "";
        }
      }
    }

    let mergedRowCountForMerged = 0;
    try {
      mergedRowCountForMerged = await collectAndMergeEmbeddedControlsForServiceWorker(tabIdForMerged, argsForMerged, resultForMerged);
    } catch (eForMerged) {
      mergedRowCountForMerged = 0;
    }

    // On a successful merge, say the listed controls are addressable by ref, but do not claim they
    // verify like same-frame controls: cross-frame rows carry no changed/checked/selected flags, so
    // route confirmation to take_screenshot rather than the re-observed list. On no merge, the
    // content script's give-up note (if any) stands.
    if (mergedRowCountForMerged > 0) {
      const canNoteForMerged = mergedRowCountForMerged + " control(s) inside the embedded app are listed below " +
        "with their own refs; click, type into, or select them by ref like any other control. They do not report " +
        "changed/checked/selected state after an action, so confirm the result with take_screenshot rather than " +
        "relying on the re-observed list.";
      resultForMerged.note = resultForMerged.note ? (resultForMerged.note + " " + canNoteForMerged) : canNoteForMerged;
    } else if (regionNoteForMerged) {
      resultForMerged.note = resultForMerged.note ? (resultForMerged.note + " " + regionNoteForMerged) : regionNoteForMerged;
    }
    return { ok: true, result: resultForMerged };
  })();
}

// page_act on an embedded-app ref: resolve it to a CDP target, trusted-click it, and return a
// page_act-shaped result whose fresh snapshot is a re-merged observe (so the model confirms the
// outcome from one result, as it does after a same-frame click).
function runCrossFramePageActForServiceWorker(tabIdForAct, chatIdForAct, argsForAct, extraForAct) {
  return (async function () {
    const registryForAct = getCrossFrameRegistryForServiceWorker(tabIdForAct);
    const actionForAct = String(argsForAct.action || "click");

    // A page_act-shaped result whose fresh snapshot is a re-merged observe, so the model confirms
    // the outcome from one result, exactly as it does after a same-frame page_act. A single-ref
    // action (click/type/select) gets an acted field automatically; fill passes field_results.
    async function withFreshSnapshotForAct(effectForAct, extraForResultAct) {
      let snapshotForAct = null;
      try {
        const mergedForAct = await runMergedObserveForServiceWorker(tabIdForAct, chatIdForAct, {}, extraForAct);
        if (mergedForAct && mergedForAct.ok && mergedForAct.result && mergedForAct.result.ok !== false) snapshotForAct = mergedForAct.result;
      } catch (eSnapForAct) { snapshotForAct = null; }
      const baseExtraForAct = {};
      const singleRefForAct = Number(argsForAct.ref);
      if (Number.isFinite(singleRefForAct)) baseExtraForAct.acted = { ref: singleRefForAct, still_connected: true };
      return { ok: true, result: Object.assign({}, snapshotForAct || {}, { ok: true, action: actionForAct, effect: effectForAct }, baseExtraForAct, extraForResultAct || {}) };
    }

    // Multi-field fill. Each field carries its own ref, so resolve and drive them one at a time,
    // stopping at the first failure like the same-frame fill. Fields in a fill belong to one form,
    // so they are all embedded here; a same-page ref mixed in is a model error, reported per field
    // rather than silently sent to the wrong place. This never commits or navigates.
    if (actionForAct === "fill") {
      const fieldsForFill = Array.isArray(argsForAct.fields) ? argsForAct.fields : [];
      if (!fieldsForFill.length) return { ok: true, result: { ok: false, action: "fill", error: "fill requires a non-empty fields array." } };
      const fieldResultsForFill = [];
      let changedForFill = 0;
      let lastOkRefForFill = null;
      for (let iForFill = 0; iForFill < fieldsForFill.length; iForFill++) {
        const fieldForFill = fieldsForFill[iForFill] || {};
        const refNumForFill = Number(fieldForFill.ref);
        if (!crossFrameAxForServiceWorker.isCrossFrameRef(refNumForFill)) {
          fieldResultsForFill.push({ ref: fieldForFill.ref, status: "failed", error: "This fill mixes an embedded-app field with a same-page field. Fill each group in its own call." });
          break;
        }
        const tgtForFill = (registryForAct && typeof registryForAct.resolve === "function") ? registryForAct.resolve(refNumForFill) : null;
        if (!tgtForFill) {
          fieldResultsForFill.push({ ref: refNumForFill, status: "failed", stale_ref: true, error: "Ref is no longer known; call page_observe again." });
          break;
        }
        const hasTextForFill = typeof fieldForFill.text === "string";
        const optionForFill = (typeof fieldForFill.option === "string") ? fieldForFill.option.trim() : "";
        const hasOptionForFill = optionForFill !== "";
        if (hasTextForFill === hasOptionForFill) {
          fieldResultsForFill.push({ ref: refNumForFill, status: "failed", error: "Each fill field needs exactly one of text or option." });
          break;
        }
        let opForFill;
        if (hasTextForFill) {
          opForFill = await cdpAutomationForServiceWorker.typeCrossFrameControl(tabIdForAct, tgtForFill.frameId, tgtForFill.backendNodeId, fieldForFill.text);
        } else {
          opForFill = await cdpAutomationForServiceWorker.selectCrossFrameControl(tabIdForAct, tgtForFill.frameId, tgtForFill.backendNodeId, optionForFill);
        }
        if (opForFill && opForFill.ok) {
          fieldResultsForFill.push({ ref: refNumForFill, status: "ok", effect: hasTextForFill ? "typed" : ('selected "' + optionForFill + '"') });
          changedForFill++;
          lastOkRefForFill = refNumForFill;
        } else {
          const errForFill = (opForFill && opForFill.code === "no-option")
            ? ('Opened the dropdown but no option named "' + optionForFill + '" was found; select it separately by ref.')
            : ((opForFill && opForFill.error) || "The field could not be changed.");
          fieldResultsForFill.push({ ref: refNumForFill, status: "failed", error: errForFill });
          break;
        }
      }
      const allOkForFill = changedForFill === fieldsForFill.length;
      const wrapForFill = await withFreshSnapshotForAct(
        allOkForFill
          ? ("filled " + changedForFill + " field(s) (trusted; inside the embedded app)")
          : ("filled " + changedForFill + " of " + fieldsForFill.length + " field(s) (trusted; inside the embedded app)"),
        { field_results: fieldResultsForFill, last_successful_ref: lastOkRefForFill }
      );
      if (wrapForFill && wrapForFill.result) {
        wrapForFill.result.ok = allOkForFill;
        wrapForFill.result.partial = changedForFill > 0 && !allOkForFill;
        if (!allOkForFill) wrapForFill.result.error = "The fill stopped at the first field that could not be changed.";
      }
      return wrapForFill;
    }

    const targetForAct = (registryForAct && typeof registryForAct.resolve === "function") ? registryForAct.resolve(Number(argsForAct.ref)) : null;
    if (!targetForAct) {
      return { ok: true, result: { ok: false, stale_ref: true, error: "Ref " + argsForAct.ref + " is from an embedded app and is no longer known (the page changed). Call page_observe again and act on a ref from the fresh result." } };
    }

    if (actionForAct === "click") {
      if (typeof cdpAutomationForServiceWorker.clickCrossFrameControl !== "function") return { ok: true, result: { ok: false, error: "Acting inside embedded apps is unavailable in this build." } };
      const clickForAct = await cdpAutomationForServiceWorker.clickCrossFrameControl(tabIdForAct, targetForAct.frameId, targetForAct.backendNodeId);
      if (!clickForAct || !clickForAct.ok) return { ok: true, result: { ok: false, action: "click", error: (clickForAct && clickForAct.error) || "The embedded control could not be clicked." } };
      return withFreshSnapshotForAct("clicked (trusted; inside the embedded app)");
    }

    if (actionForAct === "type") {
      if (typeof argsForAct.text !== "string") return { ok: true, result: { ok: false, action: "type", error: "type requires a 'text' string." } };
      if (typeof cdpAutomationForServiceWorker.typeCrossFrameControl !== "function") return { ok: true, result: { ok: false, error: "Typing inside embedded apps is unavailable in this build." } };
      const typeForAct = await cdpAutomationForServiceWorker.typeCrossFrameControl(tabIdForAct, targetForAct.frameId, targetForAct.backendNodeId, argsForAct.text);
      if (!typeForAct || !typeForAct.ok) return { ok: true, result: { ok: false, action: "type", error: (typeForAct && typeForAct.error) || "The embedded field could not be typed into." } };
      return withFreshSnapshotForAct("typed (trusted; inside the embedded app)");
    }

    if (actionForAct === "select") {
      const optionForAct = (typeof argsForAct.option === "string") ? argsForAct.option.trim() : "";
      if (!optionForAct) return { ok: true, result: { ok: false, action: "select", error: "select requires a non-empty 'option' label." } };
      if (typeof cdpAutomationForServiceWorker.selectCrossFrameControl !== "function") return { ok: true, result: { ok: false, error: "Selecting inside embedded apps is unavailable in this build." } };
      const selectForAct = await cdpAutomationForServiceWorker.selectCrossFrameControl(tabIdForAct, targetForAct.frameId, targetForAct.backendNodeId, optionForAct);
      if (selectForAct && selectForAct.ok) return withFreshSnapshotForAct('selected "' + optionForAct + '" (trusted; inside the embedded app)');
      // Opened but nothing matched (a custom list with different wording, or a native <select> whose
      // options live in an OS popup). Hand back the now-open list so the model can click the option
      // by ref, which is the reliable two-step path.
      if (selectForAct && selectForAct.code === "no-option") {
        const openedForAct = await withFreshSnapshotForAct('opened the dropdown (trusted; inside the embedded app)');
        if (openedForAct && openedForAct.result) {
          openedForAct.result.ok = false;
          openedForAct.result.error = 'Opened the control, but no option named "' + optionForAct + '" was found. If its options are in the list now, click the right one by ref; if not, this is a native dropdown that only the user can complete.';
        }
        return openedForAct;
      }
      return { ok: true, result: { ok: false, action: "select", error: (selectForAct && selectForAct.error) || "The embedded control could not be selected." } };
    }

    return { ok: true, result: { ok: false, error: 'Inside embedded apps, page_act supports click, type, select, and fill. "' + actionForAct + '" is not available there; for anything else, tell the user what to do and ask them to do it.' } };
  })();
}

// ---- Page tools inside iframes ----
//
// The manifest runs the content scripts in the top frame only. A page's large iframes get their
// own copy of the page tools on demand (background/frameCopies.js), and what each copy returns is
// merged into the top frame's result (background/frameRules.js): page_read and page_observe
// include the frames' text and controls, and a page_act, or a page_observe with within or after,
// that names a frame's ref runs in that frame. The CDP path above stays for frames no copy can
// enter.

const FRAME_ACT_TIMEOUT_MS_FOR_SERVICE_WORKER = 300000;
const FRAME_READ_TIMEOUT_MS_FOR_SERVICE_WORKER = 30000;

function frameToolsAvailableForServiceWorker() {
  return typeof frameRulesForServiceWorker.routeOfCall === "function"
    && typeof frameCopiesForServiceWorker.collectReadableFrames === "function";
}

function embeddedRegionRulesForServiceWorker() {
  return (globalThis.ABChatAgent || {}).embeddedRegions || null;
}

function runIdentityForServiceWorker(extraForIdentity) {
  const safeExtraForIdentity = extraForIdentity || {};
  return {
    runId: safeExtraForIdentity.runId != null ? safeExtraForIdentity.runId : null,
    toolCallId: safeExtraForIdentity.toolCallId != null ? safeExtraForIdentity.toolCallId : null,
    iteration: safeExtraForIdentity.iteration != null ? safeExtraForIdentity.iteration : null
  };
}

// Runs one page tool in every readable frame of the tab, at once. Resolves [{ frame, result }] for
// the frames that answered with a result, frame being the collectReadableFrames entry. A frame that
// fails is left out, and the notes about unreadable regions still cover it.
async function runToolInReadableFramesForServiceWorker(tabIdForFrames, toolForFrames, argsForFrames, chatIdForFrames, extraForFrames) {
  if (!frameToolsAvailableForServiceWorker()) return [];
  let framesForRun = [];
  try { framesForRun = await frameCopiesForServiceWorker.collectReadableFrames(tabIdForFrames); } catch (eCollectForFrames) { framesForRun = []; }
  if (!framesForRun.length) return [];
  const messageForFrames = Object.assign(runIdentityForServiceWorker(extraForFrames), {
    action: "runDelegatedPageTool",
    tool: toolForFrames,
    args: argsForFrames || {},
    chatId: chatIdForFrames,
    carryEmbeddedNote: true
  });
  const answersForFrames = await Promise.all(framesForRun.map(function (frameForRun) {
    return frameCopiesForServiceWorker.callFrame(tabIdForFrames, frameForRun, messageForFrames, FRAME_READ_TIMEOUT_MS_FOR_SERVICE_WORKER);
  }));
  const entriesForFrames = [];
  answersForFrames.forEach(function (answerForFrame, indexForFrame) {
    if (answerForFrame && answerForFrame.ok && answerForFrame.result && answerForFrame.result.ok !== false) {
      entriesForFrames.push({ frame: framesForRun[indexForFrame], result: answerForFrame.result });
    }
  });
  return entriesForFrames;
}

// The cross-origin regions the top page or a frame flagged as unreadable, one per origin, less the
// ones a frame copy read. Only these keep the hand-off note.
function unreadEmbeddedRegionsForServiceWorker(topForRegions, entriesForRegions) {
  const allForRegions = [];
  const seenForRegions = {};
  const addForRegions = function (listForAdd) {
    (Array.isArray(listForAdd) ? listForAdd : []).forEach(function (regionForAdd) {
      if (!regionForAdd || !regionForAdd.origin || seenForRegions[regionForAdd.origin]) return;
      seenForRegions[regionForAdd.origin] = true;
      allForRegions.push(regionForAdd);
    });
  };
  addForRegions(topForRegions && topForRegions.embedded_cross_origin_regions);
  (entriesForRegions || []).forEach(function (entryForRegions) {
    addForRegions(entryForRegions && entryForRegions.result && entryForRegions.result.embedded_cross_origin_regions);
  });
  return frameRulesForServiceWorker.regionsNotRead(allForRegions, (entriesForRegions || []).map(function (entryForRead) { return entryForRead.frame; }));
}

// page_read with the page's frames merged in. The top frame carries its embedded-region note in a
// field; this writes it, once, for the regions no frame copy read.
function runMergedReadForServiceWorker(tabIdForRead, chatIdForRead, argsForRead, extraForRead) {
  return (async function () {
    const safeArgsForRead = argsForRead || {};
    const modeForRead = String(safeArgsForRead.mode || "").trim();
    const mergeableForRead = frameToolsAvailableForServiceWorker()
      && (modeForRead === "content" || modeForRead === "find_text" || modeForRead === "selection" || modeForRead === "context");
    const baseForRead = await sendRunDelegatedPageToolForServiceWorker(tabIdForRead, "page_read", safeArgsForRead, chatIdForRead,
      Object.assign({}, extraForRead || {}, mergeableForRead ? { carryEmbeddedNote: true } : {}));
    if (!baseForRead.ok) return baseForRead;
    const topForRead = baseForRead.result;
    const putNoteBackForRead = function (resultForNote) {
      if (resultForNote && typeof resultForNote.embedded_region_note === "string") {
        if (resultForNote.embedded_region_note) resultForNote.text = String(resultForNote.text || "") + "\n\n" + resultForNote.embedded_region_note;
        delete resultForNote.embedded_region_note;
      }
      return { ok: true, result: resultForNote };
    };
    if (!mergeableForRead || !topForRead || typeof topForRead !== "object" || topForRead.ok === false) return putNoteBackForRead(topForRead);
    if (modeForRead === "selection" && topForRead.selected) return putNoteBackForRead(topForRead);
    const runIdForRead = (extraForRead && extraForRead.runId != null) ? extraForRead.runId : null;
    if (runIdForRead != null && stoppedPageToolRunsForServiceWorker.has(runIdForRead)) return putNoteBackForRead(topForRead);

    let entriesForRead = [];
    try {
      entriesForRead = await runToolInReadableFramesForServiceWorker(tabIdForRead, "page_read", safeArgsForRead, chatIdForRead, extraForRead);
    } catch (eFramesForRead) { entriesForRead = []; }
    if (!entriesForRead.length) return putNoteBackForRead(topForRead);

    let mergedForRead;
    if (modeForRead === "content") mergedForRead = frameRulesForServiceWorker.mergeReadContent(topForRead, entriesForRead);
    else if (modeForRead === "find_text") mergedForRead = frameRulesForServiceWorker.mergeFindText(topForRead, entriesForRead, safeArgsForRead.limit);
    else if (modeForRead === "selection") mergedForRead = frameRulesForServiceWorker.mergeSelection(topForRead, entriesForRead);
    else mergedForRead = frameRulesForServiceWorker.mergeContext(topForRead, entriesForRead);
    const resultForRead = mergedForRead.result;
    delete resultForRead.embedded_region_note;
    if (modeForRead === "content") {
      const unreadForRead = unreadEmbeddedRegionsForServiceWorker(topForRead, entriesForRead);
      if (unreadForRead.length) {
        resultForRead.embedded_cross_origin_regions = unreadForRead;
        const rulesForRead = embeddedRegionRulesForServiceWorker();
        const noteForRead = rulesForRead && typeof rulesForRead.describeReadNote === "function" ? rulesForRead.describeReadNote(unreadForRead) : "";
        if (noteForRead) resultForRead.text = String(resultForRead.text || "") + "\n\n" + noteForRead;
      } else {
        delete resultForRead.embedded_cross_origin_regions;
      }
    }
    return { ok: true, result: resultForRead };
  })();
}

// A page_act, or a page_observe with within or after, whose refs belong to one frame's copy: runs
// it in that frame. A click there can still load a new top page, which is reported the way any
// navigation is; when only the frame loads a new document, the result says so and lists the page
// as it is now.
function runInFrameForServiceWorker(tabIdForFrame, chatIdForFrame, slotForFrame, messageForFrame) {
  return (async function () {
    const toolForFrame = messageForFrame.tool;
    const argsForFrame = messageForFrame.args || {};
    const identityForFrame = runIdentityForServiceWorker(messageForFrame);
    const entryForFrame = await frameCopiesForServiceWorker.entryForSlot(tabIdForFrame, slotForFrame);
    if (!entryForFrame) {
      return { ok: true, result: { ok: false, error: "This ref belongs to an embedded frame that has since reloaded or closed, so it points at nothing now. Call page_observe for the current refs." } };
    }
    if (toolForFrame === "page_act") {
      const placementForFrame = await frameCopiesForServiceWorker.placementOfFrame(tabIdForFrame, entryForFrame.frameId);
      if (!placementForFrame) {
        return { ok: true, result: { ok: false, error: "The embedded frame this ref belongs to is no longer shown on the page. Call page_observe for the current refs." } };
      }
      if (placementForFrame.payment) {
        const refusalForFrame = frameRulesForServiceWorker.paymentFrameRefusal(argsForFrame);
        if (refusalForFrame) {
          return { ok: true, result: { ok: false, action: String(argsForFrame.action || ""), refused: "payment_frame", error: refusalForFrame } };
        }
      }
    }
    if (identityForFrame.runId != null && stoppedPageToolRunsForServiceWorker.has(identityForFrame.runId)) {
      return { ok: true, result: { ok: false, cancelled: true, error: "Cancelled" } };
    }
    const isActForFrame = toolForFrame === "page_act";
    const tabBeforeForFrame = isActForFrame ? await getTabByIdForServiceWorker(tabIdForFrame) : null;
    const urlBeforeForFrame = (tabBeforeForFrame && tabBeforeForFrame.url) || "";
    let topLoadUrlForFrame = null;
    const loadWatcherForFrame = isActForFrame ? function (updatedTabIdForFrame, changeInfoForFrame) {
      if (updatedTabIdForFrame === tabIdForFrame && changeInfoForFrame && changeInfoForFrame.status === "loading") {
        topLoadUrlForFrame = changeInfoForFrame.url || topLoadUrlForFrame || "";
      }
    } : null;
    if (loadWatcherForFrame) chrome.tabs.onUpdated.addListener(loadWatcherForFrame);
    const openedWatchForFrame = isActForFrame ? watchTabsOpenedByActionForServiceWorker(tabIdForFrame) : null;
    let answerForFrame;
    try {
      answerForFrame = await frameCopiesForServiceWorker.callFrame(tabIdForFrame, entryForFrame, Object.assign({}, identityForFrame, {
        action: "runDelegatedPageTool",
        tool: toolForFrame,
        args: argsForFrame,
        chatId: chatIdForFrame
      }), isActForFrame ? FRAME_ACT_TIMEOUT_MS_FOR_SERVICE_WORKER : FRAME_READ_TIMEOUT_MS_FOR_SERVICE_WORKER);
    } finally {
      if (loadWatcherForFrame) {
        try { chrome.tabs.onUpdated.removeListener(loadWatcherForFrame); } catch (eRemoveWatchForFrame) { /* ignore */ }
      }
    }
    const extraForFrame = Object.assign({}, identityForFrame);
    if (isActForFrame) {
      let tabAfterForFrame = null;
      if (topLoadUrlForFrame === null && !answerForFrame.ok && answerForFrame.gone) tabAfterForFrame = await getTabByIdForServiceWorker(tabIdForFrame);
      const topMovedForFrame = topLoadUrlForFrame !== null
        || (tabAfterForFrame && (tabAfterForFrame.status === "loading" || (tabAfterForFrame.url && tabAfterForFrame.url !== urlBeforeForFrame)));
      if (topMovedForFrame) {
        const landedForFrame = await settleAndObserveLandedPageForServiceWorker(
          tabIdForFrame, chatIdForFrame, String(argsForFrame.action || "action"),
          topLoadUrlForFrame || (tabAfterForFrame && tabAfterForFrame.url) || "",
          { resp: answerForFrame.ok ? answerForFrame.result : null, replyImpossible: !answerForFrame.ok }
        );
        return attachOpenedTabsForServiceWorker(openedWatchForFrame, { ok: true, result: landedForFrame });
      }
      if (!answerForFrame.ok && answerForFrame.gone) {
        const freshForFrame = await runMergedObserveForServiceWorker(tabIdForFrame, chatIdForFrame, {}, extraForFrame);
        const tabNowForFrame = await getTabByIdForServiceWorker(tabIdForFrame);
        return attachOpenedTabsForServiceWorker(openedWatchForFrame, {
          ok: true,
          result: {
            ok: true,
            action: String(argsForFrame.action || ""),
            navigated: true,
            frame_navigated: true,
            url: (tabNowForFrame && tabNowForFrame.url) || urlBeforeForFrame,
            note: "The embedded frame loaded a new page after this action, so the refs it had are gone. landed_page lists the page as it is now.",
            landed_page: freshForFrame && freshForFrame.ok ? freshForFrame.result : null
          }
        });
      }
    }
    if (!answerForFrame.ok) {
      if (openedWatchForFrame) openedWatchForFrame.stop();
      return { ok: true, result: { ok: false, error: answerForFrame.error || "The embedded frame could not be reached." } };
    }
    return attachOpenedTabsForServiceWorker(openedWatchForFrame, { ok: true, result: answerForFrame.result });
  })();
}

// A look whose listed refs include a frame's: the top frame captures the screen and boxes its own
// refs, and each frame boxes its own, which are moved into the top window and kept only where
// they show. A frame's controls are not measured as obstacles, so a tag may sit closer to one.
function runMergedLookForServiceWorker(tabIdForLook, chatIdForLook, argsForLook, extraForLook) {
  return (async function () {
    const safeArgsForLook = argsForLook || {};
    const refsForLook = Array.isArray(safeArgsForLook.refs) ? safeArgsForLook.refs : [];
    const topRefsForLook = [];
    const refsBySlotForLook = new Map();
    refsForLook.forEach(function (refForLook) {
      const slotForLook = frameRulesForServiceWorker.slotForRef(refForLook);
      if (!slotForLook) { topRefsForLook.push(refForLook); return; }
      if (!refsBySlotForLook.has(slotForLook)) refsBySlotForLook.set(slotForLook, []);
      refsBySlotForLook.get(slotForLook).push(refForLook);
    });
    const focusRefForLook = Number(safeArgsForLook.focusRef);
    const focusSlotForLook = Number.isInteger(focusRefForLook) && focusRefForLook > 0 ? frameRulesForServiceWorker.slotForRef(focusRefForLook) : 0;
    if (focusSlotForLook && !refsBySlotForLook.has(focusSlotForLook)) refsBySlotForLook.set(focusSlotForLook, []);
    const topArgsForLook = Object.assign({}, safeArgsForLook, { refs: topRefsForLook });
    if (focusSlotForLook) delete topArgsForLook.focusRef;
    const baseForLook = await sendRunDelegatedPageToolForServiceWorker(tabIdForLook, "__page_look__", topArgsForLook, chatIdForLook, extraForLook);
    if (!baseForLook.ok || !baseForLook.result || baseForLook.result.ok === false) return baseForLook;
    const lookForLook = Object.assign({}, baseForLook.result);
    const labelsForLook = Array.isArray(lookForLook.labels) ? lookForLook.labels.slice() : [];
    for (const [slotForBoxes, slotRefsForBoxes] of refsBySlotForLook) {
      try {
        const entryForBoxes = await frameCopiesForServiceWorker.entryForSlot(tabIdForLook, slotForBoxes);
        if (!entryForBoxes) continue;
        const placementForBoxes = await frameCopiesForServiceWorker.placementOfFrame(tabIdForLook, entryForBoxes.frameId);
        if (!placementForBoxes || !placementForBoxes.placed) continue;
        const answerForBoxes = await frameCopiesForServiceWorker.callFrame(tabIdForLook, entryForBoxes, {
          action: "runDelegatedPageTool",
          tool: "__page_look_boxes__",
          args: { refs: slotRefsForBoxes, focusRef: focusSlotForLook === slotForBoxes ? focusRefForLook : undefined }
        }, FRAME_READ_TIMEOUT_MS_FOR_SERVICE_WORKER);
        if (!answerForBoxes.ok || !answerForBoxes.result || answerForBoxes.result.ok === false) continue;
        const viewportForBoxes = lookForLook.viewport || placementForBoxes.viewport;
        (answerForBoxes.result.labels || []).forEach(function (boxForPlace) {
          const placedForBox = frameRulesForServiceWorker.placeFrameBox(boxForPlace, placementForBoxes.offset, placementForBoxes.clip, viewportForBoxes);
          if (placedForBox) labelsForLook.push(placedForBox);
        });
        if (answerForBoxes.result.focus) {
          const placedFocusForBox = frameRulesForServiceWorker.placeFrameBox(answerForBoxes.result.focus, placementForBoxes.offset, placementForBoxes.clip, viewportForBoxes);
          if (placedFocusForBox) lookForLook.focus = { x: placedFocusForBox.x, y: placedFocusForBox.y, width: placedFocusForBox.width, height: placedFocusForBox.height };
        }
      } catch (eBoxesForLook) { /* that frame's controls are left unboxed */ }
    }
    lookForLook.labels = labelsForLook;
    return { ok: true, result: lookForLook };
  })();
}

// Trusted input from a frame's copy carries points in that frame's window. CDP dispatches in the
// top window, so each point is moved by the frame's offset, and refused when it lands outside the
// part of the frame that shows, where it would hit something else.
async function placeFrameInputForServiceWorker(tabIdForInput, frameIdForInput, paramsForInput) {
  const placementForInput = await frameCopiesForServiceWorker.placementOfFrame(tabIdForInput, frameIdForInput);
  if (!placementForInput) {
    return { ok: false, error: { code: "frame-not-found", message: "The embedded frame is no longer shown on the page, so trusted input cannot be aimed into it." } };
  }
  // Typing is refused in a payment frame before the call reaches it; this holds that line for
  // trusted input too, whatever asked for it.
  const inputActionForPayment = String(paramsForInput.action || "").toLowerCase();
  if (placementForInput.payment && (inputActionForPayment === "type"
      || (inputActionForPayment === "key" && frameRulesForServiceWorker.isTypingKeyCombo(paramsForInput.keys)))) {
    return { ok: false, error: { code: "payment-frame", message: frameRulesForServiceWorker.paymentFrameRefusal({ action: "type" }) } };
  }
  const placedParamsForInput = Object.assign({}, paramsForInput);
  const needsPointForInput = [["x", "y"], ["toX", "toY"]].some(function (pairForNeed) {
    return typeof paramsForInput[pairForNeed[0]] === "number" && typeof paramsForInput[pairForNeed[1]] === "number";
  });
  if (needsPointForInput && !placementForInput.placed) {
    return { ok: false, error: { code: "frame-not-placed", message: "The embedded frame's place on screen could not be told apart from another frame of the same size, so trusted input cannot be aimed into it." } };
  }
  const pairsForInput = [["x", "y"], ["toX", "toY"]];
  for (let pairIndexForInput = 0; pairIndexForInput < pairsForInput.length; pairIndexForInput++) {
    const xKeyForInput = pairsForInput[pairIndexForInput][0];
    const yKeyForInput = pairsForInput[pairIndexForInput][1];
    if (typeof paramsForInput[xKeyForInput] !== "number" || typeof paramsForInput[yKeyForInput] !== "number") continue;
    const pointForInput = frameRulesForServiceWorker.placeFramePoint(
      paramsForInput[xKeyForInput], paramsForInput[yKeyForInput], placementForInput.offset, placementForInput.clip, placementForInput.viewport
    );
    if (!pointForInput) {
      return { ok: false, error: { code: "frame-point-offscreen", message: "The control is outside the part of the embedded frame shown on screen, so a trusted click there would land on something else. Scroll it into view first." } };
    }
    placedParamsForInput[xKeyForInput] = pointForInput.x;
    placedParamsForInput[yKeyForInput] = pointForInput.y;
  }
  return { ok: true, params: placedParamsForInput, offset: placementForInput.offset || { x: 0, y: 0 } };
}

// The points in a trusted action's reply are moved back into the frame's window, which is what the
// frame's copy compares them with.
function unplaceFrameInputReplyForServiceWorker(replyForUnplace, offsetForUnplace) {
  if (!replyForUnplace || !offsetForUnplace || typeof replyForUnplace !== "object") return replyForUnplace;
  const outForUnplace = Object.assign({}, replyForUnplace);
  [["x", "y"], ["toX", "toY"]].forEach(function (pairForUnplace) {
    if (typeof outForUnplace[pairForUnplace[0]] === "number") outForUnplace[pairForUnplace[0]] -= offsetForUnplace.x;
    if (typeof outForUnplace[pairForUnplace[1]] === "number") outForUnplace[pairForUnplace[1]] -= offsetForUnplace.y;
  });
  if (outForUnplace.result && typeof outForUnplace.result === "object") {
    outForUnplace.result = unplaceFrameInputReplyForServiceWorker(outForUnplace.result, offsetForUnplace);
  }
  return outForUnplace;
}

// A page video call can take a minute or two: a look seeks up to 12 times. The offscreen document
// gives page_look 2 minutes, so a frame that hangs is given up on before that.
const PAGE_VIDEO_FRAME_TIMEOUT_MS_FOR_SERVICE_WORKER = 100000;

// The video tool's page_look and page_seek, for a player that may be embedded from another site
// (a YouTube or Vimeo player on a course page or a blog). The top frame lists its videos and the
// frames on screen. Frames are searched only when one that can hold a player is bigger than the top
// frame's largest video, or the index asks for more videos than the top frame has
// (frameRules.pageVideoNeedsFrames); otherwise the call goes to the top frame as before. Searched
// videos are numbered together, largest first, and the call runs where the chosen one is, with
// that frame's own index. The result names the frame's site in video.in_frame.
function runPageVideoAcrossFramesForServiceWorker(tabIdForVideo, chatIdForVideo, argsForVideo, extraForVideo) {
  return (async function () {
    const safeArgsForVideo = argsForVideo || {};
    const runTopForVideo = function (argsForTop) {
      return sendRunDelegatedPageToolForServiceWorker(tabIdForVideo, "__page_video__", argsForTop, chatIdForVideo, extraForVideo);
    };
    const listedForVideo = await runTopForVideo({ operation: "list" });
    const topListForVideo = listedForVideo.ok && listedForVideo.result && listedForVideo.result.ok ? listedForVideo.result : null;
    if (!topListForVideo || !frameRulesForServiceWorker.pageVideoNeedsFrames(topListForVideo, safeArgsForVideo.index)) {
      return runTopForVideo(safeArgsForVideo);
    }
    let framesForVideo = [];
    try {
      framesForVideo = await frameCopiesForServiceWorker.collectReadableFrames(tabIdForVideo, frameRulesForServiceWorker.mayHoldVideoPlayer);
    } catch (eCollectForVideo) { framesForVideo = []; }
    if (!framesForVideo.length) return runTopForVideo(safeArgsForVideo);
    const messageBaseForVideo = Object.assign(runIdentityForServiceWorker(extraForVideo), {
      action: "runDelegatedPageTool",
      tool: "__page_video__",
      chatId: chatIdForVideo
    });
    const answersForVideo = await Promise.all(framesForVideo.map(function (frameForList) {
      return frameCopiesForServiceWorker.callFrame(tabIdForVideo, frameForList,
        Object.assign({}, messageBaseForVideo, { args: { operation: "list" } }), FRAME_READ_TIMEOUT_MS_FOR_SERVICE_WORKER);
    }));
    const frameListsForVideo = answersForVideo.map(function (answerForList) {
      const resultForList = answerForList && answerForList.ok ? answerForList.result : null;
      return { videos: resultForList && resultForList.ok && Array.isArray(resultForList.videos) ? resultForList.videos : [] };
    });
    const pickedForVideo = frameRulesForServiceWorker.pickPageVideo(topListForVideo.videos, frameListsForVideo, safeArgsForVideo.index);
    if (pickedForVideo.error) return { ok: true, result: { ok: false, error: pickedForVideo.error } };
    const argsForChosen = Object.assign({}, safeArgsForVideo, { index: pickedForVideo.localIndex });
    let responseForVideo;
    let frameLabelForVideo = "";
    if (pickedForVideo.frameIndex < 0) {
      responseForVideo = await runTopForVideo(argsForChosen);
    } else {
      const frameForChosen = framesForVideo[pickedForVideo.frameIndex];
      frameLabelForVideo = frameRulesForServiceWorker.frameLabel(frameForChosen);
      const answerForChosen = await frameCopiesForServiceWorker.callFrame(tabIdForVideo, frameForChosen,
        Object.assign({}, messageBaseForVideo, { args: argsForChosen }), PAGE_VIDEO_FRAME_TIMEOUT_MS_FOR_SERVICE_WORKER);
      responseForVideo = answerForChosen.ok
        ? { ok: true, result: answerForChosen.result }
        : { ok: true, result: { ok: false, error: answerForChosen.error || "The embedded player could not be reached." } };
    }
    const resultForVideo = responseForVideo && responseForVideo.result;
    if (resultForVideo && resultForVideo.video && typeof resultForVideo.video === "object") {
      resultForVideo.video.index = pickedForVideo.index;
      resultForVideo.video.videos_on_page = pickedForVideo.count;
      if (frameLabelForVideo) resultForVideo.video.in_frame = frameLabelForVideo;
    }
    return responseForVideo;
  })();
}

// The delegate path's part for embedded frames. Returns a promise of the delegate response when
// the call is handled here: a page_act or page_observe naming a frame copy's refs runs in that frame
// (refs from two parts of the page are refused), a page_read merges the page's frames, a look
// over a frame's refs boxes them from that frame, and a page video call finds a player embedded in
// a frame. Returns null for everything else, which the usual path takes; page_observe merges frames
// in runMergedObserveForServiceWorker.
function runFrameAwarePageToolForServiceWorker(tabIdForAware, chatIdForAware, messageForAware) {
  if (!frameToolsAvailableForServiceWorker() || !messageForAware) return null;
  const toolForAware = messageForAware.tool;
  const argsForAware = messageForAware.args || {};
  const identityForAware = runIdentityForServiceWorker(messageForAware);
  if (toolForAware === "page_act" || toolForAware === "page_observe") {
    const routeForAware = frameRulesForServiceWorker.routeOfCall(toolForAware, argsForAware);
    if (routeForAware.error) return Promise.resolve({ ok: true, result: { ok: false, error: routeForAware.error } });
    if (routeForAware.slot > 0) return runInFrameForServiceWorker(tabIdForAware, chatIdForAware, routeForAware.slot, messageForAware);
    return null;
  }
  if (toolForAware === "page_read") {
    return runMergedReadForServiceWorker(tabIdForAware, chatIdForAware, argsForAware, identityForAware);
  }
  if (toolForAware === "__page_video__" && typeof frameRulesForServiceWorker.pageVideoNeedsFrames === "function") {
    return runPageVideoAcrossFramesForServiceWorker(tabIdForAware, chatIdForAware, argsForAware, identityForAware);
  }
  if (toolForAware === "__page_look__" && Array.isArray(argsForAware.refs) && (
    argsForAware.refs.some(function (refForLookRoute) { return frameRulesForServiceWorker.slotForRef(refForLookRoute) > 0; })
    || frameRulesForServiceWorker.slotForRef(argsForAware.focusRef) > 0
  )) {
    return runMergedLookForServiceWorker(tabIdForAware, chatIdForAware, argsForAware, identityForAware);
  }
  return null;
}

// Loads the content selector's helper into a tab's frames again, for a frame that appeared after
// selection mode turned on. Asks the top frame first, and does nothing once the mode is off there.
// Several frames reached at once make one load.
const selectorRefreshesForServiceWorker = new Map();
function refreshSelectorFramesForServiceWorker(tabIdForRefresh) {
  const pendingForRefresh = selectorRefreshesForServiceWorker.get(tabIdForRefresh);
  if (pendingForRefresh) return pendingForRefresh;
  const promiseForRefresh = (async function () {
    const stateForRefresh = await new Promise(function (resolveForState) {
      try {
        chrome.scripting.executeScript({
          target: { tabId: tabIdForRefresh, frameIds: [0] },
          func: function () {
            const nsForState = globalThis.ABChatContent;
            return !!(nsForState && nsForState.state && nsForState.state.isContentSelectorEnabled);
          }
        }, function (resultsForState) {
          if (chrome.runtime.lastError || !Array.isArray(resultsForState) || !resultsForState[0]) { resolveForState(false); return; }
          resolveForState(resultsForState[0].result === true);
        });
      } catch (eStateForRefresh) { resolveForState(false); }
    });
    if (!stateForRefresh) return { ok: false };
    return frameCopiesForServiceWorker.setSelectorInFrames(tabIdForRefresh, true);
  })();
  selectorRefreshesForServiceWorker.set(tabIdForRefresh, promiseForRefresh);
  const clearForRefresh = function () { selectorRefreshesForServiceWorker.delete(tabIdForRefresh); };
  promiseForRefresh.then(clearForRefresh, clearForRefresh);
  return promiseForRefresh;
}

// chatId -> initiatorTabId: the tab whose panel started the run. Unlike the target map above,
// this is fixed at run start and never changes when the agent switches tabs mid-run. It is
// used to stamp the stream's originatorTabId (so the live turn always renders in the panel
// that started it, not wherever the agent happens to be acting) and as the fallback target
// when the agent closes the tab it is currently acting on. Cleared on stream_end.
const offscreenRunInitiatorTabsForServiceWorker = new Map();

// chatId -> Set of tab ids the agent created via create_tab during this chat. This is the
// authorization boundary for close_tab: the agent may only close a tab it opened itself.
// Persisted in chrome.storage.session (survives an MV3 service-worker recycle, auto-clears on
// browser restart when tab ids are meaningless anyway); this in-memory copy is a fast cache.
const AGENT_CREATED_TABS_SESSION_PREFIX_FOR_SERVICE_WORKER = "abchatCreatedTabs:";

// Tell the CDP layer to keep the debugger attached across a navigation on any tab that is
// the target of an active offscreen run. Without this, the navigation force-detach (added to
// drop a stranded infobar when the LEGACY content-script loop dies on navigation) would also
// fire mid-run for the offscreen loop, which survives the navigation and still needs the
// session to drive the new page. The offscreen loop releases the lease itself at run end.
if (cdpAutomationForServiceWorker && typeof cdpAutomationForServiceWorker.setNavigationSurvivalPredicate === "function") {
  cdpAutomationForServiceWorker.setNavigationSurvivalPredicate(function (tabIdForSurvival) {
    if (typeof tabIdForSurvival !== "number") return false;
    let survivesForPredicate = false;
    offscreenRunTargetTabsForServiceWorker.forEach(function (targetTabIdForPredicate) {
      if (targetTabIdForPredicate === tabIdForSurvival) survivesForPredicate = true;
    });
    return survivesForPredicate;
  });
}

function updateStreamSnapshotForServiceWorker(eventForSnapshot, chatIdForSnapshot, payloadForSnapshot, senderTabIdForSnapshot) {
  const numericChatIdForSnapshot = Number(chatIdForSnapshot);
  if (!Number.isFinite(numericChatIdForSnapshot)) return;

  if (eventForSnapshot === "stream_end") {
    streamSnapshotsForServiceWorker.delete(numericChatIdForSnapshot);
    return;
  }

  let snapshotForUpdate = streamSnapshotsForServiceWorker.get(numericChatIdForSnapshot);
  if (!snapshotForUpdate) {
    snapshotForUpdate = {
      originatorTabId: senderTabIdForSnapshot,
      accText: "",
      toolCalls: [],
      toolStatuses: {},
      retryNotice: null
    };
    streamSnapshotsForServiceWorker.set(numericChatIdForSnapshot, snapshotForUpdate);
  }
  // Always refresh originatorTabId on each event in case the SW restarted
  // between events and the original sender id was lost.
  if (senderTabIdForSnapshot != null) {
    snapshotForUpdate.originatorTabId = senderTabIdForSnapshot;
  }

  if (eventForSnapshot === "stream_start") {
    snapshotForUpdate.accText = "";
    snapshotForUpdate.toolCalls = [];
    snapshotForUpdate.toolStatuses = {};
    snapshotForUpdate.retryNotice = null;
    return;
  }
  if (eventForSnapshot === "stream_text" && payloadForSnapshot && typeof payloadForSnapshot.accText === "string") {
    snapshotForUpdate.accText = payloadForSnapshot.accText;
    return;
  }
  if (eventForSnapshot === "stream_tool_steps" && payloadForSnapshot && Array.isArray(payloadForSnapshot.toolCalls)) {
    // tool_calls comes once per iteration on the originator; we replace
    // entirely so the snapshot mirrors the current iteration's chip row.
    snapshotForUpdate.toolCalls = payloadForSnapshot.toolCalls;
    // The names behind the calls' refs, so a page that catches up mid-run labels the steps too.
    snapshotForUpdate.refNames = payloadForSnapshot.refNames && typeof payloadForSnapshot.refNames === "object" ? payloadForSnapshot.refNames : {};
    snapshotForUpdate.toolStatuses = {};
    return;
  }
  if (eventForSnapshot === "stream_tool_step_status" && payloadForSnapshot && payloadForSnapshot.toolCallId) {
    snapshotForUpdate.toolStatuses[payloadForSnapshot.toolCallId] = {
      status: payloadForSnapshot.status,
      statusText: payloadForSnapshot.statusText || ""
    };
    return;
  }
  if (eventForSnapshot === "stream_retry_notice" && payloadForSnapshot) {
    snapshotForUpdate.retryNotice = {
      attempt: Number(payloadForSnapshot.attempt),
      maxAttempts: Number(payloadForSnapshot.maxAttempts)
    };
    return;
  }
  if (eventForSnapshot === "stream_message_persisted") {
    // Iteration boundary: the originator resets bubble text + tool chips for
    // the next iteration. Mirror that so a late-joining tab doesn't see stale
    // text/chips from a previous iteration.
    snapshotForUpdate.accText = "";
    snapshotForUpdate.toolCalls = [];
    snapshotForUpdate.toolStatuses = {};
    snapshotForUpdate.retryNotice = null;
    return;
  }
}

// Feature flag: when true, DB change notifications are broadcast via chrome.storage.local
// (storage.onChanged in content scripts) instead of chrome.tabs.sendMessage.
// Set to the same value in content/main.js.
const USE_STORAGE_BROADCAST_FOR_DB_SYNC = true;
const DB_CHANGE_SIGNAL_KEY_PREFIX_FOR_SERVICE_WORKER = 'abchat_db_sig_';

const dbOpMutationStoreMapForServiceWorker = {
  createChat:                   'chats',
  updateChat:                   'chats',
  deleteChat:                   'chats',
  deleteChatsOlderThan:         'chats',
  createMessage:                'chats',
  updateMessage:                'chats',
  bulkReplaceMessagesFromIndex: 'chats',
  createNote:                   'notes',
  createClip:                   'notes',
  updateNote:                   'notes',
  deleteNote:                   'notes',
  deleteClipsOlderThan:         'notes',
  createTask:                   'tasks',
  updateTask:                   'tasks',
  toggleTaskCompleted:          'tasks',
  deleteTask:                   'tasks',
  createQuestion:               'questions',
  updateQuestion:               'questions',
  deleteQuestion:               'questions',
  deleteQuestions:              'questions',
  // No extractors for these: an empty ops list makes the receiving panel reload its macro list,
  // which reads as many rows as it showed, 50 at a time.
  createMacro:                  'macros',
  updateMacro:                  'macros',
  deleteMacro:                  'macros',
  addMacroRun:                  'macros'
};

// Per-mutation extractors that turn the dbOp result + args into ops describing
// which record-level changes the receiver should apply.
//
// Op shape: { op: 'create' | 'update' | 'delete', id: <number> } | { op: 'bulk' }
//
// 'bulk' is a sentinel that tells receivers to fall back to a full-list
// refresh — used for multi-row mutations where a per-id payload would be
// either misleading (deleteChatsOlderThan) or unbounded.
//
// REGRESSION RISK: when a new mutating function is added to
// dbOpMutationStoreMapForServiceWorker above, also add an extractor here.
// Without one, the receiver sees an empty ops array and falls back to a full
// refresh (correct but slow); with one, the receiver applies the change
// surgically.
const dbOpRecordExtractorForServiceWorker = {
  createChat: function (resultForExtractor) {
    if (!resultForExtractor || resultForExtractor.id == null) return [];
    return [{ op: 'create', id: Number(resultForExtractor.id) }];
  },
  updateChat: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: idForExtractor }];
  },
  deleteChat: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'delete', id: idForExtractor }];
  },
  deleteChatsOlderThan: function () {
    // Multiple chat ids deleted at once; receivers fall back to full refresh.
    return [{ op: 'bulk' }];
  },
  createMessage: function (resultForExtractor, argsForExtractor) {
    // Affects the chat row (its updatedAt + derived summary). Receivers
    // only need a chat-level update; the active-chat re-render handles
    // per-message work downstream if the receiver is viewing the chat.
    var chatIdForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(chatIdForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: chatIdForExtractor }];
  },
  updateMessage: function (resultForExtractor) {
    if (!resultForExtractor || resultForExtractor.chatId == null) {
      return [{ op: 'bulk' }];
    }
    var chatIdForExtractor = Number(resultForExtractor.chatId);
    if (!Number.isFinite(chatIdForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: chatIdForExtractor }];
  },
  bulkReplaceMessagesFromIndex: function (resultForExtractor, argsForExtractor) {
    var chatIdForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(chatIdForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: chatIdForExtractor }];
  },
  createNote: function (resultForExtractor) {
    if (!resultForExtractor || resultForExtractor.id == null) return [];
    return [{ op: 'create', id: Number(resultForExtractor.id) }];
  },
  createClip: function (resultForExtractor) {
    // { clip, duplicate }. A duplicate added nothing, so receivers re-read that one row rather
    // than the whole list.
    var clipForExtractor = resultForExtractor && resultForExtractor.clip;
    if (!clipForExtractor || clipForExtractor.id == null) return [{ op: 'bulk' }];
    return [{ op: resultForExtractor.duplicate ? 'update' : 'create', id: Number(clipForExtractor.id) }];
  },
  updateNote: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: idForExtractor }];
  },
  deleteNote: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'delete', id: idForExtractor }];
  },
  deleteClipsOlderThan: function (resultForExtractor) {
    // The retention sweep deletes many clip rows at once. Emit per-id deletes when the impl
    // reported them so receivers can drop those rows surgically; fall back to a full refresh
    // when it did not.
    var deletedIdsForExtractor = (resultForExtractor && resultForExtractor.deletedIds) || [];
    if (!Array.isArray(deletedIdsForExtractor) || deletedIdsForExtractor.length === 0) {
      return [{ op: 'bulk' }];
    }
    return deletedIdsForExtractor.map(function (idForExtractor) {
      return { op: 'delete', id: Number(idForExtractor) };
    });
  },
  createTask: function (resultForExtractor) {
    if (!resultForExtractor || resultForExtractor.id == null) return [];
    return [{ op: 'create', id: Number(resultForExtractor.id) }];
  },
  updateTask: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: idForExtractor }];
  },
  toggleTaskCompleted: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: idForExtractor }];
  },
  deleteTask: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'delete', id: idForExtractor }];
  },
  createQuestion: function (resultForExtractor) {
    if (!resultForExtractor || resultForExtractor.id == null) return [];
    return [{ op: 'create', id: Number(resultForExtractor.id) }];
  },
  updateQuestion: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'update', id: idForExtractor }];
  },
  deleteQuestion: function (resultForExtractor, argsForExtractor) {
    var idForExtractor = Number(argsForExtractor[0]);
    if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
    return [{ op: 'delete', id: idForExtractor }];
  },
  deleteQuestions: function (resultForExtractor, argsForExtractor) {
    // Per-id ops; the MAX_OPS_PER_SIGNAL cap collapses oversized batches to
    // 'bulk' downstream, so no length check is needed here.
    var idsForExtractor = Array.isArray(argsForExtractor[0]) ? argsForExtractor[0] : null;
    if (!idsForExtractor) return [{ op: 'bulk' }];
    var opsForExtractor = [];
    for (var iForExtractor = 0; iForExtractor < idsForExtractor.length; iForExtractor++) {
      var idForExtractor = Number(idsForExtractor[iForExtractor]);
      if (!Number.isFinite(idForExtractor)) return [{ op: 'bulk' }];
      opsForExtractor.push({ op: 'delete', id: idForExtractor });
    }
    return opsForExtractor;
  }
};

// Cap on ops carried in a single coalesced signal. Beyond this the pending
// array is collapsed to a 'bulk' marker — receivers fall back to a full
// refresh, which is cheaper than serialising / applying hundreds of small
// ops individually.
const MAX_OPS_PER_SIGNAL_FOR_SERVICE_WORKER = 50;

function pruneRuntimeRequestCachesForServiceWorker() {
  const nowForServiceWorker = Date.now();
  runtimeRequestResponseCacheForServiceWorker.forEach((entryForServiceWorker, keyForServiceWorker) => {
    if (
      !entryForServiceWorker ||
      nowForServiceWorker - entryForServiceWorker.createdAtMs > runtimeRequestResponseCacheTtlMsForServiceWorker
    ) {
      runtimeRequestResponseCacheForServiceWorker.delete(keyForServiceWorker);
    }
  });
  runtimeRequestInflightForServiceWorker.forEach((entryForServiceWorker, keyForServiceWorker) => {
    if (
      !entryForServiceWorker ||
      nowForServiceWorker - entryForServiceWorker.createdAtMs > runtimeRequestInflightMaxAgeMsForServiceWorker
    ) {
      runtimeRequestInflightForServiceWorker.delete(keyForServiceWorker);
    }
  });
}

function buildRuntimeRequestKeyForServiceWorker(requestIdForServiceWorker, senderForServiceWorker) {
  const senderTabIdForServiceWorker =
    senderForServiceWorker &&
    senderForServiceWorker.tab &&
    typeof senderForServiceWorker.tab.id === "number"
      ? String(senderForServiceWorker.tab.id)
      : "na";
  const senderFrameIdForServiceWorker =
    senderForServiceWorker && typeof senderForServiceWorker.frameId === "number"
      ? String(senderForServiceWorker.frameId)
      : "na";
  const senderDocumentIdForServiceWorker =
    senderForServiceWorker && senderForServiceWorker.documentId
      ? String(senderForServiceWorker.documentId)
      : "na";
  return [
    requestIdForServiceWorker || "",
    senderTabIdForServiceWorker,
    senderFrameIdForServiceWorker,
    senderDocumentIdForServiceWorker
  ].join("|");
}

async function runActionOnTabForServiceWorker(tabForServiceWorker, actionForServiceWorker, sourceForServiceWorker, actionPayloadForServiceWorker) {
  if (!tabForServiceWorker || typeof tabForServiceWorker.id !== "number" || !actionForServiceWorker) {
    return {
      ok: false,
      error: "Invalid tab or action.",
      errorCode: errorCodesForServiceWorker.invalidRequest || "INVALID_REQUEST"
    };
  }

  if (!tabMessagingForServiceWorker.isSupportedUrl(tabForServiceWorker.url || "")) {
    return {
      ok: false,
      error: "This page does not allow extension scripts.",
      errorCode: errorCodesForServiceWorker.unsupportedUrl || "UNSUPPORTED_URL"
    };
  }

  const mappedToolForServiceWorker = toolRegistryForServiceWorker.getToolByAction(actionForServiceWorker);
  if (!mappedToolForServiceWorker) {
    return {
      ok: false,
      error: "Unknown action.",
      errorCode: errorCodesForServiceWorker.unknownAction || "UNKNOWN_ACTION"
    };
  }

  const globalSettingsForServiceWorker = await storageManagerForServiceWorker.getSettings();
  const isToolEnabledForServiceWorker = Boolean(
    globalSettingsForServiceWorker.enabledTools &&
      globalSettingsForServiceWorker.enabledTools[mappedToolForServiceWorker.id]
  );
  if (!isToolEnabledForServiceWorker) {
    return {
      ok: false,
      error: "Tool is disabled.",
      errorCode: errorCodesForServiceWorker.toolDisabled || "TOOL_DISABLED"
    };
  }

  return tabMessagingForServiceWorker.sendActionToTab(
    tabForServiceWorker.id,
    actionForServiceWorker,
    sourceForServiceWorker || "",
    actionPayloadForServiceWorker
  );
}

async function runActionOnActiveTabForServiceWorker(actionForServiceWorker, sourceForServiceWorker) {
  const activeTabForServiceWorker = await tabMessagingForServiceWorker.queryActiveTab();
  if (!activeTabForServiceWorker) {
    return { ok: false, error: "No active tab found." };
  }
  return runActionOnTabForServiceWorker(activeTabForServiceWorker, actionForServiceWorker, sourceForServiceWorker);
}

// The toolbar button and the keyboard shortcut (content/panelShortcut.js) both open and close the
// panel here. The shortcut passes { fromShortcut: true }, and ui/floatingPanel.js then moves the
// cursor into the chat box on open and back to the page on close.
async function toggleFloatingPanelFromActionButtonForServiceWorker(tabForServiceWorker, togglePayloadForServiceWorker) {
  if (!tabForServiceWorker || typeof tabForServiceWorker.id !== "number") {
    return;
  }
  if (!tabMessagingForServiceWorker.isSupportedUrl(tabForServiceWorker.url || "")) {
    return;
  }

  const didInjectForServiceWorker = await tabMessagingForServiceWorker.ensureContentInjected(tabForServiceWorker.id);
  if (!didInjectForServiceWorker) {
    return;
  }

  const isReadyForServiceWorker = await tabMessagingForServiceWorker.checkContentReady(
    tabForServiceWorker.id,
    5
  );
  if (!isReadyForServiceWorker) {
    return;
  }

  const fromShortcutForServiceWorker = Boolean(togglePayloadForServiceWorker && togglePayloadForServiceWorker.fromShortcut);
  await tabMessagingForServiceWorker.sendActionToTab(
    tabForServiceWorker.id,
    actionsForServiceWorker.toggleFloatingPanel || "toggleFloatingPanel",
    fromShortcutForServiceWorker ? "shortcut" : "actionButton",
    { fromShortcut: fromShortcutForServiceWorker }
  );
}

async function getTabByIdForServiceWorker(tabIdForServiceWorker) {
  return new Promise((resolveForServiceWorker) => {
    if (typeof tabIdForServiceWorker !== "number") {
      resolveForServiceWorker(null);
      return;
    }

    chrome.tabs.get(tabIdForServiceWorker, (tabForServiceWorker) => {
      if (chrome.runtime.lastError || !tabForServiceWorker) {
        resolveForServiceWorker(null);
        return;
      }
      resolveForServiceWorker(tabForServiceWorker);
    });
  });
}

// How the agent's tab tools name a tab to the model. A tab that no longer exists is named by id
// with closed:true, so the model is not handed a title for a tab it cannot reach.
async function describeTabForServiceWorker(tabIdForDescribe) {
  if (typeof tabIdForDescribe !== "number" || !Number.isFinite(tabIdForDescribe)) return null;
  const tabForDescribe = await getTabByIdForServiceWorker(tabIdForDescribe);
  if (!tabForDescribe) return { id: tabIdForDescribe, closed: true };
  return {
    id: tabIdForDescribe,
    title: String(tabForDescribe.title || ""),
    url: String(tabForDescribe.url || tabForDescribe.pendingUrl || "")
  };
}

// A tab id the offscreen loop sent with a tab tool call. The loop's run state is authoritative,
// and the worker's own map is the fallback, since a worker recycle wipes the map mid-run.
function runTabIdForServiceWorker(valueForRunTab, mapForRunTab, chatIdForRunTab) {
  if (typeof valueForRunTab === "number" && Number.isFinite(valueForRunTab)) return valueForRunTab;
  if (Number.isFinite(chatIdForRunTab) && mapForRunTab.has(chatIdForRunTab)) return mapForRunTab.get(chatIdForRunTab);
  return null;
}

// A click can open a tab (a link with target="_blank", window.open), and Chrome usually brings it
// to the front. The run's page tools stay on the tab they were acting on, so the model has to be
// told, or it reads that unchanged page as a click that did nothing and clicks again. This watches
// for tabs the acting tab opens during one call. finish() stops watching and resolves the facts the
// agent loop reads from a result's _openedTabs, or null when no tab opened.
// How many of these watches are listening now. The guided-step move keeps its own onCreated
// listener for good, so the tabs browser suite reads this count, not hasListeners(), to know each
// watch stopped.
var openedTabWatchesListeningForServiceWorker = 0;
function watchTabsOpenedByActionForServiceWorker(openerTabIdForWatch) {
  const openedIdsForWatch = [];
  let watchingForWatch = false;
  const onCreatedForWatch = function (tabForWatch) {
    if (tabForWatch && tabForWatch.openerTabId === openerTabIdForWatch && typeof tabForWatch.id === "number") {
      openedIdsForWatch.push(tabForWatch.id);
    }
  };
  try {
    chrome.tabs.onCreated.addListener(onCreatedForWatch);
    watchingForWatch = true;
    openedTabWatchesListeningForServiceWorker += 1;
  } catch (eAddForWatch) { /* no tabs API: nothing to watch */ }
  const stopForWatch = function () {
    if (!watchingForWatch) return;
    watchingForWatch = false;
    openedTabWatchesListeningForServiceWorker -= 1;
    try { chrome.tabs.onCreated.removeListener(onCreatedForWatch); } catch (eRemoveForWatch) { /* ignore */ }
  };
  return {
    stop: stopForWatch,
    finish: async function () {
      stopForWatch();
      if (!openedIdsForWatch.length) return null;
      const openedForWatch = [];
      for (const openedIdForWatch of openedIdsForWatch) {
        const openedTabForWatch = await getTabByIdForServiceWorker(openedIdForWatch);
        // A popup that has already closed itself is nothing the model can switch to.
        if (!openedTabForWatch) continue;
        openedForWatch.push({
          id: openedIdForWatch,
          title: String(openedTabForWatch.title || ""),
          url: String(openedTabForWatch.url || openedTabForWatch.pendingUrl || ""),
          active: Boolean(openedTabForWatch.active)
        });
      }
      if (!openedForWatch.length) return null;
      const actingTabForWatch = await getTabByIdForServiceWorker(openerTabIdForWatch);
      return {
        tabs: openedForWatch,
        actingTabInFront: actingTabForWatch ? Boolean(actingTabForWatch.active) : null
      };
    }
  };
}

// Adds what a watch saw to a delegated page tool's response. Resolves the response unchanged when
// no tab opened or the call failed before the page answered.
function attachOpenedTabsForServiceWorker(watchForAttach, responseForAttach) {
  if (!watchForAttach) return Promise.resolve(responseForAttach);
  return watchForAttach.finish().then(function (openedForAttach) {
    if (openedForAttach && responseForAttach && responseForAttach.ok === true
        && responseForAttach.result && typeof responseForAttach.result === "object") {
      return Object.assign({}, responseForAttach, {
        result: Object.assign({}, responseForAttach.result, { _openedTabs: openedForAttach })
      });
    }
    return responseForAttach;
  }, function () {
    return responseForAttach;
  });
}

async function queryTabsForServiceWorker(queryInfoForServiceWorker) {
  return new Promise((resolveForServiceWorker) => {
    chrome.tabs.query(queryInfoForServiceWorker, (tabsForServiceWorker) => {
      resolveForServiceWorker(Array.isArray(tabsForServiceWorker) ? tabsForServiceWorker : []);
    });
  });
}

// ---- Agent-created tab tracking (close_tab authorization boundary) ----
// The set of tab ids the agent opened via create_tab is kept per-chat in chrome.storage.session
// so it survives an MV3 service-worker recycle and spans multiple turns of the same chat, while
// auto-clearing on browser restart (when the ids are meaningless anyway).

function createdTabsSessionKeyForServiceWorker(chatIdForKey) {
  return AGENT_CREATED_TABS_SESSION_PREFIX_FOR_SERVICE_WORKER + String(chatIdForKey);
}

function getAgentCreatedTabsForServiceWorker(chatIdForGet) {
  return new Promise(function (resolveForGet) {
    const keyForGet = createdTabsSessionKeyForServiceWorker(chatIdForGet);
    try {
      chrome.storage.session.get(keyForGet, function (storedForGet) {
        if (chrome.runtime.lastError) { resolveForGet([]); return; }
        const arrForGet = storedForGet && Array.isArray(storedForGet[keyForGet]) ? storedForGet[keyForGet] : [];
        resolveForGet(arrForGet.filter(function (idForGet) { return typeof idForGet === "number"; }));
      });
    } catch (eForGet) { resolveForGet([]); }
  });
}

function setAgentCreatedTabsForServiceWorker(chatIdForSet, tabIdsForSet) {
  return new Promise(function (resolveForSet) {
    const keyForSet = createdTabsSessionKeyForServiceWorker(chatIdForSet);
    const payloadForSet = {};
    payloadForSet[keyForSet] = tabIdsForSet;
    try {
      chrome.storage.session.set(payloadForSet, function () { void chrome.runtime.lastError; resolveForSet(); });
    } catch (eForSet) { resolveForSet(); }
  });
}

async function addAgentCreatedTabForServiceWorker(chatIdForAdd, tabIdForAdd) {
  const existingForAdd = await getAgentCreatedTabsForServiceWorker(chatIdForAdd);
  if (existingForAdd.indexOf(tabIdForAdd) === -1) {
    existingForAdd.push(tabIdForAdd);
    await setAgentCreatedTabsForServiceWorker(chatIdForAdd, existingForAdd);
  }
}

async function removeAgentCreatedTabForServiceWorker(chatIdForRemove, tabIdForRemove) {
  const existingForRemove = await getAgentCreatedTabsForServiceWorker(chatIdForRemove);
  const filteredForRemove = existingForRemove.filter(function (idForRemove) { return idForRemove !== tabIdForRemove; });
  if (filteredForRemove.length !== existingForRemove.length) {
    await setAgentCreatedTabsForServiceWorker(chatIdForRemove, filteredForRemove);
  }
}

// How long switch_tab / create_tab waits for the target tab's panel to confirm it is showing the
// run before returning. The panel may still be initializing right after injection, so this must
// cover a boot window; on timeout the tool returns panel_showing_chat:false and proceeds.
const PANEL_FOLLOW_CONFIRM_TIMEOUT_MS_FOR_SERVICE_WORKER = 3000;

// After the agent foregrounds a tab (switch_tab / create_tab active), force that tab's panel open
// and drive it to the ongoing run so the user sees the agent working there instead of a blank/
// new-chat panel. Resolves with { showing } once the panel confirms it is displaying that chat
// (or on timeout), so the calling tool can gate the next action on the run being visible. The
// panel buffers the request if it arrives before its runtime finished initializing.
function followRunInTabForServiceWorker(tabIdForFollow, chatIdForFollow) {
  return new Promise(function (resolveFollow) {
    if (typeof tabIdForFollow !== "number" || !Number.isFinite(Number(chatIdForFollow))) {
      resolveFollow({ showing: false });
      return;
    }
    var settledFollow = false;
    var timerFollow = setTimeout(function () {
      if (settledFollow) return;
      settledFollow = true;
      resolveFollow({ showing: false, timedOut: true });
    }, PANEL_FOLLOW_CONFIRM_TIMEOUT_MS_FOR_SERVICE_WORKER);
    (async function () {
      try {
        if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
          await tabMessagingForServiceWorker.ensureContentInjected(tabIdForFollow);
        }
      } catch (eInjectForFollow) { /* best effort: still try to message an already-injected tab */ }
      try {
        chrome.tabs.sendMessage(
          tabIdForFollow,
          { action: "abchatFollowRunInPanel", chatId: Number(chatIdForFollow), forceOpen: true }, { frameId: 0 },
          function (respForFollow) {
            void chrome.runtime.lastError;
            if (settledFollow) return;
            settledFollow = true;
            clearTimeout(timerFollow);
            resolveFollow({ showing: !!(respForFollow && respForFollow.showing) });
          }
        );
      } catch (eSendForFollow) {
        if (settledFollow) return;
        settledFollow = true;
        clearTimeout(timerFollow);
        resolveFollow({ showing: false });
      }
    })();
  });
}

// A click/press can spawn an async navigation that begins just AFTER the synthetic action
// returns its snapshot; hold the page_act result this long to catch it before finishing. Most
// navigations (native submit, plain links) fire quickly, so a short window suffices...
const POST_ACTION_NAV_GRACE_MS_FOR_SERVICE_WORKER = 400;
// ...but a submit-like click (auth/checkout button, a link, an Enter-press) can trigger a
// JS-driven redirect that fires well after the action returns (e.g. a form with action="" that
// navigates from a click handler, or a "Signing in…" delay), so those get a much longer window.
// The cost is only paid when such a click does NOT navigate; a real navigation resolves as soon
// as it starts.
const POST_ACTION_NAV_GRACE_SUBMIT_MS_FOR_SERVICE_WORKER = 3000;
// Cap on waiting for a navigated page to reach "complete" before observing the landed page.
const LANDED_PAGE_SETTLE_TIMEOUT_MS_FOR_SERVICE_WORKER = 6000;
// When the action opened a dialog but the first landed observation caught too few of its controls
// (a modal still mid-render: its fields are in the DOM but not yet visible, so only the wrapper is
// returned), wait and observe again so the modal's fields land in the same result instead of
// forcing the model to re-observe. Retries are bounded in count and delay, break early once the
// modal has populated, and never downgrade a richer snapshot to a poorer one.
const LANDED_DIALOG_RETRY_DELAY_MS_FOR_SERVICE_WORKER = 350;
const LANDED_DIALOG_MAX_RETRIES_FOR_SERVICE_WORKER = 2;
// A populated interactive modal returns its wrapper plus its fields/buttons; catching fewer than
// this many controls inside the open dialog means it is still rendering, so re-observe. A modal
// genuinely smaller than this costs at most the bounded extra waits and then proceeds.
const LANDED_DIALOG_MIN_CONTROLS_FOR_SERVICE_WORKER = 3;

// Labels that read like a form submission or navigation, used to decide whether a click warrants
// the longer post-action navigation grace window.
const NAV_INTENT_NAME_RE_FOR_SERVICE_WORKER = /(sign[\s-]?in|log[\s-]?in|log[\s-]?on|login|sign[\s-]?up|sign[\s-]?out|log[\s-]?out|submit|continue|proceed|check[\s-]?out|place[\s-]?order|\bpay\b|\bnext\b|\bgo\b)/i;

// How long to hold a page_act click/press result waiting for a possible navigation. Returns 0
// for actions that never navigate. Extends the window for links, Enter-presses, and buttons whose
// label reads like a submission, where a JS-driven redirect can land after the action returns.
function computeNavGraceMsForServiceWorker(toolForGrace, argsForGrace, respForGrace) {
  if (toolForGrace !== "page_act") return 0;
  const actionForGrace = String((argsForGrace && argsForGrace.action) || "");
  if (actionForGrace !== "click" && actionForGrace !== "press") return 0;
  if (actionForGrace === "press") {
    const keysForGrace = String((argsForGrace && argsForGrace.keys) || "");
    return /enter/i.test(keysForGrace)
      ? POST_ACTION_NAV_GRACE_SUBMIT_MS_FOR_SERVICE_WORKER
      : POST_ACTION_NAV_GRACE_MS_FOR_SERVICE_WORKER;
  }
  const refForGrace = Number(argsForGrace && argsForGrace.ref);
  const itemsForGrace = (respForGrace && Array.isArray(respForGrace.items)) ? respForGrace.items : [];
  let actedItemForGrace = null;
  for (let iGrace = 0; iGrace < itemsForGrace.length; iGrace++) {
    if (itemsForGrace[iGrace] && Number(itemsForGrace[iGrace].ref) === refForGrace) { actedItemForGrace = itemsForGrace[iGrace]; break; }
  }
  if (actedItemForGrace) {
    if (String(actedItemForGrace.role || "") === "link") return POST_ACTION_NAV_GRACE_SUBMIT_MS_FOR_SERVICE_WORKER;
    if (NAV_INTENT_NAME_RE_FOR_SERVICE_WORKER.test(String(actedItemForGrace.name || ""))) return POST_ACTION_NAV_GRACE_SUBMIT_MS_FOR_SERVICE_WORKER;
  }
  return POST_ACTION_NAV_GRACE_MS_FOR_SERVICE_WORKER;
}

// After a page_act navigates the tab, wait for the landed page to finish loading and run a fresh
// page_observe on it, so the model sees the outcome of its action directly instead of a
// pre-navigation snapshot (or having to re-read a possibly still-loading page itself). Bounded
// by LANDED_PAGE_SETTLE_TIMEOUT; resolves with a page_act-shaped result carrying the landed
// observation (or a null landed_page + a note to observe manually if it could not be captured).
var PRE_NAV_REPLY_WAIT_MS_FOR_SERVICE_WORKER = 500;
var PRE_NAV_REPLY_POLL_MS_FOR_SERVICE_WORKER = 25;

// The in-page action's reply normally lands while the landed page is still being observed, but on
// a fast SPA route change the observe can win the race and the commit evidence would be dropped.
// Wait briefly for it. Costs nothing in the two common cases: the reply already arrived, or the
// port closed (a real document teardown), where no reply can ever come.
function waitForPreNavReplyForServiceWorker(holderForWait) {
  return new Promise(function (resolveForWait) {
    if (!holderForWait || holderForWait.resp || holderForWait.replyImpossible) { resolveForWait(); return; }
    var startedForWait = Date.now();
    (function pollForWait() {
      if (holderForWait.resp || holderForWait.replyImpossible) { resolveForWait(); return; }
      if (Date.now() - startedForWait >= PRE_NAV_REPLY_WAIT_MS_FOR_SERVICE_WORKER) { resolveForWait(); return; }
      setTimeout(pollForWait, PRE_NAV_REPLY_POLL_MS_FOR_SERVICE_WORKER);
    })();
  });
}

// preNavHolderForSettle is a mutable { resp } holder, not a value: the in-page action usually
// has not replied yet when a navigation is detected, so .resp is read at result-build time
// (after this function's own load wait and observe round-trip) to give that reply time to land.
function settleAndObserveLandedPageForServiceWorker(tabIdForSettle, chatIdForSettle, actionLabelForSettle, newUrlForSettle, preNavHolderForSettle) {
  return new Promise(function (resolveForSettle) {
    var settleDoneForSettle = false;
    var settleTimerForSettle = null;
    var loadWatcherForSettle = null;
    var cleanupSettleForSettle = function () {
      if (settleTimerForSettle) { clearTimeout(settleTimerForSettle); settleTimerForSettle = null; }
      if (loadWatcherForSettle) {
        try { chrome.tabs.onUpdated.removeListener(loadWatcherForSettle); } catch (eRemoveLoadForSettle) { /* ignore */ }
        loadWatcherForSettle = null;
      }
    };
    var observeLandedForSettle = function () {
      if (settleDoneForSettle) return;
      settleDoneForSettle = true;
      cleanupSettleForSettle();
      (async function () {
        var landedUrlForSettle = newUrlForSettle || "";
        try {
          var tabNowForSettle = await getTabByIdForServiceWorker(tabIdForSettle);
          if (tabNowForSettle && tabNowForSettle.url) landedUrlForSettle = tabNowForSettle.url;
          if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
            await tabMessagingForServiceWorker.ensureContentInjected(tabIdForSettle);
          }
        } catch (eInjectForSettle) { /* best effort */ }
        var observeOnceForSettle = function () {
          return new Promise(function (resolveObserveForSettle) {
            chrome.tabs.sendMessage(
              tabIdForSettle,
              { action: "runDelegatedPageTool", tool: "page_observe", args: {}, chatId: chatIdForSettle }, { frameId: 0 },
              function (observeRespForSettle) {
                resolveObserveForSettle((!chrome.runtime.lastError && observeRespForSettle && observeRespForSettle.ok === true)
                  ? observeRespForSettle
                  : null);
              }
            );
          });
        };
        (async function () {
            var landedObserveForSettle = await observeOnceForSettle();
            await waitForPreNavReplyForServiceWorker(preNavHolderForSettle);
            // A modal that opened during this action is often still rendering when the first
            // observation runs: its fields exist in the DOM but are not yet visible, so the snapshot
            // catches only the dialog wrapper (a tiny open_dialog_controls). When the action itself
            // reported a dialog opened, re-observe until the modal's controls have populated, keeping
            // the richest snapshot so the model gets the fields in this same result rather than
            // re-observing itself. Bounded in attempts and delay; a normally populated modal (or a
            // genuinely tiny one) breaks out immediately or after one short wait.
            var preNavForDialogCheck = preNavHolderForSettle ? preNavHolderForSettle.resp : null;
            var actionOpenedDialogForSettle = !!(preNavForDialogCheck && preNavForDialogCheck.dialogs &&
              preNavForDialogCheck.dialogs.opened && preNavForDialogCheck.dialogs.opened.length);
            var dialogControlsCountForSettle = function (obsForCount) {
              return (obsForCount && obsForCount.open_dialog === true && typeof obsForCount.open_dialog_controls === "number")
                ? obsForCount.open_dialog_controls : 0;
            };
            if (actionOpenedDialogForSettle) {
              var dialogRetriesForSettle = 0;
              while (dialogRetriesForSettle < LANDED_DIALOG_MAX_RETRIES_FOR_SERVICE_WORKER &&
                     dialogControlsCountForSettle(landedObserveForSettle) < LANDED_DIALOG_MIN_CONTROLS_FOR_SERVICE_WORKER) {
                dialogRetriesForSettle++;
                await new Promise(function (rDelayForSettle) { setTimeout(rDelayForSettle, LANDED_DIALOG_RETRY_DELAY_MS_FOR_SERVICE_WORKER); });
                var retryObserveForSettle = await observeOnceForSettle();
                // Never downgrade: keep whichever snapshot captured the most modal controls, and a
                // valid snapshot over a null one.
                if (retryObserveForSettle && (!landedObserveForSettle ||
                    dialogControlsCountForSettle(retryObserveForSettle) > dialogControlsCountForSettle(landedObserveForSettle))) {
                  landedObserveForSettle = retryObserveForSettle;
                }
              }
            }
            var navResultForSettle = {
              ok: true,
              action: actionLabelForSettle,
              navigated: true,
              url: landedUrlForSettle,
              navigated_note: "The " + actionLabelForSettle + " navigated the page to " + (landedUrlForSettle ? '"' + landedUrlForSettle + '"' : "a new URL") + ". This is NOT a failure. " + (landedObserveForSettle
                ? "A fresh observation of the landed page is in landed_page below; use it to confirm the outcome before your next action."
                : "The landed page could not be auto-observed; call page_observe or page_read yourself to confirm the outcome."),
              landed_page: landedObserveForSettle
            };
            // When the action completed in the page before the navigation was detected (an SPA
            // route change, or a redirect inside the grace window), its result already answered
            // "did this commit?" and we would otherwise throw that away and replace it with a
            // landed observation taken mid-teardown. Carry over only the fields that still
            // describe the ACTION: dialogs closed/opened, and what became of the acted control.
            // Deliberately NOT items/counts/returned/truncated, which describe the pre-navigation
            // snapshot the model no longer sees and must not reason about.
            var preNavResultForSettle = preNavHolderForSettle ? preNavHolderForSettle.resp : null;
            if (preNavResultForSettle) {
              if (preNavResultForSettle.acted) navResultForSettle.acted = preNavResultForSettle.acted;
              if (preNavResultForSettle.effect) navResultForSettle.effect = preNavResultForSettle.effect;
              var preDialogsForSettle = preNavResultForSettle.dialogs;
              if (preDialogsForSettle) {
                // The action's dialog read happened BEFORE this navigation completed, so the two
                // halves of it are not equally trustworthy. "closed" and "opened" are positive
                // observations: a dialog really was gone, or really did appear. "still_open" is
                // not: a modal being dismissed is routinely still in the DOM at read time (X's
                // Edit profile modal is still half-present even in the landed observation below),
                // so reporting it would tell the model the form rejected its input when the
                // commit actually succeeded. Keep the positive halves, drop the claim we cannot
                // support, and say the final state is unknown.
                var navDialogsForSettle = { before: preDialogsForSettle.before };
                if (preDialogsForSettle.closed && preDialogsForSettle.closed.length) {
                  navDialogsForSettle.closed = preDialogsForSettle.closed;
                }
                if (preDialogsForSettle.opened && preDialogsForSettle.opened.length) {
                  navDialogsForSettle.opened = preDialogsForSettle.opened;
                }
                var unresolvedForSettle = preDialogsForSettle.still_open && preDialogsForSettle.still_open.length;
                if (unresolvedForSettle) navDialogsForSettle.final_state_unknown = true;
                navResultForSettle.dialogs = navDialogsForSettle;

                if (navDialogsForSettle.closed) {
                  navResultForSettle.navigated_note += " Before navigating, the action closed "
                    + navDialogsForSettle.closed.length + " dialog" + (navDialogsForSettle.closed.length === 1 ? "" : "s")
                    + " (" + navDialogsForSettle.closed.map(function (dForSettle) { return '"' + (dForSettle.label || dForSettle.role) + '"'; }).join(", ")
                    + "): this is the commit you intended landing, so treat the save as SUCCESSFUL and the task as done."
                    + " The field values you set were preserved in the modal and are shown in landed_page above; if you"
                    + " need to confirm, read the field value there. Do NOT re-verify by page_read find_text for the value"
                    + " you typed: a saved value is routinely displayed reformatted (a URL shown scheme-stripped, truncated,"
                    + " masked), so a text search for what you typed will miss it even though the save worked.";
                } else if (unresolvedForSettle) {
                  navResultForSettle.navigated_note += " A dialog was open when the action ran and had not finished"
                    + " closing when the page navigated, so its final state could not be observed"
                    + " (dialogs.final_state_unknown). Do NOT read that as the dialog still being open or as a"
                    + " rejected commit: a modal being dismissed often lingers in the DOM. Judge the outcome from"
                    + " the navigation and from landed_page; if you still need to confirm, re-read the edited"
                    + " field's value with page_observe (name_filter on the field), NOT page_read find_text for"
                    + " the value you typed, since a stored value is often displayed reformatted (scheme-stripped"
                    + " URL, truncated, masked) and will not match a literal text search.";
                }
              }
            }
            resolveForSettle(navResultForSettle);
        })();
      })();
    };
    getTabByIdForServiceWorker(tabIdForSettle).then(function (tabForSettleCheck) {
      if (!tabForSettleCheck || tabForSettleCheck.status === "complete") { observeLandedForSettle(); return; }
      loadWatcherForSettle = function (updatedTabIdForSettle, changeInfoForSettle) {
        if (updatedTabIdForSettle !== tabIdForSettle) return;
        if (changeInfoForSettle && changeInfoForSettle.status === "complete") observeLandedForSettle();
      };
      chrome.tabs.onUpdated.addListener(loadWatcherForSettle);
      settleTimerForSettle = setTimeout(observeLandedForSettle, LANDED_PAGE_SETTLE_TIMEOUT_MS_FOR_SERVICE_WORKER);
    });
  });
}

// A user (or the agent) closing a tab must drop that id from every chat's created-set so a
// future tab that reuses the id is not mistaken for an agent-created tab.
function pruneAgentCreatedTabOnRemovedForServiceWorker(removedTabIdForPrune) {
  try {
    chrome.storage.session.get(null, function (allForPrune) {
      if (chrome.runtime.lastError || !allForPrune) return;
      Object.keys(allForPrune).forEach(function (keyForPrune) {
        if (keyForPrune.indexOf(AGENT_CREATED_TABS_SESSION_PREFIX_FOR_SERVICE_WORKER) !== 0) return;
        const arrForPrune = Array.isArray(allForPrune[keyForPrune]) ? allForPrune[keyForPrune] : [];
        if (arrForPrune.indexOf(removedTabIdForPrune) === -1) return;
        const nextForPrune = arrForPrune.filter(function (idForPrune) { return idForPrune !== removedTabIdForPrune; });
        const payloadForPrune = {};
        payloadForPrune[keyForPrune] = nextForPrune;
        chrome.storage.session.set(payloadForPrune, function () { void chrome.runtime.lastError; });
      });
    });
  } catch (eForPrune) {}
}

async function broadcastDbChangeForServiceWorker(storeForBroadcast, excludeTabIdForBroadcast) {
  const allTabsForBroadcast = await queryTabsForServiceWorker({});
  for (const tabForBroadcast of allTabsForBroadcast) {
    if (!tabMessagingForServiceWorker.isSupportedUrl(tabForBroadcast.url || '')) continue;
    if (typeof excludeTabIdForBroadcast === 'number' && tabForBroadcast.id === excludeTabIdForBroadcast) continue;
    try {
      chrome.tabs.sendMessage(tabForBroadcast.id, { action: 'dbDataChanged', store: storeForBroadcast }, { frameId: 0 }, function () {
        if (chrome.runtime.lastError) { /* tab not ready, ignore */ }
      });
    } catch (errForBroadcast) {
      // Skip tabs that cannot receive messages
    }
  }
}

// Originator-side debounce for DB change signals. AI streaming writes
// `createMessage` on every token chunk — without coalescing here, each chunk
// would write to chrome.storage.local and wake every tab's onChanged listener.
// 60 ms is enough to fold a streaming burst into a single signal while still
// feeling instant for discrete writes. Receiver-side debounce is dropped to
// 50 ms now that bursts are flattened here.
const DB_SIGNAL_DEBOUNCE_MS_FOR_SERVICE_WORKER = 60;
const dbSignalDebounceTimersForServiceWorker = Object.create(null);
const dbSignalPendingForServiceWorker = Object.create(null);

function flushDbSignalForServiceWorker(storeForFlush) {
  const pendingForFlush = dbSignalPendingForServiceWorker[storeForFlush];
  dbSignalPendingForServiceWorker[storeForFlush] = null;
  dbSignalDebounceTimersForServiceWorker[storeForFlush] = null;
  if (!pendingForFlush) return;
  const keyForFlush = DB_CHANGE_SIGNAL_KEY_PREFIX_FOR_SERVICE_WORKER + storeForFlush;
  try {
    chrome.storage.local.set({
      [keyForFlush]: {
        ts: Date.now(),
        sourceId: pendingForFlush.sourceId || '',
        ops: Array.isArray(pendingForFlush.ops) ? pendingForFlush.ops : []
      }
    });
  } catch (errForFlush) {
    // Ignore — storage unavailable.
  }
}

// Merge a new batch of ops into the pending array for a store. Handles the
// duplicate-id collapses that arise inside a single debounce window:
//   create + update → keep create (net effect is still a new record)
//   create + delete → cancel (record never propagated externally)
//   update + delete → delete
//   update + update → keep last
//   anything + bulk → bulk (forces receiver-side full refresh)
//   pending length exceeds MAX_OPS_PER_SIGNAL_FOR_SERVICE_WORKER → collapse to bulk
function mergeOpsIntoPendingForServiceWorker(pendingArrayForMerge, incomingOpsForMerge) {
  if (!Array.isArray(incomingOpsForMerge) || incomingOpsForMerge.length === 0) return;
  for (let iForMerge = 0; iForMerge < incomingOpsForMerge.length; iForMerge++) {
    const opForMerge = incomingOpsForMerge[iForMerge];
    if (!opForMerge || !opForMerge.op) continue;

    if (opForMerge.op === 'bulk') {
      pendingArrayForMerge.length = 0;
      pendingArrayForMerge.push({ op: 'bulk' });
      return;
    }

    if (pendingArrayForMerge.length === 1 && pendingArrayForMerge[0].op === 'bulk') {
      return;
    }

    const idForMerge = Number(opForMerge.id);
    if (!Number.isFinite(idForMerge)) continue;

    let existingIndexForMerge = -1;
    for (let jForMerge = 0; jForMerge < pendingArrayForMerge.length; jForMerge++) {
      if (Number(pendingArrayForMerge[jForMerge].id) === idForMerge) {
        existingIndexForMerge = jForMerge;
        break;
      }
    }

    if (existingIndexForMerge === -1) {
      pendingArrayForMerge.push({ op: opForMerge.op, id: idForMerge });
    } else {
      const existingForMerge = pendingArrayForMerge[existingIndexForMerge];
      if (opForMerge.op === 'delete') {
        if (existingForMerge.op === 'create') {
          pendingArrayForMerge.splice(existingIndexForMerge, 1);
        } else {
          pendingArrayForMerge[existingIndexForMerge] = { op: 'delete', id: idForMerge };
        }
      } else if (existingForMerge.op === 'create' && opForMerge.op === 'update') {
        // keep the create — net effect is still "new record exists"
      } else if (existingForMerge.op === 'delete' && opForMerge.op === 'create') {
        // id reuse should not happen with autoIncrement; treat as unexpected → bulk
        pendingArrayForMerge.length = 0;
        pendingArrayForMerge.push({ op: 'bulk' });
        return;
      } else {
        pendingArrayForMerge[existingIndexForMerge] = { op: opForMerge.op, id: idForMerge };
      }
    }

    if (pendingArrayForMerge.length > MAX_OPS_PER_SIGNAL_FOR_SERVICE_WORKER) {
      pendingArrayForMerge.length = 0;
      pendingArrayForMerge.push({ op: 'bulk' });
      return;
    }
  }
}

function notifyDbChangeViaStorageForServiceWorker(storeForNotify, sourceIdForNotify, opsForNotify) {
  // Latest-writer-wins for the sourceId stamped on the signal: if two tabs write
  // within the debounce window, the later sourceId is what receivers see. Both
  // sender tabs handle their own in-process refresh anyway, so the only effect
  // is which of them skips the echo — not which side is "authoritative".
  if (!dbSignalPendingForServiceWorker[storeForNotify]) {
    dbSignalPendingForServiceWorker[storeForNotify] = { sourceId: '', ops: [] };
  }
  const pendingForNotify = dbSignalPendingForServiceWorker[storeForNotify];
  pendingForNotify.sourceId = typeof sourceIdForNotify === 'string' ? sourceIdForNotify : '';
  mergeOpsIntoPendingForServiceWorker(pendingForNotify.ops, opsForNotify);
  if (dbSignalDebounceTimersForServiceWorker[storeForNotify]) {
    clearTimeout(dbSignalDebounceTimersForServiceWorker[storeForNotify]);
  }
  dbSignalDebounceTimersForServiceWorker[storeForNotify] = setTimeout(function () {
    flushDbSignalForServiceWorker(storeForNotify);
  }, DB_SIGNAL_DEBOUNCE_MS_FOR_SERVICE_WORKER);
}

async function captureVisibleTabForServiceWorker(windowIdForServiceWorker, formatForServiceWorker) {
  return new Promise((resolveForServiceWorker) => {
    chrome.tabs.captureVisibleTab(
      typeof windowIdForServiceWorker === "number" ? windowIdForServiceWorker : undefined,
      formatForServiceWorker === "jpeg" ? { format: "jpeg", quality: 92 } : { format: "png" },
      (dataUrlForServiceWorker) => {
        if (chrome.runtime.lastError || typeof dataUrlForServiceWorker !== "string" || !dataUrlForServiceWorker) {
          resolveForServiceWorker(null);
          return;
        }
        resolveForServiceWorker(dataUrlForServiceWorker);
      }
    );
  });
}

function wakeDiscardedTabForServiceWorker(tabIdForServiceWorker, timeoutMsForServiceWorker) {
  return new Promise(function (resolveForServiceWorker) {
    const limitForServiceWorker = typeof timeoutMsForServiceWorker === 'number' ? timeoutMsForServiceWorker : 15000;
    var timerForServiceWorker = setTimeout(function () {
      chrome.tabs.onUpdated.removeListener(listenerForServiceWorker);
      resolveForServiceWorker(false);
    }, limitForServiceWorker);

    function listenerForServiceWorker(updatedTabIdForServiceWorker, changeInfoForServiceWorker) {
      if (updatedTabIdForServiceWorker !== tabIdForServiceWorker) return;
      if (changeInfoForServiceWorker.status === 'complete') {
        clearTimeout(timerForServiceWorker);
        chrome.tabs.onUpdated.removeListener(listenerForServiceWorker);
        resolveForServiceWorker(true);
      }
    }

    chrome.tabs.onUpdated.addListener(listenerForServiceWorker);
    chrome.tabs.reload(tabIdForServiceWorker, {}, function () {
      if (chrome.runtime.lastError) {
        clearTimeout(timerForServiceWorker);
        chrome.tabs.onUpdated.removeListener(listenerForServiceWorker);
        resolveForServiceWorker(false);
      }
    });
  });
}

async function getTabPageContentForServiceWorker(tabIdForServiceWorker) {
  const numericTabIdForServiceWorker = Number(tabIdForServiceWorker);
  if (!Number.isFinite(numericTabIdForServiceWorker)) {
    return { ok: false, error: "Invalid tab id." };
  }
  const tabForServiceWorker = await getTabByIdForServiceWorker(numericTabIdForServiceWorker);
  if (!tabForServiceWorker) {
    return { ok: false, error: "Tab not found." };
  }
  if (!tabMessagingForServiceWorker.isSupportedUrl(tabForServiceWorker.url || "")) {
    return { ok: false, error: "This tab cannot be read." };
  }
  if (tabForServiceWorker.discarded) {
    const wokeForServiceWorker = await wakeDiscardedTabForServiceWorker(numericTabIdForServiceWorker, 15000);
    if (!wokeForServiceWorker) {
      return { ok: false, error: "Could not wake the sleeping tab. Please click the tab to reload it, then try again." };
    }
  }
  const didInjectForServiceWorker = await tabMessagingForServiceWorker.ensureContentInjected(numericTabIdForServiceWorker);
  if (!didInjectForServiceWorker) {
    return { ok: false, error: "Could not inject content scripts into selected tab." };
  }
  const isReadyForServiceWorker = await tabMessagingForServiceWorker.checkContentReady(numericTabIdForServiceWorker, 5);
  if (!isReadyForServiceWorker) {
    return { ok: false, error: "Selected tab content is not ready yet." };
  }

  return new Promise((resolveForServiceWorker) => {
    chrome.scripting.executeScript(
      {
        target: { tabId: numericTabIdForServiceWorker },
        func: () => {
          try {
            var flattenedNsForServiceWorkerScript =
              globalThis.ABChatContent &&
              globalThis.ABChatContent.tools &&
              globalThis.ABChatContent.tools.flattenedContent;
            var extractedForServiceWorkerScript = "";
            if (
              flattenedNsForServiceWorkerScript &&
              typeof flattenedNsForServiceWorkerScript.getFullPageContent === "function"
            ) {
              var flattenedResultForServiceWorkerScript =
                flattenedNsForServiceWorkerScript.getFullPageContent();
              if (
                flattenedResultForServiceWorkerScript &&
                flattenedResultForServiceWorkerScript.ok &&
                typeof flattenedResultForServiceWorkerScript.result === "string"
              ) {
                extractedForServiceWorkerScript =
                  flattenedResultForServiceWorkerScript.result;
              }
            }
            if (!extractedForServiceWorkerScript) {
              var bodyForServiceWorkerScript = document && document.body ? document.body : null;
              extractedForServiceWorkerScript = bodyForServiceWorkerScript
                ? String(bodyForServiceWorkerScript.innerText || bodyForServiceWorkerScript.textContent || "")
                : "";
            }
            extractedForServiceWorkerScript = String(extractedForServiceWorkerScript || "").trim();
            if (extractedForServiceWorkerScript.length > 200000) {
              extractedForServiceWorkerScript = extractedForServiceWorkerScript.slice(0, 200000);
            }
            return { ok: true, content: extractedForServiceWorkerScript };
          } catch (errorForServiceWorkerScript) {
            return {
              ok: false,
              error:
                errorForServiceWorkerScript && errorForServiceWorkerScript.message
                  ? errorForServiceWorkerScript.message
                  : "Failed to read tab content."
            };
          }
        }
      },
      (resultsForServiceWorker) => {
        if (chrome.runtime.lastError) {
          resolveForServiceWorker({
            ok: false,
            error: chrome.runtime.lastError.message || "Failed to execute content extraction."
          });
          return;
        }
        const scriptResultForServiceWorker =
          Array.isArray(resultsForServiceWorker) && resultsForServiceWorker.length > 0
            ? resultsForServiceWorker[0].result
            : null;
        if (!scriptResultForServiceWorker || !scriptResultForServiceWorker.ok) {
          resolveForServiceWorker({
            ok: false,
            error:
              scriptResultForServiceWorker && scriptResultForServiceWorker.error
                ? scriptResultForServiceWorker.error
                : "Failed to read tab content."
          });
          return;
        }
        resolveForServiceWorker({
          ok: true,
          content: String(scriptResultForServiceWorker.content || "")
        });
      }
    );
  });
}

async function getSessionValueForServiceWorker(keyForServiceWorker) {
  if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.get !== "function") {
    return null;
  }
  return new Promise((resolveForServiceWorker) => {
    chrome.storage.session.get([keyForServiceWorker], (resultForServiceWorker) => {
      resolveForServiceWorker(resultForServiceWorker && resultForServiceWorker[keyForServiceWorker]);
    });
  });
}

async function setSessionValueForServiceWorker(keyForServiceWorker, valueForServiceWorker) {
  if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.set !== "function") {
    return false;
  }
  return new Promise((resolveForServiceWorker) => {
    chrome.storage.session.set(
      { [keyForServiceWorker]: valueForServiceWorker },
      () => {
        resolveForServiceWorker(!chrome.runtime.lastError);
      }
    );
  });
}

// ---- Guided steps across a page load ----
// tools/pageGuide.js tells the worker when a step goes on a tab's page, when the user interacts with
// the page while it shows, and when the user ends it. A page load ends the step in that document
// without a word, so the next document in the tab asks here for the step it left, and gets it once.
// Kept in chrome.storage.session, which outlives a worker recycle and is emptied by an extension
// reload, so a reloaded copy never picks up a step the old one showed.
const GUIDE_STEPS_SESSION_KEY_FOR_SERVICE_WORKER = "abchatGuideSteps";
// A step nobody touched for this long is dropped, so a page opened in the tab much later does not
// answer a chat the user walked away from.
const GUIDE_STEP_TTL_MS_FOR_SERVICE_WORKER = 15 * 60 * 1000;
// One step per tab; the cap only bounds tabs closed with a step showing.
const GUIDE_STEPS_CAP_FOR_SERVICE_WORKER = 50;
// A tab opened by the guided tab this soon after a click on the step's own control is where the
// step goes on. A tab the page opens by itself, or after a click elsewhere, leaves the step alone.
const GUIDE_STEP_NEW_TAB_WINDOW_MS_FOR_SERVICE_WORKER = 10000;
let guideStepsQueueForServiceWorker = Promise.resolve();

// Runs mutate(steps, now) on the stored map, one call at a time, so a touch that lands while a set
// is still writing is not lost. Expired and surplus entries are dropped on every write.
function updateGuideStepsForServiceWorker(mutateForGuideSteps) {
  const runForGuideSteps = guideStepsQueueForServiceWorker.then(async function () {
    const storedForGuideSteps = await getSessionValueForServiceWorker(GUIDE_STEPS_SESSION_KEY_FOR_SERVICE_WORKER);
    const stepsForGuideSteps = storedForGuideSteps && typeof storedForGuideSteps === "object" ? storedForGuideSteps : {};
    const nowForGuideSteps = Date.now();
    Object.keys(stepsForGuideSteps).forEach(function (keyForExpiry) {
      const recordForExpiry = stepsForGuideSteps[keyForExpiry];
      const lastForExpiry = recordForExpiry
        ? Math.max(Number(recordForExpiry.savedAt) || 0, Number(recordForExpiry.touchedAt) || 0)
        : 0;
      if (nowForGuideSteps - lastForExpiry > GUIDE_STEP_TTL_MS_FOR_SERVICE_WORKER) delete stepsForGuideSteps[keyForExpiry];
    });
    const resultForGuideSteps = mutateForGuideSteps(stepsForGuideSteps, nowForGuideSteps);
    const keysForCap = Object.keys(stepsForGuideSteps);
    if (keysForCap.length > GUIDE_STEPS_CAP_FOR_SERVICE_WORKER) {
      keysForCap
        .sort(function (aForCap, bForCap) { return (Number(stepsForGuideSteps[aForCap].savedAt) || 0) - (Number(stepsForGuideSteps[bForCap].savedAt) || 0); })
        .slice(0, keysForCap.length - GUIDE_STEPS_CAP_FOR_SERVICE_WORKER)
        .forEach(function (keyForCap) { delete stepsForGuideSteps[keyForCap]; });
    }
    await setSessionValueForServiceWorker(GUIDE_STEPS_SESSION_KEY_FOR_SERVICE_WORKER, stepsForGuideSteps);
    return resultForGuideSteps;
  });
  guideStepsQueueForServiceWorker = runForGuideSteps.catch(function () {});
  return runForGuideSteps;
}

function handleGuideStepMessageForServiceWorker(tabIdForGuide, messageForGuide) {
  const keyForGuide = String(tabIdForGuide);
  const actionForGuide = String(messageForGuide.action || "");
  return updateGuideStepsForServiceWorker(function (stepsForGuide, nowForGuide) {
    if (actionForGuide === "guideStepSet") {
      const stepInForGuide = messageForGuide.step && typeof messageForGuide.step === "object" ? messageForGuide.step : {};
      const chatIdForGuide = Number(stepInForGuide.chatId);
      if (!Number.isFinite(chatIdForGuide) || chatIdForGuide <= 0) return { ok: false };
      const rulesForGuide = (globalThis.ABChatAgent || {}).pageGuideRules || null;
      const beforeForGuide = rulesForGuide ? rulesForGuide.normalizeVitals(stepInForGuide.before) : { url: "", title: "", dialogs: [] };
      const startedAtForGuide = Number(stepInForGuide.startedAt);
      stepsForGuide[keyForGuide] = {
        chatId: chatIdForGuide,
        instruction: String(stepInForGuide.instruction || "").slice(0, 300),
        target: String(stepInForGuide.target || "").slice(0, 120),
        before: beforeForGuide,
        startedAt: Number.isFinite(startedAtForGuide) && startedAtForGuide > 0 ? startedAtForGuide : nowForGuide,
        hidPanel: stepInForGuide.hidPanel === true,
        // The chat's Guide me switch was on for the run that showed it: the next document shows the
        // waiting card after it answers.
        guideMe: stepInForGuide.guideMe === true,
        // Controls clicked during a step with no control to point at, carried to the next document.
        clicks: rulesForGuide ? rulesForGuide.normalizeClicks(stepInForGuide.clicks) : [],
        savedAt: nowForGuide,
        touchedAt: 0,
        targetTouchedAt: 0
      };
      return { ok: true };
    }
    const recordForGuide = stepsForGuide[keyForGuide] || null;
    const sameChatForGuide = !!recordForGuide
      && (messageForGuide.chatId == null || Number(recordForGuide.chatId) === Number(messageForGuide.chatId));
    // A step moved to another tab leaves { movedTo } behind, which only guideStepCheck reads.
    if (actionForGuide === "guideStepCheck") {
      if (recordForGuide && recordForGuide.movedTo) {
        delete stepsForGuide[keyForGuide];
        return { ok: true, moved: true, tabId: recordForGuide.movedTo };
      }
      return { ok: true, moved: false };
    }
    if (recordForGuide && recordForGuide.movedTo) {
      if (actionForGuide === "guideStepTakePending" || actionForGuide === "guideStepClear") delete stepsForGuide[keyForGuide];
      return { ok: true, step: null };
    }
    if (actionForGuide === "guideStepTouch") {
      if (sameChatForGuide) {
        recordForGuide.touchedAt = nowForGuide;
        if (messageForGuide.onTarget === true) recordForGuide.targetTouchedAt = nowForGuide;
        const clickRulesForGuide = (globalThis.ABChatAgent || {}).pageGuideRules || null;
        if (messageForGuide.click && clickRulesForGuide) {
          recordForGuide.clicks = clickRulesForGuide.normalizeClicks((Array.isArray(recordForGuide.clicks) ? recordForGuide.clicks : []).concat([messageForGuide.click]));
        }
      }
      return { ok: true };
    }
    if (actionForGuide === "guideStepClear") {
      if (sameChatForGuide) delete stepsForGuide[keyForGuide];
      return { ok: true };
    }
    if (actionForGuide === "guideStepTakePending") {
      if (recordForGuide) delete stepsForGuide[keyForGuide];
      return { ok: true, step: recordForGuide };
    }
    return { ok: false };
  });
}

// A click on a step's own control that opens a page in a new tab: the step goes on in that tab,
// whose first document answers the chat the way a page load in the same tab does, and the old tab
// is left a { movedTo } record its pending click reads before answering. Returns whether it moved.
function moveGuideStepToOpenedTabForServiceWorker(openerTabIdForMove, newTabIdForMove) {
  return updateGuideStepsForServiceWorker(function (stepsForMove, nowForMove) {
    const openerKeyForMove = String(openerTabIdForMove);
    const recordForMove = stepsForMove[openerKeyForMove];
    if (!recordForMove || recordForMove.movedTo) return false;
    const clickedAtForMove = Number(recordForMove.targetTouchedAt) || 0;
    if (!clickedAtForMove || nowForMove - clickedAtForMove > GUIDE_STEP_NEW_TAB_WINDOW_MS_FOR_SERVICE_WORKER) return false;
    stepsForMove[String(newTabIdForMove)] = Object.assign({}, recordForMove, {
      movedFrom: openerTabIdForMove,
      touchedAt: clickedAtForMove,
      savedAt: nowForMove
    });
    stepsForMove[openerKeyForMove] = { movedTo: newTabIdForMove, chatId: recordForMove.chatId, savedAt: nowForMove, touchedAt: 0 };
    return true;
  });
}

// Registered at the top level, so a tab opened while the worker sleeps still wakes it. Only a tab
// that opens in front takes the step: a link opened in the background (a ctrl-click) leaves the
// user on the guided page, which answers the chat itself. The touch from the click can arrive just
// after the tab is created, so a miss is tried once more.
chrome.tabs.onCreated.addListener(function (tabForGuideMove) {
  const openerForGuideMove = tabForGuideMove && typeof tabForGuideMove.openerTabId === "number" ? tabForGuideMove.openerTabId : null;
  const newTabIdForGuideMove = tabForGuideMove && typeof tabForGuideMove.id === "number" ? tabForGuideMove.id : null;
  if (openerForGuideMove === null || newTabIdForGuideMove === null || tabForGuideMove.active !== true) return;
  moveGuideStepToOpenedTabForServiceWorker(openerForGuideMove, newTabIdForGuideMove).then(function (movedForGuide) {
    if (movedForGuide) return;
    setTimeout(function () {
      moveGuideStepToOpenedTabForServiceWorker(openerForGuideMove, newTabIdForGuideMove).catch(function () {});
    }, 500);
  }).catch(function () {});
});

// Recovery design notes:
// - Re-inject the tab in view and no other. Every other tab gets its copy when the user reaches
//   it (ensureInjectedOnActivationForServiceWorker). A reload does not unload the copy a tab
//   already holds, so injecting into every open tab here added a full copy of the bundle to each
//   of them on every reload, all at once: a CPU burst across the whole browser and memory that
//   only a tab reload gave back.
// - Keep this idempotent and bounded with timeouts to avoid stuck worker runs.
// - Never write window.abchatListenerGeneration from here; content/preInit.js owns it. After a
//   reload the new content scripts run in a fresh isolated world, so a bump from here cannot reach
//   the old listeners, which are already cut off (chrome.runtime.id is gone in the old world). All
//   it can do is land in a world where this build's scripts have already run, such as a tab that
//   loaded during install or a restored tab at browser startup. Every listener there then fails its
//   stale check, and the tab answers no message until it is reloaded.
async function runReloadRecoveryPassForServiceWorker() {
  try {
    var activeTabForServiceWorker = await tabMessagingForServiceWorker.queryActiveTab();
    if (
      activeTabForServiceWorker &&
      typeof activeTabForServiceWorker.id === "number" &&
      tabMessagingForServiceWorker.isSupportedUrl(activeTabForServiceWorker.url || "")
    ) {
      var didInjectActiveTabForServiceWorker = await Promise.race([
        tabMessagingForServiceWorker.ensureContentInjected(activeTabForServiceWorker.id),
        new Promise((resolveForServiceWorker) => {
          setTimeout(() => {
            resolveForServiceWorker(false);
          }, 3500);
        })
      ]);

      if (didInjectActiveTabForServiceWorker) {
        await tabMessagingForServiceWorker.checkContentReady(
          activeTabForServiceWorker.id,
          5
        );
      }
    }
  } catch (errorForServiceWorker) {
    // Ignore re-injection failures during lifecycle recovery; a later pass or the
    // tab's next activation covers it.
  }
}

// Gives the tab the user just reached a live copy of the content scripts when it has none, which
// after an extension reload is every tab except the one that was in view. The panel-open path
// (openPanelInActiveTabForServiceWorker) injects too, but only while the panel is set to open,
// and the selection and context tools need the scripts either way. For a tab that already has
// them this is one nonce probe; ensureContentInjected folds concurrent callers into one run.
function ensureInjectedOnActivationForServiceWorker(tabIdForActivation) {
  if (typeof tabIdForActivation !== "number") return;
  if (!tabMessagingForServiceWorker || typeof tabMessagingForServiceWorker.ensureContentInjected !== "function") return;
  try {
    tabMessagingForServiceWorker.ensureContentInjected(tabIdForActivation).catch(function () {});
  } catch (errorForActivation) {}
}

// Lessons learned:
// - Re-injection can stall; a bounded timeout prevents the recovery sequence from hanging.
// - The tab in view can be missing or mid-navigation on the first pass, so the pass repeats.
//   For a tab that is already injected a repeat is one nonce probe.
// - Do not run overlapping recovery sequences; a simple in-flight guard avoids races.
// - Recovery retries must be non-destructive once the user starts interacting with modes.
async function runReloadRecoveryWithRetriesForServiceWorker() {
  if (isReloadRecoveryRunningForServiceWorker) {
    return;
  }
  isReloadRecoveryRunningForServiceWorker = true;

  const retryDelaysMsForServiceWorker = [0, 900, 2200];

  try {
    for (let retryIndexForServiceWorker = 0; retryIndexForServiceWorker < retryDelaysMsForServiceWorker.length; retryIndexForServiceWorker++) {
      const delayMsForServiceWorker = retryDelaysMsForServiceWorker[retryIndexForServiceWorker];
      if (delayMsForServiceWorker > 0) {
        await new Promise((resolveForServiceWorker) => {
          setTimeout(resolveForServiceWorker, delayMsForServiceWorker);
        });
      }
      await runReloadRecoveryPassForServiceWorker();
    }
  } finally {
    isReloadRecoveryRunningForServiceWorker = false;
  }
}

async function runStartupRecoveryOncePerSessionForServiceWorker() {
  const didRecoverInSessionForServiceWorker = await getSessionValueForServiceWorker(startupRecoverySessionKeyForServiceWorker);
  if (didRecoverInSessionForServiceWorker) {
    return;
  }

  await setSessionValueForServiceWorker(startupRecoverySessionKeyForServiceWorker, true);
  await runReloadRecoveryWithRetriesForServiceWorker();
}

// Removes utm_* and known click-tracking query params from a search-source URL,
// leaving functional params intact. Falls back to the original string on any parse error.
function stripTrackingParamsForSearch(rawUrl) {
  if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  var urlObjForStrip;
  try { urlObjForStrip = new URL(rawUrl); } catch (e) { return rawUrl; }
  var TRACKING_KEYS_FOR_SEARCH = {
    gclid: 1, dclid: 1, fbclid: 1, yclid: 1, msclkid: 1, twclid: 1,
    mc_cid: 1, mc_eid: 1, igshid: 1, _hsenc: 1, _hsmi: 1,
    vero_id: 1, oly_enc_id: 1, oly_anon_id: 1
  };
  var keysToDeleteForStrip = [];
  urlObjForStrip.searchParams.forEach(function (value, key) {
    var lowerKeyForStrip = key.toLowerCase();
    if (lowerKeyForStrip.indexOf('utm_') === 0 || TRACKING_KEYS_FOR_SEARCH[lowerKeyForStrip]) {
      keysToDeleteForStrip.push(key);
    }
  });
  for (var kForStrip = 0; kForStrip < keysToDeleteForStrip.length; kForStrip++) {
    urlObjForStrip.searchParams.delete(keysToDeleteForStrip[kForStrip]);
  }
  return urlObjForStrip.toString().replace(/\?$/, '');
}

// Follows HTTP redirects (e.g. Google grounding-api-redirect wrappers) to the final
// destination and returns that URL. Best-effort: a timeout, network error, or abort
// falls back to the original URL so a search is never blocked by resolution.
async function resolveFinalUrlForSearch(rawUrl, parentSignalForResolve) {
  if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl)) return rawUrl;
  var REDIRECT_TIMEOUT_MS_FOR_SEARCH = 4000;
  async function attemptForResolve(methodForResolve) {
    var controllerForResolve = new AbortController();
    var timeoutIdForResolve = setTimeout(function () { controllerForResolve.abort(); }, REDIRECT_TIMEOUT_MS_FOR_SEARCH);
    var onParentAbortForResolve = function () { controllerForResolve.abort(); };
    if (parentSignalForResolve) {
      if (parentSignalForResolve.aborted) controllerForResolve.abort();
      else parentSignalForResolve.addEventListener('abort', onParentAbortForResolve, { once: true });
    }
    try {
      var respForResolve = await fetch(rawUrl, { method: methodForResolve, redirect: 'follow', signal: controllerForResolve.signal });
      return (respForResolve && typeof respForResolve.url === 'string' && respForResolve.url) ? respForResolve.url : rawUrl;
    } finally {
      clearTimeout(timeoutIdForResolve);
      if (parentSignalForResolve) parentSignalForResolve.removeEventListener('abort', onParentAbortForResolve);
    }
  }
  try {
    return await attemptForResolve('HEAD');
  } catch (headErrForResolve) {
    if (parentSignalForResolve && parentSignalForResolve.aborted) return rawUrl;
    try {
      return await attemptForResolve('GET');
    } catch (getErrForResolve) {
      return rawUrl;
    }
  }
}

async function handleAgentWebSearchForServiceWorker(msgForSearch, sendResponseForSearch) {
  var queryForSearch = typeof msgForSearch.query === 'string' ? msgForSearch.query.trim() : '';
  var maxResultsForSearch = Math.min(
    Math.max(typeof msgForSearch.maxResults === 'number' && msgForSearch.maxResults > 0 ? Math.floor(msgForSearch.maxResults) : 5, 5),
    10
  );
  var academicOnlyForSearch = msgForSearch.academicOnly === true;
  var purposeForSearch = typeof msgForSearch.purpose === 'string' ? msgForSearch.purpose.trim() : '';
  var apiKeyForSearch = typeof msgForSearch.apiKey === 'string' ? msgForSearch.apiKey : '';
  // The agent's tools always name a model. One that does not gets the default helper model.
  var secondaryModelsForSearch = (globalThis.ABChatShared || {}).secondaryModels;
  var modelForSearch = (typeof msgForSearch.model === 'string' && msgForSearch.model.trim())
    ? msgForSearch.model.trim()
    : (secondaryModelsForSearch ? secondaryModelsForSearch.DEFAULT_CHEAP_MODEL : '');

  if (!queryForSearch) {
    sendResponseForSearch({ ok: false, error: 'query is required' });
    return;
  }
  if (!apiKeyForSearch) {
    sendResponseForSearch({ ok: false, error: 'No API key available for web search' });
    return;
  }

  var requestRecordForSearch = registerCancellableAgentToolRequestForServiceWorker(msgForSearch.agentToolRequestId);
  sendResponseForSearch = wrapCancellableSendResponseForServiceWorker(sendResponseForSearch, requestRecordForSearch);

  try {
    var searchStartTimeForSearch = Date.now();
    var searchToolParamsForSearch = { engine: 'auto', max_results: maxResultsForSearch };
    if (academicOnlyForSearch) {
      searchToolParamsForSearch.allowed_domains = academicDomainsForServiceWorker;
    }
    // The agent's purpose goes in the system message, never beside the query in the user message,
    // because the search model writes its searches from the user message and would search for the
    // purpose too.
    var systemContentForSearch = 'You are a web search assistant. Always use the web search tool to find current, real information for the user\'s query, then briefly summarize what you found. Do not answer from prior knowledge without searching.';
    if (purposeForSearch) {
      systemContentForSearch += '\n\nThe query comes from an AI agent working on a task for a user. It says why it needs this and what it will do with your summary: "'
        + purposeForSearch + '". Search for the query as written, and use this only to decide what your summary keeps: '
        + 'keep the details that use depends on (figures with their units, dates, names), and if the results do not answer it, say so in your first sentence.';
    }
    var bodyForSearch = {
      model: modelForSearch,
      tools: [{ type: 'openrouter:web_search', parameters: searchToolParamsForSearch }],
      messages: [
        {
          role: 'system',
          content: systemContentForSearch
        },
        {
          role: 'user',
          content: queryForSearch
        }
      ]
    };
    // A search names one model, so the field reaches only a default helper model, which accepts it.
    if (secondaryModelsForSearch) secondaryModelsForSearch.applyDefaultReasoning(bodyForSearch);
    var MAX_RETRIES_FOR_SEARCH = 2;
    var RETRY_DELAYS_FOR_SEARCH = [1500, 3000];
    var RETRYABLE_FOR_SEARCH = [429, 502, 503, 504];
    var responseForSearch = null;
    var lastErrForSearch = null;
    for (var retryForSearch = 0; retryForSearch <= MAX_RETRIES_FOR_SEARCH; retryForSearch++) {
      if (retryForSearch > 0) {
        await delayForServiceWorker(RETRY_DELAYS_FOR_SEARCH[retryForSearch - 1], requestRecordForSearch ? requestRecordForSearch.signal : null);
        if (requestRecordForSearch && requestRecordForSearch.signal.aborted) {
          sendResponseForSearch({ ok: false, cancelled: true, error: 'Cancelled' });
          return;
        }
      }
      lastErrForSearch = null;
      try {
        responseForSearch = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKeyForSearch,
            'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
            'X-OpenRouter-Title': 'Agentic Browser Chat'
          },
          body: JSON.stringify(bodyForSearch),
          signal: requestRecordForSearch ? requestRecordForSearch.signal : undefined
        });
        if (!responseForSearch.ok && RETRYABLE_FOR_SEARCH.indexOf(responseForSearch.status) !== -1 && retryForSearch < MAX_RETRIES_FOR_SEARCH) {
          lastErrForSearch = new Error('HTTP ' + responseForSearch.status);
          responseForSearch = null;
          continue;
        }
        break;
      } catch (fetchErrForSearch) {
        if (requestRecordForSearch && requestRecordForSearch.signal.aborted) {
          sendResponseForSearch({ ok: false, cancelled: true, error: 'Cancelled' });
          return;
        }
        lastErrForSearch = fetchErrForSearch;
        if (retryForSearch >= MAX_RETRIES_FOR_SEARCH) break;
      }
    }

    var latencyMsForSearch = Date.now() - searchStartTimeForSearch;

    if (lastErrForSearch) throw lastErrForSearch;
    if (!responseForSearch.ok) {
      var errTextForSearch = '';
      try { errTextForSearch = await responseForSearch.text(); } catch (e) {}
      sendResponseForSearch({ ok: false, error: 'Web search API error ' + responseForSearch.status + ': ' + errTextForSearch.slice(0, 200), latencyMs: latencyMsForSearch, rawResponse: '' });
      return;
    }
    if (requestRecordForSearch && requestRecordForSearch.signal.aborted) {
      sendResponseForSearch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    var jsonForSearch = await responseForSearch.json();
    var messageForSearch = (jsonForSearch.choices && jsonForSearch.choices[0] && jsonForSearch.choices[0].message)
      ? jsonForSearch.choices[0].message
      : null;
    var contentForSearch = (messageForSearch && typeof messageForSearch.content === 'string')
      ? messageForSearch.content
      : '';
    var annotationsForSearch = (messageForSearch && Array.isArray(messageForSearch.annotations))
      ? messageForSearch.annotations
      : [];

    var seenUrlsForSearch = {};
    var normalizedForSearch = [];
    for (var annIdxForSearch = 0; annIdxForSearch < annotationsForSearch.length; annIdxForSearch++) {
      var annotationForSearch = annotationsForSearch[annIdxForSearch];
      if (!annotationForSearch || annotationForSearch.type !== 'url_citation' || !annotationForSearch.url_citation) continue;
      var citationForSearch = annotationForSearch.url_citation;
      var urlForSearch = typeof citationForSearch.url === 'string' ? citationForSearch.url.trim() : '';
      if (!urlForSearch || seenUrlsForSearch[urlForSearch]) continue;
      seenUrlsForSearch[urlForSearch] = true;
      normalizedForSearch.push({
        title: typeof citationForSearch.title === 'string' ? citationForSearch.title : '',
        url: urlForSearch
      });
    }

    if (normalizedForSearch.length === 0) {
      sendResponseForSearch({ ok: false, error: 'Web search returned no results (the model did not run a web search, or nothing was found). Try rephrasing the query.', latencyMs: latencyMsForSearch, rawResponse: contentForSearch, usage: (jsonForSearch && jsonForSearch.usage) || null });
      return;
    }

    if (normalizedForSearch.length > maxResultsForSearch) {
      normalizedForSearch = normalizedForSearch.slice(0, maxResultsForSearch);
    }

    // Resolve redirect wrappers to their final destination, then strip tracking params.
    // Parallel and best-effort: any failure falls back to the original URL.
    var resolvedSourcesForSearch = await Promise.all(normalizedForSearch.map(async function (srcForSearch) {
      var finalUrlForSearch = await resolveFinalUrlForSearch(srcForSearch.url, requestRecordForSearch ? requestRecordForSearch.signal : null);
      return { title: srcForSearch.title, url: stripTrackingParamsForSearch(finalUrlForSearch) };
    }));

    if (requestRecordForSearch && requestRecordForSearch.signal.aborted) {
      sendResponseForSearch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    // Re-dedup: distinct wrappers can resolve to the same destination.
    var seenFinalUrlsForSearch = {};
    var cleanedSourcesForSearch = [];
    for (var dIdxForSearch = 0; dIdxForSearch < resolvedSourcesForSearch.length; dIdxForSearch++) {
      var cleanSrcForSearch = resolvedSourcesForSearch[dIdxForSearch];
      if (!cleanSrcForSearch.url || seenFinalUrlsForSearch[cleanSrcForSearch.url]) continue;
      seenFinalUrlsForSearch[cleanSrcForSearch.url] = true;
      cleanedSourcesForSearch.push(cleanSrcForSearch);
    }
    normalizedForSearch = cleanedSourcesForSearch;

    sendResponseForSearch({ ok: true, results: normalizedForSearch, academicFallback: false, latencyMs: latencyMsForSearch, rawResponse: contentForSearch, usage: (jsonForSearch && jsonForSearch.usage) || null });
  } catch (errForSearch) {
    if (requestRecordForSearch && requestRecordForSearch.signal.aborted) {
      sendResponseForSearch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }
    sendResponseForSearch({ ok: false, error: (errForSearch && errForSearch.message) || 'Web search failed' });
  }
}

// How to write each question, shared by the generator and the fixer so a fixed question meets the
// same standard. Neither call needs the source for these.
var QUESTION_WRITING_RULES_FOR_SERVICE_WORKER = [
  'Multiple-choice options:',
  '- Wrong options must be believable to someone who has not learned the material and clearly wrong to someone who has. Draw them from related terms, common misconceptions, or other facts in the same field. No joke options.',
  '- Options must not overlap or contain one another. For a numeric answer, use distinct values, or ranges that do not overlap.',
  '- Write all four options in the same grammatical form, at a similar length and level of detail. The correct option must not stand out as the longest, the most specific, or the most carefully qualified, and must not repeat a distinctive word from the question that the wrong options lack.',
  '- The options are shuffled before the quiz shows them. Never write "all of the above", "none of the above", or an option that refers to another option by its letter or position.',
  '',
  'Fill-in-the-blank answers:',
  '- Blank one key term, name, or number of at most three words, never a common word. The rest of the sentence must leave only one answer that fits.',
  '- An answer is marked correct only when it matches correctAnswer or an entry in alternativeAnswers exactly, after trimming spaces and, unless caseSensitive is true, ignoring case. Put the most natural form in correctAnswer, and list in alternativeAnswers every other form that a reader who knows the answer might type: singular and plural, with and without a leading "the" or "a", digits and words ("3" and "three"), an abbreviation and its full form, and US and UK spellings. Do not list answers that are close but wrong.',
  '- Set caseSensitive to true only when case changes the meaning, as with chemical symbols or code. Otherwise set it to false.',
  '',
  'Explanation and title:',
  '- The explanation is shown only after a wrong answer, still without the source, so the self-containment rules apply to it too. In one to three sentences, say why the correct answer is right and, for MCQ, why the most tempting wrong option is wrong. Refer to options by their text, never by letter or position.',
  '- The title is a short label for the question, used as its display name. It must not contain or hint at the correct answer.'
];

function validateQuestionForServiceWorker(q) {
  var issues = [];
  if (typeof q.questionText !== 'string' || !q.questionText.trim()) {
    issues.push('missing questionText');
  }
  var qType = q.type === 'fitb' ? 'fitb' : 'mcq';
  if (qType === 'mcq') {
    if (!Array.isArray(q.options) || q.options.length !== 4) {
      issues.push('MCQ must have exactly 4 options (got ' + (Array.isArray(q.options) ? q.options.length : 'none') + ')');
    } else {
      var correctCount = q.options.filter(function (o) { return o && o.isCorrect === true; }).length;
      if (correctCount !== 1) issues.push('MCQ must have exactly 1 correct option (found ' + correctCount + ')');
      var allTextsValid = q.options.every(function (o) { return o && typeof o.text === 'string' && o.text.trim(); });
      if (!allTextsValid) issues.push('MCQ options must each have a non-empty text field');
    }
  } else {
    if (typeof q.correctAnswer !== 'string' || !q.correctAnswer.trim()) {
      issues.push('FITB must have a non-empty correctAnswer');
    }
    if (!/_{3,}/.test(q.questionText)) {
      issues.push('FITB questionText must contain "___" to mark the blank');
    }
  }
  if (issues.length === 0 && typeof q.title === 'string' && q.title.trim()) {
    var titleLower = q.title.toLowerCase();
    var answerTexts = [];
    if (qType === 'mcq') {
      answerTexts = q.options.filter(function (o) { return o && o.isCorrect === true; }).map(function (o) { return o.text || ''; });
    } else {
      if (typeof q.correctAnswer === 'string' && q.correctAnswer.trim()) answerTexts.push(q.correctAnswer.trim());
      if (Array.isArray(q.alternativeAnswers)) {
        q.alternativeAnswers.forEach(function (a) { if (typeof a === 'string' && a.trim()) answerTexts.push(a.trim()); });
      }
    }
    for (var ai = 0; ai < answerTexts.length; ai++) {
      if (answerTexts[ai] && titleLower.indexOf(answerTexts[ai].toLowerCase()) !== -1) {
        issues.push('title "' + q.title + '" contains the correct answer "' + answerTexts[ai] + '"');
        break;
      }
    }
  }
  return issues;
}

function writeSecondaryLlmLogForServiceWorker(entry) {
  try {
    var apiLoggerForSecondary = (globalThis.ABChatContent || {}).apiLogger;
    if (apiLoggerForSecondary && typeof apiLoggerForSecondary.writeLog === 'function') {
      apiLoggerForSecondary.writeLog({
        requestType: entry.requestType,
        timestamp: new Date(entry.startTime).toISOString(),
        model: entry.model || null,
        iterationCount: 1,
        totalLatencyMs: Date.now() - entry.startTime,
        status: entry.status,
        errorMessage: entry.errorMessage || '',
        requestMessages: entry.requestMessages || null,
        apiParams: entry.apiParams || null,
        responseContent: entry.responseContent || null,
        usage: entry.usage || null
      }).catch(function () {});
    }
  } catch (e) { /* silent */ }
}

// signal is the generate request's: stopping the run cancels the fix too, so it is not billed for a
// question nobody will save.
async function fixQuestionForServiceWorker(question, issues, apiKey, model, signal) {
  var systemPromptForFix = [
    'You are a quiz question fixer. A generated quiz question failed validation. Regenerate the question from scratch, fixing all reported issues while preserving its topic and intent.',
    '',
    'Return ONLY a JSON object with this exact shape and no other text:',
    '{"title":"...","type":"mcq","questionText":"...","options":[{"text":"...","isCorrect":false},{"text":"...","isCorrect":true},{"text":"...","isCorrect":false},{"text":"...","isCorrect":false}],"correctAnswer":"","alternativeAnswers":[],"caseSensitive":false,"explanation":"..."}',
    '',
    'Rules:',
    '- type must be "mcq" or "fitb".',
    '- For MCQ: exactly 4 options, exactly 1 isCorrect:true, empty correctAnswer and alternativeAnswers.',
    '- For FITB: options:[], non-empty correctAnswer, questionText must contain exactly one blank written as "___", alternatives in alternativeAnswers.',
    '- The question must be fully self-contained: it will be attempted with no access to the source material. Embed any needed context in the questionText and name the subject or topic it concerns.',
    '- Do not reference the source or its structure (no "according to the passage", "the text above", "the document", "as mentioned", "the author", etc.), and do not refer to a framework, model, theory, argument, or claim as if the reader already knows it (no bare "this hiring model", "the philosophy", "the stated alternative"); introduce or attribute any such idea inside the question and restate the relevant facts.',
    '- Do not include any text outside the JSON object.',
    ''
  ].concat(QUESTION_WRITING_RULES_FOR_SERVICE_WORKER).join('\n');
  var userMsgForFix = 'Original question:\n' + JSON.stringify(question, null, 2) + '\n\nIssues to fix:\n' + issues.map(function (i) { return '- ' + i; }).join('\n');
  var fixLogStartForServiceWorker = Date.now();
  var fixRequestMessagesForLog = [
    { role: 'system', content: systemPromptForFix },
    { role: 'user', content: userMsgForFix }
  ];
  var fixApiParamsForLog = { stream: false, response_format: { type: 'json_object' }, model: model };
  try {
    var MAX_RETRIES_FOR_FIX = 2;
    var RETRY_DELAYS_FOR_FIX = [1500, 3000];
    var RETRYABLE_FOR_FIX = [429, 502, 503, 504];
    var respForFix = null;
    var lastErrForFix = null;
    for (var retryForFix = 0; retryForFix <= MAX_RETRIES_FOR_FIX; retryForFix++) {
      if (retryForFix > 0) await delayForServiceWorker(RETRY_DELAYS_FOR_FIX[retryForFix - 1], signal);
      if (signal && signal.aborted) {
        writeSecondaryLlmLogForServiceWorker({ requestType: 'quiz-fix', startTime: fixLogStartForServiceWorker, model: model, status: 'cancelled', requestMessages: fixRequestMessagesForLog, apiParams: fixApiParamsForLog, responseContent: '' });
        return null;
      }
      lastErrForFix = null;
      try {
        respForFix = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey,
            'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
            'X-OpenRouter-Title': 'Agentic Browser Chat'
          },
          body: JSON.stringify({
            model: model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPromptForFix },
              { role: 'user', content: userMsgForFix }
            ]
          }),
          signal: signal || undefined
        });
        if (!respForFix.ok && RETRYABLE_FOR_FIX.indexOf(respForFix.status) !== -1 && retryForFix < MAX_RETRIES_FOR_FIX) {
          lastErrForFix = new Error('HTTP ' + respForFix.status);
          respForFix = null;
          continue;
        }
        break;
      } catch (fetchErrForFix) {
        if (signal && signal.aborted) {
          writeSecondaryLlmLogForServiceWorker({ requestType: 'quiz-fix', startTime: fixLogStartForServiceWorker, model: model, status: 'cancelled', requestMessages: fixRequestMessagesForLog, apiParams: fixApiParamsForLog, responseContent: '' });
          return null;
        }
        lastErrForFix = fetchErrForFix;
        if (retryForFix >= MAX_RETRIES_FOR_FIX) break;
      }
    }
    if (lastErrForFix || !respForFix || !respForFix.ok) {
      writeSecondaryLlmLogForServiceWorker({
        requestType: 'quiz-fix',
        startTime: fixLogStartForServiceWorker,
        model: model,
        status: 'error',
        errorMessage: (lastErrForFix && lastErrForFix.message) || (respForFix ? ('HTTP ' + respForFix.status) : 'Question fix request failed.'),
        requestMessages: fixRequestMessagesForLog,
        apiParams: fixApiParamsForLog,
        responseContent: ''
      });
      return null;
    }
    var jsonForFix = await respForFix.json();
    var rawForFix = jsonForFix.choices && jsonForFix.choices[0] && jsonForFix.choices[0].message
      ? (jsonForFix.choices[0].message.content || '') : '';
    writeSecondaryLlmLogForServiceWorker({
      requestType: 'quiz-fix',
      startTime: fixLogStartForServiceWorker,
      model: (jsonForFix && jsonForFix.model) || model,
      status: 'success',
      requestMessages: fixRequestMessagesForLog,
      apiParams: fixApiParamsForLog,
      responseContent: rawForFix,
      usage: (jsonForFix && jsonForFix.usage) || null
    });
    var parsedForFix = null;
    try { parsedForFix = JSON.parse(rawForFix); } catch (e) {}
    if (!parsedForFix) {
      var matchForFix = rawForFix.match(/\{[\s\S]*\}/);
      if (matchForFix) { try { parsedForFix = JSON.parse(matchForFix[0]); } catch (e) {} }
    }
    return (parsedForFix && typeof parsedForFix === 'object') ? parsedForFix : null;
  } catch (e) {
    var cancelledForFix = Boolean(signal && signal.aborted);
    writeSecondaryLlmLogForServiceWorker({
      requestType: 'quiz-fix',
      startTime: fixLogStartForServiceWorker,
      model: model,
      status: cancelledForFix ? 'cancelled' : 'error',
      errorMessage: cancelledForFix ? '' : ((e && e.message) || 'Question fix failed.'),
      requestMessages: fixRequestMessagesForLog,
      apiParams: fixApiParamsForLog,
      responseContent: ''
    });
    return null;
  }
}

async function reviewQuestionsSelfContainmentForServiceWorker(questions, apiKey, model, signal) {
  if (!Array.isArray(questions) || questions.length === 0) return questions;
  if (!apiKey || !model) return questions;

  var systemPromptForReview = [
    'You are a quiz question reviewer. You check whether each quiz question is REFERENTIALLY SELF-CONTAINED and rewrite the ones that are not. You are intentionally NOT given the source material the questions came from: judge each question only from what it itself contains, exactly as a future quiz-taker will see it with no access to any source.',
    '',
    'A question is self-contained when BOTH are true:',
    '1. It does not refer to unseen material. It must not point at a source the reader has not seen, whether by document structure ("according to the passage", "the text above", "the document", "as mentioned", "the author", "this section") OR by treating a source\'s coined idea as already known ("the scenario", "this model", "the philosophy", "the framework", "the stated alternative", "the speaker\'s example"). Introducing the idea generically is fine ("a proposed hiring framework that sorts roles by AI dependence"); a bare back-reference to it is not.',
    '2. Its subject is clear. The reader can tell what topic or domain the question is about from the question alone.',
    '',
    'Do NOT judge whether the answer can be deduced from general knowledge. A question that tests a specific learned fact (a number, a definition, a claim) is valid and self-contained as long as it satisfies the two points above. Testing recalled facts is the purpose of the quiz; never flag a question merely because you could not answer it yourself without studying.',
    '',
    'For each question that is NOT self-contained, rewrite ONLY its questionText (and its title, if the title itself refers to unseen material) so that it stands on its own:',
    '- Replace each reference to unseen material with the actual context it stood for, drawn from what the question and its answer already tell you. Do not invent new facts or add detail from outside knowledge.',
    '- Preserve the question\'s specificity; do not broaden it. If a reference pointed at a specific described setup, restate that setup ("in a proposed multi-gigawatt space data center cooling design") rather than deleting it, so the existing correct answer stays uniquely correct.',
    '- Do not change the question\'s type, options, correct answer, alternative answers, or which option is correct. Only the wording of the stem (and title) may change.',
    '- For fill-in-the-blank questions, keep at least one run of three or more underscores ("___") in the rewritten questionText.',
    '',
    'Return ONLY a JSON object with this exact shape and no other text:',
    '{"reviews":[{"index":0,"selfContained":true},{"index":1,"selfContained":false,"questionText":"<rewritten stem>","title":"<rewritten title, only if it needed changing>"}]}',
    '',
    '- index is the zero-based position of the question in the list you were given.',
    '- Include one entry for every question, in order.',
    '- When selfContained is true, include only index and selfContained.',
    '- When selfContained is false, include the rewritten questionText (required) and title only if you changed it.',
    '- Do not include any text outside the JSON object.'
  ].join('\n');

  var reviewInputForReview = questions.map(function (q, idx) {
    return {
      index: idx,
      type: q && q.type === 'fitb' ? 'fitb' : 'mcq',
      title: q && typeof q.title === 'string' ? q.title : '',
      questionText: q && typeof q.questionText === 'string' ? q.questionText : '',
      options: q && Array.isArray(q.options) ? q.options.map(function (o) { return { text: o && typeof o.text === 'string' ? o.text : '', isCorrect: !!(o && o.isCorrect) }; }) : [],
      correctAnswer: q && typeof q.correctAnswer === 'string' ? q.correctAnswer : '',
      alternativeAnswers: q && Array.isArray(q.alternativeAnswers) ? q.alternativeAnswers : []
    };
  });
  var userMsgForReview = 'Questions to review (judge each as if you have not seen any source; index is the position starting at 0):\n' + JSON.stringify(reviewInputForReview);

  var reviewLogStartForServiceWorker = Date.now();
  var reviewRequestMessagesForLog = [
    { role: 'system', content: systemPromptForReview },
    { role: 'user', content: userMsgForReview }
  ];
  var reviewApiParamsForLog = { stream: false, response_format: { type: 'json_object' }, model: model };

  try {
    var MAX_RETRIES_FOR_REVIEW = 2;
    var RETRY_DELAYS_FOR_REVIEW = [1500, 3000];
    var RETRYABLE_FOR_REVIEW = [429, 502, 503, 504];
    var respForReview = null;
    var lastErrForReview = null;
    for (var retryForReview = 0; retryForReview <= MAX_RETRIES_FOR_REVIEW; retryForReview++) {
      if (signal && signal.aborted) {
        writeSecondaryLlmLogForServiceWorker({ requestType: 'quiz-review', startTime: reviewLogStartForServiceWorker, model: model, status: 'cancelled', requestMessages: reviewRequestMessagesForLog, apiParams: reviewApiParamsForLog, responseContent: '' });
        return questions;
      }
      if (retryForReview > 0) await delayForServiceWorker(RETRY_DELAYS_FOR_REVIEW[retryForReview - 1], signal);
      lastErrForReview = null;
      try {
        respForReview = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKey,
            'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
            'X-OpenRouter-Title': 'Agentic Browser Chat'
          },
          body: JSON.stringify({
            model: model,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPromptForReview },
              { role: 'user', content: userMsgForReview }
            ]
          }),
          signal: signal || undefined
        });
        if (!respForReview.ok && RETRYABLE_FOR_REVIEW.indexOf(respForReview.status) !== -1 && retryForReview < MAX_RETRIES_FOR_REVIEW) {
          lastErrForReview = new Error('HTTP ' + respForReview.status);
          respForReview = null;
          continue;
        }
        break;
      } catch (fetchErrForReview) {
        if (signal && signal.aborted) {
          writeSecondaryLlmLogForServiceWorker({ requestType: 'quiz-review', startTime: reviewLogStartForServiceWorker, model: model, status: 'cancelled', requestMessages: reviewRequestMessagesForLog, apiParams: reviewApiParamsForLog, responseContent: '' });
          return questions;
        }
        lastErrForReview = fetchErrForReview;
        if (retryForReview >= MAX_RETRIES_FOR_REVIEW) break;
      }
    }

    if (lastErrForReview || !respForReview || !respForReview.ok) {
      writeSecondaryLlmLogForServiceWorker({
        requestType: 'quiz-review',
        startTime: reviewLogStartForServiceWorker,
        model: model,
        status: 'error',
        errorMessage: (lastErrForReview && lastErrForReview.message) || (respForReview ? ('HTTP ' + respForReview.status) : 'Self-containment review request failed.'),
        requestMessages: reviewRequestMessagesForLog,
        apiParams: reviewApiParamsForLog,
        responseContent: ''
      });
      return questions;
    }

    var jsonForReview = await respForReview.json();
    var rawForReview = jsonForReview.choices && jsonForReview.choices[0] && jsonForReview.choices[0].message
      ? (jsonForReview.choices[0].message.content || '') : '';
    writeSecondaryLlmLogForServiceWorker({
      requestType: 'quiz-review',
      startTime: reviewLogStartForServiceWorker,
      model: (jsonForReview && jsonForReview.model) || model,
      status: 'success',
      requestMessages: reviewRequestMessagesForLog,
      apiParams: reviewApiParamsForLog,
      responseContent: rawForReview,
      usage: (jsonForReview && jsonForReview.usage) || null
    });

    var parsedForReview = null;
    try { parsedForReview = JSON.parse(rawForReview); } catch (e) {}
    if (!parsedForReview) {
      var matchForReview = rawForReview.match(/\{[\s\S]*\}/);
      if (matchForReview) { try { parsedForReview = JSON.parse(matchForReview[0]); } catch (e) {} }
    }
    var reviewsForReview = parsedForReview && Array.isArray(parsedForReview.reviews) ? parsedForReview.reviews : null;
    if (!reviewsForReview) return questions;

    var mergedForReview = questions.map(function (q) {
      return (q && typeof q === 'object') ? Object.assign({}, q) : q;
    });
    for (var riForReview = 0; riForReview < reviewsForReview.length; riForReview++) {
      var rForReview = reviewsForReview[riForReview];
      if (!rForReview || typeof rForReview !== 'object') continue;
      if (rForReview.selfContained !== false) continue;
      var targetIdxForReview = rForReview.index;
      if (typeof targetIdxForReview !== 'number' || targetIdxForReview < 0 || targetIdxForReview >= mergedForReview.length) continue;
      var targetForReview = mergedForReview[targetIdxForReview];
      if (!targetForReview || typeof targetForReview !== 'object') continue;
      if (typeof rForReview.questionText === 'string' && rForReview.questionText.trim()) {
        targetForReview.questionText = rForReview.questionText;
      }
      if (typeof rForReview.title === 'string' && rForReview.title.trim()) {
        targetForReview.title = rForReview.title;
      }
    }
    return mergedForReview;
  } catch (e) {
    writeSecondaryLlmLogForServiceWorker({
      requestType: 'quiz-review',
      startTime: reviewLogStartForServiceWorker,
      model: model,
      status: 'error',
      errorMessage: (e && e.message) || 'Self-containment review failed.',
      requestMessages: reviewRequestMessagesForLog,
      apiParams: reviewApiParamsForLog,
      responseContent: ''
    });
    return questions;
  }
}

async function handleAgentGenerateQuestionsForServiceWorker(msgForGenQ, sendResponseForGenQ) {
  var contentForGenQ = typeof msgForGenQ.content === 'string' ? msgForGenQ.content.trim() : '';
  var countForGenQ = (typeof msgForGenQ.count === 'number' && msgForGenQ.count > 0) ? Math.floor(msgForGenQ.count) : 5;
  var focusForGenQ = typeof msgForGenQ.focus === 'string' ? msgForGenQ.focus.trim() : '';
  var validQTypesForGenQ = ['mcq', 'fitb', 'mix'];
  var questionTypeForGenQ = (typeof msgForGenQ.questionType === 'string' && validQTypesForGenQ.indexOf(msgForGenQ.questionType) !== -1) ? msgForGenQ.questionType : 'mix';
  var apiKeyForGenQ = typeof msgForGenQ.apiKey === 'string' ? msgForGenQ.apiKey : '';
  var modelForGenQ = typeof msgForGenQ.model === 'string' ? msgForGenQ.model.trim() : '';

  if (!contentForGenQ) { sendResponseForGenQ({ ok: false, error: 'content is required' }); return; }
  if (!apiKeyForGenQ) { sendResponseForGenQ({ ok: false, error: 'No API key available for question generation' }); return; }
  if (!modelForGenQ) { sendResponseForGenQ({ ok: false, error: 'No model selected' }); return; }

  var requestRecordForGenQ = registerCancellableAgentToolRequestForServiceWorker(msgForGenQ.agentToolRequestId);
  sendResponseForGenQ = wrapCancellableSendResponseForServiceWorker(sendResponseForGenQ, requestRecordForGenQ);

  var typeConstraintForGenQ = questionTypeForGenQ === 'mcq'
    ? 'All questions MUST be MCQ (multiple choice). Do not generate any FITB questions.'
    : questionTypeForGenQ === 'fitb'
      ? 'All questions MUST be FITB (fill-in-the-blank). Do not generate any MCQ questions.'
      : 'You may freely mix MCQ and FITB question types as appropriate for the material.';
  var systemPromptForGenQ = [
    'You are a quiz question generator. Generate exactly ' + countForGenQ + ' quiz question' + (countForGenQ === 1 ? '' : 's') + ' from the provided source material.',
    focusForGenQ ? 'Focus specifically on: ' + focusForGenQ : null,
    typeConstraintForGenQ,
    '',
    'Return ONLY a JSON object with this exact shape and no other text:',
    '{"questions":[{"title":"...","type":"mcq","questionText":"...","options":[{"text":"...","isCorrect":false},{"text":"...","isCorrect":true},{"text":"...","isCorrect":false},{"text":"...","isCorrect":false}],"correctAnswer":"","alternativeAnswers":[],"caseSensitive":false,"explanation":"..."}]}',
    '',
    'Format rules:',
    '- type must be "mcq" or "fitb".',
    '- For MCQ: populate options with exactly 4 entries; set isCorrect:true on exactly one; leave correctAnswer and alternativeAnswers empty.',
    '- For FITB: set options to []; set correctAnswer to the expected answer; list accepted variants in alternativeAnswers. The questionText MUST contain exactly one blank, written as three or more underscores (e.g. "___"), because the reader types a single answer.',
    '- Do not include any text outside the JSON object.',
    '',
    'Choosing what to ask:',
    '- Ask about the ideas that matter most in the material: its key concepts, definitions, causes and effects, distinctions, and the steps of any process. Skip incidental details, such as a number that appears only inside an example, unless the material is about that detail.',
    '- Spread the questions across the whole material rather than drawing them all from its opening, and make each one test a different fact or idea. Never ask the same thing twice in different words.',
    '- Where the material allows, include questions that ask the reader to apply an idea to a case or to tell two ideas apart, not only to recall a definition.',
    '- Use only what the material states. Do not add facts from outside it, and do not correct it from your own knowledge. When it presents an opinion, a prediction, or a disputed claim, attribute that claim in the question to whoever holds it rather than stating it as fact.',
    '- Each question must have exactly one answer that someone who has learned the material would agree is correct. Ask about one thing per question. Avoid negative questions such as "Which is NOT..."; when one cannot be avoided, write NOT in capitals.',
    '',
    'Self-contained questions:',
    '- Each question MUST be fully self-contained: the user attempts it later with NO access to the source material, seeing only the question itself (and, for MCQ, its options). Write every question so it can be understood and answered on its own.',
    '- Embed any context needed to answer directly in the questionText, and name the specific subject, topic, or domain the question concerns so the reader is not left guessing what it is about. For example, prefer "In the HTTP protocol, which status code indicates a requested resource was not found?" over "Which status code indicates a requested resource was not found?".',
    '- Do NOT reference the source material or its structure. This covers two patterns. (1) Document-structure references: avoid phrases such as "according to the passage", "the text above", "in the document", "as mentioned", "the author", "the article", "this section", or "the example shown". (2) Referring to a coined idea, framework, model, theory, argument, or claim as if the reader already knows it: avoid bare phrases such as "in this hiring model", "the philosophy argues", "the framework defines", "the stated alternative", or "the proposed approach". The reader has not seen the source, so a bare "this model" or "the philosophy" means nothing to them.',
    '- Do not handle a source-specific idea (a named framework, model, theory, argument, or claim) by stripping it out; instead introduce or attribute it inside the question stem before asking about it, so the reader knows what is being discussed and the question carries its own premise.',
    ''
  ].concat(QUESTION_WRITING_RULES_FOR_SERVICE_WORKER, [
    '',
    'Examples of self-contained questions (the bad versions reference unseen material or omit the subject; the good versions stand on their own):',
    'MCQ bad: "According to the text, which layer does this protocol operate at?". MCQ good: "In the OSI networking model, at which layer does the TCP protocol operate?" with options "Transport layer" (correct), "Network layer", "Session layer", and "Application layer".',
    'FITB bad: "As the passage states, the powerhouse of the cell is the ___.". FITB good: "In biology, the organelle known as the powerhouse of the cell is the ___." with correctAnswer "mitochondrion" and alternativeAnswers "mitochondria" and "the mitochondrion".',
    'Source-specific idea bad: "What does AI-mandatory mean in this hiring model?" (assumes the reader already knows the model). Good: "A proposed hiring framework sorts roles by how much they depend on AI tools, using categories such as AI-mandatory. In that framework, what does AI-mandatory mean?" with the four options. Introduce or attribute the framework first so the question stands on its own.'
  ]).filter(function (l) { return l !== null; }).join('\n');

  var genQLogStartForServiceWorker = Date.now();
  var genQLoggedForServiceWorker = false;
  var genQRequestMessagesForLog = [
    { role: 'system', content: systemPromptForGenQ },
    { role: 'user', content: contentForGenQ }
  ];
  var genQApiParamsForLog = { stream: false, response_format: { type: 'json_object' }, model: modelForGenQ };
  function logGenQOnceForServiceWorker(fieldsForGenQLog) {
    if (genQLoggedForServiceWorker) return;
    genQLoggedForServiceWorker = true;
    var baseForGenQLog = {
      requestType: 'quiz-generate',
      startTime: genQLogStartForServiceWorker,
      model: modelForGenQ,
      requestMessages: genQRequestMessagesForLog,
      apiParams: genQApiParamsForLog
    };
    for (var kForGenQLog in fieldsForGenQLog) {
      if (Object.prototype.hasOwnProperty.call(fieldsForGenQLog, kForGenQLog)) baseForGenQLog[kForGenQLog] = fieldsForGenQLog[kForGenQLog];
    }
    writeSecondaryLlmLogForServiceWorker(baseForGenQLog);
  }

  try {
    var MAX_RETRIES_FOR_GEN_Q = 2;
    var RETRY_DELAYS_FOR_GEN_Q = [1500, 3000];
    var RETRYABLE_FOR_GEN_Q = [429, 502, 503, 504];
    var responseForGenQ = null;
    var lastErrForGenQ = null;
    for (var retryForGenQ = 0; retryForGenQ <= MAX_RETRIES_FOR_GEN_Q; retryForGenQ++) {
      if (retryForGenQ > 0) {
        await delayForServiceWorker(RETRY_DELAYS_FOR_GEN_Q[retryForGenQ - 1], requestRecordForGenQ ? requestRecordForGenQ.signal : null);
        if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
          logGenQOnceForServiceWorker({ status: 'cancelled' });
          sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
          return;
        }
      }
      lastErrForGenQ = null;
      try {
        responseForGenQ = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + apiKeyForGenQ,
            'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
            'X-OpenRouter-Title': 'Agentic Browser Chat'
          },
          body: JSON.stringify({
            model: modelForGenQ,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPromptForGenQ },
              { role: 'user', content: contentForGenQ }
            ]
          }),
          signal: requestRecordForGenQ ? requestRecordForGenQ.signal : undefined
        });
        if (!responseForGenQ.ok && RETRYABLE_FOR_GEN_Q.indexOf(responseForGenQ.status) !== -1 && retryForGenQ < MAX_RETRIES_FOR_GEN_Q) {
          lastErrForGenQ = new Error('HTTP ' + responseForGenQ.status);
          responseForGenQ = null;
          continue;
        }
        break;
      } catch (fetchErrForGenQ) {
        if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
          logGenQOnceForServiceWorker({ status: 'cancelled' });
          sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
          return;
        }
        lastErrForGenQ = fetchErrForGenQ;
        if (retryForGenQ >= MAX_RETRIES_FOR_GEN_Q) break;
      }
    }

    if (lastErrForGenQ) throw lastErrForGenQ;
    if (!responseForGenQ.ok) {
      var errTextForGenQ = '';
      try { errTextForGenQ = await responseForGenQ.text(); } catch (e) {}
      logGenQOnceForServiceWorker({ status: 'error', errorMessage: 'API error ' + responseForGenQ.status + ': ' + errTextForGenQ.slice(0, 200), responseContent: '' });
      sendResponseForGenQ({ ok: false, error: 'Question generation API error ' + responseForGenQ.status + ': ' + errTextForGenQ.slice(0, 200) });
      return;
    }
    if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
      logGenQOnceForServiceWorker({ status: 'cancelled' });
      sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    var jsonForGenQ = await responseForGenQ.json();
    var rawContentForGenQ = jsonForGenQ.choices && jsonForGenQ.choices[0] && jsonForGenQ.choices[0].message
      ? (jsonForGenQ.choices[0].message.content || '')
      : '';
    logGenQOnceForServiceWorker({
      status: 'success',
      model: (jsonForGenQ && jsonForGenQ.model) || modelForGenQ,
      responseContent: rawContentForGenQ,
      usage: (jsonForGenQ && jsonForGenQ.usage) || null
    });

    var parsedForGenQ = null;
    try { parsedForGenQ = JSON.parse(rawContentForGenQ); } catch (e) {}
    if (!parsedForGenQ) {
      var jsonMatchForGenQ = rawContentForGenQ.match(/\{[\s\S]*\}/);
      if (jsonMatchForGenQ) {
        try { parsedForGenQ = JSON.parse(jsonMatchForGenQ[0]); } catch (e) {}
      }
    }

    var questionsForGenQ = parsedForGenQ && Array.isArray(parsedForGenQ.questions) ? parsedForGenQ.questions : null;
    if (!questionsForGenQ || questionsForGenQ.length === 0) {
      sendResponseForGenQ({ ok: false, error: 'No questions returned by model. Raw response: ' + rawContentForGenQ.slice(0, 200) });
      return;
    }

    questionsForGenQ = await reviewQuestionsSelfContainmentForServiceWorker(questionsForGenQ, apiKeyForGenQ, modelForGenQ, requestRecordForGenQ ? requestRecordForGenQ.signal : null);
    if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
      logGenQOnceForServiceWorker({ status: 'cancelled' });
      sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    // The fixes run in parallel, so several failed questions take as long as one does. Results are
    // collected in the generator's order.
    var outcomesForGenQ = await Promise.all(questionsForGenQ.map(async function (qForGenQ, viForGenQ) {
      var idxLabelForGenQ = 'Question ' + (viForGenQ + 1);
      if (!qForGenQ || typeof qForGenQ !== 'object') {
        return { error: idxLabelForGenQ + ': not an object' };
      }
      var issuesForGenQ = validateQuestionForServiceWorker(qForGenQ);
      if (issuesForGenQ.length === 0) return { question: qForGenQ };
      var fixedForGenQ = await fixQuestionForServiceWorker(qForGenQ, issuesForGenQ, apiKeyForGenQ, modelForGenQ, requestRecordForGenQ ? requestRecordForGenQ.signal : null);
      if (!fixedForGenQ) {
        return { error: idxLabelForGenQ + ': fix attempt returned no result (original issues: ' + issuesForGenQ.join('; ') + ')' };
      }
      var retryIssuesForGenQ = validateQuestionForServiceWorker(fixedForGenQ);
      if (retryIssuesForGenQ.length > 0) {
        return { error: idxLabelForGenQ + ': still invalid after fix attempt (' + retryIssuesForGenQ.join('; ') + ')' };
      }
      return { question: fixedForGenQ };
    }));
    if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
      logGenQOnceForServiceWorker({ status: 'cancelled' });
      sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    var validatedForGenQ = [];
    var validationErrorsForGenQ = [];
    outcomesForGenQ.forEach(function (outcomeForGenQ) {
      if (outcomeForGenQ.question) validatedForGenQ.push(outcomeForGenQ.question);
      else validationErrorsForGenQ.push(outcomeForGenQ.error);
    });

    if (validatedForGenQ.length === 0) {
      sendResponseForGenQ({ ok: false, error: 'All generated questions failed validation: ' + validationErrorsForGenQ.join('; ') });
      return;
    }

    var responsePayloadForGenQ = { ok: true, questions: validatedForGenQ };
    if (validationErrorsForGenQ.length > 0) responsePayloadForGenQ.validationWarnings = validationErrorsForGenQ;
    sendResponseForGenQ(responsePayloadForGenQ);
  } catch (errForGenQ) {
    if (requestRecordForGenQ && requestRecordForGenQ.signal.aborted) {
      logGenQOnceForServiceWorker({ status: 'cancelled' });
      sendResponseForGenQ({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }
    logGenQOnceForServiceWorker({ status: 'error', errorMessage: (errForGenQ && errForGenQ.message) || 'Question generation failed', responseContent: '' });
    sendResponseForGenQ({ ok: false, error: (errForGenQ && errForGenQ.message) || 'Question generation failed' });
  }
}

async function handleAgentWebFetchForServiceWorker(msgForFetch, sendResponseForFetch) {
  var urlForFetch = typeof msgForFetch.url === 'string' ? msgForFetch.url : '';
  var methodForFetch = typeof msgForFetch.method === 'string' ? msgForFetch.method.toUpperCase() : 'GET';
  var bodyForFetch = typeof msgForFetch.body === 'string' ? msgForFetch.body : null;
  var headersForFetch = (msgForFetch.headers && typeof msgForFetch.headers === 'object' && !Array.isArray(msgForFetch.headers))
    ? msgForFetch.headers
    : {};

  if (urlForFetch.startsWith('http://')) {
    urlForFetch = 'https://' + urlForFetch.slice(7);
  }

  if (!urlForFetch.startsWith('https://')) {
    sendResponseForFetch({ ok: false, error: 'Invalid URL: must begin with http:// or https://' });
    return;
  }

  var requestRecordForFetch = registerCancellableAgentToolRequestForServiceWorker(msgForFetch.agentToolRequestId);
  sendResponseForFetch = wrapCancellableSendResponseForServiceWorker(sendResponseForFetch, requestRecordForFetch);

  if (methodForFetch === 'GET') {
    if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
      sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }
    // Check open tabs before cache or network: a tab has authenticated, rendered content
    // that a network fetch cannot access when the page is behind a login or network block.
    try {
      var normalizedRequestUrlForFetch = (function (u) {
        try { var p = new URL(u); p.hash = ''; return p.toString(); } catch (_) { return u; }
      })(urlForFetch);
      var allTabsForFetch = await queryTabsForServiceWorker({});
      var matchingTabForFetch = null;
      for (var ti = 0; ti < allTabsForFetch.length; ti++) {
        var tabForFetch = allTabsForFetch[ti];
        if (!tabForFetch || typeof tabForFetch.url !== 'string') continue;
        var normalizedTabUrlForFetch = (function (u) {
          try { var p = new URL(u); p.hash = ''; return p.toString(); } catch (_) { return u; }
        })(tabForFetch.url);
        if (normalizedTabUrlForFetch === normalizedRequestUrlForFetch) {
          matchingTabForFetch = tabForFetch;
          break;
        }
      }
      if (matchingTabForFetch && typeof matchingTabForFetch.id === 'number') {
        var tabContentResultForFetch = await getTabPageContentForServiceWorker(matchingTabForFetch.id);
        if (tabContentResultForFetch && tabContentResultForFetch.ok) {
          // fromTab: the content is the live page's flattened text, not the page's HTML.
          sendResponseForFetch({
            ok: true,
            url: urlForFetch,
            title: typeof matchingTabForFetch.title === 'string' ? matchingTabForFetch.title : '',
            content: tabContentResultForFetch.content,
            isHtml: true,
            fromTab: true
          });
        } else {
          sendResponseForFetch({
            ok: false,
            error: 'The page is open in a tab but its content could not be read' +
              (tabContentResultForFetch && tabContentResultForFetch.error ? ': ' + tabContentResultForFetch.error : '.')
          });
        }
        return;
      }
    } catch (_tabFetchErrForFetch) {}

    var cachedDataForFetch = await getWebFetchCacheEntryForServiceWorker(urlForFetch);
    if (cachedDataForFetch) {
      sendResponseForFetch(cachedDataForFetch);
      return;
    }
  }

  var fetchOptsForFetch = { method: methodForFetch, headers: headersForFetch, signal: null };
  if (bodyForFetch !== null && methodForFetch !== 'GET' && methodForFetch !== 'HEAD') {
    fetchOptsForFetch.body = bodyForFetch;
  }

  // The 15-second timeout covers only the wait for the response to start. The body gets its own
  // limit, so a server that sends slowly cannot hold the tool until the agent loop's 90-second
  // limit on a round of tools, which stops the whole run. 15 + 30 seconds leaves the summarizer or
  // vision call room inside that.
  var BODY_TIMEOUT_MS_FOR_FETCH = 30000;

  try {
    var controllerForFetch = requestRecordForFetch ? requestRecordForFetch.controller : new AbortController();
    fetchOptsForFetch.signal = controllerForFetch.signal;
    var timeoutIdForFetch = setTimeout(function () { controllerForFetch.abort(); }, 15000);
    var responseForFetch;
    try {
      responseForFetch = await fetch(urlForFetch, fetchOptsForFetch);
    } catch (fetchErrForFetch) {
      sendResponseForFetch({
        ok: false,
        cancelled: Boolean(requestRecordForFetch && requestRecordForFetch.signal.aborted),
        error: fetchErrForFetch.name === 'AbortError' && requestRecordForFetch && requestRecordForFetch.signal.aborted
          ? 'Cancelled'
          : fetchErrForFetch.name === 'AbortError'
          ? 'Fetch timeout: no response after 15000ms'
          : 'Fetch failed: ' + (fetchErrForFetch.message || String(fetchErrForFetch))
      });
      return;
    } finally {
      clearTimeout(timeoutIdForFetch);
    }

    if (!responseForFetch.ok) {
      // The status lets the tool load a page a browser may get past (401, 403, 429, 503) in a tab.
      sendResponseForFetch({ ok: false, status: responseForFetch.status, error: 'HTTP error: ' + responseForFetch.status + ' ' + responseForFetch.statusText });
      return;
    }
    if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
      sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }

    var finalUrlForFetch = responseForFetch.url || urlForFetch;
    if (finalUrlForFetch && finalUrlForFetch !== urlForFetch) {
      try {
        var origHostForFetch = new URL(urlForFetch).hostname;
        var finalHostForFetch = new URL(finalUrlForFetch).hostname;
        if (origHostForFetch !== finalHostForFetch) {
          sendResponseForFetch({
            ok: false,
            error: 'Cross-host redirect: "' + urlForFetch + '" redirected to "' + finalUrlForFetch + '". Use web_fetch with the new URL explicitly if needed.'
          });
          return;
        }
      } catch (_urlErrForFetch) {}
    }

    var contentTypeForFetch = (responseForFetch.headers.get('content-type') || '').toLowerCase();
    var mimeTypeBaseForFetch = contentTypeForFetch.split(';')[0].trim();

    // Image handling: fetch as ArrayBuffer, base64-encode, return for vision analysis.
    var IMAGE_MIMES_FOR_FETCH = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (IMAGE_MIMES_FOR_FETCH.indexOf(mimeTypeBaseForFetch) !== -1) {
      var MAX_IMAGE_BYTES_FOR_FETCH = 10 * 1024 * 1024;
      var imageBodyForFetch;
      try { imageBodyForFetch = await fetchBodyForServiceWorker.readBodyWithCap(responseForFetch, MAX_IMAGE_BYTES_FOR_FETCH, { timeoutMs: BODY_TIMEOUT_MS_FOR_FETCH }); } catch (e) {
        sendResponseForFetch({ ok: false, error: 'Failed to read image: ' + (e && e.message || String(e)) });
        return;
      }
      if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
        sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
        return;
      }
      if (imageBodyForFetch.timedOut) {
        sendResponseForFetch({ ok: false, error: 'Fetch timeout: the image did not finish downloading within ' + BODY_TIMEOUT_MS_FOR_FETCH + 'ms' });
        return;
      }
      if (imageBodyForFetch.truncated) {
        sendResponseForFetch({ ok: false, error: 'Image too large (over 10 MB).' });
        return;
      }
      var imageBytesForFetch = imageBodyForFetch.bytes;
      var imageBinaryForFetch = '';
      var CHUNK_FOR_FETCH = 8192;
      for (var ci = 0; ci < imageBytesForFetch.length; ci += CHUNK_FOR_FETCH) {
        imageBinaryForFetch += String.fromCharCode.apply(null, imageBytesForFetch.subarray(ci, ci + CHUNK_FOR_FETCH));
      }
      var imageDataUrlForFetch = 'data:' + mimeTypeBaseForFetch + ';base64,' + btoa(imageBinaryForFetch);
      var imageResponseForCache = {
        ok: true,
        url: finalUrlForFetch || urlForFetch,
        isImage: true,
        mimeType: mimeTypeBaseForFetch,
        dataUrl: imageDataUrlForFetch,
        size: imageBytesForFetch.length
      };
      var IMAGE_CACHE_MAX_DATAURL_FOR_FETCH = 2 * 1024 * 1024; // skip cache for dataUrls > 2 MB
      if (methodForFetch === 'GET' && imageDataUrlForFetch.length <= IMAGE_CACHE_MAX_DATAURL_FOR_FETCH) {
        await setWebFetchCacheEntryForServiceWorker(urlForFetch, imageResponseForCache);
      }
      sendResponseForFetch(imageResponseForCache);
      return;
    }

    // Document handling: fetch as ArrayBuffer, parse in-place, return extracted text.
    var DOC_MIMES_FOR_FETCH = [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'application/vnd.oasis.opendocument.spreadsheet',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    ];
    var DOC_EXTS_FOR_FETCH = ['pdf', 'docx', 'xlsx', 'xls', 'ods', 'pptx'];
    var urlPathForDocExtCheck = (finalUrlForFetch || urlForFetch).split('?')[0].toLowerCase();
    var urlExtForFetch = urlPathForDocExtCheck.split('.').pop() || '';
    var isDocTypeForFetch = DOC_MIMES_FOR_FETCH.indexOf(mimeTypeBaseForFetch) !== -1 ||
      (mimeTypeBaseForFetch === 'application/octet-stream' && DOC_EXTS_FOR_FETCH.indexOf(urlExtForFetch) !== -1);

    if (isDocTypeForFetch) {
      var MAX_DOC_BYTES_FOR_FETCH = 50 * 1024 * 1024;
      var docBodyForFetch;
      try { docBodyForFetch = await fetchBodyForServiceWorker.readBodyWithCap(responseForFetch, MAX_DOC_BYTES_FOR_FETCH, { timeoutMs: BODY_TIMEOUT_MS_FOR_FETCH }); } catch (e) {
        sendResponseForFetch({ ok: false, error: 'Failed to read document: ' + (e && e.message || String(e)) });
        return;
      }
      if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
        sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
        return;
      }
      if (docBodyForFetch.timedOut) {
        sendResponseForFetch({ ok: false, error: 'Fetch timeout: the document did not finish downloading within ' + BODY_TIMEOUT_MS_FOR_FETCH + 'ms' });
        return;
      }
      if (docBodyForFetch.truncated) {
        sendResponseForFetch({ ok: false, error: 'Document too large (over 50 MB).' });
        return;
      }
      var docBufForFetch = docBodyForFetch.bytes.buffer;
      if (!fileParsingForServiceWorker || typeof fileParsingForServiceWorker.parseFileBuffer !== 'function') {
        sendResponseForFetch({ ok: false, error: 'File parser unavailable.' });
        return;
      }
      var fileNameForDocFetch = urlPathForDocExtCheck.split('/').pop() || 'document';
      var mimeForParseFetch = mimeTypeBaseForFetch !== 'application/octet-stream'
        ? mimeTypeBaseForFetch
        : ('application/' + urlExtForFetch);
      // A fetched PDF can be a scan just as an attached one can, so it takes the same page-aware
      // path. Cancellation is threaded through because transcription can run several requests,
      // and the parsed result (transcriptions included) is cached under the URL, so a repeat
      // fetch of the same document does not pay for the vision calls again.
      var canTranscribePdfForFetch = String(mimeForParseFetch || '').toLowerCase() === 'application/pdf'
        && typeof fileParsingForServiceWorker.parsePdfPages === 'function'
        && typeof fileParsingForServiceWorker.joinPdfPages === 'function'
        && typeof fileParsingForServiceWorker.normalizeParsedText === 'function';
      // A fetched document is never stored, so there is no blob to page: whatever comes back here
      // is all the model will ever see of it. That makes the small inline budget the right cap,
      // and it is why this path truncates rather than keeping the whole text like an attachment.
      var docMaxCharsForFetch = Number(fileParsingForServiceWorker.maxInlineTextChars) || 200000;
      try {
        var docParseResultForFetch = canTranscribePdfForFetch
          ? await parsePdfWithPageTranscriptionForServiceWorker(
            docBufForFetch,
            requestRecordForFetch ? requestRecordForFetch.signal : null,
            docMaxCharsForFetch
          )
          : await fileParsingForServiceWorker.parseFileBuffer(
            fileNameForDocFetch, mimeForParseFetch, docBufForFetch, { maxChars: docMaxCharsForFetch }
          );
        if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
          sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
          return;
        }
        var docResponseForCache = {
          ok: true,
          url: finalUrlForFetch || urlForFetch,
          isDocument: true,
          mimeType: mimeTypeBaseForFetch,
          fileName: fileNameForDocFetch,
          text: docParseResultForFetch && docParseResultForFetch.text ? docParseResultForFetch.text : '',
          truncated: Boolean(docParseResultForFetch && docParseResultForFetch.truncated),
          truncationNote: (docParseResultForFetch && docParseResultForFetch.truncationNote) || '',
          size: docBufForFetch.byteLength
        };
        if (methodForFetch === 'GET') {
          await setWebFetchCacheEntryForServiceWorker(urlForFetch, docResponseForCache);
        }
        sendResponseForFetch(docResponseForCache);
      } catch (docErrForFetch) {
        sendResponseForFetch({ ok: false, error: 'Document parsing failed: ' + (docErrForFetch && docErrForFetch.message || String(docErrForFetch)) });
      }
      return;
    }

    var isBinaryForFetch = contentTypeForFetch.includes('application/') &&
      !contentTypeForFetch.includes('json') &&
      !contentTypeForFetch.includes('xml') &&
      !contentTypeForFetch.includes('text');
    if (isBinaryForFetch) {
      sendResponseForFetch({ ok: false, error: 'Unsupported content type: ' + mimeTypeBaseForFetch });
      return;
    }

    // A page is read up to the size cap or the body timeout and the rest of the download is
    // cancelled. Unlike an image or a document, the start of a page is still useful, so the cut is
    // flagged for the tool to tell the model it saw only the start. The cap still leaves a lot. The
    // first 10 MB of the 15 MB single-page HTML spec flattens to 1.1 million characters.
    var MAX_TEXT_BYTES_FOR_FETCH = 10 * 1024 * 1024;
    var textBodyForFetch = await fetchBodyForServiceWorker.readBodyWithCap(responseForFetch, MAX_TEXT_BYTES_FOR_FETCH, { timeoutMs: BODY_TIMEOUT_MS_FOR_FETCH });
    if (textBodyForFetch.timedOut && !textBodyForFetch.bytes.length) {
      sendResponseForFetch({ ok: false, error: 'Fetch timeout: no content arrived within ' + BODY_TIMEOUT_MS_FOR_FETCH + 'ms of the response' });
      return;
    }
    var rawTextForFetch = fetchBodyForServiceWorker.decodeUtf8(textBodyForFetch.bytes, textBodyForFetch.truncated);
    if (requestRecordForFetch && requestRecordForFetch.signal.aborted) {
      sendResponseForFetch({ ok: false, cancelled: true, error: 'Cancelled' });
      return;
    }
    var titleMatchForFetch = rawTextForFetch.match(/<title[^>]*>([^<]*)<\/title>/i);
    var titleForFetch = titleMatchForFetch ? titleMatchForFetch[1].trim() : '';
    var isHtmlForFetch = contentTypeForFetch.includes('text/html') || rawTextForFetch.trimStart().startsWith('<');

    // mimeType lets the tool tell a JSON answer, which it returns raw when no prompt was given,
    // from a text page, which it summarizes. The url is where a redirect on the same host ended:
    // the page's relative links resolve against it, and the run matches the page to its search hit
    // by both it and the URL asked for.
    var successResponseForFetch = {
      ok: true,
      url: finalUrlForFetch || urlForFetch,
      title: titleForFetch,
      content: rawTextForFetch,
      isHtml: isHtmlForFetch,
      mimeType: mimeTypeBaseForFetch
    };
    if (textBodyForFetch.truncated) {
      var readBytesForFetch = textBodyForFetch.bytes.length;
      var readSizeForFetch = readBytesForFetch >= 1024 * 1024
        ? (readBytesForFetch / (1024 * 1024)).toFixed(1).replace(/\.0$/, '') + ' MB'
        : Math.max(1, Math.round(readBytesForFetch / 1024)) + ' KB';
      successResponseForFetch.truncated = true;
      successResponseForFetch.timedOut = textBodyForFetch.timedOut;
      successResponseForFetch.truncationNote = textBodyForFetch.timedOut
        ? 'the first ' + readSizeForFetch + ' (all that arrived within ' + (BODY_TIMEOUT_MS_FOR_FETCH / 1000) + ' seconds)'
        : 'the first ' + readSizeForFetch;
    }
    // A page cut short by the timeout is not cached, because the next attempt may get all of it.
    if (methodForFetch === 'GET' && !textBodyForFetch.timedOut) {
      await setWebFetchCacheEntryForServiceWorker(urlForFetch, successResponseForFetch);
    }
    sendResponseForFetch(successResponseForFetch);
  } catch (errForFetch) {
    sendResponseForFetch({ ok: false, error: (errForFetch && errForFetch.message) || 'Unexpected fetch error' });
  }
}

// ---- web_fetch's background tab ----
// web_fetch loads a page here, once, when fetching it gave almost no text (a page its scripts build)
// or a 401, 403, 429 or 503 that a real browser may get past. agent/webFetchRules.js decides when, and
// allows it only for a URL the user gave or a web_search returned. The tab opens in the background
// next to the run's tab, muted, is read once its text stops growing, and is closed before the reply
// goes out, on a stop and on an error too. Only the offscreen loop may ask: a page's content script
// could otherwise have pages opened in the user's signed-in browser.
//
// At most two such tabs are open at once, and a third request waits its turn within the time limit.
// Each open tab's id is kept in chrome.storage.session until it is closed, and the worker closes any
// left there when it starts, in case the worker stopped while one was open.
const FETCH_TAB_MAX_OPEN_FOR_SERVICE_WORKER = 2;
// Waiting for a turn, loading, settling and reading together. The tool asks for a tab only within
// 35 seconds of its start and the round of tools has 90, so the summarizer still has time after.
const FETCH_TAB_TOTAL_MS_FOR_SERVICE_WORKER = 25000;
// Held back from waiting for a turn and for the load, so settling and reading still fit.
const FETCH_TAB_READ_RESERVE_MS_FOR_SERVICE_WORKER = 4000;
const FETCH_TAB_SETTLE_MAX_MS_FOR_SERVICE_WORKER = 6000;
const FETCH_TAB_SETTLE_POLL_MS_FOR_SERVICE_WORKER = 400;
const FETCH_TABS_SESSION_KEY_FOR_SERVICE_WORKER = 'abchatWebFetchTabs';
let openFetchTabCountForServiceWorker = 0;
const fetchTabWaitersForServiceWorker = [];
let fetchTabsStoreQueueForServiceWorker = Promise.resolve();

// Resolves true with a turn to open a tab, or false when the wait ran out or was stopped.
function acquireFetchTabSlotForServiceWorker(signalForSlot, msForSlot) {
  if (openFetchTabCountForServiceWorker < FETCH_TAB_MAX_OPEN_FOR_SERVICE_WORKER) {
    openFetchTabCountForServiceWorker += 1;
    return Promise.resolve(true);
  }
  return new Promise(function (resolveForSlot) {
    var waiterForSlot = { done: false, grant: null };
    var timerForSlot = null;
    var onAbortForSlot = function () { finishForSlot(false); };
    var finishForSlot = function (grantedForSlot) {
      if (waiterForSlot.done) return;
      waiterForSlot.done = true;
      clearTimeout(timerForSlot);
      if (signalForSlot) signalForSlot.removeEventListener('abort', onAbortForSlot);
      var atForSlot = fetchTabWaitersForServiceWorker.indexOf(waiterForSlot);
      if (atForSlot !== -1) fetchTabWaitersForServiceWorker.splice(atForSlot, 1);
      resolveForSlot(grantedForSlot);
    };
    // The releasing request hands its turn over, so the count does not change.
    waiterForSlot.grant = function () { finishForSlot(true); };
    if (signalForSlot) {
      if (signalForSlot.aborted) { resolveForSlot(false); return; }
      signalForSlot.addEventListener('abort', onAbortForSlot, { once: true });
    }
    timerForSlot = setTimeout(function () { finishForSlot(false); }, Math.max(0, msForSlot));
    fetchTabWaitersForServiceWorker.push(waiterForSlot);
  });
}

function releaseFetchTabSlotForServiceWorker() {
  var nextForRelease = fetchTabWaitersForServiceWorker.shift();
  if (nextForRelease) {
    nextForRelease.grant();
    return;
  }
  openFetchTabCountForServiceWorker = Math.max(0, openFetchTabCountForServiceWorker - 1);
}

// One read-modify-write of the stored tab ids at a time, so the start-up sweep and a new tab never
// overwrite each other. A failed read changes nothing and closes nothing.
function updateFetchTabsStoreForServiceWorker(changeForStore) {
  fetchTabsStoreQueueForServiceWorker = fetchTabsStoreQueueForServiceWorker.then(function () {
    return new Promise(function (resolveForStore) {
      try {
        chrome.storage.session.get(FETCH_TABS_SESSION_KEY_FOR_SERVICE_WORKER, function (storedForStore) {
          if (chrome.runtime.lastError) { resolveForStore(); return; }
          var listForStore = storedForStore && Array.isArray(storedForStore[FETCH_TABS_SESSION_KEY_FOR_SERVICE_WORKER])
            ? storedForStore[FETCH_TABS_SESSION_KEY_FOR_SERVICE_WORKER].filter(function (idForStore) { return typeof idForStore === 'number'; })
            : [];
          var payloadForStore = {};
          payloadForStore[FETCH_TABS_SESSION_KEY_FOR_SERVICE_WORKER] = changeForStore(listForStore);
          chrome.storage.session.set(payloadForStore, function () { void chrome.runtime.lastError; resolveForStore(); });
        });
      } catch (errForStore) {
        resolveForStore();
      }
    });
  });
  return fetchTabsStoreQueueForServiceWorker;
}

function closeLeftoverFetchTabsForServiceWorker() {
  return updateFetchTabsStoreForServiceWorker(function (idsForSweep) {
    idsForSweep.forEach(function (idForSweep) {
      try { chrome.tabs.remove(idForSweep, function () { void chrome.runtime.lastError; }); } catch (errForSweep) {}
    });
    return [];
  });
}

function closeFetchTabForServiceWorker(tabIdForClose) {
  return new Promise(function (resolveForClose) {
    try {
      chrome.tabs.remove(tabIdForClose, function () { void chrome.runtime.lastError; resolveForClose(); });
    } catch (errForClose) {
      resolveForClose();
    }
  }).then(function () {
    return updateFetchTabsStoreForServiceWorker(function (idsForClose) {
      return idsForClose.filter(function (idForClose) { return idForClose !== tabIdForClose; });
    });
  });
}

function createTabForFetchForServiceWorker(optionsForCreate) {
  return new Promise(function (resolveForCreate) {
    try {
      chrome.tabs.create(optionsForCreate, function (tabForCreate) {
        var errForCreate = chrome.runtime.lastError;
        resolveForCreate(errForCreate || !tabForCreate || typeof tabForCreate.id !== 'number'
          ? { error: (errForCreate && errForCreate.message) || 'unknown error' }
          : { tab: tabForCreate });
      });
    } catch (errForCreate) {
      resolveForCreate({ error: (errForCreate && errForCreate.message) || 'unknown error' });
    }
  });
}

// Opens the page in a muted background tab next to the run's tab, and records the tab's id at once.
async function openFetchTabForServiceWorker(urlForOpen, nearTabIdForOpen) {
  var optionsForOpen = { url: urlForOpen, active: false };
  var nearTabForOpen = typeof nearTabIdForOpen === 'number' ? await getTabByIdForServiceWorker(nearTabIdForOpen) : null;
  if (nearTabForOpen && typeof nearTabForOpen.windowId === 'number' && typeof nearTabForOpen.index === 'number') {
    optionsForOpen.windowId = nearTabForOpen.windowId;
    optionsForOpen.index = nearTabForOpen.index + 1;
  }
  var openedForOpen = await createTabForFetchForServiceWorker(optionsForOpen);
  if (!openedForOpen.tab && optionsForOpen.windowId !== undefined) {
    // A popup or app window takes no new tabs, so the page opens in the last normal window instead.
    openedForOpen = await createTabForFetchForServiceWorker({ url: urlForOpen, active: false });
  }
  if (openedForOpen.tab) {
    var idForOpen = openedForOpen.tab.id;
    await updateFetchTabsStoreForServiceWorker(function (idsForOpen) {
      return idsForOpen.indexOf(idForOpen) === -1 ? idsForOpen.concat([idForOpen]) : idsForOpen;
    });
    try { chrome.tabs.update(idForOpen, { muted: true }, function () { void chrome.runtime.lastError; }); } catch (errForMute) {}
  }
  return openedForOpen;
}

// Resolves 'complete', 'timeout', 'gone' (the tab was closed) or 'aborted'.
function waitForFetchTabLoadForServiceWorker(tabIdForLoad, msForLoad, signalForLoad) {
  return new Promise(function (resolveForLoad) {
    var doneForLoad = false;
    var timerForLoad = null;
    var onUpdatedForLoad = function (idForUpdated, changeForUpdated) {
      if (idForUpdated === tabIdForLoad && changeForUpdated && changeForUpdated.status === 'complete') finishForLoad('complete');
    };
    var onRemovedForLoad = function (idForRemoved) {
      if (idForRemoved === tabIdForLoad) finishForLoad('gone');
    };
    var onAbortForLoad = function () { finishForLoad('aborted'); };
    var finishForLoad = function (outcomeForLoad) {
      if (doneForLoad) return;
      doneForLoad = true;
      clearTimeout(timerForLoad);
      chrome.tabs.onUpdated.removeListener(onUpdatedForLoad);
      chrome.tabs.onRemoved.removeListener(onRemovedForLoad);
      if (signalForLoad) signalForLoad.removeEventListener('abort', onAbortForLoad);
      resolveForLoad(outcomeForLoad);
    };
    chrome.tabs.onUpdated.addListener(onUpdatedForLoad);
    chrome.tabs.onRemoved.addListener(onRemovedForLoad);
    if (signalForLoad) {
      if (signalForLoad.aborted) { finishForLoad('aborted'); return; }
      signalForLoad.addEventListener('abort', onAbortForLoad, { once: true });
    }
    timerForLoad = setTimeout(function () { finishForLoad('timeout'); }, Math.max(0, msForLoad));
    // The load may have finished before the listener was added.
    chrome.tabs.get(tabIdForLoad, function (tabForLoad) {
      if (chrome.runtime.lastError || !tabForLoad) { void chrome.runtime.lastError; finishForLoad('gone'); return; }
      if (tabForLoad.status === 'complete' && !tabForLoad.pendingUrl) finishForLoad('complete');
    });
  });
}

// The length of the page's visible text, or -1 when it cannot be read.
function textLengthInFetchTabForServiceWorker(tabIdForLength) {
  return new Promise(function (resolveForLength) {
    try {
      chrome.scripting.executeScript({
        target: { tabId: tabIdForLength },
        func: function () { return document.body ? String(document.body.innerText || '').length : 0; }
      }, function (resultsForLength) {
        if (chrome.runtime.lastError || !Array.isArray(resultsForLength) || !resultsForLength[0]) {
          void chrome.runtime.lastError;
          resolveForLength(-1);
          return;
        }
        resolveForLength(Number(resultsForLength[0].result) || 0);
      });
    } catch (errForLength) {
      resolveForLength(-1);
    }
  });
}

// A page's scripts often fill it in after the load event. Waits until the text has stopped growing
// for two reads and is at least enoughChars long. A page still under that keeps being read to the
// limit, since its data may not have arrived yet.
async function waitForFetchTabTextForServiceWorker(tabIdForSettle, msForSettle, enoughCharsForSettle, signalForSettle) {
  var deadlineForSettle = Date.now() + Math.max(0, msForSettle);
  var lastLengthForSettle = -2;
  var sameReadsForSettle = 0;
  while (Date.now() < deadlineForSettle) {
    if (signalForSettle && signalForSettle.aborted) return;
    var lengthForSettle = await textLengthInFetchTabForServiceWorker(tabIdForSettle);
    sameReadsForSettle = lengthForSettle === lastLengthForSettle ? sameReadsForSettle + 1 : 0;
    lastLengthForSettle = lengthForSettle;
    if (sameReadsForSettle >= 2 && lengthForSettle >= enoughCharsForSettle) return;
    await delayForServiceWorker(Math.min(FETCH_TAB_SETTLE_POLL_MS_FOR_SERVICE_WORKER, Math.max(0, deadlineForSettle - Date.now())), signalForSettle);
  }
}

// A host with or without "www." is the same site; anything else is a different one.
function siteHostForFetchTabForServiceWorker(urlForHost) {
  try { return new URL(urlForHost).hostname.toLowerCase().replace(/^www\./, ''); } catch (errForHost) { return ''; }
}

async function handleAgentWebFetchViaTabForServiceWorker(msgForTab, sendResponseForTab) {
  var urlForTab = typeof msgForTab.url === 'string' ? msgForTab.url.trim() : '';
  if (!/^https?:\/\/\S+$/i.test(urlForTab)) {
    sendResponseForTab({ ok: false, error: 'Invalid URL: must begin with http:// or https://' });
    return;
  }
  var enoughCharsForTab = Number(msgForTab.enoughTextChars) > 0 ? Number(msgForTab.enoughTextChars) : 200;
  var recordForTab = registerCancellableAgentToolRequestForServiceWorker(msgForTab.agentToolRequestId);
  sendResponseForTab = wrapCancellableSendResponseForServiceWorker(sendResponseForTab, recordForTab);
  var signalForTab = recordForTab ? recordForTab.signal : null;
  var isStoppedForTab = function () { return Boolean(signalForTab && signalForTab.aborted); };
  var deadlineForTab = Date.now() + FETCH_TAB_TOTAL_MS_FOR_SERVICE_WORKER;
  var msLeftForTab = function (reserveForLeft) { return deadlineForTab - Date.now() - (reserveForLeft || 0); };

  var hasTurnForTab = await acquireFetchTabSlotForServiceWorker(signalForTab, msLeftForTab(FETCH_TAB_READ_RESERVE_MS_FOR_SERVICE_WORKER));
  if (!hasTurnForTab) {
    sendResponseForTab(isStoppedForTab()
      ? { ok: false, cancelled: true, error: 'Cancelled' }
      : { ok: false, error: 'Two other pages were being loaded in background tabs, and neither finished in time.' });
    return;
  }
  var replyForTab = null;
  var tabIdForTab = null;
  try {
    if (isStoppedForTab()) {
      replyForTab = { ok: false, cancelled: true, error: 'Cancelled' };
    } else {
      var openedForTab = await openFetchTabForServiceWorker(urlForTab, msgForTab.nearTabId);
      if (openedForTab.tab) tabIdForTab = openedForTab.tab.id;
      replyForTab = tabIdForTab === null
        ? { ok: false, error: 'Could not open a background tab: ' + openedForTab.error }
        : await readFetchTabForServiceWorker(tabIdForTab, urlForTab, enoughCharsForTab, signalForTab, msLeftForTab);
    }
  } catch (errForTab) {
    replyForTab = { ok: false, error: 'Loading the page in a background tab failed: ' + ((errForTab && errForTab.message) || String(errForTab)) };
  } finally {
    // Closed before the reply goes out, so the tool never hands back while the tab is still open.
    if (tabIdForTab !== null) await closeFetchTabForServiceWorker(tabIdForTab);
    releaseFetchTabSlotForServiceWorker();
  }
  if (isStoppedForTab()) replyForTab = { ok: false, cancelled: true, error: 'Cancelled' };
  if (replyForTab && replyForTab.ok) await setWebFetchCacheEntryForServiceWorker(urlForTab, replyForTab);
  sendResponseForTab(replyForTab);
}

async function readFetchTabForServiceWorker(tabIdForRead, urlForRead, enoughCharsForRead, signalForRead, msLeftForRead) {
  var cancelledForRead = { ok: false, cancelled: true, error: 'Cancelled' };
  var loadedForRead = await waitForFetchTabLoadForServiceWorker(tabIdForRead, msLeftForRead(FETCH_TAB_READ_RESERVE_MS_FOR_SERVICE_WORKER), signalForRead);
  if (loadedForRead === 'aborted' || (signalForRead && signalForRead.aborted)) return cancelledForRead;
  if (loadedForRead === 'gone') return { ok: false, error: 'The background tab was closed before the page loaded.' };
  // A page still loading at the limit is read as far as it got.
  var tabNowForRead = await getTabByIdForServiceWorker(tabIdForRead);
  var landedUrlForRead = tabNowForRead ? String(tabNowForRead.url || tabNowForRead.pendingUrl || '') : '';
  if (/^https?:/i.test(landedUrlForRead) && siteHostForFetchTabForServiceWorker(landedUrlForRead) !== siteHostForFetchTabForServiceWorker(urlForRead)) {
    return { ok: false, error: 'In the tab the page went to ' + siteHostForFetchTabForServiceWorker(landedUrlForRead) + ' instead, often a sign-in page, so it was not read.' };
  }
  await waitForFetchTabTextForServiceWorker(tabIdForRead, Math.min(FETCH_TAB_SETTLE_MAX_MS_FOR_SERVICE_WORKER, msLeftForRead(2000)), enoughCharsForRead, signalForRead);
  if (signalForRead && signalForRead.aborted) return cancelledForRead;
  var contentForRead = await getTabPageContentForServiceWorker(tabIdForRead);
  if (signalForRead && signalForRead.aborted) return cancelledForRead;
  if (!contentForRead || !contentForRead.ok) {
    return { ok: false, error: 'The page loaded in a background tab but could not be read' + (contentForRead && contentForRead.error ? ': ' + contentForRead.error : '.') };
  }
  var tabAfterForRead = await getTabByIdForServiceWorker(tabIdForRead);
  // Where the tab ended up on the same site, after any redirect, as a network fetch reports it.
  var endedAtForRead = tabAfterForRead ? String(tabAfterForRead.url || '') : '';
  return {
    ok: true,
    url: /^https?:\/\//i.test(endedAtForRead) ? endedAtForRead : urlForRead,
    title: tabAfterForRead ? String(tabAfterForRead.title || '') : '',
    content: String(contentForRead.content || ''),
    isHtml: true,
    fromTab: true,
    viaBackgroundTab: true
  };
}

// --- Offscreen document (shared host: audio playback + agent run loop) ---

// Only one offscreen document may exist per extension, so audio playback and the
// agent orchestration loop share it. All capability reasons are declared up front
// at creation time because an existing document's reasons cannot be changed without
// closing it: WORKERS (the eval tool's sandbox Worker), DOM_PARSER (create_document's
// DOMParser), BLOBS (generated file/blob URLs), AUDIO_PLAYBACK (reminder beep).
const OFFSCREEN_URL_FOR_SERVICE_WORKER = 'offscreen/offscreen.html';
const OFFSCREEN_REASONS_FOR_SERVICE_WORKER = ['AUDIO_PLAYBACK', 'WORKERS', 'DOM_PARSER', 'BLOBS'];

// Concurrent callers must not both call createDocument (Chrome throws "Only a single
// offscreen document may be created"). Serialize creation behind one in-flight promise.
let offscreenCreateInFlightForServiceWorker = null;
// Keepalive refcount: while > 0 an agent run (or other long-lived consumer) needs the
// document kept open. Audio playback is fire-and-forget and does not take a ref. The
// document is currently never proactively closed; the refcount exists so future cleanup
// can avoid closing the doc out from under an active run.
let offscreenKeepAliveRefCountForServiceWorker = 0;

async function offscreenDocumentExistsForServiceWorker() {
  if (!chrome.offscreen) return false;
  var offscreenUrl = chrome.runtime.getURL(OFFSCREEN_URL_FOR_SERVICE_WORKER);
  try {
    var existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    return existingContexts.length > 0;
  } catch (e) {
    // getContexts not available in older Chrome; fall back to attempting creation.
    return false;
  }
}

async function ensureOffscreenDocumentForServiceWorker() {
  if (!chrome.offscreen) return false;
  if (await offscreenDocumentExistsForServiceWorker()) return true;
  if (offscreenCreateInFlightForServiceWorker) {
    try { await offscreenCreateInFlightForServiceWorker; } catch (e) { /* fall through */ }
    return offscreenDocumentExistsForServiceWorker();
  }
  offscreenCreateInFlightForServiceWorker = chrome.offscreen.createDocument({
    url: OFFSCREEN_URL_FOR_SERVICE_WORKER,
    reasons: OFFSCREEN_REASONS_FOR_SERVICE_WORKER,
    justification: 'Play reminder alerts and host the agent run loop so it survives page reloads.'
  });
  try {
    await offscreenCreateInFlightForServiceWorker;
    return true;
  } catch (e) {
    // A concurrent create may have already won the race; treat an existing doc as success.
    return offscreenDocumentExistsForServiceWorker();
  } finally {
    offscreenCreateInFlightForServiceWorker = null;
  }
}

function acquireOffscreenKeepAliveForServiceWorker() {
  offscreenKeepAliveRefCountForServiceWorker += 1;
}

function releaseOffscreenKeepAliveForServiceWorker() {
  offscreenKeepAliveRefCountForServiceWorker = Math.max(0, offscreenKeepAliveRefCountForServiceWorker - 1);
}

// Deliver agentRunStart to the offscreen document, retrying until it acks. Right after the
// offscreen document is created its scripts are still loading, so the first send can land
// before agentRun.js has registered its listener and would be silently dropped. The offscreen
// listener responds { ok: true }; we retry on a missing/failed ack a few times, then give up
// and reset the initiator's UI by synthesizing a stream_end for that chat.
const AGENT_RUN_START_MAX_RETRIES_FOR_SERVICE_WORKER = 8;
const AGENT_RUN_START_RETRY_DELAY_MS_FOR_SERVICE_WORKER = 250;

function deliverAgentRunStartForServiceWorker(paramsForDeliver, attemptForDeliver) {
  chrome.runtime.sendMessage({ action: "agentRunStart", params: paramsForDeliver }, function (respForDeliver) {
    const ackedForDeliver = !chrome.runtime.lastError && respForDeliver && respForDeliver.ok === true;
    if (ackedForDeliver) return;
    if (attemptForDeliver < AGENT_RUN_START_MAX_RETRIES_FOR_SERVICE_WORKER) {
      setTimeout(function () {
        deliverAgentRunStartForServiceWorker(paramsForDeliver, attemptForDeliver + 1);
      }, AGENT_RUN_START_RETRY_DELAY_MS_FOR_SERVICE_WORKER);
      return;
    }
    // Gave up. Release the keepalive ref taken at agentRunStart and clear the run mapping,
    // then tell every tab the run ended so the initiator stops showing "working".
    releaseOffscreenKeepAliveForServiceWorker();
    const chatIdForGiveUp = Number(paramsForDeliver && paramsForDeliver.chatId);
    if (!Number.isFinite(chatIdForGiveUp)) return;
    offscreenRunTargetTabsForServiceWorker.delete(chatIdForGiveUp);
    streamSnapshotsForServiceWorker.delete(chatIdForGiveUp);
    const deliverActionForGiveUp = actionsForServiceWorker.streamReceiverDeliver || "streamReceiverDeliver";
    chrome.tabs.query({}, function (tabsForGiveUp) {
      if (!Array.isArray(tabsForGiveUp)) return;
      for (var iForGiveUp = 0; iForGiveUp < tabsForGiveUp.length; iForGiveUp++) {
        var tabForGiveUp = tabsForGiveUp[iForGiveUp];
        if (!tabForGiveUp || typeof tabForGiveUp.id !== "number") continue;
        try {
          chrome.tabs.sendMessage(tabForGiveUp.id, {
            action: deliverActionForGiveUp,
            event: "stream_end",
            chatId: chatIdForGiveUp,
            originatorTabId: null,
            payload: { orphaned: true }
          }, { frameId: 0 }, function () { void chrome.runtime.lastError; });
        } catch (errForGiveUp) {}
      }
    });
  });
}

// Relays a /compact request to the offscreen document. A document created a moment ago may not
// have registered its listener yet, which comes back as no answer, so the request is sent again a
// few times. Once the listener has it, the answer arrives when the compaction ends.
const COMPACT_NOW_MAX_ATTEMPTS_FOR_SERVICE_WORKER = 8;
const COMPACT_NOW_RETRY_DELAY_MS_FOR_SERVICE_WORKER = 250;

async function relayCompactNowForServiceWorker(paramsForRelay) {
  const ensuredForRelay = await ensureOffscreenDocumentForServiceWorker();
  if (!ensuredForRelay) return { ok: false, reason: 'unavailable' };
  for (let attemptForRelay = 0; attemptForRelay < COMPACT_NOW_MAX_ATTEMPTS_FOR_SERVICE_WORKER; attemptForRelay++) {
    const answerForRelay = await sendOffscreenMessageForServiceWorker({
      action: actionsForServiceWorker.agentCompactNowOffscreen || "agentCompactNowOffscreen",
      params: paramsForRelay
    });
    if (answerForRelay && typeof answerForRelay.ok === 'boolean') return answerForRelay;
    await new Promise(function (resolveForRelayDelay) {
      setTimeout(resolveForRelayDelay, COMPACT_NOW_RETRY_DELAY_MS_FOR_SERVICE_WORKER);
    });
  }
  return { ok: false, reason: 'unavailable' };
}

async function playReminderBeepViaOffscreenForServiceWorker() {
  var ensured = await ensureOffscreenDocumentForServiceWorker();
  if (!ensured) return;
  chrome.runtime.sendMessage({ action: 'playReminderBeep' }, function () {
    if (chrome.runtime.lastError) { /* offscreen not ready yet */ }
  });
}

// --- Scanned PDF transcription (dispatch) ---
//
// A scanned PDF carries no text objects at all, so text extraction returns empty pages and the
// model silently receives a file with no content. Those pages are transcribed by an OCR or vision
// model, and the transcription replaces the page's text before the pages are joined. Born-digital
// PDFs never reach this path, so the common case costs nothing.
//
// The transcription itself runs in the offscreen document. Only the dispatch lives here, because
// transcription is a network-bound job that can run for minutes and a service worker's idle timer
// is reset by events and extension API calls, never by a pending fetch: a job hosted here is
// terminated mid-flight and its caller sees the message channel close. Nothing about a running job
// is kept in this worker's memory for the same reason. Everything needed to finish is carried in
// the job's own completion message, which is itself what wakes the worker back up.

// Under this many non-whitespace characters a page has no usable text of its own. Set above zero
// because a scanned page often still carries a text-layer page number or a stamped header.
const PDF_OCR_MIN_PAGE_CHARS_FOR_SERVICE_WORKER = 48;
const PDF_OCR_JOB_START_MAX_RETRIES_FOR_SERVICE_WORKER = 8;
const PDF_OCR_JOB_START_RETRY_DELAY_MS_FOR_SERVICE_WORKER = 250;
// Comfortably past the job's own budget, so this only fires when the job itself has vanished.
const PDF_OCR_JOB_ABANDON_MS_FOR_SERVICE_WORKER = 960000;

let pdfOcrJobSeqForServiceWorker = 0;
// Jobs whose result is awaited inside this worker rather than delivered to a tab (web_fetch).
// These do need the worker to survive, which is what the keepalive below is for.
const pdfOcrJobWaitersForServiceWorker = new Map();

function arrayBufferToBase64ForServiceWorker(arrayBufferForBase64) {
  var bytesForBase64 = new Uint8Array(arrayBufferForBase64);
  var binaryForBase64 = '';
  var CHUNK_FOR_BASE64 = 0x8000;
  for (var iForBase64 = 0; iForBase64 < bytesForBase64.length; iForBase64 += CHUNK_FOR_BASE64) {
    binaryForBase64 += String.fromCharCode.apply(null, bytesForBase64.subarray(iForBase64, iForBase64 + CHUNK_FOR_BASE64));
  }
  return btoa(binaryForBase64);
}

function sendOffscreenMessageForServiceWorker(payloadForOffscreenMessage) {
  return new Promise(function (resolveForOffscreenMessage) {
    try {
      chrome.runtime.sendMessage(payloadForOffscreenMessage, function (responseForOffscreenMessage) {
        if (chrome.runtime.lastError) {
          resolveForOffscreenMessage(null);
          return;
        }
        resolveForOffscreenMessage(responseForOffscreenMessage || null);
      });
    } catch (errForOffscreenMessage) {
      resolveForOffscreenMessage(null);
    }
  });
}

// The helper models from Settings as stored ('' means the default; shared/secondaryModels.js). A
// failed read gives '' for both, which is the defaults.
function getStoredSecondaryModelsForServiceWorker() {
  return new Promise(function (resolveForModels) {
    const secondaryForModels = (globalThis.ABChatShared || {}).secondaryModels;
    if (!secondaryForModels) {
      resolveForModels({ cheapModel: '', visionModel: '' });
      return;
    }
    const keysForModels = secondaryForModels.STORAGE_KEYS;
    try {
      chrome.storage.local.get([keysForModels.cheap, keysForModels.vision], function (resultForModels) {
        const itemsForModels = (!chrome.runtime.lastError && resultForModels) ? resultForModels : {};
        resolveForModels({
          cheapModel: typeof itemsForModels[keysForModels.cheap] === 'string' ? itemsForModels[keysForModels.cheap] : '',
          visionModel: typeof itemsForModels[keysForModels.vision] === 'string' ? itemsForModels[keysForModels.vision] : ''
        });
      });
    } catch (errForModels) {
      resolveForModels({ cheapModel: '', visionModel: '' });
    }
  });
}

function getStoredApiKeyForServiceWorker() {
  return new Promise(function (resolveForKey) {
    try {
      chrome.storage.local.get(['abchat_api_key'], function (resultForKey) {
        resolveForKey((resultForKey && resultForKey.abchat_api_key) ? String(resultForKey.abchat_api_key) : '');
      });
    } catch (errForKey) {
      resolveForKey('');
    }
  });
}

// Keeps this worker alive across an await that no extension event punctuates. Only the web_fetch
// path needs it: that caller is a tool call waiting on an open message channel, so the worker has
// to still be here when the job finishes. The attachment path deliberately does not take one.
let swKeepAliveRefCountForServiceWorker = 0;
let swKeepAliveTimerForServiceWorker = null;
const SW_KEEPALIVE_INTERVAL_MS_FOR_SERVICE_WORKER = 20000;

function acquireServiceWorkerKeepAliveForServiceWorker() {
  swKeepAliveRefCountForServiceWorker += 1;
  if (swKeepAliveTimerForServiceWorker) return;
  swKeepAliveTimerForServiceWorker = setInterval(function () {
    // Any extension API call resets the idle timer; this is the cheapest one that does.
    try {
      chrome.runtime.getPlatformInfo(function () { void chrome.runtime.lastError; });
    } catch (errForKeepAlive) { /* nothing to do */ }
  }, SW_KEEPALIVE_INTERVAL_MS_FOR_SERVICE_WORKER);
}

function releaseServiceWorkerKeepAliveForServiceWorker() {
  swKeepAliveRefCountForServiceWorker = Math.max(0, swKeepAliveRefCountForServiceWorker - 1);
  if (swKeepAliveRefCountForServiceWorker > 0) return;
  if (swKeepAliveTimerForServiceWorker) {
    clearInterval(swKeepAliveTimerForServiceWorker);
    swKeepAliveTimerForServiceWorker = null;
  }
}

// SHA-256 of the source bytes, used to recognise a file that has already been parsed. Computed
// here rather than in the panel because the panel runs in the page's context, and on a plain
// http:// page that is not a secure context, where crypto.subtle does not exist. digest() does
// not detach the buffer, so the caller keeps its bytes.
async function computeContentHashForServiceWorker(arrayBufferForHash) {
  try {
    const digestForHash = await crypto.subtle.digest('SHA-256', arrayBufferForHash);
    const bytesForHash = new Uint8Array(digestForHash);
    let hexForHash = '';
    for (let iForHash = 0; iForHash < bytesForHash.length; iForHash++) {
      hexForHash += bytesForHash[iForHash].toString(16).padStart(2, '0');
    }
    return hexForHash;
  } catch (errForHash) {
    // Without a hash this file is simply parsed as if it were new.
    return '';
  }
}

async function findReusableAttachmentBlobForServiceWorker(contentHashForReuse, criteriaForReuse) {
  if (!contentHashForReuse) return null;
  const repoForReuse = globalThis.ABChatShared && globalThis.ABChatShared.panelDataRepo;
  if (!repoForReuse || typeof repoForReuse.findAttachmentBlobByContentHash !== 'function') return null;
  try {
    return await repoForReuse.findAttachmentBlobByContentHash(contentHashForReuse, criteriaForReuse);
  } catch (errForReuse) {
    return null;
  }
}

function isEmptyPdfPageForServiceWorker(pageForEmptyCheck) {
  return String(pageForEmptyCheck && pageForEmptyCheck.text ? pageForEmptyCheck.text : '')
    .replace(/\s/g, '').length < PDF_OCR_MIN_PAGE_CHARS_FOR_SERVICE_WORKER;
}

function newPdfOcrJobIdForServiceWorker() {
  pdfOcrJobSeqForServiceWorker += 1;
  return 'pdfocr-' + Date.now() + '-' + pdfOcrJobSeqForServiceWorker;
}

// Right after the offscreen document is created its scripts are still loading, so the first send
// can land before pdfOcr.js has registered its listener and would be silently dropped. Retry on a
// missing ack rather than shipping the encoded PDF once and hoping.
function deliverPdfOcrJobForServiceWorker(payloadForDeliver, attemptForDeliver) {
  chrome.runtime.sendMessage(payloadForDeliver, function (responseForDeliver) {
    const ackedForDeliver = !chrome.runtime.lastError && responseForDeliver && responseForDeliver.ok === true;
    if (ackedForDeliver) return;
    if (attemptForDeliver < PDF_OCR_JOB_START_MAX_RETRIES_FOR_SERVICE_WORKER) {
      setTimeout(function () {
        deliverPdfOcrJobForServiceWorker(payloadForDeliver, attemptForDeliver + 1);
      }, PDF_OCR_JOB_START_RETRY_DELAY_MS_FOR_SERVICE_WORKER);
      return;
    }
    // Never acked. Synthesize the completion the job would have sent so the caller is not left
    // waiting on a job that was never running.
    handlePdfOcrJobEventForServiceWorker({
      jobId: payloadForDeliver.jobId,
      tabId: payloadForDeliver.tabId,
      event: 'done',
      payload: {
        pages: payloadForDeliver.pages,
        wholeDocumentText: '',
        notice: '',
        engine: '',
        blankPages: [],
        transcribedCount: 0,
        targetCount: 0,
        error: 'The transcription job could not be started.'
      }
    });
  });
}

async function startPdfOcrJobForServiceWorker(paramsForJobStart) {
  const ensuredForJobStart = await ensureOffscreenDocumentForServiceWorker();
  if (!ensuredForJobStart) {
    handlePdfOcrJobEventForServiceWorker({
      jobId: paramsForJobStart.jobId,
      tabId: paramsForJobStart.tabId,
      event: 'done',
      payload: {
        pages: paramsForJobStart.pages,
        wholeDocumentText: '',
        notice: '',
        engine: '',
        blankPages: [],
        transcribedCount: 0,
        targetCount: 0,
        error: 'Transcription is unavailable in this browser.'
      }
    });
    return;
  }
  // Taken before the transfer, so a transfer that fails ends the job the way a delivery that is
  // never acknowledged does, keep-alive count included.
  acquireOffscreenKeepAliveForServiceWorker();
  // The PDF goes in pieces ahead of the job message: a 50 MB PDF is about 70 MB of base64, past
  // the 64 MiB a single message may carry.
  let pdfTransferIdForJobStart = '';
  try {
    pdfTransferIdForJobStart = await byteTransferForServiceWorker.send(String(paramsForJobStart.pdfBase64 || ''), {
      to: 'offscreen',
      sendMessage: sendOffscreenMessageForServiceWorker
    });
  } catch (errForJobTransfer) {
    handlePdfOcrJobEventForServiceWorker({
      jobId: paramsForJobStart.jobId,
      tabId: paramsForJobStart.tabId,
      event: 'done',
      payload: {
        pages: paramsForJobStart.pages,
        wholeDocumentText: '',
        notice: '',
        engine: '',
        blankPages: [],
        transcribedCount: 0,
        targetCount: 0,
        error: 'The PDF could not be handed to the transcription job.'
      }
    });
    return;
  }
  // Read when the job starts, so a model picked in Settings a moment ago applies.
  const secondaryModelsForJobStart = await getStoredSecondaryModelsForServiceWorker();
  deliverPdfOcrJobForServiceWorker({
    action: actionsForServiceWorker.pdfOcrJobRun || 'pdfOcrJobRun',
    jobId: paramsForJobStart.jobId,
    tabId: paramsForJobStart.tabId,
    fileName: paramsForJobStart.fileName || 'document.pdf',
    pdfTransferId: pdfTransferIdForJobStart,
    pages: paramsForJobStart.pages,
    apiKey: paramsForJobStart.apiKey,
    cheapModel: secondaryModelsForJobStart.cheapModel,
    visionModel: secondaryModelsForJobStart.visionModel,
    contentHash: paramsForJobStart.contentHash || ''
  }, 0);
}

function cancelPdfOcrJobForServiceWorker(jobIdForCancel) {
  sendOffscreenMessageForServiceWorker({
    action: actionsForServiceWorker.pdfOcrJobCancel || 'pdfOcrJobCancel',
    jobId: jobIdForCancel
  });
}

// Turns a finished job back into the shape a plain parse produces. Pages that are still empty are
// told why: a bare page marker reads as "this page held nothing" and invites the model to answer
// as though the content did not exist.
function finalizePdfOcrResultForServiceWorker(payloadForFinalize, contextForFinalize) {
  const pagesForFinalize = Array.isArray(payloadForFinalize.pages) ? payloadForFinalize.pages : [];
  const blankSetForFinalize = new Set(
    (Array.isArray(payloadForFinalize.blankPages) ? payloadForFinalize.blankPages : []).map(Number)
  );
  // A parse that lost content must not be remembered as this file's answer: reusing it would
  // serve the same gaps forever, including to a later attach that would have succeeded (an API
  // key has since been configured, a transient failure has passed). A blank page is not a gap.
  let completeForFinalize = true;
  for (let iForFinalize = 0; iForFinalize < pagesForFinalize.length; iForFinalize++) {
    const pageForFinalize = pagesForFinalize[iForFinalize];
    if (!isEmptyPdfPageForServiceWorker(pageForFinalize)) continue;
    if (blankSetForFinalize.has(Number(pageForFinalize.page))) {
      pageForFinalize.text = '[This page is blank.]';
      continue;
    }
    completeForFinalize = false;
    if (!contextForFinalize.hadApiKey) {
      pageForFinalize.text = '[This page has no extractable text (it is most likely a scan or an image). '
        + 'It could not be transcribed because no API key is configured.]';
    } else if (payloadForFinalize.cancelled) {
      pageForFinalize.text = '[This page has no extractable text (it is most likely a scan or an image). '
        + 'Transcription was cancelled before it ran.]';
    } else {
      pageForFinalize.text = '[This page has no extractable text (it is most likely a scan or an image) '
        + 'and could not be transcribed.]';
    }
  }

  // The whole-document engine returns text whose page boundaries did not survive parsing, so it
  // replaces the joined pages outright rather than being forced back into page markers.
  let joinedForFinalize = payloadForFinalize.wholeDocumentText
    ? String(payloadForFinalize.wholeDocumentText)
    : fileParsingForServiceWorker.joinPdfPages(pagesForFinalize);
  if (payloadForFinalize.notice) {
    joinedForFinalize = payloadForFinalize.notice + '\n\n' + joinedForFinalize;
  }

  const normalizedForFinalize = fileParsingForServiceWorker.normalizeParsedText(
    joinedForFinalize,
    contextForFinalize.maxChars
  );
  return {
    text: normalizedForFinalize.text,
    truncated: normalizedForFinalize.truncated,
    truncationNote: normalizedForFinalize.note,
    totalChars: normalizedForFinalize.totalChars,
    format: 'pdf',
    complete: completeForFinalize && !payloadForFinalize.error
  };
}

// The single shape every parse answers in, however it got there. contentHash is only passed on
// when the parse recovered everything it was going to: an empty hash means the row it produces
// is not reusable and the next attach of this file parses it again.
function buildParseResponseForServiceWorker(resultForResponse, contentHashForResponse, mimeTypeForResponse) {
  const textForResponse = resultForResponse && resultForResponse.text ? resultForResponse.text : '';
  const excerptForResponse = typeof fileParsingForServiceWorker.buildInlineExcerpt === 'function'
    ? fileParsingForServiceWorker.buildInlineExcerpt(textForResponse)
    : { text: textForResponse, truncated: false, note: '' };
  return {
    ok: true,
    text: textForResponse,
    truncated: Boolean(resultForResponse && resultForResponse.truncated),
    truncationNote: (resultForResponse && resultForResponse.truncationNote) || '',
    inlineText: excerptForResponse.text,
    inlineTruncated: Boolean(excerptForResponse.truncated),
    inlineNote: excerptForResponse.note || '',
    format: (resultForResponse && resultForResponse.format) || '',
    mimeType: String(mimeTypeForResponse || ''),
    contentHash: (resultForResponse && resultForResponse.complete === false) ? '' : String(contentHashForResponse || '')
  };
}

// Both job events arrive here: progress is relayed as-is, completion is finalized and delivered.
// A job with a tabId belongs to an attachment chip in that tab; one without is awaited in-worker.
function handlePdfOcrJobEventForServiceWorker(messageForJobEvent) {
  const jobIdForJobEvent = String(messageForJobEvent.jobId || '');
  const eventForJobEvent = String(messageForJobEvent.event || '');
  const payloadForJobEvent = messageForJobEvent.payload || {};
  const waiterForJobEvent = pdfOcrJobWaitersForServiceWorker.get(jobIdForJobEvent);

  if (waiterForJobEvent) {
    if (eventForJobEvent !== 'done') return;
    pdfOcrJobWaitersForServiceWorker.delete(jobIdForJobEvent);
    releaseOffscreenKeepAliveForServiceWorker();
    waiterForJobEvent.resolve(payloadForJobEvent);
    return;
  }

  const tabIdForJobEvent = typeof messageForJobEvent.tabId === 'number' ? messageForJobEvent.tabId : null;
  if (tabIdForJobEvent === null) return;

  const deliverActionForJobEvent = actionsForServiceWorker.pdfOcrJobDeliver || 'pdfOcrJobDeliver';
  if (eventForJobEvent === 'progress') {
    try {
      chrome.tabs.sendMessage(
        tabIdForJobEvent,
        { action: deliverActionForJobEvent, jobId: jobIdForJobEvent, event: 'progress', payload: payloadForJobEvent }, { frameId: 0 },
        function () { void chrome.runtime.lastError; }
      );
    } catch (errForJobEvent) { /* the tab may be gone; the completion delivery reports that */ }
    return;
  }
  if (eventForJobEvent !== 'done') return;

  releaseOffscreenKeepAliveForServiceWorker();
  let resultForJobEvent = null;
  try {
    resultForJobEvent = finalizePdfOcrResultForServiceWorker(payloadForJobEvent, {
      hadApiKey: true,
      maxChars: Number(fileParsingForServiceWorker.maxStoredTextChars) || undefined
    });
  } catch (errForJobEvent) {
    resultForJobEvent = null;
  }
  if (!resultForJobEvent) {
    try {
      chrome.tabs.sendMessage(
        tabIdForJobEvent,
        {
          action: deliverActionForJobEvent,
          jobId: jobIdForJobEvent,
          event: 'done',
          payload: { ok: false, error: payloadForJobEvent.error || 'File parsing failed.' }
        }, { frameId: 0 },
        function () { void chrome.runtime.lastError; }
      );
    } catch (errForJobEvent) {}
    return;
  }

  const deliveredPayloadForJobEvent = buildParseResponseForServiceWorker(
    resultForJobEvent,
    messageForJobEvent.contentHash,
    payloadForJobEvent.mimeType
  );
  deliveredPayloadForJobEvent.engine = payloadForJobEvent.engine || '';
  deliveredPayloadForJobEvent.transcribedCount = Number(payloadForJobEvent.transcribedCount || 0);
  deliveredPayloadForJobEvent.targetCount = Number(payloadForJobEvent.targetCount || 0);
  deliveredPayloadForJobEvent.cancelled = Boolean(payloadForJobEvent.cancelled);
  deliveredPayloadForJobEvent.timedOut = Boolean(payloadForJobEvent.timedOut);
  try {
    chrome.tabs.sendMessage(
      tabIdForJobEvent,
      {
        action: deliverActionForJobEvent,
        jobId: jobIdForJobEvent,
        event: 'done',
        payload: deliveredPayloadForJobEvent
      }, { frameId: 0 },
      function () { void chrome.runtime.lastError; }
    );
  } catch (errForJobEvent) { /* the tab is gone; the parse result has nowhere to go */ }
}

// Runs a transcription job and waits for it here, for callers that have no tab to deliver to and
// an open channel to answer on (web_fetch). The keepalive is what makes the wait survivable.
function runPdfOcrJobAndWaitForServiceWorker(paramsForWait) {
  return new Promise(function (resolveForWait) {
    const jobIdForWait = newPdfOcrJobIdForServiceWorker();
    // The job carries its own budget, but that lives in a document this worker does not control:
    // if the offscreen document is torn down mid-job, no completion is ever sent. Without this the
    // caller would wait forever on a job that no longer exists.
    const abandonTimerForWait = setTimeout(function () {
      if (!pdfOcrJobWaitersForServiceWorker.has(jobIdForWait)) return;
      pdfOcrJobWaitersForServiceWorker.delete(jobIdForWait);
      releaseOffscreenKeepAliveForServiceWorker();
      cancelPdfOcrJobForServiceWorker(jobIdForWait);
      resolveForWait({ pages: paramsForWait.pages, wholeDocumentText: '', notice: '', blankPages: [] });
    }, PDF_OCR_JOB_ABANDON_MS_FOR_SERVICE_WORKER);
    pdfOcrJobWaitersForServiceWorker.set(jobIdForWait, {
      resolve: function (payloadForWait) {
        clearTimeout(abandonTimerForWait);
        resolveForWait(payloadForWait);
      }
    });
    acquireServiceWorkerKeepAliveForServiceWorker();
    if (paramsForWait.signal) {
      paramsForWait.signal.addEventListener('abort', function () {
        cancelPdfOcrJobForServiceWorker(jobIdForWait);
      }, { once: true });
    }
    startPdfOcrJobForServiceWorker({
      jobId: jobIdForWait,
      tabId: null,
      fileName: paramsForWait.fileName,
      pdfBase64: paramsForWait.pdfBase64,
      pages: paramsForWait.pages,
      apiKey: paramsForWait.apiKey
    });
  }).finally(function () {
    releaseServiceWorkerKeepAliveForServiceWorker();
  });
}

// Parses a PDF page by page, transcribing any page that produced no extractable text, then joins
// and caps the result exactly as parseFileBuffer would. Returns the same shape as the plain parse
// so the caller cannot tell the two apart. Used by callers that must answer synchronously;
// the attachment path defers instead, so the panel is not left holding a channel open.
async function parsePdfWithPageTranscriptionForServiceWorker(arrayBufferForPdfParse, signalForPdfParse, maxCharsForPdfParse) {
  const pagesForPdfParse = await fileParsingForServiceWorker.parsePdfPages(arrayBufferForPdfParse);
  const hasEmptyForPdfParse = pagesForPdfParse.some(isEmptyPdfPageForServiceWorker);
  let apiKeyForPdfParse = '';
  let jobPayloadForPdfParse = { pages: pagesForPdfParse, wholeDocumentText: '', notice: '', blankPages: [] };

  if (hasEmptyForPdfParse && !(signalForPdfParse && signalForPdfParse.aborted)) {
    apiKeyForPdfParse = await getStoredApiKeyForServiceWorker();
    if (apiKeyForPdfParse) {
      jobPayloadForPdfParse = await runPdfOcrJobAndWaitForServiceWorker({
        fileName: 'document.pdf',
        pdfBase64: arrayBufferToBase64ForServiceWorker(arrayBufferForPdfParse),
        pages: pagesForPdfParse,
        apiKey: apiKeyForPdfParse,
        signal: signalForPdfParse
      });
    }
  }

  return finalizePdfOcrResultForServiceWorker(jobPayloadForPdfParse, {
    hadApiKey: Boolean(apiKeyForPdfParse),
    maxChars: maxCharsForPdfParse
  });
}

// --- Reminder alarm system ---

const REMINDER_ALARM_NAME_FOR_SERVICE_WORKER = 'abchat-reminder-check';
const NOTIFIED_REMINDERS_KEY_FOR_SERVICE_WORKER = 'abchat_notified_reminders';
// A reminder's notification id is this plus the task id, which the click handler reads back.
const REMINDER_NOTICE_ID_PREFIX_FOR_SERVICE_WORKER = 'abchat-reminder-';

function ensureReminderAlarmForServiceWorker() {
  if (!chrome.alarms) return;
  chrome.alarms.get(REMINDER_ALARM_NAME_FOR_SERVICE_WORKER, function (existingAlarm) {
    if (!existingAlarm) {
      chrome.alarms.create(REMINDER_ALARM_NAME_FOR_SERVICE_WORKER, { periodInMinutes: 1 });
    }
  });
}

async function checkDueRemindersForServiceWorker() {
  var repo = globalThis.ABChatShared && globalThis.ABChatShared.panelDataRepo;
  if (!repo) return;

  var nowForReminder = Date.now();
  var windowMsForReminder = 2 * 60 * 1000;

  var tasks;
  try {
    tasks = await repo.listTasks();
  } catch (e) {
    return;
  }

  var notifiedMap = await new Promise(function (resolve) {
    chrome.storage.local.get([NOTIFIED_REMINDERS_KEY_FOR_SERVICE_WORKER], function (res) {
      resolve((res && res[NOTIFIED_REMINDERS_KEY_FOR_SERVICE_WORKER]) || {});
    });
  });

  var dueTasks = tasks.filter(function (t) {
    if (t.isCompleted || !t.reminderAt) return false;
    var reminderTs = new Date(t.reminderAt).getTime();
    if (isNaN(reminderTs)) return false;
    return reminderTs <= nowForReminder && reminderTs > nowForReminder - windowMsForReminder;
  });

  // Key includes the reminder timestamp so changing the reminder time to a new
  // value is treated as a fresh notification rather than a repeat.
  var toNotify = dueTasks.filter(function (t) {
    var key = t.id + ':' + new Date(t.reminderAt).getTime();
    return !notifiedMap[key];
  });
  if (toNotify.length === 0) return;

  toNotify.forEach(function (t) {
    var key = t.id + ':' + new Date(t.reminderAt).getTime();
    notifiedMap[key] = nowForReminder;
  });
  Object.keys(notifiedMap).forEach(function (k) {
    if (nowForReminder - notifiedMap[k] > 86400000) delete notifiedMap[k];
  });
  chrome.storage.local.set({ [NOTIFIED_REMINDERS_KEY_FOR_SERVICE_WORKER]: notifiedMap });

  // Read alertSound setting from sync storage
  var savedSettings = await new Promise(function (resolve) {
    chrome.storage.sync.get(['abchatSettings'], function (res) {
      resolve((res && res.abchatSettings) || {});
    });
  });
  var alertSoundOnForReminder = savedSettings.alertSound !== false;

  var iconUrlForReminder = chrome.runtime.getURL('icon.png');

  toNotify.forEach(function (task) {
    var taskTitleForReminder = task.title || 'Task reminder';

    // OS notification (visual popup; always shown for due reminders)
    if (chrome.notifications) {
      chrome.notifications.create(REMINDER_NOTICE_ID_PREFIX_FOR_SERVICE_WORKER + task.id, {
        type: 'basic',
        iconUrl: iconUrlForReminder,
        title: 'Reminder',
        message: taskTitleForReminder
      });
    }

    // Offscreen audio beep (reliable sound via extension context; respects alertSound setting)
    if (alertSoundOnForReminder) {
      playReminderBeepViaOffscreenForServiceWorker();
    }

    // In-page toast: send only to active tabs (one per window) to avoid stacking
    chrome.tabs.query({ active: true }, function (activeTabs) {
      if (!activeTabs) return;
      activeTabs.forEach(function (tab) {
        if (!tab.id) return;
        chrome.tabs.sendMessage(
          tab.id,
          { action: 'playReminderSound', taskTitle: taskTitleForReminder }, { frameId: 0 },
          function () { if (chrome.runtime.lastError) { /* tab not ready */ } }
        );
      });
    });
  });
}

// --- Run-finish notifications ---
//
// When an agent run ends while the user is not looking at its chat, a system notification says how
// it ended, and the toolbar badge counts the chats whose result the user has not seen. macOS can hide
// a notification without telling the extension (Chrome's notifications turned off, a Focus mode), so
// the badge is what still shows then. The rules are in shared/runFinishNotice.js.
//
// The unseen chats live in chrome.storage.session: they survive a worker recycle and clear with the
// browser session or an extension reload, the same lifetime as the badge.
const RUN_NOTICE_UNSEEN_KEY_FOR_SERVICE_WORKER = 'abchatRunNoticesUnseen';
const RUN_NOTICE_PANEL_FIELD_PREFIX_FOR_SERVICE_WORKER = 'abchat_panel_ui_state_field_';
// The stored panel fields that decide whether the user sees a chat. isOpen is read through
// readDesiredPanelOpenForServiceWorker, which is fresher than storage, but its key is still watched,
// since the panel opening can bring a chat into view.
const RUN_NOTICE_PANEL_FIELDS_FOR_SERVICE_WORKER = ['tab', 'activeChatId', 'mode', 'paneChats'];
const RUN_NOTICE_WATCHED_KEYS_FOR_SERVICE_WORKER = ['isOpen'].concat(RUN_NOTICE_PANEL_FIELDS_FOR_SERVICE_WORKER)
  .map(function (fieldForWatchedKey) { return RUN_NOTICE_PANEL_FIELD_PREFIX_FOR_SERVICE_WORKER + fieldForWatchedKey; });
// Batches the tab, window and panel changes of one user action into one check.
const RUN_NOTICE_SEEN_CHECK_DELAY_MS_FOR_SERVICE_WORKER = 250;
const RUN_NOTICE_BADGE_COLOR_FOR_SERVICE_WORKER = '#2563eb';
// The number of unseen chats, or null until read after a worker start. At 0 a tab switch skips the
// check without reading storage.
let runNoticeUnseenCountForServiceWorker = null;
let runNoticeSeenCheckTimerForServiceWorker = null;
// Changes to the unseen map run one at a time, so two runs ending together cannot drop each other.
let runNoticeUnseenQueueForServiceWorker = Promise.resolve();

function runFinishNoticeRulesForServiceWorker() {
  return (globalThis.ABChatShared || {}).runFinishNotice || null;
}

function ignoreChromeErrorForServiceWorker() {
  void chrome.runtime.lastError;
}

// getChatMeta throws this for a chat that is not in the database. Any other error says nothing
// about whether the chat exists.
function isChatMissingErrorForServiceWorker(errForMissing) {
  return Boolean(errForMissing && typeof errForMissing.message === 'string' && errForMissing.message.indexOf('Item not found') === 0);
}

// Rejects when the read fails. A failed read looks like an empty map, and a map written back from it
// would drop every chat already in it.
function readRunNoticeUnseenForServiceWorker() {
  return new Promise(function (resolveForUnseen, rejectForUnseen) {
    try {
      chrome.storage.session.get(RUN_NOTICE_UNSEEN_KEY_FOR_SERVICE_WORKER, function (itemsForUnseen) {
        if (chrome.runtime.lastError) {
          rejectForUnseen(new Error(chrome.runtime.lastError.message || 'Session storage read failed.'));
          return;
        }
        var mapForUnseen = itemsForUnseen && itemsForUnseen[RUN_NOTICE_UNSEEN_KEY_FOR_SERVICE_WORKER];
        resolveForUnseen(mapForUnseen && typeof mapForUnseen === 'object' ? mapForUnseen : {});
      });
    } catch (errForUnseen) {
      rejectForUnseen(errForUnseen);
    }
  });
}

function paintRunNoticeBadgeForServiceWorker(countForBadge) {
  var rulesForBadge = runFinishNoticeRulesForServiceWorker();
  if (!rulesForBadge || !chrome.action) return;
  try {
    chrome.action.setBadgeBackgroundColor({ color: RUN_NOTICE_BADGE_COLOR_FOR_SERVICE_WORKER }, ignoreChromeErrorForServiceWorker);
    if (typeof chrome.action.setBadgeTextColor === 'function') {
      chrome.action.setBadgeTextColor({ color: '#ffffff' }, ignoreChromeErrorForServiceWorker);
    }
    chrome.action.setBadgeText({ text: rulesForBadge.badgeText(countForBadge) }, ignoreChromeErrorForServiceWorker);
  } catch (errForBadge) {}
}

// mutateForUnseen takes the current map and returns the new one, or null for no change.
function updateRunNoticeUnseenForServiceWorker(mutateForUnseen) {
  var stepForUnseen = runNoticeUnseenQueueForServiceWorker.then(async function () {
    var currentForUnseen = await readRunNoticeUnseenForServiceWorker();
    var nextForUnseen = mutateForUnseen(currentForUnseen);
    if (!nextForUnseen) {
      runNoticeUnseenCountForServiceWorker = Object.keys(currentForUnseen).length;
      return currentForUnseen;
    }
    await chrome.storage.session.set({ [RUN_NOTICE_UNSEEN_KEY_FOR_SERVICE_WORKER]: nextForUnseen });
    runNoticeUnseenCountForServiceWorker = Object.keys(nextForUnseen).length;
    paintRunNoticeBadgeForServiceWorker(runNoticeUnseenCountForServiceWorker);
    return nextForUnseen;
  });
  runNoticeUnseenQueueForServiceWorker = stepForUnseen.catch(function () {});
  return stepForUnseen;
}

// Where the user is looking: whether Chrome is in front, whether the panel is open there, and what it
// shows. A field that cannot be read is left out, which the rules count as not watching.
function readPanelViewForRunNoticeForServiceWorker() {
  return new Promise(function (resolveForView) {
    readDesiredPanelOpenForServiceWorker(function (panelOpenForView) {
      var keysForView = RUN_NOTICE_PANEL_FIELDS_FOR_SERVICE_WORKER.map(function (fieldForView) {
        return RUN_NOTICE_PANEL_FIELD_PREFIX_FOR_SERVICE_WORKER + fieldForView;
      });
      chrome.storage.local.get(keysForView, function (itemsForView) {
        var fieldsForView = {};
        if (!chrome.runtime.lastError && itemsForView) {
          RUN_NOTICE_PANEL_FIELDS_FOR_SERVICE_WORKER.forEach(function (fieldForView) {
            var recordForView = itemsForView[RUN_NOTICE_PANEL_FIELD_PREFIX_FOR_SERVICE_WORKER + fieldForView];
            if (recordForView && typeof recordForView === 'object' && 'value' in recordForView) {
              fieldsForView[fieldForView] = recordForView.value;
            }
          });
        }
        getActiveFocusedTabForPanelVisibilityForServiceWorker(function (activeTabForView) {
          resolveForView({
            chromeFocused: Boolean(activeTabForView),
            activeTabId: activeTabForView && typeof activeTabForView.id === 'number' ? activeTabForView.id : null,
            panelOpen: panelOpenForView === true,
            activeTabCanShowPanel: isSupportedPanelTabForServiceWorker(activeTabForView),
            panelTab: fieldsForView.tab,
            activeChatId: fieldsForView.activeChatId,
            mode: fieldsForView.mode,
            paneChats: fieldsForView.paneChats
          });
        });
      });
    });
  });
}

async function readSettingsForRunNoticeForServiceWorker() {
  var storageManagerForRunNotice = (globalThis.ABChatShared || {}).storageManager;
  if (storageManagerForRunNotice && typeof storageManagerForRunNotice.getSettings === 'function') {
    try {
      return (await storageManagerForRunNotice.getSettings()) || {};
    } catch (errForSettings) {}
  }
  return {};
}

// The offscreen loop reports every run that ended. Notify only when the user was not looking at the
// chat as it ended.
async function handleRunFinishedForServiceWorker(reportForRunFinish) {
  var rulesForRunFinish = runFinishNoticeRulesForServiceWorker();
  if (!rulesForRunFinish || !reportForRunFinish || !chrome.notifications) return;
  var chatIdForRunFinish = Number(reportForRunFinish.chatId);
  if (!Number.isFinite(chatIdForRunFinish)) return;
  var outcomeForRunFinish = rulesForRunFinish.outcomeOf(reportForRunFinish);
  if (!outcomeForRunFinish) return;
  var settingsForRunFinish = await readSettingsForRunNoticeForServiceWorker();
  if (settingsForRunFinish.notifyRunFinished === false) return;
  var stepTabIdForRunFinish = typeof reportForRunFinish.guideStepTabId === 'number' ? reportForRunFinish.guideStepTabId : null;
  var viewForRunFinish = await readPanelViewForRunNoticeForServiceWorker();
  if (rulesForRunFinish.isWatching(viewForRunFinish, chatIdForRunFinish, stepTabIdForRunFinish)) return;

  var chatTitleForRunFinish = '';
  var repoForRunFinish = (globalThis.ABChatShared || {}).panelDataRepo;
  if (repoForRunFinish && typeof repoForRunFinish.getChatMeta === 'function') {
    try {
      var chatForRunFinish = await repoForRunFinish.getChatMeta(chatIdForRunFinish);
      chatTitleForRunFinish = chatForRunFinish && chatForRunFinish.title ? String(chatForRunFinish.title) : '';
    } catch (errForChat) {
      // Deleted while its run went on, so there is nothing to open.
      if (isChatMissingErrorForServiceWorker(errForChat)) return;
    }
  }
  var noticeForRunFinish = rulesForRunFinish.buildNotice({
    outcome: outcomeForRunFinish,
    chatTitle: chatTitleForRunFinish,
    stopReason: reportForRunFinish.stopReason,
    stopLimit: reportForRunFinish.stopLimit,
    timeoutMs: reportForRunFinish.timeoutMs,
    errorText: reportForRunFinish.errorText,
    guideStep: stepTabIdForRunFinish != null
  });

  try {
    await updateRunNoticeUnseenForServiceWorker(function (mapForAdd) {
      return rulesForRunFinish.addUnseen(mapForAdd, chatIdForRunFinish, {
        tabId: typeof reportForRunFinish.initiatorTabId === 'number' ? reportForRunFinish.initiatorTabId : null,
        stepTabId: stepTabIdForRunFinish,
        at: Date.now()
      });
    });
  } catch (errForUnseenAdd) { /* the notification still shows; only the badge misses this chat */ }

  try {
    chrome.notifications.create(rulesForRunFinish.noticeId(chatIdForRunFinish), {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon.png'),
      title: noticeForRunFinish.title,
      message: noticeForRunFinish.message,
      silent: settingsForRunFinish.alertSound === false
    }, ignoreChromeErrorForServiceWorker);
  } catch (errForCreate) {}
}

function clearRunNoticesForServiceWorker(chatIdsForClear) {
  var rulesForClear = runFinishNoticeRulesForServiceWorker();
  if (!rulesForClear || !Array.isArray(chatIdsForClear) || chatIdsForClear.length === 0) return Promise.resolve();
  chatIdsForClear.forEach(function (idForClear) {
    try {
      chrome.notifications.clear(rulesForClear.noticeId(idForClear), ignoreChromeErrorForServiceWorker);
    } catch (errForClear) {}
  });
  return updateRunNoticeUnseenForServiceWorker(function (mapForRemove) {
    return rulesForClear.removeUnseen(mapForRemove, chatIdsForClear);
  });
}

// Drops the notification and badge entry of each chat the user now sees, and of each chat deleted
// since its run ended.
async function checkRunNoticesSeenForServiceWorker() {
  var rulesForSeen = runFinishNoticeRulesForServiceWorker();
  if (!rulesForSeen) return;
  var unseenForSeen = await readRunNoticeUnseenForServiceWorker();
  var idsForSeen = Object.keys(unseenForSeen);
  runNoticeUnseenCountForServiceWorker = idsForSeen.length;
  if (idsForSeen.length === 0) return;
  var viewForSeen = await readPanelViewForRunNoticeForServiceWorker();
  var dropForSeen = idsForSeen.filter(function (idForSeen) {
    var entryForSeen = unseenForSeen[idForSeen] || {};
    return rulesForSeen.isWatching(viewForSeen, Number(idForSeen), entryForSeen.stepTabId);
  });
  var repoForSeen = (globalThis.ABChatShared || {}).panelDataRepo;
  if (repoForSeen && typeof repoForSeen.getChatMeta === 'function') {
    await Promise.all(idsForSeen.map(async function (idForExists) {
      try {
        await repoForSeen.getChatMeta(Number(idForExists));
      } catch (errForExists) {
        if (isChatMissingErrorForServiceWorker(errForExists) && dropForSeen.indexOf(idForExists) < 0) dropForSeen.push(idForExists);
      }
    }));
  }
  if (dropForSeen.length === 0) return;
  await clearRunNoticesForServiceWorker(dropForSeen);
}

function scheduleRunNoticeSeenCheckForServiceWorker() {
  if (runNoticeUnseenCountForServiceWorker === 0) return;
  if (runNoticeSeenCheckTimerForServiceWorker) clearTimeout(runNoticeSeenCheckTimerForServiceWorker);
  runNoticeSeenCheckTimerForServiceWorker = setTimeout(function () {
    runNoticeSeenCheckTimerForServiceWorker = null;
    checkRunNoticesSeenForServiceWorker().catch(function () {});
  }, RUN_NOTICE_SEEN_CHECK_DELAY_MS_FOR_SERVICE_WORKER);
}

function getActiveTabInLastWindowForServiceWorker() {
  return new Promise(function (resolveForLastTab) {
    try {
      chrome.windows.getLastFocused({ windowTypes: ['normal'] }, function (windowForLastTab) {
        if (chrome.runtime.lastError || !windowForLastTab || typeof windowForLastTab.id !== 'number') {
          resolveForLastTab(null);
          return;
        }
        chrome.tabs.query({ active: true, windowId: windowForLastTab.id }, function (tabsForLastTab) {
          if (chrome.runtime.lastError || !Array.isArray(tabsForLastTab)) {
            resolveForLastTab(null);
            return;
          }
          resolveForLastTab(tabsForLastTab[0] || null);
        });
      });
    } catch (errForLastTab) {
      resolveForLastTab(null);
    }
  });
}

function bringTabToFrontForServiceWorker(tabForFront) {
  return new Promise(function (resolveForFront) {
    try {
      chrome.windows.update(tabForFront.windowId, { focused: true }, function () {
        void chrome.runtime.lastError;
        chrome.tabs.update(tabForFront.id, { active: true }, function () {
          void chrome.runtime.lastError;
          resolveForFront();
        });
      });
    } catch (errForFront) {
      resolveForFront();
    }
  });
}

// A run notification was clicked. A run that ended on a guide step brings the step's tab to the
// front and leaves the panel as it is, since the step on the page is what the user acts on. Any
// other run brings Chrome to the front on the tab that started it, or on the tab in front when that
// one is gone or cannot show the panel, and opens the panel on the chat.
async function openRunNoticeChatForServiceWorker(chatIdForOpen) {
  var unseenForOpen = {};
  try {
    unseenForOpen = await readRunNoticeUnseenForServiceWorker();
  } catch (errForOpenRead) { /* fall back to the tab in front */ }
  var entryForOpen = unseenForOpen[String(chatIdForOpen)];
  var stepTabForOpen = entryForOpen && typeof entryForOpen.stepTabId === 'number'
    ? await getTabByIdForServiceWorker(entryForOpen.stepTabId)
    : null;
  if (stepTabForOpen) {
    await bringTabToFrontForServiceWorker(stepTabForOpen);
    return;
  }
  var tabForOpen = entryForOpen && typeof entryForOpen.tabId === 'number'
    ? await getTabByIdForServiceWorker(entryForOpen.tabId)
    : null;
  if (!isSupportedPanelTabForServiceWorker(tabForOpen)) tabForOpen = await getActiveTabInLastWindowForServiceWorker();
  if (!tabForOpen) return;
  await bringTabToFrontForServiceWorker(tabForOpen);
  // A tab that cannot show the panel (a chrome:// page) still comes to the front, and the badge
  // keeps the chat until it is opened.
  if (!isSupportedPanelTabForServiceWorker(tabForOpen)) return;
  var followForOpen = await followRunInTabForServiceWorker(tabForOpen.id, chatIdForOpen);
  if (followForOpen && followForOpen.showing) {
    clearRunNoticesForServiceWorker([chatIdForOpen]).catch(function () {});
  }
}

// A reminder notification was clicked. Bring Chrome to the front and open the panel on the task.
async function openReminderTaskForServiceWorker(taskIdForOpen) {
  var tabForReminder = await getActiveTabInLastWindowForServiceWorker();
  if (!tabForReminder) return;
  await bringTabToFrontForServiceWorker(tabForReminder);
  if (!isSupportedPanelTabForServiceWorker(tabForReminder)) return;
  try {
    if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === 'function') {
      await tabMessagingForServiceWorker.ensureContentInjected(tabForReminder.id);
    }
  } catch (errForReminderInject) { /* a tab that already has the scripts still answers */ }
  try {
    chrome.tabs.sendMessage(
      tabForReminder.id,
      { action: 'abchatOpenTaskInPanel', taskId: Number(taskIdForOpen) }, { frameId: 0 },
      ignoreChromeErrorForServiceWorker
    );
  } catch (errForReminderSend) {}
}

if (chrome.notifications && chrome.notifications.onClicked) {
  chrome.notifications.onClicked.addListener(function (noticeIdForClick) {
    var idForClick = String(noticeIdForClick || '');
    var rulesForClick = runFinishNoticeRulesForServiceWorker();
    var chatIdForClick = rulesForClick ? rulesForClick.chatIdFromNoticeId(idForClick) : null;
    if (chatIdForClick != null) {
      chrome.notifications.clear(idForClick, ignoreChromeErrorForServiceWorker);
      openRunNoticeChatForServiceWorker(chatIdForClick).catch(function () {});
      return;
    }
    if (idForClick.indexOf(REMINDER_NOTICE_ID_PREFIX_FOR_SERVICE_WORKER) === 0) {
      chrome.notifications.clear(idForClick, ignoreChromeErrorForServiceWorker);
      var taskIdForClick = Number(idForClick.slice(REMINDER_NOTICE_ID_PREFIX_FOR_SERVICE_WORKER.length));
      if (Number.isFinite(taskIdForClick)) openReminderTaskForServiceWorker(taskIdForClick).catch(function () {});
    }
  });
}

// cdpAutomation.js already listens to storage changes, so this listener wakes the worker no more
// often than before. It only looks for the panel fields that can bring a chat into view.
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener(function (changesForRunNotice, areaForRunNotice) {
    if (areaForRunNotice !== 'local' || !changesForRunNotice) return;
    for (var iForRunNotice = 0; iForRunNotice < RUN_NOTICE_WATCHED_KEYS_FOR_SERVICE_WORKER.length; iForRunNotice++) {
      if (changesForRunNotice[RUN_NOTICE_WATCHED_KEYS_FOR_SERVICE_WORKER[iForRunNotice]]) {
        scheduleRunNoticeSeenCheckForServiceWorker();
        return;
      }
    }
  });
}

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener(function (alarm) {
    if (alarm.name === REMINDER_ALARM_NAME_FOR_SERVICE_WORKER) {
      checkDueRemindersForServiceWorker();
    }
  });
}

chrome.runtime.onInstalled.addListener(async (detailsForServiceWorker) => {
  // Rebuild context menus for the new/updated manifest.
  contextMenusForServiceWorker.rebuildContextMenus();
  // Recover all currently open tabs immediately after reload/update so users do not
  // see stale highlights while waiting to open popup or interact with the extension.
  await runReloadRecoveryWithRetriesForServiceWorker();
  cleanExpiredWebFetchCacheForServiceWorker();
  ensureReminderAlarmForServiceWorker();
  // One-time notice for existing users after the update that introduced the required debugger
  // permission and advanced automation, so the re-consent they just went through is explained and
  // the (off-by-default) feature is discoverable. Only on update, only once ever.
  if (detailsForServiceWorker && detailsForServiceWorker.reason === "update") {
    try {
      chrome.storage.local.get("abchatAutomationIntroSeen", function (introItemsForServiceWorker) {
        if (!(introItemsForServiceWorker && introItemsForServiceWorker.abchatAutomationIntroSeen)) {
          chrome.storage.local.set({ abchatAutomationIntroPending: true });
        }
      });
    } catch (introErrForServiceWorker) {}
  }
});

chrome.runtime.onStartup.addListener(async () => {
  contextMenusForServiceWorker.rebuildContextMenus();
  await runReloadRecoveryWithRetriesForServiceWorker();
  cleanExpiredWebFetchCacheForServiceWorker();
  ensureReminderAlarmForServiceWorker();
});

// Run a one-time automatic recovery when this service-worker session boots, so stale
// highlights are cleared right after extension reload even before popup is opened.
runStartupRecoveryOncePerSessionForServiceWorker();
// A worker that stopped while web_fetch had a page open in a background tab left it open.
closeLeftoverFetchTabsForServiceWorker();
ensureReminderAlarmForServiceWorker();
initActiveTabTrackingForServiceWorker();

if (chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener((tabForServiceWorker) => {
    toggleFloatingPanelFromActionButtonForServiceWorker(tabForServiceWorker);
  });
}

chrome.tabs.onActivated.addListener((activeInfoForServiceWorker) => {
  // Keep panel visibility pinned to the active tab in the focused Chrome window.
  enforceStoredPanelVisibilityForServiceWorker();
  if (activeInfoForServiceWorker && typeof activeInfoForServiceWorker.tabId === "number") {
    setCurrentActiveTabForServiceWorker(activeInfoForServiceWorker.tabId);
    ensureInjectedOnActivationForServiceWorker(activeInfoForServiceWorker.tabId);
  }
  scheduleRunNoticeSeenCheckForServiceWorker();
});

if (chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener(function (windowIdForFocusChange) {
    // WINDOW_ID_NONE = focus moved to another app entirely. Skip enforce
    // entirely: enforceStoredPanelVisibility's "no focused window" branch
    // closes the panel in every tab, which is exactly the bug we're fixing.
    // Keep the previously active tab and its panel as-is until the user
    // picks a different tab/window inside the browser.
    if (typeof windowIdForFocusChange !== "number" || windowIdForFocusChange === chrome.windows.WINDOW_ID_NONE) return;
    enforceStoredPanelVisibilityForServiceWorker();
    setActiveTabFromWindowForServiceWorker(windowIdForFocusChange);
    // Coming back to Chrome with the panel already on a chat that finished meanwhile counts as seeing it.
    scheduleRunNoticeSeenCheckForServiceWorker();
  });
}

chrome.tabs.onUpdated.addListener((tabIdForServiceWorker, changeInfoForServiceWorker, tabForServiceWorker) => {
  if (changeInfoForServiceWorker.status === "loading") {
    // A document load invalidates every backend node id from the old document, so drop this tab's
    // embedded-app ref registry rather than resolve a stale id against the new page.
    resetCrossFrameRegistryForServiceWorker(tabIdForServiceWorker);
    // The page's iframe copies went with its document.
    if (typeof frameCopiesForServiceWorker.resetTab === "function") frameCopiesForServiceWorker.resetTab(tabIdForServiceWorker);
  }
  if (changeInfoForServiceWorker.status === "complete") {
    enforceStoredPanelVisibilityForServiceWorker();
  }
});

chrome.tabs.onRemoved.addListener(function (tabIdForStreamCleanup /*, removeInfo */) {
  crossFrameRegistriesForServiceWorker.delete(tabIdForStreamCleanup);
  // A macro run on a closed tab stops; its runner sees the tab gone and saves the run as stopped.
  stopMacroRunOnTabForServiceWorker(tabIdForStreamCleanup);
  macroRunSnapshotsForServiceWorker.delete(tabIdForStreamCleanup);
  if (typeof frameCopiesForServiceWorker.resetTab === "function") frameCopiesForServiceWorker.resetTab(tabIdForStreamCleanup);
  pruneAgentCreatedTabOnRemovedForServiceWorker(tabIdForStreamCleanup);
  enforceStoredPanelVisibilityForServiceWorker();
  if (tabIdForStreamCleanup === currentActiveTabIdForServiceWorker) {
    // The previously active tab is gone. Re-resolve from the currently focused
    // window so the next state-sync gate sees the right tab.
    currentActiveTabIdForServiceWorker = null;
    initActiveTabTrackingForServiceWorker();
  }
});

chrome.contextMenus.onClicked.addListener((infoForServiceWorker, tabForServiceWorker) => {
  const actionForServiceWorker = contextMenusForServiceWorker.getActionByMenuId(infoForServiceWorker.menuItemId);
  if (!actionForServiceWorker) {
    return;
  }
  runActionOnTabForServiceWorker(
    tabForServiceWorker,
    actionForServiceWorker,
    "contextMenu",
    {
      selectedText: infoForServiceWorker && typeof infoForServiceWorker.selectionText === "string"
        ? infoForServiceWorker.selectionText
        : "",
      srcUrl: infoForServiceWorker && typeof infoForServiceWorker.srcUrl === "string"
        ? infoForServiceWorker.srcUrl
        : "",
      menuItemId: infoForServiceWorker && infoForServiceWorker.menuItemId ? String(infoForServiceWorker.menuItemId) : ""
    }
  );
});

var connectivityProbeCacheForServiceWorker = { reachable: null, ts: 0 };
var CONNECTIVITY_PROBE_TARGETS_FOR_SERVICE_WORKER = ['https://openrouter.ai', 'https://www.gstatic.com/generate_204'];
var CONNECTIVITY_PROBE_TIMEOUT_MS_FOR_SERVICE_WORKER = 2500;
var CONNECTIVITY_PROBE_CACHE_TTL_MS_FOR_SERVICE_WORKER = 5000;

function probeSingleTargetReachableForServiceWorker(targetUrlForProbe, timeoutMsForProbe) {
  return new Promise(function (resolveForSingleProbe) {
    var controllerForSingleProbe = new AbortController();
    var timeoutIdForSingleProbe = setTimeout(function () {
      try { controllerForSingleProbe.abort(); } catch (abortErrForProbe) {}
    }, timeoutMsForProbe);
    fetch(targetUrlForProbe, { method: 'GET', mode: 'no-cors', cache: 'no-store', signal: controllerForSingleProbe.signal })
      .then(function () {
        clearTimeout(timeoutIdForSingleProbe);
        resolveForSingleProbe(true);
      })
      .catch(function () {
        clearTimeout(timeoutIdForSingleProbe);
        resolveForSingleProbe(false);
      });
  });
}

function probeReachableAnyForServiceWorker(targetsForProbe, timeoutMsForProbe) {
  return new Promise(function (resolveForAnyProbe) {
    var remainingForProbe = targetsForProbe.length;
    if (remainingForProbe === 0) { resolveForAnyProbe(false); return; }
    var settledForProbe = false;
    targetsForProbe.forEach(function (targetUrlForAnyProbe) {
      probeSingleTargetReachableForServiceWorker(targetUrlForAnyProbe, timeoutMsForProbe)
        .then(function (reachableForAnyProbe) {
          if (settledForProbe) return;
          if (reachableForAnyProbe) {
            settledForProbe = true;
            resolveForAnyProbe(true);
            return;
          }
          remainingForProbe -= 1;
          if (remainingForProbe <= 0) {
            settledForProbe = true;
            resolveForAnyProbe(false);
          }
        });
    });
  });
}

async function handleConnectivityProbeForServiceWorker(messageForProbe, sendResponseForProbe) {
  var nowForProbe = Date.now();
  if (connectivityProbeCacheForServiceWorker.reachable !== null &&
      (nowForProbe - connectivityProbeCacheForServiceWorker.ts) < CONNECTIVITY_PROBE_CACHE_TTL_MS_FOR_SERVICE_WORKER) {
    sendResponseForProbe({ ok: true, reachable: connectivityProbeCacheForServiceWorker.reachable, cached: true });
    return;
  }
  var reachableForProbe = await probeReachableAnyForServiceWorker(
    CONNECTIVITY_PROBE_TARGETS_FOR_SERVICE_WORKER,
    CONNECTIVITY_PROBE_TIMEOUT_MS_FOR_SERVICE_WORKER
  );
  connectivityProbeCacheForServiceWorker = { reachable: reachableForProbe, ts: Date.now() };
  sendResponseForProbe({ ok: true, reachable: reachableForProbe });
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((commandForServiceWorker) => {
    const actionForServiceWorker = commandsForServiceWorker.getActionForCommand(commandForServiceWorker);
    if (!actionForServiceWorker) {
      return;
    }
    runActionOnActiveTabForServiceWorker(actionForServiceWorker, "command");
  });
}

// Fetches an http(s) image URL with the service worker's host permissions (content-script
// fetches of cross-origin images are CORS-gated and usually fail) and returns it as a data
// URL. Used by the "drag a page image into the composer" path for images the panel cannot
// resolve itself. Deliberately not routed through webFetch: this needs the raw bytes with no
// tab-content preference, cross-host-redirect block, or web-fetch caching.
async function fetchImageAsDataUrlForServiceWorker(rawUrlForImageFetch) {
  var urlForImageFetch = String(rawUrlForImageFetch || '').trim();
  if (!/^https?:\/\//i.test(urlForImageFetch)) {
    return { ok: false, error: 'Only http(s) image URLs can be fetched.' };
  }
  // SVG is allowed through here so the panel can fetch the source and rasterize it to PNG; the
  // vision endpoints do not accept image/svg+xml, so it never reaches the model as-is.
  var ALLOWED_IMAGE_MIMES_FOR_IMAGE_FETCH = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'];
  var MAX_IMAGE_BYTES_FOR_IMAGE_FETCH = 20 * 1024 * 1024;
  var controllerForImageFetch = new AbortController();
  var timeoutIdForImageFetch = setTimeout(function () { controllerForImageFetch.abort(); }, 15000);
  try {
    var responseForImageFetch;
    try {
      responseForImageFetch = await fetch(urlForImageFetch, { method: 'GET', signal: controllerForImageFetch.signal });
    } catch (fetchErrForImageFetch) {
      return {
        ok: false,
        error: fetchErrForImageFetch && fetchErrForImageFetch.name === 'AbortError'
          ? 'Image fetch timed out.'
          : 'Could not fetch image: ' + (fetchErrForImageFetch && fetchErrForImageFetch.message ? fetchErrForImageFetch.message : String(fetchErrForImageFetch))
      };
    }
    if (!responseForImageFetch.ok) {
      return { ok: false, error: 'Image fetch failed (HTTP ' + responseForImageFetch.status + ').' };
    }
    var contentTypeForImageFetch = (responseForImageFetch.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (ALLOWED_IMAGE_MIMES_FOR_IMAGE_FETCH.indexOf(contentTypeForImageFetch) === -1) {
      return { ok: false, error: 'Dropped item is not a supported image.' };
    }
    // Read up to the limit and cancel the rest, rather than downloading a larger file in full
    // only to refuse it. The 15-second timer above still covers the body.
    var bodyForImageFetch;
    try {
      bodyForImageFetch = await fetchBodyForServiceWorker.readBodyWithCap(responseForImageFetch, MAX_IMAGE_BYTES_FOR_IMAGE_FETCH);
    } catch (readErrForImageFetch) {
      return { ok: false, error: 'Could not read image data.' };
    }
    if (bodyForImageFetch.truncated) {
      return { ok: false, error: 'Image is too large. Max size is 20MB.' };
    }
    var bytesForImageFetch = bodyForImageFetch.bytes;
    var binaryForImageFetch = '';
    var CHUNK_FOR_IMAGE_FETCH = 0x8000;
    for (var offForImageFetch = 0; offForImageFetch < bytesForImageFetch.length; offForImageFetch += CHUNK_FOR_IMAGE_FETCH) {
      binaryForImageFetch += String.fromCharCode.apply(null, bytesForImageFetch.subarray(offForImageFetch, offForImageFetch + CHUNK_FOR_IMAGE_FETCH));
    }
    return {
      ok: true,
      dataUrl: 'data:' + contentTypeForImageFetch + ';base64,' + btoa(binaryForImageFetch),
      mimeType: contentTypeForImageFetch,
      size: bytesForImageFetch.length
    };
  } finally {
    clearTimeout(timeoutIdForImageFetch);
  }
}

// Runs a page tool in a tab's top frame and answers with { ok, result } or { ok, error }. Shared by
// the agent loop's delegatePageTool and a macro run's page_act (offscreen/macroRun.js), so both
// get the same navigation handling: a click that loads a new page answers with the landed page.
// messageForServiceWorker: { tool, args, runId, toolCallId, iteration }. chatIdForDelegate is null
// for a macro run.
function runTopFramePageToolForServiceWorker(targetTabIdForDelegate, chatIdForDelegate, messageForServiceWorker, sendResponseForServiceWorker) {
  // A click can navigate the page (a link or form submit), which tears down the target tab's
  // content script mid-observation: the in-flight runDelegatedPageTool response is then lost
  // (the message port closes). Rather than report that as an unreachable-tab error, watch the
  // tab for a document load during the call and resolve with an honest "navigated" result so
  // the model re-reads the new page instead of assuming the click failed. A same-document
  // (pushState) soft-nav does not load a document, so the content script survives and returns
  // its own result normally; only status==="loading" triggers this. Applies to the trusted page
  // tools (page_act, page_spreadsheet); a page_act click that navigates away is allowed, and this
  // watch turns the resulting page load into an honest "navigated" result.
  const watchNavigationForDelegate = messageForServiceWorker.tool === "page_act"
    || messageForServiceWorker.tool === "page_spreadsheet";
  const actionLabelForDelegate = String((messageForServiceWorker.args && messageForServiceWorker.args.action) || "action");
  // A click or Enter-press can trigger an async navigation that begins slightly AFTER the
  // synthetic action returns its snapshot, so for those we also watch for a brief grace window
  // after the tool responds (other actions finish immediately).
  const navCapableActionForDelegate = messageForServiceWorker.tool === "page_act"
    && (actionLabelForDelegate === "click" || actionLabelForDelegate === "press");
  // The tools that can click can also open a tab; see watchTabsOpenedByActionForServiceWorker.
  let openedTabWatchForDelegate = null;
  (async function () {
    try {
      if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
        await tabMessagingForServiceWorker.ensureContentInjected(targetTabIdForDelegate);
      }
      let settledForDelegate = false;
      let navWatcherForDelegate = null;
      let graceTimerForDelegate = null;
      const beforeTabForDelegate = await getTabByIdForServiceWorker(targetTabIdForDelegate);
      const beforeUrlForDelegate = (beforeTabForDelegate && beforeTabForDelegate.url) || "";
      // After the waits above, which are where a stop can slip past the tab, and before anything
      // is armed for the call.
      if (messageForServiceWorker.runId != null && stoppedPageToolRunsForServiceWorker.has(messageForServiceWorker.runId)) {
        sendResponseForServiceWorker({ ok: true, result: { ok: false, cancelled: true, error: "Cancelled" } });
        return;
      }
      if (watchNavigationForDelegate) {
        openedTabWatchForDelegate = watchTabsOpenedByActionForServiceWorker(targetTabIdForDelegate);
      }
      const respondForDelegate = function (responseForDelegate) {
        attachOpenedTabsForServiceWorker(openedTabWatchForDelegate, responseForDelegate)
          .then(function (withTabsForDelegate) { sendResponseForServiceWorker(withTabsForDelegate); });
      };
      const cleanupForDelegate = function () {
        if (navWatcherForDelegate) {
          try { chrome.tabs.onUpdated.removeListener(navWatcherForDelegate); } catch (eRemoveNavForDelegate) { /* ignore */ }
          navWatcherForDelegate = null;
        }
        if (graceTimerForDelegate) { clearTimeout(graceTimerForDelegate); graceTimerForDelegate = null; }
      };
      const finishOkForDelegate = function (resultForDelegate) {
        if (settledForDelegate) return;
        settledForDelegate = true;
        cleanupForDelegate();
        respondForDelegate({ ok: true, result: resultForDelegate });
      };
      const finishErrForDelegate = function (errorMsgForDelegate) {
        if (settledForDelegate) return;
        settledForDelegate = true;
        cleanupForDelegate();
        respondForDelegate({ ok: false, error: errorMsgForDelegate });
      };
      // A detected navigation (during the action, in the grace window after it, or inferred
      // from a closed port): wait for the landed page to finish loading, observe it, and return
      // that so the model can confirm the outcome directly instead of re-reading a
      // pre-navigation snapshot itself.
      // Holds the in-page action's own result so its commit signals can be carried onto a
      // navigated result instead of discarded. This is a mutable holder rather than a plain
      // value because the navigation is almost always detected BEFORE the action replies: the
      // tab reports loading the moment the click routes, while the content script is still in
      // its post-action settle. Passing the value here would freeze in a null that the later
      // reply can no longer fill, which is exactly what made the carry-over dead code. The
      // landed-page settle reads .resp when it builds the result, by which point the reply has
      // usually arrived. Stays null when the navigation tore the document down mid-action and
      // there is genuinely no in-page result to carry.
      const preNavHolderForDelegate = { resp: null, replyImpossible: false };
      const handleNavDetectedForDelegate = function (newUrlForDelegate) {
        if (settledForDelegate) return;
        settledForDelegate = true;
        cleanupForDelegate();
        settleAndObserveLandedPageForServiceWorker(targetTabIdForDelegate, chatIdForDelegate, actionLabelForDelegate, newUrlForDelegate, preNavHolderForDelegate)
          .then(function (landedResultForDelegate) {
            respondForDelegate({ ok: true, result: landedResultForDelegate });
          });
      };
      if (watchNavigationForDelegate) {
        navWatcherForDelegate = function (updatedTabIdForDelegate, changeInfoForDelegate) {
          if (updatedTabIdForDelegate !== targetTabIdForDelegate) return;
          if (changeInfoForDelegate && changeInfoForDelegate.status === "loading") {
            handleNavDetectedForDelegate(changeInfoForDelegate.url || "");
          }
        };
        chrome.tabs.onUpdated.addListener(navWatcherForDelegate);
      }
      chrome.tabs.sendMessage(
        targetTabIdForDelegate,
        { action: "runDelegatedPageTool", tool: messageForServiceWorker.tool, args: messageForServiceWorker.args || {}, chatId: chatIdForDelegate, runId: messageForServiceWorker.runId != null ? messageForServiceWorker.runId : null, toolCallId: messageForServiceWorker.toolCallId != null ? messageForServiceWorker.toolCallId : null, iteration: messageForServiceWorker.iteration != null ? messageForServiceWorker.iteration : null }, { frameId: 0 },
        function (respForDelegate) {
          if (chrome.runtime.lastError) {
            // The port closed, so no in-page result is ever coming. Say so, otherwise the
            // landed-page settle would sit and wait for a reply that cannot arrive.
            preNavHolderForDelegate.replyImpossible = true;
            const portErrMsgForDelegate = chrome.runtime.lastError.message || "no response";
            if (!watchNavigationForDelegate) {
              finishErrForDelegate("The target tab could not be reached: " + portErrMsgForDelegate);
              return;
            }
            // The port may have closed because the click navigated the page. Re-check the
            // tab: if it is loading or its URL changed, treat it as a navigation; otherwise the
            // tab is genuinely unreachable.
            chrome.tabs.get(targetTabIdForDelegate, function (tabAfterForDelegate) {
              if (chrome.runtime.lastError || !tabAfterForDelegate) {
                finishErrForDelegate("The target tab could not be reached: " + portErrMsgForDelegate);
                return;
              }
              if (tabAfterForDelegate.status === "loading" || (tabAfterForDelegate.url && tabAfterForDelegate.url !== beforeUrlForDelegate)) {
                handleNavDetectedForDelegate(tabAfterForDelegate.url || "");
              } else {
                finishErrForDelegate("The target tab could not be reached: " + portErrMsgForDelegate);
              }
            });
            return;
          }
          // Record the action's own commit signals BEFORE the settled check. When a navigation
          // was already detected, this call is "late" only for deciding what to send back; the
          // evidence it carries is still the best answer to "did this commit?" and the landed
          // observation running concurrently is about to read it out of the holder.
          preNavHolderForDelegate.resp = respForDelegate || null;
          if (settledForDelegate) return;
          // The action returned a normal snapshot. For a click/press that may still spawn an
          // async navigation, hold: if the tab starts loading within the grace window,
          // navWatcherForDelegate resolves with the landed page; otherwise return this snapshot.
          // The window is longer for submit-like clicks whose JS-driven redirect can lag.
          if (navCapableActionForDelegate) {
            const graceMsForDelegate = computeNavGraceMsForServiceWorker(messageForServiceWorker.tool, messageForServiceWorker.args || {}, respForDelegate);
            if (graceMsForDelegate > 0) {
              graceTimerForDelegate = setTimeout(function () {
                finishOkForDelegate(respForDelegate);
              }, graceMsForDelegate);
              return;
            }
          }
          finishOkForDelegate(respForDelegate);
        }
      );
    } catch (errForDelegate) {
      if (openedTabWatchForDelegate) openedTabWatchForDelegate.stop();
      sendResponseForServiceWorker({ ok: false, error: (errForDelegate && errForDelegate.message) || "Delegated page tool failed." });
    }
  })();
}

// ---- Macro runs (offscreen/macroRun.js) ----
// A macro run acts on one tab with no model. One run per tab, and never beside an agent run on that
// tab: both use the tab's one ref registry (agent/toolExec.js), so each would break the other's refs.
// The maps are in memory, so a worker restart empties them; macroTabOp re-seeds a run's tab from
// the run's own message, as delegatePageTool does for an agent run.
const macroRunTabsForServiceWorker = new Map();
// The latest progress of each tab's macro run, finished or not, for a panel that reloads mid-run.
const macroRunSnapshotsForServiceWorker = new Map();
const MACRO_DELIVER_MAX_RETRIES_FOR_SERVICE_WORKER = 8;
const MACRO_DELIVER_RETRY_DELAY_MS_FOR_SERVICE_WORKER = 250;
const MACRO_TAB_LOAD_CAP_MS_FOR_SERVICE_WORKER = 15000;

function agentRunTargetsTabForServiceWorker(tabIdForCheck) {
  let foundForCheck = false;
  offscreenRunTargetTabsForServiceWorker.forEach(function (targetTabIdForCheck) {
    if (targetTabIdForCheck === tabIdForCheck) foundForCheck = true;
  });
  return foundForCheck;
}

// Sends a message to the offscreen document until it answers { ok: true }. Right after the document
// is created its scripts may still be loading, and a message sent then is dropped.
function deliverToOffscreenForServiceWorker(messageForDeliver, attemptForDeliver, onGiveUpForDeliver) {
  chrome.runtime.sendMessage(messageForDeliver, function (respForDeliver) {
    const ackedForDeliver = !chrome.runtime.lastError && respForDeliver && respForDeliver.ok === true;
    if (ackedForDeliver) return;
    if (attemptForDeliver < MACRO_DELIVER_MAX_RETRIES_FOR_SERVICE_WORKER) {
      setTimeout(function () {
        deliverToOffscreenForServiceWorker(messageForDeliver, attemptForDeliver + 1, onGiveUpForDeliver);
      }, MACRO_DELIVER_RETRY_DELAY_MS_FOR_SERVICE_WORKER);
      return;
    }
    if (typeof onGiveUpForDeliver === "function") onGiveUpForDeliver();
  });
}

function sendMacroUpdateToTabForServiceWorker(tabIdForUpdate, updateForTab) {
  try {
    chrome.tabs.sendMessage(tabIdForUpdate, { action: "macroRunUpdate", update: updateForTab }, { frameId: 0 }, function () {
      void chrome.runtime.lastError;
    });
  } catch (eUpdateForTab) { /* the tab is gone */ }
}

// Ends the bookkeeping for a tab's run once its final update arrives, or when it could not start.
function endMacroRunForServiceWorker(tabIdForEnd, runIdForEnd) {
  const entryForEnd = macroRunTabsForServiceWorker.get(tabIdForEnd);
  if (!entryForEnd || entryForEnd.runId !== runIdForEnd) return;
  macroRunTabsForServiceWorker.delete(tabIdForEnd);
  releaseOffscreenKeepAliveForServiceWorker();
}

// Stops a tab's macro run: tells the runner, and tells the tab to stop any step in progress.
function stopMacroRunOnTabForServiceWorker(tabIdForStop) {
  const entryForStop = macroRunTabsForServiceWorker.get(tabIdForStop);
  if (!entryForStop) return false;
  try {
    chrome.runtime.sendMessage({ action: "macroRunCancel", runId: entryForStop.runId }, function () { void chrome.runtime.lastError; });
  } catch (eCancelForStop) { /* the runner is gone */ }
  forwardPageToolCancelForServiceWorker(null, entryForStop.runId, [tabIdForStop]);
  return true;
}

// "Open and run": the start page opens in a new tab beside the one the run began in, and the run
// moves there. The tab entry and the snapshot move with it, since the yes, Stop and a reloaded
// panel are all matched by the sender's tab; left on the old tab, the new tab's yes was refused.
// The old tab's card is told to go, so its panel stops waiting on a run it no longer shows.
// Resolves like __tab_load__, plus tabId, the tab the runner acts on from then on.
async function openMacroStartTabForServiceWorker(fromTabIdForOpen, runIdForOpen, macroIdForOpen, urlForOpen) {
  const optionsForOpen = { url: urlForOpen, active: true };
  const fromTabForOpen = await getTabByIdForServiceWorker(fromTabIdForOpen);
  if (fromTabForOpen && typeof fromTabForOpen.windowId === "number" && typeof fromTabForOpen.index === "number") {
    optionsForOpen.windowId = fromTabForOpen.windowId;
    optionsForOpen.index = fromTabForOpen.index + 1;
    optionsForOpen.openerTabId = fromTabIdForOpen;
  }
  let openedForOpen = await createTabForFetchForServiceWorker(optionsForOpen);
  if (!openedForOpen.tab && optionsForOpen.windowId !== undefined) {
    // A popup or app window takes no new tabs, so the page opens in the last normal window instead.
    openedForOpen = await createTabForFetchForServiceWorker({ url: urlForOpen, active: true });
  }
  if (!openedForOpen.tab) return { ok: false, error: "The start page could not be opened: " + (openedForOpen.error || "unknown error") };
  const newTabIdForOpen = openedForOpen.tab.id;
  const entryForOpen = macroRunTabsForServiceWorker.get(fromTabIdForOpen);
  if (entryForOpen && entryForOpen.runId === runIdForOpen) macroRunTabsForServiceWorker.delete(fromTabIdForOpen);
  macroRunTabsForServiceWorker.set(newTabIdForOpen, { runId: runIdForOpen, macroId: entryForOpen ? entryForOpen.macroId : macroIdForOpen });
  const snapshotForOpen = macroRunSnapshotsForServiceWorker.get(fromTabIdForOpen);
  if (snapshotForOpen && snapshotForOpen.runId === runIdForOpen) {
    macroRunSnapshotsForServiceWorker.delete(fromTabIdForOpen);
    macroRunSnapshotsForServiceWorker.set(newTabIdForOpen, snapshotForOpen);
  }
  sendMacroUpdateToTabForServiceWorker(fromTabIdForOpen, { runId: runIdForOpen, macroId: macroIdForOpen, moved: true, final: true, movedToTabId: newTabIdForOpen });
  const loadedForOpen = await waitForMacroTabLoadForServiceWorker(newTabIdForOpen, MACRO_TAB_LOAD_CAP_MS_FOR_SERVICE_WORKER);
  return Object.assign({}, loadedForOpen, { tabId: newTabIdForOpen });
}

// A find or wait step in the tab's top frame. When the tab's content script goes away mid-step
// because the page is loading a new document, the answer says navigated so the runner can wait for
// the new page and ask again there.
function runMacroTabStepForServiceWorker(tabIdForStep, runIdForStep, toolForStep, argsForStep) {
  return (async function () {
    if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
      await tabMessagingForServiceWorker.ensureContentInjected(tabIdForStep);
    }
    const beforeTabForStep = await getTabByIdForServiceWorker(tabIdForStep);
    if (!beforeTabForStep) return { ok: false, gone: true, error: "The tab was closed." };
    if (stoppedPageToolRunsForServiceWorker.has(runIdForStep)) return { ok: true, result: { ok: false, cancelled: true, error: "Cancelled" } };
    return new Promise(function (resolveForStep) {
      chrome.tabs.sendMessage(
        tabIdForStep,
        { action: "runDelegatedPageTool", tool: toolForStep, args: argsForStep || {}, chatId: null, runId: runIdForStep },
        { frameId: 0 },
        function (respForStep) {
          if (!chrome.runtime.lastError) {
            resolveForStep({ ok: true, result: respForStep || null });
            return;
          }
          const portErrForStep = chrome.runtime.lastError.message || "no response";
          chrome.tabs.get(tabIdForStep, function (tabAfterForStep) {
            if (chrome.runtime.lastError || !tabAfterForStep) {
              resolveForStep({ ok: false, gone: true, error: "The tab was closed." });
              return;
            }
            if (tabAfterForStep.status === "loading" || (tabAfterForStep.url && tabAfterForStep.url !== beforeTabForStep.url)) {
              resolveForStep({ ok: false, navigated: true, url: tabAfterForStep.url || "" });
              return;
            }
            resolveForStep({ ok: false, error: "The page could not be reached: " + portErrForStep });
          });
        }
      );
    });
  })().catch(function (errForStep) {
    return { ok: false, error: (errForStep && errForStep.message) || "The page could not be reached." };
  });
}

// Waits for the tab to finish loading, up to a cap, then makes sure its content script is there.
function waitForMacroTabLoadForServiceWorker(tabIdForLoad, capMsForLoad) {
  return new Promise(function (resolveForLoad) {
    let doneForLoad = false;
    let watcherForLoad = null;
    let timerForLoad = null;
    const finishForLoad = function () {
      if (doneForLoad) return;
      doneForLoad = true;
      if (watcherForLoad) { try { chrome.tabs.onUpdated.removeListener(watcherForLoad); } catch (eRemoveForLoad) { /* ignore */ } }
      if (timerForLoad) clearTimeout(timerForLoad);
      (async function () {
        const tabForLoad = await getTabByIdForServiceWorker(tabIdForLoad);
        if (!tabForLoad) { resolveForLoad({ ok: false, gone: true, error: "The tab was closed." }); return; }
        try {
          if (tabMessagingForServiceWorker && typeof tabMessagingForServiceWorker.ensureContentInjected === "function") {
            await tabMessagingForServiceWorker.ensureContentInjected(tabIdForLoad);
          }
        } catch (eInjectForLoad) { /* the next step reports it */ }
        resolveForLoad({ ok: true, result: { url: tabForLoad.url || "", status: tabForLoad.status || "" } });
      })();
    };
    watcherForLoad = function (updatedTabIdForLoad, changeInfoForLoad) {
      if (updatedTabIdForLoad !== tabIdForLoad) return;
      if (changeInfoForLoad && changeInfoForLoad.status === "complete") finishForLoad();
    };
    chrome.tabs.onUpdated.addListener(watcherForLoad);
    timerForLoad = setTimeout(finishForLoad, Math.max(500, Math.min(MACRO_TAB_LOAD_CAP_MS_FOR_SERVICE_WORKER, Number(capMsForLoad) || MACRO_TAB_LOAD_CAP_MS_FOR_SERVICE_WORKER)));
    // A tab just opened on an address can still read complete for its blank first page, with the
    // address it is going to as pendingUrl.
    getTabByIdForServiceWorker(tabIdForLoad).then(function (tabNowForLoad) {
      if (!tabNowForLoad || (tabNowForLoad.status === "complete" && !tabNowForLoad.pendingUrl)) finishForLoad();
    });
  });
}

// Runs the agent loop stopped while a page tool was on its way to a tab. delegatePageTool waits
// for the tab's content script and the tab's details before it forwards a call, and a stop sent to
// the tab in that time finds no call to stop, or no listener at all when a fresh copy is being
// injected. So delegatePageTool checks this after those waits and answers cancelled instead of
// forwarding. Entries are kept for the worker's life: a timer could expire while the injection is
// still running, and a run is added only when a stop finds a page tool running.
const stoppedPageToolRunsForServiceWorker = new Set();

// Sends a stop to each tab the loop had a page tool running in, or, when it named none, to the
// run's target tab. A tab with no copy of the content script has nothing to stop, so no copy is
// injected for this.
function forwardPageToolCancelForServiceWorker(chatIdForCancel, runIdForCancel, tabIdsForCancel) {
  const chatNumberForCancel = Number(chatIdForCancel);
  if (runIdForCancel != null) stoppedPageToolRunsForServiceWorker.add(runIdForCancel);
  let targetsForCancel = Array.isArray(tabIdsForCancel)
    ? tabIdsForCancel.filter(function (tabIdForCancel) { return typeof tabIdForCancel === "number"; })
    : [];
  if (!targetsForCancel.length && offscreenRunTargetTabsForServiceWorker.has(chatNumberForCancel)) {
    targetsForCancel = [offscreenRunTargetTabsForServiceWorker.get(chatNumberForCancel)];
  }
  const cancelMessageForCancel = { action: "cancelDelegatedPageTools", chatId: chatNumberForCancel, runId: runIdForCancel != null ? runIdForCancel : null };
  targetsForCancel.forEach(function (tabIdForCancel) {
    try {
      chrome.tabs.sendMessage(tabIdForCancel, cancelMessageForCancel, { frameId: 0 }, function () {
        void chrome.runtime.lastError;
      });
    } catch (eForCancel) { /* the tab is gone */ }
    // A page tool can be running in one of the tab's iframe copies too.
    if (typeof frameCopiesForServiceWorker.framesWithCopies === "function") {
      frameCopiesForServiceWorker.framesWithCopies(tabIdForCancel).then(function (framesForCancel) {
        framesForCancel.forEach(function (frameForCancel) {
          frameCopiesForServiceWorker.callFrame(tabIdForCancel, frameForCancel, cancelMessageForCancel, 3000);
        });
      }).catch(function () { /* no frame copies to stop */ });
    }
  });
  return targetsForCancel;
}

chrome.runtime.onMessage.addListener((messageForServiceWorker, senderForServiceWorker, sendResponseForServiceWorker) => {
  if (!messageForServiceWorker || !messageForServiceWorker.type && !messageForServiceWorker.action) {
    return false;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.contentScriptReady || "contentScriptReady")) {
    // Content script is ready - acknowledge
    return false;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.ping || "ping")) {
    // Content script is pinging to wake service worker
    return false;
  }

  if (
    panelShortcutRulesForServiceWorker &&
    messageForServiceWorker.action === panelShortcutRulesForServiceWorker.TOGGLE_PANEL_ACTION
  ) {
    // The panel shortcut was pressed in this tab, in its top frame or in any iframe. The panel
    // lives in the top frame, so the toggle goes there, the same way as the toolbar button.
    var senderTabForShortcut = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab : null;
    if (senderTabForShortcut && senderForServiceWorker.id === chrome.runtime.id) {
      toggleFloatingPanelFromActionButtonForServiceWorker(senderTabForShortcut, { fromShortcut: true });
    }
    return false;
  }

  if (byteTransferForServiceWorker && messageForServiceWorker.action === byteTransferForServiceWorker.CHUNK_ACTION) {
    // A piece of a file transfer, answered by the receiver registered near the top of this file.
    // Falling through would reach the "Unsupported message type." reply below, and only the order
    // the two listeners were registered in would keep that from being the answer the sender gets.
    return false;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.resolvePanelStateForTab || "resolvePanelStateForTab")) {
    // Authoritative single source of truth for "should THIS tab show the panel
    // right now?" = global isOpen AND this tab is the active tab. Content scripts
    // pull this on every signal that can change the answer (activation, focus,
    // an isOpen change from another tab, re-injection), instead of relying on
    // the SW's best-effort push commands which can be dropped to a busy tab.
    var senderTabForResolve = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab : null;
    var senderTabIdForResolve = senderTabForResolve && typeof senderTabForResolve.id === "number"
      ? senderTabForResolve.id
      : null;
    if (senderTabIdForResolve === null) {
      sendResponseForServiceWorker({ ok: true, shouldBeOpen: false });
      return false;
    }
    readDesiredPanelOpenForServiceWorker(function (desiredOpenForResolve) {
      if (!desiredOpenForResolve) {
        sendResponseForServiceWorker({ ok: true, shouldBeOpen: false });
        return;
      }
      // Fast path: answer "open" straight from the tracked active tab, with no
      // Chrome API round trips. Only the POSITIVE answer may take this path: a
      // "no" derived from a possibly-stale tracked id would close a panel that
      // should stay open, so every negative re-derives from the live focused
      // window below. A stale positive merely opens a panel one reconcile
      // early; the next enforce/pull corrects it.
      if (
        typeof currentActiveTabIdForServiceWorker === "number" &&
        senderTabIdForResolve === currentActiveTabIdForServiceWorker &&
        isSupportedPanelTabForServiceWorker(senderTabForResolve)
      ) {
        markPanelShownTabForServiceWorker(senderTabIdForResolve);
        sendResponseForServiceWorker({ ok: true, shouldBeOpen: true });
        return;
      }
      getActiveFocusedTabForPanelVisibilityForServiceWorker(function (activeTabForResolve) {
        var shouldBeOpenForResolve = false;
        if (activeTabForResolve) {
          // Browser is focused: only the active tab of the focused window shows
          // the panel, and only when that tab is a supported page.
          shouldBeOpenForResolve =
            isSupportedPanelTabForServiceWorker(activeTabForResolve) &&
            activeTabForResolve.id === senderTabIdForResolve;
        } else {
          // No focused window (browser lost OS focus to another app). Fall back
          // to the tracked active tab so the panel does NOT close when focus
          // merely moves to another app.
          if (currentActiveTabIdForServiceWorker === null) {
            initActiveTabTrackingForServiceWorker();
          }
          shouldBeOpenForResolve =
            isSupportedPanelTabForServiceWorker(senderTabForResolve) &&
            senderTabIdForResolve === currentActiveTabIdForServiceWorker;
        }
        if (shouldBeOpenForResolve) {
          markPanelShownTabForServiceWorker(senderTabIdForResolve);
        }
        sendResponseForServiceWorker({ ok: true, shouldBeOpen: Boolean(shouldBeOpenForResolve) });
      });
    });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.panelVisibilityChanged || "panelVisibilityChanged")) {
    desiredPanelOpenForServiceWorker = Boolean(messageForServiceWorker.isOpen);
    // The sender is the tab where the user just toggled the panel. On open it
    // becomes the tracked shown tab, so the enforce below (and the next tab
    // switch) can close it with one targeted message instead of a broadcast.
    var senderTabForVisibilityChanged =
      senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab : null;
    if (
      desiredPanelOpenForServiceWorker &&
      senderTabForVisibilityChanged &&
      typeof senderTabForVisibilityChanged.id === "number"
    ) {
      markPanelShownTabForServiceWorker(senderTabForVisibilityChanged.id);
    }
    enforceSingleVisiblePanelForServiceWorker(desiredPanelOpenForServiceWorker);
    return false;
  }

  // Snapshot request: receiver tab asks for the current state of a chat that
  // may be mid-stream. Responds synchronously with the snapshot or null.
  if (messageForServiceWorker.action === (actionsForServiceWorker.streamSnapshotRequest || "streamSnapshotRequest")) {
    const requestedChatIdForSnapshot = Number(messageForServiceWorker.chatId);
    if (!Number.isFinite(requestedChatIdForSnapshot)) {
      sendResponseForServiceWorker({ ok: true, snapshot: null });
      return false;
    }
    const snapshotForResponse = streamSnapshotsForServiceWorker.get(requestedChatIdForSnapshot) || null;
    sendResponseForServiceWorker({ ok: true, snapshot: snapshotForResponse });
    return false;
  }

  // Cancel request from any receiver tab. The run is hosted in the offscreen
  // document, so signal its loop to abort (it is not a tab, so tabs.sendMessage
  // would miss it).
  if (messageForServiceWorker.action === (actionsForServiceWorker.streamCancelRequest || "streamCancelRequest")) {
    const requestedChatIdForCancel = messageForServiceWorker.chatId;
    try {
      chrome.runtime.sendMessage({ action: "offscreenCancelRequest", chatId: requestedChatIdForCancel }, function () { void chrome.runtime.lastError; });
    } catch (errForOffscreenCancel) {}
    return false;
  }

  // A macro run, started from a tab's panel (Run, or a /command). The worker checks the tab is free,
  // then hands the run to the offscreen runner, which loads the macro from the database itself.
  if (messageForServiceWorker.action === "macroRunStart") {
    const tabIdForMacroStart = senderForServiceWorker && senderForServiceWorker.tab && typeof senderForServiceWorker.tab.id === "number"
      ? senderForServiceWorker.tab.id
      : null;
    if (tabIdForMacroStart == null) return false;
    if (agentRunTargetsTabForServiceWorker(tabIdForMacroStart)) {
      sendResponseForServiceWorker({ ok: false, error: "The agent is working in this tab. Stop it or let it finish, then run the macro." });
      return false;
    }
    if (macroRunTabsForServiceWorker.has(tabIdForMacroStart)) {
      sendResponseForServiceWorker({ ok: false, error: "A macro is already running in this tab." });
      return false;
    }
    const macroIdForStart = Number(messageForServiceWorker.macroId);
    if (!Number.isFinite(macroIdForStart)) {
      sendResponseForServiceWorker({ ok: false, error: "No macro was given." });
      return false;
    }
    const runIdForMacroStart = "macro-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6);
    macroRunTabsForServiceWorker.set(tabIdForMacroStart, { runId: runIdForMacroStart, macroId: macroIdForStart });
    macroRunSnapshotsForServiceWorker.delete(tabIdForMacroStart);
    acquireOffscreenKeepAliveForServiceWorker();
    const valuesForMacroStart = messageForServiceWorker.values && typeof messageForServiceWorker.values === "object" ? messageForServiceWorker.values : {};
    const failStartForMacro = function (reasonForFail) {
      const nowForFail = new Date().toISOString();
      const updateForFail = { runId: runIdForMacroStart, macroId: macroIdForStart, state: "failed", final: true, reason: reasonForFail, steps: [], startedAt: nowForFail, finishedAt: nowForFail };
      macroRunSnapshotsForServiceWorker.set(tabIdForMacroStart, updateForFail);
      sendMacroUpdateToTabForServiceWorker(tabIdForMacroStart, updateForFail);
      endMacroRunForServiceWorker(tabIdForMacroStart, runIdForMacroStart);
    };
    // An Ask AI step needs the key and the models, and the runner cannot read storage.
    const secondaryForMacroStart = (globalThis.ABChatShared || {}).secondaryModels;
    const cheapKeyForMacroStart = secondaryForMacroStart ? secondaryForMacroStart.STORAGE_KEYS.cheap : "abchat_selected_cheap_model";
    chrome.storage.local.get(["abchatAutomationEnabled", "abchat_api_key", "abchat_selected_model", cheapKeyForMacroStart], function (storedForMacroStart) {
      const readForMacroStart = !chrome.runtime.lastError && storedForMacroStart ? storedForMacroStart : {};
      const automationForMacroStart = Boolean(readForMacroStart.abchatAutomationEnabled);
      ensureOffscreenDocumentForServiceWorker().then(function (ensuredForMacroStart) {
        if (!ensuredForMacroStart) { failStartForMacro("The macro runner could not start."); return; }
        deliverToOffscreenForServiceWorker({
          action: "macroRunBegin",
          params: {
            runId: runIdForMacroStart,
            macroId: macroIdForStart,
            tabId: tabIdForMacroStart,
            values: valuesForMacroStart,
            openStart: messageForServiceWorker.openStart === true,
            automationEnabled: automationForMacroStart,
            apiKey: typeof readForMacroStart.abchat_api_key === "string" ? readForMacroStart.abchat_api_key : "",
            cheapModel: typeof readForMacroStart[cheapKeyForMacroStart] === "string" ? readForMacroStart[cheapKeyForMacroStart] : "",
            chatModel: typeof readForMacroStart.abchat_selected_model === "string" ? readForMacroStart.abchat_selected_model : ""
          }
        }, 0, function () { failStartForMacro("The macro runner did not answer."); });
      });
    });
    sendResponseForServiceWorker({ ok: true, runId: runIdForMacroStart });
    return false;
  }

  // Stop, from the run card in the tab's panel.
  if (messageForServiceWorker.action === "macroRunStop") {
    const tabIdForMacroStop = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    if (typeof tabIdForMacroStop !== "number") return false;
    if (stopMacroRunOnTabForServiceWorker(tabIdForMacroStop)) {
      sendResponseForServiceWorker({ ok: true });
      return false;
    }
    // No run in the map: the worker restarted and lost it, or the card is from before its run
    // ended. The runner stops the card's run only if it is going in this tab, and says whether it
    // was. Without this, Stop did nothing for a run that outlived the map.
    const runIdForLostStop = String(messageForServiceWorker.runId || "");
    if (!runIdForLostStop) {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    try {
      chrome.runtime.sendMessage({ action: "macroRunCancel", runId: runIdForLostStop, tabId: tabIdForMacroStop }, function (replyForLostStop) {
        const stoppedForLostStop = !chrome.runtime.lastError && Boolean(replyForLostStop && replyForLostStop.stopped === true);
        if (stoppedForLostStop) forwardPageToolCancelForServiceWorker(null, runIdForLostStop, [tabIdForMacroStop]);
        sendResponseForServiceWorker({ ok: stoppedForLostStop });
      });
    } catch (eLostStop) {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    return true;
  }

  // The user's answer to "this step sends, saves, pays or deletes", from the run's own tab only.
  if (messageForServiceWorker.action === "macroRunAnswer") {
    const tabIdForMacroAnswer = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    const entryForMacroAnswer = typeof tabIdForMacroAnswer === "number" ? macroRunTabsForServiceWorker.get(tabIdForMacroAnswer) : null;
    if (!entryForMacroAnswer || entryForMacroAnswer.runId !== messageForServiceWorker.runId) {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    try {
      chrome.runtime.sendMessage({ action: "macroRunAnswerDeliver", runId: entryForMacroAnswer.runId, yes: messageForServiceWorker.yes === true }, function () { void chrome.runtime.lastError; });
    } catch (eAnswerForMacro) { /* the runner is gone */ }
    sendResponseForServiceWorker({ ok: true });
    return false;
  }

  // The latest progress of this tab's macro run, for a panel that loaded mid-run or after it.
  if (messageForServiceWorker.action === "macroRunSnapshot") {
    const tabIdForMacroSnapshot = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    sendResponseForServiceWorker({ ok: true, update: typeof tabIdForMacroSnapshot === "number" ? (macroRunSnapshotsForServiceWorker.get(tabIdForMacroSnapshot) || null) : null });
    return false;
  }

  // The panel closed a finished run's card. Without the snapshot, the next page this tab loads does
  // not show the card again; a run still going keeps its snapshot, since a new page needs it.
  if (messageForServiceWorker.action === "macroRunDismiss") {
    const tabIdForMacroDismiss = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    const snapshotForDismiss = typeof tabIdForMacroDismiss === "number" ? macroRunSnapshotsForServiceWorker.get(tabIdForMacroDismiss) : null;
    if (snapshotForDismiss && snapshotForDismiss.final === true && String(snapshotForDismiss.runId || "") === String(messageForServiceWorker.runId || "")) {
      macroRunSnapshotsForServiceWorker.delete(tabIdForMacroDismiss);
    }
    sendResponseForServiceWorker({ ok: true });
    return false;
  }

  // Progress from the offscreen runner, passed to the run's tab.
  if (messageForServiceWorker.action === "macroRunProgress") {
    if (senderForServiceWorker && senderForServiceWorker.tab) return false;
    const updateForProgress = messageForServiceWorker.update || null;
    const tabIdForProgress = Number(messageForServiceWorker.tabId);
    if (!updateForProgress || !Number.isInteger(tabIdForProgress)) return false;
    macroRunSnapshotsForServiceWorker.set(tabIdForProgress, updateForProgress);
    sendMacroUpdateToTabForServiceWorker(tabIdForProgress, updateForProgress);
    if (updateForProgress.final === true) endMacroRunForServiceWorker(tabIdForProgress, updateForProgress.runId);
    return false;
  }

  // A step of a macro run, from the offscreen runner: find, wait, page_act, or the tab's state.
  if (messageForServiceWorker.action === "macroTabOp") {
    if (senderForServiceWorker && senderForServiceWorker.tab) return false;
    const tabIdForTabOp = Number(messageForServiceWorker.tabId);
    const runIdForTabOp = String(messageForServiceWorker.runId || "");
    const toolForTabOp = String(messageForServiceWorker.tool || "");
    if (!Number.isInteger(tabIdForTabOp) || !runIdForTabOp) {
      sendResponseForServiceWorker({ ok: false, error: "The step named no tab." });
      return false;
    }
    const ownerForTabOp = macroRunTabsForServiceWorker.get(tabIdForTabOp);
    if (ownerForTabOp && ownerForTabOp.runId !== runIdForTabOp) {
      sendResponseForServiceWorker({ ok: false, error: "Another macro run has this tab." });
      return false;
    }
    if (!ownerForTabOp) {
      // The worker restarted mid-run and lost its map. The runner's message is the record.
      if (agentRunTargetsTabForServiceWorker(tabIdForTabOp)) {
        sendResponseForServiceWorker({ ok: false, error: "The agent is working in this tab." });
        return false;
      }
      macroRunTabsForServiceWorker.set(tabIdForTabOp, { runId: runIdForTabOp, macroId: Number(messageForServiceWorker.macroId) || 0 });
      acquireOffscreenKeepAliveForServiceWorker();
    }
    const argsForTabOp = messageForServiceWorker.args && typeof messageForServiceWorker.args === "object" ? messageForServiceWorker.args : {};
    if (toolForTabOp === "page_act") {
      runTopFramePageToolForServiceWorker(tabIdForTabOp, null, { tool: "page_act", args: argsForTabOp, runId: runIdForTabOp, toolCallId: null, iteration: null }, sendResponseForServiceWorker);
      return true;
    }
    // A Save images step lists the page's images in the tab, as the agent's page_download does.
    if (toolForTabOp === "__page_download_collect__") {
      runTopFramePageToolForServiceWorker(tabIdForTabOp, null, { tool: "__page_download_collect__", args: argsForTabOp, runId: runIdForTabOp, toolCallId: null, iteration: null }, sendResponseForServiceWorker);
      return true;
    }
    if (toolForTabOp === "__macro_find__" || toolForTabOp === "__macro_find_each__" || toolForTabOp === "__macro_wait__" || toolForTabOp === "__macro_copy__") {
      runMacroTabStepForServiceWorker(tabIdForTabOp, runIdForTabOp, toolForTabOp, argsForTabOp).then(sendResponseForServiceWorker);
      return true;
    }
    if (toolForTabOp === "__tab_state__") {
      getTabByIdForServiceWorker(tabIdForTabOp).then(function (tabForState) {
        sendResponseForServiceWorker(tabForState
          ? { ok: true, result: { url: tabForState.url || "", title: tabForState.title || "", status: tabForState.status || "" } }
          : { ok: false, gone: true, error: "The tab was closed." });
      });
      return true;
    }
    if (toolForTabOp === "__tab_load__") {
      waitForMacroTabLoadForServiceWorker(tabIdForTabOp, argsForTabOp.timeoutMs).then(sendResponseForServiceWorker);
      return true;
    }
    if (toolForTabOp === "__open_start__") {
      // The runner sends the macro's own start page, read from the database. It is still checked
      // here to be a web address, since this loads it in the user's tab.
      let startUrlForOpen = "";
      try {
        const parsedForOpen = new URL(String(argsForTabOp.url || ""));
        if (parsedForOpen.protocol === "https:" || parsedForOpen.protocol === "http:") startUrlForOpen = parsedForOpen.href;
      } catch (eUrlForOpen) { startUrlForOpen = ""; }
      if (!startUrlForOpen) {
        sendResponseForServiceWorker({ ok: false, error: "The start page is not a web address." });
        return false;
      }
      openMacroStartTabForServiceWorker(tabIdForTabOp, runIdForTabOp, Number(messageForServiceWorker.macroId) || 0, startUrlForOpen).then(sendResponseForServiceWorker);
      return true;
    }
    sendResponseForServiceWorker({ ok: false, error: "Unknown macro step." });
    return false;
  }

  // Offscreen-hosted agent run start. The initiator content script does its send-init
  // DOM work (render the user message, persist it), then hands the run to the offscreen
  // document via the SW. The SW records which tab the run targets (for page-DOM tool
  // delegation and snapshot ownership), keeps the offscreen doc alive, and forwards the
  // run params to it. sender.tab.id is authoritative for the target tab.
  if (messageForServiceWorker.action === "agentRunStart") {
    const senderTabIdForRunStart = senderForServiceWorker && senderForServiceWorker.tab && typeof senderForServiceWorker.tab.id === "number"
      ? senderForServiceWorker.tab.id
      : null;
    const paramsForRunStart = messageForServiceWorker.params || {};
    const chatIdForRunStart = Number(paramsForRunStart.chatId);
    // The panel refuses to send while a macro runs in its tab. Should a run start anyway, the
    // macro stops, since the two would break each other's refs.
    if (senderTabIdForRunStart != null) stopMacroRunOnTabForServiceWorker(senderTabIdForRunStart);
    if (Number.isFinite(chatIdForRunStart) && senderTabIdForRunStart != null) {
      offscreenRunTargetTabsForServiceWorker.set(chatIdForRunStart, senderTabIdForRunStart);
      offscreenRunInitiatorTabsForServiceWorker.set(chatIdForRunStart, senderTabIdForRunStart);
    }
    const forwardedParamsForRunStart = Object.assign({}, paramsForRunStart, { targetTabId: senderTabIdForRunStart, initiatorTabId: senderTabIdForRunStart });
    acquireOffscreenKeepAliveForServiceWorker();
    ensureOffscreenDocumentForServiceWorker().then(function (ensuredForRunStart) {
      if (!ensuredForRunStart) {
        releaseOffscreenKeepAliveForServiceWorker();
        return;
      }
      deliverAgentRunStartForServiceWorker(forwardedParamsForRunStart, 0);
    });
    sendResponseForServiceWorker({ ok: true });
    return false;
  }

  // The /compact command from a panel. The compactor runs in the offscreen document, so the worker
  // makes sure it exists and relays the request, then answers with its { ok, reason } once the
  // summary is saved or refused, which can take a minute or two.
  if (messageForServiceWorker.action === (actionsForServiceWorker.agentCompactNow || "agentCompactNow")) {
    relayCompactNowForServiceWorker(messageForServiceWorker.params || {}).then(function (resultForCompactNow) {
      try { sendResponseForServiceWorker(resultForCompactNow); } catch (errForCompactNowReply) {}
    });
    return true;
  }

  // Read-aloud shared audio cache, hosted in the offscreen document (cross-tab, survives page
  // reload). GET relays to the offscreen doc and returns whatever it holds, or null when the doc is
  // not up yet, which the panel treats as a miss and fetches. A GET never creates the offscreen
  // document: an absent doc means nothing is cached, so there is nothing to answer.
  if (messageForServiceWorker.action === "ttsCacheGet") {
    sendOffscreenMessageForServiceWorker({ action: "ttsOffscreenGet", key: messageForServiceWorker.key })
      .then(function (respForTtsGet) {
        sendResponseForServiceWorker({ entry: respForTtsGet || null });
      });
    return true;
  }

  // PUT stores one chunk's bytes (base64). This one creates the offscreen document first if needed,
  // so the first read of a session has somewhere to cache into. Best-effort: a PUT dropped because the
  // freshly created doc's listener was not ready yet just means that chunk is re-fetched next read.
  if (messageForServiceWorker.action === "ttsCachePut") {
    ensureOffscreenDocumentForServiceWorker().then(function (ensuredForTtsPut) {
      if (!ensuredForTtsPut) {
        sendResponseForServiceWorker({ ok: false });
        return;
      }
      sendOffscreenMessageForServiceWorker({
        action: "ttsOffscreenPut",
        key: messageForServiceWorker.key,
        index: messageForServiceWorker.index,
        total: messageForServiceWorker.total,
        b64: messageForServiceWorker.b64,
        mime: messageForServiceWorker.mime
      }).then(function () {
        sendResponseForServiceWorker({ ok: true });
      });
    });
    return true;
  }

  // Stream events emitted by the offscreen-hosted loop. The source is the offscreen document
  // (no sender.tab), so the target tab is resolved from the run map and used as the snapshot's
  // originatorTabId, and the event is fanned out to ALL tabs (there is no originating tab to
  // exclude). On stream_end the run mapping is cleared and the offscreen keepalive ref is released.
  if (messageForServiceWorker.action === "offscreenStreamBroadcast") {
    const chatIdForOsb = Number(messageForServiceWorker.chatId);
    const targetTabIdForOsb = offscreenRunTargetTabsForServiceWorker.has(chatIdForOsb)
      ? offscreenRunTargetTabsForServiceWorker.get(chatIdForOsb)
      : null;
    // The stream belongs to the panel that started the run, not to whatever tab the agent is
    // currently acting on, so ownership uses the fixed initiator tab (falling back to the
    // target when no initiator was recorded, e.g. a run seeded before this map existed).
    const originatorTabIdForOsb = offscreenRunInitiatorTabsForServiceWorker.has(chatIdForOsb)
      ? offscreenRunInitiatorTabsForServiceWorker.get(chatIdForOsb)
      : targetTabIdForOsb;
    updateStreamSnapshotForServiceWorker(
      messageForServiceWorker.event,
      messageForServiceWorker.chatId,
      messageForServiceWorker.payload,
      originatorTabIdForOsb
    );
    const snapForOsb = streamSnapshotsForServiceWorker.get(chatIdForOsb);
    if (snapForOsb) {
      snapForOsb.targetTabId = targetTabIdForOsb;
    }
    const deliverActionForOsb = actionsForServiceWorker.streamReceiverDeliver || "streamReceiverDeliver";
    chrome.tabs.query({}, function (tabsForOsb) {
      if (!Array.isArray(tabsForOsb)) return;
      for (var iForOsb = 0; iForOsb < tabsForOsb.length; iForOsb++) {
        var tabForOsb = tabsForOsb[iForOsb];
        if (!tabForOsb || typeof tabForOsb.id !== "number") continue;
        try {
          chrome.tabs.sendMessage(
            tabForOsb.id,
            {
              action: deliverActionForOsb,
              event: messageForServiceWorker.event,
              chatId: messageForServiceWorker.chatId,
              originatorTabId: originatorTabIdForOsb,
              // The tab the run was started from. A panel remembers that it sent a request only
              // until its page loads again, as it does when the agent submits a form, so the
              // review screen for a drafted macro reads this instead.
              fromThisTab: typeof originatorTabIdForOsb === "number" && tabForOsb.id === originatorTabIdForOsb,
              payload: messageForServiceWorker.payload || null
            }, { frameId: 0 },
            function () { void chrome.runtime.lastError; }
          );
        } catch (errorForOsb) {}
      }
    });
    if (messageForServiceWorker.event === "stream_end") {
      offscreenRunTargetTabsForServiceWorker.delete(chatIdForOsb);
      offscreenRunInitiatorTabsForServiceWorker.delete(chatIdForOsb);
      releaseOffscreenKeepAliveForServiceWorker();
    }
    return false;
  }

  // How a run hosted in the offscreen document ended, sent once after its stream_end. Only the
  // offscreen document sends it, so a message from a tab is ignored.
  if (messageForServiceWorker.action === (actionsForServiceWorker.agentRunFinished || "agentRunFinished")) {
    if (senderForServiceWorker && senderForServiceWorker.tab) return false;
    handleRunFinishedForServiceWorker(messageForServiceWorker.report).catch(function () {});
    return false;
  }

  // Progress and completion from a scanned-PDF transcription job running in the offscreen
  // document. This worker may well have been terminated while the job ran; this message is what
  // wakes it, and the message carries everything needed to finish, so there is nothing to restore.
  if (messageForServiceWorker.action === (actionsForServiceWorker.pdfOcrJobEvent || "pdfOcrJobEvent")) {
    handlePdfOcrJobEventForServiceWorker(messageForServiceWorker);
    return false;
  }

  // The panel cancels by broadcasting, which the offscreen document also receives directly. This
  // exists so the cancel is still delivered if that broadcast is answered here first, and so it
  // does not fall through to the unsupported-message branch.
  if (messageForServiceWorker.action === (actionsForServiceWorker.pdfOcrJobCancel || "pdfOcrJobCancel")) {
    cancelPdfOcrJobForServiceWorker(String(messageForServiceWorker.jobId || ""));
    sendResponseForServiceWorker({ ok: true });
    return false;
  }

  // Page-DOM-bound tool delegation: the offscreen loop cannot touch the page, so it asks
  // the SW to run the page tools (page_observe, page_read, page_act, page_spreadsheet) and
  // screenshot capture on the run's target tab.
  // sendActionToTab is ack-only (it does not surface the content response), so this uses a
  // direct request/response chrome.tabs.sendMessage after ensuring the content script is
  // injected (which also covers the just-reloaded-tab case via re-injection).
  // The agent loop stopped a run while a page_act or page_spreadsheet was running in a tab. The
  // tab never sees the loop's abort, so pass it on. Only the offscreen loop sends this.
  if (messageForServiceWorker.action === "cancelDelegatedPageTools") {
    if (senderForServiceWorker && senderForServiceWorker.tab) return false;
    forwardPageToolCancelForServiceWorker(messageForServiceWorker.chatId, messageForServiceWorker.runId, messageForServiceWorker.tabIds);
    return false;
  }

  // The content selector inside iframes (content/frameSelector.js, background/frameCopies.js).
  // The top frame turns selection mode on or off; a frame asks for its selector when the pointer
  // first enters it, and sends what it captured, its toasts and Escape to the top frame.
  if (messageForServiceWorker.action === "frameSelectorSet" || messageForServiceWorker.action === "frameSelectorRefresh") {
    const tabIdForSelectorSet = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    if (typeof tabIdForSelectorSet !== "number" || typeof frameCopiesForServiceWorker.setSelectorInFrames !== "function") {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    if (messageForServiceWorker.action === "frameSelectorSet") {
      if (senderForServiceWorker.frameId !== 0) {
        sendResponseForServiceWorker({ ok: false });
        return false;
      }
      frameCopiesForServiceWorker.setSelectorInFrames(tabIdForSelectorSet, !!messageForServiceWorker.enabled)
        .then(function () { sendResponseForServiceWorker({ ok: true }); }, function () { sendResponseForServiceWorker({ ok: false }); });
      return true;
    }
    // A frame appeared after selection mode turned on. Loads the helper into the frames that lack
    // it, but only while the top frame still has the mode on, so a late request never turns it on.
    refreshSelectorFramesForServiceWorker(tabIdForSelectorSet)
      .then(function () { sendResponseForServiceWorker({ ok: true }); }, function () { sendResponseForServiceWorker({ ok: false }); });
    return true;
  }

  if (messageForServiceWorker.action === "frameSelectorLoad") {
    const tabIdForSelectorLoad = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    const frameIdForSelectorLoad = senderForServiceWorker ? senderForServiceWorker.frameId : 0;
    if (typeof tabIdForSelectorLoad !== "number" || !frameIdForSelectorLoad || typeof frameCopiesForServiceWorker.loadSelectorCapture !== "function") {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    frameCopiesForServiceWorker.loadSelectorCapture(tabIdForSelectorLoad, frameIdForSelectorLoad)
      .then(function (loadedForSelector) { sendResponseForServiceWorker(loadedForSelector); }, function () { sendResponseForServiceWorker({ ok: false }); });
    return true;
  }

  if (messageForServiceWorker.action === "frameSelectorRelay") {
    const tabIdForSelectorRelay = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab.id : null;
    if (typeof tabIdForSelectorRelay !== "number" || !senderForServiceWorker.frameId || !tabMessagingForServiceWorker) {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    const kindForSelectorRelay = String(messageForServiceWorker.kind || "");
    let sentForSelectorRelay;
    if (kindForSelectorRelay === "escape") {
      sentForSelectorRelay = tabMessagingForServiceWorker.sendActionToTab(
        tabIdForSelectorRelay, actionsForServiceWorker.toggleContentSelector || "toggleContentSelector", "frame", { desiredEnabled: false }
      );
    } else if (kindForSelectorRelay === "chip" || kindForSelectorRelay === "clip" || kindForSelectorRelay === "toast") {
      sentForSelectorRelay = tabMessagingForServiceWorker.sendActionToTab(tabIdForSelectorRelay, "frameSelectorRelay", "frame", {
        kind: kindForSelectorRelay,
        chip: kindForSelectorRelay === "chip" ? (messageForServiceWorker.chip || {}) : undefined,
        clip: kindForSelectorRelay === "clip" ? (messageForServiceWorker.clip || {}) : undefined,
        message: kindForSelectorRelay === "toast" ? String(messageForServiceWorker.message || "") : undefined
      });
    } else {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    Promise.resolve(sentForSelectorRelay)
      .then(function (resultForSelectorRelay) { sendResponseForServiceWorker({ ok: !!(resultForSelectorRelay && resultForSelectorRelay.ok) }); },
        function () { sendResponseForServiceWorker({ ok: false }); });
    return true;
  }

  // Guided steps (tools/pageGuide.js). Only a tab's top frame draws one, so a message from any other
  // frame is refused.
  if (
    messageForServiceWorker.action === (actionsForServiceWorker.guideStepSet || "guideStepSet") ||
    messageForServiceWorker.action === (actionsForServiceWorker.guideStepTouch || "guideStepTouch") ||
    messageForServiceWorker.action === (actionsForServiceWorker.guideStepClear || "guideStepClear") ||
    messageForServiceWorker.action === (actionsForServiceWorker.guideStepTakePending || "guideStepTakePending") ||
    messageForServiceWorker.action === (actionsForServiceWorker.guideStepCheck || "guideStepCheck")
  ) {
    const tabForGuideStep = senderForServiceWorker && senderForServiceWorker.tab ? senderForServiceWorker.tab : null;
    const tabIdForGuideStep = tabForGuideStep && typeof tabForGuideStep.id === "number" ? tabForGuideStep.id : null;
    if (tabIdForGuideStep === null || (typeof senderForServiceWorker.frameId === "number" && senderForServiceWorker.frameId !== 0)) {
      sendResponseForServiceWorker({ ok: false });
      return false;
    }
    handleGuideStepMessageForServiceWorker(tabIdForGuideStep, messageForServiceWorker)
      .then(function (resultForGuideStep) { sendResponseForServiceWorker(resultForGuideStep); },
        function () { sendResponseForServiceWorker({ ok: false }); });
    return true;
  }

  if (messageForServiceWorker.action === "delegatePageTool") {
    const chatIdForDelegate = Number(messageForServiceWorker.chatId);
    // The chatId -> targetTabId map is in-memory only, so an MV3 service-worker recycle
    // mid-run wipes it while the offscreen doc keeps running, which otherwise fails every
    // page tool with "No target tab" for the rest of the run. The offscreen loop carries the
    // authoritative targetTabId on every delegatePageTool message, so fall back to it and
    // re-seed the map (which also feeds the navigation-survival predicate and the stream
    // originator stamp) so a recycled worker self-heals on the first delegated page call.
    let targetTabIdForDelegate = offscreenRunTargetTabsForServiceWorker.has(chatIdForDelegate)
      ? offscreenRunTargetTabsForServiceWorker.get(chatIdForDelegate)
      : null;
    if (targetTabIdForDelegate == null && typeof messageForServiceWorker.targetTabId === "number") {
      targetTabIdForDelegate = messageForServiceWorker.targetTabId;
      if (Number.isFinite(chatIdForDelegate)) {
        offscreenRunTargetTabsForServiceWorker.set(chatIdForDelegate, targetTabIdForDelegate);
      }
    }
    if (targetTabIdForDelegate == null) {
      sendResponseForServiceWorker({ ok: false, error: "No target tab is associated with this run." });
      return false;
    }
    // An agent run that moved to a tab where a macro is running stops the macro, since the two
    // would break each other's refs.
    stopMacroRunOnTabForServiceWorker(targetTabIdForDelegate);
    // Embedded frames: a call naming a frame copy's refs, a page_read, or a look over a frame's
    // refs. page_observe merges frames in runMergedObserveForServiceWorker below.
    const frameAwareForDelegate = runFrameAwarePageToolForServiceWorker(targetTabIdForDelegate, chatIdForDelegate, messageForServiceWorker);
    if (frameAwareForDelegate) {
      frameAwareForDelegate.then(function (respForFrameAware) { sendResponseForServiceWorker(respForFrameAware); }, function (errForFrameAware) {
        sendResponseForServiceWorker({ ok: false, error: (errForFrameAware && errForFrameAware.message) || "The page tool could not be run on the target tab." });
      });
      return true;
    }
    // B: page_act on an embedded-app ref (a single-ref action, or a fill whose fields include one)
    // never reaches the content script, which cannot resolve a ref it did not mint. Handle it here
    // over CDP and reply with the result.
    const argsForCrossCheckDelegate = messageForServiceWorker.args || {};
    // A bulk click needs the two single clicks it copies to have run in the same document, and an
    // embedded app's controls are clicked over CDP here, out of the content script's sight.
    if (messageForServiceWorker.tool === "page_act" && String(argsForCrossCheckDelegate.action || "") === "click_each"
        && Array.isArray(argsForCrossCheckDelegate.refs)
        && crossFrameAxForServiceWorker && typeof crossFrameAxForServiceWorker.isCrossFrameRef === "function"
        && argsForCrossCheckDelegate.refs.some(function (refForBulkCheck) { return crossFrameAxForServiceWorker.isCrossFrameRef(Number(refForBulkCheck)); })) {
      sendResponseForServiceWorker({
        ok: true,
        result: {
          ok: false,
          action: "click_each",
          error: "click_each does not work inside embedded apps, and nothing was clicked. Click these controls one at a time with action click."
        }
      });
      return true;
    }
    const isCrossFrameActForDelegate = messageForServiceWorker.tool === "page_act"
      && crossFrameAxForServiceWorker && typeof crossFrameAxForServiceWorker.isCrossFrameRef === "function"
      && (
        crossFrameAxForServiceWorker.isCrossFrameRef(Number(argsForCrossCheckDelegate.ref))
        || (String(argsForCrossCheckDelegate.action || "") === "fill" && Array.isArray(argsForCrossCheckDelegate.fields)
            && argsForCrossCheckDelegate.fields.some(function (fForCrossCheckDelegate) {
              return crossFrameAxForServiceWorker.isCrossFrameRef(Number(fForCrossCheckDelegate && fForCrossCheckDelegate.ref));
            }))
      );
    if (isCrossFrameActForDelegate) {
      const crossFrameOpenedWatchForDelegate = watchTabsOpenedByActionForServiceWorker(targetTabIdForDelegate);
      runCrossFramePageActForServiceWorker(
        targetTabIdForDelegate, chatIdForDelegate, messageForServiceWorker.args || {},
        {
          runId: messageForServiceWorker.runId != null ? messageForServiceWorker.runId : null,
          toolCallId: messageForServiceWorker.toolCallId != null ? messageForServiceWorker.toolCallId : null,
          iteration: messageForServiceWorker.iteration != null ? messageForServiceWorker.iteration : null
        }
      ).then(function (respForCrossAct) {
        return attachOpenedTabsForServiceWorker(crossFrameOpenedWatchForDelegate, respForCrossAct);
      }).then(function (respForCrossAct) {
        sendResponseForServiceWorker(respForCrossAct);
      }, function (errForCrossAct) {
        crossFrameOpenedWatchForDelegate.stop();
        sendResponseForServiceWorker({ ok: false, error: (errForCrossAct && errForCrossAct.message) || "The embedded control could not be reached." });
      });
      return true;
    }
    // B: page_observe merges embedded-app controls in when the page has a dominant cross-origin
    // embed and automation is on; otherwise it returns the content script's observe unchanged.
    if (messageForServiceWorker.tool === "page_observe") {
      runMergedObserveForServiceWorker(
        targetTabIdForDelegate, chatIdForDelegate, messageForServiceWorker.args || {},
        {
          runId: messageForServiceWorker.runId != null ? messageForServiceWorker.runId : null,
          toolCallId: messageForServiceWorker.toolCallId != null ? messageForServiceWorker.toolCallId : null,
          iteration: messageForServiceWorker.iteration != null ? messageForServiceWorker.iteration : null
        }
      ).then(function (respForMergedObserve) { sendResponseForServiceWorker(respForMergedObserve); });
      return true;
    }
    runTopFramePageToolForServiceWorker(targetTabIdForDelegate, chatIdForDelegate, messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  // Piggyback periodic cleanup on each incoming message. setInterval is not used because
  // the service worker can be suspended between events, making interval-based timers
  // unreliable. The timestamp guards ensure cleanup runs at most once per interval even
  // if messages arrive at high frequency.
  const nowForPeriodicPrune = Date.now();
  if (nowForPeriodicPrune - lastPeriodicPruneAtMsForServiceWorker > periodicPruneIntervalMsForServiceWorker) {
    lastPeriodicPruneAtMsForServiceWorker = nowForPeriodicPrune;
    pruneRuntimeRequestCachesForServiceWorker();
  }
  if (nowForPeriodicPrune - lastWebFetchCleanAtMsForServiceWorker > periodicWebFetchCleanIntervalMsForServiceWorker) {
    lastWebFetchCleanAtMsForServiceWorker = nowForPeriodicPrune;
    cleanExpiredWebFetchCacheForServiceWorker();
  }

  if (messageForServiceWorker.action === "agentWebSearch") {
    handleAgentWebSearchForServiceWorker(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === "cancelAgentToolRequest") {
    var cancelledForToolRequest = cancelAgentToolRequestForServiceWorker(messageForServiceWorker.agentToolRequestId || messageForServiceWorker.requestId);
    sendResponseForServiceWorker({ ok: true, cancelled: cancelledForToolRequest });
    return false;
  }

  if (messageForServiceWorker.action === "agentGenerateQuestions") {
    handleAgentGenerateQuestionsForServiceWorker(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.agentWebFetch || "agentWebFetch")) {
    handleAgentWebFetchForServiceWorker(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === "agentWebFetchViaTab") {
    // Only the offscreen agent loop opens these tabs; a page's content script never may.
    if (senderForServiceWorker && senderForServiceWorker.tab) {
      sendResponseForServiceWorker({ ok: false, error: "Only the agent loop can load a page in a background tab." });
      return false;
    }
    handleAgentWebFetchViaTabForServiceWorker(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === "abchatConnectivityProbe") {
    handleConnectivityProbeForServiceWorker(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === "abchatFetchImageAsDataUrl") {
    fetchImageAsDataUrlForServiceWorker(messageForServiceWorker.url)
      .then(function (resultForImageFetch) {
        sendResponseForServiceWorker(resultForImageFetch);
      })
      .catch(function (errForImageFetch) {
        sendResponseForServiceWorker({
          ok: false,
          error: errForImageFetch && errForImageFetch.message ? errForImageFetch.message : 'Could not fetch image.'
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === "abchatGetOpenTabs") {
    var currentWindowIdForTabs = senderForServiceWorker && senderForServiceWorker.tab
      ? senderForServiceWorker.tab.windowId
      : undefined;
    // The tab this chat's page actions currently target (switch_tab last pointed here, or the
    // tab the chat started on). Marked so the model has one unambiguous "you are here" anchor;
    // per-window `active` is true for one tab in every window, so it cannot serve that role.
    var chatIdForOpenTabs = Number(messageForServiceWorker.chatId);
    var currentTargetTabIdForOpenTabs = (Number.isFinite(chatIdForOpenTabs)
      && offscreenRunTargetTabsForServiceWorker.has(chatIdForOpenTabs))
      ? offscreenRunTargetTabsForServiceWorker.get(chatIdForOpenTabs)
      : null;
    queryTabsForServiceWorker({})
      .then((tabsForServiceWorker) => {
        var serializedTabsForServiceWorker = tabsForServiceWorker
          .filter(function (tabForServiceWorker) {
            return tabForServiceWorker && typeof tabForServiceWorker.id === "number";
          })
          .map(function (tabForServiceWorker) {
            return {
              id: Number(tabForServiceWorker.id),
              windowId: Number(tabForServiceWorker.windowId),
              isCurrentWindow: tabForServiceWorker.windowId === currentWindowIdForTabs,
              isCurrentTab: currentTargetTabIdForOpenTabs != null && Number(tabForServiceWorker.id) === currentTargetTabIdForOpenTabs,
              title: String(tabForServiceWorker.title || tabForServiceWorker.url || "Untitled tab"),
              url: String(tabForServiceWorker.url || ""),
              favIconUrl: String(tabForServiceWorker.favIconUrl || ""),
              active: Boolean(tabForServiceWorker.active),
              discarded: Boolean(tabForServiceWorker.discarded),
              accessible: tabMessagingForServiceWorker.isSupportedUrl(tabForServiceWorker.url || "")
            };
          });
        sendResponseForServiceWorker({ ok: true, tabs: serializedTabsForServiceWorker });
      })
      .catch(function (errorForServiceWorker) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForServiceWorker && errorForServiceWorker.message
            ? errorForServiceWorker.message
            : "Failed to load tabs."
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === 'abchatBroadcastFullSync') {
    const senderTabIdForFullSync = senderForServiceWorker && senderForServiceWorker.tab
      ? senderForServiceWorker.tab.id
      : undefined;
    const sourceIdForFullSync = typeof messageForServiceWorker.sourceId === 'string'
      ? messageForServiceWorker.sourceId
      : '';
    ['chats', 'notes', 'tasks', 'questions'].forEach(function (storeForFullSync) {
      if (USE_STORAGE_BROADCAST_FOR_DB_SYNC) {
        notifyDbChangeViaStorageForServiceWorker(storeForFullSync, sourceIdForFullSync);
      } else {
        broadcastDbChangeForServiceWorker(storeForFullSync, senderTabIdForFullSync);
      }
    });
    sendResponseForServiceWorker({ ok: true });
    return true;
  }

  if (messageForServiceWorker.action === "abchatGetTabPageContent") {
    getTabPageContentForServiceWorker(
      messageForServiceWorker.tabId
    )
      .then(function (resultForServiceWorker) {
        if (!resultForServiceWorker || !resultForServiceWorker.ok) {
          sendResponseForServiceWorker({
            ok: false,
            error: resultForServiceWorker && resultForServiceWorker.error
              ? resultForServiceWorker.error
              : "Could not read tab content."
          });
          return;
        }
        sendResponseForServiceWorker({
          ok: true,
          content: String(resultForServiceWorker.content || "")
        });
      })
      .catch(function (errorForServiceWorker) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForServiceWorker && errorForServiceWorker.message
            ? errorForServiceWorker.message
            : "Could not read tab content."
        });
      });
    return true;
  }

  // ---- Cross-tab actions: switch / create / close (offscreen-hosted runs) ----
  // These own every chrome.tabs.* mutation (offscreen documents cannot call chrome.tabs) and
  // the close_tab authorization boundary. The offscreen loop performs the matching run-state
  // rebind + CDP-lease move after these succeed.
  if (messageForServiceWorker.action === "abchatSwitchTab") {
    const chatIdForSwitch = Number(messageForServiceWorker.chatId);
    const tabIdForSwitch = Number(messageForServiceWorker.tabId);
    (async function () {
      if (!Number.isFinite(tabIdForSwitch)) {
        sendResponseForServiceWorker({ ok: false, error: "A valid tab_id is required." });
        return;
      }
      const tabForSwitch = await getTabByIdForServiceWorker(tabIdForSwitch);
      if (!tabForSwitch) {
        sendResponseForServiceWorker({ ok: false, error: "Tab " + tabIdForSwitch + " could not be found. It may have been closed; call list_tabs again to get current tab ids." });
        return;
      }
      if (!tabMessagingForServiceWorker.isSupportedUrl(tabForSwitch.url || "")) {
        sendResponseForServiceWorker({ ok: false, error: "Tab " + tabIdForSwitch + " is a browser page the extension cannot act on (" + (tabForSwitch.url || "") + "). Switch to a normal web page instead." });
        return;
      }
      // The tab page tools act on until this call, named in the result so the model knows where it
      // came from and can switch back. Read before the target map is moved below.
      const fromTabIdForSwitch = runTabIdForServiceWorker(messageForServiceWorker.fromTabId, offscreenRunTargetTabsForServiceWorker, chatIdForSwitch);
      const previousTabForSwitch = (fromTabIdForSwitch != null && fromTabIdForSwitch !== tabIdForSwitch)
        ? await describeTabForServiceWorker(fromTabIdForSwitch)
        : null;
      // Force the panel open before activating the tab, so the activation's own visibility
      // enforcement (onActivated) opens it on the target rather than racing the content-side
      // force-open and possibly hiding it when the user had the panel closed.
      if (Number.isFinite(chatIdForSwitch)) desiredPanelOpenForServiceWorker = true;
      chrome.tabs.update(tabIdForSwitch, { active: true }, function () {
        if (chrome.runtime.lastError) {
          sendResponseForServiceWorker({ ok: false, error: "Could not switch to tab " + tabIdForSwitch + ": " + (chrome.runtime.lastError.message || "unknown error") });
          return;
        }
        if (typeof tabForSwitch.windowId === "number") {
          try { chrome.windows.update(tabForSwitch.windowId, { focused: true }, function () { void chrome.runtime.lastError; }); } catch (eWinForSwitch) { /* ignore */ }
        }
        if (Number.isFinite(chatIdForSwitch)) {
          offscreenRunTargetTabsForServiceWorker.set(chatIdForSwitch, tabIdForSwitch);
          followRunInTabForServiceWorker(tabIdForSwitch, chatIdForSwitch).then(function (followResForSwitch) {
            sendResponseForServiceWorker({
              ok: true,
              tab: { id: tabIdForSwitch, title: String(tabForSwitch.title || ""), url: String(tabForSwitch.url || "") },
              previous_tab: previousTabForSwitch,
              panel_showing_chat: !!(followResForSwitch && followResForSwitch.showing)
            });
          });
          return;
        }
        sendResponseForServiceWorker({
          ok: true,
          tab: { id: tabIdForSwitch, title: String(tabForSwitch.title || ""), url: String(tabForSwitch.url || "") },
          previous_tab: previousTabForSwitch
        });
      });
    })();
    return true;
  }

  if (messageForServiceWorker.action === "abchatCreateTab") {
    const chatIdForCreate = Number(messageForServiceWorker.chatId);
    const rawUrlForCreate = typeof messageForServiceWorker.url === "string" ? messageForServiceWorker.url.trim() : "";
    const activeForCreate = messageForServiceWorker.active !== false;
    const createOptionsForCreate = { active: activeForCreate };
    if (rawUrlForCreate) createOptionsForCreate.url = rawUrlForCreate;
    // The tab page tools act on until this call: the tab left behind when the new one becomes the
    // target, or the unchanged target when it opens in the background. Read before the map moves.
    const fromTabIdForCreate = runTabIdForServiceWorker(messageForServiceWorker.fromTabId, offscreenRunTargetTabsForServiceWorker, chatIdForCreate);
    // Force the panel open ahead of the new active tab's activation enforcement (see switch_tab).
    if (activeForCreate && Number.isFinite(chatIdForCreate)) desiredPanelOpenForServiceWorker = true;
    chrome.tabs.create(createOptionsForCreate, function (createdTabForCreate) {
      if (chrome.runtime.lastError || !createdTabForCreate || typeof createdTabForCreate.id !== "number") {
        sendResponseForServiceWorker({ ok: false, error: "Could not create the tab" + (rawUrlForCreate ? " for " + rawUrlForCreate : "") + ": " + ((chrome.runtime.lastError && chrome.runtime.lastError.message) || "unknown error") + (rawUrlForCreate ? ". If you passed a url, make sure it includes the scheme (e.g. https://)." : "") });
        return;
      }
      const newTabIdForCreate = createdTabForCreate.id;
      (async function () {
        let panelShowingForCreate = false;
        if (Number.isFinite(chatIdForCreate)) {
          await addAgentCreatedTabForServiceWorker(chatIdForCreate, newTabIdForCreate);
          if (activeForCreate) {
            offscreenRunTargetTabsForServiceWorker.set(chatIdForCreate, newTabIdForCreate);
          }
        }
        if (activeForCreate && typeof createdTabForCreate.windowId === "number") {
          try { chrome.windows.update(createdTabForCreate.windowId, { focused: true }, function () { void chrome.runtime.lastError; }); } catch (eWinForCreate) { /* ignore */ }
        }
        if (activeForCreate && Number.isFinite(chatIdForCreate)) {
          const followResForCreate = await followRunInTabForServiceWorker(newTabIdForCreate, chatIdForCreate);
          panelShowingForCreate = !!(followResForCreate && followResForCreate.showing);
        }
        sendResponseForServiceWorker({
          ok: true,
          active: activeForCreate,
          panel_showing_chat: panelShowingForCreate,
          tab: { id: newTabIdForCreate, title: String(createdTabForCreate.title || ""), url: String(createdTabForCreate.url || rawUrlForCreate || "") },
          from_tab: await describeTabForServiceWorker(fromTabIdForCreate)
        });
      })();
    });
    return true;
  }

  if (messageForServiceWorker.action === "abchatCloseTab") {
    const chatIdForClose = Number(messageForServiceWorker.chatId);
    const tabIdForClose = Number(messageForServiceWorker.tabId);
    (async function () {
      if (!Number.isFinite(tabIdForClose)) {
        sendResponseForServiceWorker({ ok: false, error: "A valid tab_id is required." });
        return;
      }
      if (!Number.isFinite(chatIdForClose)) {
        sendResponseForServiceWorker({ ok: false, error: "This run has no chat context, so close_tab is unavailable." });
        return;
      }
      const createdTabsForClose = await getAgentCreatedTabsForServiceWorker(chatIdForClose);
      if (createdTabsForClose.indexOf(tabIdForClose) === -1) {
        sendResponseForServiceWorker({ ok: false, error: "Tab " + tabIdForClose + " was not created by you in this chat, so it cannot be closed. You can only close tabs you opened with create_tab." });
        return;
      }
      // The loop's target and start tab decide whether the closed tab was the one page tools act
      // on, so this agrees with the rebind the loop makes after the result.
      const fromTabIdForClose = runTabIdForServiceWorker(messageForServiceWorker.fromTabId, offscreenRunTargetTabsForServiceWorker, chatIdForClose);
      const startTabIdForClose = runTabIdForServiceWorker(messageForServiceWorker.startTabId, offscreenRunInitiatorTabsForServiceWorker, chatIdForClose);
      chrome.tabs.remove(tabIdForClose, function () {
        const removeErrForClose = chrome.runtime.lastError;
        // Drop it from the created-set whether or not remove reported an error (it may already
        // be gone). If it was the active target, revert the target to the run's initiator tab.
        removeAgentCreatedTabForServiceWorker(chatIdForClose, tabIdForClose);
        const wasCurrentForClose = fromTabIdForClose === tabIdForClose;
        let revertedTargetToForClose = null;
        let currentTabIdForClose = fromTabIdForClose;
        if (wasCurrentForClose) {
          // A run started from a tab an earlier run created can close its own start tab, and then
          // there is no tab to fall back to.
          if (startTabIdForClose != null && startTabIdForClose !== tabIdForClose) {
            revertedTargetToForClose = startTabIdForClose;
            currentTabIdForClose = startTabIdForClose;
          } else {
            currentTabIdForClose = null;
          }
        }
        if (currentTabIdForClose != null) {
          offscreenRunTargetTabsForServiceWorker.set(chatIdForClose, currentTabIdForClose);
        } else {
          offscreenRunTargetTabsForServiceWorker.delete(chatIdForClose);
        }
        if (removeErrForClose) {
          sendResponseForServiceWorker({ ok: false, error: "Could not close tab " + tabIdForClose + ": " + (removeErrForClose.message || "unknown error") });
          return;
        }
        describeTabForServiceWorker(currentTabIdForClose).then(function (currentTabForClose) {
          sendResponseForServiceWorker({
            ok: true,
            closed: tabIdForClose,
            was_current_tab: wasCurrentForClose,
            reverted_target_to: revertedTargetToForClose,
            current_tab: currentTabForClose
          });
        });
      });
    })();
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.captureVisibleTabScreenshot || "captureVisibleTabScreenshot")) {
    // captureVisibleTab takes whatever tab is in front in the window, not the tab that asked. An
    // agent run can act on a tab behind another one, and the capture would then be of a different
    // page, described or cut up as if it were this one.
    if (senderForServiceWorker && senderForServiceWorker.tab && senderForServiceWorker.tab.active === false) {
      sendResponseForServiceWorker({
        ok: false,
        code: "not-active",
        error: "This tab is not the one showing in its window, so its screen cannot be captured. Bring it to the front with switch_tab first."
      });
      return false;
    }
    captureVisibleTabForServiceWorker(
      senderForServiceWorker && senderForServiceWorker.tab
        ? senderForServiceWorker.tab.windowId
        : undefined,
      messageForServiceWorker.format === "jpeg" ? "jpeg" : "png"
    )
      .then(function (dataUrlForServiceWorker) {
        if (!dataUrlForServiceWorker) {
          sendResponseForServiceWorker({ ok: false, error: "Screenshot capture failed." });
          return;
        }
        var payloadForServiceWorker = String(dataUrlForServiceWorker).split(",")[1] || "";
        var paddingMatchForServiceWorker = payloadForServiceWorker.match(/=+$/);
        var paddingLengthForServiceWorker = paddingMatchForServiceWorker ? paddingMatchForServiceWorker[0].length : 0;
        var sizeForServiceWorker = Math.floor((payloadForServiceWorker.length * 3) / 4) - paddingLengthForServiceWorker;
        sendResponseForServiceWorker({
          ok: true,
          dataUrl: dataUrlForServiceWorker,
          size: sizeForServiceWorker > 0 ? sizeForServiceWorker : 0
        });
      })
      .catch(function (errorForServiceWorker) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForServiceWorker && errorForServiceWorker.message
            ? errorForServiceWorker.message
            : "Screenshot capture failed."
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.cdpAutomationStatus || "cdpAutomationStatus")) {
    if (typeof cdpAutomationForServiceWorker.isAutomationEnabled !== "function") {
      sendResponseForServiceWorker({ ok: false, enabled: false, error: "Automation module unavailable." });
      return false;
    }
    cdpAutomationForServiceWorker.isAutomationEnabled().then(function (enabledForCdpStatus) {
      sendResponseForServiceWorker({ ok: true, enabled: !!enabledForCdpStatus });
    });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.cdpAutomationEnable || "cdpAutomationEnable")) {
    if (typeof cdpAutomationForServiceWorker.openConsentWindow !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "Automation module unavailable." });
      return false;
    }
    cdpAutomationForServiceWorker.openConsentWindow().then(function (openedForCdpEnable) {
      sendResponseForServiceWorker({ ok: !!openedForCdpEnable });
    });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.cdpAutomationDisable || "cdpAutomationDisable")) {
    if (typeof cdpAutomationForServiceWorker.setAutomationEnabled !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "Automation module unavailable." });
      return false;
    }
    cdpAutomationForServiceWorker.setAutomationEnabled(false).then(function () {
      sendResponseForServiceWorker({ ok: true, enabled: false });
    });
    return true;
  }

  // Video and audio files: the attach window, the player, downloads and the model lists in
  // Settings (background/mediaStore.js).
  var mediaStoreForMessage = (globalThis.ABChatBackground || {}).mediaStore;
  if (mediaStoreForMessage && mediaStoreForMessage.handles(messageForServiceWorker.action)) {
    return mediaStoreForMessage.handleMessage(messageForServiceWorker, senderForServiceWorker, sendResponseForServiceWorker);
  }

  // page_download and a macro's Save images step (background/downloadSaver.js). The permission
  // check and the save come from the offscreen document only: a content script never starts a
  // download or opens the consent window through them.
  if (messageForServiceWorker.action === (actionsForServiceWorker.downloadsPermission || "downloadsPermission")) {
    var saverForPermission = backgroundNamespaceForServiceWorker.downloadSaver;
    if (!saverForPermission || (senderForServiceWorker && senderForServiceWorker.tab)) {
      sendResponseForServiceWorker({ ok: false, state: "unavailable" });
      return false;
    }
    saverForPermission.permissionState(messageForServiceWorker.ask === true).then(function (stateForPermission) {
      sendResponseForServiceWorker({ ok: true, state: stateForPermission });
    }, function () {
      sendResponseForServiceWorker({ ok: false, state: "unavailable" });
    });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.downloadsSave || "downloadsSave")) {
    var saverForSave = backgroundNamespaceForServiceWorker.downloadSaver;
    var filesForSave = Array.isArray(messageForServiceWorker.files) ? messageForServiceWorker.files : [];
    if (!saverForSave || (senderForServiceWorker && senderForServiceWorker.tab) || !filesForSave.length || !filesForSave.every(saverForSave.isSafeFile)) {
      sendResponseForServiceWorker({ ok: false, error: "The files could not be saved this way." });
      return false;
    }
    saverForSave.saveFiles(filesForSave).then(function (statesForSave) {
      sendResponseForServiceWorker(statesForSave ? { ok: true, states: statesForSave } : { ok: false, error: "The downloads permission is not held." });
    }, function (errForSave) {
      sendResponseForServiceWorker({ ok: false, error: (errForSave && errForSave.message) || "The files could not be saved." });
    });
    return true;
  }

  // The panel's Settings switch, and a saved macro with a Save images step. On and the macro open
  // the consent window (the macro only when the user has not answered); the answer reaches the
  // switch through abchatDownloadsAllowed. Off gives the permission back.
  if (messageForServiceWorker.action === (actionsForServiceWorker.downloadsSettingOn || "downloadsSettingOn")
    || messageForServiceWorker.action === (actionsForServiceWorker.downloadsAskForMacro || "downloadsAskForMacro")) {
    var saverForAsk = backgroundNamespaceForServiceWorker.downloadSaver;
    if (!saverForAsk) {
      sendResponseForServiceWorker({ ok: false, error: "Downloads are not available." });
      return false;
    }
    if (messageForServiceWorker.action === (actionsForServiceWorker.downloadsSettingOn || "downloadsSettingOn")) saverForAsk.askNow();
    else saverForAsk.permissionState(true);
    sendResponseForServiceWorker({ ok: true });
    return false;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.downloadsSettingOff || "downloadsSettingOff")) {
    var saverForOff = backgroundNamespaceForServiceWorker.downloadSaver;
    if (!saverForOff) {
      sendResponseForServiceWorker({ ok: false, error: "Downloads are not available." });
      return false;
    }
    saverForOff.turnOff().then(function () { sendResponseForServiceWorker({ ok: true }); });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.cdpAutomation || "cdpAutomation")) {
    var cdpOpForServiceWorker = messageForServiceWorker.op;
    var cdpTabIdForServiceWorker = typeof messageForServiceWorker.tabId === "number"
      ? messageForServiceWorker.tabId
      : (senderForServiceWorker && senderForServiceWorker.tab && typeof senderForServiceWorker.tab.id === "number"
        ? senderForServiceWorker.tab.id
        : null);
    var cdpParamsForServiceWorker = messageForServiceWorker.params || {};
    var cdpFromChildFrameForServiceWorker = !!(senderForServiceWorker && senderForServiceWorker.tab
      && typeof senderForServiceWorker.frameId === "number" && senderForServiceWorker.frameId > 0);
    if (typeof cdpAutomationForServiceWorker.acquireLease !== "function") {
      sendResponseForServiceWorker({ ok: false, error: { code: "module-unavailable", message: "Automation module unavailable." } });
      return false;
    }
    if (cdpTabIdForServiceWorker === null) {
      sendResponseForServiceWorker({ ok: false, error: { code: "no-tab", message: "No target tab id." } });
      return false;
    }
    switch (cdpOpForServiceWorker) {
      case "acquire":
        cdpAutomationForServiceWorker.acquireLease(cdpTabIdForServiceWorker).then(function (resForCdpAcquire) {
          sendResponseForServiceWorker(resForCdpAcquire);
        });
        return true;
      case "release":
        cdpAutomationForServiceWorker.releaseLease(cdpTabIdForServiceWorker, cdpParamsForServiceWorker.immediate === true);
        sendResponseForServiceWorker({ ok: true });
        return false;
      case "detach":
        cdpAutomationForServiceWorker.forceDetach(cdpTabIdForServiceWorker).then(function () {
          sendResponseForServiceWorker({ ok: true });
        });
        return true;
      case "state":
        sendResponseForServiceWorker({ ok: true, session: cdpAutomationForServiceWorker.getSessionState(cdpTabIdForServiceWorker) });
        return false;
      case "act":
        // From an iframe's copy of the page tools, a point is in the frame's window and must be
        // moved into the top window before CDP dispatches it. Resolving a backend node id belongs
        // to the top document's tools.
        if (cdpFromChildFrameForServiceWorker) {
          if (String(cdpParamsForServiceWorker.action || "").toLowerCase() === "resolve_target") {
            sendResponseForServiceWorker({ ok: false, error: { code: "frame-unsupported", message: "This trusted action is not available inside an embedded frame." } });
            return false;
          }
          placeFrameInputForServiceWorker(cdpTabIdForServiceWorker, senderForServiceWorker.frameId, cdpParamsForServiceWorker).then(function (placedForCdpAct) {
            if (!placedForCdpAct.ok) {
              sendResponseForServiceWorker({ ok: false, error: placedForCdpAct.error });
              return;
            }
            return cdpAutomationForServiceWorker.performAction(cdpTabIdForServiceWorker, placedForCdpAct.params).then(function (resForFrameCdpAct) {
              sendResponseForServiceWorker(unplaceFrameInputReplyForServiceWorker(resForFrameCdpAct, placedForCdpAct.offset));
            });
          }).catch(function (errForFrameCdpAct) {
            sendResponseForServiceWorker({ ok: false, error: { code: "frame-input-failed", message: (errForFrameCdpAct && errForFrameCdpAct.message) || "Trusted input into the embedded frame failed." } });
          });
          return true;
        }
        cdpAutomationForServiceWorker.performAction(cdpTabIdForServiceWorker, cdpParamsForServiceWorker).then(function (resForCdpAct) {
          sendResponseForServiceWorker(resForCdpAct);
        });
        return true;
      case "command":
        if (cdpFromChildFrameForServiceWorker) {
          sendResponseForServiceWorker({ ok: false, error: { code: "frame-unsupported", message: "Raw debugger commands are not available from an embedded frame." } });
          return false;
        }
        cdpAutomationForServiceWorker.sendCommand(cdpTabIdForServiceWorker, cdpParamsForServiceWorker.method, cdpParamsForServiceWorker.params)
          .then(function (resForCdpCommand) {
            sendResponseForServiceWorker({ ok: true, result: resForCdpCommand });
          })
          .catch(function (errForCdpCommand) {
            sendResponseForServiceWorker({
              ok: false,
              error: {
                code: (errForCdpCommand && errForCdpCommand.code) || "command-failed",
                message: (errForCdpCommand && errForCdpCommand.message) || "Command failed."
              }
            });
          });
        return true;
      default:
        sendResponseForServiceWorker({ ok: false, error: { code: "unknown-op", message: "Unknown cdp op: " + String(cdpOpForServiceWorker) } });
        return false;
    }
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.parseUploadedFile || "parseUploadedFile")) {
    var fileSizeForServiceWorker = Number(messageForServiceWorker.size || 0);
    if (fileSizeForServiceWorker > 50 * 1024 * 1024) {
      sendResponseForServiceWorker({
        ok: false,
        error: "File is too large. Max size is 50MB."
      });
      return false;
    }
    // The bytes come as a transfer the panel finished just before this message. A panel copy from
    // before transfers existed still sends an array of numbers, which is read as it was.
    var uploadBase64ForServiceWorker = "";
    var parseBufferForServiceWorker = null;
    if (messageForServiceWorker.bufferTransferId) {
      var takenForServiceWorker = byteReceiverForServiceWorker
        ? byteReceiverForServiceWorker.take(messageForServiceWorker.bufferTransferId)
        : null;
      if (takenForServiceWorker === null) {
        sendResponseForServiceWorker({ ok: false, error: "The file did not arrive whole. Try attaching it again." });
        return false;
      }
      uploadBase64ForServiceWorker = takenForServiceWorker;
      parseBufferForServiceWorker = byteTransferForServiceWorker.bytesFromBase64(takenForServiceWorker).buffer;
    } else if (Array.isArray(messageForServiceWorker.buffer)) {
      parseBufferForServiceWorker = new Uint8Array(messageForServiceWorker.buffer).buffer;
    }
    if (!parseBufferForServiceWorker) {
      sendResponseForServiceWorker({ ok: false, error: "Missing file buffer." });
      return false;
    }
    if (!fileParsingForServiceWorker || typeof fileParsingForServiceWorker.parseFileBuffer !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "File parser is unavailable." });
      return false;
    }
    // Attached PDFs take the page-aware path so a scan is transcribed rather than arriving empty.
    // Every other format, and PDFs fetched by web_fetch, stay on the plain parse.
    var isPdfUploadForServiceWorker = String(messageForServiceWorker.mimeType || "").toLowerCase() === "application/pdf"
      || /\.pdf$/i.test(String(messageForServiceWorker.fileName || ""));
    var canTranscribePdfForServiceWorker = isPdfUploadForServiceWorker
      && typeof fileParsingForServiceWorker.parsePdfPages === "function"
      && typeof fileParsingForServiceWorker.joinPdfPages === "function"
      && typeof fileParsingForServiceWorker.normalizeParsedText === "function";
    var senderTabIdForServiceWorker = senderForServiceWorker
      && senderForServiceWorker.tab
      && typeof senderForServiceWorker.tab.id === "number"
      ? senderForServiceWorker.tab.id
      : null;
    // The panel states the row it would write rather than this end re-deriving it, so the lookup
    // and the eventual insert cannot disagree about what identifies the file.
    var blobCriteriaForServiceWorker = {
      name: String(messageForServiceWorker.blobName || ""),
      mimeType: String(messageForServiceWorker.blobMimeType || ""),
      kind: String(messageForServiceWorker.blobKind || "file"),
      withBytes: messageForServiceWorker.blobKeepsBytes === true
    };

    (async function () {
      // Attaching a file that is already stored costs nothing: no parse, and for a scan no
      // transcription bill. Bytes decide, so a hit is the same document by definition.
      var contentHashForUpload = await computeContentHashForServiceWorker(parseBufferForServiceWorker);
      if (contentHashForUpload) {
        var reusableForUpload = await findReusableAttachmentBlobForServiceWorker(
          contentHashForUpload,
          blobCriteriaForServiceWorker
        );
        if (reusableForUpload && Number(reusableForUpload.id)) {
          return { reuse: reusableForUpload };
        }
      }

      // A PDF that needs transcription is answered by a job, not on this channel: transcription
      // runs for as long as the pages and the network take, and this worker cannot be relied on
      // to still be here at the end of it. The panel gets a job id now and the parsed text later.
      if (canTranscribePdfForServiceWorker && senderTabIdForServiceWorker !== null) {
        var pagesForUploadOcr = await fileParsingForServiceWorker.parsePdfPages(parseBufferForServiceWorker);
        var needsOcrForUpload = pagesForUploadOcr.some(isEmptyPdfPageForServiceWorker);
        var apiKeyForUpload = needsOcrForUpload ? await getStoredApiKeyForServiceWorker() : "";
        if (!needsOcrForUpload || !apiKeyForUpload) {
          // Nothing to transcribe, or nothing to transcribe with. Finish on this channel.
          return {
            result: finalizePdfOcrResultForServiceWorker(
              { pages: pagesForUploadOcr, wholeDocumentText: "", notice: "", blankPages: [] },
              { hadApiKey: Boolean(apiKeyForUpload), maxChars: undefined }
            ),
            contentHash: contentHashForUpload
          };
        }
        var jobIdForUpload = newPdfOcrJobIdForServiceWorker();
        startPdfOcrJobForServiceWorker({
          jobId: jobIdForUpload,
          tabId: senderTabIdForServiceWorker,
          fileName: messageForServiceWorker.fileName || "document.pdf",
          pdfBase64: uploadBase64ForServiceWorker || arrayBufferToBase64ForServiceWorker(parseBufferForServiceWorker),
          pages: pagesForUploadOcr,
          apiKey: apiKeyForUpload,
          contentHash: contentHashForUpload
        });
        return { deferred: true, jobId: jobIdForUpload, pageCount: pagesForUploadOcr.length };
      }

      var parseResultForServiceWorker = canTranscribePdfForServiceWorker
        ? await parsePdfWithPageTranscriptionForServiceWorker(parseBufferForServiceWorker)
        : await fileParsingForServiceWorker.parseFileBuffer(
          messageForServiceWorker.fileName || "",
          messageForServiceWorker.mimeType || "",
          parseBufferForServiceWorker
        );
      return { result: parseResultForServiceWorker, contentHash: contentHashForUpload };
    })()
      .then(function (outcomeForUpload) {
        if (outcomeForUpload && outcomeForUpload.reuse) {
          var rowForUpload = outcomeForUpload.reuse;
          var rowHasBytesForUpload = typeof rowForUpload.dataUrl === "string" && rowForUpload.dataUrl.indexOf("data:") === 0;
          if (blobCriteriaForServiceWorker.withBytes && !rowHasBytesForUpload) {
            // The stored copy is this file's text from before its format kept the file itself.
            // Its text comes back as a fresh parse would, so the panel writes a new row with the
            // bytes, and a scanned PDF is not transcribed and paid for a second time.
            sendResponseForServiceWorker(buildParseResponseForServiceWorker(
              { text: String(rowForUpload.textContent || ""), truncated: Boolean(rowForUpload.truncated), truncationNote: String(rowForUpload.truncationNote || "") },
              String(rowForUpload.contentHash || ""),
              messageForServiceWorker.mimeType
            ));
            return;
          }
          // The panel references the stored row instead of writing a second copy, so the text
          // itself does not have to travel back at all.
          sendResponseForServiceWorker({
            ok: true,
            reused: true,
            reusedBlobId: Number(rowForUpload.id),
            truncated: Boolean(rowForUpload.truncated),
            truncationNote: String(rowForUpload.truncationNote || ""),
            inlineTruncated: Boolean(rowForUpload.inlineTruncated),
            inlineNote: String(rowForUpload.inlineNote || ""),
            format: "",
            mimeType: String(messageForServiceWorker.mimeType || "")
          });
          return;
        }
        if (outcomeForUpload && outcomeForUpload.deferred) {
          sendResponseForServiceWorker({
            ok: true,
            deferred: true,
            jobId: outcomeForUpload.jobId,
            pageCount: outcomeForUpload.pageCount,
            mimeType: String(messageForServiceWorker.mimeType || "")
          });
          return;
        }
        sendResponseForServiceWorker(buildParseResponseForServiceWorker(
          outcomeForUpload.result,
          outcomeForUpload.contentHash,
          messageForServiceWorker.mimeType
        ));
      })
      .catch(function (errorForServiceWorker) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForServiceWorker && errorForServiceWorker.message
            ? errorForServiceWorker.message
            : "File parsing failed."
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.parseAttachmentStructure || "parseAttachmentStructure")) {
    var refIdForStructure = Number(messageForServiceWorker.refId);
    if (!Number.isFinite(refIdForStructure)) {
      sendResponseForServiceWorker({ ok: false, error: "Invalid attachment id." });
      return false;
    }
    var repoForStructure = globalThis.ABChatShared && globalThis.ABChatShared.panelDataRepo;
    if (!repoForStructure || typeof repoForStructure.getAttachmentBlob !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "Attachment storage is unavailable." });
      return false;
    }
    if (!fileParsingForServiceWorker || typeof fileParsingForServiceWorker.parseDocxStructure !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "DOCX structure parser is unavailable." });
      return false;
    }
    Promise.resolve(repoForStructure.getAttachmentBlob(refIdForStructure))
      .then(function (blobForStructure) {
        if (!blobForStructure) {
          throw new Error("Attachment " + refIdForStructure + " was not found.");
        }
        var mimeForStructure = String(blobForStructure.mimeType || "").toLowerCase();
        var nameForStructure = String(blobForStructure.name || "");
        var isDocxForStructure = mimeForStructure === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          || /\.docx$/i.test(nameForStructure);
        if (!isDocxForStructure) {
          throw new Error("Structural reading is only available for DOCX attachments.");
        }
        var dataUrlForStructure = String(blobForStructure.dataUrl || "");
        if (dataUrlForStructure.indexOf("data:") !== 0) {
          throw new Error("This document was attached before structural reading was available. Ask the user to re-attach the file.");
        }
        var bytesForStructure = dataUrlToUint8ForServiceWorker(dataUrlForStructure);
        return fileParsingForServiceWorker.parseDocxStructure(bytesForStructure.buffer, refIdForStructure).then(function (structureResultForServiceWorker) {
          sendResponseForServiceWorker({
            ok: true,
            html: structureResultForServiceWorker && structureResultForServiceWorker.html ? structureResultForServiceWorker.html : "",
            truncated: Boolean(structureResultForServiceWorker && structureResultForServiceWorker.truncated),
            headersFooters: structureResultForServiceWorker && Array.isArray(structureResultForServiceWorker.headersFooters)
              ? structureResultForServiceWorker.headersFooters
              : [],
            name: nameForStructure
          });
        });
      })
      .catch(function (errorForStructure) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForStructure && errorForStructure.message
            ? errorForStructure.message
            : "DOCX structure parsing failed."
        });
      });
    return true;
  }

  // edit_document runs here because the attachment's bytes are here: the source file is read
  // from storage, edited in place by agent/docxEdit.js, and only the new file goes back.
  if (messageForServiceWorker.action === (actionsForServiceWorker.printDocumentPdf || "printDocumentPdf")) {
    var printerForServiceWorker = backgroundNamespaceForServiceWorker.documentPrinter;
    // Only the agent loop (an extension page) prints. A content script has no reason to.
    if (senderForServiceWorker && senderForServiceWorker.tab) {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: "Only the extension's own pages can print documents." });
      return false;
    }
    if (!printerForServiceWorker || typeof printerForServiceWorker.printPdf !== "function") {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: "The PDF printer is unavailable." });
      return false;
    }
    var printRequestForServiceWorker;
    try {
      printRequestForServiceWorker = unpackRequestForServiceWorker(messageForServiceWorker);
    } catch (errForPrintRequest) {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: errForPrintRequest.message });
      return false;
    }
    acquireServiceWorkerKeepAliveForServiceWorker();
    printerForServiceWorker.printPdf({
      html: printRequestForServiceWorker.html,
      title: printRequestForServiceWorker.title,
      fonts: printRequestForServiceWorker.fonts,
      templates: printRequestForServiceWorker.templates,
      noPrompt: printRequestForServiceWorker.noPrompt === true
    }).then(function (printedForServiceWorker) {
      return packAnswerForOffscreenForServiceWorker(senderForServiceWorker, printedForServiceWorker, ["base64"]);
    }).then(function (printedForServiceWorker) {
      releaseServiceWorkerKeepAliveForServiceWorker();
      sendResponseForServiceWorker(printedForServiceWorker);
    }, function (errorForPrint) {
      releaseServiceWorkerKeepAliveForServiceWorker();
      sendResponseForServiceWorker({ ok: false, code: "failed", error: errorForPrint && errorForPrint.message ? errorForPrint.message : "Printing failed." });
    });
    return true;
  }

  // view_file loads an HTML page made in this chat in a blank tab and draws it (documentPrinter).
  if (messageForServiceWorker.action === (actionsForServiceWorker.snapshotHtmlPage || "snapshotHtmlPage")) {
    var snapshotPrinterForServiceWorker = backgroundNamespaceForServiceWorker.documentPrinter;
    // Only the agent loop (an extension page) loads a page for a look. A content script has no
    // reason to, and a page could reach one.
    if (senderForServiceWorker && senderForServiceWorker.tab) {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: "Only the extension's own pages can load a page for a look." });
      return false;
    }
    if (!snapshotPrinterForServiceWorker || typeof snapshotPrinterForServiceWorker.snapshotHtml !== "function") {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: "The page loader is unavailable." });
      return false;
    }
    var snapshotRequestForServiceWorker;
    try {
      snapshotRequestForServiceWorker = unpackRequestForServiceWorker(messageForServiceWorker);
    } catch (errForSnapshotRequest) {
      sendResponseForServiceWorker({ ok: false, code: "failed", error: errForSnapshotRequest.message });
      return false;
    }
    acquireServiceWorkerKeepAliveForServiceWorker();
    snapshotPrinterForServiceWorker.snapshotHtml({
      html: snapshotRequestForServiceWorker.html,
      desktop: snapshotRequestForServiceWorker.desktop,
      phone: snapshotRequestForServiceWorker.phone,
      pictures: snapshotRequestForServiceWorker.pictures !== false
    }).then(function (snappedForServiceWorker) {
      releaseServiceWorkerKeepAliveForServiceWorker();
      sendResponseForServiceWorker(snappedForServiceWorker);
    }, function (errorForSnapshot) {
      releaseServiceWorkerKeepAliveForServiceWorker();
      sendResponseForServiceWorker({ ok: false, code: "failed", error: errorForSnapshot && errorForSnapshot.message ? errorForSnapshot.message : "The page could not be loaded." });
    });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.editDocx || "editDocx")) {
    var refIdForEdit = Number(messageForServiceWorker.refId);
    if (!Number.isFinite(refIdForEdit) || refIdForEdit <= 0) {
      sendResponseForServiceWorker({ ok: false, error: "Invalid attachment id." });
      return false;
    }
    var repoForEdit = globalThis.ABChatShared && globalThis.ABChatShared.panelDataRepo;
    var docxEditForServiceWorker = (globalThis.ABChatAgent || {}).docxEdit;
    if (!repoForEdit || typeof repoForEdit.getAttachmentBlob !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "Attachment storage is unavailable." });
      return false;
    }
    if (!docxEditForServiceWorker || typeof docxEditForServiceWorker.applyEditsToDocx !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "The DOCX editor is unavailable." });
      return false;
    }
    Promise.resolve(repoForEdit.getAttachmentBlob(refIdForEdit))
      .then(function (blobForEdit) {
        if (!blobForEdit) {
          throw new Error("Attachment " + refIdForEdit + " was not found.");
        }
        var mimeForEdit = String(blobForEdit.mimeType || "").toLowerCase();
        var nameForEdit = String(blobForEdit.name || "");
        if (mimeForEdit !== docxEditForServiceWorker.MIME_TYPE && !/\.docx$/i.test(nameForEdit)) {
          throw new Error("edit_document only works on DOCX files.");
        }
        var dataUrlForEdit = String(blobForEdit.dataUrl || "");
        if (dataUrlForEdit.indexOf("data:") !== 0) {
          throw new Error("This document was attached before editing was available. Ask the user to re-attach the file.");
        }
        if (!globalThis.JSZip) importScripts(chrome.runtime.getURL("lib/jszip.min.js"));
        var bytesForEdit = dataUrlToUint8ForServiceWorker(dataUrlForEdit);
        return docxEditForServiceWorker.applyEditsToDocx(bytesForEdit.buffer, messageForServiceWorker.edits, {
          trackChanges: Boolean(messageForServiceWorker.trackChanges),
          author: messageForServiceWorker.author
        }).then(function (outcomeForEdit) {
          if (!outcomeForEdit || !outcomeForEdit.ok) {
            sendResponseForServiceWorker({
              ok: false,
              error: (outcomeForEdit && outcomeForEdit.error) || "The edits could not be applied."
            });
            return;
          }
          return packAnswerForOffscreenForServiceWorker(senderForServiceWorker, {
            ok: true,
            name: nameForEdit,
            mimeType: outcomeForEdit.mimeType,
            dataUrl: "data:" + outcomeForEdit.mimeType + ";base64," + outcomeForEdit.base64,
            size: outcomeForEdit.size,
            summary: outcomeForEdit.summary
          }, ["dataUrl"]).then(sendResponseForServiceWorker);
        });
      })
      .catch(function (errorForEdit) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForEdit && errorForEdit.message ? errorForEdit.message : "Editing the document failed."
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === (actionsForServiceWorker.extractDocxImages || "extractDocxImages")) {
    var refIdForImages = Number(messageForServiceWorker.refId);
    if (!Number.isFinite(refIdForImages)) {
      sendResponseForServiceWorker({ ok: false, error: "Invalid attachment id." });
      return false;
    }
    var repoForImages = globalThis.ABChatShared && globalThis.ABChatShared.panelDataRepo;
    if (!repoForImages || typeof repoForImages.getAttachmentBlob !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "Attachment storage is unavailable." });
      return false;
    }
    if (!fileParsingForServiceWorker || typeof fileParsingForServiceWorker.extractDocxImages !== "function") {
      sendResponseForServiceWorker({ ok: false, error: "DOCX image extractor is unavailable." });
      return false;
    }
    Promise.resolve(repoForImages.getAttachmentBlob(refIdForImages))
      .then(function (blobForImages) {
        if (!blobForImages) {
          throw new Error("Attachment " + refIdForImages + " was not found.");
        }
        var mimeForImages = String(blobForImages.mimeType || "").toLowerCase();
        var nameForImages = String(blobForImages.name || "");
        var isDocxForImages = mimeForImages === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          || /\.docx$/i.test(nameForImages);
        if (!isDocxForImages) {
          throw new Error("Image extraction is only available for DOCX attachments.");
        }
        var dataUrlForImages = String(blobForImages.dataUrl || "");
        if (dataUrlForImages.indexOf("data:") !== 0) {
          throw new Error("This document was attached before structural reading was available. Ask the user to re-attach the file.");
        }
        var bytesForImages = dataUrlToUint8ForServiceWorker(dataUrlForImages);
        return fileParsingForServiceWorker.extractDocxImages(bytesForImages.buffer).then(function (imagesForServiceWorker) {
          return packAnswerForOffscreenForServiceWorker(senderForServiceWorker, {
            ok: true,
            images: Array.isArray(imagesForServiceWorker) ? imagesForServiceWorker : []
          }, ["images"]);
        }).then(sendResponseForServiceWorker);
      })
      .catch(function (errorForImages) {
        sendResponseForServiceWorker({
          ok: false,
          error: errorForImages && errorForImages.message
            ? errorForImages.message
            : "DOCX image extraction failed."
        });
      });
    return true;
  }

  if (messageForServiceWorker.action === 'dbOp') {
    const fnNameForDbOp = typeof messageForServiceWorker.fn === 'string' ? messageForServiceWorker.fn : '';
    const senderTabIdForDbOp = senderForServiceWorker && senderForServiceWorker.tab &&
      typeof senderForServiceWorker.tab.id === 'number' ? senderForServiceWorker.tab.id : null;
    const sourceIdForDbOp = typeof messageForServiceWorker.sourceId === 'string'
      ? messageForServiceWorker.sourceId
      : '';
    const argsForDbOp = Array.isArray(messageForServiceWorker.args) ? messageForServiceWorker.args : [];
    dbHandlerForServiceWorker.handleDbOp(messageForServiceWorker, function (responseForDbOp) {
      sendResponseForServiceWorker(responseForDbOp);
      if (responseForDbOp && responseForDbOp.ok && fnNameForDbOp) {
        const storeForDbOp = dbOpMutationStoreMapForServiceWorker[fnNameForDbOp];
        if (storeForDbOp) {
          let opsForDbOp = null;
          const extractorForDbOp = dbOpRecordExtractorForServiceWorker[fnNameForDbOp];
          if (extractorForDbOp) {
            try {
              opsForDbOp = extractorForDbOp(responseForDbOp.result, argsForDbOp);
            } catch (errForDbOpExtract) {
              // Defensive: any extractor bug → force a full refresh on receivers
              // rather than dropping the signal entirely.
              opsForDbOp = [{ op: 'bulk' }];
            }
          }
          if (USE_STORAGE_BROADCAST_FOR_DB_SYNC) {
            notifyDbChangeViaStorageForServiceWorker(storeForDbOp, sourceIdForDbOp, opsForDbOp);
          } else {
            broadcastDbChangeForServiceWorker(storeForDbOp, senderTabIdForDbOp);
          }
        }
      }
    });
    return true;
  }

  if (messageForServiceWorker.action === 'apiLogOp') {
    dbHandlerForServiceWorker.handleApiLogOp(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (messageForServiceWorker.action === 'pageActionLogOp') {
    dbHandlerForServiceWorker.handlePageActionLogOp(messageForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  // Site notes (background/siteNotesImpl.js): the agent loop records and reads them, the panel's
  // settings view lists and deletes them. The store refuses a write from a sender with a tab.
  if (messageForServiceWorker.action === 'siteNotesOp') {
    const siteNotesStoreForServiceWorker = (globalThis.ABChatBackground || {}).siteNotesStore;
    if (!siteNotesStoreForServiceWorker) {
      sendResponseForServiceWorker({ ok: false, error: 'Site notes are not available.' });
      return false;
    }
    siteNotesStoreForServiceWorker.handleOp(messageForServiceWorker, senderForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  // Kept screenshots (background/debugScreenshotsImpl.js): the agent loop adds them while the
  // setting is on, the panel's API log viewer and settings view list, read and delete them. The
  // store refuses an add from a sender with a tab.
  if (messageForServiceWorker.action === 'debugScreenshotsOp') {
    const debugScreenshotsStoreForServiceWorker = (globalThis.ABChatBackground || {}).debugScreenshotsStore;
    if (!debugScreenshotsStoreForServiceWorker) {
      sendResponseForServiceWorker({ ok: false, error: 'Kept screenshots are not available.' });
      return false;
    }
    debugScreenshotsStoreForServiceWorker.handleOp(messageForServiceWorker, senderForServiceWorker, sendResponseForServiceWorker);
    return true;
  }

  if (!messageForServiceWorker.type) {
    return false;
  }

  const requestIdForServiceWorker =
    typeof messageForServiceWorker.requestId === "string" ? messageForServiceWorker.requestId : "";
  const hasRequestIdForServiceWorker = Boolean(requestIdForServiceWorker);
  const requestKeyForServiceWorker = hasRequestIdForServiceWorker
    ? buildRuntimeRequestKeyForServiceWorker(requestIdForServiceWorker, senderForServiceWorker)
    : "";

  if (hasRequestIdForServiceWorker) {
    pruneRuntimeRequestCachesForServiceWorker();
    const cachedEntryForServiceWorker = runtimeRequestResponseCacheForServiceWorker.get(requestKeyForServiceWorker);
    if (cachedEntryForServiceWorker && cachedEntryForServiceWorker.response) {
      sendResponseForServiceWorker(cachedEntryForServiceWorker.response);
      return true;
    }
    const inflightEntryForServiceWorker = runtimeRequestInflightForServiceWorker.get(requestKeyForServiceWorker);
    if (inflightEntryForServiceWorker && Array.isArray(inflightEntryForServiceWorker.listeners)) {
      inflightEntryForServiceWorker.listeners.push(sendResponseForServiceWorker);
      return true;
    }
    runtimeRequestInflightForServiceWorker.set(requestKeyForServiceWorker, {
      createdAtMs: Date.now(),
      listeners: [sendResponseForServiceWorker]
    });
  }

  function resolveRuntimeRequestForServiceWorker(responseForServiceWorker) {
    if (!hasRequestIdForServiceWorker) {
      sendResponseForServiceWorker(responseForServiceWorker);
      return;
    }

    const inflightEntryForServiceWorker = runtimeRequestInflightForServiceWorker.get(requestKeyForServiceWorker);
    const listenersForServiceWorker =
      inflightEntryForServiceWorker && Array.isArray(inflightEntryForServiceWorker.listeners)
        ? inflightEntryForServiceWorker.listeners.slice()
        : [sendResponseForServiceWorker];

    runtimeRequestInflightForServiceWorker.delete(requestKeyForServiceWorker);
    runtimeRequestResponseCacheForServiceWorker.set(requestKeyForServiceWorker, {
      createdAtMs: Date.now(),
      response: responseForServiceWorker
    });

    listenersForServiceWorker.forEach((listenerForServiceWorker) => {
      try {
        listenerForServiceWorker(responseForServiceWorker);
      } catch (errorForServiceWorker) {
        // Ignore listener callback errors
      }
    });
  }

  (async () => {
    if (messageForServiceWorker.type === messageTypesForServiceWorker.getStorageEstimate) {
      try {
        const estimateForServiceWorker = await navigator.storage.estimate();
        resolveRuntimeRequestForServiceWorker({
          ok: true,
          usage: estimateForServiceWorker.usage || 0,
          quota: estimateForServiceWorker.quota || 0
        });
      } catch (errForStorageEstimate) {
        resolveRuntimeRequestForServiceWorker({ ok: false, error: String(errForStorageEstimate) });
      }
      return;
    }

    if (messageForServiceWorker.type === messageTypesForServiceWorker.getSettings) {
      const settingsForServiceWorker = await storageManagerForServiceWorker.getSettings();
      resolveRuntimeRequestForServiceWorker({ ok: true, settings: settingsForServiceWorker });
      return;
    }

    if (messageForServiceWorker.type === messageTypesForServiceWorker.saveSettings) {
      const nextSettingsForServiceWorker = await storageManagerForServiceWorker.saveSettings(
        messageForServiceWorker.settings || {}
      );
      await contextMenusForServiceWorker.rebuildContextMenus();
      resolveRuntimeRequestForServiceWorker({ ok: true, settings: nextSettingsForServiceWorker });
      return;
    }

    if (messageForServiceWorker.type === messageTypesForServiceWorker.runAction) {
      const tabForServiceWorker =
        typeof messageForServiceWorker.tabId === "number"
          ? await getTabByIdForServiceWorker(messageForServiceWorker.tabId)
          : await tabMessagingForServiceWorker.queryActiveTab();

      const actionPayloadForServiceWorker = {};
      if (typeof messageForServiceWorker.clipboardText === "string") {
        actionPayloadForServiceWorker.clipboardText = messageForServiceWorker.clipboardText;
      }
      if (typeof messageForServiceWorker.desiredEnabled === "boolean") {
        actionPayloadForServiceWorker.desiredEnabled = messageForServiceWorker.desiredEnabled;
      }

      const actionResultForServiceWorker = await runActionOnTabForServiceWorker(
        tabForServiceWorker,
        messageForServiceWorker.action,
        "runtimeMessage",
        actionPayloadForServiceWorker
      );
      resolveRuntimeRequestForServiceWorker(actionResultForServiceWorker);
      return;
    }

    resolveRuntimeRequestForServiceWorker({ ok: false, error: "Unsupported message type." });
  })().catch((errorForServiceWorker) => {
    resolveRuntimeRequestForServiceWorker({
      ok: false,
      error:
        errorForServiceWorker && errorForServiceWorker.message
          ? errorForServiceWorker.message
          : "Unhandled runtime request error.",
      errorCode: errorCodesForServiceWorker.handlerException || "HANDLER_EXCEPTION"
    });
  });

  return true;
});

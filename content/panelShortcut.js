// Listens for the keyboard shortcut that opens and closes the panel (Settings > Keyboard), in
// every frame. The manifest runs it at document_start with all_frames, so its window capture
// listener is registered before any page script and sees the key first, and a key pressed while
// the cursor is in an iframe (Google Docs types into one) still reaches it. It only matches the
// combo and tells the service worker, which toggles the panel in the top frame through the same
// path as the toolbar button.
(function () {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return;
  }
  const globalScopeForPanelShortcut = globalThis;
  const rulesForPanelShortcut = globalScopeForPanelShortcut.ABChatPanelShortcutRules;
  if (!rulesForPanelShortcut) {
    return;
  }

  // The settings item shared/storage.js writes. That file is not loaded in frames, so the key is
  // named here.
  const SETTINGS_KEY_FOR_PANEL_SHORTCUT = "abchatSettings";

  // Its own generation, like content/keyboardShield.js: this file loads ahead of
  // content/preInit.js, and a second copy in the same world retires the first.
  window.__abchatPanelShortcutGeneration = (window.__abchatPanelShortcutGeneration || 0) + 1;
  const generationForPanelShortcut = window.__abchatPanelShortcutGeneration;
  const platformKeyForPanelShortcut = rulesForPanelShortcut.platformKeyFor(globalScopeForPanelShortcut.navigator);

  // The stored shortcut is read when this frame first has focus, not at load: keys only reach a
  // focused frame, and a page full of ad frames would otherwise read storage once per frame.
  let loadStateForPanelShortcut = "unloaded";
  let bindingForPanelShortcut = null;
  let storageListenerForPanelShortcut = null;
  let rootObserverForPanelShortcut = null;
  let tornDownForPanelShortcut = false;

  function isStaleForPanelShortcut() {
    if (tornDownForPanelShortcut) return true;
    if ((window.__abchatPanelShortcutGeneration || 0) !== generationForPanelShortcut) return true;
    try {
      if (!chrome.runtime || !chrome.runtime.id) return true;
    } catch (errorForPanelShortcut) {
      return true;
    }
    return false;
  }

  function applyStoredSettingsForPanelShortcut(settingsForApply) {
    const storedForApply = settingsForApply && typeof settingsForApply === "object" ? settingsForApply.panelShortcut : null;
    bindingForPanelShortcut = rulesForPanelShortcut.bindingFor(storedForApply, platformKeyForPanelShortcut);
  }

  function handleStorageChangeForPanelShortcut(changesForStorage, areaForStorage) {
    if (isStaleForPanelShortcut()) {
      teardownForPanelShortcut();
      return;
    }
    if (areaForStorage !== "sync" || !changesForStorage || !changesForStorage[SETTINGS_KEY_FOR_PANEL_SHORTCUT]) return;
    // A removed item (settings reset) has no newValue, which resolves to the default.
    applyStoredSettingsForPanelShortcut(changesForStorage[SETTINGS_KEY_FOR_PANEL_SHORTCUT].newValue);
    loadStateForPanelShortcut = "loaded";
  }

  function ensureLoadedForPanelShortcut() {
    if (loadStateForPanelShortcut !== "unloaded" || isStaleForPanelShortcut()) return;
    loadStateForPanelShortcut = "loading";
    try {
      if (!storageListenerForPanelShortcut) {
        storageListenerForPanelShortcut = handleStorageChangeForPanelShortcut;
        chrome.storage.onChanged.addListener(storageListenerForPanelShortcut);
      }
      chrome.storage.sync.get([SETTINGS_KEY_FOR_PANEL_SHORTCUT], function (itemsForLoad) {
        if (chrome.runtime.lastError) {
          // A failed read says nothing about the setting, so the default is not assumed: a user
          // who turned the shortcut off would get it back. The next key tries again.
          if (loadStateForPanelShortcut === "loading") loadStateForPanelShortcut = "unloaded";
          return;
        }
        // A change that arrived while this read was out is newer than what the read returned.
        if (loadStateForPanelShortcut !== "loading" || tornDownForPanelShortcut) return;
        applyStoredSettingsForPanelShortcut(itemsForLoad ? itemsForLoad[SETTINGS_KEY_FOR_PANEL_SHORTCUT] : null);
        loadStateForPanelShortcut = "loaded";
      });
    } catch (errorForLoad) {
      loadStateForPanelShortcut = "unloaded";
    }
  }

  // While the settings recorder is listening, every key belongs to it. The recorder is in the
  // panel's shadow root, which exists only in the top frame.
  function isRecorderListeningForPanelShortcut() {
    try {
      const contentNamespaceForRecorder = globalScopeForPanelShortcut.ABChatContent;
      const shadowRootForRecorder = contentNamespaceForRecorder && contentNamespaceForRecorder.ui
        ? contentNamespaceForRecorder.ui.panelShadowRoot
        : null;
      if (!shadowRootForRecorder || typeof shadowRootForRecorder.getElementById !== "function") return false;
      const recorderForCheck = shadowRootForRecorder.getElementById(rulesForPanelShortcut.RECORDER_ELEMENT_ID);
      return Boolean(recorderForCheck && recorderForCheck.getAttribute("data-recording") === "1");
    } catch (errorForRecorder) {
      return false;
    }
  }

  function handleKeydownForPanelShortcut(eventForKeydown) {
    if (isStaleForPanelShortcut()) {
      teardownForPanelShortcut();
      return;
    }
    if (loadStateForPanelShortcut !== "loaded") {
      ensureLoadedForPanelShortcut();
      return;
    }
    // A page can dispatch its own keydown; only a real key press toggles the panel.
    if (!bindingForPanelShortcut || !eventForKeydown || !eventForKeydown.isTrusted || eventForKeydown.isComposing) return;
    if (!rulesForPanelShortcut.matches(bindingForPanelShortcut, eventForKeydown)) return;
    if (isRecorderListeningForPanelShortcut()) return;
    // The shortcut is ours on every page: no page handler and no browser default runs for it.
    eventForKeydown.preventDefault();
    eventForKeydown.stopImmediatePropagation();
    // Holding the keys down would otherwise open and close the panel over and over.
    if (eventForKeydown.repeat) return;
    try {
      chrome.runtime.sendMessage({ action: rulesForPanelShortcut.TOGGLE_PANEL_ACTION }, function () {
        void chrome.runtime.lastError;
      });
    } catch (errorForSend) {}
  }

  function handleWindowFocusForPanelShortcut() {
    window.removeEventListener("focus", handleWindowFocusForPanelShortcut, true);
    if (isStaleForPanelShortcut()) {
      teardownForPanelShortcut();
      return;
    }
    ensureLoadedForPanelShortcut();
  }

  // Called by content/staleCopyRelease.js when an extension reload replaces this copy. A frame
  // with no such copy relies on the stale checks above, which remove the listeners on the next
  // key or storage event.
  function teardownForPanelShortcut() {
    tornDownForPanelShortcut = true;
    if (globalScopeForPanelShortcut.ABChatPanelShortcut === publicApiForPanelShortcut) {
      globalScopeForPanelShortcut.ABChatPanelShortcut = undefined;
    }
    window.removeEventListener("keydown", handleKeydownForPanelShortcut, true);
    window.removeEventListener("focus", handleWindowFocusForPanelShortcut, true);
    if (rootObserverForPanelShortcut) {
      try {
        rootObserverForPanelShortcut.disconnect();
      } catch (errorForObserver) {}
      rootObserverForPanelShortcut = null;
    }
    if (storageListenerForPanelShortcut) {
      try {
        chrome.storage.onChanged.removeListener(storageListenerForPanelShortcut);
      } catch (errorForTeardown) {}
      storageListenerForPanelShortcut = null;
    }
    bindingForPanelShortcut = null;
  }

  // Its own global, never ABChatContent. This file runs before content/staleCopyRelease.js,
  // which keeps every global that exists when it loads, so creating ABChatContent here would keep
  // the whole namespace alive in a copy an extension reload leaves behind. content/main.js and
  // content/preInit.js also read ABChatContent.state as a sign that an earlier copy ran.
  const publicApiForPanelShortcut = { teardown: teardownForPanelShortcut };
  globalScopeForPanelShortcut.ABChatPanelShortcut = publicApiForPanelShortcut;

  function armListenersForPanelShortcut() {
    window.addEventListener("keydown", handleKeydownForPanelShortcut, true);
    if (loadStateForPanelShortcut !== "unloaded") return;
    if (typeof document !== "undefined" && document && typeof document.hasFocus === "function" && document.hasFocus()) {
      ensureLoadedForPanelShortcut();
    } else {
      window.addEventListener("focus", handleWindowFocusForPanelShortcut, true);
    }
  }

  // document.open() erases every listener on the window, this file's too, and a page that fills
  // a frame that way (an about:blank typing frame, as Google Docs uses) would leave the shortcut
  // dead in it. The document object survives document.open(), and an observer on it sees the old
  // root removed, so the listeners are added again then. Only a removal counts: the parser adding
  // the first root at load is not one, and adding again there would put this listener behind any
  // the page has added since.
  function handleRootMutationsForPanelShortcut(recordsForRoot) {
    if (isStaleForPanelShortcut()) {
      teardownForPanelShortcut();
      return;
    }
    const removedRootForRoot = recordsForRoot.some(function (recordForRoot) {
      return recordForRoot.removedNodes && recordForRoot.removedNodes.length > 0;
    });
    if (!removedRootForRoot) return;
    window.removeEventListener("keydown", handleKeydownForPanelShortcut, true);
    window.removeEventListener("focus", handleWindowFocusForPanelShortcut, true);
    armListenersForPanelShortcut();
  }

  armListenersForPanelShortcut();
  if (typeof MutationObserver === "function" && typeof document !== "undefined" && document) {
    try {
      rootObserverForPanelShortcut = new MutationObserver(handleRootMutationsForPanelShortcut);
      rootObserverForPanelShortcut.observe(document, { childList: true });
    } catch (errorForObserve) {
      rootObserverForPanelShortcut = null;
    }
  }
})();

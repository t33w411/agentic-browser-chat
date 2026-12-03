(function () {
  const globalScopeForFrameSelector = globalThis;

  // The content selector inside an iframe. The manifest runs the content scripts in the top frame
  // only, so while selection mode is on the worker loads this file into every frame
  // (background/frameCopies.js). It stays idle until the pointer enters its frame, then asks the
  // worker for tools/contentSelector.js and the flattener, and runs that same selector here.
  //
  // The selector expects the panel's relays on ABChatContent. This file stands in for them: a chip,
  // a clip or a toast is sent to the top frame, which owns the panel, through the worker. Escape in
  // this frame turns selection mode off everywhere, as it does in the top frame.
  if (globalScopeForFrameSelector.top === globalScopeForFrameSelector) return;

  const contentNamespaceForFrameSelector = globalScopeForFrameSelector.ABChatContent || {};
  // Loaded again each time selection mode turns on; the first copy keeps running.
  if (contentNamespaceForFrameSelector.frameSelector) {
    globalScopeForFrameSelector.ABChatContent = contentNamespaceForFrameSelector;
    return;
  }

  let wantedForFrameSelector = false;
  let loadingForFrameSelector = false;
  let listenersBoundForFrameSelector = false;

  function hasRuntimeContextForFrameSelector() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (errForFrameSelector) {
      return false;
    }
  }

  function relayForFrameSelector(kindForRelay, dataForRelay) {
    if (!hasRuntimeContextForFrameSelector()) return Promise.resolve(null);
    return new Promise(function (resolveForRelay) {
      try {
        chrome.runtime.sendMessage(Object.assign({ action: 'frameSelectorRelay', kind: kindForRelay }, dataForRelay || {}), function (responseForRelay) {
          void chrome.runtime.lastError;
          resolveForRelay(responseForRelay || null);
        });
      } catch (errForRelay) {
        resolveForRelay(null);
      }
    });
  }

  // ---- Stand-ins for the panel's relays, which tools/contentSelector.js reads ----

  contentNamespaceForFrameSelector.actionHandlers = contentNamespaceForFrameSelector.actionHandlers || {};
  if (typeof contentNamespaceForFrameSelector.registerActionHandler !== 'function') {
    contentNamespaceForFrameSelector.registerActionHandler = function (actionNameForRegister, handlerForRegister) {
      contentNamespaceForFrameSelector.actionHandlers[actionNameForRegister] = handlerForRegister;
    };
  }
  contentNamespaceForFrameSelector.ui = contentNamespaceForFrameSelector.ui || {};
  if (!contentNamespaceForFrameSelector.ui.panelRuntime) {
    contentNamespaceForFrameSelector.ui.panelRuntime = {
      setTab: function () {},
      addInputChip: function (chipForRelay) {
        relayForFrameSelector('chip', { chip: chipForRelay || {} });
      },
      saveClip: function (clipForRelay) {
        return relayForFrameSelector('clip', { clip: clipForRelay || {} });
      }
    };
  }
  // The panel is in the top frame; the top frame opens it when the chip arrives.
  if (!contentNamespaceForFrameSelector.ui.panel) {
    contentNamespaceForFrameSelector.ui.panel = { isPanelOpen: function () { return true; } };
  }
  if (!contentNamespaceForFrameSelector.ui.toast) {
    contentNamespaceForFrameSelector.ui.toast = {
      show: function (messageForToast) {
        relayForFrameSelector('toast', { message: String(messageForToast || '') });
      }
    };
  }

  function selectorApiForFrameSelector() {
    const toolsForApi = contentNamespaceForFrameSelector.tools;
    const selectorForApi = toolsForApi && toolsForApi.contentSelector;
    return selectorForApi && typeof selectorForApi.setEnabled === 'function' ? selectorForApi : null;
  }

  // ---- Loading the selector when the pointer first enters this frame ----

  function onPointerMoveForFrameSelector() {
    if (!wantedForFrameSelector || loadingForFrameSelector) return;
    if (!hasRuntimeContextForFrameSelector()) {
      setWantedForFrameSelector(false);
      return;
    }
    if (selectorApiForFrameSelector()) {
      unbindLoadListenerForFrameSelector();
      return;
    }
    loadingForFrameSelector = true;
    try {
      chrome.runtime.sendMessage({ action: 'frameSelectorLoad' }, function () {
        void chrome.runtime.lastError;
        loadingForFrameSelector = false;
        const apiForLoad = selectorApiForFrameSelector();
        if (!apiForLoad) return;
        unbindLoadListenerForFrameSelector();
        if (wantedForFrameSelector) apiForLoad.setEnabled(true, { showToast: false });
      });
    } catch (errForLoad) {
      loadingForFrameSelector = false;
    }
  }

  // Escape turns selection mode off in every frame. Listened for on window, after the selector's
  // own menu handler on document has had the press: that one closes an open menu and stops it here.
  function onKeydownForFrameSelector(eventForKeydown) {
    if (!wantedForFrameSelector || !eventForKeydown || eventForKeydown.key !== 'Escape') return;
    if (!hasRuntimeContextForFrameSelector()) {
      setWantedForFrameSelector(false);
      return;
    }
    relayForFrameSelector('escape');
  }

  function unbindLoadListenerForFrameSelector() {
    document.removeEventListener('mousemove', onPointerMoveForFrameSelector, true);
  }

  function bindListenersForFrameSelector() {
    if (listenersBoundForFrameSelector) return;
    listenersBoundForFrameSelector = true;
    if (!selectorApiForFrameSelector()) document.addEventListener('mousemove', onPointerMoveForFrameSelector, true);
    window.addEventListener('keydown', onKeydownForFrameSelector, false);
  }

  function unbindListenersForFrameSelector() {
    if (!listenersBoundForFrameSelector) return;
    listenersBoundForFrameSelector = false;
    unbindLoadListenerForFrameSelector();
    window.removeEventListener('keydown', onKeydownForFrameSelector, false);
  }

  function setWantedForFrameSelector(wantedForSet) {
    wantedForFrameSelector = Boolean(wantedForSet);
    if (wantedForFrameSelector) bindListenersForFrameSelector();
    else unbindListenersForFrameSelector();
    const apiForSet = selectorApiForFrameSelector();
    if (apiForSet) apiForSet.setEnabled(wantedForFrameSelector, { showToast: false });
  }

  // Called by content/staleCopyRelease.js once the extension is reloaded underneath this copy, so
  // no outline or tooltip is left on the page.
  function teardownForFrameSelector() {
    wantedForFrameSelector = false;
    unbindListenersForFrameSelector();
    const apiForTeardown = selectorApiForFrameSelector();
    if (apiForTeardown) {
      try { apiForTeardown.setEnabled(false, { showToast: false }); } catch (errForTeardown) {}
    }
  }

  contentNamespaceForFrameSelector.frameSelector = {
    setWanted: setWantedForFrameSelector,
    teardown: teardownForFrameSelector
  };

  globalScopeForFrameSelector.ABChatContent = contentNamespaceForFrameSelector;
})();

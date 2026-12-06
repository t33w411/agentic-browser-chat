(function () {
  const globalScopeForFloatingPanel = globalThis;
  const contentNamespaceForFloatingPanel = globalScopeForFloatingPanel.ABChatContent || {};
  const sharedNamespaceForFloatingPanel = globalScopeForFloatingPanel.ABChatShared || {};
  const actionsForFloatingPanel = sharedNamespaceForFloatingPanel.actions || {};

  contentNamespaceForFloatingPanel.state = contentNamespaceForFloatingPanel.state || {};
  contentNamespaceForFloatingPanel.ui = contentNamespaceForFloatingPanel.ui || {};

  function setFloatingPanelOpenStateForFloatingPanel(isOpenForFloatingPanel) {
    const panelUiNamespaceForFloatingPanel =
      contentNamespaceForFloatingPanel.ui && contentNamespaceForFloatingPanel.ui.panel
        ? contentNamespaceForFloatingPanel.ui.panel
        : null;
    if (!panelUiNamespaceForFloatingPanel || typeof panelUiNamespaceForFloatingPanel.ensureReady !== "function") {
      return;
    }
    const isReadyForFloatingPanel = panelUiNamespaceForFloatingPanel.ensureReady();
    if (!isReadyForFloatingPanel || typeof panelUiNamespaceForFloatingPanel.setVisible !== "function") {
      return;
    }
    panelUiNamespaceForFloatingPanel.setVisible(Boolean(isOpenForFloatingPanel));
    contentNamespaceForFloatingPanel.state.isFloatingPanelOpenForFloatingPanel = Boolean(isOpenForFloatingPanel);
  }

  function panelUiForFloatingPanel() {
    return contentNamespaceForFloatingPanel.ui && contentNamespaceForFloatingPanel.ui.panel
      ? contentNamespaceForFloatingPanel.ui.panel
      : null;
  }

  function isPanelOpenForFloatingPanel() {
    const panelUiNamespaceForFloatingPanel = panelUiForFloatingPanel();
    // isPanelOpen, not isVisible: with only the Quick Question overlay up the
    // panel is not open, so the button must open it (over the overlay) rather
    // than read "already open" and toggle to closed.
    return panelUiNamespaceForFloatingPanel && typeof panelUiNamespaceForFloatingPanel.isPanelOpen === "function"
      ? Boolean(panelUiNamespaceForFloatingPanel.isPanelOpen())
      : panelUiNamespaceForFloatingPanel && typeof panelUiNamespaceForFloatingPanel.isVisible === "function"
        ? Boolean(panelUiNamespaceForFloatingPanel.isVisible())
        : Boolean(contentNamespaceForFloatingPanel.state.isFloatingPanelOpenForFloatingPanel);
  }

  function toggleFloatingPanelForFloatingPanel() {
    setFloatingPanelOpenStateForFloatingPanel(!isPanelOpenForFloatingPanel());
  }

  // ---- Keyboard shortcut (content/panelShortcut.js, through the service worker) ----
  // Opening with the shortcut puts the cursor in the chat box, and closing with it puts the cursor
  // back on the page element that had it. The toolbar button does neither: clicking it has already
  // taken focus from the page.
  const COMPOSER_FOCUS_TRIES_FOR_FLOATING_PANEL = 10;
  const COMPOSER_FOCUS_DELAY_MS_FOR_FLOATING_PANEL = 150;
  // A whenVisible callback for an open that never painted would otherwise run on some later open.
  const COMPOSER_FOCUS_WINDOW_MS_FOR_FLOATING_PANEL = 5000;
  let focusBeforeShortcutOpenForFloatingPanel = null;
  let composerFocusTimerForFloatingPanel = null;
  let shortcutOpenCountForFloatingPanel = 0;

  function panelShadowRootForFloatingPanel() {
    return contentNamespaceForFloatingPanel.ui && contentNamespaceForFloatingPanel.ui.panelShadowRoot
      ? contentNamespaceForFloatingPanel.ui.panelShadowRoot
      : null;
  }

  function isNodeInPanelForFloatingPanel(nodeForCheck) {
    const shadowRootForCheck = panelShadowRootForFloatingPanel();
    if (!shadowRootForCheck || !nodeForCheck) return false;
    if (nodeForCheck === shadowRootForCheck.host) return true;
    return typeof nodeForCheck.getRootNode === "function" && nodeForCheck.getRootNode() === shadowRootForCheck;
  }

  // The page element with the cursor, looking inside the page's own open shadow roots, or null
  // when no page element has it.
  function pageFocusedElementForFloatingPanel() {
    let elementForFocus = document.activeElement;
    if (!elementForFocus || elementForFocus === document.body || elementForFocus === document.documentElement) return null;
    if (isNodeInPanelForFloatingPanel(elementForFocus)) return null;
    while (elementForFocus.shadowRoot && elementForFocus.shadowRoot.activeElement) {
      elementForFocus = elementForFocus.shadowRoot.activeElement;
    }
    return elementForFocus;
  }

  function clearComposerFocusTimerForFloatingPanel() {
    if (composerFocusTimerForFloatingPanel !== null) {
      clearTimeout(composerFocusTimerForFloatingPanel);
      composerFocusTimerForFloatingPanel = null;
    }
  }

  // The chat box ships disabled until the panel's libraries load, so on a page's first open it
  // cannot take focus yet. It is tried a few times, and not at all once the panel is closed or
  // shows another view.
  function focusComposerAfterShortcutOpenForFloatingPanel(openCountForFocus, triesLeftForFocus) {
    clearComposerFocusTimerForFloatingPanel();
    if (openCountForFocus !== shortcutOpenCountForFloatingPanel || !isPanelOpenForFloatingPanel()) return;
    const shadowRootForFocus = panelShadowRootForFloatingPanel();
    const composerForFocus = shadowRootForFocus ? shadowRootForFocus.querySelector(".chat-textarea") : null;
    if (composerForFocus && !composerForFocus.disabled && composerForFocus.getClientRects().length > 0) {
      try {
        composerForFocus.focus({ preventScroll: true });
      } catch (errorForFocus) {}
      return;
    }
    if (triesLeftForFocus <= 0) return;
    composerFocusTimerForFloatingPanel = setTimeout(function () {
      composerFocusTimerForFloatingPanel = null;
      focusComposerAfterShortcutOpenForFloatingPanel(openCountForFocus, triesLeftForFocus - 1);
    }, COMPOSER_FOCUS_DELAY_MS_FOR_FLOATING_PANEL);
  }

  function openFromShortcutForFloatingPanel() {
    focusBeforeShortcutOpenForFloatingPanel = pageFocusedElementForFloatingPanel();
    shortcutOpenCountForFloatingPanel += 1;
    const openCountForOpen = shortcutOpenCountForFloatingPanel;
    const openedAtForOpen = Date.now();
    setFloatingPanelOpenStateForFloatingPanel(true);
    // The user knows the shortcut, so its tip retires (panel/panelHints.js).
    const panelRuntimeForShortcutTip = contentNamespaceForFloatingPanel.ui && contentNamespaceForFloatingPanel.ui.panelRuntime;
    if (panelRuntimeForShortcutTip && typeof panelRuntimeForShortcutTip.noteFeatureUse === "function") {
      try {
        panelRuntimeForShortcutTip.noteFeatureUse("shortcut");
      } catch (errorForShortcutTip) {}
    }
    const panelUiForOpen = panelUiForFloatingPanel();
    if (!panelUiForOpen || typeof panelUiForOpen.whenVisible !== "function") return;
    panelUiForOpen.whenVisible(function () {
      if (Date.now() - openedAtForOpen > COMPOSER_FOCUS_WINDOW_MS_FOR_FLOATING_PANEL) return;
      focusComposerAfterShortcutOpenForFloatingPanel(openCountForOpen, COMPOSER_FOCUS_TRIES_FOR_FLOATING_PANEL);
    });
  }

  function closeFromShortcutForFloatingPanel() {
    shortcutOpenCountForFloatingPanel += 1;
    clearComposerFocusTimerForFloatingPanel();
    // Read before the panel hides: a hidden panel drops focus to the body.
    const focusWasInPanelForClose = isNodeInPanelForFloatingPanel(document.activeElement);
    const restoreTargetForClose = focusBeforeShortcutOpenForFloatingPanel;
    focusBeforeShortcutOpenForFloatingPanel = null;
    setFloatingPanelOpenStateForFloatingPanel(false);
    if (!restoreTargetForClose || !restoreTargetForClose.isConnected || typeof restoreTargetForClose.focus !== "function") return;
    // A cursor the user has since put somewhere on the page stays there.
    const activeAfterCloseForClose = document.activeElement;
    const cursorIsNowhereForClose =
      !activeAfterCloseForClose ||
      activeAfterCloseForClose === document.body ||
      activeAfterCloseForClose === document.documentElement;
    if (!focusWasInPanelForClose && !cursorIsNowhereForClose) return;
    try {
      restoreTargetForClose.focus({ preventScroll: true });
    } catch (errorForRestore) {}
  }

  function handleToggleFloatingPanelActionForFloatingPanel(messageForToggle) {
    const payloadForToggle = messageForToggle && messageForToggle.payload ? messageForToggle.payload : null;
    if (!payloadForToggle || payloadForToggle.fromShortcut !== true) {
      toggleFloatingPanelForFloatingPanel();
      return;
    }
    if (isPanelOpenForFloatingPanel()) {
      closeFromShortcutForFloatingPanel();
    } else {
      openFromShortcutForFloatingPanel();
    }
  }

  contentNamespaceForFloatingPanel.ui.floatingPanel = {
    toggle: toggleFloatingPanelForFloatingPanel,
    open: function openFloatingPanelForFloatingPanel() {
      setFloatingPanelOpenStateForFloatingPanel(true);
    },
    close: function closeFloatingPanelForFloatingPanel() {
      setFloatingPanelOpenStateForFloatingPanel(false);
    }
  };

  if (typeof contentNamespaceForFloatingPanel.registerActionHandler === "function") {
    contentNamespaceForFloatingPanel.registerActionHandler(
      actionsForFloatingPanel.toggleFloatingPanel || "toggleFloatingPanel",
      handleToggleFloatingPanelActionForFloatingPanel
    );
  }

  globalScopeForFloatingPanel.ABChatContent = contentNamespaceForFloatingPanel;
})();

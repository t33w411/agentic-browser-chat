(function () {
  // Draws a guided step on the page: a ring around the control the agent pointed at with page_guide,
  // and a card beside it with the agent's instruction and three buttons. Done answers the chat with
  // "Done", I'm stuck opens the chat so the user can write, and Stop takes the step away. Whichever
  // way the step ends, the reply carries a comparison of the page then and when the step was shown
  // (agent/pageGuideRules.js builds it from what agent/toolExec.js's probe reads).
  //
  // The card lives in a closed shadow root on a host shown as a popover, which puts it in the top
  // layer above the page's own overlays and above the panel. When the panel would cover the control
  // or the card, the panel is closed for the step and opened again when the user answers.
  //
  // A click on the control the step points at ends it too, once the page settles, when that control is
  // one a click finishes (a button, a link, a checkbox, a menu item). A field still needs Done.
  //
  // A page load ends the step in this document. The worker keeps the step for the tab, and the next
  // document asks for it: when the user clicked, submitted or pressed Enter in the page just before
  // the load, the chat is answered at once; otherwise the new page shows a card asking whether to go on.
  // A click on the control that opens a page in a new tab moves the step to that tab, in the worker.
  //
  // With the chat's Guide me switch on, a walkthrough is many steps, so after a step ends the card
  // stays, docked, saying the next step is on its way, instead of the panel coming back each time. It
  // goes when the next step replaces it, or with the panel brought back when the run ends without one.
  const globalScopeForPageGuide = globalThis;
  const contentNamespaceForPageGuide = globalScopeForPageGuide.ABChatContent || {};

  const HOST_ID_FOR_PAGE_GUIDE = 'abchat-guide-host';
  // How often the ring is checked against a page that moved without scrolling (an animation, a
  // redraw that replaced the control). Scrolling and resizing move it at once.
  const CHECK_INTERVAL_MS_FOR_PAGE_GUIDE = 400;
  // A page interaction this recent when the next document loads counts as the user finishing the
  // step, so the chat is answered without asking.
  const INTERACTION_WINDOW_MS_FOR_PAGE_GUIDE = 30000;
  // The worker hears about interactions at most this often while a step is on screen.
  const TOUCH_THROTTLE_MS_FOR_PAGE_GUIDE = 3000;
  // How long Done or a resumed step waits for the panel runtime to come up in this tab.
  const RUNTIME_WAIT_MS_FOR_PAGE_GUIDE = 20000;
  const GAP_PX_FOR_PAGE_GUIDE = 12;
  const EDGE_PX_FOR_PAGE_GUIDE = 12;
  // After a click on the step's control, the page has settled once nothing in it changed for this
  // long, or after the cap, so a menu or dialog the click opened is in the comparison.
  const SETTLE_QUIET_MS_FOR_PAGE_GUIDE = 500;
  const SETTLE_CAP_MS_FOR_PAGE_GUIDE = 1500;
  // A click on a link or a submit button usually loads a page, which answers from the new document.
  // The step waits this long for that before answering from this one, so the chat is answered once.
  const LOAD_WAIT_MS_FOR_PAGE_GUIDE = 3000;
  // The waiting card: how long after the answer a run must start, and the longest it shows.
  const WAIT_RUN_START_MS_FOR_PAGE_GUIDE = 10000;
  const WAIT_MAX_MS_FOR_PAGE_GUIDE = 180000;
  // Roles whose click is the whole step. A combobox or a field is not: a click only opens or focuses it.
  const CLICK_ROLES_FOR_PAGE_GUIDE = {
    button: true, link: true, checkbox: true, radio: true, switch: true, tab: true, menuitem: true,
    menuitemcheckbox: true, menuitemradio: true, option: true, treeitem: true
  };

  const capturedGenerationForPageGuide = globalScopeForPageGuide.abchatListenerGeneration || 0;
  let stepForPageGuide = null;
  // The docked card between two steps of a Guide me walkthrough: { chatId, host, hidPanel, timer,
  // startedAt, answeredAt, sawRun }, or null.
  let waitingForPageGuide = null;
  let pageListenersBoundForPageGuide = false;

  const cssForPageGuide = `
:host { all: initial; }
.ring {
  position: fixed;
  box-sizing: border-box;
  display: none;
  border: 2px solid #2563eb;
  border-radius: 10px;
  box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.22);
  pointer-events: none;
  transition: left 0.12s ease, top 0.12s ease, width 0.12s ease, height 0.12s ease;
}
.ring.on { display: block; animation: abchat-guide-pulse 1.6s ease-out 2; }
@keyframes abchat-guide-pulse {
  0% { box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.4); }
  70% { box-shadow: 0 0 0 14px rgba(37, 99, 235, 0); }
  100% { box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.22); }
}
.card {
  position: fixed;
  box-sizing: border-box;
  width: min(340px, calc(100vw - 24px));
  max-height: calc(100vh - 24px);
  overflow: auto;
  pointer-events: auto;
  visibility: hidden;
  padding: 12px 14px 12px;
  background: #ffffff;
  color: #0f172a;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  box-shadow: 0 12px 32px -10px rgba(15, 23, 42, 0.28), 0 2px 6px rgba(15, 23, 42, 0.08);
  font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  text-align: left;
}
.card.placed { visibility: visible; }
.caret {
  position: absolute;
  display: none;
  width: 10px;
  height: 10px;
  background: inherit;
  border-left: 1px solid #e2e8f0;
  border-top: 1px solid #e2e8f0;
  transform: rotate(45deg);
}
.card.below .caret { display: block; top: -6px; }
.card.above .caret { display: block; bottom: -6px; transform: rotate(225deg); }
.eyebrow {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 4px;
  color: #2563eb;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none; }
.text { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
.warn {
  display: none;
  margin: 8px 0 0;
  padding: 6px 8px;
  border-radius: 8px;
  background: #fef2f2;
  color: #991b1b;
  font-size: 12px;
}
.warn.on { display: block; }
.hint { display: none; margin: 8px 0 0; color: #64748b; font-size: 12px; }
.hint.on { display: block; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 12px; }
button {
  min-width: 0;
  margin: 0;
  padding: 6px 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.3;
  cursor: pointer;
}
button:focus-visible { outline: 2px solid #2563eb; outline-offset: 2px; }
button[disabled] { opacity: 0.55; cursor: default; }
.primary { background: #0f172a; color: #ffffff; }
.primary:hover:not([disabled]) { background: #1e293b; }
.secondary { background: #ffffff; color: #0f172a; border-color: #e2e8f0; }
.secondary:hover:not([disabled]) { background: #f1f5f9; }
.ghost { margin-left: auto; background: transparent; color: #64748b; }
.ghost:hover:not([disabled]) { background: #f1f5f9; color: #0f172a; }
.show { display: none; }
.show.on { display: inline-block; }
.card.waiting { width: min(300px, calc(100vw - 24px)); }
.card.waiting .dot { animation: abchat-guide-busy 1.2s ease-in-out infinite; }
@keyframes abchat-guide-busy {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.25; }
}
.card[data-theme="dark"] { background: #0f172a; color: #e2e8f0; border-color: #334155; }
.card[data-theme="dark"] .caret { border-color: #334155; }
.card[data-theme="dark"] .eyebrow { color: #93c5fd; }
.card[data-theme="dark"] .warn { background: #450a0a; color: #fecaca; }
.card[data-theme="dark"] .hint { color: #94a3b8; }
.card[data-theme="dark"] .primary { background: #f8fafc; color: #0f172a; }
.card[data-theme="dark"] .primary:hover:not([disabled]) { background: #e2e8f0; }
.card[data-theme="dark"] .secondary { background: #0f172a; color: #e2e8f0; border-color: #334155; }
.card[data-theme="dark"] .secondary:hover:not([disabled]) { background: #1e293b; }
.card[data-theme="dark"] .ghost { color: #94a3b8; }
.card[data-theme="dark"] .ghost:hover:not([disabled]) { background: #1e293b; color: #e2e8f0; }
@media (prefers-reduced-motion: reduce) {
  .ring { transition: none; }
  .ring.on { animation: none; }
  .card.waiting .dot { animation: none; }
}
`;

  // Section 13's two checks: a newer copy took over, or the extension context is gone.
  function isStaleForPageGuide() {
    if ((globalScopeForPageGuide.abchatListenerGeneration || 0) !== capturedGenerationForPageGuide) return true;
    try {
      if (!chrome.runtime || !chrome.runtime.id) return true;
    } catch (errForStale) {
      return true;
    }
    return false;
  }

  function namespaceForPageGuide() {
    return globalScopeForPageGuide.ABChatContent || contentNamespaceForPageGuide;
  }

  function rulesForPageGuide() {
    return (globalScopeForPageGuide.ABChatAgent || {}).pageGuideRules || null;
  }

  function probeForPageGuide() {
    return (globalScopeForPageGuide.ABChatAgent || {}).pageGuideProbe || null;
  }

  function vitalsNowForPageGuide() {
    const probeForVitals = probeForPageGuide();
    if (probeForVitals && typeof probeForVitals.vitals === 'function') {
      try { return probeForVitals.vitals(); } catch (errForVitals) { /* fall back below */ }
    }
    return { url: location.href, title: document.title, dialogs: [] };
  }

  function sendToWorkerForPageGuide(messageForWorker) {
    return new Promise(function (resolveForWorker) {
      try {
        chrome.runtime.sendMessage(messageForWorker, function (responseForWorker) {
          void chrome.runtime.lastError;
          resolveForWorker(responseForWorker || null);
        });
      } catch (errForWorker) {
        resolveForWorker(null);
      }
    });
  }

  function sleepForPageGuide(msForSleep) {
    return new Promise(function (resolveForSleep) { setTimeout(resolveForSleep, msForSleep); });
  }

  // The panel's theme when it has one, else the system's.
  function themeForPageGuide() {
    try {
      const panelShadowHostForTheme = document.getElementById('abchat-panel-shadow-host');
      const panelHostForTheme = panelShadowHostForTheme && panelShadowHostForTheme.shadowRoot
        ? panelShadowHostForTheme.shadowRoot.getElementById('panel-host')
        : null;
      const themeForPanel = panelHostForTheme && panelHostForTheme.dataset ? panelHostForTheme.dataset.theme : '';
      if (themeForPanel === 'dark' || themeForPanel === 'light') return themeForPanel;
    } catch (errForTheme) { /* fall through */ }
    try {
      return globalScopeForPageGuide.matchMedia && globalScopeForPageGuide.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch (errForMedia) {
      return 'light';
    }
  }

  // ---- The panel ----

  function panelControllerForPageGuide() {
    const uiForPanel = namespaceForPageGuide().ui || {};
    return uiForPanel.panel || null;
  }

  // The panel's box on screen, or null when it is not showing.
  function panelBoxForPageGuide() {
    const panelShadowHostForBox = document.getElementById('abchat-panel-shadow-host');
    if (!panelShadowHostForBox || panelShadowHostForBox.style.display === 'none' || !panelShadowHostForBox.shadowRoot) return null;
    const panelHostForBox = panelShadowHostForBox.shadowRoot.getElementById('panel-host');
    if (!panelHostForBox || panelHostForBox.style.display === 'none') return null;
    const panelForBox = panelHostForBox.querySelector('.panel') || panelHostForBox;
    return {
      rect: panelForBox.getBoundingClientRect(),
      covering: panelHostForBox.classList.contains('mode-expanded')
    };
  }

  function rectsOverlapForPageGuide(firstForOverlap, secondForOverlap) {
    if (!firstForOverlap || !secondForOverlap) return false;
    return firstForOverlap.left < secondForOverlap.right && secondForOverlap.left < firstForOverlap.right
      && firstForOverlap.top < secondForOverlap.bottom && secondForOverlap.top < firstForOverlap.bottom;
  }

  // Closes the panel for the step when it covers the page (expanded mode) or the ring or the card.
  function movePanelAsideForPageGuide(stepForAside) {
    if (stepForAside.hidPanel) return;
    const controllerForAside = panelControllerForPageGuide();
    if (!controllerForAside || typeof controllerForAside.isPanelOpen !== 'function' || !controllerForAside.isPanelOpen()) return;
    const boxForAside = panelBoxForPageGuide();
    if (!boxForAside) return;
    const inTheWayForAside = boxForAside.covering
      || rectsOverlapForPageGuide(boxForAside.rect, stepForAside.ringRect)
      || rectsOverlapForPageGuide(boxForAside.rect, stepForAside.card ? stepForAside.card.getBoundingClientRect() : null);
    if (!inTheWayForAside) return;
    try {
      controllerForAside.setVisible(false);
      stepForAside.hidPanel = true;
    } catch (errForAside) { /* the step still shows; the user can close the panel */ }
  }

  // A step carried over a page load may end on a page that never built the panel, since the panel
  // was closed when it loaded, and setVisible does nothing without the panel's host.
  function restorePanelForPageGuide(stepForRestore) {
    if (!stepForRestore || !stepForRestore.hidPanel) return;
    const controllerForRestore = panelControllerForPageGuide();
    try {
      if (controllerForRestore && typeof controllerForRestore.ensureReady === 'function') controllerForRestore.ensureReady();
      if (controllerForRestore && typeof controllerForRestore.setVisible === 'function') controllerForRestore.setVisible(true);
    } catch (errForRestore) { /* best effort */ }
  }

  // ---- The host, the ring and the card ----

  function buildHostForPageGuide(stepForHost) {
    const hostForGuide = document.createElement('div');
    hostForGuide.id = HOST_ID_FOR_PAGE_GUIDE;
    // Inline and important, so the page's own rules for div or [popover] cannot move or paint it.
    [
      ['position', 'fixed'], ['inset', 'auto'], ['top', '0'], ['left', '0'], ['width', '0'], ['height', '0'],
      ['margin', '0'], ['padding', '0'], ['border', '0'], ['background', 'transparent'], ['overflow', 'visible'],
      ['display', 'block'], ['pointer-events', 'none'], ['z-index', '2147483647'], ['color-scheme', 'normal']
    ].forEach(function (pairForHost) { hostForGuide.style.setProperty(pairForHost[0], pairForHost[1], 'important'); });
    const shadowForGuide = hostForGuide.attachShadow({ mode: 'closed' });
    const styleForGuide = document.createElement('style');
    styleForGuide.textContent = cssForPageGuide;
    shadowForGuide.appendChild(styleForGuide);

    const ringForGuide = document.createElement('div');
    ringForGuide.className = 'ring';
    shadowForGuide.appendChild(ringForGuide);

    const cardForGuide = document.createElement('div');
    cardForGuide.className = 'card';
    cardForGuide.dataset.theme = themeForPageGuide();
    cardForGuide.setAttribute('role', 'region');
    cardForGuide.setAttribute('aria-label', 'A step from the assistant');
    const caretForGuide = document.createElement('div');
    caretForGuide.className = 'caret';
    cardForGuide.appendChild(caretForGuide);

    const eyebrowForGuide = document.createElement('p');
    eyebrowForGuide.className = 'eyebrow';
    const dotForGuide = document.createElement('span');
    dotForGuide.className = 'dot';
    eyebrowForGuide.appendChild(dotForGuide);
    eyebrowForGuide.appendChild(document.createTextNode(stepForHost.resumed ? 'The page changed' : 'Your turn'));
    cardForGuide.appendChild(eyebrowForGuide);

    const textForGuide = document.createElement('p');
    textForGuide.className = 'text';
    textForGuide.setAttribute('aria-live', 'polite');
    textForGuide.textContent = stepForHost.resumed
      ? 'The page changed while this step was showing: ' + stepForHost.instruction
      : stepForHost.instruction;
    cardForGuide.appendChild(textForGuide);

    const warnForGuide = document.createElement('p');
    warnForGuide.className = 'warn' + (stepForHost.destructive ? ' on' : '');
    warnForGuide.textContent = 'This control looks like it deletes, pays or sends something. Check before you use it.';
    cardForGuide.appendChild(warnForGuide);

    const hintForGuide = document.createElement('p');
    hintForGuide.className = 'hint';
    cardForGuide.appendChild(hintForGuide);

    const actionsForGuide = document.createElement('div');
    actionsForGuide.className = 'actions';
    const doneForGuide = document.createElement('button');
    doneForGuide.type = 'button';
    doneForGuide.className = 'primary';
    doneForGuide.textContent = stepForHost.resumed ? 'Continue' : 'Done';
    const showForGuide = document.createElement('button');
    showForGuide.type = 'button';
    showForGuide.className = 'secondary show';
    showForGuide.textContent = 'Show me';
    const stuckForGuide = document.createElement('button');
    stuckForGuide.type = 'button';
    stuckForGuide.className = 'secondary';
    stuckForGuide.textContent = "I'm stuck";
    const stopForGuide = document.createElement('button');
    stopForGuide.type = 'button';
    stopForGuide.className = 'ghost';
    stopForGuide.textContent = 'Stop';
    stopForGuide.title = 'Take this step away without answering the chat';
    actionsForGuide.appendChild(doneForGuide);
    actionsForGuide.appendChild(showForGuide);
    actionsForGuide.appendChild(stuckForGuide);
    actionsForGuide.appendChild(stopForGuide);
    cardForGuide.appendChild(actionsForGuide);
    shadowForGuide.appendChild(cardForGuide);

    // These listeners sit on nodes inside the closed root, which go with the host.
    doneForGuide.addEventListener('click', function () { onDoneForPageGuide(stepForHost); });
    showForGuide.addEventListener('click', function () { onShowForPageGuide(stepForHost); });
    stuckForGuide.addEventListener('click', function () { onStuckForPageGuide(stepForHost); });
    stopForGuide.addEventListener('click', function () { onStopForPageGuide(stepForHost); });

    stepForHost.host = hostForGuide;
    stepForHost.ring = ringForGuide;
    stepForHost.card = cardForGuide;
    stepForHost.caret = caretForGuide;
    stepForHost.hint = hintForGuide;
    stepForHost.buttons = { done: doneForGuide, show: showForGuide, stuck: stuckForGuide, stop: stopForGuide };
    (document.documentElement || document.body).appendChild(hostForGuide);
    raiseHostForPageGuide(stepForHost);
  }

  // Puts the host at the top of the top layer, above any overlay the page shows the same way. Also
  // called when a modal <dialog> opens later, which would otherwise sit above the card.
  function raiseHostForPageGuide(stepForRaise) {
    const hostForRaise = stepForRaise.host;
    if (!hostForRaise || typeof hostForRaise.showPopover !== 'function') return;
    try {
      if (!hostForRaise.hasAttribute('popover')) hostForRaise.setAttribute('popover', 'manual');
      if (hostForRaise.matches(':popover-open')) hostForRaise.hidePopover();
      hostForRaise.showPopover();
    } catch (errForRaise) { /* the fixed host with the top z-index still shows */ }
  }

  function modalDialogCountForPageGuide() {
    try { return document.querySelectorAll('dialog:modal').length; } catch (errForModal) { return 0; }
  }

  function setHintForPageGuide(stepForHint, textForHint) {
    if (!stepForHint.hint) return;
    if (stepForHint.hintText === textForHint) return;
    stepForHint.hintText = textForHint;
    stepForHint.hint.textContent = textForHint;
    stepForHint.hint.classList.toggle('on', !!textForHint);
  }

  // Where the control is now: on screen, scrolled away, hidden, or gone. Finds it again when the
  // page redrew it.
  function locateTargetForPageGuide(stepForLocate) {
    if (!stepForLocate.hasTarget) return { where: 'none', rect: null };
    if ((!stepForLocate.el || !stepForLocate.el.isConnected) && typeof stepForLocate.relocate === 'function') {
      try { stepForLocate.el = stepForLocate.relocate(stepForLocate.el) || null; } catch (errForRelocate) { stepForLocate.el = null; }
    }
    const elForLocate = stepForLocate.el;
    if (!elForLocate || !elForLocate.isConnected) return { where: 'gone', rect: null };
    const probeForLocate = probeForPageGuide();
    if (probeForLocate && typeof probeForLocate.visible === 'function' && !probeForLocate.visible(elForLocate)) {
      return { where: 'hidden', rect: null };
    }
    const rectForLocate = elForLocate.getBoundingClientRect();
    if (rectForLocate.width <= 0 && rectForLocate.height <= 0) return { where: 'hidden', rect: null };
    const widthForLocate = document.documentElement.clientWidth || globalScopeForPageGuide.innerWidth;
    const heightForLocate = document.documentElement.clientHeight || globalScopeForPageGuide.innerHeight;
    if (rectForLocate.bottom < 0) return { where: 'above', rect: rectForLocate };
    if (rectForLocate.top > heightForLocate) return { where: 'below', rect: rectForLocate };
    if (rectForLocate.right < 0 || rectForLocate.left > widthForLocate) return { where: 'aside', rect: rectForLocate };
    return { where: 'visible', rect: rectForLocate };
  }

  const HINTS_FOR_PAGE_GUIDE = {
    above: 'The control is further up the page.',
    below: 'The control is further down the page.',
    aside: 'The control is off to the side of the page.',
    hidden: 'The control is hidden right now. It may be inside a menu or panel that closed.',
    gone: 'The control is no longer on the page. Press Done if you finished, or tell the assistant what you see.'
  };

  function layoutForPageGuide(stepForLayout) {
    if (!stepForLayout || !stepForLayout.card || stepForLayout !== stepForPageGuide) return;
    const locatedForLayout = locateTargetForPageGuide(stepForLayout);
    const widthForLayout = document.documentElement.clientWidth || globalScopeForPageGuide.innerWidth;
    const heightForLayout = document.documentElement.clientHeight || globalScopeForPageGuide.innerHeight;
    const ringForLayout = stepForLayout.ring;
    const cardForLayout = stepForLayout.card;

    if (locatedForLayout.where === 'visible') {
      const rectForRing = locatedForLayout.rect;
      const ringBoxForLayout = {
        left: Math.round(rectForRing.left - 4),
        top: Math.round(rectForRing.top - 4),
        width: Math.round(rectForRing.width + 8),
        height: Math.round(rectForRing.height + 8)
      };
      ringForLayout.style.left = ringBoxForLayout.left + 'px';
      ringForLayout.style.top = ringBoxForLayout.top + 'px';
      ringForLayout.style.width = ringBoxForLayout.width + 'px';
      ringForLayout.style.height = ringBoxForLayout.height + 'px';
      if (!ringForLayout.classList.contains('on')) ringForLayout.classList.add('on');
      stepForLayout.ringRect = {
        left: ringBoxForLayout.left, top: ringBoxForLayout.top,
        right: ringBoxForLayout.left + ringBoxForLayout.width, bottom: ringBoxForLayout.top + ringBoxForLayout.height
      };
    } else {
      ringForLayout.classList.remove('on');
      stepForLayout.ringRect = null;
    }
    setHintForPageGuide(stepForLayout, stepForLayout.stuckHint || HINTS_FOR_PAGE_GUIDE[locatedForLayout.where] || '');
    const scrolledAwayForLayout = locatedForLayout.where === 'above' || locatedForLayout.where === 'below' || locatedForLayout.where === 'aside';
    stepForLayout.buttons.show.classList.toggle('on', scrolledAwayForLayout);

    const cardWidthForLayout = cardForLayout.offsetWidth;
    const cardHeightForLayout = cardForLayout.offsetHeight;
    let placementForLayout = 'dock';
    let leftForCard = Math.round((widthForLayout - cardWidthForLayout) / 2);
    let topForCard = Math.round(heightForLayout - cardHeightForLayout - 16);
    if (locatedForLayout.where === 'visible') {
      const rectForCard = locatedForLayout.rect;
      if (heightForLayout - rectForCard.bottom >= cardHeightForLayout + GAP_PX_FOR_PAGE_GUIDE + EDGE_PX_FOR_PAGE_GUIDE) {
        placementForLayout = 'below';
        topForCard = Math.round(rectForCard.bottom + GAP_PX_FOR_PAGE_GUIDE);
      } else if (rectForCard.top >= cardHeightForLayout + GAP_PX_FOR_PAGE_GUIDE + EDGE_PX_FOR_PAGE_GUIDE) {
        placementForLayout = 'above';
        topForCard = Math.round(rectForCard.top - GAP_PX_FOR_PAGE_GUIDE - cardHeightForLayout);
      }
      if (placementForLayout !== 'dock') {
        leftForCard = Math.round(Math.min(Math.max(rectForCard.left, EDGE_PX_FOR_PAGE_GUIDE), widthForLayout - cardWidthForLayout - EDGE_PX_FOR_PAGE_GUIDE));
        const caretXForLayout = Math.min(Math.max(rectForCard.left + rectForCard.width / 2 - leftForCard - 5, 14), cardWidthForLayout - 24);
        stepForLayout.caret.style.left = Math.round(caretXForLayout) + 'px';
      }
    }
    leftForCard = Math.max(EDGE_PX_FOR_PAGE_GUIDE, leftForCard);
    topForCard = Math.max(EDGE_PX_FOR_PAGE_GUIDE, topForCard);
    cardForLayout.classList.toggle('below', placementForLayout === 'below');
    cardForLayout.classList.toggle('above', placementForLayout === 'above');
    cardForLayout.style.left = leftForCard + 'px';
    cardForLayout.style.top = topForCard + 'px';
    if (!cardForLayout.classList.contains('placed')) cardForLayout.classList.add('placed');
  }

  function scheduleLayoutForPageGuide(stepForSchedule) {
    if (!stepForSchedule || stepForSchedule.frame) return;
    stepForSchedule.frame = globalScopeForPageGuide.requestAnimationFrame(function () {
      stepForSchedule.frame = 0;
      layoutForPageGuide(stepForSchedule);
    });
  }

  // ---- Following the page ----

  // A click or Enter in the extension's own UI (this card, the chat panel, a toast) is not the user
  // acting on the page. Every such host has an id starting "abchat-", and a closed root still puts
  // its host in the path.
  function isInExtensionUiForPageGuide(eventForUi) {
    const pathForUi = typeof eventForUi.composedPath === 'function' ? eventForUi.composedPath() : [];
    for (let indexForUi = 0; indexForUi < pathForUi.length; indexForUi++) {
      const idForUi = pathForUi[indexForUi] && pathForUi[indexForUi].id;
      if (typeof idForUi === 'string' && idForUi.indexOf('abchat-') === 0) return true;
    }
    return false;
  }

  // Whether a click on this element is the whole step: a button, a link, a box to tick, a menu item.
  function advancesOnClickForPageGuide(elForClick) {
    if (!elForClick || elForClick.nodeType !== 1) return false;
    const roleForClick = String(elForClick.getAttribute('role') || '').trim().toLowerCase();
    if (CLICK_ROLES_FOR_PAGE_GUIDE[roleForClick]) return true;
    if (roleForClick && roleForClick !== 'presentation' && roleForClick !== 'none') return false;
    const tagForClick = elForClick.tagName ? elForClick.tagName.toLowerCase() : '';
    if (tagForClick === 'a') return elForClick.hasAttribute('href');
    if (tagForClick === 'button' || tagForClick === 'summary') return true;
    if (tagForClick === 'input') return /^(button|submit|reset|image|checkbox|radio)$/i.test(String(elForClick.type || ''));
    return false;
  }

  // A click on a link that goes somewhere, or on a form's submit button, usually loads a page here or
  // in a new tab, and that page answers the chat instead.
  function mayLoadPageForPageGuide(elForLoad) {
    const tagForLoad = elForLoad && elForLoad.tagName ? elForLoad.tagName.toLowerCase() : '';
    if (tagForLoad === 'a') {
      const hrefForLoad = String(elForLoad.getAttribute('href') || '').trim();
      return !!hrefForLoad && hrefForLoad.charAt(0) !== '#' && !/^javascript:/i.test(hrefForLoad);
    }
    if (tagForLoad === 'button') {
      return String(elForLoad.getAttribute('type') || 'submit').toLowerCase() === 'submit' && !!elForLoad.form;
    }
    if (tagForLoad === 'input') return /^(submit|image)$/i.test(String(elForLoad.type || '')) && !!elForLoad.form;
    return false;
  }

  // { role, label } for the control a click landed on, or null. Named by agent/toolExec.js, the way
  // page_observe names controls, and never from a field's value.
  function clickedControlForPageGuide(eventForClicked) {
    const probeForClicked = probeForPageGuide();
    if (!probeForClicked || typeof probeForClicked.clickedControl !== 'function') return null;
    try { return probeForClicked.clickedControl(eventForClicked) || null; } catch (errForClicked) { return null; }
  }

  // At most the last few clicks, in the record's shape.
  function clicksFromForPageGuide(rawForClicks) {
    const rulesForClicks = rulesForPageGuide();
    if (rulesForClicks && typeof rulesForClicks.normalizeClicks === 'function') return rulesForClicks.normalizeClicks(rawForClicks);
    return [];
  }

  function clickEndsStepForPageGuide(stepForClick, eventForClick) {
    if (!stepForClick.hasTarget || stepForClick.resumed || stepForClick.sending || stepForClick.clickPending) return false;
    const elForClick = stepForClick.el;
    if (!elForClick || !elForClick.isConnected || !advancesOnClickForPageGuide(elForClick)) return false;
    const pathForClick = typeof eventForClick.composedPath === 'function' ? eventForClick.composedPath() : [];
    if (pathForClick.indexOf(elForClick) !== -1) return true;
    const targetForClick = eventForClick.target;
    return !!(targetForClick && targetForClick.nodeType === 1 && elForClick.contains(targetForClick));
  }

  // Resolves once nothing in the page changed for SETTLE_QUIET_MS, or after SETTLE_CAP_MS. The ring
  // and the card live in a shadow root, which an observer on the document does not see.
  function settleForPageGuide() {
    return new Promise(function (resolveForSettle) {
      let finishedForSettle = false;
      let quietTimerForSettle = 0;
      let observerForSettle = null;
      let capTimerForSettle = 0;
      const finishForSettle = function () {
        if (finishedForSettle) return;
        finishedForSettle = true;
        clearTimeout(quietTimerForSettle);
        clearTimeout(capTimerForSettle);
        try { if (observerForSettle) observerForSettle.disconnect(); } catch (errForDisconnect) { /* ignore */ }
        resolveForSettle();
      };
      try {
        observerForSettle = new MutationObserver(function () {
          clearTimeout(quietTimerForSettle);
          quietTimerForSettle = setTimeout(finishForSettle, SETTLE_QUIET_MS_FOR_PAGE_GUIDE);
        });
        observerForSettle.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      } catch (errForObserve) {
        observerForSettle = null;
      }
      quietTimerForSettle = setTimeout(finishForSettle, SETTLE_QUIET_MS_FOR_PAGE_GUIDE);
      capTimerForSettle = setTimeout(finishForSettle, SETTLE_CAP_MS_FOR_PAGE_GUIDE);
    });
  }

  // The click on the step's control ends the step, after any page it loads has had the chance to
  // answer instead (a load here clears the step on pagehide; a new tab moves it in the worker).
  async function onTargetClickForPageGuide(stepForClick, eventForClick) {
    stepForClick.clickPending = true;
    // Not throttled: the worker moves the step to a tab this click opens only after this.
    sendToWorkerForPageGuide({ action: 'guideStepTouch', chatId: stepForClick.chatId, onTarget: true });
    if (mayLoadPageForPageGuide(stepForClick.el)) {
      const deadlineForLoad = Date.now() + LOAD_WAIT_MS_FOR_PAGE_GUIDE;
      while (Date.now() < deadlineForLoad) {
        await sleepForPageGuide(100);
        if (stepForClick !== stepForPageGuide || stepForClick.sending) return;
      }
    }
    await settleForPageGuide();
    if (stepForClick !== stepForPageGuide || stepForClick.sending || isStaleForPageGuide()) return;
    const checkForClick = await sendToWorkerForPageGuide({ action: 'guideStepCheck', chatId: stepForClick.chatId });
    if (stepForClick !== stepForPageGuide || stepForClick.sending) return;
    if (checkForClick && checkForClick.moved === true) {
      clearForPageGuide('moved');
      return;
    }
    finishStepForPageGuide(stepForClick, 'clicked', 'Done');
  }

  function startTrackingForPageGuide(stepForTrack) {
    stepForTrack.onViewport = function () {
      if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
      scheduleLayoutForPageGuide(stepForTrack);
    };
    // Any page interaction while the step shows, so a load right after it reads as the user's doing.
    stepForTrack.onInteraction = function (eventForInteraction) {
      if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
      if (eventForInteraction.type === 'keydown' && eventForInteraction.key !== 'Enter') return;
      if (isInExtensionUiForPageGuide(eventForInteraction)) return;
      if (eventForInteraction.type === 'click' && clickEndsStepForPageGuide(stepForTrack, eventForInteraction)) {
        onTargetClickForPageGuide(stepForTrack, eventForInteraction);
      }
      const nowForTouch = Date.now();
      stepForTrack.lastInteractionAt = nowForTouch;
      // A step with no control to point at: what the user clicked tells the agent where they went.
      // Sent at once, past the throttle, so a click that loads a page reaches the worker's record.
      const clickedForTrack = eventForInteraction.type === 'click' && !stepForTrack.hasTarget && !stepForTrack.sending
        ? clickedControlForPageGuide(eventForInteraction) : null;
      if (clickedForTrack) {
        stepForTrack.clicks = clicksFromForPageGuide(stepForTrack.clicks.concat([clickedForTrack]));
        stepForTrack.lastTouchSentAt = nowForTouch;
        sendToWorkerForPageGuide({ action: 'guideStepTouch', chatId: stepForTrack.chatId, click: clickedForTrack });
        return;
      }
      // Per step: the worker's record starts with no touch, so a new step's first one always goes.
      if (nowForTouch - stepForTrack.lastTouchSentAt < TOUCH_THROTTLE_MS_FOR_PAGE_GUIDE) return;
      stepForTrack.lastTouchSentAt = nowForTouch;
      sendToWorkerForPageGuide({ action: 'guideStepTouch', chatId: stepForTrack.chatId });
    };
    globalScopeForPageGuide.addEventListener('scroll', stepForTrack.onViewport, { capture: true, passive: true });
    globalScopeForPageGuide.addEventListener('resize', stepForTrack.onViewport, { passive: true });
    document.addEventListener('click', stepForTrack.onInteraction, true);
    document.addEventListener('submit', stepForTrack.onInteraction, true);
    document.addEventListener('keydown', stepForTrack.onInteraction, true);
    stepForTrack.modalCount = modalDialogCountForPageGuide();
    stepForTrack.timer = setInterval(function () {
      if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
      if (!stepForTrack.host || !stepForTrack.host.isConnected) {
        // The page removed the host (a full rewrite of <html>). Put it back.
        if (stepForTrack.host) (document.documentElement || document.body).appendChild(stepForTrack.host);
        raiseHostForPageGuide(stepForTrack);
      }
      const modalCountNowForTrack = modalDialogCountForPageGuide();
      if (modalCountNowForTrack > stepForTrack.modalCount) raiseHostForPageGuide(stepForTrack);
      stepForTrack.modalCount = modalCountNowForTrack;
      scheduleLayoutForPageGuide(stepForTrack);
    }, CHECK_INTERVAL_MS_FOR_PAGE_GUIDE);
  }

  function stopTrackingForPageGuide(stepForStop) {
    if (stepForStop.timer) { clearInterval(stepForStop.timer); stepForStop.timer = 0; }
    if (stepForStop.frame) {
      try { globalScopeForPageGuide.cancelAnimationFrame(stepForStop.frame); } catch (errForFrame) { /* ignore */ }
      stepForStop.frame = 0;
    }
    if (stepForStop.onViewport) {
      globalScopeForPageGuide.removeEventListener('scroll', stepForStop.onViewport, { capture: true });
      globalScopeForPageGuide.removeEventListener('resize', stepForStop.onViewport);
      stepForStop.onViewport = null;
    }
    if (stepForStop.onInteraction) {
      document.removeEventListener('click', stepForStop.onInteraction, true);
      document.removeEventListener('submit', stepForStop.onInteraction, true);
      document.removeEventListener('keydown', stepForStop.onInteraction, true);
      stepForStop.onInteraction = null;
    }
  }

  function removeHostForPageGuide(stepForRemove) {
    const hostForRemove = stepForRemove.host;
    stepForRemove.host = null;
    if (!hostForRemove) return;
    try { if (typeof hostForRemove.hidePopover === 'function' && hostForRemove.matches(':popover-open')) hostForRemove.hidePopover(); } catch (errForHide) { /* ignore */ }
    if (hostForRemove.parentNode) hostForRemove.parentNode.removeChild(hostForRemove);
  }

  // ---- Showing and ending a step ----

  // options: { chatId, runId, toolCallId, instruction, target, el, relocate, destructive, guideMe }, and
  // for a step carried over a page load { resumed: true, before, startedAt, target, hidPanel }. A step
  // handed over from a copy this one replaced passes { carried: true, before, startedAt,
  // signatureBefore, hidPanel } with its element. Returns { ok }.
  function showForPageGuide(optionsForShow) {
    const optsForShow = optionsForShow || {};
    if (globalScopeForPageGuide.top !== globalScopeForPageGuide) return { ok: false, error: 'A step can only be shown in the page itself, not in an embedded frame.' };
    if (!document.documentElement) return { ok: false, error: 'No document available.' };
    const chatIdForShow = Number(optsForShow.chatId);
    if (!Number.isFinite(chatIdForShow) || chatIdForShow <= 0) return { ok: false, error: 'A step needs the chat it belongs to.' };
    const instructionForShow = String(optsForShow.instruction || '').trim();
    if (!instructionForShow) return { ok: false, error: 'A step needs an instruction.' };

    const previousForShow = stepForPageGuide;
    const waitingBeforeShow = waitingForPageGuide;
    const panelAlreadyHiddenForShow = !!(previousForShow && previousForShow.hidPanel) || !!(waitingBeforeShow && waitingBeforeShow.hidPanel);
    if (previousForShow) clearForPageGuide('replaced');
    // The next step of a walkthrough takes the waiting card's place, and the panel stays where it is.
    if (waitingBeforeShow) endWaitingForPageGuide(false);

    const probeForShow = probeForPageGuide();
    const elForShow = optsForShow.el || null;
    const carriedForShow = optsForShow.resumed === true || optsForShow.carried === true;
    const stepForShow = {
      chatId: chatIdForShow,
      runId: optsForShow.runId != null ? optsForShow.runId : null,
      toolCallId: optsForShow.toolCallId != null ? optsForShow.toolCallId : null,
      instruction: instructionForShow,
      target: String(optsForShow.target || ''),
      hasTarget: !!elForShow,
      el: elForShow,
      relocate: typeof optsForShow.relocate === 'function' ? optsForShow.relocate : null,
      destructive: optsForShow.destructive === true,
      guideMe: optsForShow.guideMe === true,
      resumed: optsForShow.resumed === true,
      before: carriedForShow && optsForShow.before ? optsForShow.before : vitalsNowForPageGuide(),
      startedAt: carriedForShow && Number.isFinite(Number(optsForShow.startedAt)) ? Number(optsForShow.startedAt) : Date.now(),
      signatureBefore: optsForShow.carried === true && typeof optsForShow.signatureBefore === 'string' ? optsForShow.signatureBefore : '',
      hidPanel: panelAlreadyHiddenForShow,
      lastInteractionAt: 0,
      lastTouchSentAt: 0,
      // Controls clicked while a step with no control to point at shows, carried over a page load.
      clicks: carriedForShow ? clicksFromForPageGuide(optsForShow.clicks) : [],
      clickPending: false,
      sending: false
    };
    if (elForShow && !stepForShow.signatureBefore && probeForShow && typeof probeForShow.signature === 'function') {
      try { stepForShow.signatureBefore = probeForShow.signature(elForShow) || ''; } catch (errForSignature) { stepForShow.signatureBefore = ''; }
    }
    stepForPageGuide = stepForShow;
    buildHostForPageGuide(stepForShow);
    layoutForPageGuide(stepForShow);
    movePanelAsideForPageGuide(stepForShow);
    // A step carried over a page load or from a replaced copy keeps its first showing's record that
    // it closed the panel, so Stop, Done or a message brings the panel back here too. Set after the
    // move aside, so a panel this page opened anyway still moves out of the card's way.
    if (carriedForShow && optsForShow.hidPanel === true) stepForShow.hidPanel = true;
    startTrackingForPageGuide(stepForShow);
    sendToWorkerForPageGuide({
      action: 'guideStepSet',
      step: {
        chatId: stepForShow.chatId,
        instruction: stepForShow.instruction,
        target: stepForShow.target,
        before: stepForShow.before,
        startedAt: stepForShow.startedAt,
        hidPanel: stepForShow.hidPanel,
        guideMe: stepForShow.guideMe,
        clicks: stepForShow.clicks
      }
    });
    return { ok: true, on_screen: !!stepForShow.ringRect || !stepForShow.hasTarget, panel_hidden: stepForShow.hidPanel };
  }

  // reason: 'done', 'clicked', 'stop' or 'message' when the user ended it, 'replaced' when a new step
  // takes its place, 'moved' when the worker moved it to a tab the step's click opened, 'pagehide'
  // and 'teardown' when this document or this copy goes. Only the first group tells the worker,
  // since a step left by a page load is the next document's to pick up. With Guide me on, Done and
  // a click leave the panel closed for the waiting card, which brings it back when it goes.
  function clearForPageGuide(reasonForClear) {
    const stepForClear = stepForPageGuide;
    if (!stepForClear) return false;
    stepForPageGuide = null;
    stopTrackingForPageGuide(stepForClear);
    removeHostForPageGuide(stepForClear);
    const endedByUserForClear = reasonForClear === 'done' || reasonForClear === 'clicked'
      || reasonForClear === 'stop' || reasonForClear === 'message';
    if (endedByUserForClear) {
      sendToWorkerForPageGuide({ action: 'guideStepClear', chatId: stepForClear.chatId });
      const waitsForNextForClear = stepForClear.guideMe && (reasonForClear === 'done' || reasonForClear === 'clicked');
      if (!waitsForNextForClear) restorePanelForPageGuide(stepForClear);
    }
    // 'moved' leaves the panel alone: its open state is shared by every tab, and the tab the step
    // moved to opens it when it answers or when its waiting card goes.
    return true;
  }

  // ---- Between two steps of a walkthrough ----

  function buildWaitingHostForPageGuide(waitingForHost) {
    const hostForWaiting = document.createElement('div');
    hostForWaiting.id = HOST_ID_FOR_PAGE_GUIDE;
    [
      ['position', 'fixed'], ['inset', 'auto'], ['top', '0'], ['left', '0'], ['width', '0'], ['height', '0'],
      ['margin', '0'], ['padding', '0'], ['border', '0'], ['background', 'transparent'], ['overflow', 'visible'],
      ['display', 'block'], ['pointer-events', 'none'], ['z-index', '2147483647'], ['color-scheme', 'normal']
    ].forEach(function (pairForWaiting) { hostForWaiting.style.setProperty(pairForWaiting[0], pairForWaiting[1], 'important'); });
    const shadowForWaiting = hostForWaiting.attachShadow({ mode: 'closed' });
    const styleForWaiting = document.createElement('style');
    styleForWaiting.textContent = cssForPageGuide;
    shadowForWaiting.appendChild(styleForWaiting);
    const cardForWaiting = document.createElement('div');
    cardForWaiting.className = 'card waiting';
    cardForWaiting.dataset.theme = themeForPageGuide();
    cardForWaiting.setAttribute('role', 'status');
    const eyebrowForWaiting = document.createElement('p');
    eyebrowForWaiting.className = 'eyebrow';
    const dotForWaiting = document.createElement('span');
    dotForWaiting.className = 'dot';
    eyebrowForWaiting.appendChild(dotForWaiting);
    eyebrowForWaiting.appendChild(document.createTextNode('Guide me'));
    cardForWaiting.appendChild(eyebrowForWaiting);
    const textForWaiting = document.createElement('p');
    textForWaiting.className = 'text';
    textForWaiting.textContent = 'Finding the next step…';
    cardForWaiting.appendChild(textForWaiting);
    const actionsForWaiting = document.createElement('div');
    actionsForWaiting.className = 'actions';
    const openChatForWaiting = document.createElement('button');
    openChatForWaiting.type = 'button';
    openChatForWaiting.className = 'secondary';
    openChatForWaiting.textContent = 'Open chat';
    openChatForWaiting.title = 'Show the chat. The next step still comes here.';
    actionsForWaiting.appendChild(openChatForWaiting);
    cardForWaiting.appendChild(actionsForWaiting);
    shadowForWaiting.appendChild(cardForWaiting);
    openChatForWaiting.addEventListener('click', function () {
      if (waitingForHost !== waitingForPageGuide) return;
      endWaitingForPageGuide(true);
    });
    waitingForHost.host = hostForWaiting;
    waitingForHost.card = cardForWaiting;
    waitingForHost.button = openChatForWaiting;
    (document.documentElement || document.body).appendChild(hostForWaiting);
    raiseHostForPageGuide(waitingForHost);
    placeWaitingCardForPageGuide(waitingForHost);
  }

  function placeWaitingCardForPageGuide(waitingForPlace) {
    const cardForPlace = waitingForPlace.card;
    if (!cardForPlace) return;
    const widthForPlace = document.documentElement.clientWidth || globalScopeForPageGuide.innerWidth;
    const heightForPlace = document.documentElement.clientHeight || globalScopeForPageGuide.innerHeight;
    cardForPlace.style.left = Math.max(EDGE_PX_FOR_PAGE_GUIDE, Math.round((widthForPlace - cardForPlace.offsetWidth) / 2)) + 'px';
    cardForPlace.style.top = Math.max(EDGE_PX_FOR_PAGE_GUIDE, Math.round(heightForPlace - cardForPlace.offsetHeight - 16)) + 'px';
    if (!cardForPlace.classList.contains('placed')) cardForPlace.classList.add('placed');
  }

  // Shown when a Guide me step ends by Done or a click, until the run the answer started shows the
  // next step here (show() replaces it) or ends without one (the panel comes back on the chat).
  function startWaitingForPageGuide(chatIdForWaiting, hidPanelForWaiting) {
    if (waitingForPageGuide) endWaitingForPageGuide(false);
    if (globalScopeForPageGuide.top !== globalScopeForPageGuide || !document.documentElement) return;
    const waitingForStart = {
      chatId: Number(chatIdForWaiting),
      hidPanel: hidPanelForWaiting === true,
      startedAt: Date.now(),
      answeredAt: 0,
      sawRun: false,
      host: null,
      card: null,
      timer: 0
    };
    waitingForPageGuide = waitingForStart;
    buildWaitingHostForPageGuide(waitingForStart);
    waitingForStart.onResize = function () {
      if (waitingForStart === waitingForPageGuide) placeWaitingCardForPageGuide(waitingForStart);
    };
    globalScopeForPageGuide.addEventListener('resize', waitingForStart.onResize, { passive: true });
    waitingForStart.timer = setInterval(function () {
      if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
      if (waitingForStart !== waitingForPageGuide) return;
      const nowForWaiting = Date.now();
      if (nowForWaiting - waitingForStart.startedAt > WAIT_MAX_MS_FOR_PAGE_GUIDE) { endWaitingForPageGuide(true); return; }
      // Judged only once the answer has started its run, so the run that showed the step, which
      // may still be ending, is not taken for it.
      if (!waitingForStart.answeredAt) return;
      const runtimeForWaiting = (namespaceForPageGuide().ui || {}).panelRuntime;
      const activeForWaiting = runtimeForWaiting && typeof runtimeForWaiting.isChatRunActive === 'function'
        ? runtimeForWaiting.isChatRunActive(waitingForStart.chatId) === true
        : false;
      if (activeForWaiting) {
        waitingForStart.sawRun = true;
        return;
      }
      if (waitingForStart.sawRun || nowForWaiting - waitingForStart.answeredAt > WAIT_RUN_START_MS_FOR_PAGE_GUIDE) {
        endWaitingForPageGuide(true);
      }
    }, CHECK_INTERVAL_MS_FOR_PAGE_GUIDE);
  }

  // The answer went out (ok) or could not (the card goes and the panel comes back at once).
  function noteAnsweredForPageGuide(chatIdForAnswered, okForAnswered) {
    const waitingForAnswered = waitingForPageGuide;
    if (!waitingForAnswered || waitingForAnswered.chatId !== Number(chatIdForAnswered)) return;
    if (!okForAnswered) { endWaitingForPageGuide(true); return; }
    waitingForAnswered.answeredAt = Date.now();
  }

  // showChat: the run ended without a next step, or the user asked for the chat, so the panel comes
  // back on it. Without it (a new step took over, the page went), nothing else changes.
  function endWaitingForPageGuide(showChatForEnd) {
    const waitingForEnd = waitingForPageGuide;
    if (!waitingForEnd) return false;
    waitingForPageGuide = null;
    if (waitingForEnd.timer) { clearInterval(waitingForEnd.timer); waitingForEnd.timer = 0; }
    if (waitingForEnd.onResize) {
      globalScopeForPageGuide.removeEventListener('resize', waitingForEnd.onResize);
      waitingForEnd.onResize = null;
    }
    removeHostForPageGuide(waitingForEnd);
    if (showChatForEnd) {
      restorePanelForPageGuide(waitingForEnd);
      const runtimeForEnd = (namespaceForPageGuide().ui || {}).panelRuntime;
      if (runtimeForEnd && typeof runtimeForEnd.followRun === 'function') {
        try { runtimeForEnd.followRun(waitingForEnd.chatId, { forceOpen: true }); } catch (errForFollow) { /* the restore above still shows the panel */ }
      }
    }
    return true;
  }

  // The comparison for the reply that ends a step. how: 'done', 'message' or 'navigated'.
  function buildOutcomeForPageGuide(stepForOutcome, howForOutcome) {
    const rulesForOutcome = rulesForPageGuide();
    if (!rulesForOutcome) return null;
    const probeForOutcome = probeForPageGuide();
    let targetNowForOutcome = 'none';
    let fieldNowForOutcome = '';
    if (stepForOutcome.resumed) {
      targetNowForOutcome = stepForOutcome.target ? 'gone' : 'none';
    } else if (stepForOutcome.hasTarget) {
      const locatedForOutcome = locateTargetForPageGuide(stepForOutcome);
      const elForOutcome = stepForOutcome.el;
      if (locatedForOutcome.where === 'gone') {
        targetNowForOutcome = 'gone';
      } else if (locatedForOutcome.where === 'hidden') {
        targetNowForOutcome = 'hidden';
      } else {
        let signatureNowForOutcome = '';
        try { signatureNowForOutcome = probeForOutcome && elForOutcome ? (probeForOutcome.signature(elForOutcome) || '') : ''; } catch (errForSig) { signatureNowForOutcome = ''; }
        targetNowForOutcome = signatureNowForOutcome && signatureNowForOutcome !== stepForOutcome.signatureBefore ? 'changed' : 'same';
      }
      if (elForOutcome && elForOutcome.isConnected && probeForOutcome && typeof probeForOutcome.fieldState === 'function') {
        try { fieldNowForOutcome = probeForOutcome.fieldState(elForOutcome) || ''; } catch (errForField) { fieldNowForOutcome = ''; }
      }
    }
    return rulesForOutcome.buildGuideStep({
      how: howForOutcome,
      instruction: stepForOutcome.instruction,
      target: stepForOutcome.target,
      before: stepForOutcome.before,
      after: vitalsNowForPageGuide(),
      targetNow: targetNowForOutcome,
      fieldNow: fieldNowForOutcome,
      startedAt: stepForOutcome.startedAt,
      endedAt: Date.now(),
      clicks: stepForOutcome.clicks
    });
  }

  // For a message the user sends from this tab's composer while a step for that chat shows: the
  // comparison to save on it, and the step goes. null when no step for the chat is showing.
  function takeOutcomeForPageGuide(chatIdForTake, howForTake) {
    const stepForTake = stepForPageGuide;
    if (!stepForTake || Number(stepForTake.chatId) !== Number(chatIdForTake)) return null;
    const outcomeForTake = buildOutcomeForPageGuide(stepForTake, howForTake || 'message');
    clearForPageGuide('message');
    return outcomeForTake;
  }

  async function waitForPanelRuntimeForPageGuide(timeoutForWait) {
    const controllerForWait = panelControllerForPageGuide();
    if (controllerForWait && typeof controllerForWait.ensureReady === 'function') {
      try { controllerForWait.ensureReady(); } catch (errForReady) { /* polled below */ }
    }
    const deadlineForWait = Date.now() + timeoutForWait;
    for (;;) {
      if (isStaleForPageGuide()) return null;
      const runtimeForWait = (namespaceForPageGuide().ui || {}).panelRuntime;
      if (runtimeForWait && typeof runtimeForWait.isRuntimeReady === 'function' && runtimeForWait.isRuntimeReady()
          && typeof runtimeForWait.sendGuideStepReply === 'function') {
        return runtimeForWait;
      }
      if (Date.now() >= deadlineForWait) return null;
      await sleepForPageGuide(250);
    }
  }

  function toastForPageGuide(textForToast) {
    const toastForGuide = (namespaceForPageGuide().ui || {}).toast;
    if (toastForGuide && typeof toastForGuide.show === 'function') toastForGuide.show(textForToast, { durationMs: 6000 });
  }

  // Answers the chat for a step that ended. The step is already off the page, so a failure is told
  // in a toast, and the user can still write in the chat.
  // Resolves true once the reply is in the chat and its run has started. options.openPanel opens the
  // panel on the chat; a Guide me step leaves it closed for the waiting card.
  async function answerChatForPageGuide(chatIdForAnswer, textForAnswer, outcomeForAnswer, optionsForAnswer) {
    const runtimeForAnswer = await waitForPanelRuntimeForPageGuide(RUNTIME_WAIT_MS_FOR_PAGE_GUIDE);
    if (!runtimeForAnswer) {
      toastForPageGuide('The chat is not ready in this tab. Tell the assistant in the chat that the step is done.');
      return false;
    }
    const openPanelForAnswer = !(optionsForAnswer && optionsForAnswer.openPanel === false);
    let resultForAnswer = null;
    try {
      resultForAnswer = await runtimeForAnswer.sendGuideStepReply(chatIdForAnswer, textForAnswer, outcomeForAnswer, { openPanel: openPanelForAnswer });
    } catch (errForAnswer) {
      resultForAnswer = { ok: false, error: (errForAnswer && errForAnswer.message) || 'The reply could not be sent.' };
    }
    if (!resultForAnswer || resultForAnswer.ok !== true) {
      toastForPageGuide((resultForAnswer && resultForAnswer.error) || 'The reply could not be sent. Tell the assistant in the chat that the step is done.');
      return false;
    }
    return true;
  }

  // Ends a step the user finished (Done, or a click on its control) and answers the chat. Without
  // Guide me, the panel comes back so the reply is seen even when sending fails; with it, the
  // waiting card shows until the next step.
  function finishStepForPageGuide(stepForFinish, howForFinish, textForFinish) {
    if (stepForFinish !== stepForPageGuide || stepForFinish.sending) return;
    stepForFinish.sending = true;
    const outcomeForFinish = buildOutcomeForPageGuide(stepForFinish, howForFinish);
    const guideMeForFinish = stepForFinish.guideMe === true;
    const hidPanelForFinish = stepForFinish.hidPanel === true;
    clearForPageGuide(howForFinish === 'clicked' ? 'clicked' : 'done');
    if (guideMeForFinish) startWaitingForPageGuide(stepForFinish.chatId, hidPanelForFinish);
    answerChatForPageGuide(stepForFinish.chatId, textForFinish, outcomeForFinish, { openPanel: !guideMeForFinish })
      .then(function (okForFinish) { if (guideMeForFinish) noteAnsweredForPageGuide(stepForFinish.chatId, okForFinish); });
  }

  function onDoneForPageGuide(stepForDone) {
    if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
    finishStepForPageGuide(stepForDone, stepForDone.resumed ? 'navigated' : 'done', stepForDone.resumed ? 'Continue' : 'Done');
  }

  function onShowForPageGuide(stepForShowMe) {
    if (stepForShowMe !== stepForPageGuide || !stepForShowMe.el || !stepForShowMe.el.isConnected) return;
    try { stepForShowMe.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }); } catch (errForShowMe) {
      try { stepForShowMe.el.scrollIntoView(); } catch (errForPlain) { /* nothing to scroll */ }
    }
  }

  // Opens the chat so the user can say what is wrong. The step stays, and the message they send from
  // this tab carries the comparison like Done would.
  function onStuckForPageGuide(stepForStuck) {
    if (isStaleForPageGuide()) { teardownForPageGuide(); return; }
    if (stepForStuck !== stepForPageGuide) return;
    const runtimeForStuck = (namespaceForPageGuide().ui || {}).panelRuntime;
    if (runtimeForStuck && typeof runtimeForStuck.followRun === 'function') {
      runtimeForStuck.followRun(stepForStuck.chatId, { forceOpen: true });
    } else {
      restorePanelForPageGuide(stepForStuck);
    }
    stepForStuck.hidPanel = false;
    stepForStuck.stuckHint = 'Write to the assistant in the chat. Your message will say how the page looks now.';
    scheduleLayoutForPageGuide(stepForStuck);
  }

  function onStopForPageGuide(stepForStop) {
    if (stepForStop !== stepForPageGuide) return;
    clearForPageGuide('stop');
  }

  // ---- Across a page load ----

  // A step the previous document left: answers the chat when the user's own action loaded this page,
  // else shows the card asking whether to go on.
  async function resumeFromWorkerForPageGuide() {
    if (isStaleForPageGuide() || globalScopeForPageGuide.top !== globalScopeForPageGuide) return;
    const responseForResume = await sendToWorkerForPageGuide({ action: 'guideStepTakePending' });
    const pendingForResume = responseForResume && responseForResume.ok === true ? responseForResume.step : null;
    if (!pendingForResume || !Number.isFinite(Number(pendingForResume.chatId))) return;
    if (stepForPageGuide) return;
    const rulesForResume = rulesForPageGuide();
    if (!rulesForResume) return;
    const touchedRecentlyForResume = Number(pendingForResume.touchedAt) > 0
      && Date.now() - Number(pendingForResume.touchedAt) <= INTERACTION_WINDOW_MS_FOR_PAGE_GUIDE;
    const guideMeForResume = pendingForResume.guideMe === true;
    if (touchedRecentlyForResume) {
      const outcomeForResume = rulesForResume.buildGuideStep({
        how: 'navigated',
        instruction: pendingForResume.instruction,
        target: pendingForResume.target,
        before: pendingForResume.before,
        after: vitalsNowForPageGuide(),
        targetNow: pendingForResume.target ? 'gone' : 'none',
        fieldNow: '',
        startedAt: pendingForResume.startedAt,
        endedAt: Date.now(),
        // The worker moved the step here from the tab whose click opened this one.
        newTab: Number(pendingForResume.movedFrom) > 0,
        clicks: pendingForResume.clicks
      });
      const chatIdForResume = Number(pendingForResume.chatId);
      if (guideMeForResume) startWaitingForPageGuide(chatIdForResume, false);
      const okForResume = await answerChatForPageGuide(chatIdForResume, 'Continue', outcomeForResume, { openPanel: !guideMeForResume });
      if (guideMeForResume) noteAnsweredForPageGuide(chatIdForResume, okForResume);
      return;
    }
    showForPageGuide({
      chatId: Number(pendingForResume.chatId),
      instruction: pendingForResume.instruction,
      target: pendingForResume.target,
      resumed: true,
      before: pendingForResume.before,
      startedAt: pendingForResume.startedAt,
      hidPanel: pendingForResume.hidPanel === true,
      guideMe: guideMeForResume,
      clicks: pendingForResume.clicks
    });
  }

  function bindPageListenersForPageGuide() {
    if (pageListenersBoundForPageGuide) return;
    pageListenersBoundForPageGuide = true;
    const onPageHideForPageGuide = function () {
      if (isStaleForPageGuide()) {
        globalScopeForPageGuide.removeEventListener('pagehide', onPageHideForPageGuide);
        return;
      }
      clearForPageGuide('pagehide');
      endWaitingForPageGuide(false);
    };
    const onPageShowForPageGuide = function (eventForPageShow) {
      if (isStaleForPageGuide()) {
        globalScopeForPageGuide.removeEventListener('pageshow', onPageShowForPageGuide);
        return;
      }
      // Back from the back-forward cache: the step this page showed went on pagehide, and the worker
      // may still hold it if no page in between picked it up.
      if (eventForPageShow && eventForPageShow.persisted) resumeFromWorkerForPageGuide();
    };
    globalScopeForPageGuide.addEventListener('pagehide', onPageHideForPageGuide);
    globalScopeForPageGuide.addEventListener('pageshow', onPageShowForPageGuide);
  }

  // Called from content/staleCopyRelease.js when this copy is released after an extension reload,
  // and from this file's own stale checks when a newer copy took over.
  function teardownForPageGuide() {
    const stepForTeardown = stepForPageGuide;
    clearForPageGuide('teardown');
    endWaitingForPageGuide(false);
    handOverForPageGuide(stepForTeardown);
  }

  // A second copy loaded into this same world (the worker loads one when the manifest's copy is
  // more than 5 seconds late) replaces this one, and found nothing in the worker, since this copy
  // had taken the step. Its module is in this world's namespace, so the step goes to it, element
  // and all. After an extension reload the new copy is in another world and the worker's store is
  // empty, so the step ends there.
  function handOverForPageGuide(stepForHandOver) {
    if (!stepForHandOver) return;
    try {
      if (!chrome.runtime || !chrome.runtime.id) return;
    } catch (errForHandOver) {
      return;
    }
    const currentForHandOver = (globalScopeForPageGuide.ABChatContent || {}).pageGuide;
    if (!currentForHandOver || currentForHandOver === moduleForPageGuide || typeof currentForHandOver.show !== 'function') return;
    if (typeof currentForHandOver.hasStep === 'function' && currentForHandOver.hasStep()) return;
    try {
      currentForHandOver.show({
        chatId: stepForHandOver.chatId,
        runId: stepForHandOver.runId,
        toolCallId: stepForHandOver.toolCallId,
        instruction: stepForHandOver.instruction,
        target: stepForHandOver.target,
        el: stepForHandOver.el && stepForHandOver.el.isConnected ? stepForHandOver.el : null,
        relocate: stepForHandOver.relocate,
        destructive: stepForHandOver.destructive,
        guideMe: stepForHandOver.guideMe,
        resumed: stepForHandOver.resumed,
        carried: true,
        hidPanel: stepForHandOver.hidPanel === true,
        before: stepForHandOver.before,
        startedAt: stepForHandOver.startedAt,
        signatureBefore: stepForHandOver.signatureBefore,
        clicks: stepForHandOver.clicks
      });
    } catch (errForShowHandOver) { /* the step ends here */ }
  }

  function boxOfForPageGuide(elForBox) {
    if (!elForBox || !elForBox.isConnected) return null;
    const rectForBox = elForBox.getBoundingClientRect();
    if (rectForBox.width <= 0 && rectForBox.height <= 0) return null;
    return { left: Math.round(rectForBox.left), top: Math.round(rectForBox.top), width: Math.round(rectForBox.width), height: Math.round(rectForBox.height) };
  }

  // What the closed root holds, for the browser tests and for debugging from the extension's world.
  // Reads only; null when no step shows.
  function inspectForPageGuide() {
    const stepForInspect = stepForPageGuide;
    if (!stepForInspect || !stepForInspect.card) return null;
    const cardForInspect = stepForInspect.card;
    return {
      chatId: stepForInspect.chatId,
      instruction: stepForInspect.instruction,
      target: stepForInspect.target,
      resumed: stepForInspect.resumed,
      destructive: stepForInspect.destructive,
      hidPanel: stepForInspect.hidPanel,
      theme: cardForInspect.dataset.theme || '',
      topLayer: !!(stepForInspect.host && typeof stepForInspect.host.matches === 'function' && (function () {
        try { return stepForInspect.host.matches(':popover-open'); } catch (errForMatch) { return false; }
      })()),
      ring: stepForInspect.ring && stepForInspect.ring.classList.contains('on') ? boxOfForPageGuide(stepForInspect.ring) : null,
      card: boxOfForPageGuide(cardForInspect),
      placement: cardForInspect.classList.contains('below') ? 'below' : (cardForInspect.classList.contains('above') ? 'above' : 'dock'),
      hint: stepForInspect.hintText || '',
      text: cardForInspect.querySelector('.text') ? cardForInspect.querySelector('.text').textContent : '',
      buttons: {
        done: boxOfForPageGuide(stepForInspect.buttons.done),
        show: stepForInspect.buttons.show.classList.contains('on') ? boxOfForPageGuide(stepForInspect.buttons.show) : null,
        stuck: boxOfForPageGuide(stepForInspect.buttons.stuck),
        stop: boxOfForPageGuide(stepForInspect.buttons.stop)
      },
      doneLabel: stepForInspect.buttons.done.textContent,
      guideMe: stepForInspect.guideMe,
      clicks: stepForInspect.clicks.slice()
    };
  }

  // The waiting card, for the browser tests: { chatId, text, card, button, hidPanel, answered, theme }, or null.
  function inspectWaitingForPageGuide() {
    const waitingForInspect = waitingForPageGuide;
    if (!waitingForInspect || !waitingForInspect.card) return null;
    return {
      chatId: waitingForInspect.chatId,
      text: waitingForInspect.card.querySelector('.text') ? waitingForInspect.card.querySelector('.text').textContent : '',
      card: boxOfForPageGuide(waitingForInspect.card),
      button: boxOfForPageGuide(waitingForInspect.button),
      hidPanel: waitingForInspect.hidPanel,
      answered: waitingForInspect.answeredAt > 0,
      theme: waitingForInspect.card.dataset.theme || ''
    };
  }

  const moduleForPageGuide = {
    show: showForPageGuide,
    clear: clearForPageGuide,
    inspect: inspectForPageGuide,
    inspectWaiting: inspectWaitingForPageGuide,
    takeOutcome: takeOutcomeForPageGuide,
    hasStep: function hasStepForPageGuide(chatIdForHas) {
      return !!stepForPageGuide && (chatIdForHas == null || Number(stepForPageGuide.chatId) === Number(chatIdForHas));
    },
    teardown: teardownForPageGuide
  };
  contentNamespaceForPageGuide.pageGuide = moduleForPageGuide;
  globalScopeForPageGuide.ABChatContent = contentNamespaceForPageGuide;

  if (globalScopeForPageGuide.top === globalScopeForPageGuide && typeof document !== 'undefined') {
    bindPageListenersForPageGuide();
    resumeFromWorkerForPageGuide();
  }
})();

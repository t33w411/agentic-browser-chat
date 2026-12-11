// Tips and fix hints: what they say, and when a tip is shown.
//
// Two kinds live here. A fix hint sits under an error notice in the chat and says how to get past
// that error; the agent loop names the error's kind (agent/apiErrorKinds.js) and saves it on the
// notice, and the panel looks it up in FIX_HINTS. Fix hints always show, whatever the tips setting.
// A tip sits in the empty chat state and points to a feature the user may not know. Tips follow
// the "Show tips" setting and the rules below.
//
// When a tip shows:
//   - Not in the first 24 hours after the first tip state is made, unless the tour was already done
//     by then (an existing user). The tour covers the first day.
//   - One tip per new chat: a tip is drawn when the empty chat state is in view and the last drawn
//     tip has been seen through a chat (consumed). Every tab shows the same current tip, so the
//     panel prewarming in many tabs never draws more than one.
//   - At most MAX_TIPS_PER_DAY draws a local day.
//   - A tip retires when dismissed, when its button is used, when its feature is used once, or after
//     MAX_SHOWS_PER_TIP draws. "Used" is a flag saved on first use, never a count of notes or tasks,
//     because the sample data fills those from the start.
//
// The state is one small object in chrome.storage.local (STATE_KEY), keyed by tip id and feature
// name, so it is no larger than this catalog. It is per device on purpose: settings sync, but a
// tip dismissed on one machine showing once on another costs nothing, and sync limits writes.
//
// Every button names a data-action routed by panelRuntime.js's delegated switch, and
// tests/panelHints.test.js fails when an action, a settings target, or a feature hook named here
// no longer exists, so a renamed feature breaks the build instead of leaving a tip that does
// nothing. Pure: no DOM and no chrome.*, so that test requires it from Node.
(function () {
  const globalScopeForHints = globalThis;
  const nsForHints = globalScopeForHints.ABChatContent || {};

  const STATE_KEY_FOR_HINTS = 'abchatTipState';
  const MAX_TIPS_PER_DAY_FOR_HINTS = 3;
  const MAX_SHOWS_PER_TIP_FOR_HINTS = 4;
  const QUIET_PERIOD_MS_FOR_HINTS = 24 * 60 * 60 * 1000;
  const MAX_SHOWS_STORED_FOR_HINTS = 99;

  const CHOOSE_MODEL_BUTTON_FOR_HINTS = { label: 'Choose model', action: 'toggle-model-picker' };

  // Keyed by the kinds agent/apiErrorKinds.js returns.
  const FIX_HINTS_FOR_HINTS = {
    'key-refused': {
      text: "OpenRouter didn't accept your API key. It may be mistyped, or it was deleted on openrouter.ai.",
      buttons: [{ label: 'Open API settings', action: 'open-settings-at', data: { target: 'settings-api-key-input' } }]
    },
    'out-of-credits': {
      text: 'Add credits on OpenRouter, or switch this chat to a free model.',
      buttons: [{ label: 'Add credits', href: 'https://openrouter.ai/settings/credits' }, CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'content-refused': {
      text: "The provider's content filter refused this message. Rewording it, or a model from another provider, usually gets past it.",
      buttons: [CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'free-data-policy': {
      text: "Your OpenRouter privacy settings don't allow this free model. Allow it there, or pick a paid model.",
      buttons: [{ label: 'Privacy settings', href: 'https://openrouter.ai/settings/privacy' }, CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'model-unavailable': {
      text: 'No provider can run this model right now. Try again in a few minutes, or pick another model.',
      buttons: [CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'rate-limited-free': {
      text: 'Free models allow only a few requests a minute and a daily total, and one message can use several. Wait a minute, or switch to a paid model.',
      buttons: [CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'provider-busy': {
      text: "The provider is busy or didn't answer. Send again in a minute, or pick another model.",
      buttons: [CHOOSE_MODEL_BUTTON_FOR_HINTS]
    },
    'context-too-long': {
      text: 'This chat is longer than the model can read. Type /compact to fold older messages into a summary, or start a new chat and attach this one as a Chat summary.',
      buttons: [{ label: 'Insert /compact', action: 'insert-compact-command' }]
    }
  };

  // In the order they are offered when show counts are equal. feature: the use that retires the
  // tip. requires: context flags that must be true for it to show; hideIf: flags that hide it.
  // {shortcut} and {clipDays} are filled from the context.
  const TIPS_FOR_HINTS = [
    {
      id: 'shortcut',
      text: 'Press {shortcut} to open or close this panel from any page.',
      button: { label: 'Change shortcut', action: 'open-settings-at', data: { target: 'settings-panel-shortcut-recorder' } },
      feature: 'shortcut',
      requires: ['shortcut']
    },
    {
      id: 'quick-question',
      text: 'Select text, right-click, and choose Quick Question about selection. You get a short answer that stays out of your chat list.',
      feature: 'quick-question'
    },
    {
      id: 'deep-research',
      text: 'For a question that needs several sources, turn on Deep research. The reply searches and reads before it answers.',
      button: { label: 'Turn on Deep research', action: 'toggle-research-mode' },
      feature: 'deep-research'
    },
    {
      id: 'make-files',
      text: 'Ask for a file instead of an answer. It can make a Word report, a PDF, a PowerPoint deck, an Excel sheet, a CSV or a web page.'
    },
    {
      id: 'page-actions',
      text: 'The assistant can click, type and fill in forms on this page. Ask it to do the task, not only explain it.'
    },
    {
      id: 'site-notes',
      text: "When a page action works, the assistant notes what it clicked and what the page did, and reads those notes the next time it's on that site. See or clear them in Settings.",
      button: { label: 'See site notes', action: 'open-settings-at', data: { target: 'settings-site-notes-row' } },
      requires: ['siteNotes']
    },
    {
      id: 'remember',
      text: 'Start a message with /remember to keep a fact or preference for every future chat.',
      button: { label: 'See memory', action: 'set-tab', data: { tab: 'memory' } },
      feature: 'remember'
    },
    {
      id: 'attach-tab',
      text: 'Ask about another open tab. + → Browser tab content attaches its text.',
      button: { label: 'Pick a tab', action: 'open-tab-picker' },
      feature: 'attach-tab'
    },
    {
      id: 'guide-me',
      text: 'Learning a site? Turn on Guide me and the assistant shows you each step on the page to click yourself.',
      button: { label: 'Turn on Guide me', action: 'toggle-guide-me' },
      feature: 'guide-me'
    },
    {
      id: 'selector',
      text: 'Want one part of the page, not all of it? Turn on the selector, then click that part to add it to the chat.',
      button: { label: 'Turn on selector', action: 'toggle-selector' },
      feature: 'selector'
    },
    {
      id: 'skills',
      text: 'Showed the assistant how to do a task? Ask it to save the steps as a skill, then run it any time by typing / and its name.',
      button: { label: 'Manage skills', action: 'set-tab', data: { tab: 'skills' } },
      feature: 'skills'
    },
    {
      id: 'macros',
      text: 'Do the same task on a site often? Have the assistant do it once, then choose Save as macro under its reply. After that it runs with one click, with no AI.',
      button: { label: 'Open Macros', action: 'set-tab', data: { tab: 'macros' } },
      feature: 'macros'
    },
    {
      id: 'attach-file',
      text: 'Attach PDF, Word, Excel, PowerPoint and CSV files, then ask about them.',
      button: { label: 'Upload a file', action: 'open-file-upload' },
      feature: 'attach-file'
    },
    {
      id: 'video',
      text: 'Attach a video or a sound file with + → Video or audio. The assistant can watch it, write out what is said, and cut it into a captioned Reel or Short.',
      button: { label: 'Attach a video', action: 'open-media-attach' },
      feature: 'video'
    },
    {
      id: 'choose-model',
      text: 'Each chat can use its own model, such as a cheap fast one for quick questions and a stronger one for hard work.',
      button: CHOOSE_MODEL_BUTTON_FOR_HINTS,
      feature: 'choose-model'
    },
    {
      id: 'page-layout',
      text: "Ask it to change how this page looks for you. It can sort a long list, hide a sidebar or make the text bigger. The site itself isn't changed, and you can undo it."
    },
    {
      id: 'save-images',
      text: 'Ask it to save the pictures on this page, or in one section of it, to your Downloads folder.'
    },
    {
      id: 'add-selection',
      text: 'Right-click selected text and choose Add selection to chat to quote it in your next message.',
      feature: 'add-selection'
    },
    {
      id: 'custom-instructions',
      text: 'Tell it once how you like answers (length, tone, language) in Custom instructions.',
      button: { label: 'Open Custom instructions', action: 'open-settings-at', data: { target: 'settings-agent-rules-input' } },
      feature: 'custom-instructions',
      hideIf: ['customInstructionsSet']
    },
    {
      id: 'word-edits',
      text: 'Attach a Word file and ask for changes or a PDF of it. Edits come back as a copy, with tracked changes if you ask.'
    },
    {
      id: 'screenshot',
      text: 'When a chart or layout matters, take a screenshot from the + menu so the assistant can see it.',
      button: { label: 'Take screenshot', action: 'capture-screenshot' },
      feature: 'screenshot',
      requires: ['vision']
    },
    {
      id: 'compact',
      text: 'Chat getting long? Type /compact to fold older messages into a summary, so each later message sends less.',
      feature: 'compact'
    },
    {
      id: 'attach-note',
      text: 'Attach a note so the assistant works from your own material.',
      button: { label: 'Pick a note', action: 'open-note-picker' },
      feature: 'attach-note'
    },
    {
      id: 'images',
      text: 'Ask it to draw or design an image. You choose the image model in Settings.',
      button: { label: 'Image model', action: 'open-settings-at', data: { target: 'settings-image-model-select' } }
    },
    {
      id: 'effort',
      text: 'Lower the reasoning effort for quick questions. Replies come faster and cost less.',
      button: { label: 'Reasoning effort', action: 'toggle-effort-menu' },
      feature: 'effort',
      requires: ['effort']
    },
    {
      id: 'calculate',
      text: 'For totals, dates and data work, ask it to calculate. It runs real code for exact answers instead of estimating.'
    },
    {
      id: 'clips',
      text: 'Right-click selected text and choose Save selection to clips to reuse it in later chats. Clips are deleted after {clipDays} unless you star them.',
      feature: 'clips'
    },
    {
      id: 'save-page',
      text: "Ask it to save part of this page, or all of it, as a note or a clip. The page's own text is copied as it is, so nothing is retyped or summarized by mistake."
    },
    {
      id: 'fork',
      text: 'Fork a chat from any message to try another direction and keep the original.',
      feature: 'fork'
    },
    {
      id: 'task-reminders',
      text: "Ask it to add a task with a reminder. Chrome notifies you when it's due."
    },
    {
      id: 'run-notice',
      text: 'Start a long task, then get on with other work. When the reply is ready or the assistant needs your answer, Chrome shows a notification.',
      requires: ['runNotice']
    },
    {
      id: 'quiz',
      text: "Ask for quiz questions from a page or note, then practise them in the Quiz tab. Answered questions come back when they're due.",
      button: { label: 'Open Quiz', action: 'set-tab', data: { tab: 'quiz' } }
    },
    {
      id: 'note-popout',
      text: 'Pop a note out into its own window to keep it open while you browse.',
      feature: 'note-popout'
    },
    {
      id: 'panel-mode',
      text: 'Shrink the panel to a floating bubble, or expand it to fill the window, with the buttons in the panel header.',
      feature: 'panel-mode'
    },
    {
      id: 'voice',
      text: 'Click the mic to speak your message instead of typing it.',
      feature: 'voice'
    },
    {
      id: 'read-aloud',
      text: 'Any reply can be read aloud with the button under it. Choose the voice in Settings.',
      button: { label: 'Read-aloud settings', action: 'open-settings-at', data: { target: 'settings-tts-engine-select' } },
      feature: 'read-aloud'
    }
  ];

  // A click on one of these data-actions counts as using the feature. Features used outside a
  // click (a right-click menu item, the shortcut, a slash command) are marked where that happens,
  // and CODE_FEATURES lists them so the test can check each hook is still there.
  const ACTION_FEATURES_FOR_HINTS = {
    'toggle-selector': 'selector',
    'toggle-guide-me': 'guide-me',
    'toggle-research-mode': 'deep-research',
    'open-tab-picker': 'attach-tab',
    'capture-screenshot': 'screenshot',
    'open-file-upload': 'attach-file',
    'open-media-attach': 'video',
    'open-note-picker': 'attach-note',
    'open-clip-picker': 'clips',
    'attach-clip-to-chat': 'clips',
    'save-chip-as-clip': 'clips',
    'memory-editor-save': 'remember',
    'skill-editor-save': 'skills',
    'save-agent-rules-btn': 'custom-instructions',
    'select-model': 'choose-model',
    'select-reasoning-effort': 'effort',
    'fork-chat-from-message': 'fork',
    'open-note-popout': 'note-popout',
    'set-mode': 'panel-mode',
    'toggle-voice-input': 'voice',
    'read-message-aloud': 'read-aloud',
    'record-panel-shortcut': 'shortcut',
    'send-inline-message': 'quick-question',
    'save-as-macro': 'macros',
    'macro-editor-save': 'macros',
    'macro-run': 'macros'
  };
  const CODE_FEATURES_FOR_HINTS = ['shortcut', 'quick-question', 'add-selection', 'clips', 'remember', 'skills', 'compact', 'macros'];

  const TIP_BY_ID_FOR_HINTS = {};
  TIPS_FOR_HINTS.forEach(function (tipForIndex) { TIP_BY_ID_FOR_HINTS[tipForIndex.id] = tipForIndex; });
  const KNOWN_FEATURES_FOR_HINTS = {};
  TIPS_FOR_HINTS.forEach(function (tipForFeature) { if (tipForFeature.feature) KNOWN_FEATURES_FOR_HINTS[tipForFeature.feature] = true; });

  // A local YYYY-MM-DD, so the daily limit turns over at the user's midnight, not UTC's.
  function localDayKeyForHints(nowForDay) {
    const dateForDay = new Date(Number(nowForDay) || 0);
    const monthForDay = String(dateForDay.getMonth() + 1).padStart(2, '0');
    const dayOfMonthForDay = String(dateForDay.getDate()).padStart(2, '0');
    return dateForDay.getFullYear() + '-' + monthForDay + '-' + dayOfMonthForDay;
  }

  // existingUser: the tour was already done when the state was first made, so there is no first
  // day to keep quiet.
  function createStateForHints(nowForCreate, existingUserForCreate) {
    return {
      firstSeenAt: existingUserForCreate ? 0 : (Number(nowForCreate) || 0),
      shows: {},
      used: {},
      dismissed: {},
      day: '',
      dayCount: 0,
      current: null,
      lastId: ''
    };
  }

  // Keeps only known tip ids and features, so a stored object from an older catalog cannot grow.
  // Returns null for a value that is not a state, so the caller makes a fresh one.
  function normalizeStateForHints(rawForNormalize) {
    if (!rawForNormalize || typeof rawForNormalize !== 'object' || Array.isArray(rawForNormalize)) return null;
    const stateForNormalize = createStateForHints(0, true);
    const firstSeenForNormalize = Number(rawForNormalize.firstSeenAt);
    stateForNormalize.firstSeenAt = Number.isFinite(firstSeenForNormalize) && firstSeenForNormalize > 0 ? firstSeenForNormalize : 0;
    const rawShowsForNormalize = rawForNormalize.shows && typeof rawForNormalize.shows === 'object' ? rawForNormalize.shows : {};
    Object.keys(rawShowsForNormalize).forEach(function (idForShows) {
      const countForShows = Math.floor(Number(rawShowsForNormalize[idForShows]));
      if (TIP_BY_ID_FOR_HINTS[idForShows] && countForShows > 0) {
        stateForNormalize.shows[idForShows] = Math.min(countForShows, MAX_SHOWS_STORED_FOR_HINTS);
      }
    });
    const rawUsedForNormalize = rawForNormalize.used && typeof rawForNormalize.used === 'object' ? rawForNormalize.used : {};
    Object.keys(rawUsedForNormalize).forEach(function (featureForUsed) {
      if (KNOWN_FEATURES_FOR_HINTS[featureForUsed] && rawUsedForNormalize[featureForUsed] === true) {
        stateForNormalize.used[featureForUsed] = true;
      }
    });
    const rawDismissedForNormalize = rawForNormalize.dismissed && typeof rawForNormalize.dismissed === 'object' ? rawForNormalize.dismissed : {};
    Object.keys(rawDismissedForNormalize).forEach(function (idForDismissed) {
      if (TIP_BY_ID_FOR_HINTS[idForDismissed] && rawDismissedForNormalize[idForDismissed] === true) {
        stateForNormalize.dismissed[idForDismissed] = true;
      }
    });
    stateForNormalize.day = typeof rawForNormalize.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawForNormalize.day) ? rawForNormalize.day : '';
    const dayCountForNormalize = Math.floor(Number(rawForNormalize.dayCount));
    stateForNormalize.dayCount = stateForNormalize.day && dayCountForNormalize > 0 ? Math.min(dayCountForNormalize, MAX_SHOWS_STORED_FOR_HINTS) : 0;
    const rawCurrentForNormalize = rawForNormalize.current;
    if (rawCurrentForNormalize && typeof rawCurrentForNormalize === 'object' && TIP_BY_ID_FOR_HINTS[rawCurrentForNormalize.id]) {
      stateForNormalize.current = { id: rawCurrentForNormalize.id, consumed: rawCurrentForNormalize.consumed === true };
    }
    stateForNormalize.lastId = TIP_BY_ID_FOR_HINTS[rawForNormalize.lastId] ? rawForNormalize.lastId : '';
    return stateForNormalize;
  }

  function cloneStateForHints(stateForClone) {
    return {
      firstSeenAt: stateForClone.firstSeenAt,
      shows: Object.assign({}, stateForClone.shows),
      used: Object.assign({}, stateForClone.used),
      dismissed: Object.assign({}, stateForClone.dismissed),
      day: stateForClone.day,
      dayCount: stateForClone.dayCount,
      current: stateForClone.current ? { id: stateForClone.current.id, consumed: stateForClone.current.consumed } : null,
      lastId: stateForClone.lastId
    };
  }

  // ctxForFit: { shortcut, vision, effort, customInstructionsSet, runNotice, siteNotes }, each truthy
  // or not. A flag a tip names must be set by the panel's buildTipContextForPanelRuntime, or a tip
  // that requires it never shows.
  function fitsContextForHints(tipForFit, ctxForFit) {
    const safeCtxForFit = ctxForFit || {};
    const requiresForFit = Array.isArray(tipForFit.requires) ? tipForFit.requires : [];
    const hideIfForFit = Array.isArray(tipForFit.hideIf) ? tipForFit.hideIf : [];
    return requiresForFit.every(function (flagForRequire) { return Boolean(safeCtxForFit[flagForRequire]); })
      && !hideIfForFit.some(function (flagForHide) { return Boolean(safeCtxForFit[flagForHide]); });
  }

  // Dismissed, its button used, or its feature used. The show limit is separate: a tip on its last
  // draw stays in view for that chat.
  function isClosedForHints(tipForClosed, stateForClosed) {
    if (stateForClosed.dismissed[tipForClosed.id]) return true;
    return Boolean(tipForClosed.feature && stateForClosed.used[tipForClosed.feature]);
  }

  function isEligibleForHints(tipForEligible, stateForEligible, ctxForEligible) {
    if (isClosedForHints(tipForEligible, stateForEligible)) return false;
    if ((stateForEligible.shows[tipForEligible.id] || 0) >= MAX_SHOWS_PER_TIP_FOR_HINTS) return false;
    return fitsContextForHints(tipForEligible, ctxForEligible);
  }

  // The tip to show without drawing: the current one, while it has not been seen through a chat and
  // still applies. Null when tips are off.
  function visibleTipForHints(stateForVisible, ctxForVisible) {
    const safeCtxForVisible = ctxForVisible || {};
    if (!safeCtxForVisible.tipsEnabled || !stateForVisible || !stateForVisible.current) return null;
    if (stateForVisible.current.consumed) return null;
    const tipForVisible = TIP_BY_ID_FOR_HINTS[stateForVisible.current.id];
    if (!tipForVisible || isClosedForHints(tipForVisible, stateForVisible)) return null;
    return fitsContextForHints(tipForVisible, safeCtxForVisible) ? tipForVisible : null;
  }

  // Whether a new tip may be drawn now. ctxForDraw.now is a time in milliseconds.
  function mayDrawForHints(stateForDraw, ctxForDraw) {
    const safeCtxForDraw = ctxForDraw || {};
    if (!safeCtxForDraw.tipsEnabled || !stateForDraw) return false;
    if (stateForDraw.current && !stateForDraw.current.consumed) return false;
    const nowForDraw = Number(safeCtxForDraw.now) || 0;
    if (stateForDraw.firstSeenAt > 0 && nowForDraw - stateForDraw.firstSeenAt < QUIET_PERIOD_MS_FOR_HINTS) return false;
    const todayForDraw = localDayKeyForHints(nowForDraw);
    return stateForDraw.day !== todayForDraw || stateForDraw.dayCount < MAX_TIPS_PER_DAY_FOR_HINTS;
  }

  // Draws the next tip: the eligible one shown fewest times, earliest in the catalog, and not the
  // one drawn last time unless it is the only one left. Returns { state, tip }; tip is null and the
  // state is unchanged when nothing may be drawn.
  function drawTipForHints(stateForDraw, ctxForDraw) {
    if (!mayDrawForHints(stateForDraw, ctxForDraw)) return { state: stateForDraw, tip: null };
    const eligibleForDraw = TIPS_FOR_HINTS.filter(function (tipForFilter) {
      return isEligibleForHints(tipForFilter, stateForDraw, ctxForDraw);
    });
    if (!eligibleForDraw.length) return { state: stateForDraw, tip: null };
    const pickFromForDraw = eligibleForDraw.length > 1
      ? eligibleForDraw.filter(function (tipForLast) { return tipForLast.id !== stateForDraw.lastId; })
      : eligibleForDraw;
    let chosenForDraw = pickFromForDraw[0];
    pickFromForDraw.forEach(function (tipForChoose) {
      if ((stateForDraw.shows[tipForChoose.id] || 0) < (stateForDraw.shows[chosenForDraw.id] || 0)) chosenForDraw = tipForChoose;
    });
    const nextForDraw = cloneStateForHints(stateForDraw);
    const todayForDraw = localDayKeyForHints(Number(ctxForDraw.now) || 0);
    if (nextForDraw.day !== todayForDraw) {
      nextForDraw.day = todayForDraw;
      nextForDraw.dayCount = 0;
    }
    nextForDraw.dayCount += 1;
    nextForDraw.shows[chosenForDraw.id] = Math.min((nextForDraw.shows[chosenForDraw.id] || 0) + 1, MAX_SHOWS_STORED_FOR_HINTS);
    nextForDraw.current = { id: chosenForDraw.id, consumed: false };
    nextForDraw.lastId = chosenForDraw.id;
    return { state: nextForDraw, tip: chosenForDraw };
  }

  // The user left the empty state for a chat while the current tip was in view. Returns the same
  // object when there is nothing to change, so the caller can skip the write.
  function consumeForHints(stateForConsume) {
    if (!stateForConsume || !stateForConsume.current || stateForConsume.current.consumed) return stateForConsume;
    const nextForConsume = cloneStateForHints(stateForConsume);
    nextForConsume.current.consumed = true;
    return nextForConsume;
  }

  // Closes a tip for good: its x, or its own button.
  function dismissForHints(stateForDismiss, tipIdForDismiss) {
    if (!stateForDismiss || !TIP_BY_ID_FOR_HINTS[tipIdForDismiss]) return stateForDismiss;
    const isCurrentForDismiss = Boolean(stateForDismiss.current && stateForDismiss.current.id === tipIdForDismiss);
    if (stateForDismiss.dismissed[tipIdForDismiss] && !isCurrentForDismiss) return stateForDismiss;
    const nextForDismiss = cloneStateForHints(stateForDismiss);
    nextForDismiss.dismissed[tipIdForDismiss] = true;
    if (isCurrentForDismiss) nextForDismiss.current = null;
    return nextForDismiss;
  }

  function markUsedForHints(stateForUsed, featureForUsed) {
    if (!stateForUsed || !KNOWN_FEATURES_FOR_HINTS[featureForUsed] || stateForUsed.used[featureForUsed]) return stateForUsed;
    const nextForUsed = cloneStateForHints(stateForUsed);
    nextForUsed.used[featureForUsed] = true;
    return nextForUsed;
  }

  function featureForActionForHints(actionForFeature) {
    return Object.prototype.hasOwnProperty.call(ACTION_FEATURES_FOR_HINTS, actionForFeature)
      ? ACTION_FEATURES_FOR_HINTS[actionForFeature]
      : '';
  }

  // The tip's text with its placeholders filled. ctxForText.shortcutLabel and ctxForText.clipDays.
  function tipTextForHints(tipForText, ctxForText) {
    const safeCtxForText = ctxForText || {};
    const daysForText = Math.floor(Number(safeCtxForText.clipDays));
    const clipDaysLabelForText = daysForText === 1 ? '1 day' : (daysForText > 0 ? daysForText + ' days' : '7 days');
    return String(tipForText.text || '')
      .replace('{shortcut}', String(safeCtxForText.shortcutLabel || ''))
      .replace('{clipDays}', clipDaysLabelForText);
  }

  function fixHintForKindForHints(kindForFix) {
    return Object.prototype.hasOwnProperty.call(FIX_HINTS_FOR_HINTS, kindForFix) ? FIX_HINTS_FOR_HINTS[kindForFix] : null;
  }

  nsForHints.hints = {
    STATE_KEY: STATE_KEY_FOR_HINTS,
    MAX_TIPS_PER_DAY: MAX_TIPS_PER_DAY_FOR_HINTS,
    MAX_SHOWS_PER_TIP: MAX_SHOWS_PER_TIP_FOR_HINTS,
    QUIET_PERIOD_MS: QUIET_PERIOD_MS_FOR_HINTS,
    TIPS: TIPS_FOR_HINTS,
    FIX_HINTS: FIX_HINTS_FOR_HINTS,
    ACTION_FEATURES: ACTION_FEATURES_FOR_HINTS,
    CODE_FEATURES: CODE_FEATURES_FOR_HINTS,
    tipById: function tipByIdForHints(idForTip) { return TIP_BY_ID_FOR_HINTS[idForTip] || null; },
    localDayKey: localDayKeyForHints,
    createState: createStateForHints,
    normalizeState: normalizeStateForHints,
    visibleTip: visibleTipForHints,
    mayDraw: mayDrawForHints,
    drawTip: drawTipForHints,
    consume: consumeForHints,
    dismiss: dismissForHints,
    markUsed: markUsedForHints,
    featureForAction: featureForActionForHints,
    tipText: tipTextForHints,
    fixHintForKind: fixHintForKindForHints
  };
  globalScopeForHints.ABChatContent = nsForHints;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForHints.hints;
  }
})();

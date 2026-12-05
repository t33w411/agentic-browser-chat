// The keyboard shortcut that opens and closes the panel: what a stored value means, whether a
// recorded combo is allowed, how a key event matches, and how a combo is named on screen. Pure, so
// it runs in every frame at document_start (content/panelShortcut.js), in the panel's recorder, in
// shared/storage.js's merge, and in Node tests.
//
// It is published as its own global, ABChatPanelShortcutRules, and never on ABChatShared. In a
// tab it runs before content/staleCopyRelease.js, which keeps every global that already exists
// when it loads. Creating ABChatShared here would keep that whole namespace alive in every copy
// an extension reload leaves behind.
(function () {
  const globalScopeForShortcutRules = globalThis;

  // One value per platform. Settings sync across devices, and a Cmd combo recorded on a Mac would
  // be a Windows-key combo on a PC, which Windows and Linux keep for themselves.
  const DEFAULT_SHORTCUTS_FOR_SHORTCUT_RULES = Object.freeze({ mac: 'Meta+KeyJ', other: 'Alt+KeyJ' });
  const OFF_VALUE_FOR_SHORTCUT_RULES = 'none';
  const PLATFORM_KEYS_FOR_SHORTCUT_RULES = ['mac', 'other'];
  const MODIFIER_ORDER_FOR_SHORTCUT_RULES = ['Ctrl', 'Alt', 'Shift', 'Meta'];
  const MAX_STORED_LENGTH_FOR_SHORTCUT_RULES = 40;

  // The message content/panelShortcut.js sends the service worker when the shortcut is pressed.
  // It lives here because that file runs in frames where shared/messages.js is not loaded.
  const TOGGLE_PANEL_ACTION_FOR_SHORTCUT_RULES = 'panelShortcutPressed';
  // The recorder button in the settings view (panel/panelTemplate.js). While it carries
  // data-recording="1", content/panelShortcut.js leaves every key to it, so pressing the current
  // shortcut records it instead of closing the panel.
  const RECORDER_ELEMENT_ID_FOR_SHORTCUT_RULES = 'settings-panel-shortcut-recorder';

  const SYMBOL_KEY_LABELS_FOR_SHORTCUT_RULES = Object.freeze({
    Space: 'Space',
    Period: '.',
    Comma: ',',
    Slash: '/',
    Semicolon: ';',
    Quote: "'",
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Backquote: '`',
    Minus: '-',
    Equal: '='
  });

  // Shortcuts people use all day. Taking one breaks it on every page.
  const PRIMARY_KEY_NAMES_FOR_SHORTCUT_RULES = Object.freeze({
    KeyA: 'select all',
    KeyC: 'copy',
    KeyF: 'find',
    KeyL: 'the address bar',
    KeyN: 'a new window',
    KeyP: 'print',
    KeyQ: 'quit',
    KeyR: 'reload',
    KeyS: 'save',
    KeyT: 'a new tab',
    KeyV: 'paste',
    KeyW: 'close tab',
    KeyX: 'cut',
    KeyY: 'redo or history',
    KeyZ: 'undo'
  });

  // Control with these letters moves the cursor or edits text in a Mac text field.
  const MAC_CONTROL_TEXT_KEYS_FOR_SHORTCUT_RULES = ['KeyA', 'KeyB', 'KeyD', 'KeyE', 'KeyF', 'KeyH', 'KeyK', 'KeyN', 'KeyO', 'KeyP', 'KeyT', 'KeyV', 'KeyY'];

  // Alt with these opens Chrome's menu (F, E) or moves to the address bar (D) on Windows and Linux.
  const OTHER_ALT_CHROME_KEYS_FOR_SHORTCUT_RULES = Object.freeze({
    KeyD: "Chrome's address bar",
    KeyE: "Chrome's menu",
    KeyF: "Chrome's menu"
  });

  function isFunctionKeyForShortcutRules(codeForCheck) {
    return /^F([1-9]|1[0-2])$/.test(codeForCheck);
  }

  // Physical key codes, never event.key: Option on a Mac changes the key value (Option+S reports
  // ß), so a match on event.key would fail for the very combos a Mac user records.
  function isAllowedCodeForShortcutRules(codeForCheck) {
    if (typeof codeForCheck !== 'string') return false;
    return /^Key[A-Z]$/.test(codeForCheck) ||
      /^Digit[0-9]$/.test(codeForCheck) ||
      isFunctionKeyForShortcutRules(codeForCheck) ||
      Object.prototype.hasOwnProperty.call(SYMBOL_KEY_LABELS_FOR_SHORTCUT_RULES, codeForCheck);
  }

  function platformKeyForShortcutRules(navigatorForPlatform) {
    const navForPlatform = navigatorForPlatform || {};
    const uaDataForPlatform = navForPlatform.userAgentData;
    const platformTextForPlatform = String(
      (uaDataForPlatform && uaDataForPlatform.platform) || navForPlatform.platform || ''
    );
    return /mac/i.test(platformTextForPlatform) ? 'mac' : 'other';
  }

  function normalizePlatformKeyForShortcutRules(platformKeyForNormalize) {
    return platformKeyForNormalize === 'mac' ? 'mac' : 'other';
  }

  // A stored value such as "Meta+KeyJ" to { ctrl, alt, shift, meta, code }, or null when it is not
  // a well-formed combo. "none" is not a combo; callers check for it first.
  function parseForShortcutRules(valueForParse) {
    if (typeof valueForParse !== 'string' || !valueForParse || valueForParse.length > MAX_STORED_LENGTH_FOR_SHORTCUT_RULES) {
      return null;
    }
    const partsForParse = valueForParse.split('+');
    const codeForParse = partsForParse.pop();
    if (!isAllowedCodeForShortcutRules(codeForParse)) return null;
    const bindingForParse = { ctrl: false, alt: false, shift: false, meta: false, code: codeForParse };
    for (let iForParse = 0; iForParse < partsForParse.length; iForParse++) {
      const modifierForParse = partsForParse[iForParse];
      if (MODIFIER_ORDER_FOR_SHORTCUT_RULES.indexOf(modifierForParse) === -1) return null;
      const fieldForParse = modifierForParse.toLowerCase();
      if (bindingForParse[fieldForParse]) return null;
      bindingForParse[fieldForParse] = true;
    }
    return bindingForParse;
  }

  function serializeForShortcutRules(bindingForSerialize) {
    if (!bindingForSerialize || !isAllowedCodeForShortcutRules(bindingForSerialize.code)) return '';
    const partsForSerialize = [];
    MODIFIER_ORDER_FOR_SHORTCUT_RULES.forEach(function (modifierForSerialize) {
      if (bindingForSerialize[modifierForSerialize.toLowerCase()]) partsForSerialize.push(modifierForSerialize);
    });
    partsForSerialize.push(bindingForSerialize.code);
    return partsForSerialize.join('+');
  }

  function fromEventForShortcutRules(eventForBinding) {
    const evtForBinding = eventForBinding || {};
    return {
      ctrl: Boolean(evtForBinding.ctrlKey),
      alt: Boolean(evtForBinding.altKey),
      shift: Boolean(evtForBinding.shiftKey),
      meta: Boolean(evtForBinding.metaKey),
      code: typeof evtForBinding.code === 'string' ? evtForBinding.code : ''
    };
  }

  // Every modifier must agree, so Alt+J does not fire for AltGr+J (reported as Ctrl+Alt) on a
  // European Windows layout, and Cmd+J does not fire for Cmd+Shift+J.
  function matchesForShortcutRules(bindingForMatch, eventForMatch) {
    if (!bindingForMatch || !eventForMatch) return false;
    return eventForMatch.code === bindingForMatch.code &&
      Boolean(eventForMatch.ctrlKey) === bindingForMatch.ctrl &&
      Boolean(eventForMatch.altKey) === bindingForMatch.alt &&
      Boolean(eventForMatch.shiftKey) === bindingForMatch.shift &&
      Boolean(eventForMatch.metaKey) === bindingForMatch.meta;
  }

  function keyLabelForShortcutRules(codeForLabel) {
    if (/^Key[A-Z]$/.test(codeForLabel)) return codeForLabel.slice(3);
    if (/^Digit[0-9]$/.test(codeForLabel)) return codeForLabel.slice(5);
    if (Object.prototype.hasOwnProperty.call(SYMBOL_KEY_LABELS_FOR_SHORTCUT_RULES, codeForLabel)) {
      return SYMBOL_KEY_LABELS_FOR_SHORTCUT_RULES[codeForLabel];
    }
    return String(codeForLabel || '');
  }

  // Mac labels use Apple's symbols in Apple's order (Control, Option, Shift, Command) with no
  // separator; elsewhere the names are joined with "+". A combo still being pressed has no code yet
  // and is named by its modifiers alone.
  function labelForShortcutRules(bindingForLabel, platformKeyForLabel) {
    if (!bindingForLabel) return '';
    const keyTextForLabel = bindingForLabel.code ? keyLabelForShortcutRules(bindingForLabel.code) : '';
    if (normalizePlatformKeyForShortcutRules(platformKeyForLabel) === 'mac') {
      let symbolsForLabel = '';
      if (bindingForLabel.ctrl) symbolsForLabel += '⌃';
      if (bindingForLabel.alt) symbolsForLabel += '⌥';
      if (bindingForLabel.shift) symbolsForLabel += '⇧';
      if (bindingForLabel.meta) symbolsForLabel += '⌘';
      return symbolsForLabel + keyTextForLabel;
    }
    const namesForLabel = [];
    if (bindingForLabel.ctrl) namesForLabel.push('Ctrl');
    if (bindingForLabel.alt) namesForLabel.push('Alt');
    if (bindingForLabel.shift) namesForLabel.push('Shift');
    if (bindingForLabel.meta) namesForLabel.push('Win');
    if (keyTextForLabel) namesForLabel.push(keyTextForLabel);
    return namesForLabel.join('+');
  }

  // Whether a combo may be the shortcut on this platform, with the reason shown to the user when
  // it may not. Combos Chrome or the system keep for themselves (Cmd+W, Cmd+Space) never reach
  // the page, so the recorder never sees them and they need no rule here.
  function validateForShortcutRules(bindingForValidate, platformKeyForValidate) {
    const platformForValidate = normalizePlatformKeyForShortcutRules(platformKeyForValidate);
    const isMacForValidate = platformForValidate === 'mac';
    if (!bindingForValidate || !isAllowedCodeForShortcutRules(bindingForValidate.code)) {
      return { ok: false, reason: 'End the shortcut on a letter, number, symbol, Space or F1 to F12.' };
    }
    const labelForValidate = labelForShortcutRules(bindingForValidate, platformForValidate);
    const hasCommandForValidate = bindingForValidate.ctrl || bindingForValidate.alt || bindingForValidate.meta;
    if (!hasCommandForValidate) {
      return {
        ok: false,
        reason: isMacForValidate
          ? 'Hold Cmd, Ctrl or Option with the key, so typing is not taken.'
          : 'Hold Ctrl or Alt with the key, so typing is not taken.'
      };
    }
    if (!isMacForValidate && bindingForValidate.meta) {
      return { ok: false, reason: 'Windows and Linux keep the Windows key for themselves. Use Ctrl or Alt.' };
    }
    if (!isMacForValidate && bindingForValidate.ctrl && bindingForValidate.alt) {
      return { ok: false, reason: 'Ctrl+Alt is AltGr on many keyboards and types characters. Use one of them.' };
    }
    if (
      isMacForValidate &&
      bindingForValidate.alt && !bindingForValidate.ctrl && !bindingForValidate.meta &&
      bindingForValidate.code !== 'Space' &&
      !isFunctionKeyForShortcutRules(bindingForValidate.code)
    ) {
      return { ok: false, reason: 'On a Mac, Option with a letter, number or symbol types a character. Add Cmd or Ctrl.' };
    }
    const primaryOnlyForValidate = isMacForValidate
      ? bindingForValidate.meta && !bindingForValidate.ctrl && !bindingForValidate.alt && !bindingForValidate.shift
      : bindingForValidate.ctrl && !bindingForValidate.alt && !bindingForValidate.meta && !bindingForValidate.shift;
    if (primaryOnlyForValidate && Object.prototype.hasOwnProperty.call(PRIMARY_KEY_NAMES_FOR_SHORTCUT_RULES, bindingForValidate.code)) {
      return { ok: false, reason: labelForValidate + ' is ' + PRIMARY_KEY_NAMES_FOR_SHORTCUT_RULES[bindingForValidate.code] + '. Pick another.' };
    }
    if (
      isMacForValidate &&
      bindingForValidate.ctrl && !bindingForValidate.alt && !bindingForValidate.meta && !bindingForValidate.shift &&
      MAC_CONTROL_TEXT_KEYS_FOR_SHORTCUT_RULES.indexOf(bindingForValidate.code) !== -1
    ) {
      return { ok: false, reason: labelForValidate + ' moves the cursor or edits text in Mac text fields. Pick another.' };
    }
    if (
      !isMacForValidate &&
      bindingForValidate.alt && !bindingForValidate.ctrl && !bindingForValidate.meta && !bindingForValidate.shift &&
      Object.prototype.hasOwnProperty.call(OTHER_ALT_CHROME_KEYS_FOR_SHORTCUT_RULES, bindingForValidate.code)
    ) {
      return { ok: false, reason: labelForValidate + ' opens ' + OTHER_ALT_CHROME_KEYS_FOR_SHORTCUT_RULES[bindingForValidate.code] + '. Pick another.' };
    }
    return { ok: true, reason: '' };
  }

  // A stored value made canonical: "none", a valid combo in canonical order, or '' when it is
  // neither and must not be kept.
  function cleanValueForShortcutRules(valueForClean, platformKeyForClean) {
    if (valueForClean === OFF_VALUE_FOR_SHORTCUT_RULES) return OFF_VALUE_FOR_SHORTCUT_RULES;
    const bindingForClean = parseForShortcutRules(valueForClean);
    if (!bindingForClean || !validateForShortcutRules(bindingForClean, platformKeyForClean).ok) return '';
    return serializeForShortcutRules(bindingForClean);
  }

  // What one platform's shortcut is, from the stored per-platform object: "none" when the user
  // turned it off, the stored combo when it is valid, and the default otherwise (never set, or a
  // value an older or newer build wrote that this one does not accept).
  function resolveForShortcutRules(storedForResolve, platformKeyForResolve) {
    const platformForResolve = normalizePlatformKeyForShortcutRules(platformKeyForResolve);
    const rawForResolve = storedForResolve && typeof storedForResolve === 'object' ? storedForResolve[platformForResolve] : undefined;
    return cleanValueForShortcutRules(rawForResolve, platformForResolve) || DEFAULT_SHORTCUTS_FOR_SHORTCUT_RULES[platformForResolve];
  }

  // The combo to listen for, or null when the shortcut is off.
  function bindingForShortcutRules(storedForBinding, platformKeyForBinding) {
    const valueForBinding = resolveForShortcutRules(storedForBinding, platformKeyForBinding);
    if (valueForBinding === OFF_VALUE_FOR_SHORTCUT_RULES) return null;
    return parseForShortcutRules(valueForBinding);
  }

  // The settings merge: a valid patch value for a platform wins, then a valid base value, then
  // the default. A patch that names one platform leaves the other as it was.
  function mergeStoredForShortcutRules(baseForMerge, patchForMerge) {
    const mergedForMerge = {};
    PLATFORM_KEYS_FOR_SHORTCUT_RULES.forEach(function (platformForMerge) {
      const patchValueForMerge = patchForMerge && typeof patchForMerge === 'object'
        ? cleanValueForShortcutRules(patchForMerge[platformForMerge], platformForMerge)
        : '';
      mergedForMerge[platformForMerge] = patchValueForMerge || resolveForShortcutRules(baseForMerge, platformForMerge);
    });
    return mergedForMerge;
  }

  function defaultStoredForShortcutRules() {
    return { mac: DEFAULT_SHORTCUTS_FOR_SHORTCUT_RULES.mac, other: DEFAULT_SHORTCUTS_FOR_SHORTCUT_RULES.other };
  }

  const panelShortcutRulesForShortcutRules = {
    DEFAULT_SHORTCUTS: DEFAULT_SHORTCUTS_FOR_SHORTCUT_RULES,
    OFF_VALUE: OFF_VALUE_FOR_SHORTCUT_RULES,
    TOGGLE_PANEL_ACTION: TOGGLE_PANEL_ACTION_FOR_SHORTCUT_RULES,
    RECORDER_ELEMENT_ID: RECORDER_ELEMENT_ID_FOR_SHORTCUT_RULES,
    platformKeyFor: platformKeyForShortcutRules,
    isAllowedCode: isAllowedCodeForShortcutRules,
    parse: parseForShortcutRules,
    serialize: serializeForShortcutRules,
    fromEvent: fromEventForShortcutRules,
    matches: matchesForShortcutRules,
    label: labelForShortcutRules,
    validate: validateForShortcutRules,
    resolve: resolveForShortcutRules,
    bindingFor: bindingForShortcutRules,
    mergeStored: mergeStoredForShortcutRules,
    defaultStored: defaultStoredForShortcutRules
  };

  globalScopeForShortcutRules.ABChatPanelShortcutRules = panelShortcutRulesForShortcutRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = panelShortcutRulesForShortcutRules;
  }
})();

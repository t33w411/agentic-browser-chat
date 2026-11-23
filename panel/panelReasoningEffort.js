// Reasoning effort rules for the composer's effort control.
//
// OpenRouter's model list gives each reasoning model the levels it accepts (`supported_efforts`),
// whether it reasons when no level is sent (`mandatory`, `default_enabled`), and the level it uses
// when reasoning is on but no level was named (`default_effort`). The levels are not one shared
// scale: one model takes max to low, another only xhigh, high and none, another max, high and low.
// So the choice is made per chat from the chat model's own list, and nothing is sent until the user
// picks a level other than the default.
//
// The default is what the model does when nothing is sent, and the listing is trusted for that
// only when it says reasoning is on (`mandatory` or `default_enabled`); then it is `default_effort`.
// A listing with neither does not tell us. Claude Haiku 5.5 is listed that way, with medium as its
// `default_effort`, and in the API log it thinks about as much with nothing sent as with medium.
// So for such a model the default is unknown: the control shows "Default", and every level the
// user picks is sent, Off as `none`. Calling that default Off showed Off while the model thought,
// and since picking the default sends nothing, picking Off could not turn thinking off.
//
// panelRuntime.js holds the chat's staged choice and draws the control; this file decides what the
// menu offers, which level is in effect, and what is sent. A staged choice of '' means the model's
// default, and nothing is sent for it.
//
// Nothing here touches the DOM or chrome.*, so it loads as an ordinary IIFE in the content script
// and exports through the CommonJS tail under Node (`module` is undefined in the browser, so that
// branch is inert there).

(function () {
  const globalScopeForReasoningEffort = globalThis;
  const nsForReasoningEffort = globalScopeForReasoningEffort.ABChatContent || {};

  // The levels in order, lowest first, so the menu lists a model's levels the same way on every
  // model whatever else it offers.
  const SCALE_FOR_REASONING_EFFORT = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const LABELS_FOR_REASONING_EFFORT = {
    none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max'
  };
  // For the composer control when the row has room for a word. Kept short so the label never
  // takes width from the model name.
  const SHORT_LABELS_FOR_REASONING_EFFORT = {
    none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'X-high', max: 'Max'
  };
  // A level OpenRouter adds later still works: it is offered and sent as its own string. The
  // pattern only keeps junk out of the request.
  const EFFORT_PATTERN_FOR_REASONING_EFFORT = /^[a-z][a-z0-9_-]{0,23}$/;

  function normalizeEffortForReasoningEffort(valueForNormalize) {
    const textForNormalize = typeof valueForNormalize === 'string' ? valueForNormalize.trim().toLowerCase() : '';
    return EFFORT_PATTERN_FOR_REASONING_EFFORT.test(textForNormalize) ? textForNormalize : '';
  }

  function scaleIndexForReasoningEffort(effortForScale) {
    return SCALE_FOR_REASONING_EFFORT.indexOf(effortForScale);
  }

  // The model's levels, highest first, each once. Levels not on the scale keep their listed order
  // after the known ones.
  function normalizeSupportedEffortsForReasoningEffort(rawForSupported) {
    if (!Array.isArray(rawForSupported)) return [];
    const seenForSupported = new Set();
    const knownForSupported = [];
    const unknownForSupported = [];
    rawForSupported.forEach(function (rawEffortForSupported) {
      const effortForSupported = normalizeEffortForReasoningEffort(rawEffortForSupported);
      if (!effortForSupported || seenForSupported.has(effortForSupported)) return;
      seenForSupported.add(effortForSupported);
      if (scaleIndexForReasoningEffort(effortForSupported) === -1) unknownForSupported.push(effortForSupported);
      else knownForSupported.push(effortForSupported);
    });
    knownForSupported.sort(function (aForSort, bForSort) {
      return scaleIndexForReasoningEffort(bForSort) - scaleIndexForReasoningEffort(aForSort);
    });
    return knownForSupported.concat(unknownForSupported);
  }

  function labelForReasoningEffort(effortForLabel) {
    const effortForLookup = normalizeEffortForReasoningEffort(effortForLabel);
    if (!effortForLookup) return 'Default';
    if (LABELS_FOR_REASONING_EFFORT[effortForLookup]) return LABELS_FOR_REASONING_EFFORT[effortForLookup];
    return effortForLookup.charAt(0).toUpperCase() + effortForLookup.slice(1);
  }

  function shortLabelForReasoningEffort(effortForShortLabel) {
    const effortForLookup = normalizeEffortForReasoningEffort(effortForShortLabel);
    if (SHORT_LABELS_FOR_REASONING_EFFORT[effortForLookup]) return SHORT_LABELS_FOR_REASONING_EFFORT[effortForLookup];
    return labelForReasoningEffort(effortForLookup);
  }

  // `model` is a mapped chat model from panelRuntime's model list ({ supportedEfforts,
  // reasoningDefaultEffort, reasoningDefaultOn }), or null when the model is not in the list.
  function levelsOfModelForReasoningEffort(modelForLevels) {
    return modelForLevels ? normalizeSupportedEffortsForReasoningEffort(modelForLevels.supportedEfforts) : [];
  }

  // What the model does when nothing is sent, or '' when that is unknown. Unknown for a model
  // whose listing does not say reasoning is on by default, whatever its `default_effort` says, so
  // each level picked for it, Off included, is sent. Only an explicit false counts: a model object
  // without the field keeps `default_effort`.
  function defaultOfModelForReasoningEffort(modelForDefault) {
    if (!modelForDefault) return '';
    if (modelForDefault.reasoningDefaultOn === false) return '';
    return normalizeEffortForReasoningEffort(modelForDefault.reasoningDefaultEffort);
  }

  // Whether the model can be made to reason here: its listing says reasoning is on by default, or
  // it lists a level other than Off, which the effort control can send. The model picker marks and
  // filters on this. The listing's on-by-default flag alone is not enough: Claude Haiku 5.5 is
  // listed without it and reasons anyway, and every model with a level can be turned on by
  // picking one.
  function reasonsForReasoningEffort(modelForReasons) {
    if (!modelForReasons) return false;
    if (modelForReasons.reasoningDefaultOn === true) return true;
    return levelsOfModelForReasoningEffort(modelForReasons).some(function (effortForReasons) { return effortForReasons !== 'none'; });
  }

  // Whether the model offers a choice at all. A model with no levels has none, and neither does
  // one whose only level is its default (gpt-5-pro lists only high, which is also its default).
  function offersChoiceForReasoningEffort(modelForChoice) {
    const levelsForChoice = levelsOfModelForReasoningEffort(modelForChoice);
    if (levelsForChoice.length === 0) return false;
    const defaultForChoice = defaultOfModelForReasoningEffort(modelForChoice);
    return !(levelsForChoice.length === 1 && levelsForChoice[0] === defaultForChoice);
  }

  // The level to send for a staged choice. The choice when the model lists it; nothing when the
  // model is known and does not list it; the choice unchanged when the model is not in the list,
  // which is also the case while the list is still loading, so a chat's level is never dropped
  // before the list arrives. A level the provider then refuses is handled by the agent loop, which
  // sends the step again without it.
  function resolveForReasoningEffort(modelForResolve, stagedForResolve) {
    const effortForResolve = normalizeEffortForReasoningEffort(stagedForResolve);
    if (!effortForResolve) return '';
    if (!modelForResolve) return effortForResolve;
    return levelsOfModelForReasoningEffort(modelForResolve).indexOf(effortForResolve) !== -1 ? effortForResolve : '';
  }

  // The staged value for a pick from the menu. Picking the model's default level stores '' so
  // nothing is sent and the chat follows the model's default. A level the model does not list
  // stores '' as well.
  function chooseForReasoningEffort(modelForChoose, pickedForChoose) {
    const effortForChoose = normalizeEffortForReasoningEffort(pickedForChoose);
    if (!effortForChoose) return '';
    if (effortForChoose === defaultOfModelForReasoningEffort(modelForChoose)) return '';
    return resolveForReasoningEffort(modelForChoose, effortForChoose);
  }

  // The menu's rows, highest level first. The default level is marked and its row stores ''. When
  // the model's default is not one of its levels (or is unknown), a "Default" row comes first.
  function menuRowsForReasoningEffort(modelForRows, stagedForRows) {
    const levelsForRows = levelsOfModelForReasoningEffort(modelForRows);
    const defaultForRows = defaultOfModelForReasoningEffort(modelForRows);
    const effectiveForRows = resolveForReasoningEffort(modelForRows, stagedForRows);
    const rowsForMenu = [];
    if (levelsForRows.indexOf(defaultForRows) === -1) {
      rowsForMenu.push({ value: '', label: 'Default', isDefault: true, checked: !effectiveForRows });
    }
    levelsForRows.forEach(function (effortForRow) {
      const isDefaultForRow = effortForRow === defaultForRows;
      rowsForMenu.push({
        value: isDefaultForRow ? '' : effortForRow,
        label: labelForReasoningEffort(effortForRow),
        isDefault: isDefaultForRow,
        checked: isDefaultForRow
          ? (!effectiveForRows || effectiveForRows === effortForRow)
          : effectiveForRows === effortForRow
      });
    });
    return rowsForMenu;
  }

  // What the control shows. `effort` is the level in effect ('' when the model's default is
  // unknown and nothing was picked); `changed` is true when the user picked a level other than the
  // default, which the control shows in the accent colour; `off` is true when the level in effect
  // is Off, which the control shows as a struck-through brain.
  function displayForReasoningEffort(modelForDisplay, stagedForDisplay) {
    const defaultForDisplay = defaultOfModelForReasoningEffort(modelForDisplay);
    const effectiveForDisplay = resolveForReasoningEffort(modelForDisplay, stagedForDisplay);
    const shownForDisplay = effectiveForDisplay || defaultForDisplay;
    const changedForDisplay = Boolean(effectiveForDisplay) && effectiveForDisplay !== defaultForDisplay;
    let titleForDisplay;
    if (!shownForDisplay) {
      titleForDisplay = 'Reasoning effort: model default';
    } else if (!changedForDisplay) {
      titleForDisplay = 'Reasoning effort: ' + labelForReasoningEffort(shownForDisplay) + ' (model default)';
    } else {
      titleForDisplay = 'Reasoning effort: ' + labelForReasoningEffort(shownForDisplay)
        + (defaultForDisplay ? '. The model default is ' + labelForReasoningEffort(defaultForDisplay) + '.' : '');
    }
    return {
      show: offersChoiceForReasoningEffort(modelForDisplay),
      effort: shownForDisplay,
      changed: changedForDisplay,
      off: shownForDisplay === 'none',
      label: shownForDisplay ? labelForReasoningEffort(shownForDisplay) : 'Default',
      shortLabel: shownForDisplay ? shortLabelForReasoningEffort(shownForDisplay) : 'Default',
      title: titleForDisplay
    };
  }

  nsForReasoningEffort.reasoningEffort = {
    SCALE: SCALE_FOR_REASONING_EFFORT.slice(),
    normalizeEffort: normalizeEffortForReasoningEffort,
    normalizeSupportedEfforts: normalizeSupportedEffortsForReasoningEffort,
    label: labelForReasoningEffort,
    shortLabel: shortLabelForReasoningEffort,
    offersChoice: offersChoiceForReasoningEffort,
    reasons: reasonsForReasoningEffort,
    resolve: resolveForReasoningEffort,
    choose: chooseForReasoningEffort,
    menuRows: menuRowsForReasoningEffort,
    display: displayForReasoningEffort
  };
  globalScopeForReasoningEffort.ABChatContent = nsForReasoningEffort;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForReasoningEffort.reasoningEffort;
  }
})();

(function () {
  const globalScopeForPageMutatorBatchGate = globalThis;
  const nsForPageMutatorBatchGate = globalScopeForPageMutatorBatchGate.ABChatAgent || {};

  // Page tools that mutate the live document / spreadsheet. At most one of these may
  // execute per assistant tool batch; later ones get a synthetic skip result so the
  // model must replan after seeing the first result (and its fresh snapshot).
  const PAGE_MUTATOR_TOOL_NAMES_FOR_BATCH_GATE = {
    page_act: true,
    page_spreadsheet: true
  };

  const PAGE_MUTATOR_SKIP_ERROR_FOR_BATCH_GATE =
    'Skipped: only one page-mutating tool (page_act or page_spreadsheet) may run per model turn. ' +
    'An earlier page-mutating call in this same turn already ran (or is running). ' +
    'Wait for that result (it includes a fresh page snapshot when applicable), then re-issue any further page actions in a later turn.';

  // The tools that act on a page or change tabs. Two rules use this list: a round with page_guide
  // in it hands the page to the user, and its calls all run at once, so anything here would act
  // under the step (a click could load the next page before the step is seen, and a tab switch
  // takes the user away from it); and with Guide me on, the guide-me-gate hook refuses all of them,
  // since the user does every step. Reads still run. page_layout acts for every operation but
  // scan. A new tool that acts on a page or changes tabs goes here, or it runs beside a step and
  // under Guide me with no error.
  const GUIDE_ROUND_BLOCKED_TOOL_NAMES_FOR_BATCH_GATE = {
    page_act: true,
    page_spreadsheet: true,
    page_layout: true,
    switch_tab: true,
    create_tab: true,
    close_tab: true
  };

  const GUIDE_ROUND_SKIP_ERROR_FOR_BATCH_GATE =
    'Not run: page_guide is in this same turn. It hands the page to the user, so nothing else in that turn may act on a page or change tabs. ' +
    'If the step was shown, the turn ends with it and the user answers next. If page_guide was refused, fix it, or make this call in a later turn instead.';

  const SECOND_GUIDE_SKIP_ERROR_FOR_BATCH_GATE =
    'Not run: only the first page_guide call in a turn runs, since the user does one step at a time. Give the next step after they answer.';

  function isPageMutatorToolNameForBatchGate(nameForBatchGate) {
    return !!PAGE_MUTATOR_TOOL_NAMES_FOR_BATCH_GATE[nameForBatchGate];
  }

  function toolNameForBatchGate(toolCallForName) {
    return toolCallForName && toolCallForName.function ? String(toolCallForName.function.name || '') : '';
  }

  // Whether a call acts on a page or changes tabs. args is the parsed object or the raw JSON string.
  // Arguments that do not parse count as an action, since nothing shows the call only reads.
  function actsOnPageOrTabsForBatchGate(nameForActs, argsForActs) {
    const toolNameForActs = String(nameForActs || '');
    if (!GUIDE_ROUND_BLOCKED_TOOL_NAMES_FOR_BATCH_GATE[toolNameForActs]) return false;
    if (toolNameForActs !== 'page_layout') return true;
    let parsedForActs = argsForActs;
    if (typeof argsForActs === 'string') {
      try {
        parsedForActs = JSON.parse(argsForActs || '{}');
      } catch (eArgsForActs) {
        return true;
      }
    }
    return !(parsedForActs && typeof parsedForActs === 'object' && parsedForActs.operation === 'scan');
  }

  function isBlockedInGuideRoundForBatchGate(toolCallForGuideRound) {
    const argsForGuideRound = toolCallForGuideRound && toolCallForGuideRound.function
      ? String(toolCallForGuideRound.function.arguments || '{}')
      : '{}';
    return actsOnPageOrTabsForBatchGate(toolNameForBatchGate(toolCallForGuideRound), argsForGuideRound);
  }

  // Returns a Map from each index into toolCalls that must not execute to the result it gets
  // instead. With a page_guide in the round, its first call runs and every later page_guide and
  // every call that acts on a page or changes tabs is skipped, whatever its place in the round.
  // Otherwise the first page_act / page_spreadsheet in array order is kept and every later page
  // mutator is skipped. Other tools are never skipped here.
  function getSkippedCallsForBatchGate(toolCallsForBatchGate) {
    const skippedCallsForBatchGate = new Map();
    if (!Array.isArray(toolCallsForBatchGate) || toolCallsForBatchGate.length === 0) {
      return skippedCallsForBatchGate;
    }
    let firstGuideIndexForBatchGate = -1;
    for (let iForGuide = 0; iForGuide < toolCallsForBatchGate.length; iForGuide++) {
      if (toolNameForBatchGate(toolCallsForBatchGate[iForGuide]) === 'page_guide') {
        firstGuideIndexForBatchGate = iForGuide;
        break;
      }
    }
    if (firstGuideIndexForBatchGate !== -1) {
      for (let iForGuideRound = 0; iForGuideRound < toolCallsForBatchGate.length; iForGuideRound++) {
        if (iForGuideRound === firstGuideIndexForBatchGate) continue;
        const callForGuideRound = toolCallsForBatchGate[iForGuideRound];
        if (toolNameForBatchGate(callForGuideRound) === 'page_guide') {
          skippedCallsForBatchGate.set(iForGuideRound, { ok: false, error: SECOND_GUIDE_SKIP_ERROR_FOR_BATCH_GATE, skipped: true });
        } else if (isBlockedInGuideRoundForBatchGate(callForGuideRound)) {
          skippedCallsForBatchGate.set(iForGuideRound, { ok: false, error: GUIDE_ROUND_SKIP_ERROR_FOR_BATCH_GATE, skipped: true });
        }
      }
      return skippedCallsForBatchGate;
    }
    let seenPageMutatorForBatchGate = false;
    for (let iForBatchGate = 0; iForBatchGate < toolCallsForBatchGate.length; iForBatchGate++) {
      if (!isPageMutatorToolNameForBatchGate(toolNameForBatchGate(toolCallsForBatchGate[iForBatchGate]))) continue;
      if (seenPageMutatorForBatchGate) {
        skippedCallsForBatchGate.set(iForBatchGate, { ok: false, error: PAGE_MUTATOR_SKIP_ERROR_FOR_BATCH_GATE, skipped: true });
      } else {
        seenPageMutatorForBatchGate = true;
      }
    }
    return skippedCallsForBatchGate;
  }

  nsForPageMutatorBatchGate.pageMutatorBatchGate = {
    isPageMutatorToolName: isPageMutatorToolNameForBatchGate,
    actsOnPageOrTabs: actsOnPageOrTabsForBatchGate,
    getSkippedCalls: getSkippedCallsForBatchGate,
    SKIP_ERROR: PAGE_MUTATOR_SKIP_ERROR_FOR_BATCH_GATE,
    GUIDE_ROUND_SKIP_ERROR: GUIDE_ROUND_SKIP_ERROR_FOR_BATCH_GATE,
    SECOND_GUIDE_SKIP_ERROR: SECOND_GUIDE_SKIP_ERROR_FOR_BATCH_GATE
  };

  globalScopeForPageMutatorBatchGate.ABChatAgent = nsForPageMutatorBatchGate;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageMutatorBatchGate.pageMutatorBatchGate;
  }
})();

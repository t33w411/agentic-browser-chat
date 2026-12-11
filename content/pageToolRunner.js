(function () {
  const globalScopeForPageToolRunner = globalThis;
  const contentNamespaceForPageToolRunner = globalScopeForPageToolRunner.ABChatContent || {};

  // Runs a page tool the agent loop delegated to this document, and stops it when the run is
  // stopped. Shared by the top frame (content/main.js) and every iframe copy of the page tools
  // (content/frameMain.js), so a page tool behaves the same on a page and in an embedded frame.

  // The page tools that act on this document's DOM. They need no mounted panel.
  const DOM_TOOLS_FOR_PAGE_TOOL_RUNNER = { page_observe: 1, page_act: 1, page_read: 1, page_spreadsheet: 1, page_layout: 1, page_guide: 1 };
  // The tools that change the page get the run identity, so their page-action log records join back
  // to the LLM turn. The read-only tools write none. page_guide changes nothing, but its card answers
  // the chat it came from, so it needs the chat id.
  const CHAT_SCOPED_TOOLS_FOR_PAGE_TOOL_RUNNER = { page_act: 1, page_spreadsheet: 1, page_layout: 1, page_guide: 1 };
  // A macro run's find, find-every (a click_each step), wait and copy steps (offscreen/macroRun.js). The agent's page_save sends
  // __macro_copy__ too: it copies here and saves in the agent loop, so every tab's panel hears of the
  // new clip or note, this one included. None is a model tool, so they go to ABChatAgent.macroOps
  // rather than executeTool, and a stop reaches them like a page_act; a copy can scroll a section for
  // two minutes.
  const MACRO_OPS_FOR_PAGE_TOOL_RUNNER = { __macro_find__: 'find', __macro_find_each__: 'findEach', __macro_wait__: 'wait', __macro_copy__: 'copy' };

  // page_act and page_spreadsheet calls the agent loop has running in this document, and page_read
  // calls with expand, each with the switch that stops it. The loop's own abort never reaches this
  // document, so a stopped run sends cancelDelegatedPageTools through the worker, and the tool checks
  // the switch before each real click or keystroke. An entry leaves the list when its call returns.
  const runningCallsForPageToolRunner = [];

  function isDomToolForPageToolRunner(toolNameForCheck) {
    const nameForCheck = String(toolNameForCheck || '');
    return Object.prototype.hasOwnProperty.call(DOM_TOOLS_FOR_PAGE_TOOL_RUNNER, nameForCheck)
      || Object.prototype.hasOwnProperty.call(MACRO_OPS_FOR_PAGE_TOOL_RUNNER, nameForCheck);
  }

  // message: the runDelegatedPageTool message. Resolves with the tool's result.
  function runDomToolForPageToolRunner(messageForRun) {
    const toolForRun = messageForRun && messageForRun.tool;
    const argsForRun = (messageForRun && messageForRun.args) || {};
    const agentNsForRun = globalScopeForPageToolRunner.ABChatAgent || {};
    if (typeof agentNsForRun.executeTool !== 'function') {
      return Promise.resolve({ ok: false, error: 'The page tool executor is not available in this tab yet. The page may still be loading.' });
    }
    // The page tools run here (not in the offscreen doc) so their document references are the live
    // page. No tabId is passed, so the unbound CDP client lets the service worker resolve the target
    // tab from sender.tab (this tab).
    const contextForRun = CHAT_SCOPED_TOOLS_FOR_PAGE_TOOL_RUNNER[toolForRun]
      ? {
          chatId: messageForRun.chatId,
          runId: messageForRun.runId != null ? messageForRun.runId : null,
          toolCallId: messageForRun.toolCallId != null ? messageForRun.toolCallId : null,
          iteration: messageForRun.iteration != null ? messageForRun.iteration : null
        }
      : {};
    // The worker merges embedded frames into a page_read and writes the note about frames it could
    // not read itself, so it asks for the note in a field rather than inside the text.
    if (messageForRun.carryEmbeddedNote === true) contextForRun.carryEmbeddedNote = true;
    let runningEntryForRun = null;
    // A page_read with expand clicks the page's reply buttons for several seconds, so a stop
    // reaches it too.
    const macroOpForRun = Object.prototype.hasOwnProperty.call(MACRO_OPS_FOR_PAGE_TOOL_RUNNER, String(toolForRun || ''))
      ? MACRO_OPS_FOR_PAGE_TOOL_RUNNER[toolForRun]
      : '';
    const stoppableForRun = toolForRun === 'page_act' || toolForRun === 'page_spreadsheet'
      || (toolForRun === 'page_read' && argsForRun.expand === true) || Boolean(macroOpForRun);
    if (stoppableForRun && typeof AbortController === 'function') {
      // The run id comes from the message: a page_read gets no run identity in its context, and an
      // entry without one would never match the stop.
      runningEntryForRun = {
        chatId: messageForRun.chatId,
        runId: messageForRun.runId != null ? messageForRun.runId : null,
        controller: new AbortController()
      };
      runningCallsForPageToolRunner.push(runningEntryForRun);
      contextForRun.signal = runningEntryForRun.controller.signal;
    }
    const doneRunningForRun = function () {
      if (!runningEntryForRun) return;
      const indexForDone = runningCallsForPageToolRunner.indexOf(runningEntryForRun);
      if (indexForDone !== -1) runningCallsForPageToolRunner.splice(indexForDone, 1);
    };
    return Promise.resolve()
      .then(function () {
        if (macroOpForRun) {
          const opsForRun = agentNsForRun.macroOps || {};
          if (typeof opsForRun[macroOpForRun] !== 'function') return { ok: false, error: 'Macro steps are not available in this tab yet. The page may still be loading.' };
          return opsForRun[macroOpForRun](argsForRun, contextForRun);
        }
        return agentNsForRun.executeTool(toolForRun, argsForRun, contextForRun);
      })
      .then(function (resultForRun) { doneRunningForRun(); return resultForRun; }, function (errForRun) {
        doneRunningForRun();
        return { ok: false, error: (errForRun && errForRun.message) || 'Delegated page tool failed.' };
      });
  }

  // The agent loop stopped a run. Aborts that run's calls here and returns how many it stopped. It
  // matches on the run, so a stop never reaches another run's call.
  function cancelForPageToolRunner(messageForCancel) {
    let cancelledCountForCancel = 0;
    runningCallsForPageToolRunner.forEach(function (entryForCancel) {
      const sameRunForCancel = messageForCancel && messageForCancel.runId != null
        ? entryForCancel.runId === messageForCancel.runId
        : Number(entryForCancel.chatId) === Number(messageForCancel && messageForCancel.chatId);
      if (!sameRunForCancel || entryForCancel.controller.signal.aborted) return;
      entryForCancel.controller.abort();
      cancelledCountForCancel++;
    });
    return cancelledCountForCancel;
  }

  contentNamespaceForPageToolRunner.pageToolRunner = {
    isDomTool: isDomToolForPageToolRunner,
    runDomTool: runDomToolForPageToolRunner,
    cancel: cancelForPageToolRunner
  };

  globalScopeForPageToolRunner.ABChatContent = contentNamespaceForPageToolRunner;
})();

(function () {
  const globalScopeForFrameMain = globalThis;

  // The last file of an iframe's copy of the page tools (background/frameCopies.js loads it, never
  // the manifest). Answers the page tools the worker sends to this frame, and nothing else.
  //
  // Every message for a frame copy carries frameTarget: true and is addressed to this frame and
  // document. Any other message is left alone, without a response, so a message meant for the top
  // frame's content scripts is never answered from here.
  if (globalScopeForFrameMain.top === globalScopeForFrameMain) return;
  if (globalScopeForFrameMain.ABChatFrame && globalScopeForFrameMain.ABChatFrame.ready) return;

  const contentNamespaceForFrameMain = globalScopeForFrameMain.ABChatContent || {};
  const refBaseNumberForFrameMain = Number(globalScopeForFrameMain.__abchatFrameRefBase);
  const refBaseForFrameMain = Number.isFinite(refBaseNumberForFrameMain) && refBaseNumberForFrameMain > 0 ? refBaseNumberForFrameMain : 0;

  function hasRuntimeContextForFrameMain() {
    try {
      return Boolean(chrome.runtime && chrome.runtime.id);
    } catch (errForFrameMain) {
      return false;
    }
  }

  function onMessageForFrameMain(messageForFrameMain, senderForFrameMain, sendResponseForFrameMain) {
    if (!messageForFrameMain || messageForFrameMain.frameTarget !== true) return false;
    if (!hasRuntimeContextForFrameMain()) return false;
    const runnerForFrameMain = contentNamespaceForFrameMain.pageToolRunner;

    if (messageForFrameMain.action === 'cancelDelegatedPageTools') {
      sendResponseForFrameMain({ ok: true, cancelled: runnerForFrameMain ? runnerForFrameMain.cancel(messageForFrameMain) : 0 });
      return false;
    }

    if (messageForFrameMain.action !== 'runDelegatedPageTool') return false;
    const toolForFrameMain = messageForFrameMain.tool;

    // The video tool's page_look and page_seek on a player embedded in this frame
    // (tools/pageVideo.js). The worker lists this frame's videos first and sends the index it chose.
    if (toolForFrameMain === '__page_video__') {
      const pageVideoForFrameMain = contentNamespaceForFrameMain.pageVideo;
      if (!pageVideoForFrameMain || typeof pageVideoForFrameMain.run !== 'function') {
        sendResponseForFrameMain({ ok: false, error: 'The embedded player cannot be read.' });
        return false;
      }
      Promise.resolve(pageVideoForFrameMain.run(messageForFrameMain.args || {})).then(function (resultForVideo) {
        sendResponseForFrameMain(resultForVideo);
      }, function (errForVideo) {
        sendResponseForFrameMain({ ok: false, error: (errForVideo && errForVideo.message) || 'The embedded player could not be read.' });
      });
      return true;
    }

    // The boxes of this frame's listed controls for a look, in this frame's window. The worker
    // moves them into the top window and adds them to the top frame's capture.
    if (toolForFrameMain === '__page_look_boxes__') {
      const agentNsForBoxes = globalScopeForFrameMain.ABChatAgent || {};
      if (typeof agentNsForBoxes.measureLookBoxes !== 'function') {
        sendResponseForFrameMain({ ok: false, error: 'The embedded frame cannot measure its controls.' });
        return false;
      }
      try {
        sendResponseForFrameMain(agentNsForBoxes.measureLookBoxes(messageForFrameMain.args || {}));
      } catch (errForBoxes) {
        sendResponseForFrameMain({ ok: false, error: (errForBoxes && errForBoxes.message) || 'The embedded frame could not measure its controls.' });
      }
      return false;
    }

    if (!runnerForFrameMain || !runnerForFrameMain.isDomTool(toolForFrameMain)) {
      sendResponseForFrameMain({ ok: false, error: 'This page tool does not run inside an embedded frame.' });
      return false;
    }
    runnerForFrameMain.runDomTool(messageForFrameMain).then(function (resultForFrameMain) {
      sendResponseForFrameMain(resultForFrameMain);
    });
    return true;
  }

  chrome.runtime.onMessage.addListener(onMessageForFrameMain);

  globalScopeForFrameMain.ABChatFrame = { ready: true, refBase: refBaseForFrameMain };
  globalScopeForFrameMain.ABChatContent = contentNamespaceForFrameMain;
})();

(function () {
  var globalScopeForFrameCopies = globalThis;
  var nsForFrameCopies = globalScopeForFrameCopies.ABChatBackground || {};
  var frameRulesForFrameCopies = nsForFrameCopies.frameRules || {};

  // The worker's half of running page tools inside iframes. The manifest loads the content scripts
  // into the top frame only, so a page's iframes get a copy of the page tools here, on demand, and
  // only the frames a page tool actually reads. Each copy numbers its refs from its own block
  // (background/frameRules.js) and answers only messages addressed to its frame.
  //
  // Nothing here is kept across a worker restart: the frames' copies stay in their pages, so the
  // slot table is rebuilt from them the first time it is needed (syncSlotsForFrameCopies).

  // The files a frame's copy of the page tools is made of, in load order. This is the fourth
  // script list beside manifest.json, background/tabMessaging.js and offscreen/offscreen.html, and
  // keeps their relative order. staleCopyRelease comes first, as in the top frame, so an extension
  // reload lets the copy free itself. tests/frameRules.test.js reads this list from the source and
  // checks every file exists and keeps the manifest's order.
  var FRAME_TOOL_FILES_FOR_FRAME_COPIES = [
    'content/staleCopyRelease.js',
    'shared/messages.js',
    'agent/pageActionLogger.js',
    'agent/cdpClient.js',
    'agent/embeddedRegions.js',
    'agent/observeRegions.js',
    'agent/pageViewRules.js',
    'agent/pageMessageRules.js',
    'agent/clickEachRules.js',
    'agent/threadExpandRules.js',
    'agent/toolExec.js',
    'tools/flattenedContent.js',
    'tools/pageVideo.js',
    'content/pageToolRunner.js',
    'content/frameMain.js'
  ];

  // The content selector's helper, loaded into every frame while selection mode is on. It is small
  // and idle until the pointer enters its frame, which then gets FRAME_SELECTOR_CAPTURE_FILES.
  var FRAME_SELECTOR_FILES_FOR_FRAME_COPIES = [
    'content/staleCopyRelease.js',
    'content/frameSelector.js'
  ];
  var FRAME_SELECTOR_CAPTURE_FILES_FOR_FRAME_COPIES = [
    'tools/flattenedContent.js',
    'tools/contentSelector.js'
  ];

  var FRAME_CALL_TIMEOUT_MS_FOR_FRAME_COPIES = 20000;

  // tabId -> { synced, nextSlot, slots: Map(slot -> { frameId, documentId }) }
  var tabStatesForFrameCopies = new Map();
  // "tabId:frameId" -> in-flight ensureCopy promise, so two calls never load two copies.
  var pendingCopiesForFrameCopies = new Map();

  function tabStateForFrameCopies(tabIdForState) {
    var stateForTab = tabStatesForFrameCopies.get(tabIdForState);
    if (!stateForTab) {
      stateForTab = { synced: false, nextSlot: 1, slots: new Map() };
      tabStatesForFrameCopies.set(tabIdForState, stateForTab);
    }
    return stateForTab;
  }

  // The top page navigated or the tab closed: every frame copy went with its document.
  function resetTabForFrameCopies(tabIdForReset) {
    tabStatesForFrameCopies.delete(tabIdForReset);
    Array.from(pendingCopiesForFrameCopies.keys()).forEach(function (keyForReset) {
      if (keyForReset.indexOf(String(tabIdForReset) + ':') === 0) pendingCopiesForFrameCopies.delete(keyForReset);
    });
  }

  function executeScriptForFrameCopies(injectionForExecute) {
    return new Promise(function (resolveForExecute) {
      try {
        chrome.scripting.executeScript(injectionForExecute, function (resultsForExecute) {
          if (chrome.runtime.lastError) {
            resolveForExecute({ ok: false, error: chrome.runtime.lastError.message || 'Script injection failed.' });
            return;
          }
          resolveForExecute({ ok: true, results: Array.isArray(resultsForExecute) ? resultsForExecute : [] });
        });
      } catch (errForExecute) {
        resolveForExecute({ ok: false, error: (errForExecute && errForExecute.message) || 'Script injection failed.' });
      }
    });
  }

  function insertCssForFrameCopies(injectionForCss) {
    return new Promise(function (resolveForCss) {
      try {
        chrome.scripting.insertCSS(injectionForCss, function () {
          resolveForCss(!chrome.runtime.lastError);
        });
      } catch (errForCss) {
        resolveForCss(false);
      }
    });
  }

  // ---- Functions run inside a frame by executeScript. Each must be self-contained. ----

  // This document as the worker pairs it with its <iframe> (frameRules.buildFrameTree): its address,
  // window size, the origins of the frames around it, whether it was given the payment feature, and
  // the frames inside it worth knowing about, each with its content box in this window.
  function describeFrameInPageForFrameCopies() {
    var viewportWidthForDescribe = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var viewportHeightForDescribe = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    var ancestorsForDescribe = [];
    try { ancestorsForDescribe = Array.from(window.location.ancestorOrigins || []).map(String); } catch (errForAncestors) { ancestorsForDescribe = []; }
    // A frame is allowed the payment feature by default only when it is same-origin with its parent,
    // so a cross-origin frame that has it was given it by allow="payment" on its <iframe>.
    var paymentDelegatedForDescribe = false;
    try {
      var policyForDescribe = document.permissionsPolicy || document.featurePolicy;
      if (window.top !== window && policyForDescribe && typeof policyForDescribe.allowsFeature === 'function' &&
          policyForDescribe.allowsFeature('payment')) {
        paymentDelegatedForDescribe = !!ancestorsForDescribe[0] && ancestorsForDescribe[0] !== window.location.origin;
      }
    } catch (errForPolicy) { paymentDelegatedForDescribe = false; }
    var childrenForDescribe = [];
    var elementsForDescribe = document.querySelectorAll ? document.querySelectorAll('iframe, frame') : [];
    for (var indexForDescribe = 0; indexForDescribe < elementsForDescribe.length && childrenForDescribe.length < 40; indexForDescribe++) {
      var elementForDescribe = elementsForDescribe[indexForDescribe];
      var rectForDescribe = elementForDescribe.getBoundingClientRect();
      if (!rectForDescribe || rectForDescribe.width < 2 || rectForDescribe.height < 2) continue;
      var styleForDescribe = null;
      try { styleForDescribe = window.getComputedStyle(elementForDescribe); } catch (errForStyle) { styleForDescribe = null; }
      if (styleForDescribe && (styleForDescribe.visibility === 'hidden' || styleForDescribe.display === 'none' || Number(styleForDescribe.opacity) === 0)) continue;
      var padLeftForDescribe = styleForDescribe ? parseFloat(styleForDescribe.paddingLeft) || 0 : 0;
      var padTopForDescribe = styleForDescribe ? parseFloat(styleForDescribe.paddingTop) || 0 : 0;
      var padRightForDescribe = styleForDescribe ? parseFloat(styleForDescribe.paddingRight) || 0 : 0;
      var padBottomForDescribe = styleForDescribe ? parseFloat(styleForDescribe.paddingBottom) || 0 : 0;
      var srcForDescribe = '';
      try { srcForDescribe = String(elementForDescribe.src || elementForDescribe.getAttribute('src') || ''); } catch (errForSrc) { srcForDescribe = ''; }
      var originForDescribe = '';
      try { originForDescribe = srcForDescribe ? new URL(srcForDescribe, window.location.href).origin : 'null'; } catch (errForOrigin) { originForDescribe = ''; }
      var allowForDescribe = String(elementForDescribe.getAttribute('allow') || '').toLowerCase();
      var widthForDescribe = Math.max(0, (elementForDescribe.clientWidth || rectForDescribe.width) - padLeftForDescribe - padRightForDescribe);
      var heightForDescribe = Math.max(0, (elementForDescribe.clientHeight || rectForDescribe.height) - padTopForDescribe - padBottomForDescribe);
      var cappedWidthForDescribe = Math.min(rectForDescribe.width, viewportWidthForDescribe || rectForDescribe.width);
      var cappedHeightForDescribe = Math.min(rectForDescribe.height, viewportHeightForDescribe || rectForDescribe.height);
      childrenForDescribe.push({
        src: srcForDescribe.slice(0, 300),
        origin: originForDescribe,
        name: String(elementForDescribe.getAttribute('name') || '').slice(0, 120),
        title: String(elementForDescribe.getAttribute('title') || elementForDescribe.getAttribute('name') || '').slice(0, 120),
        payment: /(^|[;\s])payment(\s|;|$)/.test(allowForDescribe) || elementForDescribe.hasAttribute('allowpaymentrequest'),
        width: widthForDescribe,
        height: heightForDescribe,
        rect: {
          x: rectForDescribe.left + (elementForDescribe.clientLeft || 0) + padLeftForDescribe,
          y: rectForDescribe.top + (elementForDescribe.clientTop || 0) + padTopForDescribe,
          width: widthForDescribe,
          height: heightForDescribe
        },
        fraction: (cappedWidthForDescribe * cappedHeightForDescribe) / ((viewportWidthForDescribe * viewportHeightForDescribe) || 1)
      });
    }
    var hrefForDescribe = '';
    try { hrefForDescribe = String(window.location.href || ''); } catch (errForHref) { hrefForDescribe = ''; }
    var originOfPageForDescribe = '';
    try { originOfPageForDescribe = String(window.location.origin || ''); } catch (errForPageOrigin) { originOfPageForDescribe = ''; }
    return {
      href: hrefForDescribe.slice(0, 300),
      origin: originOfPageForDescribe,
      name: String(window.name || '').slice(0, 120),
      width: viewportWidthForDescribe,
      height: viewportHeightForDescribe,
      ancestors: ancestorsForDescribe,
      paymentDelegated: paymentDelegatedForDescribe,
      children: childrenForDescribe
    };
  }

  function probeFrameCopyInPageForFrameCopies() {
    var copyForProbe = globalThis.ABChatFrame;
    var aliveForProbe = false;
    try { aliveForProbe = !!(chrome.runtime && chrome.runtime.id); } catch (errForProbe) { aliveForProbe = false; }
    return {
      ready: !!(copyForProbe && copyForProbe.ready && aliveForProbe),
      refBase: copyForProbe && typeof copyForProbe.refBase === 'number' ? copyForProbe.refBase : 0
    };
  }

  function setFrameRefBaseInPageForFrameCopies(refBaseForSet) {
    globalThis.__abchatFrameRefBase = refBaseForSet;
    return true;
  }

  // ---- Slots ----

  // Rebuilds the slot table from the copies already in the tab's frames, after a worker restart.
  // A copy keeps its ref block for its document's life, so a slot is never handed out twice.
  async function syncSlotsForFrameCopies(tabIdForSync) {
    var stateForSync = tabStateForFrameCopies(tabIdForSync);
    if (stateForSync.synced) return stateForSync;
    var probedForSync = await executeScriptForFrameCopies({
      target: { tabId: tabIdForSync, allFrames: true },
      func: probeFrameCopyInPageForFrameCopies
    });
    if (probedForSync.ok) {
      probedForSync.results.forEach(function (resultForSync) {
        if (!resultForSync || resultForSync.frameId === 0) return;
        var readForSync = resultForSync.result || {};
        if (!readForSync.ready) return;
        var slotForSync = frameRulesForFrameCopies.slotForRef(readForSync.refBase);
        if (!slotForSync) return;
        stateForSync.slots.set(slotForSync, { frameId: resultForSync.frameId, documentId: resultForSync.documentId || '' });
        if (slotForSync >= stateForSync.nextSlot) stateForSync.nextSlot = slotForSync + 1;
      });
    }
    stateForSync.synced = true;
    return stateForSync;
  }

  async function entryForSlotForFrameCopies(tabIdForEntry, slotForEntry) {
    var stateForEntry = await syncSlotsForFrameCopies(tabIdForEntry);
    var entryForSlot = stateForEntry.slots.get(slotForEntry);
    return entryForSlot ? { slot: slotForEntry, frameId: entryForSlot.frameId, documentId: entryForSlot.documentId } : null;
  }

  async function slotForFrameForFrameCopies(tabIdForLookup, frameIdForLookup, documentIdForLookup) {
    var stateForLookup = await syncSlotsForFrameCopies(tabIdForLookup);
    var foundForLookup = 0;
    stateForLookup.slots.forEach(function (entryForLookup, slotForLookup) {
      if (entryForLookup.frameId !== frameIdForLookup) return;
      if (documentIdForLookup && entryForLookup.documentId && entryForLookup.documentId !== documentIdForLookup) return;
      foundForLookup = slotForLookup;
    });
    return foundForLookup;
  }

  // Loads the page tools into one frame if its current document has no live copy, and returns its
  // slot. A frame that navigated has a new document and gets a new slot, so a ref from the old
  // document can never act in the new one.
  function ensureCopyForFrameCopies(tabIdForEnsure, frameIdForEnsure) {
    var keyForEnsure = String(tabIdForEnsure) + ':' + String(frameIdForEnsure);
    var pendingForEnsure = pendingCopiesForFrameCopies.get(keyForEnsure);
    if (pendingForEnsure) return pendingForEnsure;
    var promiseForEnsure = (async function () {
      var stateForEnsure = await syncSlotsForFrameCopies(tabIdForEnsure);
      var targetForEnsure = { tabId: tabIdForEnsure, frameIds: [frameIdForEnsure] };
      var probeForEnsure = await executeScriptForFrameCopies({ target: targetForEnsure, func: probeFrameCopyInPageForFrameCopies });
      if (!probeForEnsure.ok || !probeForEnsure.results[0]) {
        return { ok: false, error: probeForEnsure.error || 'The embedded frame could not be reached.' };
      }
      var probedForEnsure = probeForEnsure.results[0];
      var documentIdForEnsure = probedForEnsure.documentId || '';
      var readForEnsure = probedForEnsure.result || {};
      if (readForEnsure.ready) {
        var existingSlotForEnsure = frameRulesForFrameCopies.slotForRef(readForEnsure.refBase);
        if (existingSlotForEnsure) {
          stateForEnsure.slots.set(existingSlotForEnsure, { frameId: frameIdForEnsure, documentId: documentIdForEnsure });
          if (existingSlotForEnsure >= stateForEnsure.nextSlot) stateForEnsure.nextSlot = existingSlotForEnsure + 1;
          return { ok: true, slot: existingSlotForEnsure, frameId: frameIdForEnsure, documentId: documentIdForEnsure };
        }
      }
      // A slot this frame held for an earlier document is dropped with that document.
      stateForEnsure.slots.forEach(function (entryForDrop, slotForDrop) {
        if (entryForDrop.frameId === frameIdForEnsure) stateForEnsure.slots.delete(slotForDrop);
      });
      var slotForEnsure = stateForEnsure.nextSlot;
      stateForEnsure.nextSlot += 1;
      var baseForEnsure = frameRulesForFrameCopies.refBaseForSlot(slotForEnsure);
      var setForEnsure = await executeScriptForFrameCopies({ target: targetForEnsure, func: setFrameRefBaseInPageForFrameCopies, args: [baseForEnsure] });
      if (!setForEnsure.ok) return { ok: false, error: setForEnsure.error || 'The embedded frame could not be reached.' };
      var loadForEnsure = await executeScriptForFrameCopies({ target: targetForEnsure, files: FRAME_TOOL_FILES_FOR_FRAME_COPIES });
      if (!loadForEnsure.ok) return { ok: false, error: loadForEnsure.error || 'The page tools could not be loaded into the embedded frame.' };
      var checkForEnsure = await executeScriptForFrameCopies({ target: targetForEnsure, func: probeFrameCopyInPageForFrameCopies });
      var checkedForEnsure = checkForEnsure.ok && checkForEnsure.results[0] ? (checkForEnsure.results[0].result || {}) : {};
      if (!checkedForEnsure.ready || checkedForEnsure.refBase !== baseForEnsure) {
        return { ok: false, error: 'The page tools did not start in the embedded frame.' };
      }
      var loadedDocumentIdForEnsure = (checkForEnsure.results[0] && checkForEnsure.results[0].documentId) || documentIdForEnsure;
      stateForEnsure.slots.set(slotForEnsure, { frameId: frameIdForEnsure, documentId: loadedDocumentIdForEnsure });
      return { ok: true, slot: slotForEnsure, frameId: frameIdForEnsure, documentId: loadedDocumentIdForEnsure };
    })();
    pendingCopiesForFrameCopies.set(keyForEnsure, promiseForEnsure);
    promiseForEnsure.then(function () { pendingCopiesForFrameCopies.delete(keyForEnsure); }, function () { pendingCopiesForFrameCopies.delete(keyForEnsure); });
    return promiseForEnsure;
  }

  // ---- Finding frames ----

  // Every frame of the tab, described by itself in one pass, and paired with its <iframe>.
  // Resolves { snapshots, byId, tree, topViewport }, or null when the tab cannot be scripted.
  async function snapshotTabForFrameCopies(tabIdForSnapshot) {
    var describedForSnapshot = await executeScriptForFrameCopies({
      target: { tabId: tabIdForSnapshot, allFrames: true },
      func: describeFrameInPageForFrameCopies
    });
    if (!describedForSnapshot.ok) return null;
    var snapshotsForTab = [];
    var byIdForTab = new Map();
    describedForSnapshot.results.forEach(function (resultForSnapshot) {
      if (!resultForSnapshot || !resultForSnapshot.result || typeof resultForSnapshot.frameId !== 'number') return;
      var snapshotForFrame = Object.assign({}, resultForSnapshot.result, {
        frameId: resultForSnapshot.frameId,
        documentId: resultForSnapshot.documentId || ''
      });
      snapshotsForTab.push(snapshotForFrame);
      byIdForTab.set(snapshotForFrame.frameId, snapshotForFrame);
    });
    var topForSnapshot = byIdForTab.get(0);
    if (!topForSnapshot) return null;
    return {
      snapshots: snapshotsForTab,
      byId: byIdForTab,
      tree: frameRulesForFrameCopies.buildFrameTree(snapshotsForTab),
      topViewport: { width: Number(topForSnapshot.width) || 0, height: Number(topForSnapshot.height) || 0 }
    };
  }

  // The frames a page tool reads, nested ones included, each with a live copy: from the top frame
  // down, frames that pass shouldReadFrame inside the top frame or inside a frame kept already, in
  // the order their parent lists them, up to MAX_FRAME_DEPTH levels and MAX_FRAMES in all. A frame
  // that could not be paired with its <iframe>, or cannot take a copy, is left out; the notes about
  // unreadable regions still cover it. shouldKeepForCollect replaces shouldReadFrame for a tool
  // that needs other frames: the video tool searches frames big enough to hold a player.
  async function collectReadableFramesForFrameCopies(tabIdForCollect, shouldKeepForCollect) {
    var keepTestForCollect = typeof shouldKeepForCollect === 'function' ? shouldKeepForCollect : frameRulesForFrameCopies.shouldReadFrame;
    var snapshotForCollect = await snapshotTabForFrameCopies(tabIdForCollect);
    if (!snapshotForCollect) return [];
    var treeForCollect = snapshotForCollect.tree;
    var maxFramesForCollect = frameRulesForFrameCopies.MAX_FRAMES || 6;
    var outForCollect = [];
    var levelForCollect = [0];
    for (var depthForCollect = 0; depthForCollect < (frameRulesForFrameCopies.MAX_FRAME_DEPTH || 3) && levelForCollect.length; depthForCollect++) {
      var nextLevelForCollect = [];
      for (var parentIndexForCollect = 0; parentIndexForCollect < levelForCollect.length; parentIndexForCollect++) {
        if (outForCollect.length >= maxFramesForCollect) break;
        var parentIdForCollect = levelForCollect[parentIndexForCollect];
        var keptForCollect = snapshotForCollect.snapshots.filter(function (snapForKeep) {
          var linkForKeep = treeForCollect[snapForKeep.frameId];
          return snapForKeep.frameId > 0 && linkForKeep && linkForKeep.parentFrameId === parentIdForCollect &&
            keepTestForCollect(linkForKeep.child);
        }).sort(function (aForSort, bForSort) {
          return treeForCollect[aForSort.frameId].childIndex - treeForCollect[bForSort.frameId].childIndex;
        }).slice(0, Math.max(0, maxFramesForCollect - outForCollect.length));
        var copiesForCollect = await Promise.all(keptForCollect.map(function (snapForCopy) {
          return ensureCopyForFrameCopies(tabIdForCollect, snapForCopy.frameId);
        }));
        for (var childIndexForCollect = 0; childIndexForCollect < keptForCollect.length; childIndexForCollect++) {
          var copyForCollect = copiesForCollect[childIndexForCollect];
          if (!copyForCollect || !copyForCollect.ok) continue;
          var snapForCollect = keptForCollect[childIndexForCollect];
          var linkForCollect = treeForCollect[snapForCollect.frameId];
          var childOriginForCollect = linkForCollect.child.origin && linkForCollect.child.origin !== 'null' ? linkForCollect.child.origin : '';
          outForCollect.push({
            slot: copyForCollect.slot,
            frameId: copyForCollect.frameId,
            documentId: copyForCollect.documentId,
            parentFrameId: parentIdForCollect,
            origin: childOriginForCollect || snapForCollect.origin || '',
            src: linkForCollect.child.src || snapForCollect.href || '',
            title: linkForCollect.child.title || '',
            payment: frameRulesForFrameCopies.paymentOfFrame(snapshotForCollect.snapshots, treeForCollect, snapForCollect.frameId)
          });
          nextLevelForCollect.push(snapForCollect.frameId);
        }
      }
      levelForCollect = nextLevelForCollect;
    }
    return outForCollect;
  }

  // Where a frame's window sits in the top window and whether it may take payments, read fresh.
  // Resolves null when the frame is gone, else { placed, offset, clip, viewport, payment, origin,
  // src }. placed is false when the frame could not be paired with one <iframe>, and then offset
  // and clip are null: an action that needs no point still runs, trusted input is refused.
  async function placementOfFrameForFrameCopies(tabIdForPlacement, frameIdForPlacement) {
    var snapshotForPlacement = await snapshotTabForFrameCopies(tabIdForPlacement);
    if (!snapshotForPlacement) return null;
    var snapForPlacement = snapshotForPlacement.byId.get(frameIdForPlacement);
    if (!snapForPlacement || !frameIdForPlacement) return null;
    var chainForPlacement = frameRulesForFrameCopies.chainToFrame(snapshotForPlacement.tree, frameIdForPlacement);
    var placedForPlacement = chainForPlacement
      ? frameRulesForFrameCopies.placementFromChain(chainForPlacement, snapshotForPlacement.topViewport)
      : null;
    var linkForPlacement = snapshotForPlacement.tree[frameIdForPlacement];
    return {
      placed: !!placedForPlacement,
      offset: placedForPlacement ? placedForPlacement.offset : null,
      clip: placedForPlacement ? placedForPlacement.clip : null,
      viewport: snapshotForPlacement.topViewport,
      payment: frameRulesForFrameCopies.paymentOfFrame(snapshotForPlacement.snapshots, snapshotForPlacement.tree, frameIdForPlacement),
      origin: snapForPlacement.origin || '',
      src: (linkForPlacement && linkForPlacement.child && linkForPlacement.child.src) || snapForPlacement.href || ''
    };
  }

  // ---- Calling a frame's copy ----

  // Sends a message to one frame's copy, addressed by frame and document so it can never reach a
  // newer document in the same frame. Resolves { ok, result } or { ok: false, error, gone }, gone
  // meaning the document is no longer there (it navigated or reloaded while the call ran).
  function callFrameForFrameCopies(tabIdForCall, frameForCall, messageForCall, timeoutMsForCall) {
    return new Promise(function (resolveForCall) {
      var settledForCall = false;
      var timerForCall = setTimeout(function () {
        if (settledForCall) return;
        settledForCall = true;
        resolveForCall({ ok: false, error: 'The embedded frame did not answer in time.', timedOut: true });
      }, typeof timeoutMsForCall === 'number' && timeoutMsForCall > 0 ? timeoutMsForCall : FRAME_CALL_TIMEOUT_MS_FOR_FRAME_COPIES);
      var optionsForCall = { frameId: frameForCall.frameId };
      if (frameForCall.documentId) optionsForCall.documentId = frameForCall.documentId;
      try {
        chrome.tabs.sendMessage(tabIdForCall, Object.assign({}, messageForCall, { frameTarget: true }), optionsForCall, function (responseForCall) {
          if (settledForCall) return;
          settledForCall = true;
          clearTimeout(timerForCall);
          if (chrome.runtime.lastError) {
            resolveForCall({ ok: false, gone: true, error: chrome.runtime.lastError.message || 'The embedded frame could not be reached.' });
            return;
          }
          resolveForCall({ ok: true, result: responseForCall });
        });
      } catch (errForCall) {
        if (settledForCall) return;
        settledForCall = true;
        clearTimeout(timerForCall);
        resolveForCall({ ok: false, gone: true, error: (errForCall && errForCall.message) || 'The embedded frame could not be reached.' });
      }
    });
  }

  // Every frame of a tab that holds a copy, for forwarding a stop.
  async function framesWithCopiesForFrameCopies(tabIdForList) {
    var stateForList = await syncSlotsForFrameCopies(tabIdForList);
    var outForList = [];
    stateForList.slots.forEach(function (entryForList, slotForList) {
      outForList.push({ slot: slotForList, frameId: entryForList.frameId, documentId: entryForList.documentId });
    });
    return outForList;
  }

  // ---- Content selector in frames ----

  // Selection mode turned on or off in a tab's top frame. On: the helper and the selector's styles
  // go into every frame (the helper exits at once in the top frame), and each frame is told. Off:
  // each frame that has the helper is told; nothing is loaded.
  async function setSelectorInFramesForFrameCopies(tabIdForSelector, enabledForSelector) {
    var allFramesTargetForSelector = { tabId: tabIdForSelector, allFrames: true };
    if (enabledForSelector) {
      await executeScriptForFrameCopies({ target: allFramesTargetForSelector, files: FRAME_SELECTOR_FILES_FOR_FRAME_COPIES });
      // The selector's outline and tooltip styles, once per frame document. The top frame has them
      // from the manifest, and inserting again would stack a copy on every toggle.
      var cssProbeForSelector = await executeScriptForFrameCopies({
        target: allFramesTargetForSelector,
        func: function () {
          var helperForCss = globalThis.ABChatContent && globalThis.ABChatContent.frameSelector;
          if (!helperForCss || helperForCss.cssInserted) return false;
          helperForCss.cssInserted = true;
          return true;
        }
      });
      var needsCssForSelector = cssProbeForSelector.ok
        ? cssProbeForSelector.results.filter(function (resultForCss) { return resultForCss && resultForCss.frameId > 0 && resultForCss.result === true; })
          .map(function (resultForCss) { return resultForCss.frameId; })
        : [];
      if (needsCssForSelector.length) {
        await insertCssForFrameCopies({ target: { tabId: tabIdForSelector, frameIds: needsCssForSelector }, files: ['styles.css'] });
      }
    }
    await executeScriptForFrameCopies({
      target: allFramesTargetForSelector,
      func: function (wantedForPage) {
        var helperForPage = globalThis.ABChatContent && globalThis.ABChatContent.frameSelector;
        if (helperForPage && typeof helperForPage.setWanted === 'function') helperForPage.setWanted(wantedForPage);
        return true;
      },
      args: [!!enabledForSelector]
    });
    return { ok: true };
  }

  // The pointer reached a frame while selection mode is on: that frame alone gets the selector
  // and the flattener it counts and captures with.
  // A frame that holds a copy of the page tools has the flattener already, and it is not loaded twice.
  async function loadSelectorCaptureForFrameCopies(tabIdForLoad, frameIdForLoad) {
    if (!frameIdForLoad) return { ok: false, error: 'Not a child frame.' };
    var targetForLoad = { tabId: tabIdForLoad, frameIds: [frameIdForLoad] };
    var presentForLoad = await executeScriptForFrameCopies({
      target: targetForLoad,
      func: function () {
        var toolsForPresent = (globalThis.ABChatContent && globalThis.ABChatContent.tools) || {};
        return { flattener: !!toolsForPresent.flattenedContent, selector: !!toolsForPresent.contentSelector };
      }
    });
    var hasForLoad = presentForLoad.ok && presentForLoad.results[0] ? (presentForLoad.results[0].result || {}) : {};
    var filesForLoad = FRAME_SELECTOR_CAPTURE_FILES_FOR_FRAME_COPIES.filter(function (fileForLoad) {
      if (fileForLoad === 'tools/flattenedContent.js') return !hasForLoad.flattener;
      if (fileForLoad === 'tools/contentSelector.js') return !hasForLoad.selector;
      return true;
    });
    if (!filesForLoad.length) return { ok: true };
    var loadedForLoad = await executeScriptForFrameCopies({ target: targetForLoad, files: filesForLoad });
    return loadedForLoad.ok ? { ok: true } : { ok: false, error: loadedForLoad.error };
  }

  nsForFrameCopies.frameCopies = {
    FRAME_TOOL_FILES: FRAME_TOOL_FILES_FOR_FRAME_COPIES.slice(),
    FRAME_SELECTOR_FILES: FRAME_SELECTOR_FILES_FOR_FRAME_COPIES.slice(),
    FRAME_SELECTOR_CAPTURE_FILES: FRAME_SELECTOR_CAPTURE_FILES_FOR_FRAME_COPIES.slice(),
    resetTab: resetTabForFrameCopies,
    entryForSlot: entryForSlotForFrameCopies,
    slotForFrame: slotForFrameForFrameCopies,
    ensureCopy: ensureCopyForFrameCopies,
    collectReadableFrames: collectReadableFramesForFrameCopies,
    placementOfFrame: placementOfFrameForFrameCopies,
    callFrame: callFrameForFrameCopies,
    framesWithCopies: framesWithCopiesForFrameCopies,
    setSelectorInFrames: setSelectorInFramesForFrameCopies,
    loadSelectorCapture: loadSelectorCaptureForFrameCopies
  };

  globalScopeForFrameCopies.ABChatBackground = nsForFrameCopies;
})();

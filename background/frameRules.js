(function () {
  var globalScopeForFrameRules = globalThis;
  var nsForFrameRules = globalScopeForFrameRules.ABChatBackground || {};

  // Pure rules for running the page tools inside a page's iframes. The service worker loads a copy
  // of the page tools into each large child frame (background/frameCopies.js) and merges what each
  // copy returns into the top frame's result, so the model reads and acts on an embedded app the
  // way it does on the page around it. This module holds the parts with no chrome.* or DOM
  // dependency: which frame a call goes to, which frames are worth reading, the payment-frame
  // refusal, and the merge of results. Loaded via importScripts in the service worker; the
  // CommonJS tail makes it testable from Node.

  // Each frame copy numbers its refs from its own block: slot N mints refs from N * FRAME_REF_BASE
  // upward, and the top frame mints from 1. The worker routes a page_act by the block its ref falls
  // in, so no result ever has its refs rewritten. The CDP fallback's refs (background/crossFrameAx.js)
  // start at 100000, below the first block, and are checked before these.
  var FRAME_REF_BASE_FOR_FRAME_RULES = 1000000;

  // A frame is read when its box covers at least this share of the window, measured with its
  // width and height capped to the window's, so a long frame below the fold still counts. Below
  // this a frame is an ad, a tracking pixel or a small widget, and its text would be noise.
  var MIN_FRAME_FRACTION_FOR_FRAME_RULES = 0.15;
  var MIN_FRAME_WIDTH_FOR_FRAME_RULES = 120;
  var MIN_FRAME_HEIGHT_FOR_FRAME_RULES = 80;
  // Frames read per call, nested ones included, and how deep the nesting is followed.
  var MAX_FRAMES_FOR_FRAME_RULES = 6;
  var MAX_FRAME_DEPTH_FOR_FRAME_RULES = 3;
  // The whole content read, top page and frames together, as page_read caps a single page.
  var MAX_CONTENT_CHARS_FOR_FRAME_RULES = 200000;

  function isRefNumberForFrameRules(valueForCheck) {
    return typeof valueForCheck === 'number' && isFinite(valueForCheck) && Math.floor(valueForCheck) === valueForCheck && valueForCheck > 0;
  }

  function refBaseForSlotForFrameRules(slotForBase) {
    var slotNumberForBase = Number(slotForBase);
    if (!isRefNumberForFrameRules(slotNumberForBase)) return 0;
    return slotNumberForBase * FRAME_REF_BASE_FOR_FRAME_RULES;
  }

  // 0 for a top-frame ref (and for the CDP fallback's range below the first block).
  function slotForRefForFrameRules(refForSlot) {
    var refNumberForSlot = Number(refForSlot);
    if (!isRefNumberForFrameRules(refNumberForSlot) || refNumberForSlot < FRAME_REF_BASE_FOR_FRAME_RULES) return 0;
    return Math.floor(refNumberForSlot / FRAME_REF_BASE_FOR_FRAME_RULES);
  }

  // Every ref a call names: page_act's ref, to_ref, fill fields and click_each refs, and
  // page_observe's within and after. A ref of 0 means "none" in page_act and is left out.
  function refsOfCallForFrameRules(toolForRefs, argsForRefs) {
    var outForRefs = [];
    var safeArgsForRefs = argsForRefs && typeof argsForRefs === 'object' ? argsForRefs : {};
    function addForRefs(valueForAdd) {
      var numberForAdd = Number(valueForAdd);
      if (isRefNumberForFrameRules(numberForAdd)) outForRefs.push(numberForAdd);
    }
    if (toolForRefs === 'page_act') {
      addForRefs(safeArgsForRefs.ref);
      addForRefs(safeArgsForRefs.to_ref);
      if (Array.isArray(safeArgsForRefs.fields)) {
        safeArgsForRefs.fields.forEach(function (fieldForRefs) { if (fieldForRefs) addForRefs(fieldForRefs.ref); });
      }
      if (Array.isArray(safeArgsForRefs.refs)) safeArgsForRefs.refs.forEach(addForRefs);
    } else if (toolForRefs === 'page_observe') {
      addForRefs(safeArgsForRefs.within);
      addForRefs(safeArgsForRefs.after);
    }
    return outForRefs;
  }

  // Which frame a call runs in. { slot: 0 } is the top frame (and, for page_read and a page_observe
  // with no within or after, the merge of the top frame and its frames). A call that names refs
  // from two frames, or from a frame and the top page, cannot run anywhere and gets an error.
  function routeOfCallForFrameRules(toolForRoute, argsForRoute) {
    var refsForRoute = refsOfCallForFrameRules(toolForRoute, argsForRoute);
    var slotsForRoute = [];
    refsForRoute.forEach(function (refForRoute) {
      var slotForRoute = slotForRefForFrameRules(refForRoute);
      if (slotsForRoute.indexOf(slotForRoute) === -1) slotsForRoute.push(slotForRoute);
    });
    if (slotsForRoute.length <= 1) return { slot: slotsForRoute.length ? slotsForRoute[0] : 0 };
    return {
      error: 'These refs belong to different parts of the page: some to an embedded frame and some to the page ' +
        'around it, or to two different frames. One call can only act within one of them. Split it into one call per part.'
    };
  }

  // A key or chord that types a character: one printable character, with no modifier other than
  // Shift. "Enter", "Tab", "Escape", arrows, "Space" and shortcuts such as "Ctrl+A" type nothing.
  function isTypingKeyComboForFrameRules(keysForCheck) {
    var textForCheck = String(keysForCheck == null ? '' : keysForCheck).trim();
    if (!textForCheck) return false;
    var partsForCheck = textForCheck.length === 1 ? [textForCheck] : textForCheck.split('+');
    var lastForCheck = partsForCheck[partsForCheck.length - 1];
    // "Shift++" splits into ["Shift", "", ""]; its key is the plus sign.
    if (lastForCheck === '' && textForCheck.charAt(textForCheck.length - 1) === '+') lastForCheck = '+';
    if (lastForCheck.length !== 1) return false;
    for (var iForCheck = 0; iForCheck < partsForCheck.length - 1; iForCheck++) {
      var modifierForCheck = partsForCheck[iForCheck].trim().toLowerCase();
      if (modifierForCheck && modifierForCheck !== 'shift') return false;
    }
    return true;
  }

  // In a frame the page lets take payments (an <iframe allow="payment">, or one inside such a
  // frame), the model may read, list and click, but never enter data: no type, fill or select, and
  // no key press that types a character. A card form lives in exactly such a frame. Returns the
  // refusal for the model, or '' when the action is allowed.
  function paymentFrameRefusalForFrameRules(argsForPayment) {
    var safeArgsForPayment = argsForPayment && typeof argsForPayment === 'object' ? argsForPayment : {};
    var actionForPayment = String(safeArgsForPayment.action || '').trim().toLowerCase();
    var refusedForPayment = actionForPayment === 'type' || actionForPayment === 'fill' || actionForPayment === 'select' ||
      (actionForPayment === 'press' && isTypingKeyComboForFrameRules(safeArgsForPayment.keys));
    if (!refusedForPayment) return '';
    return 'Refused: this control is inside an embedded payment frame, where entering text, choosing options or typing ' +
      'keys is not allowed, so nothing was sent. You can still read it, list its controls and click them. Ask the user ' +
      'to enter this themselves, and show them where with page_guide called without a ref, naming the field and the part ' +
      'of the page that holds it.';
  }

  // Whether a frame found in a page is read and merged. desc: { fraction, rect: { width, height } }.
  function shouldReadFrameForFrameRules(descForRead) {
    if (!descForRead) return false;
    var fractionForRead = Number(descForRead.fraction);
    var rectForRead = descForRead.rect || {};
    if (!(fractionForRead >= MIN_FRAME_FRACTION_FOR_FRAME_RULES)) return false;
    return Number(rectForRead.width) >= MIN_FRAME_WIDTH_FOR_FRAME_RULES && Number(rectForRead.height) >= MIN_FRAME_HEIGHT_FOR_FRAME_RULES;
  }

  // The video tool's page_look and page_seek search an embedded frame at least the size of the
  // smallest usable 16:9 player. page_read's share of the window is too strict here: a standard
  // 560x315 embed covers about a tenth of a laptop window.
  var MIN_VIDEO_FRAME_WIDTH_FOR_FRAME_RULES = 200;
  var MIN_VIDEO_FRAME_HEIGHT_FOR_FRAME_RULES = 112;

  function mayHoldVideoPlayerForFrameRules(descForVideo) {
    var rectForVideo = (descForVideo && descForVideo.rect) || descForVideo || {};
    return Number(rectForVideo.width) >= MIN_VIDEO_FRAME_WIDTH_FOR_FRAME_RULES
      && Number(rectForVideo.height) >= MIN_VIDEO_FRAME_HEIGHT_FOR_FRAME_RULES;
  }

  function videoIndexForFrameRules(indexForVideo) {
    return indexForVideo === undefined || indexForVideo === null || indexForVideo === '' ? 0 : Math.floor(Number(indexForVideo));
  }

  // Whether a page video call searches the page's frames. topList is the top frame's list:
  // { videos: [{ area }], frames: [{ area, width, height }] }. Frames are searched when one that
  // can hold a player is bigger on screen than the top frame's largest video, or when the index
  // asks for a video past the top frame's own. A YouTube watch page has no such frame, so its call
  // goes straight to the top frame.
  function pageVideoNeedsFramesForFrameRules(topListForNeed, indexForNeed) {
    var listForNeed = topListForNeed || {};
    var videosForNeed = Array.isArray(listForNeed.videos) ? listForNeed.videos : [];
    var framesForNeed = (Array.isArray(listForNeed.frames) ? listForNeed.frames : []).filter(mayHoldVideoPlayerForFrameRules);
    if (!framesForNeed.length) return false;
    var largestForNeed = videosForNeed.reduce(function (largest, videoForNeed) {
      return Math.max(largest, Number(videoForNeed && videoForNeed.area) || 0);
    }, 0);
    if (framesForNeed.some(function (frameForNeed) { return (Number(frameForNeed.area) || 0) > largestForNeed; })) return true;
    return videoIndexForFrameRules(indexForNeed) >= videosForNeed.length;
  }

  // Numbers the top frame's videos and the searched frames' together, largest first and the top
  // frame's first among equals, and finds the one the index names. frameLists: [{ videos: [{ area }] }]
  // in the order the frames were searched. Each list is in the order its own frame numbers its
  // videos, so localIndex is what that frame is sent. Returns { frameIndex (-1 for the top frame),
  // localIndex, index, count } or { error }.
  function pickPageVideoForFrameRules(topVideosForPick, frameListsForPick, indexForPick) {
    var allForPick = [];
    (Array.isArray(topVideosForPick) ? topVideosForPick : []).forEach(function (videoForPick, localForPick) {
      allForPick.push({ frameIndex: -1, localIndex: localForPick, area: Number(videoForPick && videoForPick.area) || 0, order: allForPick.length });
    });
    (Array.isArray(frameListsForPick) ? frameListsForPick : []).forEach(function (listForPick, frameIndexForPick) {
      (listForPick && Array.isArray(listForPick.videos) ? listForPick.videos : []).forEach(function (videoForPick, localForPick) {
        allForPick.push({ frameIndex: frameIndexForPick, localIndex: localForPick, area: Number(videoForPick && videoForPick.area) || 0, order: allForPick.length });
      });
    });
    if (!allForPick.length) {
      return { error: 'There is no video showing on this page or in the players embedded in it. Scroll it into view, or start it playing, and try again.' };
    }
    allForPick.sort(function (a, b) { return (b.area - a.area) || (a.order - b.order); });
    var indexForChoice = videoIndexForFrameRules(indexForPick);
    if (!Number.isFinite(indexForChoice) || indexForChoice < 0 || indexForChoice >= allForPick.length) {
      return { error: 'video_index must be from 0 to ' + (allForPick.length - 1) + '; there ' + (allForPick.length === 1 ? 'is 1 video' : 'are ' + allForPick.length + ' videos') + ' on the page.' };
    }
    var chosenForPick = allForPick[indexForChoice];
    return { frameIndex: chosenForPick.frameIndex, localIndex: chosenForPick.localIndex, index: indexForChoice, count: allForPick.length };
  }

  // How a frame is named to the model: its site, or "an inline frame" for one with no address of
  // its own (about:blank, srcdoc), which shows the page's own content.
  function frameLabelForFrameRules(frameForLabel) {
    var originForLabel = String((frameForLabel && frameForLabel.origin) || '');
    if (!originForLabel || originForLabel === 'null') return 'an inline frame';
    return originForLabel.replace(/^https?:\/\//i, '');
  }

  function frameHeaderForFrameRules(frameForHeader, detailForHeader) {
    return '[Embedded frame from ' + frameLabelForFrameRules(frameForHeader) + '. Its own text follows' +
      (detailForHeader ? ', ' + detailForHeader : '') + '.]';
  }

  // page_read content: the top page's text, then each frame's under a header naming it. The header
  // sits outside each frame's [EXTERNAL CONTENT] markers because it is the extension speaking. The
  // total stays within the single-page cap; a frame that does not fit is cut, or left out with a
  // line saying so, and truncated is set. frames: [{ frame, result }], result a page_read content
  // result from that frame's copy.
  function mergeReadContentForFrameRules(topForMerge, framesForMerge, maxCharsForMerge) {
    var capForMerge = typeof maxCharsForMerge === 'number' && maxCharsForMerge > 0 ? maxCharsForMerge : MAX_CONTENT_CHARS_FOR_FRAME_RULES;
    var outForMerge = Object.assign({}, topForMerge || {});
    var textForMerge = String(outForMerge.text || '');
    var truncatedForMerge = !!outForMerge.truncated;
    var readForMerge = [];
    (framesForMerge || []).forEach(function (entryForMerge) {
      var resultForEntry = entryForMerge && entryForMerge.result;
      if (!resultForEntry || resultForEntry.ok === false || typeof resultForEntry.text !== 'string' || !resultForEntry.text) return;
      var detailForEntry = resultForEntry.more_content_below
        ? 'and it loads more as it scrolls (scroll it with page_act scroll on one of its refs)'
        : '';
      var headerForEntry = '\n\n' + frameHeaderForFrameRules(entryForMerge.frame, detailForEntry) + '\n';
      var roomForEntry = capForMerge - textForMerge.length - headerForEntry.length;
      if (roomForEntry < 200) {
        textForMerge += '\n\n[An embedded frame from ' + frameLabelForFrameRules(entryForMerge.frame) +
          ' was left out because the page text reached the ' + capForMerge + '-character limit.]';
        truncatedForMerge = true;
        return;
      }
      var bodyForEntry = resultForEntry.text;
      if (bodyForEntry.length > roomForEntry) {
        bodyForEntry = bodyForEntry.slice(0, roomForEntry);
        truncatedForMerge = true;
      }
      if (resultForEntry.truncated) truncatedForMerge = true;
      textForMerge += headerForEntry + bodyForEntry;
      readForMerge.push(entryForMerge.frame);
    });
    outForMerge.text = textForMerge;
    outForMerge.truncated = truncatedForMerge;
    return { result: outForMerge, read: readForMerge };
  }

  // page_read find_text: the top page's matches, then each frame's, up to the call's limit. A
  // frame's matches say which frame they are in; their refs act inside it.
  function mergeFindTextForFrameRules(topForFind, framesForFind, limitForFind) {
    var outForFind = Object.assign({}, topForFind || {});
    var limitNumberForFind = typeof limitForFind === 'number' && limitForFind > 0 ? Math.min(50, Math.floor(limitForFind)) : 20;
    var matchesForFind = Array.isArray(outForFind.matches) ? outForFind.matches.slice() : [];
    var readForFind = [];
    (framesForFind || []).forEach(function (entryForFind) {
      var resultForEntry = entryForFind && entryForFind.result;
      if (!resultForEntry || resultForEntry.ok === false) return;
      readForFind.push(entryForFind.frame);
      var frameMatchesForEntry = Array.isArray(resultForEntry.matches) ? resultForEntry.matches : [];
      for (var iForEntry = 0; iForEntry < frameMatchesForEntry.length && matchesForFind.length < limitNumberForFind; iForEntry++) {
        matchesForFind.push(Object.assign({ frame: frameLabelForFrameRules(entryForFind.frame) }, frameMatchesForEntry[iForEntry]));
      }
    });
    if (Array.isArray(outForFind.matches) || matchesForFind.length) outForFind.matches = matchesForFind;
    outForFind.count = matchesForFind.length;
    outForFind.actionable = matchesForFind.filter(function (mForFind) { return mForFind && mForFind.ref != null; }).length;
    return { result: outForFind, read: readForFind };
  }

  // page_read selection: the top page's selection, or, when it has none, the first frame's.
  function mergeSelectionForFrameRules(topForSel, framesForSel) {
    if (topForSel && topForSel.selected) return { result: topForSel, read: [] };
    var entries = framesForSel || [];
    for (var iForSel = 0; iForSel < entries.length; iForSel++) {
      var resultForSel = entries[iForSel] && entries[iForSel].result;
      if (resultForSel && resultForSel.ok !== false && resultForSel.selected) {
        return { result: Object.assign({}, resultForSel, { frame: frameLabelForFrameRules(entries[iForSel].frame) }), read: [entries[iForSel].frame] };
      }
    }
    return { result: topForSel, read: [] };
  }

  // page_read context: the top page's heading outline, then each frame's under its own line.
  function mergeContextForFrameRules(topForCtx, framesForCtx) {
    var outForCtx = Object.assign({}, topForCtx || {});
    var textForCtx = String(outForCtx.text || '');
    var headingsForCtx = Array.isArray(outForCtx.headings) ? outForCtx.headings.slice() : [];
    var readForCtx = [];
    (framesForCtx || []).forEach(function (entryForCtx) {
      var resultForEntry = entryForCtx && entryForCtx.result;
      if (!resultForEntry || resultForEntry.ok === false) return;
      readForCtx.push(entryForCtx.frame);
      var frameTextForEntry = String(resultForEntry.text || '');
      if (!frameTextForEntry) return;
      textForCtx += (textForCtx ? '\n' : '') + '[Embedded frame from ' + frameLabelForFrameRules(entryForCtx.frame) + ']\n' +
        frameTextForEntry.split('\n').map(function (lineForCtx) { return '  ' + lineForCtx; }).join('\n');
      if (Array.isArray(resultForEntry.headings)) {
        resultForEntry.headings.forEach(function (headingForCtx) {
          headingsForCtx.push(Object.assign({ frame: frameLabelForFrameRules(entryForCtx.frame) }, headingForCtx));
        });
      }
    });
    outForCtx.text = textForCtx;
    if (Array.isArray(outForCtx.headings) || headingsForCtx.length) outForCtx.headings = headingsForCtx;
    return { result: outForCtx, read: readForCtx };
  }

  function sumCountsForFrameRules(intoForSum, fromForSum) {
    if (!fromForSum || typeof fromForSum !== 'object') return intoForSum;
    var outForSum = Object.assign({}, intoForSum || {});
    Object.keys(fromForSum).forEach(function (keyForSum) {
      var valueForSum = Number(fromForSum[keyForSum]);
      if (!isFinite(valueForSum)) return;
      outForSum[keyForSum] = (Number(outForSum[keyForSum]) || 0) + valueForSum;
    });
    return outForSum;
  }

  // page_observe (no within or after): the top page's controls, then each frame's. Counts add up,
  // truncated is set when any part was cut, and the omitted summaries combine, so a region ref or a
  // continue_with from a frame leads back into that frame. frames lists each frame merged and how
  // many of its controls are listed, which is why refs jump to a new block of numbers.
  function mergeObserveForFrameRules(topForObs, framesForObs) {
    var outForObs = Object.assign({}, topForObs || {});
    var hasItemsForObs = Array.isArray(outForObs.items);
    var itemsForObs = hasItemsForObs ? outForObs.items.slice() : [];
    var textForObs = typeof outForObs.text === 'string' ? outForObs.text : null;
    var countsForObs = outForObs.counts ? Object.assign({}, outForObs.counts) : null;
    var truncatedForObs = !!outForObs.truncated;
    var omittedForObs = outForObs.omitted ? Object.assign({}, outForObs.omitted) : null;
    var notesForObs = outForObs.note ? [String(outForObs.note)] : [];
    var framesSummaryForObs = [];
    var readForObs = [];
    (framesForObs || []).forEach(function (entryForObs) {
      var resultForEntry = entryForObs && entryForObs.result;
      if (!resultForEntry || resultForEntry.ok === false) return;
      readForObs.push(entryForObs.frame);
      var frameItemsForEntry = Array.isArray(resultForEntry.items) ? resultForEntry.items : [];
      itemsForObs = itemsForObs.concat(frameItemsForEntry);
      if (textForObs !== null && typeof resultForEntry.text === 'string' && resultForEntry.text) {
        textForObs += '\n' + '[Embedded frame from ' + frameLabelForFrameRules(entryForObs.frame) + ']\n' + resultForEntry.text;
      }
      if (resultForEntry.counts) countsForObs = sumCountsForFrameRules(countsForObs, resultForEntry.counts);
      if (resultForEntry.truncated) truncatedForObs = true;
      if (resultForEntry.omitted) {
        var frameOmittedForEntry = resultForEntry.omitted;
        if (!omittedForObs) {
          omittedForObs = Object.assign({}, frameOmittedForEntry);
        } else {
          omittedForObs.count = (Number(omittedForObs.count) || 0) + (Number(frameOmittedForEntry.count) || 0);
          if (Array.isArray(frameOmittedForEntry.regions)) {
            omittedForObs.regions = (Array.isArray(omittedForObs.regions) ? omittedForObs.regions : []).concat(frameOmittedForEntry.regions);
          }
          if (frameOmittedForEntry.other) omittedForObs.other = (Number(omittedForObs.other) || 0) + (Number(frameOmittedForEntry.other) || 0);
          // inside names one region holding every left-out control, which no longer holds once two
          // parts both left controls out.
          delete omittedForObs.inside;
          if (!omittedForObs.continue_with && frameOmittedForEntry.continue_with) omittedForObs.continue_with = frameOmittedForEntry.continue_with;
        }
      }
      if (resultForEntry.note && notesForObs.indexOf(String(resultForEntry.note)) === -1) notesForObs.push(String(resultForEntry.note));
      framesSummaryForObs.push({ frame: frameLabelForFrameRules(entryForObs.frame), listed: frameItemsForEntry.length });
    });
    if (hasItemsForObs || itemsForObs.length) {
      outForObs.items = itemsForObs;
      outForObs.returned = itemsForObs.length;
    }
    if (textForObs !== null) outForObs.text = textForObs;
    if (countsForObs) outForObs.counts = countsForObs;
    outForObs.truncated = truncatedForObs;
    if (omittedForObs) outForObs.omitted = omittedForObs;
    if (notesForObs.length) outForObs.note = notesForObs.join(' ');
    if (framesSummaryForObs.length) outForObs.frames = framesSummaryForObs;
    return { result: outForObs, read: readForObs };
  }

  // The embedded regions the top page flagged as unreadable that no frame copy read. Their
  // hand-off note still applies; the rest were read and must not be described as unreadable.
  function regionsNotReadForFrameRules(regionsForCheck, framesReadForCheck) {
    var readOriginsForCheck = (framesReadForCheck || []).map(function (frameForCheck) {
      return String((frameForCheck && frameForCheck.origin) || '');
    });
    return (regionsForCheck || []).filter(function (regionForCheck) {
      return regionForCheck && readOriginsForCheck.indexOf(String(regionForCheck.origin || '')) === -1;
    });
  }

  // A look's box for a frame's control, moved into the top window by the frame's offset and kept
  // only when its centre shows in the part of the frame on screen and in the window. clip is the
  // frame's own box in the top window. Returns null for a box not to draw.
  function placeFrameBoxForFrameRules(boxForPlace, offsetForPlace, clipForPlace, viewportForPlace) {
    if (!boxForPlace || !offsetForPlace) return null;
    var xForPlace = Number(boxForPlace.x) + Number(offsetForPlace.x);
    var yForPlace = Number(boxForPlace.y) + Number(offsetForPlace.y);
    var widthForPlace = Number(boxForPlace.width);
    var heightForPlace = Number(boxForPlace.height);
    if (![xForPlace, yForPlace, widthForPlace, heightForPlace].every(isFinite) || widthForPlace < 2 || heightForPlace < 2) return null;
    var leftForPlace = Math.max(xForPlace, clipForPlace ? Number(clipForPlace.x) : -Infinity, 0);
    var topForPlace = Math.max(yForPlace, clipForPlace ? Number(clipForPlace.y) : -Infinity, 0);
    var rightForPlace = Math.min(xForPlace + widthForPlace,
      clipForPlace ? Number(clipForPlace.x) + Number(clipForPlace.width) : Infinity,
      viewportForPlace && viewportForPlace.width ? Number(viewportForPlace.width) : Infinity);
    var bottomForPlace = Math.min(yForPlace + heightForPlace,
      clipForPlace ? Number(clipForPlace.y) + Number(clipForPlace.height) : Infinity,
      viewportForPlace && viewportForPlace.height ? Number(viewportForPlace.height) : Infinity);
    var centreXForPlace = xForPlace + widthForPlace / 2;
    var centreYForPlace = yForPlace + heightForPlace / 2;
    if (centreXForPlace < leftForPlace || centreXForPlace > rightForPlace || centreYForPlace < topForPlace || centreYForPlace > bottomForPlace) return null;
    if (rightForPlace - leftForPlace < 2 || bottomForPlace - topForPlace < 2) return null;
    return { ref: boxForPlace.ref, x: leftForPlace, y: topForPlace, width: rightForPlace - leftForPlace, height: bottomForPlace - topForPlace };
  }

  // A trusted input point from a frame, moved into the top window. Returns null when the point
  // falls outside the part of the frame on screen or outside the window, where a dispatch would
  // land on something else.
  function placeFramePointForFrameRules(xForPoint, yForPoint, offsetForPoint, clipForPoint, viewportForPoint) {
    var topXForPoint = Number(xForPoint) + Number(offsetForPoint && offsetForPoint.x);
    var topYForPoint = Number(yForPoint) + Number(offsetForPoint && offsetForPoint.y);
    if (!isFinite(topXForPoint) || !isFinite(topYForPoint)) return null;
    if (clipForPoint) {
      if (topXForPoint < Number(clipForPoint.x) || topYForPoint < Number(clipForPoint.y) ||
          topXForPoint > Number(clipForPoint.x) + Number(clipForPoint.width) ||
          topYForPoint > Number(clipForPoint.y) + Number(clipForPoint.height)) return null;
    }
    if (viewportForPoint) {
      if (topXForPoint < 0 || topYForPoint < 0 || topXForPoint > Number(viewportForPoint.width) || topYForPoint > Number(viewportForPoint.height)) return null;
    }
    return { x: topXForPoint, y: topYForPoint };
  }

  // Which <iframe> each frame is. Chrome gives a content script no way to ask an <iframe> element
  // for its frame id (chrome.runtime.getFrameId is not there in a content script or in an
  // executeScript function), so every frame describes itself and lists its own <iframe> elements,
  // and this pairs them. A frame's window is its <iframe>'s content box, so the size must agree; the
  // address and the name decide between elements of the same size. location.ancestorOrigins gives
  // a frame's depth and its parent's origin.
  //
  // snapshots: [{ frameId, origin, href, name, width, height, ancestors: [parent origin, ...,
  //   top origin], paymentDelegated, children: [{ src, origin, name, payment, rect, width, height,
  //   fraction, title }] }], the top frame with frameId 0 and no ancestors.
  // Returns { [frameId]: { parentFrameId, child, childIndex, ambiguous, candidatesPayment } } for
  // each frame paired. ambiguous means two <iframe> elements fit it equally well (twin frames), so
  // its place on screen is unknown; candidatesPayment is true when any of them may take payments.
  function frameMatchScoreForFrameRules(snapshotForScore, childForScore) {
    if (!childForScore) return -1;
    if (Math.abs(Number(snapshotForScore.width) - Number(childForScore.width)) > 2 ||
        Math.abs(Number(snapshotForScore.height) - Number(childForScore.height)) > 2) return -1;
    var scoreForMatch = 1;
    if (childForScore.src && snapshotForScore.href && childForScore.src === snapshotForScore.href) scoreForMatch += 4;
    else if (childForScore.origin && childForScore.origin !== 'null' && childForScore.origin === snapshotForScore.origin) scoreForMatch += 2;
    if (childForScore.name && childForScore.name === snapshotForScore.name) scoreForMatch += 1;
    return scoreForMatch;
  }

  function ancestorsOfSnapshotForFrameRules(snapshotForAncestors) {
    return snapshotForAncestors && Array.isArray(snapshotForAncestors.ancestors) ? snapshotForAncestors.ancestors : [];
  }

  function buildFrameTreeForFrameRules(snapshotsForTree) {
    var listForTree = Array.isArray(snapshotsForTree) ? snapshotsForTree.filter(Boolean) : [];
    var outForTree = {};
    listForTree.forEach(function (snapshotForTree) {
      if (!snapshotForTree.frameId) return;
      var depthForTree = ancestorsOfSnapshotForFrameRules(snapshotForTree).length;
      if (!depthForTree) return;
      var parentOriginForTree = String(ancestorsOfSnapshotForFrameRules(snapshotForTree)[0] || '');
      var bestScoreForTree = -1;
      var bestForTree = [];
      listForTree.forEach(function (candidateForTree) {
        if (candidateForTree === snapshotForTree) return;
        if (ancestorsOfSnapshotForFrameRules(candidateForTree).length !== depthForTree - 1) return;
        // An origin hidden from the frame reads as "null" and rules nothing out.
        if (parentOriginForTree && parentOriginForTree !== 'null' && String(candidateForTree.origin || '') !== parentOriginForTree) return;
        (Array.isArray(candidateForTree.children) ? candidateForTree.children : []).forEach(function (childForTree, childIndexForTree) {
          var scoreForTree = frameMatchScoreForFrameRules(snapshotForTree, childForTree);
          if (scoreForTree < 0 || scoreForTree < bestScoreForTree) return;
          var matchForTree = { parentFrameId: candidateForTree.frameId, child: childForTree, childIndex: childIndexForTree };
          if (scoreForTree > bestScoreForTree) {
            bestScoreForTree = scoreForTree;
            bestForTree = [matchForTree];
          } else {
            bestForTree.push(matchForTree);
          }
        });
      });
      if (!bestForTree.length) return;
      outForTree[snapshotForTree.frameId] = {
        parentFrameId: bestForTree[0].parentFrameId,
        child: bestForTree[0].child,
        childIndex: bestForTree[0].childIndex,
        ambiguous: bestForTree.length > 1,
        candidatesPayment: bestForTree.some(function (matchForPay) { return !!(matchForPay.child && matchForPay.child.payment); })
      };
    });
    return outForTree;
  }

  // The chain from the top window down to frameId as [{ frameId, child }], child being the frame's
  // <iframe> as its parent lists it. null when a link is missing or ambiguous.
  function chainToFrameForFrameRules(treeForChain, frameIdForChain) {
    var chainForFrame = [];
    var currentForChain = frameIdForChain;
    for (var stepForChain = 0; stepForChain < 12 && currentForChain; stepForChain++) {
      var linkForChain = treeForChain && treeForChain[currentForChain];
      if (!linkForChain || linkForChain.ambiguous) return null;
      chainForFrame.unshift({ frameId: currentForChain, child: linkForChain.child });
      currentForChain = linkForChain.parentFrameId;
    }
    return currentForChain === 0 ? chainForFrame : null;
  }

  // Where a frame's window sits in the top window, from its chain: offset is added to a point in
  // the frame to get the same point in the top window, and clip is the part of the frame showing
  // there (each frame around it clips it).
  function placementFromChainForFrameRules(chainForPlacement, topViewportForPlacement) {
    var viewportForPlacement = {
      width: Number(topViewportForPlacement && topViewportForPlacement.width) || 0,
      height: Number(topViewportForPlacement && topViewportForPlacement.height) || 0
    };
    var offsetXForPlacement = 0;
    var offsetYForPlacement = 0;
    var clipForPlacement = { x: 0, y: 0, width: viewportForPlacement.width, height: viewportForPlacement.height };
    (chainForPlacement || []).forEach(function (linkForPlacement) {
      var rectForLink = (linkForPlacement.child && linkForPlacement.child.rect) || { x: 0, y: 0, width: 0, height: 0 };
      var leftForLink = offsetXForPlacement + Number(rectForLink.x);
      var topForLink = offsetYForPlacement + Number(rectForLink.y);
      var clippedLeftForLink = Math.max(leftForLink, clipForPlacement.x);
      var clippedTopForLink = Math.max(topForLink, clipForPlacement.y);
      var rightForLink = Math.min(leftForLink + Number(rectForLink.width), clipForPlacement.x + clipForPlacement.width);
      var bottomForLink = Math.min(topForLink + Number(rectForLink.height), clipForPlacement.y + clipForPlacement.height);
      clipForPlacement = {
        x: clippedLeftForLink,
        y: clippedTopForLink,
        width: Math.max(0, rightForLink - clippedLeftForLink),
        height: Math.max(0, bottomForLink - clippedTopForLink)
      };
      offsetXForPlacement = leftForLink;
      offsetYForPlacement = topForLink;
    });
    return { offset: { x: offsetXForPlacement, y: offsetYForPlacement }, clip: clipForPlacement, viewport: viewportForPlacement };
  }

  // Whether a frame may take payments: it reports the page gave it the payment feature
  // (paymentDelegated, read from the frame's own permissions policy, which only a cross-origin frame
  // can report), its <iframe> carries allow="payment", or a frame around it may. Errs toward yes: an
  // unknown frame, or twin <iframe> elements of which one may take payments, count as a payment
  // frame. A frame that cannot be paired counts when any frame of its ancestors' origins at a
  // shallower depth may take payments.
  function paymentOfFrameForFrameRules(snapshotsForPayment, treeForPayment, frameIdForPayment) {
    var byIdForPayment = {};
    (Array.isArray(snapshotsForPayment) ? snapshotsForPayment : []).forEach(function (snapForIndex) {
      if (snapForIndex) byIdForPayment[snapForIndex.frameId] = snapForIndex;
    });
    function linkPaysForPayment(linkForPays) {
      return !!(linkForPays && (linkForPays.ambiguous ? linkForPays.candidatesPayment : (linkForPays.child && linkForPays.child.payment)));
    }
    var currentForPayment = frameIdForPayment;
    for (var stepForPayment = 0; stepForPayment < 12 && currentForPayment; stepForPayment++) {
      var snapForPayment = byIdForPayment[currentForPayment];
      if (!snapForPayment) return true;
      if (snapForPayment.paymentDelegated) return true;
      var linkForPayment = treeForPayment && treeForPayment[currentForPayment];
      if (!linkForPayment) {
        var ancestorsForPayment = ancestorsOfSnapshotForFrameRules(snapForPayment);
        var depthForPayment = ancestorsForPayment.length;
        return Object.keys(byIdForPayment).some(function (keyForOther) {
          var otherForPayment = byIdForPayment[keyForOther];
          if (!otherForPayment || !otherForPayment.frameId) return false;
          var otherDepthForPayment = ancestorsOfSnapshotForFrameRules(otherForPayment).length;
          if (otherDepthForPayment < 1 || otherDepthForPayment >= depthForPayment) return false;
          if (ancestorsForPayment[depthForPayment - 1 - otherDepthForPayment] !== otherForPayment.origin) return false;
          return !!otherForPayment.paymentDelegated || linkPaysForPayment(treeForPayment && treeForPayment[otherForPayment.frameId]);
        });
      }
      if (linkPaysForPayment(linkForPayment)) return true;
      currentForPayment = linkForPayment.parentFrameId;
    }
    return false;
  }

  nsForFrameRules.frameRules = {
    FRAME_REF_BASE: FRAME_REF_BASE_FOR_FRAME_RULES,
    MIN_FRAME_FRACTION: MIN_FRAME_FRACTION_FOR_FRAME_RULES,
    MAX_FRAMES: MAX_FRAMES_FOR_FRAME_RULES,
    MAX_FRAME_DEPTH: MAX_FRAME_DEPTH_FOR_FRAME_RULES,
    MAX_CONTENT_CHARS: MAX_CONTENT_CHARS_FOR_FRAME_RULES,
    refBaseForSlot: refBaseForSlotForFrameRules,
    slotForRef: slotForRefForFrameRules,
    refsOfCall: refsOfCallForFrameRules,
    routeOfCall: routeOfCallForFrameRules,
    isTypingKeyCombo: isTypingKeyComboForFrameRules,
    paymentFrameRefusal: paymentFrameRefusalForFrameRules,
    shouldReadFrame: shouldReadFrameForFrameRules,
    mayHoldVideoPlayer: mayHoldVideoPlayerForFrameRules,
    pageVideoNeedsFrames: pageVideoNeedsFramesForFrameRules,
    pickPageVideo: pickPageVideoForFrameRules,
    frameLabel: frameLabelForFrameRules,
    mergeReadContent: mergeReadContentForFrameRules,
    mergeFindText: mergeFindTextForFrameRules,
    mergeSelection: mergeSelectionForFrameRules,
    mergeContext: mergeContextForFrameRules,
    mergeObserve: mergeObserveForFrameRules,
    regionsNotRead: regionsNotReadForFrameRules,
    placeFrameBox: placeFrameBoxForFrameRules,
    placeFramePoint: placeFramePointForFrameRules,
    buildFrameTree: buildFrameTreeForFrameRules,
    chainToFrame: chainToFrameForFrameRules,
    placementFromChain: placementFromChainForFrameRules,
    paymentOfFrame: paymentOfFrameForFrameRules
  };

  globalScopeForFrameRules.ABChatBackground = nsForFrameRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForFrameRules.frameRules;
  }
})();

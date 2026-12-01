// When the agent loop shows the chat model the screen after page_act or page_observe, which refs
// it draws, where each number goes, and what the result says about it.
//
// page_act and page_observe describe the page as a list of controls. A person driving the page
// sees it, and notices what the list leaves out: which control is greyed out, what a dialog says,
// that a click opened nothing. take_screenshot shows the screen too, but its picture has no refs on
// it, so what the model saw there could not be acted on, and its description tells the model to
// use it only as a last resort. A look draws each listed control's ref on the capture, so the
// picture and the list name the same things.
//
// A look is taken when the model asks (look: true), and on its own after a page_act whose result
// is unclear: the page reported no change, a commit click left its dialog open with nothing said,
// or the action failed. Those are the steps where a model otherwise clicks again or reports a
// success it cannot see. Looks taken on their own are capped per run.
//
// Pure: no DOM, no chrome.*, so tests/pageLook.test.js requires it. It loads in the offscreen
// document only, where the loop and the renderer run.
(function () {
  const globalScopeForPageLook = globalThis;
  const nsForPageLook = globalScopeForPageLook.ABChatAgent || {};

  const LIMITS_FOR_PAGE_LOOK = Object.freeze({
    // Looks a run takes on its own. One the model asks for is not counted here; it is held only to
    // the picture limits every tool shares (agent/fileViewRules.js).
    autoPerRun: 6,
    // Refs drawn on one picture. A page_observe list holds at most 200.
    maxLabels: 200,
    // Tag size in the picture's own pixels, after scaling to the size the model is sent. Small, since
    // a tag hides what is under it.
    tagFontPx: 12,
    tagPadPx: 3,
    tagHeightPx: 16,
    boxLinePx: 2,
    // A tag outside its box keeps at least this far from every other control, drawn or not. Closer,
    // it reads as belonging to either.
    tagGapPx: 3,
    // Controls the tab measures as obstacles: on screen, not listed, not covered.
    maxObstacles: 400,
    // A look taken on its own after a page_act is cropped to the area around the acted control
    // when the whole screen would be drawn smaller than the page's own size (a wide window, or a
    // 1x screen): that area, in CSS pixels, drawn at this scale. 960 x 640 at 1.25 is 1200 x 800,
    // under the 1.15 megapixels some providers scale a picture down to. The crop widens, up to
    // maxWidth, to hold the acted control's whole row, since a row's name is what says which row
    // its buttons belong to; 1228 at 1.25 is the 1536 pixels a picture may have.
    crop: Object.freeze({ width: 960, height: 640, maxWidth: 1228, scale: 1.25 }),
    cropBelowScale: 1
  });

  const COLORS_FOR_PAGE_LOOK = Object.freeze({ box: '#e11d48', tag: '#e11d48', text: '#ffffff' });

  const AUTO_REASONS_FOR_PAGE_LOOK = { no_change: true, dialog_stayed: true, failed: true };

  function truthyArgForPageLook(valueForTruthy) {
    return valueForTruthy === true || valueForTruthy === 'true';
  }

  // Why to look after this result: 'asked', 'no_change', 'dialog_stayed', 'failed', or '' for no
  // look. args are the model's arguments, result the tool's result as the loop received it, with
  // the tab's private _lookHint still on it.
  function lookReasonForPageLook(toolNameForReason, argsForReason, resultForReason) {
    if (toolNameForReason !== 'page_act' && toolNameForReason !== 'page_observe') return '';
    const result = resultForReason;
    if (!result || typeof result !== 'object') return '';
    if (result.cancelled === true || result.consent_required === true) return '';
    if (truthyArgForPageLook(argsForReason && argsForReason.look)) return 'asked';
    if (toolNameForReason !== 'page_act') return '';
    // A tab that opened, or a page that loaded, is a reaction the result already reports.
    if (result.navigated === true || Array.isArray(result.opened_tabs)) return '';
    if (result.ok === false) {
      // A stale ref comes back with a fresh list to pick from, and an argument error is the
      // model's own mistake; neither is a question about the screen. A failed action carries the
      // page's snapshot, and the screen says what stopped it.
      if (result.stale_ref === true || result.snapshotId == null) return '';
      return 'failed';
    }
    if (result._lookHint === 'dialog_stayed') return 'dialog_stayed';
    if (typeof result.effect === 'string' && /no observable change|no change yet/i.test(result.effect)) return 'no_change';
    return '';
  }

  function isAutoReasonForPageLook(reasonForAuto) {
    return AUTO_REASONS_FOR_PAGE_LOOK[reasonForAuto] === true;
  }

  // The controls a result listed. A page_act that navigated lists the landed page's controls under
  // landed_page.
  function listedItemsForPageLook(resultForItems) {
    const result = resultForItems || {};
    return Array.isArray(result.items) ? result.items
      : (result.landed_page && Array.isArray(result.landed_page.items) ? result.landed_page.items : []);
  }

  // The refs a result listed that can be on screen: not covered, not scrolled away.
  function lookRefsForPageLook(resultForRefs) {
    const items = listedItemsForPageLook(resultForRefs);
    const refs = [];
    items.forEach(function (item) {
      if (!item || !Number.isInteger(item.ref) || item.ref <= 0) return;
      const state = item.state || {};
      if (state.covered || state.offscreen) return;
      if (refs.indexOf(item.ref) === -1) refs.push(item.ref);
    });
    return refs.slice(0, LIMITS_FOR_PAGE_LOOK.maxLabels);
  }

  // How many controls a result listed as off the screen: scrolled past the window's edge, or out
  // of a scrolled container. A look draws none of them, and without a word on why, a model that
  // listed a long page with include_offscreen sees 20 boxes for 80 controls and has to guess.
  function offScreenCountForPageLook(resultForCount) {
    const seen = [];
    listedItemsForPageLook(resultForCount).forEach(function (item) {
      if (!item || !Number.isInteger(item.ref) || item.ref <= 0) return;
      if (!(item.state && item.state.offscreen)) return;
      if (seen.indexOf(item.ref) === -1) seen.push(item.ref);
    });
    return seen.length;
  }

  function overlapsForPageLook(a, b) {
    return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  }

  // Whether a is within gap pixels of b, overlapping included.
  function nearForPageLook(a, b, gap) {
    return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
  }

  // The tag's spot inside its own box. A wide box is usually a field or a list row with its text at
  // the left, so the tag goes at its right end; a box narrower than the tag gets the tag centred
  // over it; any other box gets it at the left. Vertically it is centred, so a tag on a box shorter
  // than itself spills evenly and still reads as that box's.
  function insideSpotsForPageLook(box, width, height) {
    const y = Math.round(box.y + (box.height - height) / 2);
    const left = { x: Math.round(box.x), y: y, width: width, height: height };
    const right = { x: Math.round(box.x + box.width - width), y: y, width: width, height: height };
    const centre = { x: Math.round(box.x + (box.width - width) / 2), y: y, width: width, height: height };
    if (box.width < width) return [centre];
    if (box.width >= width * 4) return [right, left];
    return [left, right];
  }

  // Where each ref's tag goes. boxes: [{ ref, x, y, width, height }] in picture pixels, tagWidths:
  // { ref: width } as measured by the renderer, canvas: { width, height }, obstacles: the boxes of
  // other controls on screen that are not drawn, [{ x, y, width, height }]. A tag hides what is
  // under it, so it first tries, in turn, just left of its box, just above its top left corner, just
  // below it and just right of it, and takes the first spot inside the picture that covers no
  // earlier tag and keeps tagGapPx from every other box and obstacle. Left comes first because a
  // stacked form keeps its margin there, while the field's label sits above it and its error line
  // below. Right is last: a link in a table row, packed between its checkbox and the rows above
  // and below, has room only there, and inside it the tag would hide the row's name. With no such
  // spot the tag goes inside its own box, never outside onto another control: a tag inside a box
  // can only be that box's, while one pushed against a neighbour reads as the neighbour's. On a
  // stacked list whose items touch, that is what keeps the numbers from swapping places.
  // Returns [{ ref, box, tag: { x, y, width, height } }] in the order given.
  function placeTagsForPageLook(boxesForPlace, tagWidthsForPlace, canvasForPlace, obstaclesForPlace) {
    const canvasWidth = Math.max(1, Number(canvasForPlace && canvasForPlace.width) || 1);
    const canvasHeight = Math.max(1, Number(canvasForPlace && canvasForPlace.height) || 1);
    const height = LIMITS_FOR_PAGE_LOOK.tagHeightPx;
    const gap = LIMITS_FOR_PAGE_LOOK.tagGapPx;
    const boxes = (Array.isArray(boxesForPlace) ? boxesForPlace : []).filter(Boolean);
    const obstacles = (Array.isArray(obstaclesForPlace) ? obstaclesForPlace : []).filter(Boolean);
    const placed = [];
    const out = [];
    boxes.forEach(function (box) {
      const width = Math.max(height, Math.ceil(Number(tagWidthsForPlace && tagWidthsForPlace[box.ref]) || height));
      const outside = [
        { x: box.x - width, y: box.y },
        { x: box.x, y: box.y - height },
        { x: box.x, y: box.y + box.height },
        { x: box.x + box.width, y: box.y }
      ].map(function (spot) {
        return { x: Math.round(spot.x), y: Math.round(spot.y), width: width, height: height };
      });
      const inCanvas = function (spot) {
        return spot.x >= 0 && spot.y >= 0 && spot.x + spot.width <= canvasWidth && spot.y + spot.height <= canvasHeight;
      };
      const clearOfTags = function (spot) {
        return !placed.some(function (other) { return overlapsForPageLook(spot, other); });
      };
      const clearOfControls = function (spot) {
        return !boxes.some(function (other) { return other !== box && nearForPageLook(spot, other, gap); }) &&
          !obstacles.some(function (other) { return nearForPageLook(spot, other, gap); });
      };
      const clamp = function (spot) {
        return {
          x: Math.max(0, Math.min(spot.x, canvasWidth - spot.width)),
          y: Math.max(0, Math.min(spot.y, canvasHeight - spot.height)),
          width: spot.width,
          height: spot.height
        };
      };
      let chosen = outside.find(function (spot) { return inCanvas(spot) && clearOfTags(spot) && clearOfControls(spot); }) || null;
      if (!chosen) {
        const inside = insideSpotsForPageLook(box, width, height).map(clamp);
        chosen = inside.find(clearOfTags) || inside[0];
      }
      placed.push(chosen);
      out.push({ ref: box.ref, box: box, tag: chosen });
    });
    return out;
  }

  // Rectangles in CSS pixels of the viewport, moved into the picture: scaled, and with a crop,
  // shifted by its corner and cut to it. A drawn box is kept only when its centre is in the crop, so
  // a control cut in half at the edge is not numbered; an obstacle is kept when any of it is.
  function transformRectsForPageLook(rectsForTransform, viewportForTransform, pictureForTransform, cropForTransform, withRefs) {
    const viewportWidth = Number(viewportForTransform && viewportForTransform.width) || 0;
    const pictureWidth = Number(pictureForTransform && pictureForTransform.width) || 0;
    if (!(viewportWidth > 0 && pictureWidth > 0)) return [];
    const crop = cropForTransform && cropForTransform.width > 0 && cropForTransform.height > 0 ? cropForTransform : null;
    const originX = crop ? crop.x : 0;
    const originY = crop ? crop.y : 0;
    const factor = pictureWidth / (crop ? crop.width : viewportWidth);
    const out = [];
    (Array.isArray(rectsForTransform) ? rectsForTransform : []).forEach(function (rect) {
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
      if (withRefs && !Number.isInteger(rect.ref)) return;
      let x = rect.x;
      let y = rect.y;
      let right = rect.x + rect.width;
      let bottom = rect.y + rect.height;
      if (crop) {
        if (withRefs) {
          const cx = x + rect.width / 2;
          const cy = y + rect.height / 2;
          if (cx < crop.x || cx > crop.x + crop.width || cy < crop.y || cy > crop.y + crop.height) return;
        }
        x = Math.max(x, crop.x);
        y = Math.max(y, crop.y);
        right = Math.min(right, crop.x + crop.width);
        bottom = Math.min(bottom, crop.y + crop.height);
        if (right <= x || bottom <= y) return;
      }
      const moved = {
        x: Math.round((x - originX) * factor),
        y: Math.round((y - originY) * factor),
        width: Math.max(1, Math.round((right - x) * factor)),
        height: Math.max(1, Math.round((bottom - y) * factor))
      };
      out.push(withRefs ? { ref: rect.ref, x: moved.x, y: moved.y, width: moved.width, height: moved.height } : moved);
    });
    return out;
  }

  // Boxes from the tab, in CSS pixels of a viewport, moved into a picture of the given size, or of
  // the given crop of the viewport.
  function scaleBoxesForPageLook(labelsForScale, viewportForScale, pictureForScale, cropForScale) {
    return transformRectsForPageLook(labelsForScale, viewportForScale, pictureForScale, cropForScale, true);
  }

  function scaleRectsForPageLook(rectsForScale, viewportForScale, pictureForScale, cropForScale) {
    return transformRectsForPageLook(rectsForScale, viewportForScale, pictureForScale, cropForScale, false);
  }

  // What part of the capture the picture shows, and at what size. capture: the capture's size in
  // its own pixels; viewport: the page's size in CSS pixels; focus: the acted control's box in CSS
  // pixels, given only for a look taken on its own after a page_act, with row, the box of the
  // table row, list item or card around it, when there is one; imageEdge: the longest side a
  // picture may have. The whole screen is scaled to fit imageEdge. When that draws the page smaller
  // than its own size and there is a focus, the picture is instead the area around the focus
  // (LIMITS.crop), widened to hold the row when it can be, and drawn at LIMITS.crop.scale,
  // enlarged from the capture if the screen is 1x. Returns { crop: { x, y, width, height } in CSS
  // pixels or null, source: the same area in capture pixels, picture: { width, height } }.
  function planPictureForPageLook(captureForPlan, viewportForPlan, focusForPlan, imageEdgeForPlan) {
    const captureWidth = Math.max(1, Number(captureForPlan && captureForPlan.width) || 1);
    const captureHeight = Math.max(1, Number(captureForPlan && captureForPlan.height) || 1);
    const viewportWidth = Math.max(1, Number(viewportForPlan && viewportForPlan.width) || captureWidth);
    const viewportHeight = Math.max(1, Number(viewportForPlan && viewportForPlan.height) || captureHeight);
    const edge = Math.max(1, Number(imageEdgeForPlan) || 1536);
    const fit = Math.min(1, edge / Math.max(captureWidth, captureHeight));
    const whole = {
      crop: null,
      source: { x: 0, y: 0, width: captureWidth, height: captureHeight },
      picture: { width: Math.max(1, Math.round(captureWidth * fit)), height: Math.max(1, Math.round(captureHeight * fit)) }
    };
    const cssScale = whole.picture.width / viewportWidth;
    const focus = focusForPlan;
    if (!focus || !(focus.width > 0) || !(focus.height > 0) || !(cssScale < LIMITS_FOR_PAGE_LOOK.cropBelowScale)) return whole;
    const row = focus.row && focus.row.width > 0 && focus.row.height > 0 ? focus.row : null;
    const maxCropWidth = Math.min(viewportWidth, LIMITS_FOR_PAGE_LOOK.crop.maxWidth);
    // A row that fits is held whole, with a little room on each side; one that does not is
    // centred on the control, as without a row.
    const rowFits = !!row && row.width + 16 <= maxCropWidth;
    const cropWidth = Math.min(viewportWidth, Math.max(LIMITS_FOR_PAGE_LOOK.crop.width, rowFits ? row.width + 16 : 0));
    const cropHeight = Math.min(viewportHeight, LIMITS_FOR_PAGE_LOOK.crop.height);
    const centreX = rowFits ? row.x + row.width / 2 : focus.x + focus.width / 2;
    const centreY = focus.y + focus.height / 2;
    const cropX = Math.round(Math.max(0, Math.min(viewportWidth - cropWidth, centreX - cropWidth / 2)));
    const cropY = Math.round(Math.max(0, Math.min(viewportHeight - cropHeight, centreY - cropHeight / 2)));
    const scale = Math.min(LIMITS_FOR_PAGE_LOOK.crop.scale, edge / Math.max(cropWidth, cropHeight));
    const perCss = captureWidth / viewportWidth;
    return {
      crop: { x: cropX, y: cropY, width: cropWidth, height: cropHeight },
      source: {
        x: Math.round(cropX * perCss),
        y: Math.round(cropY * perCss),
        width: Math.max(1, Math.min(captureWidth, Math.round(cropWidth * perCss))),
        height: Math.max(1, Math.min(captureHeight, Math.round(cropHeight * perCss)))
      },
      picture: { width: Math.max(1, Math.round(cropWidth * scale)), height: Math.max(1, Math.round(cropHeight * scale)) }
    };
  }

  const REASON_TEXTS_FOR_PAGE_LOOK = {
    asked: '',
    no_change: 'The page reported no change after this action, so the screen is shown to you to check what happened.',
    dialog_stayed: 'The dialog stayed open after this click and the page said nothing, so the screen is shown to you to check for an error or a disabled button.',
    failed: 'This action failed, so the screen is shown to you to see what is in the way.'
  };

  // The line before the picture in the message that carries it.
  function pictureLabelForPageLook(toolNameForLabel, argsForLabel, croppedForLabel) {
    const args = argsForLabel || {};
    let what = 'Screen for page_observe';
    if (toolNameForLabel === 'page_act') {
      const action = typeof args.action === 'string' ? args.action : 'action';
      what = 'Screen after page_act ' + action + (Number.isInteger(Number(args.ref)) && Number(args.ref) > 0 ? ' on ref ' + Number(args.ref) : '');
    }
    if (croppedForLabel) return what + ', the area around the control acted on, with the ref of each listed control in it in a red box';
    return what + ', with the ref of each listed control on screen in a red box';
  }

  // The look field of the result when the picture was drawn. offScreenForShown: how many listed
  // controls are off the screen (offScreenCount).
  function shownNoteForPageLook(reasonForShown, drawnForShown, movedForShown, croppedForShown, offScreenForShown) {
    const drawn = Math.max(0, Math.floor(Number(drawnForShown) || 0));
    const moved = Math.max(0, Math.floor(Number(movedForShown) || 0));
    const offScreen = Math.max(0, Math.floor(Number(offScreenForShown) || 0));
    const listed = croppedForShown ? ' listed control' + (drawn === 1 ? '' : 's') + ' in that area' : ' listed control' + (drawn === 1 ? '' : 's');
    let text = (REASON_TEXTS_FOR_PAGE_LOOK[reasonForShown] ? REASON_TEXTS_FOR_PAGE_LOOK[reasonForShown] + ' ' : '')
      + (croppedForShown ? 'The area of the screen around the control you acted on' : 'The screen')
      + ' is in the next message, this once, with ' + (drawn
        ? 'the ref of ' + drawn + listed + ' drawn in red boxes. Act on those refs as usual.'
        : 'no refs drawn, since none of the listed controls is ' + (croppedForShown ? 'in it.' : 'on screen.'));
    if (moved) text += ' ' + moved + ' control' + (moved === 1 ? '' : 's') + ' moved while the screen was captured and ' + (moved === 1 ? 'is' : 'are') + ' not boxed.';
    // page_act reaches an off-screen control without a scroll first, so the model is told it need
    // not scroll to act, and how to see one if it wants to.
    if (offScreen) {
      text += ' ' + offScreen + ' listed control' + (offScreen === 1 ? ' is' : 's are') + ' off the screen' + (drawn ? ' and not boxed' : '') + '.'
        + ' page_act reaches a control off the screen without a scroll first. To see one, call page_act with action "scroll", its ref and look: true.';
    }
    if (croppedForShown) text += ' To see the whole screen, call page_observe with look: true.';
    return text;
  }

  // The look field when a look the model asked for could not be shown. A look taken on its own
  // that fails says nothing, since the model did not ask for it.
  function notShownNoteForPageLook(whyForNotShown) {
    const why = String(whyForNotShown || '').trim();
    return 'Not shown: ' + (why || 'the screen could not be captured.') + (/[.!?]$/.test(why) ? '' : '.');
  }

  const NOT_SHOWN_REASONS_FOR_PAGE_LOOK = Object.freeze({
    blind: 'this model cannot see pictures',
    refused: 'the model\'s provider refused pictures earlier in this reply',
    budget: 'no more pictures can be shown in this reply',
    notActive: 'the tab is behind another tab, and only the tab in front can be captured. Bring it to the front with switch_tab first'
  });

  nsForPageLook.pageLookRules = {
    LIMITS: LIMITS_FOR_PAGE_LOOK,
    COLORS: COLORS_FOR_PAGE_LOOK,
    NOT_SHOWN: NOT_SHOWN_REASONS_FOR_PAGE_LOOK,
    lookReason: lookReasonForPageLook,
    isAutoReason: isAutoReasonForPageLook,
    lookRefs: lookRefsForPageLook,
    offScreenCount: offScreenCountForPageLook,
    placeTags: placeTagsForPageLook,
    scaleBoxes: scaleBoxesForPageLook,
    scaleRects: scaleRectsForPageLook,
    planPicture: planPictureForPageLook,
    pictureLabel: pictureLabelForPageLook,
    shownNote: shownNoteForPageLook,
    notShownNote: notShownNoteForPageLook
  };
  globalScopeForPageLook.ABChatAgent = nsForPageLook;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageLook.pageLookRules;
  }
})();

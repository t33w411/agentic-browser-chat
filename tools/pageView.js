// page_view's collector, in the page's content script. The agent loop runs in the offscreen
// document, which cannot see the page, so it delegates '__page_view_collect__' here (through the
// service worker and content/main.js). This finds the images, drawings and videos on the page,
// numbers the ones a call takes (the rules are in agent/pageViewRules.js), takes one screen
// capture with the panel hidden when any of them is on screen, and hands back what the offscreen
// tool needs to draw each one: where to cut it from the capture, the address to download it from,
// or its pixels as a data URL. Drawing, downloading and the grid happen in the offscreen document.
//
// It changes nothing on the page and scrolls nothing: scrolling would move the user's view and
// set off lazy loading. It holds no listener, timer or element, only the last numbering, so a
// later call can show some of those items full size.
(function () {
  const globalScopeForPageView = globalThis;
  const contentNamespaceForPageView = globalScopeForPageView.ABChatContent || {};

  const PANEL_HOST_ID_FOR_PAGE_VIEW = 'abchat-panel-shadow-host';

  // The last numbering: the page's address and, per number, the element held weakly, so an item
  // the page drops is freed and its number then reports it gone.
  let lastNumberingForPageView = null;

  function rulesForPageView() {
    return (globalScopeForPageView.ABChatAgent || {}).pageViewRules || null;
  }

  function weakRefForPageView(elementForRef) {
    if (typeof WeakRef === 'function') return new WeakRef(elementForRef);
    return { deref: function () { return elementForRef; } };
  }

  function absoluteUrlForPageView(rawForUrl) {
    const raw = String(rawForUrl || '').trim();
    if (!raw) return '';
    try {
      return new URL(raw, document.baseURI).href;
    } catch (err) {
      return '';
    }
  }

  function isHttpUrlForPageView(urlForCheck) {
    return /^https?:\/\//i.test(String(urlForCheck || ''));
  }

  // The largest candidate in a srcset, by its width or density descriptor.
  function largestSrcsetUrlForPageView(srcsetForPick) {
    const text = String(srcsetForPick || '').trim();
    if (!text) return '';
    let best = '';
    let bestSize = -1;
    text.split(/,\s+/).forEach(function (part) {
      const pieces = part.trim().split(/\s+/);
      if (!pieces[0]) return;
      const descriptor = pieces[1] || '1x';
      const size = parseFloat(descriptor) * (/w$/i.test(descriptor) ? 1 : 1000);
      if (size > bestSize) {
        bestSize = size;
        best = pieces[0];
      }
    });
    return best;
  }

  // An image's address. Lazy loaders park a tiny placeholder in src and the real address in srcset
  // or a data- attribute until the image nears the screen, which an off-screen image has not.
  function imageSourceForPageView(imageForSource) {
    const current = String(imageForSource.currentSrc || imageForSource.getAttribute('src') || '');
    const placeholder = !current || (/^data:/i.test(current) && current.length < 400);
    if (!placeholder) return absoluteUrlForPageView(current) || current;
    const attributes = ['data-src', 'data-lazy-src', 'data-original', 'data-url', 'data-lazy'];
    for (let i = 0; i < attributes.length; i++) {
      const value = imageForSource.getAttribute(attributes[i]);
      if (value) return absoluteUrlForPageView(value);
    }
    const srcset = imageForSource.getAttribute('srcset') || imageForSource.getAttribute('data-srcset') || '';
    const fromSrcset = largestSrcsetUrlForPageView(srcset);
    if (fromSrcset) return absoluteUrlForPageView(fromSrcset);
    return current;
  }

  function rectForPageView(elementForRect) {
    const box = elementForRect.getBoundingClientRect();
    return {
      x: Math.round(box.x * 10) / 10,
      y: Math.round(box.y * 10) / 10,
      width: Math.round(box.width * 10) / 10,
      height: Math.round(box.height * 10) / 10
    };
  }

  // The inside of the containers that scroll or clip an item, judged as page_observe and looks
  // judge "on screen" (ABChatAgent.visibleRegion, from agent/toolExec.js, which loads first), or
  // null when none cuts the window. Without it, an image scrolled out of a carousel inside the
  // window counted as on screen and was cut from the capture where something else showed. Only an
  // item inside the window is measured, since its ancestors are walked, so a feed of thousands of
  // images pays for those on screen. An item no part of which can be seen gets an empty clip.
  function clipForPageView(elementForClip, rectForClip) {
    const inWindow = rectForClip.x < window.innerWidth && rectForClip.y < window.innerHeight
      && rectForClip.x + rectForClip.width > 0 && rectForClip.y + rectForClip.height > 0;
    if (!inWindow) return null;
    const regionFn = (globalScopeForPageView.ABChatAgent || {}).visibleRegion;
    if (typeof regionFn !== 'function') return null;
    let region = null;
    try { region = regionFn(elementForClip); } catch (err) { return null; }
    if (!region) return { left: 0, top: 0, right: 0, bottom: 0 };
    if (!region.clipped) return null;
    return { left: region.left, top: region.top, right: region.right, bottom: region.bottom };
  }

  function isRenderedForPageView(elementForCheck) {
    try {
      if (typeof elementForCheck.checkVisibility === 'function') {
        return elementForCheck.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      }
      const style = getComputedStyle(elementForCheck);
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0;
    } catch (err) {
      return true;
    }
  }

  function textOfForPageView(elementForText) {
    return elementForText ? String(elementForText.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  // A short line on what an item is, from the page: its figure's caption, its own label or title,
  // or the link around it (a thumbnail's link usually carries the video's or product's title).
  function captionForPageView(elementForCaption) {
    const figure = elementForCaption.closest ? elementForCaption.closest('figure') : null;
    const figcaption = figure ? figure.querySelector('figcaption') : null;
    const fromFigure = textOfForPageView(figcaption);
    if (fromFigure) return fromFigure;
    const own = elementForCaption.getAttribute('aria-label') || elementForCaption.getAttribute('title') || '';
    if (own.trim()) return own;
    const link = elementForCaption.closest ? elementForCaption.closest('a[href]') : null;
    if (link) {
      const linkLabel = link.getAttribute('aria-label') || link.getAttribute('title') || textOfForPageView(link);
      if (linkLabel) return linkLabel;
    }
    return '';
  }

  function linkForPageView(elementForLink) {
    const link = elementForLink.closest ? elementForLink.closest('a[href]') : null;
    const href = link ? absoluteUrlForPageView(link.getAttribute('href')) : '';
    return isHttpUrlForPageView(href) ? href : '';
  }

  // document, plus every open shadow root under it except the extension's own panel, up to the
  // limit. Components built on shadow DOM keep their images there, out of reach of a plain query.
  function searchRootsForPageView(rules) {
    const roots = [document];
    const queue = [document];
    while (queue.length && roots.length < rules.LIMITS.shadowRoots) {
      const root = queue.shift();
      let all = [];
      try { all = root.querySelectorAll('*'); } catch (err) { all = []; }
      for (let i = 0; i < all.length && roots.length < rules.LIMITS.shadowRoots; i++) {
        const element = all[i];
        if (!element.shadowRoot || element.id === PANEL_HOST_ID_FOR_PAGE_VIEW) continue;
        roots.push(element.shadowRoot);
        queue.push(element.shadowRoot);
      }
    }
    return roots;
  }

  function queryAllForPageView(roots, selectorForQuery, limitForQuery) {
    const found = [];
    for (let r = 0; r < roots.length && found.length < limitForQuery; r++) {
      let list = [];
      try { list = roots[r].querySelectorAll(selectorForQuery); } catch (err) { list = []; }
      for (let i = 0; i < list.length && found.length < limitForQuery; i++) found.push(list[i]);
    }
    return found;
  }

  function firstCssUrlForPageView(backgroundForUrl) {
    const match = /url\(\s*(['"]?)(.*?)\1\s*\)/i.exec(String(backgroundForUrl || ''));
    return match ? absoluteUrlForPageView(match[2]) : '';
  }

  // Describes one element as a candidate for selectItems, or null when it is too small, hidden or
  // not something page_view shows. meta holds what the result lists for it.
  function describeElementForPageView(elementForDescribe, kindForDescribe, rules, backgroundUrlForDescribe) {
    const rect = rectForPageView(elementForDescribe);
    const minimum = kindForDescribe === 'image' || kindForDescribe === 'video' ? rules.LIMITS.minEdge : rules.LIMITS.minDrawnEdge;
    if (rect.width < minimum || rect.height < minimum) return null;
    const candidate = {
      kind: kindForDescribe,
      rect: rect,
      top: rect.y + window.scrollY,
      left: rect.x + window.scrollX,
      src: '',
      offScreenSource: false,
      meta: {}
    };
    const clip = clipForPageView(elementForDescribe, rect);
    if (clip) candidate.clip = clip;
    const meta = candidate.meta;
    if (kindForDescribe === 'image') {
      const src = imageSourceForPageView(elementForDescribe);
      candidate.src = src;
      meta.alt = elementForDescribe.getAttribute('alt') || '';
      meta.caption = captionForPageView(elementForDescribe);
      meta.link = linkForPageView(elementForDescribe);
      meta.src = isHttpUrlForPageView(src) ? src : '';
      meta.width = elementForDescribe.naturalWidth || 0;
      meta.height = elementForDescribe.naturalHeight || 0;
      candidate.offScreenSource = isHttpUrlForPageView(src) || /^blob:/i.test(src)
        || (/^data:image\//i.test(src) && src.length >= 400 && src.length <= rules.LIMITS.inlineMaxChars);
    } else if (kindForDescribe === 'background') {
      candidate.src = backgroundUrlForDescribe || '';
      meta.caption = elementForDescribe.getAttribute('aria-label') || elementForDescribe.getAttribute('title') || '';
      meta.link = linkForPageView(elementForDescribe);
      meta.src = isHttpUrlForPageView(candidate.src) ? candidate.src : '';
      candidate.offScreenSource = isHttpUrlForPageView(candidate.src);
    } else if (kindForDescribe === 'canvas') {
      meta.caption = captionForPageView(elementForDescribe);
      candidate.offScreenSource = true;
    } else if (kindForDescribe === 'svg') {
      const title = elementForDescribe.querySelector ? elementForDescribe.querySelector('title') : null;
      meta.caption = elementForDescribe.getAttribute('aria-label') || textOfForPageView(title);
    } else if (kindForDescribe === 'video') {
      meta.currentTime = elementForDescribe.currentTime;
      // The result reaches the offscreen document as JSON, which turns Infinity (a live stream's
      // duration) and NaN into null, so a live stream is marked here instead.
      const durationForVideo = elementForDescribe.duration;
      meta.duration = Number.isFinite(durationForVideo) ? durationForVideo : 0;
      meta.live = durationForVideo === Infinity;
      meta.paused = elementForDescribe.paused;
      meta.ended = elementForDescribe.ended;
      meta.muted = elementForDescribe.muted;
      meta.readyState = elementForDescribe.readyState;
      meta.width = elementForDescribe.videoWidth || 0;
      meta.height = elementForDescribe.videoHeight || 0;
      meta.caption = captionForPageView(elementForDescribe);
      const source = String(elementForDescribe.currentSrc || elementForDescribe.getAttribute('src') || '');
      meta.src = isHttpUrlForPageView(source) ? source : '';
      const poster = absoluteUrlForPageView(elementForDescribe.getAttribute('poster'));
      meta.poster = isHttpUrlForPageView(poster) ? poster : '';
      candidate.offScreenSource = !!meta.poster;
    } else if (kindForDescribe === 'embed') {
      const frameSrc = absoluteUrlForPageView(elementForDescribe.getAttribute('src'));
      meta.src = isHttpUrlForPageView(frameSrc) ? frameSrc : '';
      meta.caption = elementForDescribe.getAttribute('title') || elementForDescribe.getAttribute('aria-label') || '';
    }
    return candidate;
  }

  // Elements with a CSS background image, found under a grid of points across the viewport rather
  // than by reading every element's style, which on a large page costs more than the rest of the
  // call. Only the viewport is searched; off-screen backgrounds are left out.
  function backgroundElementsForPageView(rules) {
    const found = [];
    const seen = new Set();
    const columns = rules.LIMITS.backgroundSampleColumns;
    const rowsCount = rules.LIMITS.backgroundSampleRows;
    const width = window.innerWidth;
    const height = window.innerHeight;
    for (let row = 0; row < rowsCount; row++) {
      for (let column = 0; column < columns; column++) {
        const x = Math.round((column + 0.5) * width / columns);
        const y = Math.round((row + 0.5) * height / rowsCount);
        let stack = [];
        try { stack = document.elementsFromPoint(x, y); } catch (err) { stack = []; }
        for (let i = 0; i < stack.length; i++) {
          const element = stack[i];
          if (seen.has(element)) continue;
          seen.add(element);
          if (element === document.documentElement || element === document.body || element.id === PANEL_HOST_ID_FOR_PAGE_VIEW) continue;
          if (element.tagName === 'IMG' || element.tagName === 'VIDEO' || element.tagName === 'CANVAS') continue;
          let background = '';
          try { background = getComputedStyle(element).backgroundImage; } catch (err) { background = ''; }
          if (!background || background === 'none' || background.indexOf('url(') === -1) continue;
          const url = firstCssUrlForPageView(background);
          if (!url) continue;
          found.push({ element: element, url: url });
        }
      }
    }
    return found;
  }

  // Every candidate on the page, with the elements behind them, by candidate id.
  function gatherCandidatesForPageView(rules) {
    const roots = searchRootsForPageView(rules);
    const limit = rules.LIMITS.scanLimit;
    const list = [];
    const elements = new Map();
    const add = function (elementForAdd, kindForAdd, backgroundUrlForAdd) {
      const candidate = describeElementForPageView(elementForAdd, kindForAdd, rules, backgroundUrlForAdd);
      if (!candidate || !isRenderedForPageView(elementForAdd)) return;
      candidate.id = list.length + 1;
      list.push(candidate);
      elements.set(candidate.id, elementForAdd);
    };
    queryAllForPageView(roots, 'img', limit).forEach(function (image) { add(image, 'image'); });
    queryAllForPageView(roots, 'video', limit).forEach(function (video) { add(video, 'video'); });
    queryAllForPageView(roots, 'canvas', limit).forEach(function (canvas) { add(canvas, 'canvas'); });
    queryAllForPageView(roots, 'svg', limit).forEach(function (svg) {
      if (svg.parentElement && svg.parentElement.closest && svg.parentElement.closest('svg')) return;
      add(svg, 'svg');
    });
    queryAllForPageView(roots, 'iframe', limit).forEach(function (frame) {
      if (rules.isVideoEmbedUrl(absoluteUrlForPageView(frame.getAttribute('src')))) add(frame, 'embed');
    });
    backgroundElementsForPageView(rules).forEach(function (entry) { add(entry.element, 'background', entry.url); });
    return { list: list, elements: elements };
  }

  // A canvas's pixels as a JPEG data URL on white, no larger than 1536 pixels, or '' when the page
  // has drawn something from another site on it (reading it then throws).
  function canvasDataUrlForPageView(canvasForData, rules) {
    try {
      const width = canvasForData.width;
      const height = canvasForData.height;
      if (!(width > 0 && height > 0)) return '';
      const factor = Math.min(1, 1536 / Math.max(width, height));
      const copy = document.createElement('canvas');
      copy.width = Math.max(1, Math.round(width * factor));
      copy.height = Math.max(1, Math.round(height * factor));
      const context = copy.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, copy.width, copy.height);
      context.drawImage(canvasForData, 0, 0, copy.width, copy.height);
      const dataUrl = copy.toDataURL('image/jpeg', 0.85);
      copy.width = 0;
      copy.height = 0;
      return dataUrl.length <= rules.LIMITS.inlineMaxChars ? dataUrl : '';
    } catch (err) {
      return '';
    }
  }

  // A video's current frame at its own size, as a JPEG data URL, or '' when the page blocks reading
  // it (a video from another site without CORS) or it has no frame yet. Only for a full-size look
  // at a video shown smaller than it is: the screen holds only as many pixels as the player.
  function videoFrameDataUrlForPageView(videoForFrame, rules) {
    try {
      const width = videoForFrame.videoWidth;
      const height = videoForFrame.videoHeight;
      if (!(width > 0 && height > 0) || videoForFrame.readyState < 2) return '';
      const factor = Math.min(1, 1536 / Math.max(width, height));
      const copy = document.createElement('canvas');
      copy.width = Math.max(1, Math.round(width * factor));
      copy.height = Math.max(1, Math.round(height * factor));
      copy.getContext('2d').drawImage(videoForFrame, 0, 0, copy.width, copy.height);
      const dataUrl = copy.toDataURL('image/jpeg', 0.85);
      copy.width = 0;
      copy.height = 0;
      return dataUrl.length <= rules.LIMITS.inlineMaxChars ? dataUrl : '';
    } catch (err) {
      return '';
    }
  }

  // A blob: address belongs to the page's origin, so only the page side can read it.
  async function blobUrlDataForPageView(urlForBlob, rules) {
    try {
      const response = await fetch(urlForBlob);
      const blob = await response.blob();
      if (!/^image\//i.test(blob.type) || blob.size > rules.LIMITS.inlineMaxChars * 0.7) return '';
      return await new Promise(function (resolve) {
        const reader = new FileReader();
        reader.onload = function () { resolve(typeof reader.result === 'string' ? reader.result : ''); };
        reader.onerror = function () { resolve(''); };
        reader.readAsDataURL(blob);
      });
    } catch (err) {
      return '';
    }
  }

  // Where the offscreen tool gets an item's picture when the screen cannot be used.
  async function offScreenSourceForPageView(entryForSource, rules) {
    const candidate = entryForSource.candidate;
    const element = entryForSource.element;
    if (candidate.kind === 'image') {
      const src = candidate.src;
      if (isHttpUrlForPageView(src)) return { source: 'url', url: src, from: 'url' };
      if (/^data:image\//i.test(src) && src.length >= 400 && src.length <= rules.LIMITS.inlineMaxChars) return { source: 'inline', dataUrl: src, from: 'data' };
      if (/^blob:/i.test(src)) {
        const data = await blobUrlDataForPageView(src, rules);
        if (data) return { source: 'inline', dataUrl: data, from: 'data' };
      }
      return { reason: rules.MESSAGES.offScreenOnly };
    }
    if (candidate.kind === 'background' && isHttpUrlForPageView(candidate.src)) return { source: 'url', url: candidate.src, from: 'url' };
    if (candidate.kind === 'video' && candidate.meta.poster) return { source: 'url', url: candidate.meta.poster, from: 'poster' };
    if (candidate.kind === 'canvas') {
      const data = canvasDataUrlForPageView(element, rules);
      if (data) return { source: 'inline', dataUrl: data, from: 'canvas' };
      return { reason: 'The canvas can be read only from the screen, since the page drew something from another site on it. Scroll to it and call again.' };
    }
    return { reason: rules.MESSAGES.offScreenOnly };
  }

  function movedForPageView(beforeForMove, afterForMove, rules) {
    const limit = rules.LIMITS.stableMovePx;
    return Math.abs(beforeForMove.x - afterForMove.x) > limit || Math.abs(beforeForMove.y - afterForMove.y) > limit
      || Math.abs(beforeForMove.width - afterForMove.width) > limit || Math.abs(beforeForMove.height - afterForMove.height) > limit;
  }

  // args: { scope, kind, max, items }. Resolves to { ok, page, viewport, capture, items, notShown,
  // counts } or { ok: true, pdf: { url, title } } on a PDF, or { ok: false, error }.
  // Each item: { n, kind, onScreen, from, source: 'screen' | 'url' | 'inline', crop, url, dataUrl,
  // fallback, meta }; fallback is where to get the picture if the capture cannot be used.
  async function collectForPageView(argsForCollect) {
    const rules = rulesForPageView();
    if (!rules) return { ok: false, error: 'page_view is not ready in this tab yet. The page may still be loading.' };
    const args = argsForCollect || {};
    if (String(document.contentType || '').toLowerCase() === 'application/pdf') {
      return { ok: true, pdf: { url: location.href, title: document.title || '' } };
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const scrollBefore = { x: window.scrollX, y: window.scrollY };
    const full = Array.isArray(args.items) && args.items.length > 0;
    const chosen = [];
    const notShown = [];
    let counts = { total: 0, offScreen: 0, overMax: 0, needsScroll: 0 };

    if (full) {
      if (!lastNumberingForPageView) return { ok: false, error: rules.MESSAGES.nothingNumbered };
      if (lastNumberingForPageView.url !== location.href) return { ok: false, error: rules.MESSAGES.pageChanged };
      args.items.forEach(function (number) {
        const entry = lastNumberingForPageView.byLabel.get(Number(number));
        const element = entry ? entry.ref.deref() : null;
        if (!entry) {
          notShown.push({ n: Number(number), kind: 'unknown', meta: {}, reason: 'The last page_view call numbered ' + lastNumberingForPageView.byLabel.size + ' items, so there is no item ' + number + '.' });
          return;
        }
        if (!element || !element.isConnected) {
          notShown.push({ n: Number(number), kind: entry.kind, meta: {}, reason: rules.MESSAGES.gone });
          return;
        }
        const candidate = describeElementForPageView(element, entry.kind, rules, entry.kind === 'background' ? entry.src : '');
        if (!candidate) {
          notShown.push({ n: Number(number), kind: entry.kind, meta: {}, reason: 'It is now hidden or too small to show.' });
          return;
        }
        chosen.push({ n: Number(number), element: element, candidate: candidate });
      });
    } else {
      const gathered = gatherCandidatesForPageView(rules);
      const selected = rules.selectItems(gathered.list, { scope: args.scope, kind: args.kind, max: args.max, viewport: viewport });
      const byId = new Map(gathered.list.map(function (candidate) { return [candidate.id, candidate]; }));
      selected.chosen.forEach(function (pick) {
        chosen.push({ n: pick.label, element: gathered.elements.get(pick.id), candidate: byId.get(pick.id) });
      });
      counts = selected.counts;
      lastNumberingForPageView = {
        url: location.href,
        byLabel: new Map(chosen.map(function (entry) {
          return [entry.n, { ref: weakRefForPageView(entry.element), kind: entry.candidate.kind, src: entry.candidate.src }];
        }))
      };
    }

    const items = [];
    for (let i = 0; i < chosen.length; i++) {
      const entry = chosen[i];
      const candidate = entry.candidate;
      const ratio = rules.visibleRatio(candidate.rect, viewport, candidate.clip);
      const item = {
        n: entry.n,
        kind: candidate.kind,
        onScreen: ratio >= 0.98 ? true : (ratio >= rules.LIMITS.onScreenRatio ? 'partly' : false),
        meta: candidate.meta,
        rectBefore: candidate.rect
      };
      // Full size: an image shown smaller than it is gets more detail from its own file than from
      // the screen.
      const sharperFromFile = full && candidate.kind === 'image' && isHttpUrlForPageView(candidate.src)
        && candidate.meta.width > candidate.rect.width * (window.devicePixelRatio || 1) * 1.5;
      if (full && candidate.kind === 'video' && candidate.meta.width > candidate.rect.width * (window.devicePixelRatio || 1) * 1.25) {
        const frame = videoFrameDataUrlForPageView(entry.element, rules);
        if (frame) {
          items.push(Object.assign(item, { source: 'inline', dataUrl: frame, from: 'frame' }));
          continue;
        }
      }
      if (ratio >= rules.LIMITS.onScreenRatio && !sharperFromFile) {
        item.source = 'screen';
        item.from = 'screen';
        item.crop = rules.visiblePart(candidate.rect, viewport, candidate.clip);
        item.element = entry.element;
        item.candidate = candidate;
      } else {
        const off = await offScreenSourceForPageView(entry, rules);
        if (off.reason) {
          notShown.push({ n: entry.n, kind: candidate.kind, onScreen: item.onScreen, meta: candidate.meta, reason: off.reason });
          continue;
        }
        Object.assign(item, off);
      }
      items.push(item);
    }

    let capture = '';
    let captureError = '';
    const onScreenItems = items.filter(function (item) { return item.source === 'screen'; });
    if (onScreenItems.length) {
      const captureNs = contentNamespaceForPageView.screenshotCapture;
      const shot = captureNs && typeof captureNs.captureWithoutPanelUi === 'function'
        ? await captureNs.captureWithoutPanelUi({ format: 'jpeg' })
        : { ok: false, error: 'Screen capture is not available in this tab.' };
      if (shot && shot.ok && shot.dataUrl) {
        capture = shot.dataUrl;
      } else {
        captureError = (shot && shot.error) || 'The screen could not be captured.';
      }
      const scrolled = window.scrollX !== scrollBefore.x || window.scrollY !== scrollBefore.y;
      for (let i = 0; i < onScreenItems.length; i++) {
        const item = onScreenItems[i];
        const moved = !capture || scrolled || movedForPageView(item.rectBefore, rectForPageView(item.element), rules);
        if (moved) {
          const off = await offScreenSourceForPageView({ candidate: item.candidate, element: item.element }, rules);
          if (off.reason) {
            notShown.push({ n: item.n, kind: item.kind, onScreen: item.onScreen, meta: item.meta, reason: capture ? rules.MESSAGES.moved : captureError });
            items.splice(items.indexOf(item), 1);
          } else {
            delete item.crop;
            Object.assign(item, off);
          }
        }
      }
    }

    // Elements and measurements do not cross the message boundary.
    items.forEach(function (item) {
      delete item.element;
      delete item.candidate;
      delete item.rectBefore;
    });
    return {
      ok: true,
      page: { url: location.href, title: document.title || '' },
      viewport: viewport,
      capture: capture,
      items: items,
      notShown: notShown,
      counts: counts,
      max: args.max
    };
  }

  contentNamespaceForPageView.pageView = {
    collect: collectForPageView
  };
  globalScopeForPageView.ABChatContent = contentNamespaceForPageView;
})();

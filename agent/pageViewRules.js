// The rules of page_view, the tool that shows the chat model the images and videos on the current
// page as a numbered grid: what counts as an item, which items a call takes and how they are
// numbered, where each grid cell goes, when a drawn picture is blank, and the text the model reads.
//
// The content script (tools/pageView.js) uses the selection rules to number the items, and the
// agent loop's tool (agent/toolExec.js, in the offscreen document) uses the rest to draw and
// describe them, so this file is in all three script lists. The pictures reach the model the way
// view_file's do (agent/fileViewRules.js): once, in the request after the result, and never saved.
//
// Nothing here touches the DOM or chrome.*, so it exports through the CommonJS tail under Node
// (`module` is undefined in the browser, so that branch is inert there).
(function () {
  const globalScopeForPageView = globalThis;
  const nsForPageView = globalScopeForPageView.ABChatAgent || {};

  const LIMITS_FOR_PAGE_VIEW = Object.freeze({
    // Smallest rendered side, in CSS pixels, of an <img> counted as an item. Icons and avatars
    // fall below it.
    minEdge: 40,
    // The same for a canvas, an inline SVG, a video player in a frame and a CSS background image,
    // which are icons, sprites and decoration far more often than an <img> is.
    minDrawnEdge: 100,
    // An item counts as on screen when at least this share of it is in the viewport. Only then is
    // it cut out of a screen capture.
    onScreenRatio: 0.5,
    // Items per grid picture. Claude scales a 1,500 pixel sheet to about 1,070, so with three
    // across each cell keeps about 340 pixels, enough to tell what a photo or a thumbnail shows.
    perSheet: 9,
    defaultItems: 9,
    maxItems: 24,
    // Items a call can show full size, each as its own picture.
    fullItems: 4,
    // Elements of one tag read per call, and open shadow roots searched, so a feed with thousands
    // of images does not stall the page.
    scanLimit: 3000,
    shadowRoots: 300,
    // Background images are looked for under this many points across the viewport.
    backgroundSampleColumns: 10,
    backgroundSampleRows: 8,
    // An item whose box moved more than this between the measure and the capture is not cut out,
    // since the cut would show something else.
    stableMovePx: 3,
    fetchMaxBytes: 15 * 1024 * 1024,
    fetchTimeoutMs: 10000,
    fetchConcurrency: 6,
    // A data: or canvas picture handed over by the page, as a data URL, at most this long.
    inlineMaxChars: 4 * 1024 * 1024,
    pdfMaxBytes: 60 * 1024 * 1024,
    pdfTimeoutMs: 30000,
    textChars: 120,
    urlChars: 300,
    // Grid cells are laid out as if no item were wider than 2.4:1 or taller than 1:2, so a banner
    // does not shrink its row to a strip. The picture itself keeps its shape inside the cell.
    layoutAspectMin: 0.5,
    layoutAspectMax: 2.4,
    // A drawn picture is one flat colour when its brightness varies less than this. Protected
    // video, an image not loaded yet and a blank canvas all come out that way.
    uniformDeviation: 3,
    uniformRange: 14
  });

  const IMAGE_KINDS_FOR_PAGE_VIEW = { image: true, canvas: true, svg: true, background: true };
  const VIDEO_KINDS_FOR_PAGE_VIEW = { video: true, embed: true };

  // Sites whose players are embedded in a frame. The frame's own page cannot be read from the top
  // page, so such a player is shown only as cut from the screen.
  const VIDEO_EMBED_HOSTS_FOR_PAGE_VIEW = [
    'youtube.com', 'youtube-nocookie.com', 'vimeo.com', 'dailymotion.com', 'twitch.tv', 'wistia.com',
    'wistia.net', 'loom.com', 'streamable.com', 'jwplayer.com', 'jwplatform.com', 'brightcove.net',
    'vidyard.com', 'rumble.com', 'bilibili.com', 'kick.com', 'ted.com'
  ];

  function hostMatchesForPageView(hostForMatch, domainForMatch) {
    return hostForMatch === domainForMatch || hostForMatch.slice(-(domainForMatch.length + 1)) === '.' + domainForMatch;
  }

  // Whether a frame's address is a video player.
  function isVideoEmbedUrlForPageView(urlForEmbed) {
    let parsed = null;
    try { parsed = new URL(String(urlForEmbed || '')); } catch (err) { return false; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    if (hostMatchesForPageView(host, 'facebook.com')) return path.indexOf('/plugins/video') === 0;
    if (hostMatchesForPageView(host, 'tiktok.com')) return path.indexOf('/embed') !== -1;
    return VIDEO_EMBED_HOSTS_FOR_PAGE_VIEW.some(function (domain) { return hostMatchesForPageView(host, domain); });
  }

  // A list of whole numbers from an array or a string such as "1, 3-5". An empty array or string
  // means none, since some models fill every field they are shown.
  function parseNumberListForPageView(rawForList, whatForList) {
    if (rawForList === undefined || rawForList === null || rawForList === '') return { list: null };
    const parts = [];
    if (Array.isArray(rawForList)) {
      rawForList.forEach(function (part) { parts.push(part); });
    } else if (typeof rawForList === 'string' || typeof rawForList === 'number') {
      String(rawForList).split(',').forEach(function (part) { parts.push(part); });
    } else {
      return { error: whatForList + ' must be a list of numbers, such as [1, 3].' };
    }
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const text = String(parts[i] == null ? '' : parts[i]).trim();
      if (!text) continue;
      const range = /^(\d+)\s*-\s*(\d+)$/.exec(text);
      if (range) {
        const from = Number(range[1]);
        const to = Math.min(Number(range[2]), from + 100);
        if (from < 1 || to < from) return { error: 'The range "' + text + '" in ' + whatForList + ' is not valid. Numbers start at 1.' };
        for (let n = from; n <= to; n++) if (list.indexOf(n) === -1) list.push(n);
        continue;
      }
      if (!/^\d+$/.test(text) || Number(text) < 1) return { error: whatForList + ' must hold whole numbers from 1 up; "' + text + '" is not one.' };
      if (list.indexOf(Number(text)) === -1) list.push(Number(text));
    }
    return { list: list.length ? list : null };
  }

  // The arguments as { scope, kind, max, items, pages }, or { error }. items, when given, wins
  // over scope, kind and max. pages is left for the PDF path, which reads it with view_file's rule.
  function parseArgsForPageView(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const scope = args.scope === undefined || args.scope === null || args.scope === '' ? 'screen' : String(args.scope).trim().toLowerCase();
    if (scope !== 'screen' && scope !== 'page') return { error: 'scope must be "screen" or "page".' };
    const kind = args.kind === undefined || args.kind === null || args.kind === '' ? 'all' : String(args.kind).trim().toLowerCase();
    if (kind !== 'all' && kind !== 'images' && kind !== 'videos') return { error: 'kind must be "all", "images" or "videos".' };
    let max = LIMITS_FOR_PAGE_VIEW.defaultItems;
    if (args.max !== undefined && args.max !== null && args.max !== '') {
      const number = Math.floor(Number(args.max));
      if (!Number.isFinite(number) || number < 1) return { error: 'max must be a whole number from 1 to ' + LIMITS_FOR_PAGE_VIEW.maxItems + '.' };
      max = Math.min(number, LIMITS_FOR_PAGE_VIEW.maxItems);
    }
    const items = parseNumberListForPageView(args.items, 'items');
    if (items.error) return { error: items.error };
    if (items.list && items.list.length > LIMITS_FOR_PAGE_VIEW.fullItems) {
      return { error: 'Up to ' + LIMITS_FOR_PAGE_VIEW.fullItems + ' items can be shown full size at once; ' + items.list.length + ' were asked for.' };
    }
    return { scope: scope, kind: kind, max: max, items: items.list, pages: args.pages === undefined ? null : args.pages };
  }

  // The edges a box can be seen within: the viewport, cut to clip when one is given. clip is the
  // inside of the containers that scroll or clip the item, { left, top, right, bottom } in
  // viewport coordinates, from the collector. Without it, an image scrolled out of a carousel
  // counted as on screen and was cut from the capture where something else showed.
  function seenBoundsForPageView(viewportForBounds, clipForBounds) {
    const viewport = viewportForBounds || {};
    const bounds = { left: 0, top: 0, right: Number(viewport.width) || 0, bottom: Number(viewport.height) || 0 };
    if (clipForBounds && typeof clipForBounds === 'object') {
      bounds.left = Math.max(bounds.left, Number(clipForBounds.left) || 0);
      bounds.top = Math.max(bounds.top, Number(clipForBounds.top) || 0);
      bounds.right = Math.min(bounds.right, Number(clipForBounds.right) || 0);
      bounds.bottom = Math.min(bounds.bottom, Number(clipForBounds.bottom) || 0);
    }
    return bounds;
  }

  // The share of a box, in viewport coordinates, that can be seen: inside the viewport and inside
  // clip when one is given. 0 to 1.
  function visibleRatioForPageView(rectForRatio, viewportForRatio, clipForRatio) {
    const rect = rectForRatio || {};
    const bounds = seenBoundsForPageView(viewportForRatio, clipForRatio);
    const width = Number(rect.width) || 0;
    const height = Number(rect.height) || 0;
    if (width <= 0 || height <= 0) return 0;
    const left = Math.max(bounds.left, Number(rect.x) || 0);
    const top = Math.max(bounds.top, Number(rect.y) || 0);
    const right = Math.min(bounds.right, (Number(rect.x) || 0) + width);
    const bottom = Math.min(bounds.bottom, (Number(rect.y) || 0) + height);
    if (right <= left || bottom <= top) return 0;
    return ((right - left) * (bottom - top)) / (width * height);
  }

  // The part of a box that can be seen, which is what a screen capture shows of it.
  function visiblePartForPageView(rectForPart, viewportForPart, clipForPart) {
    const rect = rectForPart || {};
    const bounds = seenBoundsForPageView(viewportForPart, clipForPart);
    const x = Math.max(bounds.left, Number(rect.x) || 0);
    const y = Math.max(bounds.top, Number(rect.y) || 0);
    const right = Math.min(bounds.right, (Number(rect.x) || 0) + (Number(rect.width) || 0));
    const bottom = Math.min(bounds.bottom, (Number(rect.y) || 0) + (Number(rect.height) || 0));
    return { x: x, y: y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
  }

  // How far a box is from the viewport, in pixels; 0 when any of it is inside.
  function distanceFromViewportForPageView(rectForDistance, viewportForDistance) {
    const rect = rectForDistance || {};
    const viewport = viewportForDistance || {};
    const top = Number(rect.y) || 0;
    const bottom = top + (Number(rect.height) || 0);
    const left = Number(rect.x) || 0;
    const right = left + (Number(rect.width) || 0);
    const dy = bottom < 0 ? -bottom : (top > (Number(viewport.height) || 0) ? top - (Number(viewport.height) || 0) : 0);
    const dx = right < 0 ? -right : (left > (Number(viewport.width) || 0) ? left - (Number(viewport.width) || 0) : 0);
    return Math.sqrt(dx * dx + dy * dy);
  }

  // Reading order on the page: top to bottom, and left to right within a row. Two items share a row
  // when the lower one starts before the middle of the row's first item, so a row of thumbnails
  // whose tops differ by a few pixels still reads left to right. Items need top, left, height in
  // page coordinates.
  function readingOrderForPageView(itemsForOrder) {
    const sorted = (Array.isArray(itemsForOrder) ? itemsForOrder : []).slice().sort(function (a, b) {
      return (a.top - b.top) || (a.left - b.left);
    });
    const rows = [];
    sorted.forEach(function (item) {
      const row = rows.length ? rows[rows.length - 1] : null;
      if (row && item.top < row.top + Math.min(row.height, Math.max(1, item.height)) / 2) {
        row.items.push(item);
      } else {
        rows.push({ top: item.top, height: Math.max(1, item.height), items: [item] });
      }
    });
    const ordered = [];
    rows.forEach(function (row) {
      row.items.sort(function (a, b) { return a.left - b.left; });
      Array.prototype.push.apply(ordered, row.items);
    });
    return ordered;
  }

  function isLargeEnoughForPageView(candidateForSize) {
    const rect = candidateForSize.rect || {};
    const minimum = candidateForSize.kind === 'image' || candidateForSize.kind === 'video'
      ? LIMITS_FOR_PAGE_VIEW.minEdge
      : LIMITS_FOR_PAGE_VIEW.minDrawnEdge;
    return (Number(rect.width) || 0) >= minimum && (Number(rect.height) || 0) >= minimum;
  }

  // Which candidates a call shows, and their numbers. candidates: [{ id, kind, rect (viewport
  // coordinates), top, left (page coordinates), src, offScreenSource, clip? }], where
  // offScreenSource says the item can be drawn without the screen (an image or poster it can
  // download, a canvas it can read), and clip, when present, is the inside of the containers that
  // scroll or clip it. options: { scope, kind, max, viewport: { width, height } }.
  // Returns { chosen: [{ id, label, ratio }], counts: { total, offScreen, overMax, needsScroll } }.
  // On-screen items are taken first, then the nearest off-screen ones, and the chosen are numbered
  // in reading order, so 1 is the top left.
  function selectItemsForPageView(candidatesForSelect, optionsForSelect) {
    const options = optionsForSelect || {};
    const viewport = options.viewport || {};
    const kindFilter = options.kind === 'images' ? IMAGE_KINDS_FOR_PAGE_VIEW : (options.kind === 'videos' ? VIDEO_KINDS_FOR_PAGE_VIEW : null);
    const max = Math.max(1, Math.min(LIMITS_FOR_PAGE_VIEW.maxItems, Math.floor(Number(options.max) || LIMITS_FOR_PAGE_VIEW.defaultItems)));
    const pool = [];
    (Array.isArray(candidatesForSelect) ? candidatesForSelect : []).forEach(function (candidate) {
      if (!candidate || (!IMAGE_KINDS_FOR_PAGE_VIEW[candidate.kind] && !VIDEO_KINDS_FOR_PAGE_VIEW[candidate.kind])) return;
      if (kindFilter && !kindFilter[candidate.kind]) return;
      if (!isLargeEnoughForPageView(candidate)) return;
      const ratio = visibleRatioForPageView(candidate.rect, viewport, candidate.clip);
      const rect = candidate.rect || {};
      pool.push({
        candidate: candidate,
        ratio: ratio,
        onScreen: ratio >= LIMITS_FOR_PAGE_VIEW.onScreenRatio,
        area: (Number(rect.width) || 0) * (Number(rect.height) || 0),
        top: Number(candidate.top) || 0,
        left: Number(candidate.left) || 0,
        height: Number(rect.height) || 0
      });
    });
    // The same picture shown twice (a carousel's clone, a thumbnail and its zoom) is one item: the
    // copy on screen, else the largest. Videos and drawings have no address to compare.
    const bySrc = {};
    const unique = [];
    pool.forEach(function (entry) {
      const src = String(entry.candidate.src || '');
      if (!src || !IMAGE_KINDS_FOR_PAGE_VIEW[entry.candidate.kind] || entry.candidate.kind === 'canvas' || entry.candidate.kind === 'svg') {
        unique.push(entry);
        return;
      }
      const kept = bySrc[src];
      if (!kept) {
        bySrc[src] = entry;
        unique.push(entry);
        return;
      }
      const better = (entry.onScreen && !kept.onScreen) || (entry.onScreen === kept.onScreen && entry.area > kept.area);
      if (better) {
        unique[unique.indexOf(kept)] = entry;
        bySrc[src] = entry;
      }
    });
    const onScreen = unique.filter(function (entry) { return entry.onScreen; });
    const offScreen = unique.filter(function (entry) { return !entry.onScreen; });
    let offScreenCount = 0;
    let needsScroll = 0;
    let eligible = readingOrderForPageView(onScreen);
    if (options.scope === 'page') {
      const drawable = [];
      offScreen.forEach(function (entry) {
        if (entry.candidate.offScreenSource) drawable.push(entry);
        else needsScroll++;
      });
      drawable.sort(function (a, b) {
        return (distanceFromViewportForPageView(a.candidate.rect, viewport) - distanceFromViewportForPageView(b.candidate.rect, viewport))
          || (a.top - b.top) || (a.left - b.left);
      });
      eligible = eligible.concat(drawable);
    } else {
      offScreenCount = offScreen.length;
    }
    const taken = eligible.slice(0, max);
    const ordered = readingOrderForPageView(taken);
    return {
      chosen: ordered.map(function (entry, index) {
        return { id: entry.candidate.id, label: index + 1, ratio: entry.ratio };
      }),
      counts: {
        total: unique.length,
        offScreen: offScreenCount,
        overMax: Math.max(0, eligible.length - taken.length),
        needsScroll: needsScroll
      }
    };
  }

  // Whether a drawn picture is one flat colour, from the RGBA bytes of a small copy of it drawn on
  // white. Returns { uniform, mean } with mean brightness 0 to 255.
  function isUniformForPageView(rgbaForUniform) {
    const data = rgbaForUniform || [];
    const pixels = Math.floor(data.length / 4);
    if (!pixels) return { uniform: true, mean: 0 };
    let sum = 0;
    let sumSquares = 0;
    let low = 255;
    let high = 0;
    for (let i = 0; i < pixels; i++) {
      const offset = i * 4;
      const brightness = 0.299 * data[offset] + 0.587 * data[offset + 1] + 0.114 * data[offset + 2];
      sum += brightness;
      sumSquares += brightness * brightness;
      if (brightness < low) low = brightness;
      if (brightness > high) high = brightness;
    }
    const mean = sum / pixels;
    const deviation = Math.sqrt(Math.max(0, sumSquares / pixels - mean * mean));
    return {
      uniform: deviation < LIMITS_FOR_PAGE_VIEW.uniformDeviation && (high - low) < LIMITS_FOR_PAGE_VIEW.uniformRange,
      mean: Math.round(mean)
    };
  }

  // Why a picture that came out as one flat colour is left out. Shown as a black cell, a model
  // describes "a dark scene", so it is named for what it most likely is.
  function blankReasonForPageView(kindForBlank, meanForBlank) {
    const dark = Number(meanForBlank) < 24;
    if (kindForBlank === 'video' || kindForBlank === 'embed') {
      return dark
        ? 'Its frame came out solid black. Protected (DRM) video, as on most paid streaming sites, is captured this way, and so is a video that has not started. Its details are listed, but do not say what it shows.'
        : 'Its frame came out as one flat colour, so there is nothing to show.';
    }
    if (kindForBlank === 'canvas') return 'The canvas came out blank: it is empty, or the page draws it in a way that cannot be read.';
    return 'It came out as one flat colour, so it has probably not loaded yet. Scroll to it and call again.';
  }

  // "0:42", "1:02:03", or '' for a time that is not a number.
  function formatClockForPageView(secondsForClock) {
    const seconds = Number(secondsForClock);
    if (!Number.isFinite(seconds) || seconds < 0) return '';
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const rest = whole % 60;
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return hours ? hours + ':' + pad(minutes) + ':' + pad(rest) : minutes + ':' + pad(rest);
  }

  // A <video>'s state as the model reads it. meta: { currentTime, duration, paused, ended,
  // readyState, muted }.
  function videoStateForPageView(metaForVideo) {
    const meta = metaForVideo || {};
    const out = {};
    const position = formatClockForPageView(meta.currentTime);
    const duration = Number(meta.duration);
    if (position) {
      if (duration === Infinity || meta.live === true) out.time = position + ' (live)';
      else if (Number.isFinite(duration) && duration > 0) out.time = position + ' / ' + formatClockForPageView(duration);
      else out.time = position;
    }
    if (meta.ended) out.state = 'ended';
    else if (!(Number(meta.readyState) >= 2)) out.state = meta.paused ? 'not loaded' : 'loading';
    else out.state = meta.paused ? 'paused' : 'playing';
    if (meta.muted) out.muted = true;
    return out;
  }

  // Grid pictures for count items: as few as the per-sheet limit allows, sharing the items evenly,
  // so 12 items are two sheets of 6, not 9 and 3.
  function planSheetsForPageView(countForPlan) {
    const count = Math.max(0, Math.floor(Number(countForPlan) || 0));
    if (!count) return [];
    const sheets = Math.ceil(count / LIMITS_FOR_PAGE_VIEW.perSheet);
    const base = Math.floor(count / sheets);
    const extra = count % sheets;
    const sizes = [];
    for (let i = 0; i < sheets; i++) sizes.push(base + (i < extra ? 1 : 0));
    return sizes;
  }

  // The long edge each picture is loaded at before it goes into a grid, from how many share it.
  function loadEdgeForPageView(countForEdge) {
    const count = Number(countForEdge) || 0;
    if (count <= 2) return 1536;
    if (count <= 4) return 1000;
    return 760;
  }

  // Splits values (in order) into groups contiguous rows, so the largest row sum is as small as it
  // can be. Returns the row sizes. Small n only: a sheet holds at most perSheet items.
  function partitionForPageView(valuesForPartition, groupsForPartition) {
    const values = valuesForPartition;
    const n = values.length;
    const groups = Math.max(1, Math.min(n, groupsForPartition));
    const prefix = [0];
    for (let i = 0; i < n; i++) prefix.push(prefix[i] + values[i]);
    const best = [];
    const split = [];
    for (let g = 0; g <= groups; g++) {
      best.push(new Array(n + 1).fill(Infinity));
      split.push(new Array(n + 1).fill(0));
    }
    best[0][0] = 0;
    for (let g = 1; g <= groups; g++) {
      for (let i = g; i <= n; i++) {
        for (let j = g - 1; j < i; j++) {
          const cost = Math.max(best[g - 1][j], prefix[i] - prefix[j]);
          if (cost < best[g][i]) {
            best[g][i] = cost;
            split[g][i] = j;
          }
        }
      }
    }
    const sizes = [];
    let end = n;
    for (let g = groups; g >= 1; g--) {
      const start = split[g][end];
      sizes.unshift(end - start);
      end = start;
    }
    return sizes;
  }

  // Where each cell of a grid goes. aspects: width / height of each item, in order. Items fill
  // rows left to right, every cell in a row has the row's height, and the row count is the one
  // that gives the smallest cell the most room, so nine thumbnails come three by three rather than
  // as one large row and two cramped ones. Each cell has a label strip above it for its number.
  // Returns { width, height, cells: [{ x, y, width, height, labelX, labelY }] }.
  function gridLayoutForPageView(aspectsForLayout, maxEdgeForLayout) {
    const maxEdge = Number(maxEdgeForLayout) > 0 ? Number(maxEdgeForLayout) : 1500;
    const aspects = (Array.isArray(aspectsForLayout) ? aspectsForLayout : []).map(function (aspect) {
      const value = Number(aspect);
      const safe = Number.isFinite(value) && value > 0 ? value : 1;
      return Math.min(LIMITS_FOR_PAGE_VIEW.layoutAspectMax, Math.max(LIMITS_FOR_PAGE_VIEW.layoutAspectMin, safe));
    });
    const margin = 16;
    const gap = 16;
    const label = 30;
    if (!aspects.length) return { width: 0, height: 0, cells: [] };
    let chosen = null;
    for (let rows = 1; rows <= aspects.length; rows++) {
      const sizes = partitionForPageView(aspects, rows);
      const sums = [];
      let index = 0;
      sizes.forEach(function (size) {
        let sum = 0;
        for (let k = 0; k < size; k++) sum += aspects[index + k];
        sums.push(sum);
        index += size;
      });
      // Each row's pictures together are imageWidth wide, so row i is imageWidth / sums[i] high.
      let imageWidth = Infinity;
      sizes.forEach(function (size) { imageWidth = Math.min(imageWidth, maxEdge - margin * 2 - gap * (size - 1)); });
      const inverse = sums.reduce(function (total, sum) { return total + 1 / sum; }, 0);
      imageWidth = Math.min(imageWidth, (maxEdge - margin * 2 - rows * label - gap * (rows - 1)) / inverse);
      if (!(imageWidth > 0)) continue;
      let smallest = Infinity;
      index = 0;
      sizes.forEach(function (size, row) {
        const height = imageWidth / sums[row];
        for (let k = 0; k < size; k++) smallest = Math.min(smallest, height * height * aspects[index + k]);
        index += size;
      });
      if (!chosen || smallest > chosen.smallest + 1) chosen = { rows: rows, sizes: sizes, sums: sums, imageWidth: imageWidth, smallest: smallest };
    }
    const cells = [];
    let rowWidths = [];
    let index = 0;
    chosen.sizes.forEach(function (size, row) {
      const height = Math.floor(chosen.imageWidth / chosen.sums[row]);
      const widths = [];
      for (let k = 0; k < size; k++) widths.push(Math.max(1, Math.floor(height * aspects[index + k])));
      rowWidths.push({ widths: widths, height: height, total: widths.reduce(function (a, b) { return a + b; }, 0) + gap * (size - 1) });
      index += size;
    });
    const width = margin * 2 + Math.max.apply(null, rowWidths.map(function (row) { return row.total; }));
    let y = margin;
    rowWidths.forEach(function (row) {
      let x = margin + Math.floor((width - margin * 2 - row.total) / 2);
      row.widths.forEach(function (cellWidth) {
        cells.push({ labelX: x, labelY: y, x: x, y: y + label, width: cellWidth, height: row.height });
        x += cellWidth + gap;
      });
      y += label + row.height + gap;
    });
    return { width: width, height: y - gap + margin, labelHeight: label, cells: cells };
  }

  function trimTextForPageView(textForTrim, maxForTrim) {
    const text = String(textForTrim == null ? '' : textForTrim).replace(/\s+/g, ' ').trim();
    const max = maxForTrim || LIMITS_FOR_PAGE_VIEW.textChars;
    return text.length > max ? text.slice(0, max - 3).trim() + '...' : text;
  }

  // An http(s) address short enough to be worth its tokens, or ''. Long addresses are nearly always
  // signed or full of tracking, and the model cannot use them for more than a short one gives.
  function shortUrlForPageView(urlForShort) {
    const url = String(urlForShort || '').trim();
    if (!/^https?:\/\//i.test(url)) return '';
    return url.length <= LIMITS_FOR_PAGE_VIEW.urlChars ? url : '';
  }

  // Whether a picture's address is fetched with the user's cookies: only on the page's own site.
  // A page can name any address in an off-screen <img>; fetched with cookies by the extension, an
  // address on another site would be sent cookies the page's own request would not carry.
  function credentialsForPageView(urlForCredentials, pageUrlForCredentials) {
    try {
      return new URL(String(urlForCredentials)).origin === new URL(String(pageUrlForCredentials)).origin ? 'include' : 'omit';
    } catch (err) {
      return 'omit';
    }
  }

  // One numbered item as the result lists it. item: { n, kind, onScreen, from, meta }.
  function itemSummaryForPageView(itemForSummary) {
    const item = itemForSummary || {};
    const meta = item.meta || {};
    const out = { n: item.n, kind: item.kind === 'background' ? 'image' : item.kind };
    if (item.kind === 'background') out.note = 'a background image';
    if (item.onScreen === 'partly') out.on_screen = 'partly';
    else if (item.onScreen === false) out.on_screen = false;
    if (item.from === 'poster') out.shows = 'the video\'s poster, not its current frame';
    else if (item.from === 'url') out.shows = 'the image downloaded from its address';
    // The title of what the item links to, from the text of the page's other link to it (a video's
    // or product's title). It is text, so it stays in later requests after the picture is gone.
    const alt = trimTextForPageView(meta.alt);
    const title = trimTextForPageView(meta.title);
    if (title && title !== alt) out.title = title;
    if (alt) out.alt = alt;
    const caption = trimTextForPageView(meta.caption);
    if (caption && caption !== alt && caption !== title) out.caption = caption;
    const link = shortUrlForPageView(meta.link);
    if (link) out.link = link;
    const src = shortUrlForPageView(meta.src);
    if (src) out.src = src;
    if (meta.width > 0 && meta.height > 0) out.size = Math.round(meta.width) + ' x ' + Math.round(meta.height);
    if (item.kind === 'video') Object.assign(out, videoStateForPageView(meta));
    return out;
  }

  // The result's not_shown entry for an item that has a number but no picture.
  function notShownSummaryForPageView(itemForNotShown, reasonForNotShown) {
    const item = itemForNotShown || {};
    const summary = itemSummaryForPageView(item);
    const out = { n: summary.n, kind: summary.kind };
    ['title', 'alt', 'caption', 'link', 'src', 'time', 'state'].forEach(function (key) {
      if (summary[key] != null) out[key] = summary[key];
    });
    out.reason = String(reasonForNotShown || 'It could not be drawn.');
    return out;
  }

  function formatNumberListForPageView(numbersForFormat) {
    const numbers = (Array.isArray(numbersForFormat) ? numbersForFormat : []).slice().sort(function (a, b) { return a - b; });
    const runs = [];
    for (let i = 0; i < numbers.length; i++) {
      const start = numbers[i];
      let end = start;
      while (i + 1 < numbers.length && numbers[i + 1] === end + 1) {
        i++;
        end = numbers[i];
      }
      runs.push(start === end ? String(start) : start + '-' + end);
    }
    return runs.join(', ');
  }

  // What a call showed, for the text result the model keeps.
  function shownSummaryForPageView(modeForSummary, numbersForSummary, picturesForSummary) {
    const numbers = Array.isArray(numbersForSummary) ? numbersForSummary : [];
    const word = numbers.length === 1 ? 'item ' : 'items ';
    if (modeForSummary === 'full') return word + formatNumberListForPageView(numbers) + ', each full size';
    const pictures = Number(picturesForSummary) || 0;
    return word + formatNumberListForPageView(numbers) + ' in ' + pictures + ' grid picture' + (pictures === 1 ? '' : 's') + ', each numbered above its cell';
  }

  // The line before a picture in the message that carries it.
  function pictureLabelForPageView(hostForLabel, modeForLabel, numbersForLabel, kindForLabel) {
    const where = hostForLabel ? ' on ' + hostForLabel : ' on the page';
    if (modeForLabel === 'full') return 'Item ' + numbersForLabel[0] + where + ' (' + (kindForLabel || 'image') + '), full size';
    return 'Images and videos' + where + ', items ' + formatNumberListForPageView(numbersForLabel) + ', each numbered above its cell';
  }

  // What the model is told about items the call left out. counts from selectItems.
  function moreNoteForPageView(countsForMore, scopeForMore, maxForMore) {
    const counts = countsForMore || {};
    const notes = [];
    if (counts.offScreen > 0) {
      notes.push(counts.offScreen + ' more ' + (counts.offScreen === 1 ? 'is' : 'are') + ' on the page but off the screen. Pass scope "page" to include them, or scroll to them.');
    }
    if (counts.needsScroll > 0) {
      notes.push(counts.needsScroll + ' more off the screen can be drawn only while on screen (a video with no poster, a drawing, a player in a frame). Scroll to them and call again.');
    }
    if (counts.overMax > 0) {
      notes.push(counts.overMax + ' more ' + (counts.overMax === 1 ? 'was' : 'were') + ' left out past max (' + maxForMore + ')'
        + (maxForMore < LIMITS_FOR_PAGE_VIEW.maxItems ? '. Pass a larger max, up to ' + LIMITS_FOR_PAGE_VIEW.maxItems + ', to include them.' : '.'));
    }
    return notes.join(' ');
  }

  const KIND_LABELS_FOR_PAGE_VIEW = { image: 'image', background: 'background image', canvas: 'drawing', svg: 'drawing', video: 'video frame', embed: 'video player' };

  // What an item is, for the line before a full-size picture.
  function kindLabelForPageView(kindForLabel) {
    return KIND_LABELS_FOR_PAGE_VIEW[kindForLabel] || 'item';
  }

  // The grey note after a cell's number in a grid: what kind of item it is when that is not plain,
  // a video's time and state, and whether the picture is not what is on screen right now.
  function cellNoteForPageView(itemForNote) {
    const item = itemForNote || {};
    const parts = [];
    if (item.kind === 'video') {
      if (item.from === 'poster') {
        parts.push('video poster');
      } else {
        const state = videoStateForPageView(item.meta);
        parts.push('video' + (state.time ? ' ' + state.time : ''));
        if (state.state && state.state !== 'playing') parts.push(state.state);
      }
    } else if (item.kind === 'embed') {
      parts.push('video player');
    } else if (item.kind === 'canvas' || item.kind === 'svg') {
      parts.push('drawing');
    } else if (item.kind === 'background') {
      parts.push('background');
    }
    if (item.onScreen === 'partly' && item.from === 'screen') parts.push('partly off screen');
    else if (item.onScreen === false || (item.from && item.from !== 'screen' && item.from !== 'poster')) parts.push('off screen');
    return parts.join(', ');
  }

  // The question for the vision model that describes the pictures to a model that cannot see.
  const DESCRIBE_QUESTION_FOR_PAGE_VIEW = 'These pictures show images and videos from a web page. In a grid, each is numbered in the strip above it; '
    + 'a picture shown on its own is named in its label. For each number, say in one or two sentences what it shows: the subject, any text in it word for word, '
    + 'and for a video what is on screen. Keep your answer under 700 words.';

  const DESCRIBE_PDF_QUESTION_FOR_PAGE_VIEW = 'These pictures are pages of a PDF, either one page each or contact sheets of page thumbnails, each numbered above it. '
    + 'For each page, say in one or two sentences what it shows: headings, figures, charts and tables, and any text that matters, word for word. Keep your answer under 700 words.';

  const MESSAGES_FOR_PAGE_VIEW = Object.freeze({
    nothingNumbered: 'There are no numbered items for this page. Call page_view without items first, then ask for numbers from its result.',
    pageChanged: 'The page changed since page_view numbered its items. Call page_view without items to number them again.',
    gone: 'It is no longer on the page. Call page_view again to number the items again.',
    moved: 'It moved while the screen was captured, so the cut would show something else. Call page_view again.',
    noneFound: 'No images or videos large enough to show were found',
    offScreenOnly: 'It is off the screen and can be drawn only while on screen. Scroll to it and call again.',
    overBudget: 'Left out: this reply has room for no more pictures.',
    pdfLocal: 'This PDF was opened from your computer, and page_view cannot read such a file. Ask the user to attach it to the chat instead.',
    nothingDrawn: 'Nothing could be drawn, so there are no pictures; not_shown says why for each item. Do not describe what they show.'
  });

  nsForPageView.pageViewRules = {
    LIMITS: LIMITS_FOR_PAGE_VIEW,
    MESSAGES: MESSAGES_FOR_PAGE_VIEW,
    DESCRIBE_QUESTION: DESCRIBE_QUESTION_FOR_PAGE_VIEW,
    DESCRIBE_PDF_QUESTION: DESCRIBE_PDF_QUESTION_FOR_PAGE_VIEW,
    kindLabel: kindLabelForPageView,
    cellNote: cellNoteForPageView,
    isVideoEmbedUrl: isVideoEmbedUrlForPageView,
    parseNumberList: parseNumberListForPageView,
    parseArgs: parseArgsForPageView,
    visibleRatio: visibleRatioForPageView,
    visiblePart: visiblePartForPageView,
    readingOrder: readingOrderForPageView,
    selectItems: selectItemsForPageView,
    isUniform: isUniformForPageView,
    blankReason: blankReasonForPageView,
    formatClock: formatClockForPageView,
    videoState: videoStateForPageView,
    planSheets: planSheetsForPageView,
    loadEdge: loadEdgeForPageView,
    partition: partitionForPageView,
    gridLayout: gridLayoutForPageView,
    trimText: trimTextForPageView,
    shortUrl: shortUrlForPageView,
    credentialsFor: credentialsForPageView,
    itemSummary: itemSummaryForPageView,
    notShownSummary: notShownSummaryForPageView,
    formatNumberList: formatNumberListForPageView,
    shownSummary: shownSummaryForPageView,
    pictureLabel: pictureLabelForPageView,
    moreNote: moreNoteForPageView
  };
  globalScopeForPageView.ABChatAgent = nsForPageView;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageView.pageViewRules;
  }
})();

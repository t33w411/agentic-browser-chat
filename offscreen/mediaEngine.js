// The work behind the video tool that needs Chrome's decoders and encoders: frames for a look,
// pieces of sound for speech-to-text, and make_video's render, written straight into the
// extension's file storage. What to show, cut or draw is decided in agent/videoRules.js; this file
// only decodes, draws and encodes, with Mediabunny (lib/mediabunny.min.js) over WebCodecs.
//
// It runs in the offscreen document, where the agent loop runs. Canvases meant for the model are
// page canvases encoded with toDataURL: toBlob and convertToBlob wait for idle time, which the
// hidden offscreen document rarely gets.
(function () {
  var globalScopeForMediaEngine = globalThis;
  var nsForMediaEngine = globalScopeForMediaEngine.ABChatOffscreen || {};

  var FONT_STACK_FOR_MEDIA_ENGINE = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
  var SHEET_BACKGROUND_FOR_MEDIA_ENGINE = '#1f2937';
  var SHEET_LABEL_FOR_MEDIA_ENGINE = '#f9fafb';
  var FADE_SECONDS_FOR_MEDIA_ENGINE = 0.3;
  var AUDIO_RATE_FOR_MEDIA_ENGINE = 48000;

  function rulesForMediaEngine() {
    var rules = (globalScopeForMediaEngine.ABChatAgent || {}).videoRules;
    if (!rules) throw new Error('The video rules are not loaded.');
    return rules;
  }

  function probeNsForMediaEngine() {
    var probe = (globalScopeForMediaEngine.ABChatShared || {}).mediaProbe;
    if (!probe) throw new Error('The video library is not loaded.');
    return probe;
  }

  function libForMediaEngine() {
    return probeNsForMediaEngine().mediabunny();
  }

  function cancelledErrorForMediaEngine() {
    var errForCancel = new Error('cancelled');
    errForCancel.cancelled = true;
    return errForCancel;
  }

  function throwIfAbortedForMediaEngine(signalForCheck) {
    if (signalForCheck && signalForCheck.aborted) throw cancelledErrorForMediaEngine();
  }

  function openInputForMediaEngine(blobForInput) {
    var lib = libForMediaEngine();
    return new lib.Input({ source: new lib.BlobSource(blobForInput), formats: lib.ALL_FORMATS });
  }

  function pageCanvasForMediaEngine(widthForCanvas, heightForCanvas) {
    var canvasElement = document.createElement('canvas');
    canvasElement.width = Math.max(1, Math.round(widthForCanvas));
    canvasElement.height = Math.max(1, Math.round(heightForCanvas));
    return canvasElement;
  }

  function freeCanvasForMediaEngine(canvasForFree) {
    if (!canvasForFree) return;
    canvasForFree.width = 0;
    canvasForFree.height = 0;
  }

  // ---------------------------------------------------------------------------------------------
  // Looks

  function drawTimeBadgeForMediaEngine(contextForBadge, textForBadge, scaleForBadge) {
    var size = Math.max(14, Math.round(22 * scaleForBadge));
    contextForBadge.font = '700 ' + size + 'px ' + FONT_STACK_FOR_MEDIA_ENGINE;
    contextForBadge.textBaseline = 'middle';
    var width = contextForBadge.measureText(textForBadge).width;
    var pad = Math.round(size * 0.45);
    contextForBadge.fillStyle = 'rgba(0,0,0,0.72)';
    contextForBadge.fillRect(pad, pad, width + pad * 2, size + pad);
    contextForBadge.fillStyle = '#ffffff';
    contextForBadge.fillText(textForBadge, pad * 2, pad + (size + pad) / 2);
  }

  // Frames at the given times (seconds of the file), as pictures for the model. full: one picture
  // per frame with its time in the corner; otherwise contact sheets of up to framesPerSheet frames
  // with a time over each. Resolves to { pictures: [{ dataUrl, times }], missing: [times] }.
  async function lookFramesForMediaEngine(fileForLook, lookForFrames, optionsForLook) {
    var rules = rulesForMediaEngine();
    var lib = libForMediaEngine();
    var opts = optionsForLook || {};
    var signal = opts.signal || null;
    var times = lookForFrames.times.slice();
    var input = openInputForMediaEngine(fileForLook);
    var sheetCanvas = null;
    try {
      var track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error('This file has no picture Chrome can show.');
      var width = await track.getDisplayWidth();
      var height = await track.getDisplayHeight();
      var aspect = width > 0 && height > 0 ? width / height : 16 / 9;
      var first = await track.getFirstTimestamp();
      var pictures = [];
      var missing = [];
      if (lookForFrames.full) {
        var edge = rules.LIMITS.frameEdge;
        var fitScale = Math.min(1, edge / Math.max(width, height));
        var sinkFull = new lib.CanvasSink(track, { width: Math.max(2, Math.round(width * fitScale)), height: Math.max(2, Math.round(height * fitScale)), fit: 'fill' });
        var indexFull = 0;
        for await (var wrappedFull of sinkFull.canvasesAtTimestamps(times.map(function (t) { return Math.max(first, t); }))) {
          throwIfAbortedForMediaEngine(signal);
          var timeFull = times[indexFull++];
          if (!wrappedFull) { missing.push(timeFull); continue; }
          var pageFull = pageCanvasForMediaEngine(wrappedFull.canvas.width, wrappedFull.canvas.height);
          var contextFull = pageFull.getContext('2d');
          contextFull.drawImage(wrappedFull.canvas, 0, 0);
          drawTimeBadgeForMediaEngine(contextFull, rules.formatTime(timeFull), pageFull.width / 1280);
          pictures.push({ dataUrl: pageFull.toDataURL('image/jpeg', rules.LIMITS.frameQuality), times: [timeFull] });
          freeCanvasForMediaEngine(pageFull);
        }
        return { pictures: pictures, missing: missing };
      }
      var sheets = rules.groupIntoSheets(times, rules.LIMITS.framesPerSheet);
      for (var s = 0; s < sheets.length; s++) {
        var sheetTimes = sheets[s];
        var layout = rules.sheetLayout(aspect, sheetTimes.length, rules.LIMITS.sheetEdge);
        sheetCanvas = pageCanvasForMediaEngine(layout.width, layout.height);
        var contextSheet = sheetCanvas.getContext('2d');
        contextSheet.fillStyle = SHEET_BACKGROUND_FOR_MEDIA_ENGINE;
        contextSheet.fillRect(0, 0, sheetCanvas.width, sheetCanvas.height);
        var cellWidth = layout.cells[0].width;
        var cellHeight = layout.cells[0].height;
        var sinkSheet = new lib.CanvasSink(track, { width: cellWidth, height: cellHeight, fit: 'contain' });
        var indexSheet = 0;
        for await (var wrappedSheet of sinkSheet.canvasesAtTimestamps(sheetTimes.map(function (t) { return Math.max(first, t); }))) {
          throwIfAbortedForMediaEngine(signal);
          var cell = layout.cells[indexSheet];
          var timeSheet = sheetTimes[indexSheet++];
          contextSheet.font = '600 17px ' + FONT_STACK_FOR_MEDIA_ENGINE;
          contextSheet.textBaseline = 'middle';
          contextSheet.fillStyle = SHEET_LABEL_FOR_MEDIA_ENGINE;
          contextSheet.fillText(rules.formatTime(timeSheet) + (wrappedSheet ? '' : '  (no frame)'), cell.labelX, cell.labelY + (cell.y - cell.labelY) / 2);
          contextSheet.fillStyle = '#000000';
          contextSheet.fillRect(cell.x, cell.y, cell.width, cell.height);
          if (!wrappedSheet) { missing.push(timeSheet); continue; }
          contextSheet.drawImage(wrappedSheet.canvas, cell.x, cell.y, cell.width, cell.height);
        }
        pictures.push({ dataUrl: sheetCanvas.toDataURL('image/jpeg', rules.LIMITS.sheetQuality), times: sheetTimes });
        freeCanvasForMediaEngine(sheetCanvas);
        sheetCanvas = null;
      }
      return { pictures: pictures, missing: missing };
    } finally {
      freeCanvasForMediaEngine(sheetCanvas);
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  // One frame of a video as a JPEG for a generated clip to start from: the last frame shown at or
  // before time, at the video's own size up to maxEdge. Resolves to { dataUrl, width, height, time }.
  async function frameImageForMediaEngine(fileForFrame, timeForFrame, optionsForFrame) {
    var rules = rulesForMediaEngine();
    var lib = libForMediaEngine();
    var opts = optionsForFrame || {};
    var input = openInputForMediaEngine(fileForFrame);
    var page = null;
    try {
      var track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error('This file has no picture Chrome can show.');
      var width = await track.getDisplayWidth();
      var height = await track.getDisplayHeight();
      var edge = opts.maxEdge || rules.LIMITS.startFrameEdge;
      var fitScale = Math.min(1, edge / Math.max(width, height));
      var first = await track.getFirstTimestamp();
      var sink = new lib.CanvasSink(track, { width: Math.max(2, Math.round(width * fitScale)), height: Math.max(2, Math.round(height * fitScale)), fit: 'fill' });
      var wrapped = await sink.getCanvas(Math.max(first, Number(timeForFrame) || 0));
      if (!wrapped || !wrapped.canvas) throw new Error('No frame could be read at that time.');
      page = pageCanvasForMediaEngine(wrapped.canvas.width, wrapped.canvas.height);
      page.getContext('2d').drawImage(wrapped.canvas, 0, 0);
      return { dataUrl: page.toDataURL('image/jpeg', opts.quality || rules.LIMITS.startFrameQuality), width: page.width, height: page.height, time: wrapped.timestamp };
    } finally {
      freeCanvasForMediaEngine(page);
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Sound for speech-to-text

  // RMS of each tenth of a second in [from, to] of the file's sound, read from its first channel.
  async function energiesForMediaEngine(audioTrackForEnergy, fromForEnergy, toForEnergy) {
    var lib = libForMediaEngine();
    var sink = new lib.AudioBufferSink(audioTrackForEnergy);
    var windowSeconds = 0.1;
    var energies = [];
    var startAt = null;
    var sumSquares = 0;
    var samplesInWindow = 0;
    var windowSamples = 0;
    for await (var wrapped of sink.buffers(fromForEnergy, toForEnergy)) {
      var buffer = wrapped.buffer;
      if (startAt === null) {
        startAt = wrapped.timestamp;
        windowSamples = Math.max(1, Math.round(buffer.sampleRate * windowSeconds));
      }
      var channel = buffer.getChannelData(0);
      for (var i = 0; i < channel.length; i++) {
        sumSquares += channel[i] * channel[i];
        samplesInWindow++;
        if (samplesInWindow >= windowSamples) {
          energies.push(Math.sqrt(sumSquares / samplesInWindow));
          sumSquares = 0;
          samplesInWindow = 0;
        }
      }
    }
    if (samplesInWindow > 0) energies.push(Math.sqrt(sumSquares / samplesInWindow));
    return { energies: energies, start: startAt === null ? fromForEnergy : startAt, windowSeconds: windowSeconds };
  }

  // The pieces a long file is sent in for speech-to-text, each cut at the quietest moment within
  // a few seconds of where it would fall. Resolves to [{ start, end }].
  async function transcribePiecesForMediaEngine(fileForPieces, durationForPieces, signalForPieces) {
    var rules = rulesForMediaEngine();
    var chunk = rules.LIMITS.transcribeChunkSeconds;
    var search = rules.LIMITS.transcribeSearchSeconds;
    var duration = Number(durationForPieces) || 0;
    if (duration <= chunk * 1.2) return [{ start: 0, end: duration }];
    var input = openInputForMediaEngine(fileForPieces);
    try {
      var track = await input.getPrimaryAudioTrack();
      if (!track) throw new Error('This file has no sound.');
      var quietByIndex = {};
      for (var n = 1; n * chunk < duration; n++) {
        throwIfAbortedForMediaEngine(signalForPieces);
        var nominal = n * chunk;
        try {
          var read = await energiesForMediaEngine(track, Math.max(0, nominal - search), Math.min(duration, nominal + search));
          var quiet = rules.quietestTime(read.energies, read.start, read.windowSeconds);
          if (Number.isFinite(quiet)) quietByIndex[n] = quiet;
        } catch (errForEnergy) { /* cut at the nominal time */ }
      }
      return rules.transcribeChunks(duration, function (nominalForQuiet) {
        var found = quietByIndex[Math.round(nominalForQuiet / chunk)];
        return Number.isFinite(found) && Math.abs(found - nominalForQuiet) <= search * 3 ? found : nominalForQuiet;
      }, chunk);
    } finally {
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  // One piece of the file's sound, small enough for a transcription request: mono Opus in Ogg, or
  // 16 kHz WAV when asked (some providers take only WAV or MP3). Resolves to { bytes, format }.
  async function audioPieceForMediaEngine(fileForPiece, startForPiece, endForPiece, optionsForPiece) {
    var lib = libForMediaEngine();
    var opts = optionsForPiece || {};
    var wantWav = opts.format === 'wav';
    var input = openInputForMediaEngine(fileForPiece);
    var target = new lib.BufferTarget();
    var output = new lib.Output({ format: wantWav ? new lib.WavOutputFormat() : new lib.OggOutputFormat(), target: target });
    var audioOptions = wantWav
      ? { codec: 'pcm-s16', numberOfChannels: 1, sampleRate: 16000, forceTranscode: true }
      : { codec: 'opus', numberOfChannels: 1, sampleRate: 48000, bitrate: 32000, forceTranscode: true };
    var onAbort = null;
    try {
      var conversion = await lib.Conversion.init({
        input: input,
        output: output,
        video: { discard: true },
        audio: audioOptions,
        trim: { start: startForPiece, end: endForPiece },
        showWarnings: false
      });
      if (!conversion.isValid) {
        var reasons = (conversion.discardedTracks || []).map(function (entry) { return entry && entry.reason; }).filter(Boolean);
        throw new Error('The sound could not be prepared for speech-to-text' + (reasons.length ? ' (' + reasons.join(', ') + ')' : '') + '.');
      }
      if (opts.signal) {
        throwIfAbortedForMediaEngine(opts.signal);
        onAbort = function () { conversion.cancel().catch(function () {}); };
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
      await conversion.execute();
      throwIfAbortedForMediaEngine(opts.signal);
      return { bytes: new Uint8Array(target.buffer), format: wantWav ? 'wav' : 'ogg' };
    } finally {
      if (onAbort && opts.signal) opts.signal.removeEventListener('abort', onAbort);
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // make_video

  // Where a source of srcW x srcH goes in a box of boxW x boxH: cover fills the box and crops,
  // contain fits inside it. focus (0 to 1) picks which part of a cropped source stays in view.
  function placeForMediaEngine(srcW, srcH, boxW, boxH, fitForPlace, focusForPlace, zoomForPlace, panForPlace) {
    var zoom = zoomForPlace > 0 ? zoomForPlace : 1;
    var scale = (fitForPlace === 'cover' ? Math.max(boxW / srcW, boxH / srcH) : Math.min(boxW / srcW, boxH / srcH)) * zoom;
    var drawW = srcW * scale;
    var drawH = srcH * scale;
    var focus = Number.isFinite(panForPlace) ? panForPlace : focusForPlace;
    var x = drawW > boxW ? (boxW - drawW) * focus : (boxW - drawW) / 2;
    var y = (boxH - drawH) / 2;
    return { x: x, y: y, width: drawW, height: drawH };
  }

  function wrapWordsForMediaEngine(contextForWrap, wordsForWrap, maxWidthForWrap) {
    var lines = [];
    var line = [];
    var lineWidth = 0;
    var space = contextForWrap.measureText(' ').width;
    wordsForWrap.forEach(function (word, index) {
      var width = contextForWrap.measureText(word).width;
      if (line.length && lineWidth + space + width > maxWidthForWrap) {
        lines.push({ words: line, width: lineWidth });
        line = [];
        lineWidth = 0;
      }
      line.push({ text: word, width: width, index: index });
      lineWidth += (line.length > 1 ? space : 0) + width;
    });
    if (line.length) lines.push({ words: line, width: lineWidth });
    return { lines: lines, space: space };
  }

  function roundedRectForMediaEngine(contextForRect, x, y, w, h, r) {
    contextForRect.beginPath();
    contextForRect.moveTo(x + r, y);
    contextForRect.arcTo(x + w, y, x + w, y + h, r);
    contextForRect.arcTo(x + w, y + h, x, y + h, r);
    contextForRect.arcTo(x, y + h, x, y, r);
    contextForRect.arcTo(x, y, x + w, y, r);
    contextForRect.closePath();
  }

  function drawCaptionForMediaEngine(contextForCaption, planForCaption, atForCaption) {
    var rules = rulesForMediaEngine();
    var style = planForCaption.captions.style;
    var W = planForCaption.width;
    var H = planForCaption.height;
    var size = Math.round(Math.min(W, H) * 0.075 * (rules.SIZES[style.size] || 1));
    contextForCaption.font = '800 ' + size + 'px ' + FONT_STACK_FOR_MEDIA_ENGINE;
    contextForCaption.textBaseline = 'middle';
    contextForCaption.lineJoin = 'round';
    var words = atForCaption.group.words.map(function (word) { return style.uppercase ? word.text.toUpperCase() : word.text; });
    var wrapped = wrapWordsForMediaEngine(contextForCaption, words, W * 0.86);
    var lineHeight = size * 1.18;
    var centerY = H * (rules.CAPTION_POSITIONS[style.position] || 0.74);
    var topY = centerY - (wrapped.lines.length - 1) * lineHeight / 2;
    wrapped.lines.forEach(function (line, lineIndex) {
      var x = (W - line.width) / 2;
      var y = topY + lineIndex * lineHeight;
      line.words.forEach(function (word) {
        contextForCaption.lineWidth = Math.max(4, size * 0.18);
        contextForCaption.strokeStyle = style.outlineColor;
        contextForCaption.strokeText(word.text, x, y);
        contextForCaption.fillStyle = word.index === atForCaption.active ? style.highlightColor : style.color;
        contextForCaption.fillText(word.text, x, y);
        x += word.width + wrapped.space;
      });
    });
  }

  function widestLineForMediaEngine(wrappedForWidest) {
    return wrappedForWidest.lines.reduce(function (most, line) { return Math.max(most, line.width); }, 0);
  }

  // Draws one text at output time t, moved, scaled and cut to its letters as videoRules.textMotion
  // says for that moment. A plain text is centred, on a dark box or outlined; a banner is the text
  // and a smaller line under it on a box with a coloured bar, at the left, as a name banner is.
  function drawTextItemForMediaEngine(contextForText, planForText, itemForText, timeForText) {
    var rules = rulesForMediaEngine();
    var motion = rules.textMotion(itemForText, timeForText);
    if (!(motion.alpha > 0) || motion.chars === 0) return;
    var ctx = contextForText;
    var W = planForText.width;
    var H = planForText.height;
    var size = Math.round(Math.min(W, H) * 0.058 * (rules.TEXT_SIZES[itemForText.size] || 1));
    var subSize = Math.round(size * 0.62);
    var banner = itemForText.style === 'banner';
    var boxed = banner || itemForText.background;
    var mainFont = '700 ' + size + 'px ' + FONT_STACK_FOR_MEDIA_ENGINE;
    var subFont = '500 ' + subSize + 'px ' + FONT_STACK_FOR_MEDIA_ENGINE;
    var wrapWidth = banner ? W * 0.72 : W * 0.8;
    ctx.save();
    ctx.textBaseline = 'middle';
    ctx.font = mainFont;
    var main = wrapWordsForMediaEngine(ctx, itemForText.text.split(/\s+/).filter(Boolean), wrapWidth);
    var sub = null;
    if (itemForText.subtitle) {
      ctx.font = subFont;
      sub = wrapWordsForMediaEngine(ctx, itemForText.subtitle.split(/\s+/).filter(Boolean), wrapWidth);
    }
    var lineHeight = size * 1.25;
    var subLineHeight = subSize * 1.3;
    var gap = sub ? size * 0.2 : 0;
    var mainHeight = main.lines.length * lineHeight;
    var blockHeight = mainHeight + (sub ? gap + sub.lines.length * subLineHeight : 0);
    var widest = Math.max(widestLineForMediaEngine(main), sub ? widestLineForMediaEngine(sub) : 0);
    var centerY = H * (rules.TEXT_POSITIONS[itemForText.position] || 0.12);
    var padX = size * 0.6;
    var padY = size * 0.35;
    var bar = banner ? Math.max(8, Math.round(size * 0.22)) : 0;
    var boxW = widest + padX * 2 + bar;
    var boxH = blockHeight + padY * 2;
    var boxX = banner ? Math.round(W * 0.06) : (W - boxW) / 2;
    var boxY = centerY - boxH / 2;
    var textLeft = banner ? boxX + bar + padX : null;
    var topY = centerY - blockHeight / 2;

    ctx.globalAlpha = motion.alpha;
    if (motion.dx || motion.dy) ctx.translate(motion.dx * W, motion.dy * size);
    if (motion.scale !== 1) {
      var pivotX = boxX + boxW / 2;
      ctx.translate(pivotX, centerY);
      ctx.scale(motion.scale, motion.scale);
      ctx.translate(-pivotX, -centerY);
    }
    if (boxed) {
      ctx.fillStyle = banner ? 'rgba(0,0,0,0.66)' : 'rgba(0,0,0,0.58)';
      roundedRectForMediaEngine(ctx, boxX, boxY, boxW, boxH, banner ? size * 0.22 : size * 0.4);
      ctx.fill();
      if (banner) {
        ctx.save();
        roundedRectForMediaEngine(ctx, boxX, boxY, boxW, boxH, size * 0.22);
        ctx.clip();
        ctx.fillStyle = itemForText.accent;
        ctx.fillRect(boxX, boxY, bar, boxH);
        ctx.restore();
      }
    }
    // Letters come in place, left to right, so a typed line never moves as it grows.
    var remaining = motion.chars < 0 ? Infinity : motion.chars;
    function drawLines(wrapped, font, fontSize, height, startY, alpha) {
      ctx.font = font;
      ctx.globalAlpha = motion.alpha * alpha;
      if (!boxed) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = Math.max(3, fontSize * 0.14);
        ctx.strokeStyle = '#000000';
      }
      ctx.fillStyle = itemForText.color;
      wrapped.lines.forEach(function (line, lineIndex) {
        if (remaining <= 0) return;
        var text = line.words.map(function (word) { return word.text; }).join(' ');
        var shown = remaining >= text.length ? text : text.slice(0, remaining);
        remaining -= text.length + 1;
        var x = textLeft !== null ? textLeft : (W - line.width) / 2;
        var y = startY + height * (lineIndex + 0.5);
        if (!boxed) ctx.strokeText(shown, x, y);
        ctx.fillText(shown, x, y);
      });
    }
    drawLines(main, mainFont, size, lineHeight, topY, 1);
    if (sub) drawLines(sub, subFont, subSize, subLineHeight, topY + mainHeight + gap, 0.85);
    ctx.restore();
  }

  // Draws one source picture into the frame with the scene's fit. blur fills the frame with a
  // blurred, darkened copy and puts the whole picture over it; it is drawn small and scaled up,
  // which costs a fraction of a full-size blur.
  function drawSourceForMediaEngine(contextForSource, blurCanvasForSource, planForSource, sceneForSource, sourceForDraw, srcW, srcH, motionForSource) {
    var W = planForSource.width;
    var H = planForSource.height;
    var motion = motionForSource || {};
    contextForSource.fillStyle = '#000000';
    contextForSource.fillRect(0, 0, W, H);
    if (sceneForSource.fit === 'blur' && blurCanvasForSource) {
      var blurContext = blurCanvasForSource.getContext('2d');
      var bw = blurCanvasForSource.width;
      var bh = blurCanvasForSource.height;
      var back = placeForMediaEngine(srcW, srcH, bw, bh, 'cover', 0.5, 1);
      blurContext.filter = 'blur(' + Math.max(2, Math.round(bw / 40)) + 'px)';
      blurContext.drawImage(sourceForDraw, back.x, back.y, back.width, back.height);
      blurContext.filter = 'none';
      contextForSource.drawImage(blurCanvasForSource, -W * 0.04, -H * 0.04, W * 1.08, H * 1.08);
      contextForSource.fillStyle = 'rgba(0,0,0,0.28)';
      contextForSource.fillRect(0, 0, W, H);
    }
    var fit = sceneForSource.fit === 'cover' ? 'cover' : 'contain';
    var place = placeForMediaEngine(srcW, srcH, W, H, fit, sceneForSource.focus, motion.zoom, motion.pan);
    contextForSource.drawImage(sourceForDraw, place.x, place.y, place.width, place.height);
  }

  // Ken Burns movement for an image scene at progress p (0 to 1).
  function imageMotionForMediaEngine(sceneForMotion, progressForMotion) {
    var p = Math.min(1, Math.max(0, progressForMotion));
    var eased = p * p * (3 - 2 * p);
    if (sceneForMotion.motion === 'zoom_in') return { zoom: 1 + 0.12 * eased };
    if (sceneForMotion.motion === 'zoom_out') return { zoom: 1.12 - 0.12 * eased };
    if (sceneForMotion.motion === 'pan') return { zoom: 1.12, pan: 0.15 + 0.7 * eased };
    return { zoom: 1 };
  }

  // How much of a scene shows at a time inside it: the fade in at its start when it has a fade,
  // and the fade out at its end when the next scene has one.
  function sceneAlphaForMediaEngine(scenesForAlpha, indexForAlpha, localForAlpha) {
    var scene = scenesForAlpha[indexForAlpha];
    var next = scenesForAlpha[indexForAlpha + 1];
    var fade = Math.min(FADE_SECONDS_FOR_MEDIA_ENGINE, scene.duration / 3);
    var alpha = 1;
    if (scene.transition === 'fade' && localForAlpha < fade) alpha = Math.min(alpha, localForAlpha / fade);
    if (next && next.transition === 'fade' && scene.duration - localForAlpha < fade) alpha = Math.min(alpha, (scene.duration - localForAlpha) / fade);
    return Math.max(0, Math.min(1, alpha));
  }

  // Schedules one stretch of a file's sound into the mix: [from, to) of the source, starting at
  // outStart, with the volume and the short ramps that keep a cut from clicking.
  async function scheduleSoundForMediaEngine(audioContextForSound, trackForSound, itemForSound, signalForSound) {
    var lib = libForMediaEngine();
    var sink = new lib.AudioBufferSink(trackForSound);
    var buffers = [];
    for await (var wrapped of sink.buffers(itemForSound.from, itemForSound.to)) {
      throwIfAbortedForMediaEngine(signalForSound);
      buffers.push(wrapped);
    }
    if (!buffers.length) return 0;
    var gain = audioContextForSound.createGain();
    gain.connect(audioContextForSound.destination);
    var playEnd = itemForSound.outStart + itemForSound.length;
    var fadeIn = Math.min(itemForSound.fadeIn || 0.02, itemForSound.length / 3);
    var fadeOut = Math.min(itemForSound.fadeOut || 0.02, itemForSound.length / 3);
    gain.gain.setValueAtTime(0, itemForSound.outStart);
    gain.gain.linearRampToValueAtTime(itemForSound.volume, itemForSound.outStart + fadeIn);
    gain.gain.setValueAtTime(itemForSound.volume, Math.max(itemForSound.outStart + fadeIn, playEnd - fadeOut));
    gain.gain.linearRampToValueAtTime(0, playEnd);
    var span = itemForSound.to - itemForSound.from;
    var loops = itemForSound.loop && span > 0 ? Math.ceil(itemForSound.length / span) : 1;
    var scheduled = 0;
    for (var loop = 0; loop < loops; loop++) {
      var loopStart = itemForSound.outStart + loop * span;
      for (var b = 0; b < buffers.length; b++) {
        var entry = buffers[b];
        var when = loopStart + (entry.timestamp - itemForSound.from);
        var offset = 0;
        if (when < loopStart) { offset = loopStart - when; when = loopStart; }
        var length = Math.min(entry.buffer.duration - offset, playEnd - when, loopStart + span - when);
        if (!(length > 0.0005)) continue;
        var source = audioContextForSound.createBufferSource();
        source.buffer = entry.buffer;
        source.connect(gain);
        source.start(when, offset, length);
        scheduled++;
      }
    }
    return scheduled;
  }

  // The whole soundtrack of a plan, mixed: clip sound, voices and music. Resolves to an
  // AudioBuffer of the plan's length, or null when nothing in the plan makes a sound.
  async function mixSoundForMediaEngine(planForMix, filesForMix, signalForMix) {
    var items = [];
    planForMix.scenes.forEach(function (scene, index) {
      if (scene.type !== 'clip' || !scene.hasAudio || !(scene.volume > 0)) return;
      // Over a dissolve the two clips' sound crossfades for as long as their pictures overlap.
      var next = planForMix.scenes[index + 1];
      items.push({
        blobId: scene.blobId, from: scene.from, to: scene.to, outStart: scene.outStart, length: scene.duration, volume: scene.volume,
        fadeIn: scene.overlap > 0 ? scene.overlap : 0, fadeOut: next && next.overlap > 0 ? next.overlap : 0
      });
    });
    planForMix.audio.forEach(function (item) {
      var length = Math.max(0, planForMix.duration - item.outStart);
      if (!item.loop) length = Math.min(length, item.to - item.from);
      if (!(length > 0)) return;
      items.push({
        blobId: item.blobId, from: item.from, to: item.to, outStart: item.outStart, length: length, volume: item.volume,
        loop: item.loop, fadeIn: item.role === 'music' ? 0.4 : 0.02, fadeOut: item.role === 'music' ? Math.min(1.5, length / 4) : 0.05
      });
    });
    if (!items.length) return null;
    var frames = Math.max(1, Math.ceil(planForMix.duration * AUDIO_RATE_FOR_MEDIA_ENGINE));
    var audioContext = new OfflineAudioContext(2, frames, AUDIO_RATE_FOR_MEDIA_ENGINE);
    var scheduled = 0;
    for (var i = 0; i < items.length; i++) {
      throwIfAbortedForMediaEngine(signalForMix);
      var input = openInputForMediaEngine(filesForMix[items[i].blobId]);
      try {
        var track = await input.getPrimaryAudioTrack();
        if (track && (await track.canDecode())) scheduled += await scheduleSoundForMediaEngine(audioContext, track, items[i], signalForMix);
      } finally {
        try { input.dispose(); } catch (errForDispose) { /* ignore */ }
      }
    }
    if (!scheduled) return null;
    return audioContext.startRendering();
  }

  function audioSliceForMediaEngine(mixForSlice, startFrameForSlice, endFrameForSlice) {
    var length = Math.max(0, endFrameForSlice - startFrameForSlice);
    if (!length) return null;
    var slice = new AudioBuffer({ length: length, numberOfChannels: mixForSlice.numberOfChannels, sampleRate: mixForSlice.sampleRate });
    for (var c = 0; c < mixForSlice.numberOfChannels; c++) {
      slice.copyToChannel(mixForSlice.getChannelData(c).subarray(startFrameForSlice, endFrameForSlice), c);
    }
    return slice;
  }

  // Opens a scene for drawing: a clip's frames for each of its output frames, decoded at the size
  // they are drawn at, or an image.
  async function openSceneForMediaEngine(lib, planForScene, indexForScene, framesForScene, sourcesForScene) {
    var scene = planForScene.scenes[indexForScene];
    var state = { scene: scene, input: null, iterator: null, lastCanvas: null, image: null, srcW: 0, srcH: 0 };
    if (scene.type === 'color') return state;
    if (scene.type !== 'clip') {
      state.image = sourcesForScene.images[scene.blobId];
      if (!state.image) throw new Error('Blob ' + scene.blobId + ' could not be drawn.');
      state.srcW = state.image.width;
      state.srcH = state.image.height;
      return state;
    }
    state.input = openInputForMediaEngine(sourcesForScene.files[scene.blobId]);
    try {
      await prepareClipSceneForMediaEngine(lib, planForScene, state, framesForScene);
    } catch (errForOpen) {
      await closeSceneForMediaEngine(state);
      throw errForOpen;
    }
    return state;
  }

  async function prepareClipSceneForMediaEngine(lib, planForScene, state, framesForScene) {
    var scene = state.scene;
    var fps = planForScene.fps;
    var track = await state.input.getPrimaryVideoTrack();
    if (!track) throw new Error('Blob ' + scene.blobId + ' has no picture.');
    var displayW = await track.getDisplayWidth();
    var displayH = await track.getDisplayHeight();
    // Decoded at the size it is drawn at, so a 4K source costs no more to draw than 1080p.
    var W = planForScene.width;
    var H = planForScene.height;
    var drawScale = scene.fit === 'cover' ? Math.max(W / displayW, H / displayH) : Math.min(W / displayW, H / displayH);
    var sinkScale = Math.min(1, drawScale);
    state.srcW = Math.max(2, Math.round(displayW * sinkScale));
    state.srcH = Math.max(2, Math.round(displayH * sinkScale));
    var first = await track.getFirstTimestamp();
    var sink = new lib.CanvasSink(track, { width: state.srcW, height: state.srcH, fit: 'fill', poolSize: 2 });
    var times = [];
    for (var f = framesForScene.start; f < framesForScene.end; f++) {
      times.push(Math.max(first, Math.min(scene.to - 0.001, scene.from + (f - framesForScene.start) / fps)));
    }
    state.iterator = sink.canvasesAtTimestamps(times)[Symbol.asyncIterator]();
  }

  async function closeSceneForMediaEngine(stateForClose) {
    if (!stateForClose) return;
    if (stateForClose.iterator && typeof stateForClose.iterator.return === 'function') {
      try { await stateForClose.iterator.return(); } catch (errForReturn) { /* ignore */ }
    }
    stateForClose.iterator = null;
    if (stateForClose.input) {
      try { stateForClose.input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
    stateForClose.input = null;
  }

  // Draws an open scene's frame for output time t. A clip moves on by one frame on each call, so
  // each open scene is drawn exactly once per output frame.
  async function drawSceneFrameForMediaEngine(contextForScene, blurCanvasForScene, planForScene, stateForScene, timeForScene) {
    var scene = stateForScene.scene;
    if (scene.type === 'color') {
      if (scene.color2) {
        var gradient = contextForScene.createLinearGradient(0, 0, planForScene.width, planForScene.height);
        gradient.addColorStop(0, scene.color);
        gradient.addColorStop(1, scene.color2);
        contextForScene.fillStyle = gradient;
      } else {
        contextForScene.fillStyle = scene.color;
      }
      contextForScene.fillRect(0, 0, planForScene.width, planForScene.height);
      return;
    }
    if (stateForScene.iterator) {
      var step = await stateForScene.iterator.next();
      var wrapped = step && !step.done ? step.value : null;
      if (wrapped && wrapped.canvas) stateForScene.lastCanvas = wrapped.canvas;
      if (stateForScene.lastCanvas) {
        drawSourceForMediaEngine(contextForScene, blurCanvasForScene, planForScene, scene, stateForScene.lastCanvas, stateForScene.srcW, stateForScene.srcH, null);
      } else {
        contextForScene.fillStyle = '#000000';
        contextForScene.fillRect(0, 0, planForScene.width, planForScene.height);
      }
      return;
    }
    drawSourceForMediaEngine(contextForScene, blurCanvasForScene, planForScene, scene, stateForScene.image, stateForScene.srcW, stateForScene.srcH,
      imageMotionForMediaEngine(scene, (timeForScene - scene.outStart) / scene.duration));
  }

  // Renders a checked plan (videoRules.normalizePlan) to an MP4 written into writable, a
  // FileSystemWritableFileStream. sources: { files: { blobId: File }, images: { blobId:
  // ImageBitmap } }. options: { captionGroups, signal, onProgress(fraction) }. Resolves to
  // { videoCodec, audioCodec, poster } once the file is complete and closed.
  async function renderVideoForMediaEngine(planForRender, sourcesForRender, writableForRender, optionsForRender) {
    var lib = libForMediaEngine();
    var rules = rulesForMediaEngine();
    var opts = optionsForRender || {};
    var signal = opts.signal || null;
    var plan = planForRender;
    var W = plan.width;
    var H = plan.height;
    var fps = plan.fps;
    var totalFrames = Math.max(1, Math.round(plan.duration * fps));
    var groups = Array.isArray(opts.captionGroups) ? opts.captionGroups : [];

    var videoCodec = await lib.getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: W, height: H });
    if (!videoCodec) throw new Error('Chrome on this computer cannot encode video.');
    var mix = await mixSoundForMediaEngine(plan, sourcesForRender.files, signal);
    var audioCodec = null;
    if (mix) {
      audioCodec = await lib.getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: AUDIO_RATE_FOR_MEDIA_ENGINE });
      if (!audioCodec) mix = null;
    }
    throwIfAbortedForMediaEngine(signal);

    var canvas = new OffscreenCanvas(W, H);
    var context = canvas.getContext('2d', { alpha: false });
    var blurCanvas = new OffscreenCanvas(Math.max(16, Math.round(W / 8)), Math.max(16, Math.round(H / 8)));
    var output = new lib.Output({ format: new lib.Mp4OutputFormat({ fastStart: false }), target: new lib.StreamTarget(writableForRender, { chunked: true, chunkSize: 8 * 1024 * 1024 }) });
    var videoSource = new lib.CanvasSource(canvas, { codec: videoCodec, bitrate: Math.round(W * H * fps * 0.1), keyFrameInterval: 2 });
    output.addVideoTrack(videoSource, { frameRate: fps });
    var audioSource = null;
    if (mix) {
      audioSource = new lib.AudioBufferSource({ codec: audioCodec, bitrate: 160000 });
      output.addAudioTrack(audioSource);
    }
    var finished = false;
    var poster = '';
    var posterFrame = Math.min(totalFrames - 1, Math.round(Math.min(1, plan.duration * 0.1) * fps));
    // Each scene's frames on the output. A dissolve starts a scene before the one ahead of it ends;
    // the rules keep that overlap under a third of either scene, so at most two are open at once.
    var sceneFrames = plan.scenes.map(function (sceneForFrames, indexForFrames) {
      return {
        start: Math.round(sceneForFrames.outStart * fps),
        end: indexForFrames === plan.scenes.length - 1 ? totalFrames : Math.round((sceneForFrames.outStart + sceneForFrames.duration) * fps)
      };
    });
    var states = [];
    var layerCanvas = null;
    var layerContext = null;
    var baseLayerCanvas = null;
    var baseLayerContext = null;
    try {
      await output.start();
      var audioFramesAdded = 0;
      var nextScene = 0;
      var open = [];
      for (var fi = 0; fi < totalFrames; fi++) {
        throwIfAbortedForMediaEngine(signal);
        while (nextScene < plan.scenes.length && sceneFrames[nextScene].start <= fi) {
          states[nextScene] = await openSceneForMediaEngine(lib, plan, nextScene, sceneFrames[nextScene], sourcesForRender);
          open.push(nextScene);
          nextScene++;
        }
        for (var o = open.length - 1; o >= 0; o--) {
          if (sceneFrames[open[o]].end > fi) continue;
          await closeSceneForMediaEngine(states[open[o]]);
          states[open[o]] = null;
          open.splice(o, 1);
        }
        var t = fi / fps;
        if (!open.length) {
          context.fillStyle = '#000000';
          context.fillRect(0, 0, W, H);
        } else {
          // While two scenes overlap, the incoming one dissolves in, slides in from the right
          // pushing the other out, or wipes across it from the left (videoRules.transitionMix).
          var base = open[0];
          var incoming = open.length > 1 ? open[1] : -1;
          var sceneMix = null;
          if (incoming !== -1) {
            var overlapFrames = Math.max(1, sceneFrames[base].end - sceneFrames[incoming].start);
            sceneMix = rules.transitionMix(plan.scenes[incoming].transition, (fi - sceneFrames[incoming].start + 1) / (overlapFrames + 1));
          }
          var moveBase = !!(sceneMix && sceneMix.baseX !== 0);
          if (moveBase && !baseLayerCanvas) {
            baseLayerCanvas = new OffscreenCanvas(W, H);
            baseLayerContext = baseLayerCanvas.getContext('2d', { alpha: false });
          }
          var baseTarget = moveBase ? baseLayerContext : context;
          await drawSceneFrameForMediaEngine(baseTarget, blurCanvas, plan, states[base], t);
          var alpha = sceneAlphaForMediaEngine(plan.scenes, base, t - plan.scenes[base].outStart);
          if (alpha < 1) {
            baseTarget.fillStyle = 'rgba(0,0,0,' + (1 - alpha).toFixed(3) + ')';
            baseTarget.fillRect(0, 0, W, H);
          }
          if (incoming !== -1) {
            if (!layerCanvas) {
              layerCanvas = new OffscreenCanvas(W, H);
              layerContext = layerCanvas.getContext('2d', { alpha: false });
            }
            await drawSceneFrameForMediaEngine(layerContext, blurCanvas, plan, states[incoming], t);
            if (moveBase) {
              context.fillStyle = '#000000';
              context.fillRect(0, 0, W, H);
              context.drawImage(baseLayerCanvas, Math.round(sceneMix.baseX * W), 0);
            }
            if (sceneMix.wipe < 1) {
              context.save();
              context.beginPath();
              context.rect(0, 0, Math.round(sceneMix.wipe * W), H);
              context.clip();
              context.drawImage(layerCanvas, 0, 0);
              context.restore();
            } else {
              context.globalAlpha = Math.max(0, Math.min(1, sceneMix.alpha));
              context.drawImage(layerCanvas, Math.round(sceneMix.incomingX * W), 0);
              context.globalAlpha = 1;
            }
          }
        }
        for (var x = 0; x < plan.texts.length; x++) {
          var item = plan.texts[x];
          if (t < item.start || t >= item.end) continue;
          drawTextItemForMediaEngine(context, plan, item, t);
        }
        if (groups.length) {
          var at = rules.captionAt(groups, t);
          if (at) drawCaptionForMediaEngine(context, plan, at);
        }
        if (fi === posterFrame) {
          var posterCanvas = pageCanvasForMediaEngine(Math.round(W * 480 / Math.max(W, H)), Math.round(H * 480 / Math.max(W, H)));
          posterCanvas.getContext('2d').drawImage(canvas, 0, 0, posterCanvas.width, posterCanvas.height);
          poster = posterCanvas.toDataURL('image/jpeg', 0.78);
          freeCanvasForMediaEngine(posterCanvas);
        }
        // Sound goes in a second at a time beside the frames, so the file's tracks interleave.
        if (audioSource && fi % fps === 0) {
          var sliceEnd = Math.min(mix.length, Math.round((t + 1) * AUDIO_RATE_FOR_MEDIA_ENGINE));
          var slice = audioSliceForMediaEngine(mix, audioFramesAdded, sliceEnd);
          if (slice) {
            await audioSource.add(slice);
            audioFramesAdded = sliceEnd;
          }
        }
        await videoSource.add(t, 1 / fps);
        if (opts.onProgress && (fi + 1) % 15 === 0) opts.onProgress((fi + 1) / totalFrames);
      }
      if (audioSource && audioFramesAdded < mix.length) {
        var lastSlice = audioSliceForMediaEngine(mix, audioFramesAdded, mix.length);
        if (lastSlice) await audioSource.add(lastSlice);
      }
      throwIfAbortedForMediaEngine(signal);
      await output.finalize();
      finished = true;
      return { videoCodec: videoCodec, audioCodec: mix ? audioCodec : '', poster: poster };
    } finally {
      if (!finished) {
        try { await output.cancel(); } catch (errForCancel) { /* ignore */ }
      }
      for (var c = 0; c < states.length; c++) {
        if (states[c]) await closeSceneForMediaEngine(states[c]);
      }
    }
  }

  nsForMediaEngine.mediaEngine = {
    lookFrames: lookFramesForMediaEngine,
    frameImage: frameImageForMediaEngine,
    transcribePieces: transcribePiecesForMediaEngine,
    audioPiece: audioPieceForMediaEngine,
    mixSound: mixSoundForMediaEngine,
    renderVideo: renderVideoForMediaEngine,
    place: placeForMediaEngine
  };
  globalScopeForMediaEngine.ABChatOffscreen = nsForMediaEngine;
})();

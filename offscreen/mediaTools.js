// The video tool's operations, run by the agent loop in the offscreen document: look at a stored
// video, transcribe its speech, look at or move the video playing in the tab, make a new video
// from a plan, and have OpenRouter make a clip, music or a voiceover. The rules are in
// agent/videoRules.js and the decoding and drawing in offscreen/mediaEngine.js; this file reads
// rows, calls the services, saves new files and shapes the results the model reads.
//
// agent/toolExec.js hands every call here with helpers of its own (logging, the vision describer,
// the picture budget), so this file needs nothing from it at load time.
//
// A file this tool makes is saved as a media row (kind generated_video or generated_audio) whose
// bytes are written into the extension's file storage, never into the row. The result carries it
// in the private _mediaOutputs field, and the loop saves the chat message that shows it.
(function () {
  var globalScopeForMediaTools = globalThis;
  var nsForMediaTools = globalScopeForMediaTools.ABChatOffscreen || {};

  var OPENROUTER_FOR_MEDIA_TOOLS = 'https://openrouter.ai/api/v1';
  var CATALOG_TTL_MS_FOR_MEDIA_TOOLS = 10 * 60 * 1000;
  var CLIP_POLL_MS_FOR_MEDIA_TOOLS = 5000;
  var CLIP_WAIT_MS_FOR_MEDIA_TOOLS = 9 * 60 * 1000;
  var catalogCacheForMediaTools = {};

  function rulesForMediaTools() { return (globalScopeForMediaTools.ABChatAgent || {}).videoRules; }
  function engineForMediaTools() { return (globalScopeForMediaTools.ABChatOffscreen || {}).mediaEngine; }
  function filesForMediaTools() { return (globalScopeForMediaTools.ABChatShared || {}).mediaFiles; }
  function probeForMediaTools() { return (globalScopeForMediaTools.ABChatShared || {}).mediaProbe; }
  function repoForMediaTools() { return (globalScopeForMediaTools.ABChatShared || {}).panelDataRepo; }
  function fileViewRulesForMediaTools() { return (globalScopeForMediaTools.ABChatAgent || {}).fileViewRules; }

  function headersForMediaTools(apiKeyForHeaders, jsonForHeaders) {
    var headers = {
      'Authorization': 'Bearer ' + apiKeyForHeaders,
      'HTTP-Referer': 'chrome-extension://agentic-browser-chat',
      'X-Title': 'Agentic Browser Chat'
    };
    if (jsonForHeaders) headers['Content-Type'] = 'application/json';
    return headers;
  }

  function errorTextForMediaTools(errForText) {
    return (errForText && errForText.message) || String(errForText || 'unknown error');
  }

  function isCancelForMediaTools(errForCheck, signalForCheck) {
    return !!((errForCheck && (errForCheck.cancelled || errForCheck.name === 'AbortError')) || (signalForCheck && signalForCheck.aborted));
  }

  function waitForMediaTools(msForWait, signalForWait) {
    return new Promise(function (resolveForWait) {
      if (signalForWait && signalForWait.aborted) { resolveForWait(false); return; }
      var timer = setTimeout(function () { resolveForWait(true); }, msForWait);
      if (signalForWait) signalForWait.addEventListener('abort', function () { clearTimeout(timer); resolveForWait(false); }, { once: true });
    });
  }

  function base64FromBytesForMediaTools(bytesForBase64) {
    var parts = [];
    var step = 0x8000;
    for (var i = 0; i < bytesForBase64.length; i += step) {
      parts.push(String.fromCharCode.apply(null, bytesForBase64.subarray(i, i + step)));
    }
    return btoa(parts.join(''));
  }

  function bytesFromBase64ForMediaTools(textForBytes) {
    var binary = atob(String(textForBytes || ''));
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function sizeTextForMediaTools(bytesForSize) {
    var mb = (Number(bytesForSize) || 0) / (1024 * 1024);
    return mb >= 10 ? Math.round(mb) + ' MB' : (Math.round(mb * 10) / 10) + ' MB';
  }

  function safeNameForMediaTools(textForName, extensionForName) {
    var base = String(textForName || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'video';
    return base.replace(/\.[a-z0-9]{2,4}$/i, '') + extensionForName;
  }

  // ---------------------------------------------------------------------------------------------
  // Rows and files

  async function mediaRowForMediaTools(blobIdForRow) {
    var rules = rulesForMediaTools();
    var repo = repoForMediaTools();
    var id = Number(blobIdForRow);
    if (!Number.isFinite(id) || id <= 0 || Math.floor(id) !== id) return { error: 'blob_id must be the number in the file\'s blob_id attribute or link.' };
    var row = null;
    try { row = await repo.getAttachmentBlob(id, { bytes: false }); } catch (errForRow) { row = null; }
    if (!row) return { error: 'There is no file with blob_id ' + id + '.' };
    if (!rules.isMediaKind(row.kind)) {
      return { error: 'blob ' + id + ' (' + (row.name || row.kind) + ') is not a video or audio file.' + (rules.IMAGE_KINDS[row.kind] ? ' Use view_file to look at an image.' : '') };
    }
    if (row.mediaState !== 'ready') return { error: 'blob ' + id + ' is still being copied in. Try again in a moment.' };
    var file = await filesForMediaTools().getFile(id);
    if (!file) return { error: 'The file for blob ' + id + ' is missing from this browser\'s storage. Ask the user to attach it again.' };
    return { row: row, file: file, media: row.media || {} };
  }

  // Makes the row for a file this tool is about to write. The repo marks it pending, so a prune
  // keeps it until the chat message that shows it is saved.
  async function newOutputRowForMediaTools(inputForRow) {
    var created = await repoForMediaTools().createAttachmentBlob({
      name: inputForRow.name,
      kind: inputForRow.kind,
      mimeType: inputForRow.mimeType,
      size: 0,
      dataUrl: '',
      mediaState: 'writing',
      media: inputForRow.media || {}
    });
    var id = Number(created && created.id);
    if (!Number.isFinite(id) || id <= 0) throw new Error('The new file could not be saved.');
    return id;
  }

  async function discardOutputForMediaTools(blobIdForDiscard) {
    if (!blobIdForDiscard) return;
    try { await filesForMediaTools().remove(blobIdForDiscard); } catch (errForRemove) { /* swept later */ }
    try { await repoForMediaTools().deleteAttachmentBlob(blobIdForDiscard); } catch (errForDelete) { /* pruned later */ }
  }

  // Reads what a newly written file is and marks its row ready. Resolves to the row's media.
  async function finishOutputForMediaTools(blobIdForFinish, extraMedia, posterForFinish) {
    var file = await filesForMediaTools().getFile(blobIdForFinish);
    if (!file || !file.size) throw new Error('The new file came out empty.');
    var probe = probeForMediaTools();
    var info = await probe.probe(file);
    if (!info.ok) throw new Error(info.error || 'The new file could not be read back.');
    var poster = posterForFinish || (info.hasVideo ? await probe.poster(file, info) : '');
    var media = Object.assign({
      duration: info.duration, width: info.width, height: info.height, fps: info.fps,
      hasVideo: info.hasVideo, hasAudio: info.hasAudio, videoCodec: info.videoCodec, audioCodec: info.audioCodec,
      poster: poster
    }, extraMedia || {});
    await repoForMediaTools().updateMediaBlob(blobIdForFinish, { mediaState: 'ready', size: file.size, media: media });
    return { media: media, size: file.size };
  }

  // ---------------------------------------------------------------------------------------------
  // look

  function viewBudgetStepForMediaTools(context) {
    return context && context.iteration != null ? context.iteration : '';
  }

  // Shows frames to the chat model, or, for a model that cannot see or once pictures are off for
  // the reply, has the vision model describe them. pictures: [{ dataUrl, times }].
  async function presentFramesForMediaTools(picturesForPresent, labelForPresent, context, helpers, briefForPresent) {
    var fileRules = fileViewRulesForMediaTools();
    var budget = context && context.viewBudget;
    var step = viewBudgetStepForMediaTools(context);
    var canShow = context && context.vision !== false && fileRules && budget && !budget.refused;
    if (canShow) {
      var reserved = fileRules.reserve(budget, { step: step, fileKey: '', images: picturesForPresent.length });
      if (!reserved.error) {
        return {
          pictures: fileRules.PICTURE_STATES.pending,
          viewImages: picturesForPresent.map(function (picture, index) {
            return { label: labelForPresent + (picturesForPresent.length > 1 ? ' (' + (index + 1) + ' of ' + picturesForPresent.length + ')' : ''), dataUrl: picture.dataUrl, origin: 'video' };
          })
        };
      }
      if (context.vision !== false && !budget.refused) {
        var left = fileRules.remaining(budget, step);
        return { error: 'No more pictures can be shown in this step (' + left + ' left, this look needs ' + picturesForPresent.length + '). Look at fewer moments, or look again after this step.' };
      }
    }
    if (!helpers || typeof helpers.describe !== 'function') return { error: 'The frames could not be shown or described.' };
    var described = await helpers.describe(picturesForPresent[0].dataUrl, context, {
      requestType: 'video-vision',
      extraImages: picturesForPresent.slice(1).map(function (picture) { return picture.dataUrl; }),
      prompt: briefForPresent && briefForPresent.prompt,
      purpose: briefForPresent && briefForPresent.purpose,
      defaultQuestion: 'These are frames from a video, each labelled with its time. Describe what happens at each time: people, actions, on-screen text (verbatim), slides, and scene changes. Name each frame by its time. Keep it under 600 words.'
    });
    if (described && described.cancelled) return { cancelled: true };
    if (described && described.description) return { description: described.description, usage: described.usage };
    return { error: (described && described.note) || 'The frames could not be described.' };
  }

  async function lookForMediaTools(args, context, helpers) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var loaded = await mediaRowForMediaTools(args.blob_id);
    if (loaded.error) return { ok: false, error: loaded.error };
    var media = loaded.media;
    if (!media.hasVideo) {
      return { ok: false, error: 'blob ' + loaded.row.id + ' is sound only, so there is nothing to look at. Use operation "transcribe" to read its speech.' };
    }
    var look = rules.lookTimes(args, media.duration);
    if (look.error) return { ok: false, error: look.error };
    var drawn;
    try {
      drawn = await engineForMediaTools().lookFrames(loaded.file, look, { signal: signal });
    } catch (errForLook) {
      if (isCancelForMediaTools(errForLook, signal)) return { cancelled: true };
      return { ok: false, error: 'The frames could not be drawn: ' + errorTextForMediaTools(errForLook) };
    }
    if (!drawn.pictures.length) return { ok: false, error: 'No frames could be read at those times.' };
    var name = String(loaded.row.name || 'video');
    var first = look.times[0];
    var last = look.times[look.times.length - 1];
    var shown = look.times.length + ' frame' + (look.times.length === 1 ? '' : 's') + ' from ' + rules.formatTime(first) + ' to ' + rules.formatTime(last)
      + (look.full ? ', one picture each' : ' on ' + drawn.pictures.length + ' contact sheet' + (drawn.pictures.length === 1 ? '' : 's') + ', each frame labelled with its time');
    var label = name + ': ' + shown;
    var presented = await presentFramesForMediaTools(drawn.pictures, label, context, helpers, args);
    if (presented.cancelled) return { cancelled: true };
    if (presented.error) return { ok: false, error: presented.error };
    var result = {
      ok: true, blob_id: loaded.row.id, name: name, duration: rules.formatTime(media.duration), shown: shown,
      times: look.times.map(rules.formatTime)
    };
    if (drawn.missing.length) result.no_frame_at = drawn.missing.map(rules.formatTime);
    if (media.plan) result.recipe = 'operation "recipe" returns the plan this video was made from';
    var transcript = loaded.row.transcript;
    if (transcript && Array.isArray(transcript.words) && transcript.words.length) {
      var spoken = rules.transcriptText(transcript, { from: Math.max(0, first - 2), to: last + 2, maxChars: 3000 });
      if (spoken.text) result.speech = spoken.text;
    }
    if (presented.viewImages) {
      result.pictures = presented.pictures;
      result._viewImages = presented.viewImages;
    } else {
      result.description = presented.description;
      if (presented.usage) result._usage = presented.usage;
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // transcribe

  function transcribeLogForMediaTools(helpers, entryForLog) {
    if (helpers && typeof helpers.log === 'function') helpers.log(entryForLog);
  }

  async function transcribePieceRequestForMediaTools(pieceAudio, model, language, context, helpers) {
    var body = {
      model: model,
      input_audio: { data: base64FromBytesForMediaTools(pieceAudio.bytes), format: pieceAudio.format },
      response_format: 'verbose_json',
      timestamp_granularities: ['word', 'segment']
    };
    if (language) body.language = language;
    var startTime = Date.now();
    var logged = false;
    var logOnce = function (status, errorMessage, responseText, usage) {
      if (logged) return;
      logged = true;
      transcribeLogForMediaTools(helpers, {
        requestType: 'video-transcribe', startTime: startTime, model: model, status: status, errorMessage: errorMessage || '',
        requestMessages: [{ role: 'user', content: '[' + pieceAudio.format + ' audio, ' + sizeTextForMediaTools(pieceAudio.bytes.length) + ', omitted from log]' }],
        apiParams: { stream: false, model: model, endpoint: 'audio/transcriptions', format: pieceAudio.format, language: language || '' },
        responseContent: responseText || '', usage: usage || null
      });
    };
    try {
      var response = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + '/audio/transcriptions', {
        method: 'POST', headers: headersForMediaTools(context.apiKey, true), body: JSON.stringify(body), signal: helpers.signal || undefined
      });
      var text = await response.text();
      var json = null;
      try { json = JSON.parse(text); } catch (errForJson) { json = null; }
      if (!response.ok) {
        var message = (json && json.error && (json.error.message || json.error)) || text.slice(0, 300) || ('HTTP ' + response.status);
        logOnce('error', 'HTTP ' + response.status + ': ' + message, text.slice(0, 2000), null);
        return { error: String(message), status: response.status };
      }
      logOnce('success', '', String((json && json.text) || '').slice(0, 4000), json && json.usage);
      return { json: json || {} };
    } catch (errForRequest) {
      if (isCancelForMediaTools(errForRequest, helpers.signal)) {
        logOnce('cancelled', 'Stopped by the user.', '', null);
        return { cancelled: true };
      }
      logOnce('error', errorTextForMediaTools(errForRequest), '', null);
      return { error: errorTextForMediaTools(errForRequest) };
    }
  }

  async function transcribeForMediaTools(args, context, helpers) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var loaded = await mediaRowForMediaTools(args.blob_id);
    if (loaded.error) return { ok: false, error: loaded.error };
    var media = loaded.media;
    if (!media.hasAudio) return { ok: false, error: 'blob ' + loaded.row.id + ' has no sound, so there is no speech to transcribe.' };
    var from = args.from === undefined || args.from === null || args.from === '' ? 0 : rules.parseTime(args.from);
    var to = args.to === undefined || args.to === null || args.to === '' ? 0 : rules.parseTime(args.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { ok: false, error: 'from and to must be times, in seconds (75) or minutes and seconds ("1:15").' };
    var transcript = loaded.row.transcript;
    var usageTotal = null;
    var piecesSent = 0;
    if (!transcript || !Array.isArray(transcript.words)) {
      var model = String(context.transcriptionModel || '').trim();
      if (!model) {
        return { ok: false, error: 'No speech-to-text model is chosen. Ask the user to pick one under Settings, Models, "Speech to text (video)". Do not try again until they have.' };
      }
      if (!context.apiKey) return { ok: false, error: 'No OpenRouter API key is set.' };
      if (signal && signal.aborted) return { cancelled: true };
      var pieces;
      try {
        pieces = await engineForMediaTools().transcribePieces(loaded.file, media.duration, signal);
      } catch (errForPieces) {
        if (isCancelForMediaTools(errForPieces, signal)) return { cancelled: true };
        return { ok: false, error: 'The sound could not be read: ' + errorTextForMediaTools(errForPieces) };
      }
      var language = String(args.language || '').trim().slice(0, 12);
      var words = [];
      var segments = [];
      var detectedLanguage = '';
      var format = 'ogg';
      for (var p = 0; p < pieces.length; p++) {
        if (signal && signal.aborted) return { cancelled: true, _usage: usageTotal || undefined };
        var piece = pieces[p];
        var audio;
        try {
          audio = await engineForMediaTools().audioPiece(loaded.file, piece.start, piece.end, { signal: signal, format: format });
        } catch (errForAudio) {
          if (isCancelForMediaTools(errForAudio, signal)) return { cancelled: true, _usage: usageTotal || undefined };
          return { ok: false, error: 'The sound could not be prepared: ' + errorTextForMediaTools(errForAudio), _usage: usageTotal || undefined };
        }
        var answer = await transcribePieceRequestForMediaTools(audio, model, language, context, helpers);
        // A provider that takes no Ogg is asked once more with WAV, and WAV is kept for the rest.
        if (answer.error && format === 'ogg' && /format|ogg|codec|unsupported/i.test(answer.error) && (answer.status === 400 || answer.status === 415 || answer.status === 422)) {
          format = 'wav';
          try {
            audio = await engineForMediaTools().audioPiece(loaded.file, piece.start, piece.end, { signal: signal, format: format });
          } catch (errForWav) {
            if (isCancelForMediaTools(errForWav, signal)) return { cancelled: true, _usage: usageTotal || undefined };
            return { ok: false, error: 'The sound could not be prepared: ' + errorTextForMediaTools(errForWav), _usage: usageTotal || undefined };
          }
          answer = await transcribePieceRequestForMediaTools(audio, model, language, context, helpers);
        }
        if (answer.cancelled) return { cancelled: true, _usage: usageTotal || undefined };
        if (answer.error) {
          return { ok: false, error: 'Speech-to-text with ' + model + ' failed on ' + rules.formatTime(piece.start) + ' to ' + rules.formatTime(piece.end) + ': ' + answer.error, _usage: usageTotal || undefined };
        }
        piecesSent++;
        var json = answer.json;
        if (json.usage) {
          usageTotal = usageTotal || { cost: 0 };
          usageTotal.cost = (Number(usageTotal.cost) || 0) + (Number(json.usage.cost) || 0);
        }
        var part = rules.transcriptFromResponse(json, piece.start);
        if (!detectedLanguage && part.language) detectedLanguage = part.language;
        Array.prototype.push.apply(words, part.words);
        Array.prototype.push.apply(segments, part.segments);
      }
      // Saved even when nothing is said, so the file reads as transcribed: asking again costs
      // nothing, and make knows the clip is silent rather than not yet heard.
      transcript = {
        model: model, language: detectedLanguage || language, source: 'speech', words: words,
        segments: segments.length ? segments : rules.segmentsFromWords(words), createdAt: new Date().toISOString()
      };
      try {
        await repoForMediaTools().updateMediaBlob(loaded.row.id, { transcript: transcript });
      } catch (errForSave) { /* the text is still returned; a later call pays again */ }
    }
    var shown = rules.transcriptText(transcript, { from: from, to: to > 0 ? to : undefined });
    var result = {
      ok: true, blob_id: loaded.row.id, name: String(loaded.row.name || ''), duration: rules.formatTime(media.duration),
      language: transcript.language || '', word_times: Array.isArray(transcript.words) && transcript.words.length > 0,
      text: shown.text
    };
    if (from > 0 || to > 0 || shown.more) result.shown = rules.formatTime(shown.shownFrom) + ' to ' + rules.formatTime(shown.shownTo);
    if (shown.more) result.more = 'The transcript goes on. Call again with from: "' + rules.formatTime(shown.shownTo) + '" to read the next part.';
    if (piecesSent) result.note = 'Transcribed with ' + transcript.model + ' and saved with the file, so reading it again costs nothing.';
    if (!transcript.words.length && !(Array.isArray(transcript.segments) && transcript.segments.length)) {
      result.note = 'No speech was found in this file.' + (piecesSent ? ' That is saved with the file, so asking again costs nothing.' : '');
    }
    if (usageTotal) result._usage = usageTotal;
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // make

  // The rows and files a plan names, and the lookup normalizePlan checks it with. A row that is
  // missing, not ready, or whose file is gone is left out, so the plan names it as not a file.
  async function planSourcesForMediaTools(planIn) {
    var rules = rulesForMediaTools();
    var repo = repoForMediaTools();
    var rows = {};
    var files = {};
    var ids = rules.recipeBlobIds(planIn);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var row = null;
      try { row = await repo.getAttachmentBlob(id, { bytes: false }); } catch (errForRow) { row = null; }
      if (!row) continue;
      if (rules.isMediaKind(row.kind)) {
        if (row.mediaState !== 'ready') continue;
        var file = await filesForMediaTools().getFile(id);
        if (!file) continue;
        files[id] = file;
      }
      rows[id] = row;
    }
    var lookup = function (blobIdForLookup) {
      var found = rows[blobIdForLookup];
      if (!found) return null;
      if (rules.isMediaKind(found.kind)) {
        var media = found.media || {};
        return {
          kind: found.kind, name: found.name, duration: Number(media.duration) || 0, hasVideo: !!media.hasVideo, hasAudio: !!media.hasAudio,
          width: media.width, height: media.height,
          hasTranscript: !!(found.transcript && Array.isArray(found.transcript.words)),
          speaks: !!(found.transcript && Array.isArray(found.transcript.words) && found.transcript.words.length),
          spokenText: rules.spokenText(found.transcript),
          transcriptSource: found.transcript ? found.transcript.source : ''
        };
      }
      return { kind: found.kind, name: found.name };
    };
    return { ids: ids, rows: rows, files: files, lookup: lookup };
  }

  async function decodeImageForMediaTools(dataUrlForImage) {
    var response = await fetch(dataUrlForImage);
    var blob = await response.blob();
    return createImageBitmap(blob);
  }

  async function makeForMediaTools(args, context, helpers, progressForMake) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var planIn = args.plan && typeof args.plan === 'object' ? args.plan : null;
    if (!planIn) return { ok: false, error: 'plan is missing. Give scenes, and optionally audio, captions and texts, as the builtin-video guide shows.' };
    var repo = repoForMediaTools();
    var images = {};
    var sources = await planSourcesForMediaTools(planIn);
    var rows = sources.rows;
    var files = sources.files;
    var checked = rules.normalizePlan(planIn, sources.lookup);
    if (checked.errors) return { ok: false, error: 'The plan was not made into a video: ' + checked.errors.join(' ') };
    var plan = checked.plan;
    try {
      for (var s = 0; s < plan.scenes.length; s++) {
        var scene = plan.scenes[s];
        if (scene.type !== 'image' || images[scene.blobId]) continue;
        var imageRow = await repo.getAttachmentBlob(scene.blobId);
        if (!imageRow || typeof imageRow.dataUrl !== 'string' || imageRow.dataUrl.indexOf('data:image/') !== 0) {
          return { ok: false, error: 'scene image blob ' + scene.blobId + ' has no picture stored.' };
        }
        images[scene.blobId] = await decodeImageForMediaTools(imageRow.dataUrl);
      }
    } catch (errForImages) {
      return { ok: false, error: 'An image in the plan could not be read: ' + errorTextForMediaTools(errForImages) };
    }
    var words = rules.captionWords(plan, function (blobIdForWords) { return rows[blobIdForWords] && rows[blobIdForWords].transcript; });
    var groups = plan.captions.source === 'none' ? [] : rules.groupCaptions(words, { maxWords: plan.captions.style.maxWords });
    if (signal && signal.aborted) return { cancelled: true };
    var name = safeNameForMediaTools(plan.title, '.mp4');
    var outputId = 0;
    var writable = null;
    try {
      outputId = await newOutputRowForMediaTools({
        name: name, kind: 'generated_video', mimeType: 'video/mp4',
        media: { duration: plan.duration, width: plan.width, height: plan.height, hasVideo: true, source: 'make' }
      });
      writable = await filesForMediaTools().createWritable(outputId);
      var started = Date.now();
      var rendered = await engineForMediaTools().renderVideo(plan, { files: files, images: images }, writable, {
        captionGroups: groups, signal: signal, onProgress: progressForMake
      });
      writable = null;
      // The plan as written is kept with the video, so it can be changed and made again later,
      // after the call that made it has left the conversation (operation "recipe").
      var recipe = rules.recipe(planIn);
      var finished = await finishOutputForMediaTools(outputId, recipe ? { source: 'make', prompt: plan.title, plan: recipe } : { source: 'make', prompt: plan.title }, rendered.poster);
      var result = {
        ok: true, blob_id: outputId, name: name, duration: rules.formatTime(finished.media.duration),
        size: plan.width + 'x' + plan.height, file_size: sizeTextForMediaTools(finished.size),
        scenes: plan.scenes.length, sound: finished.media.hasAudio ? 'yes' : 'no',
        captions: groups.length ? groups.length + (groups.length === 1 ? ' caption group' : ' caption groups') + ' drawn on the video' : 'none',
        render_seconds: Math.round((Date.now() - started) / 1000),
        recipe: recipe ? 'saved with the video' : 'not saved: the plan is too long to keep',
        note: 'The video is shown to the user in the chat with Play and Download. Look at it with operation "look" before you say it is done. '
          + 'make costs nothing: if the look shows a fault the plan can fix, make it again with the fix before you answer, without asking the user.',
        _mediaOutputs: [{ blobId: outputId, name: name }]
      };
      outputId = 0;
      return result;
    } catch (errForMake) {
      if (writable) { try { await writable.abort(); } catch (errForAbort) { /* ignore */ } }
      if (isCancelForMediaTools(errForMake, signal)) return { cancelled: true };
      return { ok: false, error: 'The video could not be made: ' + errorTextForMediaTools(errForMake) };
    } finally {
      if (outputId) await discardOutputForMediaTools(outputId);
      Object.keys(images).forEach(function (key) { try { images[key].close(); } catch (errForClose) { /* ignore */ } });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // recipe: the plan a made video was made from

  async function recipeForMediaTools(args) {
    var rules = rulesForMediaTools();
    var id = Number(args.blob_id);
    if (!Number.isFinite(id) || id <= 0 || Math.floor(id) !== id) return { ok: false, error: 'blob_id must be the number in the video\'s link or element.' };
    var row = null;
    try { row = await repoForMediaTools().getAttachmentBlob(id, { bytes: false }); } catch (errForRow) { row = null; }
    if (!row) return { ok: false, error: 'There is no file with blob_id ' + id + '.' };
    var media = row.media || {};
    if (!media.plan || typeof media.plan !== 'object') {
      return {
        ok: false,
        error: 'blob ' + id + ' (' + (row.name || row.kind) + ') has no saved plan: '
          + (media.source === 'make' ? 'it was made before plans were saved with videos, or its plan was too long to keep.' : 'only a video made with make has one.')
          + ' To change it, build a new plan from its sources; putting this file in a scene keeps everything drawn on it.'
      };
    }
    var sources = await planSourcesForMediaTools(media.plan);
    var missing = sources.ids.filter(function (sourceId) { return !sources.rows[sourceId]; });
    var result = { ok: true, blob_id: id, name: row.name, duration: rules.formatTime(Number(media.duration) || 0), plan: media.plan };
    var checked = rules.normalizePlan(media.plan, sources.lookup);
    if (checked.plan) result.timeline = rules.recipeTimeline(checked.plan);
    if (missing.length) result.missing = missing;
    if (checked.errors) result.problems = checked.errors;
    result.note = 'To change this video, change this plan and call make with it; the result is a new file and this one stays. '
      + 'Do not put this video in a scene to change part of it: its captions and texts are drawn into the picture, so new ones would show over the old.'
      + (missing.length ? ' Blobs ' + missing.join(', ') + ' are no longer stored, so a plan that uses them cannot be made.' : '');
    return result;
  }

  // ---------------------------------------------------------------------------------------------
  // Generated clips, music and voiceovers

  async function catalogEntryForMediaTools(kindForCatalog, modelForCatalog, apiKeyForCatalog, signalForCatalog) {
    var cached = catalogCacheForMediaTools[kindForCatalog];
    var list = cached && Date.now() - cached.at < CATALOG_TTL_MS_FOR_MEDIA_TOOLS ? cached.list : null;
    if (!list) {
      var path = kindForCatalog === 'video' ? '/videos/models' : '/audio/speech/models';
      var response = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + path, { headers: headersForMediaTools(apiKeyForCatalog, false), signal: signalForCatalog || undefined });
      if (!response.ok) throw new Error('The model list could not be read (HTTP ' + response.status + ').');
      var json = await response.json();
      list = Array.isArray(json && json.data) ? json.data : [];
      catalogCacheForMediaTools[kindForCatalog] = { at: Date.now(), list: list };
    }
    return list.find(function (entry) { return entry && (entry.id === modelForCatalog || entry.canonical_slug === modelForCatalog); }) || null;
  }

  function generationLogForMediaTools(helpers, requestTypeForLog, startTime, model, status, errorMessage, requestText, apiParams, responseText, usage) {
    if (!helpers || typeof helpers.log !== 'function') return;
    helpers.log({
      requestType: requestTypeForLog, startTime: startTime, model: model, status: status, errorMessage: errorMessage || '',
      requestMessages: [{ role: 'user', content: String(requestText || '').slice(0, 4000) }],
      apiParams: apiParams || null, responseContent: String(responseText || '').slice(0, 4000), usage: usage || null
    });
  }

  async function saveResponseBodyForMediaTools(blobIdForSave, responseForSave, signalForSave) {
    var writable = await filesForMediaTools().createWritable(blobIdForSave);
    try {
      if (responseForSave.body && typeof responseForSave.body.pipeTo === 'function') {
        await responseForSave.body.pipeTo(writable, { signal: signalForSave || undefined });
      } else {
        await writable.write(await responseForSave.blob());
        await writable.close();
      }
    } catch (errForSave) {
      try { await writable.abort(); } catch (errForAbort) { /* ignore */ }
      throw errForSave;
    }
  }

  async function saveBytesForMediaTools(blobIdForSave, bytesForSave) {
    var writable = await filesForMediaTools().createWritable(blobIdForSave);
    try {
      await writable.write(bytesForSave);
      await writable.close();
    } catch (errForSave) {
      try { await writable.abort(); } catch (errForAbort) { /* ignore */ }
      throw errForSave;
    }
  }

  // A picture a generated clip is made from: an image's own bytes, or a video's frame at a time.
  // Used for the frame a clip starts from (image_blob_id, image_at: a video's last frame by
  // default, so a new clip carries on from it), the frame it ends on (end_blob_id, end_at: a
  // video's first frame by default, so it leads into it) and each reference (a video's frame needs
  // its time). Always the video's own frame, never its poster, which is from a tenth of the way in.
  // Resolves to { dataUrl } ('' when no blob is given), with fromVideo { blobId, time, defaulted }
  // for a video's frame, or { error }.
  async function clipPictureForMediaTools(blobIdValue, atValue, rules, names) {
    var hasAt = atValue !== undefined && atValue !== null && atValue !== '';
    if (blobIdValue === undefined || blobIdValue === null || blobIdValue === '') {
      return hasAt ? { error: names.at + ' needs ' + names.blob + ', the video to take the frame from.' } : { dataUrl: '' };
    }
    var blobId = Number(blobIdValue);
    var row = null;
    try { row = blobId > 0 ? await repoForMediaTools().getAttachmentBlob(blobId) : null; } catch (errForRow) { row = null; }
    if (row && rules.VIDEO_KINDS[row.kind]) {
      var media = row.media || {};
      if (row.mediaState !== 'ready' || !media.hasVideo) return { error: 'blob ' + blobId + ' has no picture to ' + names.use + '.' };
      var at = rules.frameTime(media.duration, atValue, blobId, { field: names.at, fallback: names.fallback });
      if (at.error) return { error: at.error };
      var file = await filesForMediaTools().getFile(blobId);
      if (!file) return { error: 'blob ' + blobId + ' is missing from this browser\'s storage.' };
      var frame = await engineForMediaTools().frameImage(file, at.time);
      return { dataUrl: frame.dataUrl, fromVideo: { blobId: blobId, time: frame.time, defaulted: !hasAt } };
    }
    if (row && typeof row.dataUrl === 'string' && row.dataUrl.indexOf('data:image/') === 0) {
      if (hasAt) return { error: names.at + ' picks a moment of a video, and blob ' + blobId + ' is an image. Leave ' + names.at + ' out.' };
      return { dataUrl: row.dataUrl, imageBlobId: blobId };
    }
    return { error: names.blob + ' ' + blobIdValue + ' is not an image or a video in this chat.' };
  }

  var START_PICTURE_NAMES_FOR_MEDIA_TOOLS = { blob: 'image_blob_id', at: 'image_at', use: 'start from', fallback: 'last' };
  var END_PICTURE_NAMES_FOR_MEDIA_TOOLS = { blob: 'end_blob_id', at: 'end_at', use: 'end on', fallback: 'first' };

  // The pictures a generated clip is made from: { start, end, references } with each entry as
  // clipPictureForMediaTools resolves it, or { error }.
  async function clipPicturesForMediaTools(args, rules) {
    var start = await clipPictureForMediaTools(args.image_blob_id, args.image_at, rules, START_PICTURE_NAMES_FOR_MEDIA_TOOLS);
    if (start.error) return { error: start.error };
    var end = await clipPictureForMediaTools(args.end_blob_id, args.end_at, rules, END_PICTURE_NAMES_FOR_MEDIA_TOOLS);
    if (end.error) return { error: end.error };
    var listIn = args.references === undefined || args.references === null ? [] : args.references;
    if (!Array.isArray(listIn)) return { error: 'references must be a list of { blob_id, at }.' };
    if (listIn.length > rules.LIMITS.clipReferences) return { error: 'At most ' + rules.LIMITS.clipReferences + ' references.' };
    var references = [];
    for (var i = 0; i < listIn.length; i++) {
      var item = listIn[i] && typeof listIn[i] === 'object' ? listIn[i] : { blob_id: listIn[i] };
      if (item.blob_id === undefined || item.blob_id === null || item.blob_id === '') return { error: 'references[' + i + '] needs a blob_id.' };
      var picture = await clipPictureForMediaTools(item.blob_id, item.at, rules, { blob: 'references[' + i + '].blob_id', at: 'references[' + i + '].at', use: 'match', fallback: 'none' });
      if (picture.error) return { error: picture.error };
      references.push(picture);
    }
    return { start: start, end: end, references: references };
  }

  // Where a picture came from, for the result and the log.
  function pictureSourceTextForMediaTools(pictureForText, rules) {
    if (pictureForText.fromVideo) return 'blob ' + pictureForText.fromVideo.blobId + ' at ' + rules.formatTime(pictureForText.fromVideo.time);
    return 'blob ' + pictureForText.imageBlobId;
  }

  // Tells the worker whether a model's provider accepted or refused pictures of people, which
  // OpenRouter's catalog does not say, so Settings can show it. Nothing waits for the answer.
  function noteVideoModelPicturesForMediaTools(modelForNote, picturesForNote) {
    try {
      chrome.runtime.sendMessage({ action: 'mediaModelNote', model: String(modelForNote || ''), pictures: picturesForNote }, function () { void chrome.runtime.lastError; });
    } catch (errForNote) { /* ignore */ }
  }

  // Up to four models from the cached catalog that pass testForModels, cheapest first, as their
  // Settings labels, for an error that asks the user to pick another model.
  function videoModelsThatForMediaTools(testForModels, rules) {
    var cached = catalogCacheForMediaTools.video;
    var list = cached && Array.isArray(cached.list) ? cached.list : [];
    var passing = {};
    list.forEach(function (entry) { if (entry && entry.id && testForModels(entry)) passing[String(entry.id)] = true; });
    return rules.videoModelOptions(list).filter(function (option) { return passing[option.id]; }).slice(0, 4).map(function (option) { return option.label; });
  }

  async function generateClipForMediaTools(args, context, helpers) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var model = String(context.videoModel || '').trim();
    if (!model) return { ok: false, error: 'No video model is chosen. Ask the user to pick one under Settings, Models, "Video clips". Do not try again until they have.' };
    if (!context.apiKey) return { ok: false, error: 'No OpenRouter API key is set.' };
    var entry;
    try {
      entry = await catalogEntryForMediaTools('video', model, context.apiKey, signal);
    } catch (errForCatalog) {
      if (isCancelForMediaTools(errForCatalog, signal)) return { cancelled: true };
      return { ok: false, error: errorTextForMediaTools(errForCatalog) };
    }
    if (!entry) return { ok: false, error: 'The video model ' + model + ' is not in OpenRouter\'s list of video models. Ask the user to pick another one in Settings.' };
    var pictures;
    try {
      pictures = await clipPicturesForMediaTools(args, rules);
    } catch (errForPictures) {
      return { ok: false, error: 'A picture for the clip could not be read: ' + errorTextForMediaTools(errForPictures) };
    }
    if (pictures.error) return { ok: false, error: pictures.error };
    var start = pictures.start;
    var end = pictures.end;
    var firstFrameUrl = start.dataUrl;
    var request = rules.videoClipRequest(entry, {
      prompt: args.prompt, duration: args.duration, aspect_ratio: args.aspect_ratio, resolution: args.resolution,
      sound: args.sound === true, firstFrameUrl: firstFrameUrl, lastFrameUrl: end.dataUrl,
      referenceUrls: pictures.references.map(function (picture) { return picture.dataUrl; })
    });
    if (request.errors) {
      var requestError = request.errors.join(' ');
      // model_choice puts buttons under the reply that switch the model with the user's click.
      if (end.dataUrl && !rules.videoModelTakesLastFrame(entry)) {
        var lastFrameModels = videoModelsThatForMediaTools(rules.videoModelTakesLastFrame, rules);
        if (lastFrameModels.length) requestError += ' Models that can, under Settings, Models, "Video clips": ' + lastFrameModels.join('; ') + '.';
        requestError += ' Buttons under your reply let the user switch with a click. Ask them to, and make the clip once they have, or make it without end_blob_id and join it with a cut.';
        return { ok: false, error: requestError, model_choice: 'end_frame' };
      }
      return { ok: false, error: requestError };
    }
    // Billed from here on: a stop after the job is accepted cannot take the charge back.
    if (signal && signal.aborted) return { cancelled: true };
    var startTime = Date.now();
    var apiParams = { model: model, endpoint: 'videos', duration: request.body.duration, aspect_ratio: request.body.aspect_ratio, resolution: request.body.resolution || '', first_frame: !!firstFrameUrl, generate_audio: request.body.generate_audio === true };
    if (start.dataUrl) apiParams.first_frame_from = pictureSourceTextForMediaTools(start, rules);
    if (end.dataUrl) apiParams.last_frame_from = pictureSourceTextForMediaTools(end, rules);
    if (pictures.references.length) apiParams.references_from = pictures.references.map(function (picture) { return pictureSourceTextForMediaTools(picture, rules); });
    var job;
    try {
      var submit = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + '/videos', {
        method: 'POST', headers: headersForMediaTools(context.apiKey, true), body: JSON.stringify(request.body), signal: signal || undefined
      });
      var submitText = await submit.text();
      try { job = JSON.parse(submitText); } catch (errForJson) { job = null; }
      if (!submit.ok || !job || !job.polling_url) {
        var submitError = (job && job.error && (job.error.message || job.error)) || submitText.slice(0, 300) || ('HTTP ' + submit.status);
        generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'error', 'HTTP ' + submit.status + ': ' + submitError, args.prompt, apiParams, submitText, null);
        if (pictures.references.length && /reference/i.test(String(submitError))) {
          noteVideoModelPicturesForMediaTools(model, 'refused');
          return {
            ok: false,
            error: 'The clip was not started: ' + submitError + ' This model does not take references, and nothing was billed. Buttons under your reply let the user switch to a model that has taken them, or compare models in Settings. Tell them, or start the clip from a frame with image_blob_id instead.',
            model_choice: 'pictures'
          };
        }
        return { ok: false, error: 'The clip was not started: ' + submitError };
      }
    } catch (errForSubmit) {
      var stoppedAtSubmit = isCancelForMediaTools(errForSubmit, signal);
      generationLogForMediaTools(helpers, 'video-generate', startTime, model, stoppedAtSubmit ? 'cancelled' : 'error', stoppedAtSubmit ? 'Stopped by the user.' : errorTextForMediaTools(errForSubmit), args.prompt, apiParams, '', null);
      if (stoppedAtSubmit) return { cancelled: true };
      return { ok: false, error: 'The clip was not started: ' + errorTextForMediaTools(errForSubmit) };
    }
    var status = job;
    var deadline = Date.now() + CLIP_WAIT_MS_FOR_MEDIA_TOOLS;
    while (!/^(completed|failed|cancelled|expired)$/.test(String(status && status.status || ''))) {
      var keepWaiting = await waitForMediaTools(CLIP_POLL_MS_FOR_MEDIA_TOOLS, signal);
      if (!keepWaiting) {
        generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'cancelled', 'Stopped by the user while the clip was being made. The job may still be billed.', args.prompt, apiParams, JSON.stringify({ id: job.id }), null);
        return { cancelled: true, note: 'The clip job ' + job.id + ' was left running at OpenRouter and may still be billed.' };
      }
      if (Date.now() > deadline) {
        generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'error', 'The clip took longer than 9 minutes.', args.prompt, apiParams, JSON.stringify({ id: job.id }), null);
        return { ok: false, error: 'The clip took longer than 9 minutes and was given up on. It may still be billed.' };
      }
      try {
        var poll = await fetch(job.polling_url, { headers: headersForMediaTools(context.apiKey, false), signal: signal || undefined });
        if (poll.ok) status = await poll.json();
      } catch (errForPoll) {
        if (isCancelForMediaTools(errForPoll, signal)) continue;
      }
    }
    var usage = status && status.usage ? status.usage : null;
    if (status.status !== 'completed') {
      var failText = String((status && status.error && (status.error.message || status.error)) || status.status);
      generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'error', failText, args.prompt, apiParams, JSON.stringify(status).slice(0, 2000), usage);
      return { ok: false, error: 'The clip was not made: ' + failText, _usage: usage || undefined };
    }
    var url = Array.isArray(status.unsigned_urls) && status.unsigned_urls.length ? status.unsigned_urls[0] : '';
    if (!url) {
      generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'error', 'No file address in the finished job.', args.prompt, apiParams, JSON.stringify(status).slice(0, 2000), usage);
      return { ok: false, error: 'The clip was made but came back with no file.', _usage: usage || undefined };
    }
    var name = safeNameForMediaTools(String(args.prompt || '').split(/\s+/).slice(0, 6).join(' '), '.mp4');
    var outputId = 0;
    try {
      outputId = await newOutputRowForMediaTools({ name: name, kind: 'generated_video', mimeType: 'video/mp4', media: { source: 'generated', model: model, prompt: String(args.prompt || '').slice(0, 2000) } });
      var download = await fetch(url, { headers: headersForMediaTools(context.apiKey, false), signal: signal || undefined });
      if (!download.ok) throw new Error('the file could not be downloaded (HTTP ' + download.status + ')');
      await saveResponseBodyForMediaTools(outputId, download, signal);
      var finished = await finishOutputForMediaTools(outputId, { source: 'generated', model: model, prompt: String(args.prompt || '').slice(0, 2000) });
      generationLogForMediaTools(helpers, 'video-generate', startTime, model, 'success', '', args.prompt, apiParams, JSON.stringify({ id: job.id, duration: finished.media.duration, size: finished.size }), usage);
      var result = {
        ok: true, blob_id: outputId, name: name, duration: rules.formatTime(finished.media.duration),
        size: finished.media.width + 'x' + finished.media.height, sound: finished.media.hasAudio ? 'yes' : 'no', model: model,
        note: 'The clip is shown to the user in the chat. Use its blob_id in a make plan to put it in a video.',
        _mediaOutputs: [{ blobId: outputId, name: name }]
      };
      var fromVideo = start.fromVideo;
      var toVideo = end.fromVideo;
      if (fromVideo) {
        result.started_from = (fromVideo.defaulted ? 'the last frame of blob ' + fromVideo.blobId + ', at ' : 'the frame of blob ' + fromVideo.blobId + ' at ') + rules.formatTime(fromVideo.time);
      }
      if (toVideo) {
        result.ends_on = (toVideo.defaulted ? 'the first frame of blob ' + toVideo.blobId + ', at ' : 'the frame of blob ' + toVideo.blobId + ' at ') + rules.formatTime(toVideo.time);
      }
      if (fromVideo && toVideo && fromVideo.blobId === toVideo.blobId && toVideo.time > fromVideo.time) {
        result.note += ' It replaces blob ' + fromVideo.blobId + ' from ' + rules.formatTime(fromVideo.time) + ' to ' + rules.formatTime(toVideo.time) + '. In make, end blob ' + fromVideo.blobId + '\'s scene at ' + rules.formatTime(fromVideo.time) + ', put this clip next, then blob ' + fromVideo.blobId + ' again from ' + rules.formatTime(toVideo.time) + ', all with cuts.';
      } else {
        if (fromVideo) result.note += ' It carries on from that frame. In make, end blob ' + fromVideo.blobId + '\'s scene at that frame and put this clip straight after it with no transition, so the shot runs on without a jump.';
        if (toVideo) result.note += ' It ends on blob ' + toVideo.blobId + '\'s frame at ' + rules.formatTime(toVideo.time) + ', so in make blob ' + toVideo.blobId + ' from that time can follow it with a cut.';
      }
      if (pictures.references.length) {
        noteVideoModelPicturesForMediaTools(model, 'accepted');
        result.matched = pictures.references.map(function (picture) { return pictureSourceTextForMediaTools(picture, rules); });
        result.note += ' Look at it before you use it, and check that each person and thing looks like its reference.';
      }
      if (usage) result._usage = usage;
      outputId = 0;
      return result;
    } catch (errForSave) {
      var stoppedAtSave = isCancelForMediaTools(errForSave, signal);
      generationLogForMediaTools(helpers, 'video-generate', startTime, model, stoppedAtSave ? 'cancelled' : 'error', errorTextForMediaTools(errForSave), args.prompt, apiParams, '', usage);
      if (stoppedAtSave) return { cancelled: true, _usage: usage || undefined };
      return { ok: false, error: 'The clip was made but could not be saved: ' + errorTextForMediaTools(errForSave), _usage: usage || undefined };
    } finally {
      if (outputId) await discardOutputForMediaTools(outputId);
    }
  }

  // Reads an OpenRouter chat stream that carries audio (Lyria): base64 pieces in delta.audio.data.
  async function readAudioStreamForMediaTools(responseForStream) {
    var reader = responseForStream.body.getReader();
    var decoder = new TextDecoder();
    var buffered = '';
    var audioParts = [];
    var text = '';
    var usage = null;
    var model = '';
    var handleLine = function (lineForHandle) {
      var line = lineForHandle.trim();
      if (line.indexOf('data:') !== 0) return;
      var data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      var json;
      try { json = JSON.parse(data); } catch (errForJson) { return; }
      if (json.usage) usage = json.usage;
      if (json.model) model = json.model;
      var choice = json.choices && json.choices[0];
      var delta = choice && (choice.delta || choice.message);
      if (!delta) return;
      if (typeof delta.content === 'string') text += delta.content;
      if (delta.audio && typeof delta.audio.data === 'string' && delta.audio.data) audioParts.push(delta.audio.data);
    };
    for (;;) {
      var step = await reader.read();
      if (step.done) break;
      buffered += decoder.decode(step.value, { stream: true });
      var lines = buffered.split('\n');
      buffered = lines.pop();
      lines.forEach(handleLine);
    }
    if (buffered) handleLine(buffered);
    var chunks = audioParts.map(bytesFromBase64ForMediaTools);
    var total = chunks.reduce(function (sum, chunk) { return sum + chunk.length; }, 0);
    var bytes = new Uint8Array(total);
    var offset = 0;
    chunks.forEach(function (chunk) { bytes.set(chunk, offset); offset += chunk.length; });
    return { bytes: bytes, text: text, usage: usage, model: model };
  }

  async function generateMusicForMediaTools(args, context, helpers) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var model = String(context.musicModel || '').trim();
    if (!model) return { ok: false, error: 'No music model is chosen. Ask the user to pick one under Settings, Models, "Music". Do not try again until they have.' };
    if (!context.apiKey) return { ok: false, error: 'No OpenRouter API key is set.' };
    var prompt = String(args.prompt || '').trim();
    if (!prompt) return { ok: false, error: 'prompt is empty. Say what the music should sound like: genre, mood, instruments, tempo, and whether it has vocals.' };
    if (prompt.length > rules.LIMITS.promptChars) return { ok: false, error: 'prompt is longer than ' + rules.LIMITS.promptChars + ' characters.' };
    if (signal && signal.aborted) return { cancelled: true };
    var startTime = Date.now();
    var apiParams = { stream: true, model: model, modalities: ['audio', 'text'] };
    var streamed;
    try {
      var response = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + '/chat/completions', {
        method: 'POST', headers: headersForMediaTools(context.apiKey, true), signal: signal || undefined,
        body: JSON.stringify({ model: model, modalities: ['audio', 'text'], stream: true, messages: [{ role: 'user', content: prompt }] })
      });
      if (!response.ok) {
        var errorText = await response.text();
        generationLogForMediaTools(helpers, 'music-generate', startTime, model, 'error', 'HTTP ' + response.status, prompt, apiParams, errorText.slice(0, 2000), null);
        return { ok: false, error: 'The music was not made (HTTP ' + response.status + '): ' + errorText.slice(0, 300) };
      }
      streamed = await readAudioStreamForMediaTools(response);
    } catch (errForMusic) {
      var stopped = isCancelForMediaTools(errForMusic, signal);
      generationLogForMediaTools(helpers, 'music-generate', startTime, model, stopped ? 'cancelled' : 'error', stopped ? 'Stopped by the user.' : errorTextForMediaTools(errForMusic), prompt, apiParams, '', null);
      if (stopped) return { cancelled: true };
      return { ok: false, error: 'The music was not made: ' + errorTextForMediaTools(errForMusic) };
    }
    if (!streamed.bytes.length) {
      generationLogForMediaTools(helpers, 'music-generate', startTime, streamed.model || model, 'error', 'No audio in the answer.', prompt, apiParams, streamed.text, streamed.usage);
      return { ok: false, error: 'The model answered with no audio.' + (streamed.text ? ' It said: ' + streamed.text.slice(0, 300) : ''), _usage: streamed.usage || undefined };
    }
    var name = safeNameForMediaTools(prompt.split(/\s+/).slice(0, 6).join(' '), '.mp3');
    var outputId = 0;
    try {
      outputId = await newOutputRowForMediaTools({ name: name, kind: 'generated_audio', mimeType: 'audio/mpeg', media: { source: 'generated', model: model, prompt: prompt } });
      await saveBytesForMediaTools(outputId, streamed.bytes);
      var finished = await finishOutputForMediaTools(outputId, { source: 'generated', model: model, prompt: prompt });
      generationLogForMediaTools(helpers, 'music-generate', startTime, streamed.model || model, 'success', '', prompt, apiParams, (streamed.text ? streamed.text.slice(0, 1000) + '\n' : '') + '[' + sizeTextForMediaTools(streamed.bytes.length) + ' of audio]', streamed.usage);
      var result = {
        ok: true, blob_id: outputId, name: name, duration: rules.formatTime(finished.media.duration), model: model,
        note: 'The music is in the chat for the user to play. Use its blob_id in a make plan\'s audio with role "music".',
        _mediaOutputs: [{ blobId: outputId, name: name }]
      };
      if (streamed.text) result.lyrics_or_notes = streamed.text.slice(0, 2000);
      if (streamed.usage) result._usage = streamed.usage;
      outputId = 0;
      return result;
    } catch (errForSave) {
      generationLogForMediaTools(helpers, 'music-generate', startTime, model, 'error', errorTextForMediaTools(errForSave), prompt, apiParams, '', streamed.usage);
      return { ok: false, error: 'The music was made but could not be saved: ' + errorTextForMediaTools(errForSave), _usage: streamed.usage || undefined };
    } finally {
      if (outputId) await discardOutputForMediaTools(outputId);
    }
  }

  async function voiceoverForMediaTools(args, context, helpers) {
    var rules = rulesForMediaTools();
    var signal = helpers.signal;
    var model = String(context.voiceoverModel || '').trim();
    if (!model) return { ok: false, error: 'No voiceover model is chosen. Ask the user to pick one under Settings, Models, "Voiceover". Do not try again until they have.' };
    if (!context.apiKey) return { ok: false, error: 'No OpenRouter API key is set.' };
    var text = String(args.text || '').trim();
    if (!text) return { ok: false, error: 'text is empty. Give the words to speak.' };
    if (text.length > rules.LIMITS.voiceoverChars) return { ok: false, error: 'text is longer than ' + rules.LIMITS.voiceoverChars + ' characters. Split it into several voiceovers.' };
    var voice = String(args.voice || context.voiceoverVoice || '').trim();
    if (signal && signal.aborted) return { cancelled: true };
    var startTime = Date.now();
    var body = { model: model, input: text, response_format: 'mp3', timestamp_granularities: ['word'] };
    if (voice) body.voice = voice;
    var apiParams = { model: model, endpoint: 'audio/speech', voice: voice, response_format: 'mp3' };
    var bytes = null;
    var words = [];
    var usage = null;
    try {
      var response = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + '/audio/speech', {
        method: 'POST', headers: headersForMediaTools(context.apiKey, true), body: JSON.stringify(body), signal: signal || undefined
      });
      // A model that has no word times may refuse the field; it is asked once more without it.
      if (!response.ok && (response.status === 400 || response.status === 422)) {
        delete body.timestamp_granularities;
        response = await fetch(OPENROUTER_FOR_MEDIA_TOOLS + '/audio/speech', {
          method: 'POST', headers: headersForMediaTools(context.apiKey, true), body: JSON.stringify(body), signal: signal || undefined
        });
      }
      if (!response.ok) {
        var errorText = await response.text();
        generationLogForMediaTools(helpers, 'voiceover', startTime, model, 'error', 'HTTP ' + response.status, text, apiParams, errorText.slice(0, 2000), null);
        return { ok: false, error: 'The voiceover was not made (HTTP ' + response.status + '): ' + errorText.slice(0, 300) };
      }
      var contentType = String(response.headers.get('content-type') || '');
      if (/json/i.test(contentType)) {
        var json = await response.json();
        if (json && typeof json.audio === 'string') bytes = bytesFromBase64ForMediaTools(json.audio);
        usage = json && json.usage ? json.usage : null;
        (Array.isArray(json && json.words) ? json.words : []).forEach(function (word) {
          var wordText = String((word && (word.text || word.word)) || '').trim();
          if (wordText) words.push([wordText, Number(word.start) || 0, Number(word.end) || 0]);
        });
      } else {
        bytes = new Uint8Array(await response.arrayBuffer());
      }
      // The speech answer carries no cost, and OpenRouter's generation lookup has none for speech
      // either, so it is estimated from the model's price per million characters.
      if (!(usage && Number.isFinite(Number(usage.cost))) && Number.isFinite(context.voiceoverPricePerMillion)) {
        usage = Object.assign({}, usage || {}, { cost: Math.round(text.length * context.voiceoverPricePerMillion) / 1e6, cost_estimated: true });
      }
    } catch (errForSpeech) {
      var stopped = isCancelForMediaTools(errForSpeech, signal);
      generationLogForMediaTools(helpers, 'voiceover', startTime, model, stopped ? 'cancelled' : 'error', stopped ? 'Stopped by the user.' : errorTextForMediaTools(errForSpeech), text, apiParams, '', null);
      if (stopped) return { cancelled: true };
      return { ok: false, error: 'The voiceover was not made: ' + errorTextForMediaTools(errForSpeech) };
    }
    if (!bytes || !bytes.length) {
      generationLogForMediaTools(helpers, 'voiceover', startTime, model, 'error', 'No audio in the answer.', text, apiParams, '', usage);
      return { ok: false, error: 'The voiceover came back with no audio.' };
    }
    var name = safeNameForMediaTools('voiceover ' + text.split(/\s+/).slice(0, 5).join(' '), '.mp3');
    var outputId = 0;
    try {
      outputId = await newOutputRowForMediaTools({ name: name, kind: 'generated_audio', mimeType: 'audio/mpeg', media: { source: 'voiceover', model: model, prompt: text.slice(0, 2000) } });
      await saveBytesForMediaTools(outputId, bytes);
      var finished = await finishOutputForMediaTools(outputId, { source: 'voiceover', model: model, prompt: text.slice(0, 2000) });
      // Word times from the speech model itself; without them the words are spread over the
      // length by their size, which is close enough for captions of a steady voice.
      var timed = words.length > 0;
      if (!timed) {
        var parts = text.split(/\s+/).filter(Boolean);
        var totalChars = parts.reduce(function (sum, part) { return sum + part.length + 1; }, 0);
        var at = 0;
        var length = Number(finished.media.duration) || 0;
        parts.forEach(function (part) {
          var share = length * (part.length + 1) / totalChars;
          words.push([part, Math.round(at * 1000) / 1000, Math.round((at + share) * 1000) / 1000]);
          at += share;
        });
      }
      await repoForMediaTools().updateMediaBlob(outputId, {
        transcript: { model: model, language: '', source: 'tts', words: words, segments: rules.segmentsFromWords(words), createdAt: new Date().toISOString() }
      });
      generationLogForMediaTools(helpers, 'voiceover', startTime, model, 'success', '', text, apiParams, '[' + sizeTextForMediaTools(bytes.length) + ' of audio, ' + words.length + ' words' + (timed ? ' with times' : '') + (usage && usage.cost_estimated ? '; cost estimated from the price per character' : '') + ']', usage);
      var result = {
        ok: true, blob_id: outputId, name: name, duration: rules.formatTime(finished.media.duration), voice: voice, model: model,
        word_times: timed ? 'from the speech model' : 'estimated from word length',
        note: 'The voiceover is in the chat for the user to play. Use its blob_id in a make plan\'s audio with role "voice"; its words are kept for captions.',
        _mediaOutputs: [{ blobId: outputId, name: name }]
      };
      if (usage) result._usage = usage;
      outputId = 0;
      return result;
    } catch (errForSave) {
      generationLogForMediaTools(helpers, 'voiceover', startTime, model, 'error', errorTextForMediaTools(errForSave), text, apiParams, '', usage);
      return { ok: false, error: 'The voiceover was made but could not be saved: ' + errorTextForMediaTools(errForSave) };
    } finally {
      if (outputId) await discardOutputForMediaTools(outputId);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The video playing in the tab

  async function sheetFromPageFramesForMediaTools(framesForSheet, fullForSheet) {
    var rules = rulesForMediaTools();
    var decoded = [];
    try {
      for (var i = 0; i < framesForSheet.length; i++) {
        var frame = framesForSheet[i];
        if (!frame || !frame.dataUrl) { decoded.push(null); continue; }
        var response = await fetch(frame.dataUrl);
        decoded.push(await createImageBitmap(await response.blob()));
      }
      var firstDecoded = decoded.find(Boolean);
      if (!firstDecoded) return [];
      var aspect = firstDecoded.width / Math.max(1, firstDecoded.height);
      if (fullForSheet) {
        return decoded.map(function (bitmap, index) {
          if (!bitmap) return null;
          var canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          var context = canvas.getContext('2d');
          context.drawImage(bitmap, 0, 0);
          var label = rules.formatTime(framesForSheet[index].time);
          context.font = '700 22px system-ui, sans-serif';
          context.textBaseline = 'middle';
          var width = context.measureText(label).width;
          context.fillStyle = 'rgba(0,0,0,0.72)';
          context.fillRect(10, 10, width + 20, 34);
          context.fillStyle = '#ffffff';
          context.fillText(label, 20, 27);
          var dataUrl = canvas.toDataURL('image/jpeg', rules.LIMITS.frameQuality);
          canvas.width = 0;
          canvas.height = 0;
          return { dataUrl: dataUrl, times: [framesForSheet[index].time] };
        }).filter(Boolean);
      }
      var pictures = [];
      var groups = rules.groupIntoSheets(framesForSheet.map(function (frame, index) { return index; }), rules.LIMITS.framesPerSheet);
      groups.forEach(function (group) {
        var layout = rules.sheetLayout(aspect, group.length, rules.LIMITS.sheetEdge);
        var canvas = document.createElement('canvas');
        canvas.width = layout.width;
        canvas.height = layout.height;
        var context = canvas.getContext('2d');
        context.fillStyle = '#1f2937';
        context.fillRect(0, 0, canvas.width, canvas.height);
        group.forEach(function (frameIndex, cellIndex) {
          var cell = layout.cells[cellIndex];
          context.font = '600 17px system-ui, sans-serif';
          context.textBaseline = 'middle';
          context.fillStyle = '#f9fafb';
          context.fillText(rules.formatTime(framesForSheet[frameIndex].time) + (decoded[frameIndex] ? '' : '  (no frame)'), cell.labelX, cell.labelY + (cell.y - cell.labelY) / 2);
          context.fillStyle = '#000000';
          context.fillRect(cell.x, cell.y, cell.width, cell.height);
          var bitmap = decoded[frameIndex];
          if (!bitmap) return;
          var place = engineForMediaTools().place(bitmap.width, bitmap.height, cell.width, cell.height, 'contain', 0.5, 1);
          context.drawImage(bitmap, cell.x + place.x, cell.y + place.y, place.width, place.height);
        });
        pictures.push({ dataUrl: canvas.toDataURL('image/jpeg', rules.LIMITS.sheetQuality), times: group.map(function (frameIndex) { return framesForSheet[frameIndex].time; }) });
        canvas.width = 0;
        canvas.height = 0;
      });
      return pictures;
    } finally {
      decoded.forEach(function (bitmap) { if (bitmap && bitmap.close) bitmap.close(); });
    }
  }

  // page_look and page_seek ask the tab twice: once for the video's length and state, then for
  // the frames at the times worked out here, or to move the player.
  async function pageVideoForMediaTools(args, context, helpers, operationForPage) {
    var rules = rulesForMediaTools();
    if (!context || typeof context.pageVideo !== 'function') return { ok: false, error: 'The tab cannot be reached from here.' };
    var info = await context.pageVideo({ operation: 'info', index: args.video_index });
    if (helpers.signal && helpers.signal.aborted) return { cancelled: true };
    if (!info || info.ok === false) return { ok: false, error: (info && info.error) || 'The video on the page could not be reached.' };
    var duration = info.video && Number(info.video.duration);
    if (operationForPage === 'page_seek') {
      if (info.refusal) return { ok: false, error: info.refusal };
      var atList = Array.isArray(args.at) ? args.at : (args.at !== undefined && args.at !== null && args.at !== '' ? [args.at] : []);
      if (atList.length !== 1) return { ok: false, error: 'page_seek needs at with exactly one time, such as ["12:30"].' };
      var seekTime = rules.parseTime(atList[0]);
      if (!Number.isFinite(seekTime)) return { ok: false, error: 'at[0] is not a time. Use seconds (75) or minutes and seconds ("1:15").' };
      if (duration > 0 && seekTime > duration) return { ok: false, error: 'The video is only ' + rules.formatTime(duration) + ' long.' };
      var moved = await context.pageVideo({ operation: 'seek', index: args.video_index, time: seekTime });
      if (!moved || moved.ok === false) return { ok: false, error: (moved && moved.error) || 'The player did not move.' };
      return { ok: true, video: moved.video, note: 'The player is now at ' + rules.formatTime(seekTime) + '.' };
    }
    var wantsTimes = (Array.isArray(args.at) && args.at.length) || (args.from !== undefined && args.from !== null && args.from !== '');
    var times = [];
    if (wantsTimes) {
      if (info.refusal) return { ok: false, error: info.refusal };
      var pageArgs = Object.assign({}, args);
      if (pageArgs.count === undefined || pageArgs.count === null || pageArgs.count === '') pageArgs.count = 9;
      var look = rules.lookTimes(pageArgs, duration, rules.LIMITS.pageFramesMax);
      if (look.error) return { ok: false, error: look.error };
      times = look.times;
    }
    var answer = await context.pageVideo({ operation: 'frames', index: args.video_index, times: times });
    if (helpers.signal && helpers.signal.aborted) return { cancelled: true };
    if (!answer || answer.ok === false) return { ok: false, error: (answer && answer.error) || 'The video on the page could not be reached.' };
    var frames = (Array.isArray(answer.frames) ? answer.frames : []);
    if (!frames.some(function (frame) { return frame && frame.dataUrl; })) {
      return { ok: false, error: answer.note || 'No frames could be taken from the video on the page.' };
    }
    var full = frames.length <= rules.LIMITS.fullFramesMax;
    var pictures = await sheetFromPageFramesForMediaTools(frames, full);
    var shown = frames.length + ' frame' + (frames.length === 1 ? '' : 's') + ' of the video on the page'
      + (frames.length > 1 ? ' from ' + rules.formatTime(frames[0].time) + ' to ' + rules.formatTime(frames[frames.length - 1].time) : ' at ' + rules.formatTime(frames[0].time));
    var presented = await presentFramesForMediaTools(pictures, (answer.video && answer.video.title ? answer.video.title + ': ' : '') + shown, context, helpers, args);
    if (presented.cancelled) return { cancelled: true };
    if (presented.error) return { ok: false, error: presented.error };
    var result = { ok: true, video: answer.video || null, shown: shown, times: frames.map(function (frame) { return rules.formatTime(frame.time); }) };
    if (answer.note) result.note = answer.note;
    if (answer.restored) result.player = answer.restored;
    if (presented.viewImages) {
      result.pictures = presented.pictures;
      result._viewImages = presented.viewImages;
    } else {
      result.description = presented.description;
      if (presented.usage) result._usage = presented.usage;
    }
    return result;
  }

  // ---------------------------------------------------------------------------------------------

  var OPERATIONS_FOR_MEDIA_TOOLS = ['look', 'transcribe', 'page_look', 'page_seek', 'make', 'recipe', 'generate_clip', 'generate_music', 'voiceover'];

  async function runForMediaTools(argsForRun, contextForRun, helpersForRun) {
    var args = argsForRun || {};
    var context = contextForRun || {};
    var helpers = helpersForRun || {};
    if (!rulesForMediaTools() || !engineForMediaTools() || !filesForMediaTools() || !probeForMediaTools()) {
      return { ok: false, error: 'The video tools are not loaded in this browser.' };
    }
    var operation = String(args.operation || '');
    if (OPERATIONS_FOR_MEDIA_TOOLS.indexOf(operation) === -1) {
      return { ok: false, error: 'operation must be one of ' + OPERATIONS_FOR_MEDIA_TOOLS.join(', ') + '.' };
    }
    if (helpers.signal && helpers.signal.aborted) return { cancelled: true };
    try {
      if (operation === 'look') return await lookForMediaTools(args, context, helpers);
      if (operation === 'transcribe') return await transcribeForMediaTools(args, context, helpers);
      if (operation === 'page_look' || operation === 'page_seek') return await pageVideoForMediaTools(args, context, helpers, operation);
      if (operation === 'make') return await makeForMediaTools(args, context, helpers, helpers.progress);
      if (operation === 'recipe') return await recipeForMediaTools(args);
      if (operation === 'generate_clip') return await generateClipForMediaTools(args, context, helpers);
      if (operation === 'generate_music') return await generateMusicForMediaTools(args, context, helpers);
      return await voiceoverForMediaTools(args, context, helpers);
    } catch (errForRun) {
      if (isCancelForMediaTools(errForRun, helpers.signal)) return { cancelled: true };
      return { ok: false, error: 'The video tool failed: ' + errorTextForMediaTools(errForRun) };
    }
  }

  nsForMediaTools.mediaTools = {
    OPERATIONS: OPERATIONS_FOR_MEDIA_TOOLS,
    run: runForMediaTools
  };
  globalScopeForMediaTools.ABChatOffscreen = nsForMediaTools;
})();

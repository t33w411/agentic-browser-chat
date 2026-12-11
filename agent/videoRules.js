// The rules of the video tools, kept pure so tests/videoRules.test.js can require them: the
// limits, reading and writing times, which frames a look shows, checking a make_video plan and
// laying it on the output's timeline, turning transcript words into captions, and shaping the
// requests for transcription and video generation. No DOM, no chrome.*, no other namespaces.
(function () {
  const globalScopeForVideoRules = globalThis;
  const agentNsForVideoRules = globalScopeForVideoRules.ABChatAgent || {};

  const LIMITS_FOR_VIDEO_RULES = Object.freeze({
    // A file the user attaches.
    maxSourceSeconds: 30 * 60,
    maxSourceBytes: 4 * 1024 * 1024 * 1024,
    // Room left on disk after a copy, so a full disk is refused before it is filled.
    spareBytes: 200 * 1024 * 1024,
    // A video the agent makes.
    maxOutputSeconds: 180,
    maxScenes: 60,
    maxAudioItems: 12,
    maxTextItems: 30,
    outputFps: 30,
    defaultImageSeconds: 3,
    maxImageSeconds: 20,
    minSceneSeconds: 0.2,
    // A dissolve blends two scenes over this long, or a third of the shorter one, so no more than
    // two scenes are ever on screen at once. A slide and a wipe overlap the same way.
    dissolveSeconds: 0.5,
    // A text's entrance, its exit, and how fast "type" shows its letters.
    textEnterSeconds: 0.5,
    textExitSeconds: 0.2,
    typeSecondsPerChar: 0.04,
    // The plan a made video is saved with, so it can be changed later. Over this it is not saved.
    recipeChars: 100000,
    // The frame a generated clip starts from, when it starts from a video: long edge and quality.
    startFrameEdge: 1920,
    startFrameQuality: 0.92,
    // A look: frames per contact sheet and sheets per call. Four or fewer frames named with `at`
    // come one picture each, larger.
    framesPerSheet: 9,
    sheetsPerLook: 4,
    fullFramesMax: 4,
    // Long edges in pixels: a frame shown on its own, and a contact sheet.
    frameEdge: 1280,
    sheetEdge: 1500,
    sheetQuality: 0.8,
    frameQuality: 0.85,
    // Speech-to-text: OpenRouter's transcription calls time out after 60 seconds upstream and take
    // 25 MB, so a long file goes in pieces of about this length, cut where it is quiet.
    transcribeChunkSeconds: 300,
    transcribeSearchSeconds: 4,
    // What one tool result carries of a transcript. The rest is read by range.
    transcriptChars: 12000,
    // A look at the video playing in a tab seeks the player once per frame.
    pageFramesMax: 12,
    // Billed generation per message the user sends.
    clipsPerMessage: 4,
    musicPerMessage: 4,
    voiceoversPerMessage: 8,
    voiceoverChars: 4000,
    promptChars: 2000,
    // Pictures a generated clip is made to match (generate_clip's references).
    clipReferences: 3
  });

  const SHAPES_FOR_VIDEO_RULES = Object.freeze({
    '9:16': [1080, 1920],
    '16:9': [1920, 1080],
    '1:1': [1080, 1080],
    '4:5': [1080, 1350]
  });

  const VIDEO_KINDS_FOR_VIDEO_RULES = { video: true, generated_video: true };
  const AUDIO_KINDS_FOR_VIDEO_RULES = { audio: true, generated_audio: true };
  const IMAGE_KINDS_FOR_VIDEO_RULES = { image: true, generated_image: true, screenshot: true };

  function isMediaKindForVideoRules(kindForCheck) {
    return !!(VIDEO_KINDS_FOR_VIDEO_RULES[kindForCheck] || AUDIO_KINDS_FOR_VIDEO_RULES[kindForCheck]);
  }

  // Seconds from 75, "75", "75.5", "1:15", "01:02:03" or "1:15.5". NaN for anything else.
  function parseTimeForVideoRules(valueForParse) {
    if (typeof valueForParse === 'number') return Number.isFinite(valueForParse) && valueForParse >= 0 ? valueForParse : NaN;
    const text = String(valueForParse == null ? '' : valueForParse).trim();
    if (!text) return NaN;
    if (/^\d+(\.\d+)?$/.test(text)) return Number(text);
    const match = /^(\d+):([0-5]?\d)(?::([0-5]?\d))?(\.\d+)?$/.exec(text);
    if (!match) return NaN;
    const fraction = match[4] ? Number(match[4]) : 0;
    if (match[3] !== undefined) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + fraction;
    return Number(match[1]) * 60 + Number(match[2]) + fraction;
  }

  // "0:07", "1:05.5", "1:02:03". Tenths only when the time has them.
  function formatTimeForVideoRules(secondsForFormat) {
    const seconds = Math.max(0, Number(secondsForFormat) || 0);
    const tenths = Math.round(seconds * 10);
    const whole = Math.floor(tenths / 10);
    const fraction = tenths % 10;
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const ss = (s < 10 ? '0' : '') + s + (fraction ? '.' + fraction : '');
    if (h) return h + ':' + (m < 10 ? '0' : '') + m + ':' + ss;
    return m + ':' + ss;
  }

  // A file size as the chat's media card writes it ("137.2 KB", "835.6 KB", "12.4 MB"), so the
  // attach window, the player and the card agree, with GB for a large attachment.
  function sizeTextForVideoRules(bytesForSize) {
    const bytes = Math.max(0, Number(bytesForSize) || 0);
    if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
    if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return Math.round(bytes) + ' B';
  }

  function clampForVideoRules(valueForClamp, lowForClamp, highForClamp) {
    return Math.min(highForClamp, Math.max(lowForClamp, valueForClamp));
  }

  function roundTimeForVideoRules(valueForRound) {
    return Math.round(Number(valueForRound) * 1000) / 1000;
  }

  // Which moments a look shows. args: { at?: [times], from?, to?, count? }, duration in seconds,
  // capacity the most frames one look may show (36 for a stored file; a video playing in a tab
  // seeks for each frame, so it takes fewer). Returns { times, full } (full: one larger picture
  // each) or { error }.
  function lookTimesForVideoRules(argsForLook, durationForLook, capacityForLook) {
    const args = argsForLook || {};
    const duration = Number(durationForLook) || 0;
    if (!(duration > 0)) return { error: 'This file has no length to look at.' };
    const last = Math.max(0, duration - 0.05);
    const capacity = Number(capacityForLook) > 0
      ? Math.floor(Number(capacityForLook))
      : LIMITS_FOR_VIDEO_RULES.framesPerSheet * LIMITS_FOR_VIDEO_RULES.sheetsPerLook;
    if (Array.isArray(args.at) && args.at.length) {
      const parsed = [];
      for (let i = 0; i < args.at.length; i++) {
        const t = parseTimeForVideoRules(args.at[i]);
        if (!Number.isFinite(t)) return { error: 'at[' + i + '] is not a time. Use seconds (75) or minutes and seconds ("1:15").' };
        if (t > duration + 0.5) return { error: 'at[' + i + '] (' + formatTimeForVideoRules(t) + ') is past the end (' + formatTimeForVideoRules(duration) + ').' };
        parsed.push(roundTimeForVideoRules(clampForVideoRules(t, 0, last)));
      }
      const unique = Array.from(new Set(parsed)).sort(function (a, b) { return a - b; });
      if (unique.length > capacity) return { error: 'At most ' + capacity + ' moments can be shown in one look.' };
      return { times: unique, full: unique.length <= LIMITS_FOR_VIDEO_RULES.fullFramesMax };
    }
    const hasFrom = args.from !== undefined && args.from !== null && args.from !== '';
    const hasTo = args.to !== undefined && args.to !== null && args.to !== '';
    const from = hasFrom ? parseTimeForVideoRules(args.from) : 0;
    const to = hasTo ? parseTimeForVideoRules(args.to) : duration;
    if (!Number.isFinite(from)) return { error: 'from is not a time. Use seconds (75) or minutes and seconds ("1:15").' };
    if (!Number.isFinite(to)) return { error: 'to is not a time. Use seconds (75) or minutes and seconds ("1:15").' };
    if (from >= duration) return { error: 'from (' + formatTimeForVideoRules(from) + ') is past the end (' + formatTimeForVideoRules(duration) + ').' };
    const end = Math.min(to, duration);
    if (end <= from) return { error: 'to must be after from.' };
    let count = args.count === undefined || args.count === null || args.count === '' ? capacity : Math.floor(Number(args.count));
    if (!Number.isFinite(count) || count < 1) return { error: 'count must be a whole number from 1 to ' + capacity + '.' };
    count = Math.min(count, capacity);
    // No closer than a tenth of a second apart: a short range gives fewer frames, not repeats.
    count = Math.max(1, Math.min(count, Math.floor((end - from) / 0.1) || 1));
    const step = (end - from) / count;
    const times = [];
    for (let i = 0; i < count; i++) times.push(roundTimeForVideoRules(clampForVideoRules(from + step * (i + 0.5), 0, last)));
    return { times: times, full: false };
  }

  function groupIntoSheetsForVideoRules(timesForSheets, perSheetForSheets) {
    const perSheet = Math.max(1, Number(perSheetForSheets) || LIMITS_FOR_VIDEO_RULES.framesPerSheet);
    const sheets = [];
    for (let i = 0; i < timesForSheets.length; i += perSheet) sheets.push(timesForSheets.slice(i, i + perSheet));
    return sheets;
  }

  // Where each frame goes on a contact sheet: one, two or three across, with a time label above
  // each. aspect is the frame's width over its height. Returns { width, height, cells: [{ x, y,
  // width, height, labelX, labelY }] }.
  function sheetLayoutForVideoRules(aspectForLayout, countForLayout, maxEdgeForLayout) {
    const aspect = Number(aspectForLayout) > 0 ? Number(aspectForLayout) : 16 / 9;
    const count = Math.max(1, Math.floor(Number(countForLayout) || 1));
    const maxEdge = Number(maxEdgeForLayout) > 0 ? Number(maxEdgeForLayout) : LIMITS_FOR_VIDEO_RULES.sheetEdge;
    const cols = count === 1 ? 1 : (count <= 4 ? 2 : 3);
    const rows = Math.ceil(count / cols);
    const margin = 14;
    const gap = 12;
    const label = 28;
    const widthLimited = (maxEdge - margin * 2 - gap * (cols - 1)) / cols;
    const heightLimited = ((maxEdge - margin * 2 - gap * (rows - 1)) / rows - label) * aspect;
    const cellWidth = Math.max(40, Math.floor(Math.min(widthLimited, heightLimited)));
    const cellHeight = Math.max(24, Math.floor(cellWidth / aspect));
    const cells = [];
    for (let i = 0; i < count; i++) {
      const x = margin + (i % cols) * (cellWidth + gap);
      const y = margin + Math.floor(i / cols) * (label + cellHeight + gap);
      cells.push({ labelX: x, labelY: y, x: x, y: y + label, width: cellWidth, height: cellHeight });
    }
    return {
      width: margin * 2 + cols * cellWidth + gap * (cols - 1),
      height: margin * 2 + rows * (label + cellHeight) + gap * (rows - 1),
      cells: cells
    };
  }

  // How many pictures a look sends: one per frame when full, one per sheet otherwise.
  function lookPictureCountForVideoRules(lookForCount) {
    if (!lookForCount || !Array.isArray(lookForCount.times)) return 0;
    return lookForCount.full ? lookForCount.times.length : groupIntoSheetsForVideoRules(lookForCount.times).length;
  }

  // ---------------------------------------------------------------------------------------------
  // make_video plans

  const FITS_FOR_VIDEO_RULES = { cover: true, blur: true, contain: true };
  const MOTIONS_FOR_VIDEO_RULES = { none: true, zoom_in: true, zoom_out: true, pan: true };
  const CAPTION_POSITIONS_FOR_VIDEO_RULES = { lower: 0.74, middle: 0.5, upper: 0.2 };
  const TEXT_POSITIONS_FOR_VIDEO_RULES = { top: 0.12, center: 0.5, bottom: 0.88 };
  const SIZES_FOR_VIDEO_RULES = { small: 0.8, medium: 1, large: 1.25 };
  // Texts also come extra large, for a title card.
  const TEXT_SIZES_FOR_VIDEO_RULES = { small: 0.8, medium: 1, large: 1.25, xlarge: 1.8 };
  const TEXT_STYLES_FOR_VIDEO_RULES = { plain: true, banner: true };
  const TEXT_ANIMATIONS_FOR_VIDEO_RULES = { fade: true, rise: true, pop: true, slide: true, type: true, none: true };
  // A cut and a fade place a scene after the one before it; the others overlap the two.
  const TRANSITIONS_FOR_VIDEO_RULES = { cut: true, fade: true, dissolve: true, slide: true, wipe: true };
  const OVERLAP_TRANSITIONS_FOR_VIDEO_RULES = { dissolve: true, slide: true, wipe: true };
  const DEFAULT_CAPTION_STYLE_FOR_VIDEO_RULES = Object.freeze({
    position: 'lower', size: 'medium', color: '#FFFFFF', highlightColor: '#FFD60A', outlineColor: '#000000',
    uppercase: false, maxWords: 4
  });

  const NAMED_COLORS_FOR_VIDEO_RULES = Object.freeze({
    white: '#FFFFFF', black: '#000000', yellow: '#FFD60A', red: '#FF3B30', green: '#34C759', blue: '#0A84FF', orange: '#FF9F0A',
    pink: '#FF2D55', purple: '#BF5AF2', cyan: '#64D2FF', navy: '#0B1F3A', gray: '#8E8E93', grey: '#8E8E93'
  });

  function colorForVideoRules(valueForColor, fallbackForColor) {
    const text = String(valueForColor || '').trim();
    if (/^#[0-9a-fA-F]{6}$/.test(text)) return text.toUpperCase();
    if (/^#[0-9a-fA-F]{3}$/.test(text)) return ('#' + text[1] + text[1] + text[2] + text[2] + text[3] + text[3]).toUpperCase();
    return NAMED_COLORS_FOR_VIDEO_RULES[text.toLowerCase()] || fallbackForColor;
  }

  function optionalTimeForVideoRules(valueForTime) {
    if (valueForTime === undefined || valueForTime === null || valueForTime === '') return null;
    return parseTimeForVideoRules(valueForTime);
  }

  function volumeForVideoRules(valueForVolume, fallbackForVolume) {
    if (valueForVolume === undefined || valueForVolume === null || valueForVolume === '') return fallbackForVolume;
    const volume = Number(valueForVolume);
    return Number.isFinite(volume) ? clampForVideoRules(volume, 0, 2) : NaN;
  }

  // Where a scene starts on the output's timeline. A dissolve, slide or wipe starts it before the
  // scene ahead of it ends, by at most a third of either, and the two share the screen over that
  // time; the first scene has nothing to come from, so any of them there fades in from black.
  function placeSceneForVideoRules(scenesSoFar, transitionForPlace, durationForPlace, cursorForPlace) {
    const previous = scenesSoFar.length ? scenesSoFar[scenesSoFar.length - 1] : null;
    if (!OVERLAP_TRANSITIONS_FOR_VIDEO_RULES[transitionForPlace]) return { transition: transitionForPlace, overlap: 0, outStart: roundTimeForVideoRules(cursorForPlace) };
    if (!previous) return { transition: 'fade', overlap: 0, outStart: roundTimeForVideoRules(cursorForPlace) };
    const overlap = roundTimeForVideoRules(Math.min(LIMITS_FOR_VIDEO_RULES.dissolveSeconds, previous.duration / 3, durationForPlace / 3));
    return { transition: transitionForPlace, overlap: overlap, outStart: roundTimeForVideoRules(cursorForPlace - overlap) };
  }

  function easeOutForVideoRules(progressForEase) {
    const p = clampForVideoRules(progressForEase, 0, 1);
    return 1 - Math.pow(1 - p, 3);
  }

  // How two overlapping scenes share a frame, at progress p (0 to 1) through the overlap: the
  // incoming scene's opacity, where each scene's left edge sits as a share of the width, and how
  // much of the width the incoming scene has wiped over.
  function transitionMixForVideoRules(transitionForMix, progressForMix) {
    const p = clampForVideoRules(progressForMix, 0, 1);
    const eased = p * p * (3 - 2 * p);
    if (transitionForMix === 'slide') return { alpha: 1, baseX: -eased, incomingX: 1 - eased, wipe: 1 };
    if (transitionForMix === 'wipe') return { alpha: 1, baseX: 0, incomingX: 0, wipe: eased };
    return { alpha: p, baseX: 0, incomingX: 0, wipe: 1 };
  }

  // How a text looks at output time t: its opacity, its offset (dx as a share of the width, dy as a
  // share of its font size), its scale, and how many of its letters show (-1 for all). "fade" keeps
  // the 0.2-second fade texts always had.
  function textMotionForVideoRules(itemForMotion, timeForMotion) {
    const item = itemForMotion;
    const t = Number(timeForMotion);
    const length = Math.max(0.001, item.end - item.start);
    const since = t - item.start;
    const left = item.end - t;
    const motion = { alpha: 1, dx: 0, dy: 0, scale: 1, chars: -1 };
    if (since < 0 || left <= 0) { motion.alpha = 0; return motion; }
    const animate = item.animate || 'fade';
    if (animate === 'none') return motion;
    const exitSeconds = Math.min(LIMITS_FOR_VIDEO_RULES.textExitSeconds, length / 4);
    const out = clampForVideoRules(left / exitSeconds, 0, 1);
    if (animate === 'fade') {
      motion.alpha = Math.max(0, Math.min(1, since / 0.2, left / 0.2));
      return motion;
    }
    const enterSeconds = Math.min(LIMITS_FOR_VIDEO_RULES.textEnterSeconds, length / 3);
    const p = clampForVideoRules(since / enterSeconds, 0, 1);
    const eased = easeOutForVideoRules(p);
    if (animate === 'type') {
      const letters = String(item.text || '').length + (item.subtitle ? String(item.subtitle).length : 0);
      const typeSeconds = Math.min(letters * LIMITS_FOR_VIDEO_RULES.typeSecondsPerChar, 1.5, length * 0.6);
      motion.chars = typeSeconds > 0 && since < typeSeconds ? Math.ceil(letters * since / typeSeconds) : -1;
      motion.alpha = out;
      return motion;
    }
    motion.alpha = Math.min(animate === 'pop' ? clampForVideoRules(p * 2, 0, 1) : eased, out);
    if (animate === 'rise') motion.dy = (1 - eased) * 0.9;
    if (animate === 'slide') motion.dx = (eased - 1) * 0.35;
    if (animate === 'pop') {
      // Back-out easing: a little past full size, then settles.
      const back = 1.70158;
      const q = p - 1;
      motion.scale = 0.6 + 0.4 * (1 + (back + 1) * q * q * q + back * q * q);
    }
    return motion;
  }

  // Checks a make_video call and lays it on the output's timeline. lookup(blobId) returns what is
  // known of a file: { kind, name, duration, hasVideo, hasAudio, width, height, hasTranscript
  // (transcribed, even if nothing was said), speaks (its transcript has words), spokenText (those
  // words, as plainWords gives them),
  // transcriptSource } or null when there is no such file in this chat. Returns { plan } or
  // { errors: [...] }, every error a sentence the model can act on.
  function normalizePlanForVideoRules(argsForPlan, lookupForPlan) {
    const args = argsForPlan || {};
    const lookup = typeof lookupForPlan === 'function' ? lookupForPlan : function () { return null; };
    const errors = [];
    const shape = args.shape === undefined || args.shape === null || args.shape === '' ? '9:16' : String(args.shape);
    if (!SHAPES_FOR_VIDEO_RULES[shape]) errors.push('shape must be one of ' + Object.keys(SHAPES_FOR_VIDEO_RULES).join(', ') + '.');
    const size = SHAPES_FOR_VIDEO_RULES[shape] || SHAPES_FOR_VIDEO_RULES['9:16'];
    const title = String(args.title || '').trim().slice(0, 120) || 'video';

    const scenesIn = Array.isArray(args.scenes) ? args.scenes : [];
    if (!scenesIn.length) errors.push('scenes is empty. Give at least one clip or image.');
    if (scenesIn.length > LIMITS_FOR_VIDEO_RULES.maxScenes) errors.push('At most ' + LIMITS_FOR_VIDEO_RULES.maxScenes + ' scenes.');

    const scenes = [];
    let cursor = 0;
    let hasSpeech = false;
    scenesIn.slice(0, LIMITS_FOR_VIDEO_RULES.maxScenes).forEach(function (sceneIn, index) {
      const label = 'scenes[' + index + ']';
      const scene = sceneIn || {};
      const transitionName = scene.transition === undefined || scene.transition === null || scene.transition === '' ? 'cut' : String(scene.transition);
      if (!TRANSITIONS_FOR_VIDEO_RULES[transitionName]) { errors.push(label + ': transition must be cut, fade, dissolve, slide or wipe.'); return; }
      const hasBlob = !(scene.blob_id === undefined || scene.blob_id === null || scene.blob_id === '');
      if (!hasBlob) {
        // A plain background, for a title card or a pause between parts.
        if (scene.color === undefined || scene.color === null || scene.color === '') { errors.push(label + ': give a blob_id, or a color for a plain background.'); return; }
        const color = colorForVideoRules(scene.color, '');
        const color2 = scene.color2 === undefined || scene.color2 === null || scene.color2 === '' ? '' : colorForVideoRules(scene.color2, null);
        if (!color || color2 === null) { errors.push(label + ': color and color2 must be #RRGGBB or a colour name (' + Object.keys(NAMED_COLORS_FOR_VIDEO_RULES).join(', ') + ').'); return; }
        const colorSeconds = scene.duration === undefined || scene.duration === null || scene.duration === '' ? LIMITS_FOR_VIDEO_RULES.defaultImageSeconds : parseTimeForVideoRules(scene.duration);
        if (!Number.isFinite(colorSeconds) || colorSeconds < LIMITS_FOR_VIDEO_RULES.minSceneSeconds || colorSeconds > LIMITS_FOR_VIDEO_RULES.maxImageSeconds) {
          errors.push(label + ': duration for a color scene must be from ' + LIMITS_FOR_VIDEO_RULES.minSceneSeconds + ' to ' + LIMITS_FOR_VIDEO_RULES.maxImageSeconds + ' seconds.');
          return;
        }
        const placedColor = placeSceneForVideoRules(scenes, transitionName, colorSeconds, cursor);
        scenes.push({
          type: 'color', color: color, color2: color2, duration: roundTimeForVideoRules(colorSeconds),
          transition: placedColor.transition, overlap: placedColor.overlap, outStart: placedColor.outStart
        });
        cursor = placedColor.outStart + colorSeconds;
        return;
      }
      const blobId = Number(scene.blob_id);
      const info = Number.isFinite(blobId) && blobId > 0 ? lookup(blobId) : null;
      if (!info) { errors.push(label + ': blob_id ' + scene.blob_id + ' is not a file in this chat.'); return; }
      const fit = scene.fit === undefined || scene.fit === null || scene.fit === '' ? (IMAGE_KINDS_FOR_VIDEO_RULES[info.kind] ? 'cover' : 'blur') : String(scene.fit);
      if (!FITS_FOR_VIDEO_RULES[fit]) { errors.push(label + ': fit must be cover, blur or contain.'); return; }
      const focusIn = scene.focus === undefined || scene.focus === null || scene.focus === '' ? 0.5 : Number(scene.focus);
      if (!Number.isFinite(focusIn)) { errors.push(label + ': focus must be a number from 0 (left) to 1 (right).'); return; }
      const focus = clampForVideoRules(focusIn, 0, 1);
      const transitionIn = transitionName;
      if (VIDEO_KINDS_FOR_VIDEO_RULES[info.kind]) {
        if (!info.hasVideo) { errors.push(label + ': blob ' + blobId + ' has no picture. Put sound in audio instead.'); return; }
        const from = optionalTimeForVideoRules(scene.from);
        const to = optionalTimeForVideoRules(scene.to);
        if (from !== null && !Number.isFinite(from)) { errors.push(label + ': from is not a time.'); return; }
        if (to !== null && !Number.isFinite(to)) { errors.push(label + ': to is not a time.'); return; }
        const start = from === null ? 0 : from;
        const end = to === null ? info.duration : Math.min(to, info.duration);
        if (start >= info.duration) { errors.push(label + ': from (' + formatTimeForVideoRules(start) + ') is past the end of blob ' + blobId + ' (' + formatTimeForVideoRules(info.duration) + ').'); return; }
        if (end - start < LIMITS_FOR_VIDEO_RULES.minSceneSeconds) { errors.push(label + ': to must be after from.'); return; }
        const volume = volumeForVideoRules(scene.volume, 1);
        if (!Number.isFinite(volume)) { errors.push(label + ': volume must be a number from 0 to 2.'); return; }
        if (info.hasAudio && volume > 0) hasSpeech = true;
        const placedClip = placeSceneForVideoRules(scenes, transitionIn, end - start, cursor);
        scenes.push({
          type: 'clip', blobId: blobId, from: roundTimeForVideoRules(start), to: roundTimeForVideoRules(end),
          duration: roundTimeForVideoRules(end - start), fit: fit, focus: focus, volume: volume,
          hasAudio: !!info.hasAudio, transition: placedClip.transition, overlap: placedClip.overlap, outStart: placedClip.outStart
        });
        cursor = placedClip.outStart + (end - start);
        return;
      }
      if (IMAGE_KINDS_FOR_VIDEO_RULES[info.kind]) {
        const durationIn = scene.duration === undefined || scene.duration === null || scene.duration === '' ? LIMITS_FOR_VIDEO_RULES.defaultImageSeconds : parseTimeForVideoRules(scene.duration);
        if (!Number.isFinite(durationIn) || durationIn < LIMITS_FOR_VIDEO_RULES.minSceneSeconds || durationIn > LIMITS_FOR_VIDEO_RULES.maxImageSeconds) {
          errors.push(label + ': duration for an image must be from ' + LIMITS_FOR_VIDEO_RULES.minSceneSeconds + ' to ' + LIMITS_FOR_VIDEO_RULES.maxImageSeconds + ' seconds.');
          return;
        }
        const motion = scene.motion === undefined || scene.motion === null || scene.motion === '' ? 'zoom_in' : String(scene.motion);
        if (!MOTIONS_FOR_VIDEO_RULES[motion]) { errors.push(label + ': motion must be none, zoom_in, zoom_out or pan.'); return; }
        const placedImage = placeSceneForVideoRules(scenes, transitionIn, durationIn, cursor);
        scenes.push({
          type: 'image', blobId: blobId, duration: roundTimeForVideoRules(durationIn), fit: fit, focus: focus,
          motion: motion, transition: placedImage.transition, overlap: placedImage.overlap, outStart: placedImage.outStart
        });
        cursor = placedImage.outStart + durationIn;
        return;
      }
      errors.push(label + ': blob ' + blobId + ' is ' + (AUDIO_KINDS_FOR_VIDEO_RULES[info.kind] ? 'sound only. Put it in audio instead.' : 'not a video or an image.'));
    });

    const total = roundTimeForVideoRules(cursor);
    if (total > LIMITS_FOR_VIDEO_RULES.maxOutputSeconds + 0.001) {
      errors.push('The scenes add up to ' + formatTimeForVideoRules(total) + '. A video can be at most ' + formatTimeForVideoRules(LIMITS_FOR_VIDEO_RULES.maxOutputSeconds) + '.');
    }

    const audioIn = Array.isArray(args.audio) ? args.audio : [];
    if (audioIn.length > LIMITS_FOR_VIDEO_RULES.maxAudioItems) errors.push('At most ' + LIMITS_FOR_VIDEO_RULES.maxAudioItems + ' audio items.');
    const audio = [];
    audioIn.slice(0, LIMITS_FOR_VIDEO_RULES.maxAudioItems).forEach(function (itemIn, index) {
      const label = 'audio[' + index + ']';
      const item = itemIn || {};
      const blobId = Number(item.blob_id);
      const info = Number.isFinite(blobId) && blobId > 0 ? lookup(blobId) : null;
      if (!info) { errors.push(label + ': blob_id ' + item.blob_id + ' is not a file in this chat.'); return; }
      if (!info.hasAudio) { errors.push(label + ': blob ' + blobId + ' has no sound.'); return; }
      const start = optionalTimeForVideoRules(item.start);
      const from = optionalTimeForVideoRules(item.from);
      const to = optionalTimeForVideoRules(item.to);
      if ((start !== null && !Number.isFinite(start)) || (from !== null && !Number.isFinite(from)) || (to !== null && !Number.isFinite(to))) {
        errors.push(label + ': start, from and to must be times.');
        return;
      }
      const outStart = start === null ? 0 : start;
      const srcFrom = from === null ? 0 : from;
      const srcTo = to === null ? info.duration : Math.min(to, info.duration);
      if (srcFrom >= info.duration) { errors.push(label + ': from is past the end of blob ' + blobId + '.'); return; }
      if (srcTo - srcFrom < LIMITS_FOR_VIDEO_RULES.minSceneSeconds) { errors.push(label + ': to must be after from.'); return; }
      if (total > 0 && outStart >= total) { errors.push(label + ': start (' + formatTimeForVideoRules(outStart) + ') is after the video ends (' + formatTimeForVideoRules(total) + ').'); return; }
      const role = item.role === 'voice' || item.role === 'music' ? item.role : (info.transcriptSource === 'tts' ? 'voice' : 'music');
      if (role === 'voice') hasSpeech = true;
      audio.push({
        blobId: blobId, role: role, outStart: roundTimeForVideoRules(outStart), from: roundTimeForVideoRules(srcFrom), to: roundTimeForVideoRules(srcTo),
        loop: role === 'music' && item.loop === true, volumeIn: item.volume, fadeOut: role === 'music'
      });
    });
    // Music sits under speech: quiet when anyone talks, louder when nothing else is heard.
    audio.forEach(function (item, index) {
      const fallback = item.role === 'voice' ? 1 : (hasSpeech ? 0.2 : 0.8);
      const volume = volumeForVideoRules(item.volumeIn, fallback);
      if (!Number.isFinite(volume)) errors.push('audio[' + index + ']: volume must be a number from 0 to 2.');
      item.volume = Number.isFinite(volume) ? volume : fallback;
      delete item.volumeIn;
    });

    const captionsIn = args.captions && typeof args.captions === 'object' ? args.captions : {};
    const captionSource = captionsIn.source === undefined || captionsIn.source === null || captionsIn.source === ''
      ? (hasSpeech ? 'speech' : 'none')
      : String(captionsIn.source);
    if (captionSource !== 'speech' && captionSource !== 'text' && captionSource !== 'none') errors.push('captions.source must be speech, text or none.');
    const style = Object.assign({}, DEFAULT_CAPTION_STYLE_FOR_VIDEO_RULES);
    if (captionsIn.position !== undefined) {
      if (!CAPTION_POSITIONS_FOR_VIDEO_RULES[captionsIn.position]) errors.push('captions.position must be lower, middle or upper.');
      else style.position = captionsIn.position;
    }
    if (captionsIn.size !== undefined) {
      if (!SIZES_FOR_VIDEO_RULES[captionsIn.size]) errors.push('captions.size must be small, medium or large.');
      else style.size = captionsIn.size;
    }
    style.color = colorForVideoRules(captionsIn.color, style.color);
    style.highlightColor = colorForVideoRules(captionsIn.highlight_color, style.highlightColor);
    style.uppercase = captionsIn.uppercase === true;
    if (captionsIn.max_words !== undefined) {
      const maxWords = Math.floor(Number(captionsIn.max_words));
      if (!Number.isFinite(maxWords) || maxWords < 1 || maxWords > 8) errors.push('captions.max_words must be from 1 to 8.');
      else style.maxWords = maxWords;
    }
    // reworded: text lines over speech in other words than those spoken, such as a translation or
    // a shorter version, when the user asked for them. They show without the moving highlight.
    const reworded = captionsIn.reworded === true;
    if (reworded && captionSource !== 'text') errors.push('captions.reworded goes with captions.source "text", for lines in other words than those spoken.');
    const lines = [];
    if (captionSource === 'text') {
      const linesIn = Array.isArray(captionsIn.lines) ? captionsIn.lines : [];
      if (!linesIn.length) errors.push('captions.lines is empty. With source "text", give the lines and their times.');
      linesIn.slice(0, 400).forEach(function (lineIn, index) {
        const line = lineIn || {};
        const text = String(line.text || '').trim();
        const start = parseTimeForVideoRules(line.start);
        const end = parseTimeForVideoRules(line.end);
        if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
          errors.push('captions.lines[' + index + '] needs text, and a start before its end.');
          return;
        }
        lines.push({ text: text.slice(0, 300), start: roundTimeForVideoRules(start), end: roundTimeForVideoRules(end) });
      });
    }
    // Captions in a video that speaks always follow the speech. Text lines are spread evenly over
    // their times, so over speech they show words before or after they are said; a plan that asks
    // for them over a clip or voice that speaks is refused, and a clip with sound must be
    // transcribed first to know whether it does.
    if (captionSource === 'speech' || captionSource === 'text') {
      const speaking = [];
      const speakingFiles = [];
      scenes.forEach(function (scene, index) {
        if (scene.type !== 'clip' || !scene.hasAudio || !(scene.volume > 0)) return;
        const info = lookup(scene.blobId);
        if (!info) return;
        if (!info.hasTranscript) {
          errors.push('scenes[' + index + ']: blob ' + scene.blobId + ' has sound but no transcript yet, and captions follow what a clip says. Call video with operation "transcribe" on it first, or set its volume to 0, or set captions.source to "none".');
        } else if (info.speaks) {
          speaking.push('scenes[' + index + '] (blob ' + scene.blobId + ')');
          speakingFiles.push({ label: 'scenes[' + index + '] (blob ' + scene.blobId + ')', text: String(info.spokenText || '') });
        }
      });
      audio.forEach(function (item, index) {
        if (item.role !== 'voice') return;
        const info = lookup(item.blobId);
        if (info && !info.hasTranscript) {
          errors.push('audio[' + index + ']: blob ' + item.blobId + ' is a voice with no transcript yet. Call video with operation "transcribe" on it first, or set captions.source to "none".');
        }
        speaking.push('audio[' + index + '] (blob ' + item.blobId + ')');
        speakingFiles.push({ label: 'audio[' + index + '] (blob ' + item.blobId + ')', text: String((info && info.spokenText) || '') });
      });
      if (captionSource === 'text' && reworded) {
        speakingFiles.forEach(function (spoken) {
          lines.forEach(function (line, lineIndex) {
            const said = plainWordsForVideoRules(line.text);
            if (said && (' ' + spoken.text + ' ').indexOf(' ' + said + ' ') !== -1) {
              errors.push('captions.lines[' + lineIndex + '] ("' + line.text.slice(0, 60) + '") is what ' + spoken.label + ' says, word for word. reworded is for other words, such as a translation. Captions of what is said come from the speech: set captions.source to "speech".');
            }
          });
        });
      } else if (captionSource === 'text' && speaking.length) {
        errors.push('captions.source "text" is only for a video nobody speaks in, and ' + speaking.join(', ') + (speaking.length === 1 ? ' speaks' : ' speak')
          + '. Captions in a video that speaks follow the speech: leave captions.source out or set it to "speech", with no lines. Put words nobody says in texts.');
      }
    }

    const textsIn = Array.isArray(args.texts) ? args.texts : [];
    if (textsIn.length > LIMITS_FOR_VIDEO_RULES.maxTextItems) errors.push('At most ' + LIMITS_FOR_VIDEO_RULES.maxTextItems + ' texts.');
    const texts = [];
    textsIn.slice(0, LIMITS_FOR_VIDEO_RULES.maxTextItems).forEach(function (textIn, index) {
      const item = textIn || {};
      const text = String(item.text || '').trim();
      const start = optionalTimeForVideoRules(item.start);
      const end = optionalTimeForVideoRules(item.end);
      if (!text) { errors.push('texts[' + index + ']: text is empty.'); return; }
      const from = start === null ? 0 : start;
      const until = end === null ? total : end;
      if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) { errors.push('texts[' + index + ']: start must be before end.'); return; }
      const textStyle = item.style === undefined || item.style === null || item.style === '' ? 'plain' : String(item.style);
      if (!TEXT_STYLES_FOR_VIDEO_RULES[textStyle]) { errors.push('texts[' + index + ']: style must be plain or banner.'); return; }
      const animate = item.animate === undefined || item.animate === null || item.animate === '' ? (textStyle === 'banner' ? 'slide' : 'fade') : String(item.animate);
      if (!TEXT_ANIMATIONS_FOR_VIDEO_RULES[animate]) { errors.push('texts[' + index + ']: animate must be fade, rise, pop, slide, type or none.'); return; }
      const position = item.position === undefined ? (textStyle === 'banner' ? 'bottom' : 'top') : String(item.position);
      if (!TEXT_POSITIONS_FOR_VIDEO_RULES[position]) { errors.push('texts[' + index + ']: position must be top, center or bottom.'); return; }
      const sizeName = item.size === undefined ? 'medium' : String(item.size);
      if (!TEXT_SIZES_FOR_VIDEO_RULES[sizeName]) { errors.push('texts[' + index + ']: size must be small, medium, large or xlarge.'); return; }
      texts.push({
        text: text.slice(0, 200), subtitle: String(item.subtitle || '').trim().slice(0, 120),
        start: roundTimeForVideoRules(from), end: roundTimeForVideoRules(Math.min(until, total || until)),
        position: position, size: sizeName, color: colorForVideoRules(item.color, '#FFFFFF'), background: item.background !== false,
        style: textStyle, animate: animate, accent: colorForVideoRules(item.accent, '#FFD60A')
      });
    });

    if (errors.length) return { errors: errors };
    return {
      plan: {
        title: title, shape: shape, width: size[0], height: size[1], fps: LIMITS_FOR_VIDEO_RULES.outputFps,
        duration: total, scenes: scenes, audio: audio,
        captions: { source: captionSource, style: style, lines: lines, reworded: reworded && captionSource === 'text' },
        texts: texts
      }
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Recipes: the plan a made video is saved with

  // The plan as the model wrote it, to save with the video it made: a plain copy, or null when it
  // is too long to keep.
  function recipeForVideoRules(planIn) {
    let text = '';
    try { text = JSON.stringify(planIn); } catch (errForRecipe) { return null; }
    if (!text || text.length > LIMITS_FOR_VIDEO_RULES.recipeChars) return null;
    return JSON.parse(text);
  }

  // Where each scene of a checked plan sits in the video it makes, so a change asked for at a
  // moment of the video ("at 0:07") can be traced to its scene and source time.
  function recipeTimelineForVideoRules(planForTimeline) {
    return planForTimeline.scenes.map(function (scene, index) {
      const entry = { scene: index, at: formatTimeForVideoRules(scene.outStart), until: formatTimeForVideoRules(scene.outStart + scene.duration) };
      if (scene.type === 'color') entry.color = scene.color;
      else entry.blob_id = scene.blobId;
      if (scene.type === 'clip') { entry.from = formatTimeForVideoRules(scene.from); entry.to = formatTimeForVideoRules(scene.to); }
      if (scene.transition !== 'cut') entry.transition = scene.transition;
      return entry;
    });
  }

  // The blob ids a plan as written names, in scenes and audio.
  function recipeBlobIdsForVideoRules(planIn) {
    const ids = {};
    const plan = planIn || {};
    (Array.isArray(plan.scenes) ? plan.scenes : []).forEach(function (scene) { if (scene && Number(scene.blob_id) > 0) ids[Number(scene.blob_id)] = true; });
    (Array.isArray(plan.audio) ? plan.audio : []).forEach(function (item) { if (item && Number(item.blob_id) > 0) ids[Number(item.blob_id)] = true; });
    return Object.keys(ids).map(Number);
  }

  // ---------------------------------------------------------------------------------------------
  // Captions

  // The words a video's captions show, in output time. transcripts(blobId) returns a stored
  // transcript ({ words: [[text, start, end]] }) or null.
  function captionWordsForVideoRules(planForWords, transcriptsForWords) {
    const plan = planForWords;
    const get = typeof transcriptsForWords === 'function' ? transcriptsForWords : function () { return null; };
    const words = [];
    if (!plan || !plan.captions || plan.captions.source === 'none') return words;
    if (plan.captions.source === 'text') {
      plan.captions.lines.forEach(function (line, lineIndex) {
        const parts = line.text.split(/\s+/).filter(Boolean);
        const totalChars = parts.reduce(function (sum, part) { return sum + part.length + 1; }, 0);
        let at = line.start;
        parts.forEach(function (part) {
          const share = (line.end - line.start) * ((part.length + 1) / totalChars);
          words.push({ text: part, start: roundTimeForVideoRules(at), end: roundTimeForVideoRules(at + share), segment: 'line' + lineIndex, plain: plan.captions.reworded === true });
          at += share;
        });
      });
      return words.sort(function (a, b) { return a.start - b.start; });
    }
    function addFrom(transcript, srcFrom, srcTo, outStart, segment) {
      if (!transcript || !Array.isArray(transcript.words)) return;
      transcript.words.forEach(function (word) {
        const start = Number(word[1]);
        const end = Number(word[2]);
        const middle = (start + end) / 2;
        if (!(middle >= srcFrom && middle < srcTo)) return;
        words.push({
          text: String(word[0]).trim(),
          start: roundTimeForVideoRules(outStart + Math.max(0, start - srcFrom)),
          end: roundTimeForVideoRules(outStart + Math.min(srcTo, end) - srcFrom),
          segment: segment
        });
      });
    }
    plan.scenes.forEach(function (scene, sceneIndex) {
      if (scene.type === 'clip' && scene.hasAudio && scene.volume > 0) addFrom(get(scene.blobId), scene.from, scene.to, scene.outStart, 'scene' + sceneIndex);
    });
    plan.audio.forEach(function (item, audioIndex) {
      if (item.role !== 'voice') return;
      const length = Math.min(item.to - item.from, Math.max(0, plan.duration - item.outStart));
      addFrom(get(item.blobId), item.from, item.from + length, item.outStart, 'audio' + audioIndex);
    });
    return words.filter(function (word) { return word.text && word.end > word.start - 0.001 && word.start < plan.duration; })
      .sort(function (a, b) { return a.start - b.start; });
  }

  // Splits words into the groups shown together: at most maxWords, at most maxChars, and a new
  // group after a sentence ends, a pause, or where the words' segment changes (a caption line, a
  // scene, a voice), so one line never runs into the next and shows before its time. Each group
  // stays up until the next one starts, if that is soon, so captions do not flicker between words.
  function groupCaptionsForVideoRules(wordsForGroups, optionsForGroups) {
    const options = optionsForGroups || {};
    const maxWords = Math.max(1, Math.floor(Number(options.maxWords) || DEFAULT_CAPTION_STYLE_FOR_VIDEO_RULES.maxWords));
    const maxChars = Math.max(6, Number(options.maxChars) || 22);
    const pause = Number(options.pause) > 0 ? Number(options.pause) : 0.6;
    const hold = Number(options.hold) >= 0 ? Number(options.hold) : 0.5;
    const groups = [];
    let current = null;
    (wordsForGroups || []).forEach(function (word, index) {
      const previous = index > 0 ? wordsForGroups[index - 1] : null;
      const chars = current ? current.words.reduce(function (sum, w) { return sum + w.text.length + 1; }, 0) : 0;
      const startNew = !current
        || current.words.length >= maxWords
        || chars + word.text.length > maxChars
        || (previous && word.start - previous.end > pause)
        || (previous && /[.!?…]["')\]]?$/.test(previous.text))
        || (previous && previous.segment !== word.segment);
      if (startNew) {
        current = { start: word.start, end: word.end, words: [] };
        if (word.plain) current.plain = true;
        groups.push(current);
      }
      current.words.push({ text: word.text, start: word.start, end: word.end });
      current.end = Math.max(current.end, word.end);
    });
    for (let i = 0; i < groups.length; i++) {
      const next = groups[i + 1];
      const until = next ? Math.min(next.start, groups[i].end + hold) : groups[i].end + hold;
      groups[i].end = roundTimeForVideoRules(Math.max(groups[i].end, until));
    }
    return groups;
  }

  // The caption group on screen at time t and the index of its spoken word, or null. A reworded
  // group has no spoken word (active -1): its words are not the ones said, so none is lit.
  function captionAtForVideoRules(groupsForAt, timeForAt) {
    for (let i = 0; i < groupsForAt.length; i++) {
      const group = groupsForAt[i];
      if (timeForAt < group.start) return null;
      if (timeForAt >= group.end) continue;
      let active = 0;
      for (let w = 0; w < group.words.length; w++) if (group.words[w].start <= timeForAt) active = w;
      return { group: group, active: group.plain ? -1 : active };
    }
    return null;
  }

  // Words as they are compared: lower case, letters and digits only, single spaces. "Hi, I'm an AI
  // Influencer." and "hi im an ai influencer" read the same.
  function plainWordsForVideoRules(textForPlain) {
    return String(textForPlain || '').toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();
  }

  // A transcript's words as plainWords gives them, for telling whether a caption line is what is said.
  function spokenTextForVideoRules(transcriptForSpoken) {
    const words = transcriptForSpoken && Array.isArray(transcriptForSpoken.words) ? transcriptForSpoken.words : [];
    return plainWordsForVideoRules(words.map(function (word) { return Array.isArray(word) ? word[0] : ''; }).join(' '));
  }

  // The moment of a video a generated clip takes a picture from. options.field names the argument
  // in errors; options.fallback is what a missing time means: 'last' (the last frame, for a clip
  // that carries on), 'first' (for a clip that leads into the video) or 'none' (the time is
  // needed). Returns { time } or { error }.
  function frameTimeForVideoRules(durationForFrame, atForFrame, blobIdForFrame, optionsForFrame) {
    const options = optionsForFrame || {};
    const field = options.field || 'image_at';
    const duration = Number(durationForFrame) || 0;
    if (!(duration > 0)) return { error: 'blob ' + blobIdForFrame + ' has no length to ' + (field === 'image_at' ? 'start from.' : 'take a frame from.') };
    const at = optionalTimeForVideoRules(atForFrame);
    if (at === null) {
      if (options.fallback === 'first') return { time: 0 };
      if (options.fallback === 'none') return { error: field + ' is needed with a video: the moment of blob ' + blobIdForFrame + ' to use. Look at it first to find one.' };
      return { time: duration };
    }
    if (!Number.isFinite(at) || at < 0) return { error: field + ' is not a time.' };
    if (at > duration + 0.05) return { error: field + ' (' + formatTimeForVideoRules(at) + ') is past the end of blob ' + blobIdForFrame + ' (' + formatTimeForVideoRules(duration) + ').' };
    return { time: Math.min(at, duration) };
  }

  // The moment of a video a generated clip starts from: image_at, or the last frame when it is left
  // out. Returns { time } or { error }.
  function startFrameTimeForVideoRules(durationForFrame, atForFrame, blobIdForFrame) {
    return frameTimeForVideoRules(durationForFrame, atForFrame, blobIdForFrame, { field: 'image_at', fallback: 'last' });
  }

  // ---------------------------------------------------------------------------------------------
  // Transcripts

  // Pieces to send for transcription: about chunkSeconds each, every cut moved to the quietest
  // moment near it. quietAt(nominal) returns the time to cut at, or the nominal time.
  function transcribeChunksForVideoRules(durationForChunks, quietAtForChunks, chunkSecondsForChunks) {
    const duration = Number(durationForChunks) || 0;
    const chunk = Number(chunkSecondsForChunks) > 0 ? Number(chunkSecondsForChunks) : LIMITS_FOR_VIDEO_RULES.transcribeChunkSeconds;
    const quietAt = typeof quietAtForChunks === 'function' ? quietAtForChunks : function (t) { return t; };
    const pieces = [];
    let start = 0;
    while (duration - start > chunk * 1.2) {
      const nominal = start + chunk;
      let cut = Number(quietAt(nominal));
      if (!Number.isFinite(cut) || cut <= start + chunk * 0.5 || cut >= duration) cut = nominal;
      pieces.push({ start: roundTimeForVideoRules(start), end: roundTimeForVideoRules(cut) });
      start = cut;
    }
    if (duration > start) pieces.push({ start: roundTimeForVideoRules(start), end: roundTimeForVideoRules(duration) });
    return pieces;
  }

  // The time in [from, to] whose window of the given energies is lowest. energies are RMS values
  // of consecutive windows starting at windowStart, each windowSeconds long.
  function quietestTimeForVideoRules(energiesForQuiet, windowStartForQuiet, windowSecondsForQuiet) {
    const energies = Array.isArray(energiesForQuiet) ? energiesForQuiet : [];
    if (!energies.length) return NaN;
    let best = 0;
    for (let i = 1; i < energies.length; i++) if (energies[i] < energies[best]) best = i;
    return roundTimeForVideoRules(windowStartForQuiet + (best + 0.5) * windowSecondsForQuiet);
  }

  // One piece's answer from the transcription endpoint, moved to the file's time.
  function transcriptFromResponseForVideoRules(responseForTranscript, offsetForTranscript) {
    const response = responseForTranscript || {};
    const offset = Number(offsetForTranscript) || 0;
    const words = (Array.isArray(response.words) ? response.words : [])
      .filter(function (word) { return word && String(word.word || word.text || '').trim(); })
      .map(function (word) {
        return [String(word.word || word.text).trim(), roundTimeForVideoRules(offset + (Number(word.start) || 0)), roundTimeForVideoRules(offset + (Number(word.end) || 0))];
      });
    const segments = (Array.isArray(response.segments) ? response.segments : [])
      .filter(function (segment) { return segment && String(segment.text || '').trim(); })
      .map(function (segment) {
        return [roundTimeForVideoRules(offset + (Number(segment.start) || 0)), roundTimeForVideoRules(offset + (Number(segment.end) || 0)), String(segment.text).trim()];
      });
    return { words: words, segments: segments, text: String(response.text || '').trim(), language: String(response.language || '') };
  }

  // Segments built from words, for a model that returned words only: a new segment after a
  // sentence ends, a pause of a second, or 20 words.
  function segmentsFromWordsForVideoRules(wordsForSegments) {
    const segments = [];
    let current = null;
    (wordsForSegments || []).forEach(function (word, index, all) {
      const previous = index ? all[index - 1] : null;
      if (!current || (previous && (word[1] - previous[2] > 1 || /[.!?]$/.test(previous[0]))) || current.count >= 20) {
        current = { start: word[1], end: word[2], parts: [], count: 0 };
        segments.push(current);
      }
      current.parts.push(word[0]);
      current.count++;
      current.end = word[2];
    });
    return segments.map(function (segment) { return [segment.start, segment.end, segment.parts.join(' ')]; });
  }

  // A transcript as the model reads it: one line per segment, each with its start time.
  // { text, shown: [from, to], more: bool }.
  function transcriptTextForVideoRules(transcriptForText, optionsForText) {
    const options = optionsForText || {};
    const transcript = transcriptForText || {};
    const segments = Array.isArray(transcript.segments) && transcript.segments.length
      ? transcript.segments
      : segmentsFromWordsForVideoRules(transcript.words || []);
    const from = Number.isFinite(Number(options.from)) ? Number(options.from) : 0;
    const to = Number.isFinite(Number(options.to)) && Number(options.to) > 0 ? Number(options.to) : Infinity;
    const maxChars = Number(options.maxChars) > 0 ? Number(options.maxChars) : LIMITS_FOR_VIDEO_RULES.transcriptChars;
    const lines = [];
    let used = 0;
    let more = false;
    let lastShown = from;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (segment[1] <= from || segment[0] >= to) continue;
      const line = '[' + formatTimeForVideoRules(segment[0]) + '] ' + segment[2];
      if (used + line.length + 1 > maxChars && lines.length) { more = true; break; }
      lines.push(line);
      used += line.length + 1;
      lastShown = segment[1];
    }
    return { text: lines.join('\n'), shownFrom: from, shownTo: more ? lastShown : (to === Infinity ? lastShown : to), more: more };
  }

  // ---------------------------------------------------------------------------------------------
  // Models

  // Whether a transcription model's catalog entry says it returns a time for each word.
  function transcriptionModelHasWordTimesForVideoRules(entryForModel) {
    const outputs = entryForModel && Array.isArray(entryForModel.output_modalities) ? entryForModel.output_modalities : [];
    return outputs.some(function (output) {
      const params = output && output.supported_parameters;
      const granularities = params && params.timestamp_granularities;
      const values = granularities && granularities.items && Array.isArray(granularities.items.values) ? granularities.items.values : [];
      return values.indexOf('word') !== -1;
    });
  }

  const RESOLUTION_ORDER_FOR_VIDEO_RULES = ['360p', '480p', '720p', '768p', '1080p', '1K', '2K', '4K'];

  // Whether a video model's catalog entry says it can start a clip from an image.
  function videoModelTakesFirstFrameForVideoRules(entryForFrame) {
    const entry = entryForFrame || {};
    if (Array.isArray(entry.supported_frame_images)) return entry.supported_frame_images.indexOf('first_frame') !== -1;
    const inputs = Array.isArray(entry.input_modalities) ? entry.input_modalities : [];
    const imageInput = inputs.find(function (input) { return input && input.type === 'image'; });
    if (!imageInput) return false;
    const roles = imageInput.supported_inputs && imageInput.supported_inputs.role && Array.isArray(imageInput.supported_inputs.role.values)
      ? imageInput.supported_inputs.role.values : [];
    return !roles.length || roles.indexOf('first_frame') !== -1;
  }

  // Whether a video model's catalog entry says it can end a clip on an image. Unlike the first
  // frame, an entry that names no roles is read as no: fewer models take a last frame, and one that
  // cannot would refuse the job or ignore the picture.
  function videoModelTakesLastFrameForVideoRules(entryForFrame) {
    const entry = entryForFrame || {};
    if (Array.isArray(entry.supported_frame_images)) return entry.supported_frame_images.indexOf('last_frame') !== -1;
    const inputs = Array.isArray(entry.input_modalities) ? entry.input_modalities : [];
    const imageInput = inputs.find(function (input) { return input && input.type === 'image'; });
    const roles = imageInput && imageInput.supported_inputs && imageInput.supported_inputs.role && Array.isArray(imageInput.supported_inputs.role.values)
      ? imageInput.supported_inputs.role.values : [];
    return roles.indexOf('last_frame') !== -1;
  }

  // Whether a video model takes pictures at all. OpenRouter's list does not say which models take
  // reference pictures, so a model that takes images is sent them, and one whose provider does not
  // take references refuses the job when it is submitted, before it is billed.
  function videoModelTakesImagesForVideoRules(entryForImages) {
    const entry = entryForImages || {};
    if (Array.isArray(entry.supported_frame_images) && entry.supported_frame_images.length) return true;
    const inputs = Array.isArray(entry.input_modalities) ? entry.input_modalities : [];
    return inputs.some(function (input) { return input === 'image' || (input && input.type === 'image'); });
  }

  // The lowest price per second of output a video model's pricing_skus names, in dollars, or null
  // when it is priced some other way (video tokens). Keys named cents_... are in cents, and
  // duration_seconds... in dollars; input and reference prices are not output.
  function videoModelDollarsPerSecondForVideoRules(entryForPrice) {
    const skus = entryForPrice && entryForPrice.pricing_skus && typeof entryForPrice.pricing_skus === 'object' ? entryForPrice.pricing_skus : {};
    let lowest = null;
    Object.keys(skus).forEach(function (key) {
      const value = Number(skus[key]);
      if (!Number.isFinite(value) || value <= 0) return;
      if (/input|reference|minimum|megapixel/.test(key)) return;
      let dollars = null;
      if (/^cents_per_(video_output_)?second|^cents_per_second/.test(key)) dollars = value / 100;
      else if (/^duration_seconds/.test(key)) dollars = value;
      if (dollars !== null && (lowest === null || dollars < lowest)) lowest = dollars;
    });
    return lowest;
  }

  function priceTextForVideoRules(dollarsForText) {
    if (!(dollarsForText > 0)) return '';
    return '$' + (dollarsForText < 0.1 ? dollarsForText.toFixed(3).replace(/0$/, '') : dollarsForText.toFixed(2));
  }

  // No speech-to-text model costs a cent a second ($36 an hour), so a listed price of a cent or more
  // is a price per hour. OpenRouter lists most models per second of sound and Microsoft's per hour:
  // mai-transcribe-2.5 is listed at 0.1, and one second of it cost $0.0000278.
  const PER_HOUR_FROM_FOR_VIDEO_RULES = 0.01;

  // A speech-to-text model's price from OpenRouter's general model list, which has the prices the
  // transcription catalog leaves out: { perHour } in dollars an hour of sound, { perToken } for a
  // model billed by the token (one with an output price), or null when the list does not say.
  function transcriptionPriceForVideoRules(pricingForPrice) {
    const pricing = pricingForPrice && typeof pricingForPrice === 'object' ? pricingForPrice : null;
    if (!pricing) return null;
    const input = Number(pricing.prompt);
    const output = Number(pricing.completion);
    if (!Number.isFinite(input) || input < 0) return null;
    if (Number.isFinite(output) && output > 0) return { perToken: { input: input, output: output } };
    return { perHour: input >= PER_HOUR_FROM_FOR_VIDEO_RULES ? input : input * 3600 };
  }

  // $0.36, $0.03, $0.012: two decimals from a dime up, two significant digits below.
  function hourPriceTextForVideoRules(dollarsForText) {
    if (!(dollarsForText > 0)) return '';
    if (dollarsForText >= 0.1) return '$' + dollarsForText.toFixed(2);
    if (dollarsForText < 0.001) return 'under $0.001';
    return '$' + String(Number(dollarsForText.toPrecision(2)));
  }

  function tokenPriceTextForVideoRules(dollarsPerToken) {
    const perMillion = dollarsPerToken * 1e6;
    return '$' + (perMillion >= 10 ? String(Math.round(perMillion * 10) / 10) : perMillion.toFixed(2));
  }

  // The options Settings offers for each video tool model, from OpenRouter's catalogs:
  // [{ id, label }], cheapest first where a price is known. Only models that can make what the tool
  // asks of them are offered: speech-to-text with a time for each word (captions need them), video
  // models that make a clip from a prompt alone, and music models.
  // pricedList is OpenRouter's general list of transcription models, where the prices are.
  function transcriptionModelOptionsForVideoRules(listForOptions, pricedList) {
    const pricingById = {};
    (Array.isArray(pricedList) ? pricedList : []).forEach(function (entry) {
      if (entry && entry.id && entry.pricing) pricingById[String(entry.id)] = entry.pricing;
    });
    return (Array.isArray(listForOptions) ? listForOptions : [])
      .filter(function (entry) { return entry && entry.id && transcriptionModelHasWordTimesForVideoRules(entry); })
      .map(function (entry) {
        const id = String(entry.id);
        const price = transcriptionPriceForVideoRules(pricingById[id]);
        let note = '';
        if (price && price.perToken) {
          note = tokenPriceTextForVideoRules(price.perToken.input) + ' in, ' + tokenPriceTextForVideoRules(price.perToken.output) + ' out per million tokens';
        } else if (price && price.perHour === 0) {
          note = 'free';
        } else if (price) {
          note = hourPriceTextForVideoRules(price.perHour) + ' an hour';
        }
        return {
          id: id,
          label: String(entry.name || id) + (note ? ' (' + note + ')' : ''),
          perHour: price && typeof price.perHour === 'number' ? price.perHour : null
        };
      })
      .sort(function (a, b) {
        const pa = a.perHour === null ? Infinity : a.perHour;
        const pb = b.perHour === null ? Infinity : b.perHour;
        return pa !== pb ? pa - pb : a.label.localeCompare(b.label);
      })
      .map(function (option) { return { id: option.id, label: option.label }; });
  }

  // The size generate_clip asks a model for when none is named: 720p when the model makes it (or
  // lists no sizes), else the smallest it makes.
  function defaultClipResolutionForVideoRules(entryForResolution) {
    const resolutions = entryForResolution && Array.isArray(entryForResolution.supported_resolutions) ? entryForResolution.supported_resolutions.map(String) : [];
    if (!resolutions.length || resolutions.indexOf('720p') !== -1) return '720p';
    return resolutions.slice().sort(function (a, b) { return RESOLUTION_ORDER_FOR_VIDEO_RULES.indexOf(a) - RESOLUTION_ORDER_FOR_VIDEO_RULES.indexOf(b); })[0];
  }

  // A price key: a unit, then optionally whether sound is made, a quality tier and a size, as in
  // duration_seconds_without_audio_720p, cents_per_video_output_second_480p and
  // cents_per_second_output_low_1080p. Input, reference, continuation and token prices do not match.
  const PRICE_KEY_FOR_VIDEO_RULES = /^(duration_seconds|cents_per_second_output|cents_per_video_output_second|cents_per_second)(?:_(with_audio|without_audio))?(?:_(low|high))?(?:_([0-9]+[pk]))?$/i;

  // What a second of a clip costs at a size, with or without sound, in dollars: { perSecond,
  // resolution, tokens }. A key with no size is the model's base price, used when no key names the
  // size. Without sound, a without_audio price is taken over a with_audio one; a model priced only
  // with sound (Gemini Omni) always makes it. perSecond is null when the model is priced another
  // way, and tokens says when that is by video tokens (Seedance).
  function videoModelPriceForVideoRules(entryForPrice, optionsForPrice) {
    const entry = entryForPrice || {};
    const options = optionsForPrice || {};
    const resolution = String(options.resolution || defaultClipResolutionForVideoRules(entry));
    const wanted = resolution.toLowerCase();
    const sound = options.sound === true;
    const skus = entry.pricing_skus && typeof entry.pricing_skus === 'object' ? entry.pricing_skus : {};
    const prices = [];
    Object.keys(skus).forEach(function (key) {
      const match = PRICE_KEY_FOR_VIDEO_RULES.exec(key);
      const value = Number(skus[key]);
      if (!match || !Number.isFinite(value) || value <= 0) return;
      prices.push({
        dollars: /^cents/i.test(match[1]) ? value / 100 : value,
        audio: match[2] ? match[2].toLowerCase() : '',
        size: match[4] ? match[4].toLowerCase() : ''
      });
    });
    let atSize = prices.filter(function (price) { return price.size === wanted; });
    if (!atSize.length) atSize = prices.filter(function (price) { return !price.size; });
    const unwanted = sound ? 'without_audio' : 'with_audio';
    const fitting = atSize.filter(function (price) { return price.audio !== unwanted; });
    const chosen = fitting.length ? fitting : atSize;
    const perSecond = chosen.length ? Math.min.apply(null, chosen.map(function (price) { return price.dollars; })) : null;
    return {
      perSecond: perSecond,
      resolution: resolution,
      tokens: perSecond === null && Object.keys(skus).some(function (key) { return /^video_tokens/.test(key); })
    };
  }

  // The first sentence of a catalog description, for a tooltip.
  function aboutTextForVideoRules(descriptionForAbout) {
    const text = String(descriptionForAbout || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    const end = text.search(/[.!?](\s|$)/);
    const sentence = end === -1 ? text : text.slice(0, end + 1);
    return sentence.length > 200 ? sentence.slice(0, 199).replace(/\s+\S*$/, '') + '…' : sentence;
  }

  // The video models Settings offers: those that make a clip from a prompt alone, cheapest first at
  // the size and sound generate_clip asks for by default (no sound), each with what it can do,
  // read from OpenRouter's catalog so it is never out of date: { id, name, label, perSecond,
  // priceText, resolution, tokens, startFrame, endFrame, takesImages, sound ('yes', 'no' or
  // 'maybe' when the model decides), minSeconds, maxSeconds, maxResolution, about }. Whether a
  // model takes pictures of people is not in the catalog; that is learned (shared/videoModelChoice.js).
  function videoModelOptionsForVideoRules(listForOptions) {
    return (Array.isArray(listForOptions) ? listForOptions : [])
      .filter(function (entry) {
        if (!entry || !entry.id || !Array.isArray(entry.supported_durations) || !entry.supported_durations.length) return false;
        const required = Array.isArray(entry.required_input_modalities) ? entry.required_input_modalities : ['text'];
        return required.every(function (modality) { return modality === 'text'; });
      })
      .map(function (entry) {
        const price = videoModelPriceForVideoRules(entry, {});
        const priceText = priceTextForVideoRules(price.perSecond);
        const name = String(entry.name || entry.id);
        const durations = entry.supported_durations.map(Number).filter(function (d) { return d > 0; });
        const resolutions = Array.isArray(entry.supported_resolutions) ? entry.supported_resolutions.map(String) : [];
        const largest = resolutions.slice().sort(function (a, b) { return RESOLUTION_ORDER_FOR_VIDEO_RULES.indexOf(b) - RESOLUTION_ORDER_FOR_VIDEO_RULES.indexOf(a); })[0] || '';
        let priceNote = '';
        if (priceText) priceNote = ' (' + priceText + ' a second at ' + price.resolution + ')';
        else if (price.tokens) priceNote = ' (priced by video tokens)';
        return {
          id: String(entry.id),
          name: name,
          label: name + priceNote,
          perSecond: price.perSecond,
          priceText: priceText,
          resolution: price.resolution,
          tokens: price.tokens,
          startFrame: videoModelTakesFirstFrameForVideoRules(entry),
          endFrame: videoModelTakesLastFrameForVideoRules(entry),
          takesImages: videoModelTakesImagesForVideoRules(entry),
          sound: entry.generate_audio === true ? 'yes' : (entry.generate_audio === false ? 'no' : 'maybe'),
          minSeconds: durations.length ? Math.min.apply(null, durations) : null,
          maxSeconds: durations.length ? Math.max.apply(null, durations) : null,
          maxResolution: largest,
          about: aboutTextForVideoRules(entry.description)
        };
      })
      .sort(function (a, b) {
        const pa = a.perSecond === null ? Infinity : a.perSecond;
        const pb = b.perSecond === null ? Infinity : b.perSecond;
        return pa !== pb ? pa - pb : a.name.localeCompare(b.name);
      });
  }

  // Music models answer through chat completions with audio out. A speech model such as GPT Audio
  // also outputs audio, so a music model is known by its name or its description.
  function musicModelOptionsForVideoRules(listForOptions) {
    return (Array.isArray(listForOptions) ? listForOptions : [])
      .filter(function (entry) {
        if (!entry || !entry.id) return false;
        const outputs = entry.architecture && Array.isArray(entry.architecture.output_modalities) ? entry.architecture.output_modalities : [];
        if (outputs.indexOf('audio') === -1) return false;
        return /lyria|music|song/i.test(String(entry.id) + ' ' + String(entry.name || '') + ' ' + String(entry.description || '').slice(0, 300));
      })
      .map(function (entry) {
        const match = /\$([0-9]+(?:\.[0-9]+)?) per (song|clip|track)/i.exec(String(entry.description || ''));
        return { id: String(entry.id), label: String(entry.name || entry.id) + (match ? ' ($' + match[1] + ' a ' + match[2].toLowerCase() + ')' : '') };
      })
      .sort(function (a, b) { return a.label.localeCompare(b.label); });
  }

  // The body of a video generation request, checked against what the model's catalog entry says
  // it takes. args: { prompt, duration, aspect_ratio, resolution, sound, firstFrameUrl,
  // lastFrameUrl, referenceUrls }. References are never sent with a frame: of the providers
  // OpenRouter documents, some refuse the pair, Seedance drops the references, and in testing
  // Runway refused references outright, so the person the references were for would be lost.
  function videoClipRequestForVideoRules(modelEntryForClip, argsForClip) {
    const entry = modelEntryForClip || {};
    const args = argsForClip || {};
    const errors = [];
    const prompt = String(args.prompt || '').trim();
    if (!prompt) errors.push('prompt is empty. Say what the clip should show.');
    if (prompt.length > LIMITS_FOR_VIDEO_RULES.promptChars) errors.push('prompt is longer than ' + LIMITS_FOR_VIDEO_RULES.promptChars + ' characters.');
    const durations = (Array.isArray(entry.supported_durations) ? entry.supported_durations : []).map(Number).filter(function (d) { return d > 0; }).sort(function (a, b) { return a - b; });
    const wanted = args.duration === undefined || args.duration === null || args.duration === '' ? 5 : Number(args.duration);
    let duration = Number.isFinite(wanted) && wanted > 0 ? wanted : NaN;
    if (!Number.isFinite(duration)) errors.push('duration must be a number of seconds.');
    else if (durations.length) {
      duration = durations.reduce(function (best, d) { return Math.abs(d - wanted) < Math.abs(best - wanted) ? d : best; }, durations[0]);
    } else {
      duration = Math.max(1, Math.min(15, Math.round(duration)));
    }
    const ratios = Array.isArray(entry.supported_aspect_ratios) ? entry.supported_aspect_ratios : [];
    const aspect = args.aspect_ratio ? String(args.aspect_ratio) : '9:16';
    if (ratios.length && ratios.indexOf(aspect) === -1) errors.push('This model makes ' + ratios.join(', ') + ' clips, not ' + aspect + '.');
    const resolutions = Array.isArray(entry.supported_resolutions) ? entry.supported_resolutions : [];
    // The same default Settings prices at (defaultClipResolution).
    const resolution = args.resolution ? String(args.resolution) : defaultClipResolutionForVideoRules(entry);
    if (resolutions.length && resolutions.indexOf(resolution) === -1) errors.push('This model makes ' + resolutions.join(', ') + ', not ' + resolution + '.');
    const body = { model: String(entry.id || args.model || ''), prompt: prompt, duration: duration, aspect_ratio: aspect };
    if (resolution) body.resolution = resolution;
    const frames = [];
    if (args.firstFrameUrl) {
      if (!videoModelTakesFirstFrameForVideoRules(entry)) errors.push('This model cannot start a clip from an image.');
      else frames.push({ type: 'image_url', image_url: { url: args.firstFrameUrl }, frame_type: 'first_frame' });
    }
    if (args.lastFrameUrl) {
      if (!videoModelTakesLastFrameForVideoRules(entry)) errors.push('This model cannot end a clip on an image.');
      else frames.push({ type: 'image_url', image_url: { url: args.lastFrameUrl }, frame_type: 'last_frame' });
    }
    if (frames.length) body.frame_images = frames;
    const references = Array.isArray(args.referenceUrls) ? args.referenceUrls.filter(Boolean) : [];
    if (references.length) {
      if (args.firstFrameUrl || args.lastFrameUrl) {
        errors.push('references cannot be sent with image_blob_id or end_blob_id: most models refuse the pair or drop the references. For a person who is not in the frame, make a new shot from references alone, or end the clip on a frame where they are.');
      } else if (references.length > LIMITS_FOR_VIDEO_RULES.clipReferences) {
        errors.push('At most ' + LIMITS_FOR_VIDEO_RULES.clipReferences + ' references.');
      } else if (!videoModelTakesImagesForVideoRules(entry)) {
        errors.push('This model takes no pictures.');
      } else {
        body.input_references = references.map(function (url) { return { type: 'image_url', image_url: { url: url } }; });
      }
    }
    if (args.sound === true) {
      if (entry.generate_audio === false) errors.push('This model makes clips without sound.');
      else body.generate_audio = true;
    } else if (entry.generate_audio !== undefined && entry.generate_audio !== null) {
      body.generate_audio = false;
    }
    if (errors.length) return { errors: errors };
    return { body: body };
  }

  // What the model is told about a media attachment, from the details set before the row was
  // marked ready. Nothing here may change later (a transcript, a poster): an earlier message has
  // to read the same in every request.
  function attachmentAttrsForVideoRules(rowForAttrs) {
    const row = rowForAttrs || {};
    const media = row.media || {};
    const attrs = { name: String(row.name || ''), blob_id: String(row.id || '') };
    if (media.duration > 0) attrs.duration = formatTimeForVideoRules(media.duration);
    if (media.hasVideo && media.width > 0 && media.height > 0) attrs.size = media.width + 'x' + media.height;
    if (VIDEO_KINDS_FOR_VIDEO_RULES[row.kind]) attrs.sound = media.hasAudio ? 'yes' : 'no';
    return attrs;
  }

  const videoRulesApi = {
    LIMITS: LIMITS_FOR_VIDEO_RULES,
    SHAPES: SHAPES_FOR_VIDEO_RULES,
    CAPTION_POSITIONS: CAPTION_POSITIONS_FOR_VIDEO_RULES,
    TEXT_POSITIONS: TEXT_POSITIONS_FOR_VIDEO_RULES,
    SIZES: SIZES_FOR_VIDEO_RULES,
    TEXT_SIZES: TEXT_SIZES_FOR_VIDEO_RULES,
    VIDEO_KINDS: VIDEO_KINDS_FOR_VIDEO_RULES,
    AUDIO_KINDS: AUDIO_KINDS_FOR_VIDEO_RULES,
    IMAGE_KINDS: IMAGE_KINDS_FOR_VIDEO_RULES,
    isMediaKind: isMediaKindForVideoRules,
    parseTime: parseTimeForVideoRules,
    formatTime: formatTimeForVideoRules,
    sizeText: sizeTextForVideoRules,
    lookTimes: lookTimesForVideoRules,
    groupIntoSheets: groupIntoSheetsForVideoRules,
    sheetLayout: sheetLayoutForVideoRules,
    lookPictureCount: lookPictureCountForVideoRules,
    normalizePlan: normalizePlanForVideoRules,
    transitionMix: transitionMixForVideoRules,
    textMotion: textMotionForVideoRules,
    recipe: recipeForVideoRules,
    recipeTimeline: recipeTimelineForVideoRules,
    recipeBlobIds: recipeBlobIdsForVideoRules,
    captionWords: captionWordsForVideoRules,
    groupCaptions: groupCaptionsForVideoRules,
    captionAt: captionAtForVideoRules,
    startFrameTime: startFrameTimeForVideoRules,
    frameTime: frameTimeForVideoRules,
    plainWords: plainWordsForVideoRules,
    spokenText: spokenTextForVideoRules,
    transcribeChunks: transcribeChunksForVideoRules,
    quietestTime: quietestTimeForVideoRules,
    transcriptFromResponse: transcriptFromResponseForVideoRules,
    segmentsFromWords: segmentsFromWordsForVideoRules,
    transcriptText: transcriptTextForVideoRules,
    transcriptionModelHasWordTimes: transcriptionModelHasWordTimesForVideoRules,
    videoClipRequest: videoClipRequestForVideoRules,
    videoModelTakesFirstFrame: videoModelTakesFirstFrameForVideoRules,
    videoModelTakesLastFrame: videoModelTakesLastFrameForVideoRules,
    videoModelTakesImages: videoModelTakesImagesForVideoRules,
    videoModelDollarsPerSecond: videoModelDollarsPerSecondForVideoRules,
    transcriptionModelOptions: transcriptionModelOptionsForVideoRules,
    videoModelOptions: videoModelOptionsForVideoRules,
    videoModelPrice: videoModelPriceForVideoRules,
    defaultClipResolution: defaultClipResolutionForVideoRules,
    musicModelOptions: musicModelOptionsForVideoRules,
    attachmentAttrs: attachmentAttrsForVideoRules
  };

  agentNsForVideoRules.videoRules = videoRulesApi;
  globalScopeForVideoRules.ABChatAgent = agentNsForVideoRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = videoRulesApi;
  }
})();

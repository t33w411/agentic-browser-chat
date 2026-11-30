// Rules for kept screenshots: the pictures of the screen an agent run took (take_screenshot) and
// drew refs on (the page_act and page_observe looks), kept for debugging when the user turns on
// "Keep screenshots for debugging". The store is background/debugScreenshotsImpl.js, loaded only in
// the service worker, which loads this file first. This file holds no state and touches no browser
// API, so tests/debugScreenshots.test.js requires it directly.
//
// A kept picture is the one the loop holds for the model: a screenshot scaled the way
// take_screenshot scales it, and a look as it was drawn. It is never in a saved message, a request
// or the API log; the log record and the picture share the run's id.
(function () {
  const globalScopeForShotRules = globalThis;
  const nsForShotRules = globalScopeForShotRules.ABChatAgent || {};

  // count: pictures kept, newest first. bytes: their decoded file sizes added up. The newest
  // picture is kept whatever its size. dataUrlChars: a picture longer than this is refused; a
  // scaled picture is far below it, so only a fault gets near it. labelChars: the label is cut.
  const LIMITS = Object.freeze({
    count: 50,
    bytes: 50 * 1024 * 1024,
    dataUrlChars: 16 * 1024 * 1024,
    labelChars: 300,
    idChars: 120,
    toolNameChars: 60
  });

  // 'screen': a take_screenshot capture. 'look': a capture with the ref of each listed control drawn on it.
  const ORIGINS = Object.freeze({ screen: true, look: true });

  const MIME_EXTENSIONS = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });

  function cutText(valueForCut, maxForCut) {
    const textForCut = typeof valueForCut === 'string' ? valueForCut : '';
    return textForCut.length > maxForCut ? textForCut.slice(0, maxForCut) : textForCut;
  }

  function wholeOrZero(valueForWhole) {
    const numberForWhole = Number(valueForWhole);
    return Number.isFinite(numberForWhole) && numberForWhole > 0 ? Math.floor(numberForWhole) : 0;
  }

  // The decoded size of a base64 data URL's payload, in bytes.
  function fileBytes(dataUrlForBytes) {
    const textForBytes = String(dataUrlForBytes || '');
    const commaForBytes = textForBytes.indexOf(',');
    if (commaForBytes === -1) return 0;
    const payloadForBytes = textForBytes.length - commaForBytes - 1;
    let paddingForBytes = 0;
    if (textForBytes.endsWith('==')) paddingForBytes = 2;
    else if (textForBytes.endsWith('=')) paddingForBytes = 1;
    return Math.max(0, Math.floor(payloadForBytes * 3 / 4) - paddingForBytes);
  }

  // The record to store, or { error } saying why it was refused. nowIso stamps a capture with no
  // valid time of its own.
  function normalizeRecord(inputForRecord, nowIso) {
    const input = inputForRecord && typeof inputForRecord === 'object' ? inputForRecord : {};
    const dataUrl = typeof input.dataUrl === 'string' ? input.dataUrl : '';
    const mimeMatch = /^data:(image\/(?:jpeg|png|webp));base64,/.exec(dataUrl);
    if (!mimeMatch) return { error: 'The picture is not a base64 JPEG, PNG or WebP data URL.' };
    if (dataUrl.length > LIMITS.dataUrlChars) return { error: 'The picture is larger than a kept screenshot may be.' };
    const runId = cutText(input.runId, LIMITS.idChars);
    if (!runId) return { error: 'The picture has no run id.' };
    const origin = typeof input.origin === 'string' && ORIGINS[input.origin] === true ? input.origin : '';
    if (!origin) return { error: 'Only screenshots and looks are kept.' };
    const capturedMs = Date.parse(typeof input.capturedAt === 'string' ? input.capturedAt : '');
    return {
      runId: runId,
      chatId: wholeOrZero(input.chatId),
      toolName: cutText(input.toolName, LIMITS.toolNameChars),
      toolCallId: cutText(input.toolCallId, LIMITS.idChars),
      step: wholeOrZero(input.step),
      origin: origin,
      label: cutText(input.label, LIMITS.labelChars),
      width: wholeOrZero(input.width),
      height: wholeOrZero(input.height),
      mimeType: mimeMatch[1],
      capturedAt: Number.isFinite(capturedMs) ? new Date(capturedMs).toISOString() : String(nowIso || new Date().toISOString()),
      bytes: fileBytes(dataUrl),
      dataUrl: dataUrl
    };
  }

  // The ids to delete so the store holds at most limits.count pictures and limits.bytes bytes,
  // oldest (lowest id) first. entries: [id, bytes] pairs in any order. The newest is never deleted.
  function trimPlan(entriesForTrim, limitsForTrim) {
    const limits = limitsForTrim || LIMITS;
    const entries = (Array.isArray(entriesForTrim) ? entriesForTrim : [])
      .filter(function (entryForTrim) { return Array.isArray(entryForTrim) && Number.isFinite(Number(entryForTrim[0])); })
      .map(function (entryForTrim) { return [Number(entryForTrim[0]), Math.max(0, Number(entryForTrim[1]) || 0)]; })
      .sort(function (aForSort, bForSort) { return aForSort[0] - bForSort[0]; });
    let totalForTrim = 0;
    entries.forEach(function (entryForTrim) { totalForTrim += entryForTrim[1]; });
    let countForTrim = entries.length;
    const idsForTrim = [];
    for (let iForTrim = 0; iForTrim < entries.length - 1; iForTrim++) {
      if (countForTrim <= limits.count && totalForTrim <= limits.bytes) break;
      idsForTrim.push(entries[iForTrim][0]);
      countForTrim -= 1;
      totalForTrim -= entries[iForTrim][1];
    }
    return idsForTrim;
  }

  // A record as listed: everything but the picture.
  function summary(recordForSummary) {
    const copyForSummary = Object.assign({}, recordForSummary || {});
    delete copyForSummary.dataUrl;
    return copyForSummary;
  }

  function twoDigits(valueForPad) {
    return String(valueForPad).padStart(2, '0');
  }

  // The name a download is saved under, in the user's local time:
  // abchat-screenshot-2026-11-30_14-05-09-turn3-page-act-look.jpg
  function fileName(recordForName) {
    const record = recordForName || {};
    const capturedForName = new Date(Date.parse(record.capturedAt || '') || 0);
    const stampForName = capturedForName.getFullYear() + '-' + twoDigits(capturedForName.getMonth() + 1) + '-' + twoDigits(capturedForName.getDate())
      + '_' + twoDigits(capturedForName.getHours()) + '-' + twoDigits(capturedForName.getMinutes()) + '-' + twoDigits(capturedForName.getSeconds());
    const toolForName = String(record.toolName || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const parts = ['abchat-screenshot', stampForName];
    if (wholeOrZero(record.step)) parts.push('turn' + wholeOrZero(record.step));
    if (toolForName) parts.push(toolForName);
    if (record.origin === 'look') parts.push('look');
    return parts.join('-') + '.' + (MIME_EXTENSIONS[record.mimeType] || 'jpg');
  }

  nsForShotRules.debugScreenshotsRules = {
    LIMITS: LIMITS,
    ORIGINS: ORIGINS,
    fileBytes: fileBytes,
    normalizeRecord: normalizeRecord,
    trimPlan: trimPlan,
    summary: summary,
    fileName: fileName
  };
  globalScopeForShotRules.ABChatAgent = nsForShotRules;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForShotRules.debugScreenshotsRules;
  }
})();

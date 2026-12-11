// The video tool in the real extension: the attach window copying a file into the extension's file
// storage and adding its chip to the tab's panel, a look decoding frames with Mediabunny in the
// offscreen document, transcription with the provider's answer stubbed, make rendering an MP4 that
// is read back frame by frame, page_look and page_seek on a <video> in a tab, the player page, and
// one agent run, with a stubbed model, that makes a video and saves the chat card for it. The
// plan, caption and transcript rules are covered in Node by tests/videoRules.test.js.
//
// The fixture (site/media/colors.mp4) is 12 seconds at 640x360 that changes colour every 2
// seconds, red, green, blue, yellow, magenta, cyan, with a spoken voice over it, so a frame's
// colour says which time it came from.
//
// Set ABCHAT_TEST_SHOTS to a folder to save the pictures the model would see.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { activateTab, openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';
import { wait, waitUntil } from '../lib/cdp.mjs';

const RUN_TIMEOUT_MS = 60000;

// Which of the six colours a pixel is closest to.
function colourName(rgb) {
  if (!Array.isArray(rgb)) return 'none';
  const named = { red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], magenta: [255, 0, 255], cyan: [0, 255, 255], black: [0, 0, 0], white: [255, 255, 255] };
  let best = 'none';
  let bestDistance = Infinity;
  Object.keys(named).forEach((name) => {
    const d = named[name].reduce((sum, v, i) => sum + (v - rgb[i]) * (v - rgb[i]), 0);
    if (d < bestDistance) { bestDistance = d; best = name; }
  });
  return bestDistance < 120 * 120 ? best : 'unclear';
}

export async function run({ extPath, urls }) {
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  const save = (name, dataUrl) => {
    if (!shotsDir || typeof dataUrl !== 'string' || dataUrl.indexOf('base64,') === -1) return;
    writeFileSync(join(shotsDir, name), Buffer.from(dataUrl.split('base64,')[1], 'base64'));
  };
  const videoPageUrl = urls.feed.replace('/feed.html', '/video.html');
  const fixtureUrl = urls.feed.replace('/feed.html', '/media/colors.mp4');
  try {
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, videoPageUrl);
    await activateTab(ext, videoPageUrl);
    await togglePanel(ext, videoPageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel, mouseClick, setViewport, setMode } = panelHelpers(ext, page);
    const tabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(videoPageUrl)})); return tab ? tab.id : null; })()`);

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);
    check('the offscreen document loads Mediabunny, the file storage, the rules, the engine and the tool',
      (await chrome.evaluate(offscreen, `typeof Mediabunny === 'object' && !!ABChatShared.mediaFiles && !!ABChatShared.mediaProbe && !!ABChatAgent.videoRules && !!ABChatOffscreen.mediaEngine && typeof ABChatOffscreen.mediaTools.run === 'function'`)) === true);

    // ---- Attach a file through the attach window ----
    const attachTarget = (await chrome.send('Target.createTarget', { url: 'chrome-extension://' + ext.extId + '/media/attach.html?tab=' + tabId })).result.targetId;
    const attach = await chrome.attach(attachTarget);
    await waitUntil(() => chrome.evaluate(attach, `typeof window.__abchatAttachMediaFile === 'function'`), (v) => v === true, { timeout: 10000 });
    const attached = await chrome.evaluate(attach, `(async () => {
      const bytes = await (await fetch(${JSON.stringify(fixtureUrl)})).arrayBuffer();
      const file = new File([bytes], 'colors.mp4', { type: 'video/mp4' });
      const started = performance.now();
      const result = await window.__abchatAttachMediaFile(file);
      return { result, ms: Math.round(performance.now() - started), status: document.getElementById('media-status').textContent };
    })()`);
    const blobId = attached && attached.result && attached.result.blobId;
    check('the attach window stores the file and reports its blob id', Number(blobId) > 0, attached);
    const chip = await checkSoon('the chip reaches the panel in the tab, as a video with the blob id',
      () => inPanel(`const c = root.querySelector('.input-chips-row .ic.m-chip-video'); return c ? { refId: c.dataset.attachRefId, label: c.dataset.attachName, type: c.dataset.attachType } : null;`),
      (v) => !!v && Number(v.refId) === Number(blobId) && v.label === 'colors.mp4', { timeout: 10000 });
    void chip;
    const row = await chrome.evaluate(worker, `(async () => { const r = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(blobId) || 0}, { bytes: false }); return r ? { kind: r.kind, state: r.mediaState, media: Object.assign({}, r.media, { poster: r.media && r.media.poster ? r.media.poster.slice(0, 23) : '' }), size: r.size, dataUrl: r.dataUrl } : null; })()`);
    check('the row is a ready video with its length, size, sound and a poster, and no bytes of its own',
      row && row.kind === 'video' && row.state === 'ready' && Math.abs(row.media.duration - 12) < 0.2 && row.media.width === 640 && row.media.height === 360
        && row.media.hasAudio === true && row.media.poster === 'data:image/jpeg;base64,' && !row.dataUrl, row);
    const pendingAfterDraft = await waitUntil(() => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get(null, (all) => r(Object.keys(all).filter((k) => k.indexOf('abchat_media_pending:') === 0))))`), (v) => Array.isArray(v) && v.length === 0, { timeout: 5000 });
    check('the pending mark is cleared once the chip\'s draft holds the row', Array.isArray(pendingAfterDraft) && pendingAfterDraft.length === 0, pendingAfterDraft);

    // ---- The model is told about it ----
    const described = await chrome.evaluate(offscreen, `(async () => {
      const built = await ABChatAgent.contextBuilder.build([{ role: 'user', content: 'what is in this', chips: [{ type: 'video', label: 'colors.mp4', refId: ${Number(blobId) || 0} }] }], { model: 'test', toolsAvailable: false });
      const user = built.find((m) => m.role === 'user');
      return typeof user.content === 'string' ? user.content : user.content.map((p) => p.text || '').join('');
    })()`);
    check('the request describes the video by name, blob id, length, size and sound, and sends none of it',
      typeof described === 'string' && described.indexOf('<video name="colors.mp4" blob_id="' + blobId + '" duration="0:12" size="640x360" sound="yes" />') !== -1, described);

    // ---- look ----
    const look = (args, points) => chrome.evaluate(offscreen, `(async () => {
      const budget = ABChatAgent.fileViewRules.createBudget();
      const started = performance.now();
      const result = await ABChatAgent.executeTool('video', ${JSON.stringify(args)}, { iteration: 1, vision: true, viewBudget: budget });
      const ms = Math.round(performance.now() - started);
      const pictures = [];
      for (const picture of (result && result._viewImages) || []) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        const samples = ${JSON.stringify(points || [])}.map(([fx, fy]) => Array.from(context.getImageData(Math.floor(fx * bitmap.width), Math.floor(fy * bitmap.height), 1, 1).data.slice(0, 3)));
        pictures.push({ label: picture.label, origin: picture.origin, width: bitmap.width, height: bitmap.height, samples, url: picture.dataUrl });
      }
      const copy = Object.assign({}, result || {});
      delete copy._viewImages;
      return { ms, result: copy, pictures, budgetImages: budget.images };
    })()`);
    const four = await look({ operation: 'look', blob_id: blobId, at: [1, 3, 5, '0:07'] }, [[0.6, 0.6]]);
    (four.pictures || []).forEach((p, i) => save('video-look-' + (i + 1) + '.jpg', p.url));
    check('four moments come as four pictures of the video, each from its own time',
      four.result.ok === true && four.pictures.length === 4 && four.pictures.every((p) => p.origin === 'video')
        && JSON.stringify(four.pictures.map((p) => colourName(p.samples[0]))) === JSON.stringify(['red', 'green', 'blue', 'yellow']),
      { result: four.result, colours: (four.pictures || []).map((p) => p.samples && colourName(p.samples[0])) });
    check('a single frame keeps the video\'s own size when it is under the limit', four.pictures[0] && four.pictures[0].width === 640 && four.pictures[0].height === 360, four.pictures.map((p) => [p.width, p.height]));
    check('four pictures are counted against the reply', four.budgetImages === 4, four.budgetImages);
    const sheets = await look({ operation: 'look', blob_id: blobId, count: 12 });
    (sheets.pictures || []).forEach((p, i) => save('video-sheet-' + (i + 1) + '.jpg', p.url));
    check('twelve frames come on two contact sheets within 1500 pixels', sheets.result.ok === true && sheets.pictures.length === 2
      && sheets.pictures.every((p) => p.width <= 1500 && p.height <= 1500) && sheets.result.times.length === 12, { result: sheets.result, sizes: (sheets.pictures || []).map((p) => [p.width, p.height]) });
    check('a look takes under 10 seconds', sheets.ms < 10000, sheets.ms);
    const past = await look({ operation: 'look', blob_id: blobId, at: ['0:30'] });
    check('a time past the end is refused with the length', past.result.ok === false && /past the end \(0:12\)/.test(past.result.error || ''), past.result);


    // ---- transcribe, with the provider's answer stubbed ----
    // The speech-to-text request is caught in the offscreen document's fetch. Its body must carry the
    // sound as Opus in Ogg, and the answer's words must be saved with the file.
    await chrome.evaluate(offscreen, `(() => {
      window.__sttRequests = [];
      const realFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (String(url).indexOf('/audio/transcriptions') !== -1) {
          const body = JSON.parse(init.body);
          window.__sttRequests.push({ model: body.model, format: body.input_audio.format, bytes: Math.round(body.input_audio.data.length * 3 / 4), granularities: body.timestamp_granularities, oggHead: atob(body.input_audio.data.slice(0, 8)).slice(0, 4) });
          // window.__sttSilent stands in for a file in which nothing is said.
          const words = window.__sttSilent ? [] : [['Welcome', 0.3, 0.7], ['to', 0.8, 1.0], ['the', 1.05, 1.25], ['colour', 1.3, 1.8], ['test.', 1.85, 2.2], ['Blue', 4.2, 4.6], ['comes', 4.7, 5.0], ['now.', 5.1, 5.5]];
          return new Response(JSON.stringify({
            text: words.map((w) => w[0]).join(' '), language: 'english',
            words: words.map((w) => ({ word: w[0], start: w[1], end: w[2] })),
            segments: window.__sttSilent ? [] : [{ start: 0.3, end: 2.2, text: 'Welcome to the colour test.' }, { start: 4.2, end: 5.5, text: 'Blue comes now.' }],
            usage: { cost: 0.0012, seconds: 12 }
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return realFetch(url, init);
      };
      return true;
    })()`);
    const transcribe = (args, context) => chrome.evaluate(offscreen, `ABChatAgent.executeTool('video', ${JSON.stringify(args)}, Object.assign({ iteration: 2, apiKey: 'sk-or-test', vision: true, viewBudget: ABChatAgent.fileViewRules.createBudget() }, ${JSON.stringify(context || {})}))`);
    const noModel = await transcribe({ operation: 'transcribe', blob_id: blobId });
    check('with no speech-to-text model chosen, transcribe says where to pick one and sends nothing',
      noModel.ok === false && /Settings, Models, "Speech to text \(video\)"/.test(noModel.error || '') && (await chrome.evaluate(offscreen, 'window.__sttRequests.length')) === 0, noModel);
    const heard = await transcribe({ operation: 'transcribe', blob_id: blobId }, { transcriptionModel: 'openai/whisper-1' });
    const sttRequests = await chrome.evaluate(offscreen, 'window.__sttRequests');
    check('the sound goes in one request as mono Opus in Ogg, asking for word times',
      sttRequests.length === 1 && sttRequests[0].format === 'ogg' && sttRequests[0].oggHead === 'OggS' && sttRequests[0].bytes > 5000 && sttRequests[0].bytes < 200000
        && JSON.stringify(sttRequests[0].granularities) === '["word","segment"]' && sttRequests[0].model === 'openai/whisper-1', sttRequests);
    check('the transcript comes back with its times, and its cost is passed on',
      heard.ok === true && heard.text === '[0:00.3] Welcome to the colour test.\n[0:04.2] Blue comes now.' && heard.word_times === true && heard._usage && heard._usage.cost === 0.0012, heard);
    const again = await transcribe({ operation: 'transcribe', blob_id: blobId, from: '0:04' }, { transcriptionModel: 'openai/whisper-1' });
    check('a second call reads the saved transcript and sends nothing', again.ok === true && again.text === '[0:04.2] Blue comes now.' && !again._usage
      && (await chrome.evaluate(offscreen, 'window.__sttRequests.length')) === 1, again);
    const lookWithSpeech = await look({ operation: 'look', blob_id: blobId, at: [1] });
    check('a look adds what is said around its moments', lookWithSpeech.result.speech === '[0:00.3] Welcome to the colour test.', lookWithSpeech.result);

    // ---- make ----
    // An orange portrait image as a generated image row, and a plan of two clips and the image.
    const imageId = await chrome.evaluate(offscreen, `(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 400; canvas.height = 600;
      const context = canvas.getContext('2d');
      context.fillStyle = '#ff8800'; context.fillRect(0, 0, 400, 600);
      const row = await ABChatShared.panelDataRepo.createAttachmentBlob({ name: 'generated-image', kind: 'generated_image', mimeType: 'image/png', dataUrl: canvas.toDataURL('image/png'), size: 1000 });
      return row.id;
    })()`);
    const plan = {
      title: 'Colour reel',
      scenes: [
        { blob_id: blobId, from: 0, to: 2, fit: 'cover' },
        { blob_id: blobId, from: 4, to: 6, fit: 'blur', transition: 'fade' },
        { blob_id: imageId, duration: 2, motion: 'zoom_in' }
      ],
      texts: [{ text: 'Colour test', start: 0, end: 2, position: 'top' }]
    };
    const makeOnce = (planForMake) => chrome.evaluate(offscreen, `(async () => {
      const started = performance.now();
      const result = await ABChatAgent.executeTool('video', { operation: 'make', plan: ${JSON.stringify(planForMake)} }, { iteration: 3 });
      return { ms: Math.round(performance.now() - started), result };
    })()`);
    const badPlan = await makeOnce({ scenes: [{ blob_id: blobId, from: 13 }, { blob_id: 999999 }] });
    check('a plan with mistakes is refused with each one named', badPlan.result.ok === false && /scenes\[0\]: from \(0:13\) is past the end/.test(badPlan.result.error || '')
      && /scenes\[1\]: blob_id 999999 is not a file in this chat/.test(badPlan.result.error || ''), badPlan.result);
    const made = await makeOnce(plan);
    const madeResult = made.result || {};
    const outputId = madeResult.blob_id;
    check('make renders a 6-second 1080x1920 video with sound and captions, and lists it to be shown',
      madeResult.ok === true && madeResult.duration === '0:06' && madeResult.size === '1080x1920' && madeResult.sound === 'yes'
        && /caption groups drawn/.test(madeResult.captions || '') && Array.isArray(madeResult._mediaOutputs) && madeResult._mediaOutputs[0].blobId === outputId, madeResult);
    check('a 6-second render takes under 30 seconds', made.ms < 30000, made.ms);
    const outputRow = await chrome.evaluate(worker, `(async () => { const r = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(outputId) || 0}, { bytes: false }); return r ? { kind: r.kind, state: r.mediaState, name: r.name, size: r.size, media: Object.assign({}, r.media, { poster: r.media && r.media.poster ? r.media.poster.slice(0, 23) : '' }) } : null; })()`);
    check('the new file is a ready generated_video row with a poster, its bytes in file storage',
      outputRow && outputRow.kind === 'generated_video' && outputRow.state === 'ready' && outputRow.name === 'Colour reel.mp4' && outputRow.size > 20000
        && outputRow.media.videoCodec && outputRow.media.hasAudio === true && outputRow.media.poster === 'data:image/jpeg;base64,', outputRow);
    // Read the new file back: the frame at each scene's middle, the top band for the title, and the
    // lower band for the captions, which are white or yellow on red.
    const readBack = await chrome.evaluate(offscreen, `(async () => {
      const file = await ABChatShared.mediaFiles.getFile(${Number(outputId) || 0});
      const mb = ABChatShared.mediaProbe.mediabunny();
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      const sink = new mb.CanvasSink(track, { width: 270, height: 480, fit: 'fill' });
      const out = [];
      for await (const wrapped of sink.canvasesAtTimestamps([1, 3.5, 5])) {
        const canvas = document.createElement('canvas'); canvas.width = 270; canvas.height = 480;
        const context = canvas.getContext('2d');
        context.drawImage(wrapped.canvas, 0, 0);
        const middle = Array.from(context.getImageData(135, 240, 1, 1).data.slice(0, 3));
        const band = (y0, y1) => { const data = context.getImageData(0, Math.floor(y0 * 480), 270, Math.floor((y1 - y0) * 480)).data; let bright = 0; for (let i = 0; i < data.length; i += 4) if (data[i + 1] > 170) bright++; return bright; };
        out.push({ middle, captionPixels: band(0.68, 0.8), titlePixels: band(0.07, 0.17), url: canvas.toDataURL('image/jpeg', 0.85) });
      }
      const audio = await input.getPrimaryAudioTrack();
      const duration = await input.computeDuration();
      input.dispose();
      return { frames: out, hasAudio: !!audio, duration };
    })()`);
    (readBack.frames || []).forEach((f, i) => save('video-made-' + (i + 1) + '.jpg', f.url));
    const madeColours = (readBack.frames || []).map((f) => colourName(f.middle));
    check('the scenes are in order: red, then blue, then the orange image', madeColours[0] === 'red' && madeColours[1] === 'blue'
      && Math.abs(readBack.frames[2].middle[0] - 255) < 40 && Math.abs(readBack.frames[2].middle[1] - 136) < 45 && readBack.frames[2].middle[2] < 60, { colours: madeColours, middles: (readBack.frames || []).map((f) => f.middle) });
    check('the speech captions and the title are drawn on the first scene', readBack.frames[0] && readBack.frames[0].captionPixels > 150 && readBack.frames[0].titlePixels > 150,
      (readBack.frames || []).map((f) => ({ caption: f.captionPixels, title: f.titlePixels })));
    check('the title is gone after its end, and the image scene, which says nothing, has no captions',
      readBack.frames[2] && readBack.frames[2].titlePixels < 40 && readBack.frames[2].captionPixels < 400, (readBack.frames || []).map((f) => ({ caption: f.captionPixels, title: f.titlePixels })));
    check('the file reads back at 6 seconds with a sound track', readBack.hasAudio === true && Math.abs(readBack.duration - 6) < 0.2, readBack.duration);
    const lookAtMade = await look({ operation: 'look', blob_id: outputId, at: [1] });
    check('the new file can be looked at like an attached one', lookAtMade.result.ok === true && lookAtMade.pictures.length === 1 && lookAtMade.pictures[0].width === 720 && lookAtMade.pictures[0].height === 1280, lookAtMade.result);

    // ---- a dissolve ----
    // Red (0 to 2 s of the fixture) dissolves into blue (4 to 6 s): the two overlap by half a
    // second, so the video is 3.5 seconds and its frame at 1.75 s is red and blue mixed.
    const dissolved = await makeOnce({
      title: 'Dissolve test',
      scenes: [{ blob_id: blobId, from: 0, to: 2, fit: 'cover' }, { blob_id: blobId, from: 4, to: 6, fit: 'cover', transition: 'dissolve' }],
      captions: { source: 'none' }
    });
    check('a dissolve makes the video half a second shorter than its scenes', dissolved.result.ok === true && dissolved.result.duration === '0:03.5', dissolved.result);
    const dissolveFrames = await chrome.evaluate(offscreen, `(async () => {
      const file = await ABChatShared.mediaFiles.getFile(${Number(dissolved.result.blob_id) || 0});
      const mb = ABChatShared.mediaProbe.mediabunny();
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      const sink = new mb.CanvasSink(track, { width: 270, height: 480, fit: 'fill' });
      const out = [];
      for await (const wrapped of sink.canvasesAtTimestamps([1, 1.75, 3])) {
        const canvas = document.createElement('canvas'); canvas.width = 270; canvas.height = 480;
        const context = canvas.getContext('2d');
        context.drawImage(wrapped.canvas, 0, 0);
        out.push({ middle: Array.from(context.getImageData(135, 200, 1, 1).data.slice(0, 3)), url: canvas.toDataURL('image/jpeg', 0.85) });
      }
      const duration = await input.computeDuration();
      input.dispose();
      return { frames: out, duration };
    })()`);
    (dissolveFrames.frames || []).forEach((f, i) => save('video-dissolve-' + (i + 1) + '.jpg', f.url));
    const mid = (dissolveFrames.frames[1] || {}).middle || [0, 0, 0];
    check('the dissolve goes from red through a mix of the two to blue',
      colourName((dissolveFrames.frames[0] || {}).middle) === 'red' && mid[0] > 60 && mid[2] > 60 && colourName((dissolveFrames.frames[2] || {}).middle) === 'blue'
        && Math.abs(dissolveFrames.duration - 3.5) < 0.15, { middles: (dissolveFrames.frames || []).map((f) => f.middle), duration: dissolveFrames.duration });

    // ---- captions in a video that speaks follow the speech ----
    const textOverSpeech = await makeOnce({ scenes: [{ blob_id: blobId, from: 0, to: 2 }], captions: { source: 'text', lines: [{ text: 'Red', start: 0, end: 2 }] } });
    check('text captions over the speaking fixture are refused, naming the scene, and nothing is made',
      textOverSpeech.result.ok === false && /captions\.source "text" is only for a video nobody speaks in, and scenes\[0\] \(blob \d+\) speaks/.test(textOverSpeech.result.error || ''), textOverSpeech.result);
    // The dissolve's file, heard saying nothing: its empty transcript is saved, so a second call
    // sends nothing, and text captions are allowed over it.
    const silentId = Number(dissolved.result.blob_id) || 0;
    await chrome.evaluate(offscreen, 'window.__sttSilent = true; true');
    const sentBeforeSilent = await chrome.evaluate(offscreen, 'window.__sttRequests.length');
    const heardNothing = await transcribe({ operation: 'transcribe', blob_id: silentId }, { transcriptionModel: 'openai/whisper-1' });
    const heardNothingAgain = await transcribe({ operation: 'transcribe', blob_id: silentId }, { transcriptionModel: 'openai/whisper-1' });
    const sentForSilent = (await chrome.evaluate(offscreen, 'window.__sttRequests.length')) - sentBeforeSilent;
    await chrome.evaluate(offscreen, 'window.__sttSilent = false; true');
    check('a file heard saying nothing is saved as such, so asking again sends nothing',
      heardNothing.ok === true && /No speech was found/.test(heardNothing.note || '') && heardNothingAgain.ok === true && /No speech was found/.test(heardNothingAgain.note || '') && sentForSilent === 1,
      { heardNothing, heardNothingAgain, sentForSilent });
    const textOverSilent = await makeOnce({ title: 'Quiet', scenes: [{ blob_id: silentId, from: 0, to: 1 }], captions: { source: 'text', lines: [{ text: 'Quiet', start: 0, end: 1 }] } });
    check('text captions are allowed over a clip heard saying nothing', textOverSilent.result.ok === true && /1 caption group drawn/.test(textOverSilent.result.captions || ''), textOverSilent.result);

    // ---- reworded captions, which the user asks for: other words over the speech ----
    // White and highlight-yellow pixels in the caption band of a made file at one time.
    const captionColours = (blobIdForColours, atForColours) => chrome.evaluate(offscreen, `(async () => {
      const file = await ABChatShared.mediaFiles.getFile(${Number(blobIdForColours) || 0});
      const mb = ABChatShared.mediaProbe.mediabunny();
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      const sink = new mb.CanvasSink(track, { width: 540, height: 960, fit: 'fill' });
      const wrapped = await sink.getCanvas(${Number(atForColours)});
      const canvas = document.createElement('canvas'); canvas.width = 540; canvas.height = 960;
      const context = canvas.getContext('2d');
      context.drawImage(wrapped.canvas, 0, 0);
      const data = context.getImageData(0, Math.floor(0.66 * 960), 540, Math.floor(0.16 * 960)).data;
      let white = 0; let yellow = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 210 && data[i + 1] > 210 && data[i + 2] > 210) white++;
        else if (data[i] > 210 && data[i + 1] > 170 && data[i + 2] < 90) yellow++;
      }
      input.dispose();
      return { white, yellow, url: canvas.toDataURL('image/jpeg', 0.85) };
    })()`);
    const french = await makeOnce({ title: 'Reworded', scenes: [{ blob_id: blobId, from: 0, to: 2, fit: 'cover' }],
      captions: { source: 'text', reworded: true, lines: [{ text: 'Bienvenue au test', start: 0, end: 2 }] } });
    check('reworded captions go over the speaking fixture when the plan says so', french.result.ok === true, french.result);
    const frenchColours = await captionColours(french.result.blob_id, 1);
    const spokenColours = await captionColours(outputId, 1);
    save('video-reworded.jpg', frenchColours.url);
    save('video-spoken-captions.jpg', spokenColours.url);
    check('a reworded caption has no lit word, where a spoken caption has one',
      frenchColours.white > 300 && frenchColours.yellow < 40 && spokenColours.yellow > 150, { reworded: { white: frenchColours.white, yellow: frenchColours.yellow }, spoken: { white: spokenColours.white, yellow: spokenColours.yellow } });
    const sameWords = await makeOnce({ scenes: [{ blob_id: blobId, from: 0, to: 2 }],
      captions: { source: 'text', reworded: true, lines: [{ text: 'Welcome to the colour test!', start: 0, end: 2 }] } });
    check('a reworded line that is word for word what the fixture says is refused',
      sameWords.result.ok === false && /captions\.lines\[0\] \("Welcome to the colour test!"\) is what scenes\[0\] \(blob \d+\) says, word for word/.test(sameWords.result.error || ''), sameWords.result);

    // ---- motion graphics: a colour card, a slide, a wipe, typed text and a name banner ----
    // A black-to-white card slides out to the left as red comes in from the right (1.5 to 2 s),
    // then blue wipes over red from the left (3 to 3.5 s). "Typing test" types in over the card,
    // and a banner with a bar in the named colour cyan (#64D2FF) names someone over blue.
    const pixelsAt = (blobIdForPixels, timesForPixels) => chrome.evaluate(offscreen, `(async () => {
      const file = await ABChatShared.mediaFiles.getFile(${Number(blobIdForPixels) || 0});
      const mb = ABChatShared.mediaProbe.mediabunny();
      const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
      const track = await input.getPrimaryVideoTrack();
      const sink = new mb.CanvasSink(track, { width: 540, height: 960, fit: 'fill' });
      const out = [];
      for await (const wrapped of sink.canvasesAtTimestamps(${JSON.stringify(timesForPixels)})) {
        const canvas = document.createElement('canvas'); canvas.width = 540; canvas.height = 960;
        const context = canvas.getContext('2d');
        context.drawImage(wrapped.canvas, 0, 0);
        const at = (x, y) => Array.from(context.getImageData(Math.floor(x * 540), Math.floor(y * 960), 1, 1).data.slice(0, 3));
        const count = (x0, y0, x1, y1, test) => { const data = context.getImageData(Math.floor(x0 * 540), Math.floor(y0 * 960), Math.max(1, Math.floor((x1 - x0) * 540)), Math.max(1, Math.floor((y1 - y0) * 960))).data; let n = 0; for (let i = 0; i < data.length; i += 4) if (test(data[i], data[i + 1], data[i + 2])) n++; return n; };
        out.push({
          topLeft: at(0.03, 0.02), bottomRight: at(0.97, 0.98), left: at(0.2, 0.35), right: at(0.8, 0.35),
          typed: count(0, 0.44, 1, 0.56, (r, g, b) => r > 235 && g > 235 && b > 235),
          cyanBar: count(0.04, 0.78, 0.1, 0.97, (r, g, b) => r > 60 && r < 150 && g > 170 && b > 210),
          url: canvas.toDataURL('image/jpeg', 0.85)
        });
      }
      const duration = await input.computeDuration();
      input.dispose();
      return { frames: out, duration };
    })()`);
    const motionPlan = {
      title: 'Motion test',
      scenes: [
        { color: 'black', color2: 'white', duration: 2 },
        { blob_id: blobId, from: 0, to: 2, fit: 'cover', transition: 'slide' },
        { blob_id: blobId, from: 4, to: 6, fit: 'cover', transition: 'wipe' }
      ],
      captions: { source: 'none' },
      texts: [
        { text: 'Typing test', position: 'center', size: 'xlarge', animate: 'type', background: false, start: 0.2, end: 1.4 },
        { text: 'Ada Obi', subtitle: 'Head of Design', style: 'banner', accent: 'cyan', start: 3.6, end: 5 }
      ]
    };
    const motion = await makeOnce(motionPlan);
    check('a colour card, a slide and a wipe make a 5-second video, the two overlaps taken off its scenes', motion.result.ok === true && motion.result.duration === '0:05', motion.result);
    const motionFrames = await pixelsAt(motion.result.blob_id, [0.3, 1.0, 1.75, 2.6, 3.25, 4.5]);
    (motionFrames.frames || []).forEach((f, i) => save('video-motion-' + (i + 1) + '.jpg', f.url));
    const mf = motionFrames.frames || [];
    check('the colour card runs from black at the top left to white at the bottom right',
      mf[1] && colourName(mf[1].topLeft) === 'black' && colourName(mf[1].bottomRight) === 'white', mf[1] && { topLeft: mf[1].topLeft, bottomRight: mf[1].bottomRight });
    check('typed text shows a few letters first, then the whole line',
      mf[0] && mf[1] && mf[0].typed > 20 && mf[1].typed > mf[0].typed * 2, mf.slice(0, 2).map((f) => f.typed));
    check('halfway through the slide, the card is on the left and red has come in on the right',
      mf[2] && colourName(mf[2].left) !== 'red' && colourName(mf[2].right) === 'red' && colourName(mf[3].left) === 'red', mf.slice(2, 4).map((f) => ({ left: f.left, right: f.right })));
    check('halfway through the wipe, blue covers the left and red is still on the right',
      mf[4] && colourName(mf[4].left) === 'blue' && colourName(mf[4].right) === 'red', mf[4] && { left: mf[4].left, right: mf[4].right });
    check('the banner\'s cyan bar is drawn at the bottom left once it has slid in, and not before it starts',
      mf[5] && mf[5].cyanBar > 60 && mf[4].cyanBar < 5, mf.map((f) => f.cyanBar));

    // ---- recipe: the plan a made video was made from ----
    const recipe = (argsForRecipe) => chrome.evaluate(offscreen, `ABChatAgent.executeTool('video', ${JSON.stringify(argsForRecipe)}, { iteration: 4 })`);
    const motionRecipe = await recipe({ operation: 'recipe', blob_id: motion.result.blob_id });
    check('make saves the plan with the video and says so', motion.result.recipe === 'saved with the video', motion.result.recipe);
    check('recipe returns the plan as written and where each scene sits in the video',
      motionRecipe.ok === true && JSON.stringify(motionRecipe.plan) === JSON.stringify(motionPlan)
        && JSON.stringify(motionRecipe.timeline) === JSON.stringify([
          { scene: 0, at: '0:00', until: '0:02', color: '#000000' },
          { scene: 1, at: '0:01.5', until: '0:03.5', blob_id: blobId, from: '0:00', to: '0:02', transition: 'slide' },
          { scene: 2, at: '0:03', until: '0:05', blob_id: blobId, from: '0:04', to: '0:06', transition: 'wipe' }
        ]) && !motionRecipe.missing && !motionRecipe.problems && /Do not put this video in a scene/.test(motionRecipe.note || ''), motionRecipe);
    const lookAtMotion = await look({ operation: 'look', blob_id: motion.result.blob_id, at: [1] });
    check('a look at a made video says its plan can be read with recipe', /operation "recipe" returns the plan/.test(lookAtMotion.result.recipe || ''), lookAtMotion.result);
    const fixtureRecipe = await recipe({ operation: 'recipe', blob_id: blobId });
    check('an attached video has no recipe, and the refusal says why', fixtureRecipe.ok === false && /only a video made with make has one/.test(fixtureRecipe.error || ''), fixtureRecipe);
    // A source deleted since: the recipe still comes back, naming what is gone.
    const goneImageId = await chrome.evaluate(offscreen, `(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 300;
      const context = canvas.getContext('2d'); context.fillStyle = '#00ff00'; context.fillRect(0, 0, 200, 300);
      const row = await ABChatShared.panelDataRepo.createAttachmentBlob({ name: 'green', kind: 'generated_image', mimeType: 'image/png', dataUrl: canvas.toDataURL('image/png'), size: 500 });
      return row.id;
    })()`);
    const withGone = await makeOnce({ title: 'Green', scenes: [{ blob_id: goneImageId, duration: 1 }] });
    await chrome.evaluate(offscreen, `ABChatShared.panelDataRepo.deleteAttachmentBlob(${Number(goneImageId) || 0})`);
    const goneRecipe = await recipe({ operation: 'recipe', blob_id: withGone.result.blob_id });
    check('a recipe whose source is gone still comes back, naming the missing blob and why it cannot be made',
      goneRecipe.ok === true && JSON.stringify(goneRecipe.missing) === JSON.stringify([goneImageId]) && /is not a file in this chat/.test((goneRecipe.problems || []).join(' '))
        && /are no longer stored/.test(goneRecipe.note || ''), goneRecipe);
    // A video made before plans were saved has none.
    await chrome.evaluate(worker, `ABChatShared.panelDataRepo.updateMediaBlob(${Number(withGone.result.blob_id) || 0}, { media: { plan: null } })`);
    const oldRecipe = await recipe({ operation: 'recipe', blob_id: withGone.result.blob_id });
    check('a video made before plans were saved says so', oldRecipe.ok === false && /made before plans were saved/.test(oldRecipe.error || ''), oldRecipe);

    // ---- generate_clip from a video's frame, with OpenRouter stubbed ----
    // The model list and the job request are caught in the offscreen document's fetch; the job is
    // refused, so nothing is made, and the request's first frame is read back.
    await chrome.evaluate(offscreen, `(() => {
      window.__clipRequests = [];
      const before = window.fetch;
      window.fetch = async (url, init) => {
        const text = String(url);
        if (text.endsWith('/videos/models')) {
          // The list is cached for the run, so it holds the model used further down as well.
          return new Response(JSON.stringify({ data: [
            { id: 'test/video-model', name: 'Test video', supported_frame_images: ['first_frame'], supported_durations: [5], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true },
            { id: 'test/both-frames', name: 'Both frames', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [5], supported_aspect_ratios: ['16:9', '9:16'] }
          ] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (text.endsWith('/videos') && init && init.method === 'POST') {
          window.__clipRequests.push(JSON.parse(init.body));
          return new Response(JSON.stringify({ error: { message: 'stubbed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
        }
        return before(url, init);
      };
      return true;
    })()`);
    const clipFrom = (args) => chrome.evaluate(offscreen, `(async () => {
      const result = await ABChatAgent.executeTool('video', Object.assign({ operation: 'generate_clip', prompt: 'The colour changes', aspect_ratio: '16:9' }, ${JSON.stringify(args)}), { iteration: 5, apiKey: 'sk-or-test', videoModel: 'test/video-model' });
      const sent = window.__clipRequests[window.__clipRequests.length - 1] || null;
      const frame = sent && sent.frame_images && sent.frame_images[0];
      let picture = null;
      if (frame && frame.image_url && frame.image_url.url) {
        const bitmap = await createImageBitmap(await (await fetch(frame.image_url.url)).blob());
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d');
        context.drawImage(bitmap, 0, 0);
        picture = { type: frame.frame_type, head: frame.image_url.url.slice(0, 23), width: bitmap.width, height: bitmap.height, middle: Array.from(context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height * 0.3), 1, 1).data.slice(0, 3)) };
      }
      return { result, sent: window.__clipRequests.length, picture };
    })()`);
    const fromEnd = await clipFrom({ image_blob_id: blobId });
    check('a clip started from a video sends its last frame, the cyan end of the fixture, as a JPEG first frame at the video\'s size',
      fromEnd.picture && fromEnd.picture.type === 'first_frame' && fromEnd.picture.head === 'data:image/jpeg;base64,' && fromEnd.picture.width === 640 && fromEnd.picture.height === 360
        && colourName(fromEnd.picture.middle) === 'cyan' && /stubbed/.test(fromEnd.result.error || ''), fromEnd);
    const fromMiddle = await clipFrom({ image_blob_id: blobId, image_at: '5' });
    check('image_at starts it from that moment instead, the blue at 5 seconds', fromMiddle.picture && colourName(fromMiddle.picture.middle) === 'blue', fromMiddle);
    const sentBefore = fromMiddle.sent;
    const pastEnd = await clipFrom({ image_blob_id: blobId, image_at: '0:30' });
    check('an image_at past the end is refused with the length, and nothing is sent',
      pastEnd.result.ok === false && /image_at \(0:30\) is past the end of blob \d+ \(0:12\)/.test(pastEnd.result.error || '') && pastEnd.sent === sentBefore, pastEnd.result);

    // ---- generate_clip ending on a frame, and made from references ----
    // The second stubbed model, test/both-frames, takes both frames. Each picture sent is read back
    // by its colour. The first model's provider refuses references at submit, as Veo's and Runway's
    // did in testing.
    await chrome.evaluate(offscreen, `(() => {
      const before = window.fetch;
      window.fetch = async (url, init) => {
        if (String(url).endsWith('/videos') && init && init.method === 'POST') {
          const body = JSON.parse(init.body);
          window.__clipRequests.push(body);
          if (body.input_references && body.model === 'test/video-model') {
            return new Response(JSON.stringify({ error: { message: 'the provider integration for model "test/video-model" does not support image input references' } }), { status: 400, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({ error: { message: 'stubbed' } }), { status: 400, headers: { 'content-type': 'application/json' } });
        }
        return before(url, init);
      };
      return true;
    })()`);
    const clipWith = (args, modelForClip) => chrome.evaluate(offscreen, `(async () => {
      const result = await ABChatAgent.executeTool('video', Object.assign({ operation: 'generate_clip', prompt: 'The colour changes', aspect_ratio: '16:9' }, ${JSON.stringify(args)}), { iteration: 5, apiKey: 'sk-or-test', videoModel: ${JSON.stringify(modelForClip)} });
      const sent = window.__clipRequests[window.__clipRequests.length - 1] || null;
      const colourOf = async (url) => {
        const bitmap = await createImageBitmap(await (await fetch(url)).blob());
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0);
        return Array.from(context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height * 0.3), 1, 1).data.slice(0, 3));
      };
      const frames = [];
      for (const frame of (sent && sent.frame_images) || []) frames.push({ type: frame.frame_type, middle: await colourOf(frame.image_url.url) });
      const references = [];
      for (const reference of (sent && sent.input_references) || []) references.push(await colourOf(reference.image_url.url));
      return { result, sent: window.__clipRequests.length, frames, references, hasBoth: !!(sent && sent.frame_images && sent.input_references) };
    })()`);
    const middleSwap = await clipWith({ image_blob_id: blobId, image_at: '5', end_blob_id: blobId, end_at: '9' }, 'test/both-frames');
    check('a clip in the middle starts on one frame of the source and ends on a later one: blue at 5 seconds, magenta at 9',
      middleSwap.frames.length === 2 && middleSwap.frames[0].type === 'first_frame' && colourName(middleSwap.frames[0].middle) === 'blue'
        && middleSwap.frames[1].type === 'last_frame' && colourName(middleSwap.frames[1].middle) === 'magenta' && /stubbed/.test(middleSwap.result.error || ''), middleSwap);
    const intoVideo = await clipWith({ end_blob_id: blobId }, 'test/both-frames');
    check('end_blob_id with a video and no end_at ends the clip on its first frame, the red',
      intoVideo.frames.length === 1 && intoVideo.frames[0].type === 'last_frame' && colourName(intoVideo.frames[0].middle) === 'red', intoVideo);
    const sentBeforeRefusals = intoVideo.sent;
    const noLastFrame = await clipWith({ image_blob_id: blobId, end_blob_id: blobId, end_at: '9' }, 'test/video-model');
    check('a model that cannot end on a frame is refused before anything is sent, naming a model that can',
      noLastFrame.result.ok === false && /This model cannot end a clip on an image\. Models that can, under Settings, Models, "Video clips": Both frames/.test(noLastFrame.result.error || '') && noLastFrame.sent === sentBeforeRefusals, noLastFrame.result);
    const matched = await clipWith({ references: [{ blob_id: blobId, at: '3' }, { blob_id: blobId, at: '11' }] }, 'test/both-frames');
    check('references from a video send its frames at their moments, green at 3 seconds and cyan at 11, with no frame',
      matched.references.length === 2 && colourName(matched.references[0]) === 'green' && colourName(matched.references[1]) === 'cyan' && matched.frames.length === 0 && !matched.hasBoth, matched);
    const sentBeforeReferenceChecks = matched.sent;
    const refWithoutAt = await clipWith({ references: [{ blob_id: blobId }] }, 'test/both-frames');
    check('a reference from a video without its moment is refused before anything is sent',
      refWithoutAt.result.ok === false && /references\[0\]\.at is needed with a video/.test(refWithoutAt.result.error || '') && refWithoutAt.sent === sentBeforeReferenceChecks, refWithoutAt.result);
    const refWithFrame = await clipWith({ image_blob_id: blobId, references: [{ blob_id: blobId, at: '3' }] }, 'test/both-frames');
    check('references with a start frame are refused before anything is sent',
      refWithFrame.result.ok === false && /references cannot be sent with image_blob_id or end_blob_id/.test(refWithFrame.result.error || '') && refWithFrame.sent === sentBeforeReferenceChecks, refWithFrame.result);
    const refRefused = await clipWith({ references: [{ blob_id: blobId, at: '3' }] }, 'test/video-model');
    check('a provider that takes no references refuses at submit, and the result says nothing was billed and what to offer',
      refRefused.result.ok === false && /does not support image input references/.test(refRefused.result.error || '') && /nothing was billed/.test(refRefused.result.error || '') && /image_blob_id/.test(refRefused.result.error || ''), refRefused.result);

    // ---- page_look and page_seek on the video in the tab ----
    // The worker keeps a chat's tab once it has seen it, so each tab is driven as its own chat.
    const pageVideoOn = (tabIdForCall, args) => chrome.evaluate(offscreen, `(async () => {
      const delegate = (argsForTab) => new Promise((resolve) => chrome.runtime.sendMessage({
        action: 'delegatePageTool', tool: '__page_video__', args: argsForTab, chatId: ${JSON.stringify(tabIdForCall)}, targetTabId: ${JSON.stringify(tabIdForCall)}
      }, (response) => {
        if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
        resolve(response && response.ok === true ? response.result : ((response && response.result) || { ok: false, error: (response && response.error) || 'no answer' }));
      }));
      const result = await ABChatAgent.executeTool('video', ${JSON.stringify(args)}, { iteration: 4, vision: true, viewBudget: ABChatAgent.fileViewRules.createBudget(), pageVideo: delegate });
      const pictures = [];
      for (const picture of (result && result._viewImages) || []) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0);
        pictures.push({ width: bitmap.width, height: bitmap.height, sample: Array.from(context.getImageData(Math.floor(bitmap.width * 0.6), Math.floor(bitmap.height * 0.6), 1, 1).data.slice(0, 3)), url: picture.dataUrl });
      }
      const copy = Object.assign({}, result || {});
      delete copy._viewImages;
      return { result: copy, pictures };
    })()`);
    const pageVideo = (args) => pageVideoOn(tabId, args);
    const player = () => chrome.evaluate(page, `(() => { const v = document.getElementById('lesson'); return { time: Math.round(v.currentTime * 10) / 10, paused: v.paused, ready: v.readyState }; })()`);
    await waitUntil(player, (v) => v && v.ready >= 1, { timeout: 10000 });
    await chrome.evaluate(page, `(async () => { const v = document.getElementById('lesson'); v.currentTime = 2.5; await new Promise((r) => v.addEventListener('seeked', r, { once: true })); return 1; })()`);
    const pageLook = await pageVideo({ operation: 'page_look', at: [1, 5] });
    (pageLook.pictures || []).forEach((p, i) => save('video-page-look-' + (i + 1) + '.jpg', p.url));
    check('page_look shows the page\'s video at the times asked for', pageLook.result.ok === true
      && JSON.stringify((pageLook.pictures || []).map((p) => colourName(p.sample))) === JSON.stringify(['red', 'blue']), { result: pageLook.result, colours: (pageLook.pictures || []).map((p) => colourName(p.sample)) });
    check('page_look names the video and puts the player back where it was, paused', pageLook.result.video && pageLook.result.video.title === 'Colour lesson'
      && pageLook.result.video.duration === 12 && /put back at 2.5 s, paused/.test(pageLook.result.player || ''), pageLook.result);
    const afterLook = await player();
    check('the player is at 2.5 s and paused after the look', afterLook.time === 2.5 && afterLook.paused === true, afterLook);
    await chrome.evaluate(page, `document.getElementById('lesson').play().then(() => 1)`);
    const playingLook = await pageVideo({ operation: 'page_look', at: ['0:09'] });
    const afterPlayingLook = await player();
    check('a look at a playing video plays it again afterwards', playingLook.result.ok === true && colourName((playingLook.pictures[0] || {}).sample) === 'magenta'
      && afterPlayingLook.paused === false, { result: playingLook.result, after: afterPlayingLook });
    await chrome.evaluate(page, `(() => { document.getElementById('lesson').pause(); return 1; })()`);
    const nowLook = await pageVideo({ operation: 'page_look' });
    check('with no times, page_look shows the frame showing now', nowLook.result.ok === true && nowLook.pictures.length === 1 && nowLook.result.times.length === 1, nowLook.result);
    const seek = await pageVideo({ operation: 'page_seek', at: ['0:11'] });
    const afterSeek = await player();
    check('page_seek moves the player and leaves it there', seek.result.ok === true && afterSeek.time === 11, { result: seek.result, after: afterSeek });
    const tooMany = await pageVideo({ operation: 'page_seek', at: ['0:01', '0:02'] });
    check('page_seek takes exactly one time', tooMany.result.ok === false && /exactly one time/.test(tooMany.result.error || ''), tooMany.result);
    await chrome.evaluate(page, `(() => { document.getElementById('player').classList.add('ad-showing'); return 1; })()`);
    const duringAd = await pageVideo({ operation: 'page_look', at: [1] });
    check('page_look refuses while an ad is playing', duringAd.result.ok === false && /An ad is playing/.test(duringAd.result.error || ''), duringAd.result);
    await chrome.evaluate(page, `(() => { document.getElementById('player').classList.remove('ad-showing'); return 1; })()`);

    // ---- A player embedded from another origin, and one inside a shadow root ----
    // video-embed.html on 127.0.0.1 shows a small preview <video> and, bigger, a lesson player in a
    // frame served as localhost, as a YouTube or Vimeo embed sits on a course page.
    const embedUrl = urls.feed.replace('/feed.html', '/video-embed.html');
    const embedPort = new URL(embedUrl).port;
    await openPage(ext, embedUrl);
    const embedTabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(embedUrl)})); return tab ? tab.id : null; })()`);
    const embedNow = await waitUntil(() => pageVideoOn(embedTabId, { operation: 'page_look' }),
      (v) => v && v.result && v.result.ok === true && v.result.video && v.result.video.in_frame, { timeout: 20000 });
    check('page_look finds the lesson in the frame, the biggest video, and names the frame\'s site',
      !!embedNow && embedNow.result.video.in_frame === 'localhost:' + embedPort && embedNow.result.video.index === 0 && embedNow.result.video.videos_on_page === 2
      && embedNow.result.video.title === 'Embedded colour lesson', embedNow && embedNow.result);
    const embedLook = await pageVideoOn(embedTabId, { operation: 'page_look', at: [5, 7] });
    (embedLook.pictures || []).forEach((p, i) => save('video-embed-look-' + (i + 1) + '.jpg', p.url));
    check('page_look reads frames from the embedded player at the times asked for',
      embedLook.result.ok === true && JSON.stringify((embedLook.pictures || []).map((p) => colourName(p.sample))) === JSON.stringify(['blue', 'yellow'])
      && /put back at 0 s, paused/.test(embedLook.result.player || ''), { result: embedLook.result, colours: (embedLook.pictures || []).map((p) => colourName(p.sample)) });
    const embedSeek = await pageVideoOn(embedTabId, { operation: 'page_seek', at: ['0:09'] });
    const embedAfterSeek = await pageVideoOn(embedTabId, { operation: 'page_look' });
    check('page_seek moves the embedded player and leaves it there',
      embedSeek.result.ok === true && embedSeek.result.video && embedSeek.result.video.in_frame === 'localhost:' + embedPort
      && embedAfterSeek.result.video && embedAfterSeek.result.video.current_time === 9 && colourName((embedAfterSeek.pictures[0] || {}).sample) === 'magenta',
      { seek: embedSeek.result, after: embedAfterSeek.result });
    const embedPreview = await pageVideoOn(embedTabId, { operation: 'page_look', video_index: 1, at: [3] });
    check('video_index 1 is the smaller preview on the page itself, with no frame named',
      embedPreview.result.ok === true && embedPreview.result.video.index === 1 && !embedPreview.result.video.in_frame
      && colourName((embedPreview.pictures[0] || {}).sample) === 'green', { result: embedPreview.result, colours: (embedPreview.pictures || []).map((p) => colourName(p.sample)) });
    const embedPastEnd = await pageVideoOn(embedTabId, { operation: 'page_look', video_index: 2 });
    check('a video_index past the page\'s videos is refused with the count', embedPastEnd.result.ok === false && /from 0 to 1; there are 2 videos/.test(embedPastEnd.result.error || ''), embedPastEnd.result);

    const shadowUrl = urls.feed.replace('/feed.html', '/video-shadow.html');
    await openPage(ext, shadowUrl);
    const shadowTabId = await chrome.evaluate(worker, `(async () => { const tabs = await chrome.tabs.query({}); const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(shadowUrl)})); return tab ? tab.id : null; })()`);
    const shadowLook = await waitUntil(() => pageVideoOn(shadowTabId, { operation: 'page_look', at: [3] }),
      (v) => v && v.result && v.result.ok === true, { timeout: 15000 });
    check('page_look finds a player inside a web component\'s shadow root',
      !!shadowLook && colourName((shadowLook.pictures[0] || {}).sample) === 'green' && shadowLook.result.video.title === 'Lesson in a player component',
      shadowLook && { result: shadowLook.result, colours: (shadowLook.pictures || []).map((p) => colourName(p.sample)) });

    // ---- The player page ----
    const playerTarget = (await chrome.send('Target.createTarget', { url: 'chrome-extension://' + ext.extId + '/media/player.html?id=' + blobId })).result.targetId;
    const playerPage = await chrome.attach(playerTarget);
    const playerState = await waitUntil(() => chrome.evaluate(playerPage, `(() => { const v = document.querySelector('#player-stage video'); const a = document.getElementById('player-download'); return v ? { ready: v.readyState, duration: Math.round(v.duration), href: a.getAttribute('href').slice(0, 5), download: a.getAttribute('download'), lines: document.querySelectorAll('#player-transcript-list li').length, name: document.getElementById('player-name').textContent } : null; })()`),
      (v) => !!v && v.ready >= 1, { timeout: 10000 });
    check('the player plays the stored file from file storage, with a Download link and the transcript',
      playerState && playerState.duration === 12 && playerState.href === 'blob:' && playerState.download === 'colors.mp4' && playerState.lines === 2 && playerState.name === 'colors.mp4', playerState);
    await chrome.send('Target.closeTarget', { targetId: playerTarget });


    // ---- One agent run: the guide, then make, then a reply ----
    // The stubbed model reads the guide, makes a 2-second video from the attached file, and answers.
    // The loop saves the result without the private list of outputs, saves the chat message that
    // shows the file, clears the pending mark, and the panel draws the card.
    await chrome.evaluate(offscreen, `(() => {
      window.__videoRequests = [];
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        window.__videoRequests.push(messages);
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i--) { if (messages[i].role === 'user') { lastUser = i; break; } }
        const toolsAfter = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        const call = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        if (toolsAfter === 0) return call('guide1', 'skill', { operation: 'read', slug: 'builtin-video' });
        if (toolsAfter === 1) return call('make1', 'video', { operation: 'make', plan: { title: 'Short reel', scenes: [{ blob_id: ${Number(blobId) || 0}, from: 2, to: 4, fit: 'cover' }], captions: { source: 'none' } } });
        return { message: { role: 'assistant', content: 'Your reel is ready.' }, usage: null };
      };
      return true;
    })()`);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'make a short reel from this'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await inPanel(`root.querySelector('.send-btn').click(); return 1;`);
    const chatMessages = () => chrome.evaluate(worker, `(async () => {
      const chats = await ABChatShared.panelDataRepo.listChats();
      const mine = chats.find((c) => c.title === 'make a short reel from this');
      if (!mine) return [];
      const chat = await ABChatShared.panelDataRepo.getChat(mine.id);
      return (chat.messages || []).map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 600) : '', md: String(m.md || '').slice(0, 200), displayOnly: !!m.displayOnly, tool: m.tool_calls && m.tool_calls[0] ? m.tool_calls[0].function.name : '' }));
    })()`);
    const runMessages = await checkSoon('the run ends with the reply', chatMessages, (v) => Array.isArray(v) && v.some((m) => m.role === 'assistant' && m.content === 'Your reel is ready.'), { timeout: RUN_TIMEOUT_MS });
    const makeResultMessage = (runMessages || []).find((m) => m.role === 'tool' && m.content.indexOf('"Short reel.mp4"') !== -1);
    check('the saved make result names the new file and carries no private fields', !!makeResultMessage && makeResultMessage.content.indexOf('_mediaOutputs') === -1
      && makeResultMessage.content.indexOf('_usage') === -1, makeResultMessage);
    const display = (runMessages || []).find((m) => m.displayOnly && /^\[Short reel\.mp4\]\(#abchat-mediablob-\d+\)$/.test(m.md));
    check('a display message links the new file', !!display, runMessages);
    const reelId = display ? Number(/(\d+)\)$/.exec(display.md)[1]) : 0;
    const pendingAfterRun = await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get(null, (all) => r(Object.keys(all).filter((k) => k.indexOf('abchat_media_pending:') === 0))))`);
    check('the new file\'s pending mark is cleared once its message is saved', Array.isArray(pendingAfterRun) && pendingAfterRun.indexOf('abchat_media_pending:' + reelId) === -1, pendingAfterRun);
    const thirdRequest = await chrome.evaluate(offscreen, `JSON.stringify((window.__videoRequests[2] || []).filter((m) => m.role === 'tool').map((m) => m.content))`);
    check('the next request shows the model the file\'s link in the make result', typeof thirdRequest === 'string' && thirdRequest.indexOf('#abchat-mediablob-' + reelId) !== -1, thirdRequest && thirdRequest.slice(0, 600));
    const card = await checkSoon('the chat shows a card for the file with its length and size', () => inPanel(`const c = root.querySelector('.gen-media-card[data-media-blob-id="${reelId}"]'); if (!c) return null; return { name: c.querySelector('.gen-media-name').textContent, meta: c.querySelector('.gen-media-meta').textContent, poster: !!c.querySelector('.gen-media-poster img'), play: !!c.querySelector('[data-action="media-open-player"]'), download: !!c.querySelector('[data-action="media-download"]') };`),
      (v) => !!v && v.name === 'Short reel.mp4' && /^0:02 · 1080x1920 · /.test(v.meta) && v.poster && v.play && v.download, { timeout: 10000 });
    void card;
    // The video chip had no colour of its own, so it showed with a transparent border on the
    // bubble's own background.
    const sentChip = await inPanel(`const c = root.querySelector('.msg-chips .m-chip.m-chip-video'); if (!c) return null; const s = getComputedStyle(c); const b = getComputedStyle(c.closest('.msg-bubble, .msg-user, .msg') || c.parentElement); return { border: s.borderTopColor, width: s.borderTopWidth, background: s.backgroundColor, bubble: b.backgroundColor };`);
    check('the sent video chip has a visible border and a background of its own',
      !!sentChip && sentChip.width === '1px' && !/rgba\(0, 0, 0, 0\)|transparent/.test(sentChip.border) && sentChip.background !== sentChip.bubble, sentChip);
    // Play opens the player in a new tab.
    const tabsBefore = (await chrome.send('Target.getTargets')).result.targetInfos.filter((t) => t.url.indexOf('/media/player.html?id=' + reelId) !== -1).length;
    await inPanel(`root.querySelector('.gen-media-card[data-media-blob-id="${reelId}"] [data-action="media-open-player"]').click(); return 1;`);
    const playerOpened = await waitUntil(async () => (await chrome.send('Target.getTargets')).result.targetInfos.filter((t) => t.url.indexOf('/media/player.html?id=' + reelId) !== -1).length, (n) => n > tabsBefore, { timeout: 8000 });
    check('Play opens the player for the file', playerOpened > tabsBefore, playerOpened);
    if (shotsDir) {
      await activateTab(ext, videoPageUrl);
      await wait(400);
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot && shot.result && shot.result.data) writeFileSync(join(shotsDir, 'video-chat-card-1400.png'), Buffer.from(shot.result.data, 'base64'));
    }

    // ---- Choosing a clip model: the chooser in Settings, and the switch under a reply ----
    // Checked against copies with one guard removed each: without the trusted-click check in
    // pickVideoModelForPanelRuntime both script-click checks fail, and without the worker's sender
    // check on mediaModelNote the panel's note is taken and the note check fails.
    // Play left the player tab in front, and a tab behind it gives the panel no layout, so a real
    // click on a row finds nothing to press. Without this the part below passed only with
    // ABCHAT_TEST_SHOTS set, whose screenshot above brings the page forward.
    await activateTab(ext, videoPageUrl);
    // The references sent to test/video-model above were refused at submit, so the video tool told
    // the worker. The worker's list is seeded from a small catalog, so the chooser shows these
    // models without asking OpenRouter.
    const notesAfterClips = await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get('abchat_video_model_notes', (v) => r(v.abchat_video_model_notes || null)))`);
    check('a provider that refused references is noted as refusing pictures of people, and a job refused for another reason is not noted',
      !!notesAfterClips && !!notesAfterClips['test/video-model'] && notesAfterClips['test/video-model'].pictures === 'refused' && !notesAfterClips['test/both-frames'], notesAfterClips);
    const noteFromPanel = await inPanel(`return await new Promise((r) => chrome.runtime.sendMessage({ action: 'mediaModelNote', model: 'test/both-frames', pictures: 'accepted' }, (v) => r(v || null)));`);
    check('a note sent from a page\'s panel is refused; only the video tool writes them', !!noteFromPanel && noteFromPanel.ok === false && /Not allowed/.test(noteFromPanel.error || ''), noteFromPanel);
    const chooserCatalog = [
      { id: 'test/video-model', name: 'Test video', supported_frame_images: ['first_frame'], supported_durations: [5], supported_resolutions: ['720p'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true, pricing_skus: { duration_seconds_720p: '0.03' } },
      { id: 'test/both-frames', name: 'Both frames', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [4, 6, 8], supported_resolutions: ['720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16'], pricing_skus: { duration_seconds_without_audio_720p: '0.05', duration_seconds_with_audio_720p: '0.08' } },
      { id: 'alibaba/wan-3.0', name: 'Alibaba: Wan 3.0', description: 'Wan 3.0 is a video generation model from Alibaba for text-to-video, image-to-video, and reference-guided video generation. More.', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [2, 5, 10, 30], supported_resolutions: ['480p', '720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true, pricing_skus: { duration_seconds_480p: '0.05', duration_seconds_720p: '0.1' } },
      { id: 'runway/gen-4.5', name: 'Runway: Gen-4.5', supported_frame_images: ['first_frame'], supported_durations: [2, 10], supported_resolutions: ['720p'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: false, pricing_skus: { cents_per_second_output: '12' } },
      { id: 'bytedance/seedance-2.0', name: 'ByteDance: Seedance 2.0', supported_frame_images: ['first_frame', 'last_frame'], supported_durations: [4, 15], supported_resolutions: ['480p', '720p', '1080p', '4K'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true, pricing_skus: { video_tokens: '0.000007' } },
      { id: 'vendor/needs-image', name: 'Needs an image', supported_durations: [5], required_input_modalities: ['text', 'image'], pricing_skus: { cents_per_second: '1' } }
    ];
    const seededCount = await chrome.evaluate(worker, `(async () => {
      const options = ABChatAgent.videoRules.videoModelOptions(${JSON.stringify(chooserCatalog)});
      const notes = await new Promise((r) => chrome.storage.local.get('abchat_video_model_notes', (v) => r(v.abchat_video_model_notes || {})));
      notes['alibaba/wan-3.0'] = { pictures: 'accepted', at: new Date().toISOString() };
      await chrome.storage.local.set({ abchat_media_model_cache_v3: { video: { at: Date.now(), options } }, abchat_video_model_notes: notes, abchat_selected_video_model: 'test/video-model' });
      return options.length;
    })()`);
    check('the chooser is offered only models that make a clip from a prompt alone', seededCount === 5, seededCount);

    // The agent asks for a clip that ends on a frame, with a model that can't, and says so.
    await chrome.evaluate(offscreen, `(() => {
      ABChatAgent.client.streamCompletion = async function (params) {
        const messages = params.messages;
        let lastUser = -1;
        for (let i = messages.length - 1; i >= 0; i--) { if (messages[i].role === 'user') { lastUser = i; break; } }
        const toolsAfter = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        const call = (id, name, args) => ({ message: { role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, usage: null });
        if (toolsAfter === 0) return call('clip-mid', 'video', { operation: 'generate_clip', prompt: 'The colour changes', aspect_ratio: '16:9', image_blob_id: ${Number(blobId) || 0}, image_at: '5', end_blob_id: ${Number(blobId) || 0}, end_at: '9' });
        return { message: { role: 'assistant', content: 'Test video can\\'t end a clip on a frame, so the middle can\\'t join the footage after it. Pick a model that can with a button below, then ask me again.' }, usage: null };
      };
      return true;
    })()`);
    await inPanel(`const ta = root.querySelector('.chat-textarea'); ta.value = 'replace 0:05 to 0:09 with a new clip'; ta.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    await inPanel(`root.querySelector('.send-btn').click(); return 1;`);
    const choiceRow = await checkSoon('the reply to a clip the model could not end on a frame offers models that can, cheapest first, and a way to compare them',
      () => inPanel(`const r = root.querySelector('.msg-model-choice[data-model-need="end_frame"]'); if (!r || r.hidden) return null; return { text: (r.querySelector('.mmc-text') || {}).textContent || '', buttons: Array.from(r.querySelectorAll('button')).map((b) => b.textContent) };`),
      (v) => !!v && v.text === 'Test video can\'t end a clip on a frame. Switch to one that can:' && JSON.stringify(v.buttons) === JSON.stringify(['Use Both frames · $0.05/s', 'Use Alibaba: Wan 3.0 · $0.10/s', 'Compare models']), { timeout: RUN_TIMEOUT_MS });
    void choiceRow;
    if (shotsDir) {
      await inPanel(`const r = root.querySelector('.msg-model-choice'); if (r) r.scrollIntoView({ block: 'center' }); return 1;`);
      await wait(300);
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot && shot.result && shot.result.data) writeFileSync(join(shotsDir, 'video-model-switch-row.png'), Buffer.from(shot.result.data, 'base64'));
    }
    const storedVideoModel = () => chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.get('abchat_selected_video_model', (v) => r(v.abchat_selected_video_model || '')))`);
    await inPanel(`root.querySelector('[data-action="use-video-model"]').click(); return 1;`);
    await wait(400);
    check('a click from a script on Use does not change the billed model', (await storedVideoModel()) === 'test/video-model', await storedVideoModel());
    // Compare opens Settings at the chooser, showing only models that can end on a frame.
    await inPanel(`root.querySelector('[data-action="compare-video-models"]').click(); return 1;`);
    const compared = await checkSoon('Compare opens Settings at the chooser with "Continue or change clips" on, listing only models that end on a frame',
      () => inPanel(`const v = root.getElementById('view-settings'); const c = root.getElementById('settings-video-model-chooser'); if (!v || v.classList.contains('hidden') || !c) return null; const panel = c.querySelector('.vmc-panel'); return { open: !!panel && !panel.hidden, goals: Array.from(c.querySelectorAll('[data-action="toggle-video-model-goal"]')).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.goal), rows: Array.from(c.querySelectorAll('.vmc-item')).map((b) => b.dataset.videoModelId), count: (c.querySelector('.vmc-count') || {}).textContent };`),
      (v) => !!v && v.open && JSON.stringify(v.goals) === '["continue"]' && JSON.stringify(v.rows) === JSON.stringify(['', 'test/both-frames', 'alibaba/wan-3.0', 'bytedance/seedance-2.0']) && v.count === '3 of 5 models', { timeout: 8000 });
    void compared;
    if (shotsDir) {
      const shootChooser = async (nameForShot) => {
        await inPanel(`const c = root.getElementById('settings-video-model-row'); if (c) c.scrollIntoView({ block: 'start' }); return 1;`);
        await wait(350);
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot && shot.result && shot.result.data) writeFileSync(join(shotsDir, nameForShot), Buffer.from(shot.result.data, 'base64'));
      };
      await shootChooser('video-model-chooser-continue.png');
    }
    // "Keep a person the same" leaves out the model that refused pictures, and keeps untried ones.
    await inPanel(`root.querySelector('[data-action="toggle-video-model-goal"][data-goal="continue"]').click(); root.querySelector('[data-action="toggle-video-model-goal"][data-goal="person"]').click(); return 1;`);
    const personRows = await inPanel(`return Array.from(root.querySelectorAll('#settings-video-model-chooser .vmc-item')).map((b) => ({ id: b.dataset.videoModelId, tags: Array.from(b.querySelectorAll('.vmc-tag')).map((t) => t.textContent) }));`);
    check('"Keep a person the same" leaves out the model that refused pictures, and marks the one that took them',
      Array.isArray(personRows) && JSON.stringify(personRows.map((r) => r.id)) === JSON.stringify(['', 'test/both-frames', 'alibaba/wan-3.0', 'runway/gen-4.5', 'bytedance/seedance-2.0'])
        && personRows[2].tags.indexOf('Took pictures of people') !== -1 && personRows[1].tags.indexOf('Pictures of people untried') !== -1, personRows);
    // Search narrows the list as the user types, and keeps the box and its focus.
    await inPanel(`const s = root.querySelector('#settings-video-model-chooser .vmc-search'); s.focus(); s.value = 'wan'; s.dispatchEvent(new Event('input', { bubbles: true })); return 1;`);
    const searched = await inPanel(`const s = root.querySelector('#settings-video-model-chooser .vmc-search'); return { rows: Array.from(root.querySelectorAll('#settings-video-model-chooser .vmc-item')).map((b) => b.dataset.videoModelId), focused: root.activeElement === s, value: s.value };`);
    check('search narrows the list and keeps the box focused with its text', !!searched && JSON.stringify(searched.rows) === '["","alibaba/wan-3.0"]' && searched.focused && searched.value === 'wan', searched);
    await inPanel(`const s = root.querySelector('#settings-video-model-chooser .vmc-search'); s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); root.querySelector('[data-action="toggle-video-model-goal"][data-goal="person"]').click(); return 1;`);
    // Picking from the chooser takes a real click too.
    await inPanel(`root.querySelector('#settings-video-model-chooser [data-video-model-id="runway/gen-4.5"]').click(); return 1;`);
    await wait(400);
    check('a click from a script on a model in the chooser does not change the billed model', (await storedVideoModel()) === 'test/video-model', await storedVideoModel());
    // A script click that wrongly picked a model closes the list, or before that takes away the
    // reply's Compare button, so Settings never opened. Open both, so the checks above report that
    // rather than this click finding no row.
    await inPanel(`if (root.getElementById('view-settings').classList.contains('hidden')) root.querySelector('[data-action="set-tab"][data-tab="settings"]').click(); const c = root.getElementById('settings-video-model-chooser'); if (c.querySelector('.vmc-panel').hidden) c.querySelector('.vmc-toggle').click(); const r = c.querySelector('[data-video-model-id="alibaba/wan-3.0"]'); if (r) r.scrollIntoView({ block: 'center' }); return 1;`);
    await mouseClick('#settings-video-model-chooser [data-video-model-id="alibaba/wan-3.0"]');
    const picked = await checkSoon('a real click on a model saves it, closes the list and shows what it can do',
      async () => ({ stored: await storedVideoModel(), current: await inPanel(`const c = root.getElementById('settings-video-model-chooser'); return { name: c.querySelector('.vmc-current-name').textContent, price: c.querySelector('.vmc-current .vmc-price').textContent, tags: Array.from(c.querySelectorAll('.vmc-current .vmc-tag')).map((t) => t.textContent), open: !c.querySelector('.vmc-panel').hidden };`) }),
      (v) => v.stored === 'alibaba/wan-3.0' && v.current.name === 'Alibaba: Wan 3.0' && v.current.price === '$0.10/s at 720p' && !v.current.open
        && JSON.stringify(v.current.tags) === JSON.stringify(['Start and end frame', 'Took pictures of people', 'Sound', '2 to 30 s', 'Up to 1080p']), { timeout: 8000 });
    void picked;
    // Back in the chat, the row says the switch is done.
    await inPanel(`root.querySelector('.tab-btn[data-tab="chats"]').click(); return 1;`);
    await checkSoon('once the model can end on a frame, the reply\'s row says so and offers no buttons',
      () => inPanel(`const r = root.querySelector('.msg-model-choice[data-model-need="end_frame"]'); return r ? { text: r.textContent, buttons: r.querySelectorAll('button').length } : null;`),
      (v) => !!v && v.text === 'Clips now use Alibaba: Wan 3.0, which can end a clip on a frame. Ask again to make the clip.' && v.buttons === 0, { timeout: 8000 });
    // The chooser at the user's screen sizes, open on a goal, with no part past its edges.
    await inPanel(`root.querySelector('[data-action="set-tab"][data-tab="settings"]').click(); return 1;`);
    await inPanel(`const c = root.getElementById('settings-video-model-chooser'); if (c.querySelector('.vmc-panel').hidden) c.querySelector('.vmc-toggle').click(); const chip = c.querySelector('[data-goal="continue"]'); if (chip.getAttribute('aria-pressed') !== 'true') chip.click(); return 1;`);
    const fitsAt = async (label) => {
      const fit = await inPanel(`const c = root.getElementById('settings-video-model-chooser'); const box = c.getBoundingClientRect(); const over = Array.from(c.querySelectorAll('.vmc-current, .vmc-item, .vmc-tag, .vmc-toggle, .mp-filter-chip, .vmc-search')).filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1); }).length; return { width: Math.round(box.width), over, scroll: c.scrollWidth <= c.clientWidth + 1 };`);
      check('the chooser fits its row at ' + label + ', with nothing past its edges', !!fit && fit.over === 0 && fit.scroll && fit.width > 200, fit);
    };
    for (const [width, height, scale, label, mode] of [[390, 844, 1, 'phone width 390', 'reduced'], [820, 1180, 1, 'tablet width 820', 'reduced'], [1440, 900, 1, 'laptop width 1440', 'reduced'], [1920, 1080, 1, 'wide 1920', 'expanded'], [1728, 925, 2, '1728x925 at 2x', 'expanded']]) {
      await setViewport(width, height, scale);
      await setMode(mode);
      await wait(300);
      await fitsAt(label + ' (' + mode + ')');
      if (shotsDir) {
        await inPanel(`const c = root.getElementById('settings-video-model-row'); if (c) c.scrollIntoView({ block: 'start' }); return 1;`);
        await wait(350);
        const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
        if (shot && shot.result && shot.result.data) writeFileSync(join(shotsDir, 'video-model-chooser-' + width + (scale > 1 ? '@2x' : '') + '.png'), Buffer.from(shot.result.data, 'base64'));
      }
    }
    // Dark theme, through the theme setting.
    if (shotsDir) {
      await inPanel(`const s = root.querySelector('[data-action="apply-theme-settings"]'); s.value = 'dark'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
      await wait(400);
      await inPanel(`const c = root.getElementById('settings-video-model-row'); if (c) c.scrollIntoView({ block: 'start' }); return 1;`);
      await wait(300);
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot && shot.result && shot.result.data) writeFileSync(join(shotsDir, 'video-model-chooser-dark.png'), Buffer.from(shot.result.data, 'base64'));
      await inPanel(`const s = root.querySelector('[data-action="apply-theme-settings"]'); s.value = 'light'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1;`);
    }

  } finally {
    await chrome.close();
  }
  return checks;
}

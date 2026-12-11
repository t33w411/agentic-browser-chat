// Reads what a video or audio file is, with Mediabunny (lib/mediabunny.min.js), in an extension
// page: the attach window, the offscreen document and the player. It never loads in a content
// script or the worker, which have no Mediabunny and no media decoding.
//
// Mediabunny starts small helper workers from blob: addresses, which the extension's policy
// (script-src 'self') refuses, so its worker is pointed at the copy in lib/ before first use.
(function () {
  const globalScopeForMediaProbe = globalThis;
  const sharedForMediaProbe = globalScopeForMediaProbe.ABChatShared || {};

  const POSTER_EDGE_FOR_MEDIA_PROBE = 480;

  function mediabunnyForMediaProbe() {
    const mb = globalScopeForMediaProbe.Mediabunny;
    if (!mb || typeof mb.Input !== 'function') throw new Error('The video library is not loaded here.');
    try {
      const key = Symbol.for('mediabunny:workerUrl');
      if (!globalScopeForMediaProbe[key] && typeof chrome === 'object' && chrome.runtime && chrome.runtime.getURL) {
        globalScopeForMediaProbe[key] = chrome.runtime.getURL('lib/mediabunny.worker.js');
      }
    } catch (errForWorkerUrl) { /* not an extension page */ }
    return mb;
  }

  function openInputForMediaProbe(blobForInput) {
    const mb = mediabunnyForMediaProbe();
    return new mb.Input({ source: new mb.BlobSource(blobForInput), formats: mb.ALL_FORMATS });
  }

  // { ok, duration, hasVideo, hasAudio, width, height, fps, videoCodec, audioCodec, error }.
  // hasVideo and hasAudio are true only for a track Chrome can decode, so a file whose picture
  // Chrome cannot play is reported with the reason instead of failing later in a look or a render.
  async function probeForMediaProbe(blobForProbe) {
    const input = openInputForMediaProbe(blobForProbe);
    try {
      if (!(await input.canRead())) {
        return { ok: false, error: 'This file is not a video or audio file Chrome can read. Try MP4, MOV, WebM, MP3, M4A, WAV or OGG.' };
      }
      const videoTrack = await input.getPrimaryVideoTrack();
      const audioTrack = await input.getPrimaryAudioTrack();
      const info = { ok: true, duration: 0, hasVideo: false, hasAudio: false, width: 0, height: 0, fps: 0, videoCodec: '', audioCodec: '' };
      const notes = [];
      if (videoTrack) {
        info.videoCodec = String((await videoTrack.getCodec()) || '');
        if (await videoTrack.canDecode()) {
          info.hasVideo = true;
          info.width = await videoTrack.getDisplayWidth();
          info.height = await videoTrack.getDisplayHeight();
          try {
            const stats = await videoTrack.computePacketStats(120);
            info.fps = stats && Number.isFinite(stats.averagePacketRate) ? Math.round(stats.averagePacketRate * 100) / 100 : 0;
          } catch (errForStats) { info.fps = 0; }
        } else {
          notes.push('Chrome cannot play this file\'s picture (' + (info.videoCodec || 'unknown format') + '). Convert it to MP4 (H.264) and attach it again.');
        }
      }
      if (audioTrack) {
        info.audioCodec = String((await audioTrack.getCodec()) || '');
        if (await audioTrack.canDecode()) info.hasAudio = true;
        else if (!info.hasVideo) notes.push('Chrome cannot play this file\'s sound (' + (info.audioCodec || 'unknown format') + ').');
      }
      if (!info.hasVideo && !info.hasAudio) {
        return { ok: false, error: notes[0] || 'This file has no picture or sound Chrome can play.' };
      }
      const tracks = [];
      if (info.hasVideo) tracks.push(videoTrack);
      if (info.hasAudio) tracks.push(audioTrack);
      const fromMetadata = await input.getDurationFromMetadata(tracks).catch(function () { return null; });
      info.duration = Number.isFinite(fromMetadata) && fromMetadata > 0 ? fromMetadata : await input.computeDuration(tracks);
      info.duration = Math.round(info.duration * 1000) / 1000;
      if (!(info.duration > 0)) return { ok: false, error: 'This file has no length Chrome can read.' };
      return info;
    } catch (errForProbe) {
      return { ok: false, error: 'This file could not be read: ' + ((errForProbe && errForProbe.message) || String(errForProbe)) };
    } finally {
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  // In a page, the canvas is copied onto a page canvas and encoded with toDataURL: convertToBlob
  // waits for idle time, which the hidden offscreen document rarely gets.
  function canvasToDataUrlForMediaProbe(canvasForUrl, qualityForUrl) {
    if (typeof document === 'object' && document && typeof document.createElement === 'function') {
      try {
        let pageCanvas = canvasForUrl;
        if (typeof canvasForUrl.toDataURL !== 'function') {
          pageCanvas = document.createElement('canvas');
          pageCanvas.width = canvasForUrl.width;
          pageCanvas.height = canvasForUrl.height;
          pageCanvas.getContext('2d').drawImage(canvasForUrl, 0, 0);
        }
        const encoded = pageCanvas.toDataURL('image/jpeg', qualityForUrl);
        if (pageCanvas !== canvasForUrl) { pageCanvas.width = 0; pageCanvas.height = 0; }
        return Promise.resolve(encoded);
      } catch (errForPageCanvas) { /* fall through to convertToBlob */ }
    }
    if (typeof canvasForUrl.convertToBlob === 'function') {
      return canvasForUrl.convertToBlob({ type: 'image/jpeg', quality: qualityForUrl }).then(function (blobForUrl) {
        return new Promise(function (resolveForUrl, rejectForUrl) {
          const reader = new FileReader();
          reader.onload = function () { resolveForUrl(String(reader.result || '')); };
          reader.onerror = function () { rejectForUrl(reader.error || new Error('read failed')); };
          reader.readAsDataURL(blobForUrl);
        });
      });
    }
    return Promise.resolve(canvasForUrl.toDataURL('image/jpeg', qualityForUrl));
  }

  // A small JPEG of an early frame, for the chat card and the player. '' for sound only.
  async function posterForMediaProbe(blobForPoster, infoForPoster) {
    if (!infoForPoster || !infoForPoster.hasVideo) return '';
    const mb = mediabunnyForMediaProbe();
    const input = openInputForMediaProbe(blobForPoster);
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) return '';
      const landscape = infoForPoster.width >= infoForPoster.height;
      const sink = new mb.CanvasSink(track, landscape ? { width: POSTER_EDGE_FOR_MEDIA_PROBE } : { height: POSTER_EDGE_FOR_MEDIA_PROBE });
      const at = Math.min(1, Math.max(0, (infoForPoster.duration || 0) * 0.1));
      const first = await track.getFirstTimestamp();
      const wrapped = await sink.getCanvas(first + at);
      if (!wrapped) return '';
      return await canvasToDataUrlForMediaProbe(wrapped.canvas, 0.78);
    } catch (errForPoster) {
      return '';
    } finally {
      try { input.dispose(); } catch (errForDispose) { /* ignore */ }
    }
  }

  sharedForMediaProbe.mediaProbe = {
    mediabunny: mediabunnyForMediaProbe,
    openInput: openInputForMediaProbe,
    probe: probeForMediaProbe,
    poster: posterForMediaProbe,
    canvasToDataUrl: canvasToDataUrlForMediaProbe
  };
  globalScopeForMediaProbe.ABChatShared = sharedForMediaProbe;
})();

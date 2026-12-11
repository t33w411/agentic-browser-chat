// The tab side of the video tool's page_look and page_seek: finds the <video> playing on the page
// (a YouTube lesson and the like), reads frames from it at the times the offscreen document asks
// for, and moves the player. The video is only watched. Nothing here downloads it, records it, or
// hands its address to anything that could.
//
// A look pauses the player, seeks to each time, draws the frame, and then puts the player back at
// the time it was at, playing again if it was. Times are decided in the offscreen document
// (agent/videoRules.js); this file takes plain seconds.
//
// It runs in the top frame, and in an embedded frame's copy of the page tools, where it finds a
// player embedded from another site (a YouTube or Vimeo player on a course page). The worker asks
// each for a list first and runs the call where the chosen video is.
(function () {
  const globalScopeForPageVideo = globalThis;
  const nsForPageVideo = globalScopeForPageVideo.ABChatContent || {};

  const FRAME_EDGE_FOR_PAGE_VIDEO = 1280;
  const SHEET_FRAME_EDGE_FOR_PAGE_VIDEO = 640;
  const SEEK_TIMEOUT_MS_FOR_PAGE_VIDEO = 6000;
  const FRAME_WAIT_MS_FOR_PAGE_VIDEO = 1200;
  const MAX_FRAMES_FOR_PAGE_VIDEO = 12;
  // Elements looked at when searching open shadow roots, so a huge page cannot stall the tab.
  const MAX_SCAN_FOR_PAGE_VIDEO = 50000;

  function visibleAreaForPageVideo(videoForArea) {
    try {
      const rect = videoForArea.getBoundingClientRect();
      if (!(rect.width > 0 && rect.height > 0)) return 0;
      const style = getComputedStyle(videoForArea);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return 0;
      return rect.width * rect.height;
    } catch (errForArea) {
      return 0;
    }
  }

  // The <video> elements inside open shadow roots, where a player built as a web component keeps
  // its own. Our hosts (ids starting "abchat-") are not entered; the panel's shadow root is open.
  function shadowVideosForPageVideo() {
    const found = [];
    const roots = [];
    let scanned = 0;
    const walkFrom = function (rootForWalk) {
      const walker = document.createTreeWalker(rootForWalk, NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node && scanned < MAX_SCAN_FOR_PAGE_VIDEO; node = walker.nextNode()) {
        scanned++;
        if (node.shadowRoot && String(node.id || '').indexOf('abchat-') !== 0) roots.push(node.shadowRoot);
      }
    };
    walkFrom(document.documentElement || document);
    while (roots.length && scanned < MAX_SCAN_FOR_PAGE_VIDEO) {
      const shadowRoot = roots.shift();
      Array.prototype.push.apply(found, Array.from(shadowRoot.querySelectorAll('video')));
      walkFrom(shadowRoot);
    }
    return found;
  }

  // The page's videos with their area on screen, largest first. Open shadow roots are searched
  // only when the document itself shows none, since that walk visits every element.
  function videoEntriesForPageVideo() {
    const toEntries = function (list) {
      return list
        .map(function (video) { return { video: video, area: visibleAreaForPageVideo(video) }; })
        .filter(function (entry) { return entry.area > 0 && entry.video.readyState >= 1; });
    };
    let entries = toEntries(Array.from(document.querySelectorAll('video')));
    if (!entries.length) entries = toEntries(shadowVideosForPageVideo());
    return entries.sort(function (a, b) { return b.area - a.area; });
  }

  function videosForPageVideo() {
    return videoEntriesForPageVideo().map(function (entry) { return entry.video; });
  }

  // For the worker's choice: this document's videos and the embedded frames on screen, by area.
  function listForPageVideo() {
    const frameAreas = Array.from(document.querySelectorAll('iframe, frame'))
      .map(function (frame) {
        const area = visibleAreaForPageVideo(frame);
        const rect = area > 0 ? frame.getBoundingClientRect() : null;
        return rect ? { area: Math.round(area), width: Math.round(rect.width), height: Math.round(rect.height) } : null;
      })
      .filter(Boolean);
    return {
      ok: true,
      videos: videoEntriesForPageVideo().map(function (entry) {
        return { area: Math.round(entry.area), duration: Number.isFinite(entry.video.duration) ? Math.round(entry.video.duration) : null };
      }),
      frames: frameAreas
    };
  }

  function titleForPageVideo() {
    const heading = document.querySelector('h1.ytd-watch-metadata, h1.title, ytd-watch-metadata h1');
    const text = heading ? String(heading.textContent || '').trim() : '';
    return (text || String(document.title || '')).replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  function describeForPageVideo(videoForDescribe, indexForDescribe, countForDescribe) {
    return {
      index: indexForDescribe,
      videos_on_page: countForDescribe,
      title: titleForPageVideo(),
      duration: Number.isFinite(videoForDescribe.duration) ? Math.round(videoForDescribe.duration * 10) / 10 : null,
      current_time: Math.round((videoForDescribe.currentTime || 0) * 10) / 10,
      playing: !videoForDescribe.paused && !videoForDescribe.ended,
      size: (videoForDescribe.videoWidth || 0) + 'x' + (videoForDescribe.videoHeight || 0)
    };
  }

  // Why frames cannot be read or the player moved, or ''.
  function refusalForPageVideo(videoForRefusal) {
    if (videoForRefusal.mediaKeys) return 'This video is protected (DRM), so its frames cannot be read.';
    const player = videoForRefusal.closest('.html5-video-player');
    if (player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'))) {
      return 'An ad is playing in the player. Wait for it to end, then try again.';
    }
    if (!Number.isFinite(videoForRefusal.duration) || videoForRefusal.duration <= 0) {
      return 'This is a live stream, which has no times to move to. Use page_look with no times to see the frame showing now.';
    }
    return '';
  }

  function pickVideoForPageVideo(indexForPick) {
    const videos = videosForPageVideo();
    if (!videos.length) {
      const framed = document.querySelector('iframe[src*="youtube.com/embed"], iframe[src*="player.vimeo.com"], iframe[src*="youtube-nocookie.com"]');
      return { error: framed
        ? 'The video is inside an embedded player from another site, which this page cannot read. Open the video on its own page and try again.'
        : 'There is no video showing on this page. Scroll it into view, or start it playing, and try again.' };
    }
    const index = indexForPick === undefined || indexForPick === null || indexForPick === '' ? 0 : Math.floor(Number(indexForPick));
    if (!Number.isFinite(index) || index < 0 || index >= videos.length) {
      return { error: 'video_index must be from 0 to ' + (videos.length - 1) + '; there ' + (videos.length === 1 ? 'is 1 video' : 'are ' + videos.length + ' videos') + ' on the page.' };
    }
    return { video: videos[index], index: index, count: videos.length };
  }

  function waitForSeekForPageVideo(videoForSeek, timeForSeek) {
    return new Promise(function (resolveForSeek) {
      if (Math.abs((videoForSeek.currentTime || 0) - timeForSeek) < 0.04 && videoForSeek.readyState >= 2) {
        resolveForSeek(true);
        return;
      }
      let settled = false;
      const finish = function (okForFinish) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        videoForSeek.removeEventListener('seeked', onSeeked);
        resolveForSeek(okForFinish);
      };
      const onSeeked = function () { finish(true); };
      const timer = setTimeout(function () { finish(false); }, SEEK_TIMEOUT_MS_FOR_PAGE_VIDEO);
      videoForSeek.addEventListener('seeked', onSeeked);
      try { videoForSeek.currentTime = timeForSeek; } catch (errForSeek) { finish(false); }
    });
  }

  // A seek can report done before the new frame is on screen; this waits for the frame itself
  // where Chrome can say so.
  function waitForFrameForPageVideo(videoForFrame) {
    return new Promise(function (resolveForFrame) {
      const timer = setTimeout(resolveForFrame, FRAME_WAIT_MS_FOR_PAGE_VIDEO);
      if (typeof videoForFrame.requestVideoFrameCallback === 'function') {
        videoForFrame.requestVideoFrameCallback(function () { clearTimeout(timer); resolveForFrame(); });
      } else {
        clearTimeout(timer);
        setTimeout(resolveForFrame, 120);
      }
    });
  }

  // The frame showing now, as a JPEG no larger than edge. '' when the site's video cannot be read
  // into a canvas (one served from another origin without permission).
  function frameDataUrlForPageVideo(videoForDraw, edgeForDraw) {
    const width = videoForDraw.videoWidth;
    const height = videoForDraw.videoHeight;
    if (!(width > 0 && height > 0)) return '';
    const scale = Math.min(1, edgeForDraw / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(2, Math.round(width * scale));
    canvas.height = Math.max(2, Math.round(height * scale));
    try {
      canvas.getContext('2d').drawImage(videoForDraw, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch (errForDraw) {
      return '';
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  async function framesForPageVideo(pickedForFrames, timesForFrames) {
    const video = pickedForFrames.video;
    const times = (Array.isArray(timesForFrames) ? timesForFrames : []).map(Number).filter(function (t) { return Number.isFinite(t) && t >= 0; }).slice(0, MAX_FRAMES_FOR_PAGE_VIDEO);
    const edge = times.length <= 4 ? FRAME_EDGE_FOR_PAGE_VIDEO : SHEET_FRAME_EDGE_FOR_PAGE_VIDEO;
    if (!times.length) {
      const dataUrlNow = frameDataUrlForPageVideo(video, FRAME_EDGE_FOR_PAGE_VIDEO);
      return {
        ok: true, video: describeForPageVideo(video, pickedForFrames.index, pickedForFrames.count),
        frames: [{ time: Math.round((video.currentTime || 0) * 10) / 10, dataUrl: dataUrlNow }],
        note: dataUrlNow ? '' : 'This site\'s video cannot be read as pictures. Use page_view to see the frame on screen.'
      };
    }
    const refusal = refusalForPageVideo(video);
    if (refusal) return { ok: false, error: refusal };
    const saved = { time: video.currentTime || 0, paused: video.paused, rate: video.playbackRate };
    const frames = [];
    let unreadable = false;
    try {
      if (!video.paused) video.pause();
      for (let i = 0; i < times.length; i++) {
        const target = Math.min(times[i], Math.max(0, video.duration - 0.05));
        const seeked = await waitForSeekForPageVideo(video, target);
        if (seeked) await waitForFrameForPageVideo(video);
        const dataUrl = seeked ? frameDataUrlForPageVideo(video, edge) : '';
        if (seeked && !dataUrl) unreadable = true;
        frames.push({ time: Math.round(target * 10) / 10, dataUrl: dataUrl });
        if (unreadable) break;
      }
    } finally {
      await waitForSeekForPageVideo(video, saved.time);
      try { video.playbackRate = saved.rate; } catch (errForRate) { /* ignore */ }
      if (!saved.paused) {
        try { await video.play(); } catch (errForPlay) { /* the user can press play */ }
      }
    }
    if (unreadable) {
      return { ok: false, error: 'This site\'s video cannot be read as pictures. Use page_view to see the frame on screen.' };
    }
    return {
      ok: true,
      video: describeForPageVideo(video, pickedForFrames.index, pickedForFrames.count),
      frames: frames,
      restored: 'put back at ' + (Math.round(saved.time * 10) / 10) + ' s' + (saved.paused ? ', paused' : ', playing')
    };
  }

  async function seekForPageVideo(pickedForSeek, timeForSeek) {
    const video = pickedForSeek.video;
    const refusal = refusalForPageVideo(video);
    if (refusal) return { ok: false, error: refusal };
    const time = Number(timeForSeek);
    if (!Number.isFinite(time) || time < 0) return { ok: false, error: 'at must be one time to move the player to.' };
    if (time > video.duration) return { ok: false, error: 'The video is only ' + Math.round(video.duration) + ' seconds long.' };
    const seeked = await waitForSeekForPageVideo(video, time);
    if (!seeked) return { ok: false, error: 'The player did not move. The site may not allow it.' };
    return { ok: true, video: describeForPageVideo(video, pickedForSeek.index, pickedForSeek.count) };
  }

  // args: { operation: 'list' | 'info' | 'frames' | 'seek', index, times, time }.
  async function runForPageVideo(argsForRun) {
    const args = argsForRun || {};
    if (args.operation === 'list') return listForPageVideo();
    const picked = pickVideoForPageVideo(args.index);
    if (picked.error) return { ok: false, error: picked.error };
    if (args.operation === 'info') {
      const refusal = refusalForPageVideo(picked.video);
      return { ok: true, video: describeForPageVideo(picked.video, picked.index, picked.count), live: !Number.isFinite(picked.video.duration), refusal: refusal };
    }
    if (args.operation === 'frames') return framesForPageVideo(picked, args.times);
    if (args.operation === 'seek') return seekForPageVideo(picked, args.time);
    return { ok: false, error: 'Unknown page video operation.' };
  }

  nsForPageVideo.pageVideo = { run: runForPageVideo, MAX_FRAMES: MAX_FRAMES_FOR_PAGE_VIDEO };
  globalScopeForPageVideo.ABChatContent = nsForPageVideo;
})();

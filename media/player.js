// The player page for a stored video or audio file (opened by background/mediaStore.js). It plays
// the file straight from the extension's file storage: the object URL points at the file on disk,
// so a 4 GB recording is never read into memory. Download is a link to the same URL, which Chrome
// saves as a stream. Opened with download=1, the page starts the download itself.
(function () {
  const sharedForPlayer = globalThis.ABChatShared || {};
  const rulesForPlayer = (globalThis.ABChatAgent || {}).videoRules;
  const repoForPlayer = sharedForPlayer.panelDataRepo;
  const filesForPlayer = sharedForPlayer.mediaFiles;

  const nameForPlayer = document.getElementById('player-name');
  const metaForPlayer = document.getElementById('player-meta');
  const stageForPlayer = document.getElementById('player-stage');
  const statusForPlayer = document.getElementById('player-status');
  const downloadForPlayer = document.getElementById('player-download');
  const transcriptForPlayer = document.getElementById('player-transcript');
  const transcriptListForPlayer = document.getElementById('player-transcript-list');

  const paramsForPlayer = new URLSearchParams(location.search);
  const blobIdForPlayer = Number(paramsForPlayer.get('id'));
  const wantsDownloadForPlayer = paramsForPlayer.get('download') === '1';

  function setStatusForPlayer(textForStatus, isErrorForStatus) {
    if (!statusForPlayer) return;
    statusForPlayer.textContent = textForStatus || '';
    statusForPlayer.classList.toggle('is-error', !!isErrorForStatus);
  }

  function formatTimeForPlayer(secondsForFormat) {
    return rulesForPlayer ? rulesForPlayer.formatTime(secondsForFormat) : String(Math.round(Number(secondsForFormat) || 0)) + ' s';
  }

  function sizeTextForPlayer(bytesForSize) {
    if (rulesForPlayer) return rulesForPlayer.sizeText(bytesForSize);
    return Math.round((Number(bytesForSize) || 0) / (1024 * 1024)) + ' MB';
  }

  function renderTranscriptForPlayer(transcriptForRender, mediaElementForRender) {
    if (!transcriptForPlayer || !transcriptListForPlayer || !transcriptForRender) return;
    const segments = Array.isArray(transcriptForRender.segments) && transcriptForRender.segments.length
      ? transcriptForRender.segments
      : (rulesForPlayer ? rulesForPlayer.segmentsFromWords(transcriptForRender.words || []) : []);
    if (!segments.length) return;
    const items = [];
    segments.forEach(function (segment) {
      const item = document.createElement('li');
      const timeButton = document.createElement('button');
      timeButton.type = 'button';
      timeButton.className = 'time';
      timeButton.textContent = formatTimeForPlayer(segment[0]);
      timeButton.dataset.start = String(segment[0]);
      const text = document.createElement('span');
      text.className = 'text';
      text.textContent = String(segment[2] || '');
      item.appendChild(timeButton);
      item.appendChild(text);
      transcriptListForPlayer.appendChild(item);
      items.push({ start: Number(segment[0]) || 0, end: Number(segment[1]) || 0, node: item });
    });
    transcriptForPlayer.hidden = false;
    transcriptListForPlayer.addEventListener('click', function (eventForSeek) {
      const target = eventForSeek.target && eventForSeek.target.closest ? eventForSeek.target.closest('button.time') : null;
      if (!target || !mediaElementForRender) return;
      mediaElementForRender.currentTime = Number(target.dataset.start) || 0;
      mediaElementForRender.play().catch(function () {});
    });
    let current = null;
    mediaElementForRender.addEventListener('timeupdate', function () {
      const t = mediaElementForRender.currentTime;
      const found = items.find(function (entry) { return t >= entry.start && t < Math.max(entry.end, entry.start + 0.5); }) || null;
      if (found === current) return;
      if (current) current.node.classList.remove('is-current');
      current = found;
      if (current) current.node.classList.add('is-current');
    });
  }

  async function loadForPlayer() {
    if (!repoForPlayer || !filesForPlayer) { setStatusForPlayer('The player could not start.', true); return; }
    if (!Number.isFinite(blobIdForPlayer) || blobIdForPlayer <= 0) { setStatusForPlayer('No file was named.', true); return; }
    let row = null;
    try { row = await repoForPlayer.getAttachmentBlob(blobIdForPlayer, { bytes: false }); } catch (errForRow) { row = null; }
    if (!row || !(rulesForPlayer && rulesForPlayer.isMediaKind(row.kind))) {
      if (nameForPlayer) nameForPlayer.textContent = 'File not found';
      setStatusForPlayer('This file is no longer stored. It may have been removed with its chat.', true);
      return;
    }
    const name = String(row.name || 'video');
    document.title = name;
    if (nameForPlayer) nameForPlayer.textContent = name;
    const media = row.media || {};
    const metaParts = [];
    if (media.duration > 0) metaParts.push(formatTimeForPlayer(media.duration));
    if (media.hasVideo && media.width > 0) metaParts.push(media.width + 'x' + media.height);
    if (row.size > 0) metaParts.push(sizeTextForPlayer(row.size));
    if (media.source === 'generated' && media.model) metaParts.push('made with ' + media.model);
    if (metaForPlayer) metaForPlayer.textContent = metaParts.join(' · ');
    if (row.mediaState !== 'ready') { setStatusForPlayer('This file is still being saved. Try again in a moment.', true); return; }
    const file = await filesForPlayer.getFile(blobIdForPlayer);
    if (!file) { setStatusForPlayer('The file is missing from this browser\'s storage.', true); return; }
    const url = URL.createObjectURL(file);
    window.addEventListener('pagehide', function () { URL.revokeObjectURL(url); }, { once: true });
    const isVideo = !!media.hasVideo;
    const element = document.createElement(isVideo ? 'video' : 'audio');
    element.controls = true;
    element.preload = 'metadata';
    element.src = url;
    if (isVideo && media.poster) element.poster = media.poster;
    if (stageForPlayer) {
      if (isVideo) {
        stageForPlayer.appendChild(element);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'player-audio';
        wrap.appendChild(element);
        stageForPlayer.appendChild(wrap);
      }
    }
    element.addEventListener('error', function () {
      setStatusForPlayer('Chrome could not play this file. Download it to play it in another app.', true);
    });
    if (downloadForPlayer) {
      downloadForPlayer.href = url;
      downloadForPlayer.setAttribute('download', name);
      downloadForPlayer.setAttribute('aria-disabled', 'false');
      if (wantsDownloadForPlayer) {
        downloadForPlayer.click();
        setStatusForPlayer('Saving ' + name + ' to your Downloads folder.');
      }
    }
    renderTranscriptForPlayer(row.transcript, element);
  }

  loadForPlayer().catch(function (errForLoad) {
    setStatusForPlayer('The file could not be opened: ' + ((errForLoad && errForLoad.message) || 'unknown error'), true);
  });
})();

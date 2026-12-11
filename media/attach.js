// The attach window for video and audio files (opened by background/mediaStore.js for one tab).
// It checks the file, copies it into the extension's private file storage a piece at a time, and
// asks the worker to add its chip to the tab's chat. The row is created first, and the repo marks
// it pending as it makes it, so a blob prune that runs during a long copy keeps it (the repo reads
// abchat_media_pending:<id> as a reference for an hour).
(function () {
  const sharedForAttach = globalThis.ABChatShared || {};
  const agentForAttach = globalThis.ABChatAgent || {};
  const rulesForAttach = agentForAttach.videoRules;
  const repoForAttach = sharedForAttach.panelDataRepo;
  const filesForAttach = sharedForAttach.mediaFiles;
  const probeForAttach = sharedForAttach.mediaProbe;

  const dropZoneForAttach = document.getElementById('media-drop');
  const chooseButtonForAttach = document.getElementById('media-choose-btn');
  const fileInputForAttach = document.getElementById('media-file-input');
  const fileBoxForAttach = document.getElementById('media-file');
  const fileNameForAttach = document.getElementById('media-file-name');
  const fileMetaForAttach = document.getElementById('media-file-meta');
  const filePosterForAttach = document.getElementById('media-file-poster');
  const barForAttach = document.getElementById('media-bar');
  const barFillForAttach = document.getElementById('media-bar-fill');
  const statusForAttach = document.getElementById('media-status');
  const cancelButtonForAttach = document.getElementById('media-cancel-btn');

  const tabIdForAttach = Number(new URLSearchParams(location.search).get('tab'));

  let busyForAttach = false;
  let abortForAttach = null;

  function setStatusForAttach(textForStatus, kindForStatus) {
    if (!statusForAttach) return;
    statusForAttach.textContent = textForStatus || '';
    statusForAttach.classList.toggle('is-error', kindForStatus === 'error');
    statusForAttach.classList.toggle('is-ok', kindForStatus === 'ok');
  }

  function formatBytesForAttach(bytesForFormat) {
    if (rulesForAttach) return rulesForAttach.sizeText(bytesForFormat);
    return Math.round((Number(bytesForFormat) || 0) / (1024 * 1024)) + ' MB';
  }

  function setBusyForAttach(isBusyForSet) {
    busyForAttach = isBusyForSet;
    if (chooseButtonForAttach) chooseButtonForAttach.disabled = isBusyForSet;
    if (cancelButtonForAttach) cancelButtonForAttach.textContent = isBusyForSet ? 'Cancel' : 'Close';
  }

  function setProgressForAttach(fractionForProgress) {
    if (!barForAttach || !barFillForAttach) return;
    barForAttach.hidden = fractionForProgress === null;
    barFillForAttach.style.width = Math.round(Math.max(0, Math.min(1, fractionForProgress || 0)) * 100) + '%';
  }

  function sendForAttach(messageForSend) {
    return new Promise(function (resolveForSend) {
      try {
        chrome.runtime.sendMessage(messageForSend, function (answerForSend) {
          if (chrome.runtime.lastError) { resolveForSend({ ok: false, error: chrome.runtime.lastError.message }); return; }
          resolveForSend(answerForSend || { ok: false, error: 'No answer from the extension.' });
        });
      } catch (errForSend) {
        resolveForSend({ ok: false, error: (errForSend && errForSend.message) || 'The extension could not be reached.' });
      }
    });
  }

  function guessMimeForAttach(fileForMime, infoForMime) {
    if (fileForMime.type) return fileForMime.type;
    const extension = (/\.([a-z0-9]+)$/i.exec(fileForMime.name || '') || [])[1] || '';
    const map = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac' };
    return map[extension.toLowerCase()] || (infoForMime && infoForMime.hasVideo ? 'video/mp4' : 'audio/mpeg');
  }

  async function attachFileForAttach(fileForAttach) {
    if (busyForAttach || !fileForAttach) return;
    if (!rulesForAttach || !repoForAttach || !filesForAttach || !probeForAttach) {
      setStatusForAttach('This window did not load completely. Close it and try again.', 'error');
      return;
    }
    if (!Number.isFinite(tabIdForAttach)) {
      setStatusForAttach('This window lost track of its tab. Close it and use Attach in the chat again.', 'error');
      return;
    }
    const limits = rulesForAttach.LIMITS;
    if (fileBoxForAttach) fileBoxForAttach.hidden = false;
    if (fileNameForAttach) fileNameForAttach.textContent = fileForAttach.name || 'File';
    if (fileMetaForAttach) fileMetaForAttach.textContent = formatBytesForAttach(fileForAttach.size);
    if (filePosterForAttach) filePosterForAttach.style.backgroundImage = '';
    setProgressForAttach(null);

    if (fileForAttach.size > limits.maxSourceBytes) {
      setStatusForAttach('This file is ' + formatBytesForAttach(fileForAttach.size) + '. Files up to 4 GB can be attached.', 'error');
      return;
    }
    setBusyForAttach(true);
    setStatusForAttach('Checking the file...');
    let blobIdForAttach = 0;
    try {
      const info = await probeForAttach.probe(fileForAttach);
      if (!info.ok) { setStatusForAttach(info.error, 'error'); return; }
      if (info.duration > limits.maxSourceSeconds + 0.5) {
        setStatusForAttach('This file is ' + rulesForAttach.formatTime(info.duration) + ' long. Files up to 30 minutes can be attached.', 'error');
        return;
      }
      const freeBytes = await filesForAttach.freeBytes();
      if (freeBytes !== null && freeBytes < fileForAttach.size + limits.spareBytes) {
        setStatusForAttach('There is not enough free space for this file (' + formatBytesForAttach(fileForAttach.size) + ' needed, ' + formatBytesForAttach(freeBytes) + ' free).', 'error');
        return;
      }
      const metaParts = [rulesForAttach.formatTime(info.duration)];
      if (info.hasVideo) metaParts.push(info.width + '×' + info.height);
      metaParts.push(info.hasVideo ? (info.hasAudio ? 'with sound' : 'no sound') : 'sound only');
      metaParts.push(formatBytesForAttach(fileForAttach.size));
      if (fileMetaForAttach) fileMetaForAttach.textContent = metaParts.join(' · ');

      const created = await repoForAttach.createAttachmentBlob({
        name: fileForAttach.name || (info.hasVideo ? 'video' : 'audio'),
        kind: info.hasVideo ? 'video' : 'audio',
        mimeType: guessMimeForAttach(fileForAttach, info),
        size: fileForAttach.size,
        mediaState: 'writing',
        media: {
          duration: info.duration, width: info.width, height: info.height, fps: info.fps,
          hasVideo: info.hasVideo, hasAudio: info.hasAudio, videoCodec: info.videoCodec, audioCodec: info.audioCodec,
          source: 'attached'
        }
      });
      blobIdForAttach = Number(created && created.id);
      if (!blobIdForAttach) throw new Error('The file could not be saved.');

      setStatusForAttach('Copying...');
      setProgressForAttach(0);
      abortForAttach = new AbortController();
      await filesForAttach.writeBlob(blobIdForAttach, fileForAttach, function (writtenForProgress) {
        setProgressForAttach(writtenForProgress / Math.max(1, fileForAttach.size));
      }, abortForAttach.signal);
      abortForAttach = null;
      setProgressForAttach(1);

      setStatusForAttach('Making a preview...');
      const stored = await filesForAttach.getFile(blobIdForAttach);
      const poster = await probeForAttach.poster(stored, info);
      if (poster && filePosterForAttach) filePosterForAttach.style.backgroundImage = 'url("' + poster + '")';
      await repoForAttach.updateMediaBlob(blobIdForAttach, { mediaState: 'ready', media: { poster: poster } });
      // The pending mark stays until the panel has saved the chip's draft, which then holds the
      // reference; the panel clears the mark at that point.
      const answer = await sendForAttach({ action: 'mediaAttachDone', tabId: tabIdForAttach, blobId: blobIdForAttach });
      if (!answer || !answer.ok) throw new Error((answer && answer.error) || 'The chat could not be reached.');
      const addedBlobId = blobIdForAttach;
      blobIdForAttach = 0;
      setStatusForAttach('Added to the chat.', 'ok');
      setBusyForAttach(false);
      setTimeout(function () { window.close(); }, 900);
      return { ok: true, blobId: addedBlobId };
    } catch (errForAttach) {
      const cancelled = errForAttach && errForAttach.message === 'cancelled';
      setStatusForAttach(cancelled ? 'Cancelled.' : ((errForAttach && errForAttach.message) || 'The file could not be attached.'), cancelled ? '' : 'error');
      setProgressForAttach(null);
      // A row this window made and never handed to a chat is removed with its file.
      if (blobIdForAttach) {
        try { await filesForAttach.remove(blobIdForAttach); } catch (errForRemoveFile) { /* swept later */ }
        try { await repoForAttach.deleteAttachmentBlob(blobIdForAttach); } catch (errForRemoveRow) { /* swept later */ }
      }
      return { ok: false, error: (errForAttach && errForAttach.message) || 'The file could not be attached.' };
    } finally {
      abortForAttach = null;
      setBusyForAttach(false);
    }
  }

  if (chooseButtonForAttach && fileInputForAttach) {
    chooseButtonForAttach.addEventListener('click', function () {
      fileInputForAttach.value = '';
      fileInputForAttach.click();
    });
    fileInputForAttach.addEventListener('change', function () {
      const picked = fileInputForAttach.files && fileInputForAttach.files[0];
      if (picked) attachFileForAttach(picked);
    });
  }

  if (dropZoneForAttach) {
    ['dragenter', 'dragover'].forEach(function (typeForDrag) {
      dropZoneForAttach.addEventListener(typeForDrag, function (eventForDrag) {
        eventForDrag.preventDefault();
        dropZoneForAttach.classList.add('is-over');
      });
    });
    ['dragleave', 'drop'].forEach(function (typeForDrag) {
      dropZoneForAttach.addEventListener(typeForDrag, function () { dropZoneForAttach.classList.remove('is-over'); });
    });
    dropZoneForAttach.addEventListener('drop', function (eventForDrop) {
      eventForDrop.preventDefault();
      const dropped = eventForDrop.dataTransfer && eventForDrop.dataTransfer.files && eventForDrop.dataTransfer.files[0];
      if (dropped) attachFileForAttach(dropped);
    });
  }
  // A file dropped anywhere else in the window would make Chrome open it in place of this page.
  window.addEventListener('dragover', function (eventForWindowDrag) { eventForWindowDrag.preventDefault(); });
  window.addEventListener('drop', function (eventForWindowDrop) { eventForWindowDrop.preventDefault(); });

  if (cancelButtonForAttach) {
    cancelButtonForAttach.addEventListener('click', function () {
      if (busyForAttach && abortForAttach) { abortForAttach.abort(); return; }
      if (!busyForAttach) window.close();
    });
  }

  // Exposed for the browser suite, which hands the window a File the way a drop does.
  globalThis.__abchatAttachMediaFile = attachFileForAttach;
})();

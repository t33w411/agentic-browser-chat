// Where the bytes of a video or audio file live. A media file can be gigabytes, far past what an
// attachmentBlobs row's dataUrl or an extension message can carry, so its bytes sit in the
// extension's origin private file system (OPFS) under abchat-media/, and its row holds only the
// details. The file for row N is always named blob-N, so every path that deletes rows can delete
// their files without reading the rows first.
//
// Extension pages and the service worker share one origin, so the worker, the offscreen document,
// the attach window and the player all see the same files. A content script runs in the page's
// origin and sees none of them; the panel never touches these files directly.
//
// Every function resolves without throwing when OPFS is missing (Node tests, an old Chrome), so a
// caller that only deletes can call it unconditionally.
(function () {
  const globalScopeForMediaFiles = globalThis;
  const sharedForMediaFiles = globalScopeForMediaFiles.ABChatShared || {};

  const DIRECTORY_NAME_FOR_MEDIA_FILES = 'abchat-media';
  const FILE_PREFIX_FOR_MEDIA_FILES = 'blob-';

  function isAvailableForMediaFiles() {
    try {
      return typeof navigator === 'object' && !!navigator && !!navigator.storage
        && typeof navigator.storage.getDirectory === 'function';
    } catch (errForAvailable) {
      return false;
    }
  }

  function fileNameForMediaFiles(blobIdForName) {
    const id = Number(blobIdForName);
    if (!Number.isFinite(id) || id <= 0 || Math.floor(id) !== id) throw new Error('Invalid media blob id');
    return FILE_PREFIX_FOR_MEDIA_FILES + id;
  }

  // The blob id a directory entry belongs to, or 0 for a name that is not ours.
  function idFromFileNameForMediaFiles(nameForId) {
    const match = /^blob-(\d+)$/.exec(String(nameForId || ''));
    return match ? Number(match[1]) : 0;
  }

  async function directoryForMediaFiles() {
    if (!isAvailableForMediaFiles()) throw new Error('This browser cannot store video files (no private file storage).');
    const root = await navigator.storage.getDirectory();
    return root.getDirectoryHandle(DIRECTORY_NAME_FOR_MEDIA_FILES, { create: true });
  }

  // The stored file, read from disk as it is used. Rejects when there is none.
  async function getFileForMediaFiles(blobIdForGet) {
    const dir = await directoryForMediaFiles();
    const handle = await dir.getFileHandle(fileNameForMediaFiles(blobIdForGet), { create: false });
    return handle.getFile();
  }

  async function hasFileForMediaFiles(blobIdForHas) {
    try {
      await getFileForMediaFiles(blobIdForHas);
      return true;
    } catch (errForHas) {
      return false;
    }
  }

  // A writable stream over a new, empty file for this row. The caller closes it, or aborts it and
  // calls remove.
  async function createWritableForMediaFiles(blobIdForWrite) {
    const dir = await directoryForMediaFiles();
    const handle = await dir.getFileHandle(fileNameForMediaFiles(blobIdForWrite), { create: true });
    return handle.createWritable({ keepExistingData: false });
  }

  // Writes a whole Blob or File, a piece at a time. onProgress(bytesWritten) is called as it goes.
  async function writeBlobForMediaFiles(blobIdForWrite, sourceBlob, onProgress, signal) {
    const writable = await createWritableForMediaFiles(blobIdForWrite);
    let written = 0;
    try {
      const reader = sourceBlob.stream().getReader();
      for (;;) {
        if (signal && signal.aborted) throw new Error('cancelled');
        const step = await reader.read();
        if (step.done) break;
        await writable.write(step.value);
        written += step.value.byteLength;
        if (typeof onProgress === 'function') onProgress(written);
      }
      await writable.close();
      return written;
    } catch (errForWrite) {
      try { await writable.abort(); } catch (errForAbort) { /* already closed */ }
      await removeForMediaFiles(blobIdForWrite);
      throw errForWrite;
    }
  }

  async function removeForMediaFiles(blobIdForRemove) {
    if (!isAvailableForMediaFiles()) return false;
    try {
      const dir = await directoryForMediaFiles();
      await dir.removeEntry(fileNameForMediaFiles(blobIdForRemove));
      return true;
    } catch (errForRemove) {
      return false;
    }
  }

  // The ids of every stored file, from one listing of the directory.
  async function listIdsForMediaFiles() {
    if (!isAvailableForMediaFiles()) return [];
    try {
      const dir = await directoryForMediaFiles();
      const ids = [];
      for await (const name of dir.keys()) {
        const id = idFromFileNameForMediaFiles(name);
        if (id) ids.push(id);
      }
      return ids;
    } catch (errForList) {
      return [];
    }
  }

  // Deletes the files of the given rows. Lists the directory once, so a sweep over thousands of
  // ordinary rows costs one listing, not one failed lookup each.
  async function removeManyForMediaFiles(blobIdsForRemove) {
    const wanted = new Set((Array.isArray(blobIdsForRemove) ? blobIdsForRemove : []).map(Number));
    if (!wanted.size) return 0;
    const present = await listIdsForMediaFiles();
    let removed = 0;
    for (let i = 0; i < present.length; i++) {
      if (!wanted.has(present[i])) continue;
      if (await removeForMediaFiles(present[i])) removed++;
    }
    return removed;
  }

  // Free room for the extension's storage, in bytes, or null when the browser does not say.
  async function freeBytesForMediaFiles() {
    try {
      if (!navigator.storage || typeof navigator.storage.estimate !== 'function') return null;
      const estimate = await navigator.storage.estimate();
      if (!Number.isFinite(estimate.quota) || !Number.isFinite(estimate.usage)) return null;
      return Math.max(0, estimate.quota - estimate.usage);
    } catch (errForFree) {
      return null;
    }
  }

  sharedForMediaFiles.mediaFiles = {
    DIRECTORY_NAME: DIRECTORY_NAME_FOR_MEDIA_FILES,
    isAvailable: isAvailableForMediaFiles,
    fileName: fileNameForMediaFiles,
    idFromFileName: idFromFileNameForMediaFiles,
    getFile: getFileForMediaFiles,
    hasFile: hasFileForMediaFiles,
    createWritable: createWritableForMediaFiles,
    writeBlob: writeBlobForMediaFiles,
    remove: removeForMediaFiles,
    removeMany: removeManyForMediaFiles,
    listIds: listIdsForMediaFiles,
    freeBytes: freeBytesForMediaFiles
  };
  globalScopeForMediaFiles.ABChatShared = sharedForMediaFiles;
})();

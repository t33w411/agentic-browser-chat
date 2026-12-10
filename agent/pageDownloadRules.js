// The rules of page_download, the tool that saves the images on the current page to the user's
// computer, and of a macro's Save images step, which runs the same code (agent/toolExec.js). The
// page side (tools/pageView.js) finds the images and their addresses; the offscreen document
// downloads them, checks what each file really is, and hands them to Chrome.
//
// - Only images found on the page are saved, never an address the model names, and a file is kept
//   only when its own bytes say it is a raster image. The extension comes from the bytes too, so a
//   page cannot have a program saved as photo.jpg. SVG is left out: opened from disk it can run
//   script.
// - One image comes as a file and two or more as one zip, so a save is one download. With Chrome's
//   "Ask where to save each file" on, which an extension cannot turn off, Chrome asks once per
//   download, and without the permission it may refuse a second download it was not asked for.
// - With the downloads permission (optional, asked for in a window), the file goes into
//   Downloads/ABChat/<site>/ and Chrome reports whether it saved. Without it, the file is handed to
//   Chrome as a link click in the offscreen document, which reports nothing.
// - An image that links straight to an image file is saved from the link, the larger copy.
//
// Nothing here touches the DOM or chrome.*, so it exports through the CommonJS tail under Node
// (`module` is undefined in the browser, so that branch is inert there).
(function () {
  const globalScopeForPageDownload = globalThis;
  const nsForPageDownload = globalScopeForPageDownload.ABChatAgent || {};

  const LIMITS_FOR_PAGE_DOWNLOAD = Object.freeze({
    // Images one call saves. The page side numbers at most this many, in reading order.
    maxImages: 100,
    // page_view numbers at most 24 items in one call.
    maxItems: 24,
    maxImageBytes: 50 * 1024 * 1024,
    maxTotalBytes: 300 * 1024 * 1024,
    fetchConcurrency: 4,
    fetchTimeoutMs: 30000,
    sectionChars: 120,
    minSizeMax: 10000,
    // How long the agent's call waits for its section to appear. A macro step waits as a copy does.
    findMs: 3000,
    // The bytes read to tell a file's type and its size in pixels. A JPEG's size can sit behind a
    // large block of camera data, so this is more than a header.
    headBytes: 512 * 1024,
    // A file name's length before its extension, cut at a dash.
    nameChars: 60,
    // Items the result lists one by one; the rest are counted.
    listed: 30,
    // How long the worker waits for Chrome to finish saving before it reports what is still going.
    saveWaitMs: 60000,
    // How long a file handed to Chrome stays readable, for a "Save as" dialog left open a while.
    blobKeepMs: 10 * 60 * 1000
  });

  const RASTER_EXTENSIONS_FOR_PAGE_DOWNLOAD = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
  // Names Windows will not give a file, whatever the extension.
  const RESERVED_NAMES_FOR_PAGE_DOWNLOAD = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  const GENERIC_NAMES_FOR_PAGE_DOWNLOAD = /^(image|img|photo|picture|download|file|index|default|original|full|large|thumb|thumbnail)$/i;

  // A list of whole numbers from an array or a string such as "1, 3-5", or { error }. An empty
  // array or string means none, since some models fill every field they are shown.
  function parseNumberListForPageDownload(rawForList) {
    if (rawForList === undefined || rawForList === null || rawForList === '') return { list: null };
    const parts = [];
    if (Array.isArray(rawForList)) rawForList.forEach(function (part) { parts.push(part); });
    else if (typeof rawForList === 'string' || typeof rawForList === 'number') String(rawForList).split(',').forEach(function (part) { parts.push(part); });
    else return { error: 'items must be a list of numbers from page_view, such as [1, 3].' };
    const list = [];
    for (let i = 0; i < parts.length; i++) {
      const text = String(parts[i] == null ? '' : parts[i]).trim();
      if (!text) continue;
      const range = /^(\d+)\s*-\s*(\d+)$/.exec(text);
      if (range) {
        const from = Number(range[1]);
        const to = Math.min(Number(range[2]), from + 100);
        if (from < 1 || to < from) return { error: 'The range "' + text + '" in items is not valid. Numbers start at 1.' };
        for (let n = from; n <= to; n++) if (list.indexOf(n) === -1) list.push(n);
        continue;
      }
      if (!/^\d+$/.test(text) || Number(text) < 1) return { error: 'items must hold whole numbers from 1 up; "' + text + '" is not one.' };
      if (list.indexOf(Number(text)) === -1) list.push(Number(text));
    }
    return { list: list.length ? list : null };
  }

  // The arguments as { items, section, minSize }, or { error }. An empty section or items list is
  // read as absent: it decides which form the call takes.
  function parseArgsForPageDownload(rawArgs) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};
    const section = typeof args.section === 'string' ? args.section.replace(/\s+/g, ' ').trim() : '';
    if (section.length > LIMITS_FOR_PAGE_DOWNLOAD.sectionChars) {
      return { error: 'section must be a heading of ' + LIMITS_FOR_PAGE_DOWNLOAD.sectionChars + ' characters or fewer, as the page shows it.' };
    }
    const items = parseNumberListForPageDownload(args.items);
    if (items.error) return { error: items.error };
    if (items.list && section) {
      return { error: 'Pass items or section, not both: items are numbers from your last page_view call, and section is a heading on the page.' };
    }
    if (items.list && items.list.length > LIMITS_FOR_PAGE_DOWNLOAD.maxItems) {
      return { error: 'items can name up to ' + LIMITS_FOR_PAGE_DOWNLOAD.maxItems + ' images, the most one page_view call numbers; ' + items.list.length + ' were given.' };
    }
    let minSize = 0;
    if (args.min_size !== undefined && args.min_size !== null && args.min_size !== '') {
      const number = Number(args.min_size);
      if (!Number.isInteger(number) || number < 0 || number > LIMITS_FOR_PAGE_DOWNLOAD.minSizeMax) {
        return { error: 'min_size must be a whole number of pixels from 0 to ' + LIMITS_FOR_PAGE_DOWNLOAD.minSizeMax + '.' };
      }
      minSize = number;
    }
    return { items: items.list, section: section, minSize: minSize };
  }

  // Whether a link points straight at an image file, by the end of its path.
  function isDirectImageLinkForPageDownload(urlForLink) {
    let parsed = null;
    try { parsed = new URL(String(urlForLink || '')); } catch (err) { return false; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return RASTER_EXTENSIONS_FOR_PAGE_DOWNLOAD.test(parsed.pathname);
  }

  function asciiAtForPageDownload(bytes, offset, length) {
    if (!bytes || offset + length > bytes.length) return '';
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(bytes[offset + i]);
    return text;
  }

  // What kind of image a file is, from its first bytes: { mime, ext }, or null for anything else.
  // The page's word for it (a URL ending, a content type) is never trusted.
  function sniffImageTypeForPageDownload(bytesForSniff) {
    const b = bytesForSniff;
    if (!b || b.length < 12) return null;
    if (b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return { mime: 'image/jpeg', ext: 'jpg' };
    if (b[0] === 0x89 && asciiAtForPageDownload(b, 1, 3) === 'PNG' && b[4] === 0x0D && b[5] === 0x0A && b[6] === 0x1A && b[7] === 0x0A) return { mime: 'image/png', ext: 'png' };
    const gif = asciiAtForPageDownload(b, 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return { mime: 'image/gif', ext: 'gif' };
    if (asciiAtForPageDownload(b, 0, 4) === 'RIFF' && asciiAtForPageDownload(b, 8, 4) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
    if (asciiAtForPageDownload(b, 4, 4) === 'ftyp') {
      const boxSize = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
      const end = Math.min(b.length, Math.max(16, Math.min(boxSize, 256)));
      for (let offset = 8; offset + 4 <= end; offset += 4) {
        const brand = asciiAtForPageDownload(b, offset, 4);
        if (brand === 'avif' || brand === 'avis') return { mime: 'image/avif', ext: 'avif' };
      }
      return null;
    }
    if (b[0] === 0x42 && b[1] === 0x4D && b.length >= 26) return { mime: 'image/bmp', ext: 'bmp' };
    return null;
  }

  // Whether a file that is not a raster image is an SVG drawing, from its content type or its text.
  function isSvgForPageDownload(bytesForSvg, contentTypeForSvg) {
    if (/svg/i.test(String(contentTypeForSvg || ''))) return true;
    const head = asciiAtForPageDownload(bytesForSvg || [], 0, Math.min(1024, (bytesForSvg && bytesForSvg.length) || 0));
    return /<svg[\s>]/i.test(head);
  }

  function u16beForPageDownload(b, i) { return (b[i] << 8) | b[i + 1]; }
  function u16leForPageDownload(b, i) { return b[i] | (b[i + 1] << 8); }
  function u32beForPageDownload(b, i) { return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0; }
  function i32leForPageDownload(b, i) { return b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24); }

  // A JPEG's size, from its first start-of-frame marker.
  function jpegSizeForPageDownload(b) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xFF) { i++; continue; }
      const marker = b[i + 1];
      if (marker === 0xFF) { i++; continue; }
      if (marker === 0xD8 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { i += 2; continue; }
      if ((marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) || (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)) {
        return { width: u16beForPageDownload(b, i + 7), height: u16beForPageDownload(b, i + 5) };
      }
      const length = u16beForPageDownload(b, i + 2);
      if (length < 2) return null;
      i += 2 + length;
    }
    return null;
  }

  // An image's size in pixels from its first bytes, { width, height }, or null when the bytes read
  // do not hold it. ext is what sniffImageType said the file is.
  function imageSizeForPageDownload(bytesForSize, extForSize) {
    const b = bytesForSize;
    if (!b || b.length < 24) return null;
    let size = null;
    if (extForSize === 'png') size = { width: u32beForPageDownload(b, 16), height: u32beForPageDownload(b, 20) };
    else if (extForSize === 'gif') size = { width: u16leForPageDownload(b, 6), height: u16leForPageDownload(b, 8) };
    else if (extForSize === 'bmp') size = { width: Math.abs(i32leForPageDownload(b, 18)), height: Math.abs(i32leForPageDownload(b, 22)) };
    else if (extForSize === 'jpg') size = jpegSizeForPageDownload(b);
    else if (extForSize === 'webp' && b.length >= 30) {
      const chunk = asciiAtForPageDownload(b, 12, 4);
      if (chunk === 'VP8 ') size = { width: u16leForPageDownload(b, 26) & 0x3FFF, height: u16leForPageDownload(b, 28) & 0x3FFF };
      else if (chunk === 'VP8L') {
        size = {
          width: 1 + (((b[22] & 0x3F) << 8) | b[21]),
          height: 1 + (((b[24] & 0x0F) << 10) | (b[23] << 2) | ((b[22] & 0xC0) >> 6))
        };
      } else if (chunk === 'VP8X') {
        size = { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      }
    } else if (extForSize === 'avif') {
      for (let i = 0; i + 16 <= b.length; i++) {
        if (b[i] === 0x69 && asciiAtForPageDownload(b, i, 4) === 'ispe') {
          size = { width: u32beForPageDownload(b, i + 8), height: u32beForPageDownload(b, i + 12) };
          break;
        }
      }
    }
    if (!size || !(size.width > 0) || !(size.height > 0)) return null;
    return size;
  }

  // Characters a file name keeps: letters and digits of any script, space, and . _ ( ) -. The rest
  // become a dash, so Chrome never refuses the name ("a:b?.png" is refused outright).
  function cleanNamePartForPageDownload(textForClean, maxForClean) {
    let text = String(textForClean || '').normalize('NFC');
    text = text.replace(/[^\p{L}\p{N} ._()-]+/gu, '-');
    text = text.replace(/\s+/g, ' ').replace(/-{2,}/g, '-').replace(/\.{2,}/g, '.');
    text = text.replace(/^[\s.\-]+|[\s.\-]+$/g, '');
    const max = maxForClean || LIMITS_FOR_PAGE_DOWNLOAD.nameChars;
    if (text.length > max) text = text.slice(0, max).replace(/[\s.\-]+$/g, '');
    if (RESERVED_NAMES_FOR_PAGE_DOWNLOAD.test(text)) text = 'image-' + text;
    return text;
  }

  // A name that works in an address and on every system: lowercase letters, digits and dashes.
  // Accents are dropped ("Café" -> "cafe"), apostrophes go without a gap ("Can't" -> "cant"), "&"
  // reads "and", and every other run of characters is one dash. A title in a script with no Latin
  // letters comes out empty, and the caller falls back to the address.
  function slugForPageDownload(textForSlug, maxForSlug) {
    let text = String(textForSlug || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    text = text.replace(/['\u2018\u2019\u02bc`]/g, '').replace(/&/g, ' and ');
    text = text.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const max = maxForSlug || LIMITS_FOR_PAGE_DOWNLOAD.nameChars;
    if (text.length > max) {
      text = text.slice(0, max);
      const lastDash = text.lastIndexOf('-');
      if (lastDash >= max / 2) text = text.slice(0, lastDash);
      text = text.replace(/-+$/, '');
    }
    if (RESERVED_NAMES_FOR_PAGE_DOWNLOAD.test(text)) text = 'image-' + text;
    return text;
  }

  // The decoded parts of an address's path, or [] for anything but http(s).
  function pathPartsForPageDownload(urlForParts) {
    try {
      const parsed = new URL(String(urlForParts || ''));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return [];
      return parsed.pathname.split('/').filter(Boolean).map(function (part) {
        try { return decodeURIComponent(part); } catch (err) { return part; }
      });
    } catch (err) {
      return [];
    }
  }

  // The name from a title, or '' when the title gives nothing better than a generic word.
  function titleBaseForPageDownload(titleForBase) {
    const base = slugForPageDownload(titleForBase);
    return base.length >= 2 && !GENERIC_NAMES_FOR_PAGE_DOWNLOAD.test(base) ? base : '';
  }

  // The name from the address's last part without its extension. A name that says nothing
  // ("image", "original") gets the image's number, so a zip of them does not hold image.jpg,
  // image-2.jpg, image-3.jpg in an order nobody can match to the page.
  function addressBaseForPageDownload(urlForBase, numberForBase) {
    const parts = pathPartsForPageDownload(urlForBase);
    let base = slugForPageDownload(String(parts.length ? parts[parts.length - 1] : '').replace(/\.[A-Za-z0-9]{1,5}$/, ''));
    if (!base) return 'image' + (numberForBase ? '-' + numberForBase : '');
    if (numberForBase && GENERIC_NAMES_FOR_PAGE_DOWNLOAD.test(base)) base = base + '-' + numberForBase;
    return base;
  }

  // The file name for one image: its title as a slug when it has one, else its address's last
  // part, with the extension its bytes call for.
  function fileNameForPageDownload(urlForName, extForName, numberForName, titleForName) {
    const base = titleBaseForPageDownload(titleForName) || addressBaseForPageDownload(urlForName, numberForName);
    return base + '.' + (extForName || 'jpg');
  }

  // The file names for a save. entries: [{ url, ext, n, title }], in order. A name from the address
  // that several images share gets the folder before it when those differ: every YouTube thumbnail
  // is hq720.jpg, in a folder named for its video, so "uizvk0cbid4-hq720" beats "hq720-2". What is
  // still the same after that is numbered.
  function fileNamesForPageDownload(entriesForNames) {
    const entries = Array.isArray(entriesForNames) ? entriesForNames : [];
    const named = entries.map(function (entry) {
      const item = entry || {};
      const fromTitle = titleBaseForPageDownload(item.title);
      return { item: item, base: fromTitle || addressBaseForPageDownload(item.url, item.n), fromTitle: !!fromTitle };
    });
    const parentsByBase = {};
    named.forEach(function (entry) {
      if (entry.fromTitle) return;
      const parts = pathPartsForPageDownload(entry.item.url);
      entry.parent = slugForPageDownload(parts.length > 1 ? parts[parts.length - 2] : '');
      (parentsByBase[entry.base] = parentsByBase[entry.base] || []).push(entry.parent);
    });
    named.forEach(function (entry) {
      if (entry.fromTitle || !entry.parent) return;
      const parents = parentsByBase[entry.base];
      if (parents.length < 2 || parents.every(function (parent) { return parent === entry.parent; })) return;
      entry.base = slugForPageDownload(entry.parent + '-' + entry.base, LIMITS_FOR_PAGE_DOWNLOAD.nameChars + 20);
    });
    return uniqueNamesForPageDownload(named.map(function (entry) { return entry.base + '.' + (entry.item.ext || 'jpg'); }));
  }

  // Names made distinct, ignoring case, by "-2", "-3" before the extension.
  function uniqueNamesForPageDownload(namesForUnique) {
    const seen = {};
    return (Array.isArray(namesForUnique) ? namesForUnique : []).map(function (name) {
      const text = String(name || 'image.jpg');
      const dot = text.lastIndexOf('.');
      const stem = dot > 0 ? text.slice(0, dot) : text;
      const ext = dot > 0 ? text.slice(dot) : '';
      let candidate = text;
      let count = 1;
      while (seen[candidate.toLowerCase()]) {
        count++;
        candidate = stem + '-' + count + ext;
      }
      seen[candidate.toLowerCase()] = true;
      return candidate;
    });
  }

  function hostOfForPageDownload(pageUrlForHost) {
    try {
      const host = new URL(String(pageUrlForHost || '')).hostname;
      return cleanNamePartForPageDownload(host, 100) || 'page';
    } catch (err) {
      return 'page';
    }
  }

  // The folder under Downloads that files saved with the downloads permission go in.
  function folderForPageDownload(pageUrlForFolder) {
    return 'ABChat/' + hostOfForPageDownload(pageUrlForFolder);
  }

  function pad2ForPageDownload(n) { return n < 10 ? '0' + n : String(n); }

  // "example.com-images-2026-12-10.zip", in the user's local date. Chrome adds " (1)" to a second,
  // which no setting of ours changes.
  function zipNameForPageDownload(pageUrlForZip, dateForZip) {
    const date = dateForZip instanceof Date ? dateForZip : new Date();
    const day = date.getFullYear() + '-' + pad2ForPageDownload(date.getMonth() + 1) + '-' + pad2ForPageDownload(date.getDate());
    return hostOfForPageDownload(pageUrlForZip) + '-images-' + day + '.zip';
  }

  // 'zip' or 'files': two or more images are one zip, with or without the downloads permission.
  // Separate files cost a Save dialog each when Chrome asks where to save every file.
  function planDeliveryForPageDownload(countForPlan) {
    const count = Math.max(0, Math.floor(Number(countForPlan) || 0));
    return count > 1 ? 'zip' : 'files';
  }

  // The addresses to try for each image the page side found, in order: the image file its link
  // points at, then the image itself. An image whose first address another image already has is
  // skipped, so a thumbnail and its zoomed copy save once. images: [{ n, url?, dataUrl?, link? }].
  // Returns { tries: [{ n, image, sources: [{ url } | { dataUrl }], from }], skipped: [{ n, reason }] }.
  function planFetchesForPageDownload(imagesForPlan) {
    const tries = [];
    const skipped = [];
    const firstByAddress = {};
    (Array.isArray(imagesForPlan) ? imagesForPlan : []).forEach(function (image) {
      if (!image) return;
      const sources = [];
      const link = String(image.link || '');
      const url = String(image.url || '');
      if (link && link !== url && isDirectImageLinkForPageDownload(link)) sources.push({ url: link, from: 'link' });
      if (url) sources.push({ url: url, from: 'image' });
      else if (image.dataUrl) sources.push({ dataUrl: String(image.dataUrl), from: 'image' });
      if (!sources.length) {
        skipped.push({ n: image.n, reason: 'It has no address to download it from.' });
        return;
      }
      const key = sources[0].url || ('inline:' + image.n);
      if (firstByAddress[key] != null) {
        skipped.push({ n: image.n, reason: 'The same file as image ' + firstByAddress[key] + '.' });
        return;
      }
      firstByAddress[key] = image.n;
      tries.push({ n: image.n, image: image, sources: sources });
    });
    return { tries: tries, skipped: skipped };
  }

  // A file's size as a person reads it. In MB alone, a 40 KB thumbnail read "0 MB", and the model
  // told the user the file might be broken.
  function sizeTextForPageDownload(bytesForSize) {
    const bytes = Math.max(0, Math.round(Number(bytesForSize) || 0));
    if (bytes < 1024) return bytes + (bytes === 1 ? ' byte' : ' bytes');
    if (bytes < 1048576) return Math.min(1023, Math.round(bytes / 1024)) + ' KB';
    const mb = bytes / 1048576;
    return mb >= 10 ? Math.round(mb) + ' MB' : (Math.round(mb * 10) / 10) + ' MB';
  }

  // The result the model reads. saved: [{ n, name, width, height, bytes, from }]. delivery:
  // { as: 'files' | 'zip', allowed, zipName?, folder, states?: [{ state, error }] }, where states
  // are Chrome's answers for each file handed to it with the permission, in order. permission is
  // what the permission check gave: 'allowed', 'declined', 'closed', 'timeout' or 'not-asked'.
  function buildResultForPageDownload(inputForResult) {
    const input = inputForResult || {};
    const page = input.page || {};
    const saved = Array.isArray(input.saved) ? input.saved : [];
    const skipped = Array.isArray(input.skipped) ? input.skipped.slice() : [];
    const delivery = input.delivery || {};
    const states = Array.isArray(delivery.states) ? delivery.states : null;
    const out = { ok: true, page: { title: String(page.title || ''), url: String(page.url || '') } };
    let savedItems = saved;
    let failedNote = '';
    if (delivery.allowed && states) {
      if (delivery.as === 'zip') {
        const zipState = states[0] || { state: 'interrupted', error: 'no answer' };
        if (zipState.state === 'interrupted') {
          return {
            ok: false,
            error: 'Chrome did not save the zip (' + String(zipState.error || 'interrupted') + ').' + (zipState.error === 'USER_CANCELED' ? ' The user closed the save dialog.' : ''),
            page: out.page
          };
        }
        if (zipState.state === 'in_progress') failedNote = 'Chrome was still saving the zip when the tool stopped waiting.';
      } else {
        const kept = [];
        const cancelled = [];
        saved.forEach(function (item, index) {
          const state = states[index] || { state: 'interrupted', error: 'no answer' };
          if (state.state === 'interrupted') {
            skipped.push({ n: item.n, reason: 'Chrome did not save it (' + String(state.error || 'interrupted') + ').' });
            if (state.error === 'USER_CANCELED') cancelled.push(item.n);
            return;
          }
          if (state.state === 'in_progress') item = Object.assign({}, item, { still_saving: true });
          kept.push(item);
        });
        if (!kept.length) {
          return {
            ok: false,
            error: 'Chrome did not save any of the images.' + (cancelled.length ? ' The user closed the save dialog for ' + cancelled.length + ' of them.' : ''),
            skipped: skipped.slice(0, LIMITS_FOR_PAGE_DOWNLOAD.listed),
            page: out.page
          };
        }
        savedItems = kept;
        if (kept.some(function (item) { return item.still_saving; })) failedNote = 'Chrome was still saving some files when the tool stopped waiting; they are marked still_saving.';
      }
    }
    out.saved = savedItems.length;
    out.as = delivery.as === 'zip' ? 'zip' : 'files';
    out.where = delivery.allowed ? 'Downloads/' + String(delivery.folder || '') : 'the Downloads folder';
    if (out.as === 'zip') out.file = String(delivery.zipName || '');
    out.confirmed = Boolean(delivery.allowed && states);
    out.items = savedItems.slice(0, LIMITS_FOR_PAGE_DOWNLOAD.listed).map(function (item) {
      const entry = { n: item.n, file: String(item.name || '') };
      if (item.width > 0 && item.height > 0) entry.size = item.width + ' x ' + item.height;
      if (item.bytes > 0) entry.bytes = sizeTextForPageDownload(item.bytes);
      if (item.from === 'link') entry.from = 'the larger image its link points to';
      if (item.still_saving) entry.still_saving = true;
      return entry;
    });
    if (savedItems.length > out.items.length) out.items_not_listed = savedItems.length - out.items.length;
    if (skipped.length) {
      out.skipped = skipped.slice(0, LIMITS_FOR_PAGE_DOWNLOAD.listed);
      if (skipped.length > out.skipped.length) out.skipped_not_listed = skipped.length - out.skipped.length;
    }
    const notes = [];
    if (input.overMax > 0) notes.push(input.overMax + ' more image' + (input.overMax === 1 ? ' was' : 's were') + ' on the page past the limit of ' + LIMITS_FOR_PAGE_DOWNLOAD.maxImages + ' a call. Name a section to save those.');
    if (!out.confirmed) {
      notes.push('The file was handed to Chrome, but without the downloads permission the extension cannot see whether it saved. Tell the user it should be in their Downloads folder, not that it is.');
      if (input.permission === 'declined') notes.push('The user chose not to let the extension manage downloads. Settings, Downloads, turns it on.');
    }
    if (failedNote) notes.push(failedNote);
    if (notes.length) out.note = notes.join(' ');
    return out;
  }

  // The one line a macro's run card shows for a Save images step that saved.
  function stepDetailForPageDownload(resultForDetail) {
    const result = resultForDetail || {};
    const count = Number(result.saved) || 0;
    const what = count + ' image' + (count === 1 ? '' : 's');
    let text = result.as === 'zip'
      ? 'Saved ' + what + ' as ' + (result.file || 'a zip') + ' in ' + result.where + '.'
      : 'Saved ' + what + ' to ' + result.where + '.';
    if (!result.confirmed) text += ' Chrome was handed the file; without the downloads permission the extension cannot see that it saved.';
    const skippedCount = (Array.isArray(result.skipped) ? result.skipped.length : 0) + (Number(result.skipped_not_listed) || 0);
    if (skippedCount) text += ' ' + skippedCount + ' left out.';
    return text;
  }

  nsForPageDownload.pageDownloadRules = {
    LIMITS: LIMITS_FOR_PAGE_DOWNLOAD,
    parseNumberList: parseNumberListForPageDownload,
    parseArgs: parseArgsForPageDownload,
    isDirectImageLink: isDirectImageLinkForPageDownload,
    sniffImageType: sniffImageTypeForPageDownload,
    isSvg: isSvgForPageDownload,
    imageSize: imageSizeForPageDownload,
    cleanNamePart: cleanNamePartForPageDownload,
    slug: slugForPageDownload,
    fileName: fileNameForPageDownload,
    fileNames: fileNamesForPageDownload,
    uniqueNames: uniqueNamesForPageDownload,
    sizeText: sizeTextForPageDownload,
    folderFor: folderForPageDownload,
    zipName: zipNameForPageDownload,
    planDelivery: planDeliveryForPageDownload,
    planFetches: planFetchesForPageDownload,
    buildResult: buildResultForPageDownload,
    stepDetail: stepDetailForPageDownload
  };
  globalScopeForPageDownload.ABChatAgent = nsForPageDownload;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForPageDownload.pageDownloadRules;
  }
})();

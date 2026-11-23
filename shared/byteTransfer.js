// Moves a file's bytes between extension contexts in pieces. Chrome refuses any extension message
// over 64 MiB, and runtime messages are JSON, so bytes travel as base64 (4/3 of their size). A
// 50 MB attachment is about 67 MB of base64, and the panel used to send it as an array of numbers,
// about 3.6 characters a byte, which failed from about 17 MB.
//
// The sender splits the text at a multiple of 4 characters, so each piece of base64 is whole base64
// of its own 3-byte-aligned bytes, and the receiver gets the whole by joining the pieces in order.
// Any other text can go the same way: a cut never falls inside a surrogate pair. Each piece is a
// message of its own, sent after the previous one is acknowledged. The receiver keeps the pieces
// under a transfer id until the message that uses them takes them, and drops any that sit unused
// for longer than STALE_MS, such as an upload whose tab closed.
//
// packFields and unpackFields do this for the large fields of any message: a field over
// INLINE_MAX_CHARS is sent ahead as a transfer and replaced by an entry in __transfers, and the
// receiving side puts it back before it reads the message.
//
// Pure: chrome.runtime is passed in by the caller, so tests/byteTransfer.test.js can require it.
(function () {
  const globalScopeForByteTransfer = globalThis;
  const sharedForByteTransfer = globalScopeForByteTransfer.ABChatShared || {};

  const CHUNK_ACTION_FOR_BYTE_TRANSFER = 'abchatByteTransferChunk';
  // 8 MiB of base64 a message: far under the cap, with the message's JSON around it.
  const CHUNK_CHARS_FOR_BYTE_TRANSFER = 8 * 1024 * 1024;
  // One transfer holds at most this much base64: a 50 MB file is about 70 million characters.
  const MAX_TRANSFER_CHARS_FOR_BYTE_TRANSFER = 80 * 1024 * 1024;
  // A field up to this size stays in its message. Over it, packFields sends it as a transfer. A
  // message has only a few such fields, so together they stay far under the cap.
  const INLINE_MAX_CHARS_FOR_BYTE_TRANSFER = 4 * 1024 * 1024;
  // All transfers waiting in one context together, so a burst of uploads cannot fill its memory.
  const MAX_HELD_CHARS_FOR_BYTE_TRANSFER = 320 * 1024 * 1024;
  const STALE_MS_FOR_BYTE_TRANSFER = 2 * 60 * 1000;
  // About two seconds of silence before giving up, the same patience the worker gives a newly
  // created offscreen document before its job message is acknowledged.
  const SEND_ATTEMPTS_FOR_BYTE_TRANSFER = 8;
  const SEND_RETRY_MS_FOR_BYTE_TRANSFER = 250;

  // Base64 of bytes, built a slice at a time so no single call gets millions of arguments.
  function base64FromBytesForByteTransfer(bytesForEncode) {
    const bytes = bytesForEncode instanceof Uint8Array ? bytesForEncode : new Uint8Array(bytesForEncode || 0);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
  }

  function bytesFromBase64ForByteTransfer(base64ForDecode) {
    const binary = atob(String(base64ForDecode || ''));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // The bytes a data URL holds, worked out from its text without decoding a base64 payload: 3 bytes
  // for every 4 characters, less one for each '=' of padding. Any other payload is percent-encoded
  // text, counted as its UTF-8 bytes. Not a data URL: 0.
  function dataUrlByteLengthForByteTransfer(dataUrlForLength) {
    const text = String(dataUrlForLength || '');
    const comma = text.indexOf(',');
    if (text.indexOf('data:') !== 0 || comma === -1) return 0;
    const payloadChars = text.length - comma - 1;
    if (/;base64$/i.test(text.slice(0, comma))) {
      const padding = text.endsWith('==') ? 2 : (text.endsWith('=') ? 1 : 0);
      return Math.max(0, Math.floor(payloadChars * 3 / 4) - padding);
    }
    try {
      return new TextEncoder().encode(decodeURIComponent(text.slice(comma + 1))).length;
    } catch (err) {
      return payloadChars;
    }
  }

  // Pieces of at most chunkChars characters, each a multiple of 4 except the last, so every
  // piece of base64 decodes on its own and the pieces joined are the whole. A cut that would fall
  // between the two halves of a surrogate pair moves back one character: each piece is serialized
  // on its own, and a lone half can come out the other side as U+FFFD.
  function splitBase64ForByteTransfer(base64ForSplit, chunkCharsForSplit) {
    const text = String(base64ForSplit || '');
    const size = Math.max(4, Math.floor((Number(chunkCharsForSplit) || CHUNK_CHARS_FOR_BYTE_TRANSFER) / 4) * 4);
    const pieces = [];
    let offset = 0;
    while (offset < text.length) {
      let end = Math.min(text.length, offset + size);
      if (end < text.length) {
        const before = text.charCodeAt(end - 1);
        if (before >= 0xD800 && before <= 0xDBFF) end -= 1;
      }
      pieces.push(text.slice(offset, end));
      offset = end;
    }
    if (!pieces.length) pieces.push('');
    return pieces;
  }

  function newTransferIdForByteTransfer() {
    return 'bt-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  // The receiving side. One per context; role is 'worker' or 'offscreen', and a piece addressed to
  // another role is not answered, so the context it is for gives the acknowledgement.
  function createReceiverForByteTransfer(roleForReceiver, nowForReceiver) {
    const now = typeof nowForReceiver === 'function' ? nowForReceiver : Date.now;
    const held = new Map();
    let heldChars = 0;

    function drop(transferId) {
      const entry = held.get(transferId);
      if (!entry) return;
      heldChars -= entry.chars;
      held.delete(transferId);
    }

    function dropStale() {
      const cutoff = now() - STALE_MS_FOR_BYTE_TRANSFER;
      held.forEach(function (entry, transferId) { if (entry.touchedAt < cutoff) drop(transferId); });
    }

    // Returns the acknowledgement to send back, or null when the message is not a piece for this
    // role, in which case the caller sends nothing.
    function receive(message) {
      if (!message || message.action !== CHUNK_ACTION_FOR_BYTE_TRANSFER || message.to !== roleForReceiver) return null;
      dropStale();
      const transferId = String(message.transferId || '');
      const index = Number(message.index);
      const count = Number(message.count);
      const data = typeof message.data === 'string' ? message.data : null;
      if (!transferId || !Number.isInteger(count) || count < 1 || !Number.isInteger(index) || index < 0 || index >= count || data === null) {
        return { ok: false, error: 'A malformed piece of a file transfer was refused.' };
      }
      let entry = held.get(transferId);
      if (!entry) {
        entry = { pieces: new Array(count), received: 0, chars: 0, count: count, touchedAt: now() };
        held.set(transferId, entry);
      }
      if (entry.count !== count) {
        drop(transferId);
        return { ok: false, error: 'A file transfer changed its piece count, so it was dropped.' };
      }
      if (entry.pieces[index] === undefined) {
        if (entry.chars + data.length > MAX_TRANSFER_CHARS_FOR_BYTE_TRANSFER || heldChars + data.length > MAX_HELD_CHARS_FOR_BYTE_TRANSFER) {
          drop(transferId);
          return { ok: false, error: 'The file is too large to transfer.' };
        }
        entry.pieces[index] = data;
        entry.received += 1;
        entry.chars += data.length;
        heldChars += data.length;
      }
      entry.touchedAt = now();
      return { ok: true, received: entry.received, count: entry.count };
    }

    // The whole base64 of a complete transfer, removed from the store; null when the id is
    // unknown, has expired, or is still missing pieces.
    function take(transferIdForTake) {
      dropStale();
      const transferId = String(transferIdForTake || '');
      const entry = held.get(transferId);
      if (!entry || entry.received !== entry.count) return null;
      const whole = entry.pieces.join('');
      drop(transferId);
      return whole;
    }

    function heldCharsForTest() { return heldChars; }

    return { receive: receive, take: take, heldChars: heldCharsForTest };
  }

  // Sends base64 in pieces to the context named by `to`, through sendMessage(message), which must
  // resolve to the receiver's acknowledgement. A piece with no acknowledgement is sent again a few
  // times, since a context that has just been created may not be listening yet. Resolves to the
  // transfer id for the message that uses the bytes, or rejects with the reason.
  async function sendForByteTransfer(base64ForSend, optionsForSend) {
    const options = optionsForSend || {};
    if (typeof options.sendMessage !== 'function') throw new Error('No way to send the file.');
    const pieces = splitBase64ForByteTransfer(base64ForSend, options.chunkChars);
    const transferId = newTransferIdForByteTransfer();
    const wait = typeof options.wait === 'function'
      ? options.wait
      : function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
    for (let index = 0; index < pieces.length; index++) {
      let answer = null;
      for (let attempt = 0; attempt < SEND_ATTEMPTS_FOR_BYTE_TRANSFER; attempt++) {
        try {
          answer = await options.sendMessage({
            action: CHUNK_ACTION_FOR_BYTE_TRANSFER,
            to: options.to,
            transferId: transferId,
            index: index,
            count: pieces.length,
            data: pieces[index]
          });
        } catch (err) {
          answer = { ok: false, error: (err && err.message) || String(err) };
        }
        if (answer && answer.ok === true) break;
        // A refusal is final; only silence is worth another try.
        if (answer && answer.ok === false && answer.error) break;
        await wait(SEND_RETRY_MS_FOR_BYTE_TRANSFER);
      }
      if (!answer || answer.ok !== true) {
        throw new Error((answer && answer.error) || 'The file could not be handed over.');
      }
    }
    return transferId;
  }

  // Registers the receiver on an onMessage event (chrome.runtime.onMessage). Once per role.
  const listeningForByteTransfer = {};
  function listenForByteTransfer(roleForListen, onMessageForListen) {
    if (listeningForByteTransfer[roleForListen]) return listeningForByteTransfer[roleForListen];
    const receiver = createReceiverForByteTransfer(roleForListen);
    listeningForByteTransfer[roleForListen] = receiver;
    if (onMessageForListen && typeof onMessageForListen.addListener === 'function') {
      onMessageForListen.addListener(function (message, sender, sendResponse) {
        const answer = receiver.receive(message);
        if (!answer) return false;
        sendResponse(answer);
        return false;
      });
    }
    return receiver;
  }

  // The receiver listen() registered for a role, or null before it has.
  function receiverForByteTransfer(roleForReceiver) {
    return listeningForByteTransfer[roleForReceiver] || null;
  }

  // A copy of message with each named field over INLINE_MAX_CHARS sent ahead as a transfer and
  // left out. A string goes as it is; anything else goes as its JSON. The copy's __transfers names
  // each one, for unpackFields. options are send()'s: { to, sendMessage }.
  async function packFieldsForByteTransfer(messageForPack, fieldsForPack, optionsForPack) {
    if (!messageForPack || typeof messageForPack !== 'object') return messageForPack;
    const packed = Object.assign({}, messageForPack);
    const transfers = {};
    let any = false;
    for (const field of fieldsForPack || []) {
      const value = packed[field];
      if (value === undefined || value === null) continue;
      const isText = typeof value === 'string';
      const text = isText ? value : JSON.stringify(value);
      if (typeof text !== 'string' || text.length <= INLINE_MAX_CHARS_FOR_BYTE_TRANSFER) continue;
      transfers[field] = { id: await sendForByteTransfer(text, optionsForPack), json: !isText };
      delete packed[field];
      any = true;
    }
    if (any) packed.__transfers = transfers;
    return packed;
  }

  // The message packFields made, whole again, from the receiver its transfers went to. Throws when
  // one did not arrive, so a caller never reads a message with a field missing.
  function unpackFieldsForByteTransfer(messageForUnpack, receiverForUnpack) {
    if (!messageForUnpack || typeof messageForUnpack !== 'object' || !messageForUnpack.__transfers) return messageForUnpack;
    const whole = Object.assign({}, messageForUnpack);
    const transfers = whole.__transfers;
    delete whole.__transfers;
    Object.keys(transfers).forEach(function (field) {
      const entry = transfers[field] || {};
      const text = receiverForUnpack ? receiverForUnpack.take(entry.id) : null;
      if (text === null) throw new Error('The file did not arrive whole. Try again.');
      whole[field] = entry.json ? JSON.parse(text) : text;
    });
    return whole;
  }

  sharedForByteTransfer.byteTransfer = {
    CHUNK_ACTION: CHUNK_ACTION_FOR_BYTE_TRANSFER,
    CHUNK_CHARS: CHUNK_CHARS_FOR_BYTE_TRANSFER,
    MAX_TRANSFER_CHARS: MAX_TRANSFER_CHARS_FOR_BYTE_TRANSFER,
    INLINE_MAX_CHARS: INLINE_MAX_CHARS_FOR_BYTE_TRANSFER,
    STALE_MS: STALE_MS_FOR_BYTE_TRANSFER,
    SEND_ATTEMPTS: SEND_ATTEMPTS_FOR_BYTE_TRANSFER,
    base64FromBytes: base64FromBytesForByteTransfer,
    dataUrlByteLength: dataUrlByteLengthForByteTransfer,
    bytesFromBase64: bytesFromBase64ForByteTransfer,
    split: splitBase64ForByteTransfer,
    createReceiver: createReceiverForByteTransfer,
    send: sendForByteTransfer,
    listen: listenForByteTransfer,
    receiverFor: receiverForByteTransfer,
    packFields: packFieldsForByteTransfer,
    unpackFields: unpackFieldsForByteTransfer
  };
  globalScopeForByteTransfer.ABChatShared = sharedForByteTransfer;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = sharedForByteTransfer.byteTransfer;
  }
})();

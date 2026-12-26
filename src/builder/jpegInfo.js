// Reads the frame header of a JPEG, so the builder (and the dev server) can check
// the bytes it is about to publish rather than trust the file extension, and removes the
// embedded color profile browsers add on export (the deck's own cards have none).
// Pure ESM, no DOM: it runs in the browser and in Node.

// "ICC_PROFILE\0": how an APP2 segment says it carries a color profile.
const ICC_ID = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0x00];
const isProfile = (bytes, payloadAt, payloadLength) =>
  payloadLength >= ICC_ID.length && ICC_ID.every((byte, i) => bytes[payloadAt + i] === byte);

/**
 * The same JPEG without its embedded ICC color profile (APP2). Nothing else is touched, and the
 * image data is copied byte for byte, so the pixels do not change. Returns the input itself when
 * there is no profile to remove or the bytes are not a JPEG this function understands.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function stripJpegProfile(bytes) {
  if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const kept = [bytes.subarray(0, 2)];
  let removed = false;
  let pos = 2;
  while (pos + 3 < bytes.length) {
    if (bytes[pos] !== 0xff) return bytes;
    const marker = bytes[pos + 1];
    if (marker === 0xda) {
      // Start of scan: the rest is image data.
      kept.push(bytes.subarray(pos));
      pos = bytes.length;
      break;
    }
    if (marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      kept.push(bytes.subarray(pos, pos + 2));
      pos += 2;
      continue;
    }
    const length = (bytes[pos + 2] << 8) | bytes[pos + 3];
    if (marker === 0xff || length < 2 || pos + 2 + length > bytes.length) return bytes;
    if (marker === 0xe2 && isProfile(bytes, pos + 4, length - 2)) removed = true;
    else kept.push(bytes.subarray(pos, pos + 2 + length));
    pos += 2 + length;
  }
  if (!removed || pos < bytes.length) return bytes;
  const out = new Uint8Array(kept.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of kept) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

const SAMPLING = {
  0x11: '4:4:4',
  0x21: '4:2:2',
  0x12: '4:4:0',
  0x22: '4:2:0',
  0x41: '4:1:1',
};

/**
 * @param {Uint8Array} bytes
 * @returns {{ ok: true, width: number, height: number, components: number, sampling: string,
 *   progressive: boolean, precision: number, hasProfile: boolean } | { ok: false, reason: string }}
 */
export function readJpegInfo(bytes) {
  if (!bytes || bytes.length < 4) return { ok: false, reason: 'The file is empty.' };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return { ok: false, reason: 'The file is not a JPEG.' };
  }

  let pos = 2;
  let hasProfile = false;
  while (pos + 3 < bytes.length) {
    if (bytes[pos] !== 0xff) return { ok: false, reason: 'The JPEG is damaged.' };
    let marker = bytes[pos + 1];
    while (marker === 0xff && pos + 2 < bytes.length) {
      pos += 1;
      marker = bytes[pos + 1];
    }
    pos += 2;

    // Markers with no length: SOI, TEM, RSTn.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    // End of image, or start of scan before any frame header.
    if (marker === 0xd9 || marker === 0xda) break;

    const length = (bytes[pos] << 8) | bytes[pos + 1];
    if (length < 2 || pos + length > bytes.length) return { ok: false, reason: 'The JPEG is damaged.' };
    if (marker === 0xe2 && isProfile(bytes, pos + 2, length - 2)) hasProfile = true;

    if (SOF_MARKERS.has(marker)) {
      const precision = bytes[pos + 2];
      const height = (bytes[pos + 3] << 8) | bytes[pos + 4];
      const width = (bytes[pos + 5] << 8) | bytes[pos + 6];
      const components = bytes[pos + 7];
      if (!width || !height || (components !== 1 && components !== 3)) {
        return { ok: false, reason: 'The JPEG has an unsupported layout.' };
      }
      const factors = [];
      for (let i = 0; i < components; i += 1) factors.push(bytes[pos + 9 + i * 3]);

      let sampling = 'grayscale';
      if (components === 3) {
        const chromaFlat = factors[1] === 0x11 && factors[2] === 0x11;
        sampling = chromaFlat ? SAMPLING[factors[0]] || 'other' : 'other';
      }
      return {
        ok: true,
        width,
        height,
        components,
        sampling,
        progressive: marker === 0xc2,
        precision,
        hasProfile,
      };
    }
    pos += length;
  }
  return { ok: false, reason: 'The JPEG has no image data.' };
}

// Reads the frame header of a JPEG, so the builder (and the dev server) can check
// the bytes it is about to publish rather than trust the file extension.
// Pure ESM, no DOM: it runs in the browser and in Node.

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
 *   progressive: boolean, precision: number } | { ok: false, reason: string }}
 */
export function readJpegInfo(bytes) {
  if (!bytes || bytes.length < 4) return { ok: false, reason: 'The file is empty.' };
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return { ok: false, reason: 'The file is not a JPEG.' };
  }

  let pos = 2;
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
      };
    }
    pos += length;
  }
  return { ok: false, reason: 'The JPEG has no image data.' };
}

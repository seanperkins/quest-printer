import { MAX_BAND_ROWS, PRINTER_WIDTH_BYTES, PRINTER_WIDTH_DOTS } from './protocol';

/** Packs RGBA pixels into 1-bit rows, MSB first, 1 = black. Transparency counts as white paper. */
export function rasterizeImageData(
  img: { width: number; height: number; data: Uint8ClampedArray },
  threshold = 160,
): Uint8Array {
  if (img.width !== PRINTER_WIDTH_DOTS) {
    throw new RangeError(`Image must be ${PRINTER_WIDTH_DOTS}px wide, got ${img.width}`);
  }
  if (img.data.length !== img.width * img.height * 4) {
    throw new RangeError('Image data does not match its dimensions');
  }
  const packed = new Uint8Array(PRINTER_WIDTH_BYTES * img.height);
  for (let pixel = 0; pixel < img.width * img.height; pixel += 1) {
    const [r, g, b, a] = img.data.subarray(pixel * 4, pixel * 4 + 4);
    // Integer weights keep an exact gray of `threshold` from rounding below it.
    const gray = (299 * r + 587 * g + 114 * b) / 1000;
    if (255 - ((255 - gray) * a) / 255 < threshold) {
      // Width is a whole number of bytes, so the pixel index maps straight onto a bit index.
      packed[pixel >> 3] |= 0x80 >> (pixel & 7);
    }
  }
  return packed;
}

export function sliceRasterBands(
  packed: Uint8Array,
  height: number,
  maxBandRows = MAX_BAND_ROWS,
): { rows: number; data: Uint8Array }[] {
  if (packed.length !== height * PRINTER_WIDTH_BYTES) {
    throw new RangeError('Packed bitmap does not match its height');
  }
  const bands: { rows: number; data: Uint8Array }[] = [];
  for (let top = 0; top < height; top += maxBandRows) {
    const rows = Math.min(maxBandRows, height - top);
    bands.push({ rows, data: packed.subarray(top * PRINTER_WIDTH_BYTES, (top + rows) * PRINTER_WIDTH_BYTES) });
  }
  return bands;
}

import { rasterizeImageData, sliceRasterBands } from '../rasterizer';

function image(height: number, width = 384) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function paint(img: ReturnType<typeof image>, x: number, y: number, gray: number, alpha = 255) {
  img.data.set([gray, gray, gray, alpha], (y * img.width + x) * 4);
}

describe('rasterizer', () => {
  it('requires a 384px wide image with matching data', () => {
    expect(() => rasterizeImageData(image(1, 383))).toThrow(/384/);
    expect(() => rasterizeImageData({ width: 384, height: 2, data: new Uint8ClampedArray(4) })).toThrow(RangeError);
  });

  it('packs MSB-first with 1 as a black dot', () => {
    const img = image(2);
    paint(img, 0, 0, 0);
    paint(img, 9, 0, 0);
    paint(img, 383, 1, 0);
    const packed = rasterizeImageData(img);
    expect(packed).toHaveLength(96);
    expect([packed[0], packed[1], packed[95]]).toEqual([0x80, 0x40, 0x01]);
    expect(packed.reduce((sum, byte) => sum + byte, 0)).toBe(0x80 + 0x40 + 0x01);
  });

  it('prints only luminance strictly below the threshold, treating transparency as white', () => {
    const img = image(1);
    paint(img, 0, 0, 159);
    paint(img, 1, 0, 160);
    paint(img, 2, 0, 0, 0);
    expect(rasterizeImageData(img)[0]).toBe(0x80);
    expect(rasterizeImageData(img, 200)[0]).toBe(0xc0);
  });

  it('slices into bands of at most 48 rows', () => {
    const packed = new Uint8Array(48 * 100).map((_, i) => i % 251);
    const bands = sliceRasterBands(packed, 100);
    expect(bands.map((b) => b.rows)).toEqual([48, 48, 4]);
    expect(bands.map((b) => b.data.length)).toEqual([2304, 2304, 192]);
    expect(bands[2].data).toEqual(packed.slice(4608));
    expect(() => sliceRasterBands(packed, 99)).toThrow(RangeError);
  });
});

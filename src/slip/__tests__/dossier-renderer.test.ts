import { DEFAULT_MISSIONS } from '../../../shared/default-missions';
import { THEME_LIST, type ThemeId } from '../../../shared/themes';
import { renderDossierSlip, type CanvasFactory } from '../dossier-renderer';

interface TextDraw {
  text: string;
  x: number;
  y: number;
  font: string;
  width: number;
  align: string;
  color: string;
}

function recorder() {
  const texts: TextDraw[] = [];
  const rects: { x: number; y: number; w: number; h: number; color: string }[] = [];
  const sizes: { width: number; height: number }[] = [];
  const factory: CanvasFactory = (width, height) => {
    sizes.push({ width, height });
    const context = {
      font: '',
      fillStyle: '',
      textAlign: 'left' as CanvasTextAlign,
      textBaseline: 'alphabetic' as CanvasTextBaseline,
      fillRect(x: number, y: number, w: number, h: number) {
        rects.push({ x, y, w, h, color: context.fillStyle });
      },
      fillText(text: string, x: number, y: number) {
        const { font, textAlign: align, fillStyle: color } = context;
        texts.push({ text, x, y, font, align, color, width: context.measureText(text).width });
      },
      measureText: (text: string) => ({ width: text.length * Number(/(\d+)px/.exec(context.font)![1]) * 0.55 }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4).fill(255),
      }),
    };
    return { width, height, getContext: () => context, toDataURL: () => 'data:image/png;base64,AAAA' };
  };
  return { factory, texts, rects, sizes };
}

function render(missionText: string, extra: { isTestPrint?: boolean; theme?: ThemeId } = {}) {
  const rec = recorder();
  const result = renderDossierSlip({ directiveNum: 14, missionText, canvasFactory: rec.factory, ...extra });
  return { ...rec, result };
}

const textOf = (draws: TextDraw[]) => draws.map((d) => d.text);
const body = (draws: TextDraw[]) => draws.filter((d) => d.font.includes('system-ui'));

describe('renderDossierSlip', () => {
  it('returns a 384px slip whose image data matches its height', () => {
    const { result, sizes } = render('Do a yoga pose');
    expect(result.width).toBe(384);
    expect(sizes.at(-1)).toEqual({ width: 384, height: result.height });
    expect(result.imageData.height).toBe(result.height);
    expect(result.previewDataUrl).toBe('data:image/png;base64,AAAA');
  });

  it('draws the classified layout', () => {
    const { texts, rects } = render('Do a yoga pose');
    expect(textOf(texts)).toEqual([
      'TOP SECRET // EYES ONLY',
      'DIRECTIVE #014',
      'CLEARANCE: PARTY',
      'YOUR ASSIGNMENT:',
      'Do a yoga pose',
      '[ ] COMPLETE',
      '[ ] BURN AFTER',
    ]);
    expect(rects).toContainEqual({ x: 0, y: 12, w: 384, h: 44, color: '#000' });
    expect(texts[0]).toMatchObject({ align: 'center', x: 192, color: '#fff' });
    expect(texts[2]).toMatchObject({ align: 'right', x: 376, color: '#000' });
    expect(rects.every((r) => r.color === '#000' || r.color === '#fff')).toBe(true);
  });

  it('draws a double border inset 8px and a dashed tear line 12px above the bottom', () => {
    const { rects, result } = render('Do a yoga pose');
    const outerTop = rects.find((r) => r.x === 8 && r.w === 368 && r.h === 3)!;
    const innerTop = rects.find((r) => r.x === 14 && r.w === 356 && r.h === 1)!;
    expect(innerTop.y - outerTop.y).toBe(6);
    const dashes = rects.filter((r) => r.y === result.height - 14);
    expect(dashes.length).toBeGreaterThan(10);
    expect(dashes.every((r) => r.h === 2 && r.w < 16)).toBe(true);
  });

  it('uses local system font stacks only', () => {
    for (const { font } of render('Do a yoga pose').texts) {
      expect(font).toMatch(/(ui-monospace, "Roboto Mono", monospace|system-ui, -apple-system, "Roboto", sans-serif)$/);
    }
  });

  it('steps the body font down above 110 characters', () => {
    const words = 'aaaa '.repeat(22);
    expect(words).toHaveLength(110);
    const at110 = body(render(`${words.slice(0, 109)}b`).texts);
    const at111 = body(render(`${words}b`).texts);
    expect(at110[0].font).toContain('bold 26px');
    expect(at110[1].y - at110[0].y).toBe(34);
    expect(at111[0].font).toContain('bold 22px');
    expect(at111[1].y - at111[0].y).toBe(30);
  });

  it('grows with the mission and never draws past the box padding', () => {
    const long = DEFAULT_MISSIONS.find((m) => m.id === 'default-31')!.text;
    const short = render('Do a yoga pose');
    const tall = render(`${long} ${'z'.repeat(80)}`);
    expect(tall.result.height).toBeGreaterThan(short.result.height);
    for (const draw of body(tall.texts)) {
      expect(draw.x).toBe(31);
      expect(draw.x + draw.width).toBeLessThanOrEqual(353);
    }
  });

  it('numbers a test print #000', () => {
    expect(textOf(render('Calibration', { isTestPrint: true }).texts)).toContain('DIRECTIVE #000');
  });

  it('throws rather than printing blank when a canvas has no 2d context', () => {
    const canvasFactory: CanvasFactory = (width, height) => ({ width, height, getContext: () => null });
    expect(() => renderDossierSlip({ directiveNum: 1, missionText: 'x', canvasFactory })).toThrow(/2d context/);
  });

  it('renders every registered theme cleanly at 384px with themed banner, labels, and monochrome ink', () => {
    for (const theme of THEME_LIST) {
      const { texts, rects, result } = render('Do a yoga pose', { theme: theme.id });
      expect(result.width).toBe(384);
      expect(result.imageData.height).toBe(result.height);
      expect(textOf(texts)).toEqual([
        theme.slip.bannerText,
        `${theme.slip.unitPrefix} #014`,
        theme.slip.clearanceText,
        theme.slip.assignmentLabel,
        'Do a yoga pose',
        theme.slip.checkLeft,
        theme.slip.checkRight,
      ]);
      expect(rects.every((r) => r.color === '#000' || r.color === '#fff')).toBe(true);
    }
  });
});

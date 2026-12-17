import { PRINTER_WIDTH_DOTS } from '../printer/protocol';
import { wrapLines } from './text-wrap';

export type SlipContext = Pick<
  CanvasRenderingContext2D,
  'fillStyle' | 'font' | 'textAlign' | 'textBaseline' | 'fillRect' | 'fillText'
> & {
  measureText(text: string): { width: number };
  getImageData(x: number, y: number, w: number, h: number): SlipRenderResult['imageData'];
};

export interface SlipCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): SlipContext | null;
  toDataURL?(type?: string): string;
}

export type CanvasFactory = (width: number, height: number) => SlipCanvas;

export interface SlipRenderResult {
  width: number;
  height: number;
  imageData: { width: number; height: number; data: Uint8ClampedArray };
  previewDataUrl: string | null;
}

const BLACK = '#000';
const WHITE = '#fff';
const MONO = 'ui-monospace, "Roboto Mono", monospace';
const SANS = 'system-ui, -apple-system, "Roboto", sans-serif';

const WIDTH = PRINTER_WIDTH_DOTS;
const EDGE = 8;
const OUTER_BORDER = 3;
const BORDER_GAP = 3;
const INNER_BORDER = 1;
const PADDING = 16;
const TEXT_X = EDGE + OUTER_BORDER + BORDER_GAP + INNER_BORDER + PADDING;
const TEXT_WIDTH = WIDTH - 2 * TEXT_X;
const LONG_MISSION_CHARS = 110;

/** Stand-in for environments with no canvas at all (jsdom, node): renders a blank slip. */
function stubCanvas(width: number, height: number): SlipCanvas {
  const context: SlipContext = {
    fillStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    fillRect: () => {},
    fillText: () => {},
    measureText: (text) => ({ width: text.length * 12 }),
    getImageData: (_x, _y, w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(255) }),
  };
  return { width, height, getContext: () => context };
}

const defaultFactory: CanvasFactory = (width, height) => {
  if (typeof CanvasRenderingContext2D === 'undefined') return stubCanvas(width, height);
  return Object.assign(document.createElement('canvas'), { width, height });
};

function contextOf(canvas: SlipCanvas): SlipContext {
  const context = canvas.getContext('2d');
  // Never print a blank slip in a real browser: the mission would be dealt and lost.
  if (!context) throw new Error('Could not get a canvas 2d context');
  return context;
}

export function renderDossierSlip({
  directiveNum,
  missionText,
  isTestPrint = false,
  canvasFactory = defaultFactory,
}: {
  directiveNum: number;
  missionText: string;
  isTestPrint?: boolean;
  canvasFactory?: CanvasFactory;
}): SlipRenderResult {
  const mission = missionText.trim();
  const long = mission.length > LONG_MISSION_CHARS;
  const bodyFont = `bold ${long ? 22 : 26}px ${SANS}`;
  const lineHeight = long ? 30 : 34;

  // Wrap on a scratch canvas first: resizing a canvas after drawing would clear it.
  const scratch = contextOf(canvasFactory(WIDTH, 1));
  scratch.font = bodyFont;
  const lines = wrapLines(mission, TEXT_WIDTH, (text) => scratch.measureText(text).width);

  const bannerTop = 12;
  const headerTop = bannerTop + 44 + 10;
  const ruleTop = headerTop + 26;
  const boxTop = ruleTop + 2 + 10;
  const labelTop = boxTop + OUTER_BORDER + BORDER_GAP + INNER_BORDER + PADDING;
  const bodyTop = labelTop + 32;
  const boxHeight = bodyTop + lines.length * lineHeight - boxTop + PADDING + INNER_BORDER + BORDER_GAP + OUTER_BORDER;
  const footerTop = boxTop + boxHeight + 12;
  const tearTop = footerTop + 20 + 16;
  const height = tearTop + 2 + 12;

  const canvas = canvasFactory(WIDTH, height);
  const ctx = contextOf(canvas);

  const rect = (x: number, y: number, w: number, h: number, color = BLACK) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const frame = (inset: number, thickness: number) => {
    const x = EDGE + inset;
    const y = boxTop + inset;
    const w = WIDTH - 2 * x;
    const h = boxHeight - 2 * inset;
    rect(x, y, w, thickness);
    rect(x, y + h - thickness, w, thickness);
    rect(x, y, thickness, h);
    rect(x + w - thickness, y, thickness, h);
  };
  const write = (
    text: string,
    x: number,
    y: number,
    font: string,
    align: CanvasTextAlign = 'left',
    color = BLACK,
  ) => {
    ctx.font = font;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  };

  ctx.textBaseline = 'top';
  rect(0, 0, WIDTH, height, WHITE);

  rect(0, bannerTop, WIDTH, 44);
  write('TOP SECRET // EYES ONLY', WIDTH / 2, bannerTop + 11, `bold 22px ${MONO}`, 'center', WHITE);

  const number = String(isTestPrint ? 0 : directiveNum).padStart(3, '0');
  write(`DIRECTIVE #${number}`, EDGE, headerTop, `bold 16px ${MONO}`);
  write('CLEARANCE: PARTY', WIDTH - EDGE, headerTop, `bold 16px ${MONO}`, 'right');
  rect(0, ruleTop, WIDTH, 2);

  frame(0, OUTER_BORDER);
  frame(OUTER_BORDER + BORDER_GAP, INNER_BORDER);
  write('YOUR ASSIGNMENT:', TEXT_X, labelTop, `bold 14px ${MONO}`);
  rect(TEXT_X, labelTop + 18, Math.ceil(ctx.measureText('YOUR ASSIGNMENT:').width), 1);
  lines.forEach((line, i) => write(line, TEXT_X, bodyTop + i * lineHeight, bodyFont));

  write('[ ] COMPLETE', EDGE, footerTop, `bold 16px ${MONO}`);
  write('[ ] BURN AFTER', WIDTH - EDGE, footerTop, `bold 16px ${MONO}`, 'right');
  for (let x = 0; x < WIDTH; x += 16) rect(x, tearTop, 10, 2);

  return {
    width: WIDTH,
    height,
    imageData: ctx.getImageData(0, 0, WIDTH, height),
    previewDataUrl: canvas.toDataURL?.('image/png') ?? null,
  };
}

import { DEFAULT_THEME_ID, getTheme, type SlipBodyStyle, type SlipFrameStyle, type ThemeId } from '../../shared/themes';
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
const SERIF = 'Georgia, "Times New Roman", serif';

const BODY_FONTS: Record<SlipBodyStyle, string> = {
  sans: SANS,
  serif: SERIF,
  mono: MONO,
};

const WIDTH = PRINTER_WIDTH_DOTS;
const EDGE = 8;
const OUTER_BORDER = 3;
const BORDER_GAP = 3;
const INNER_BORDER = 1;
const PADDING = 16;
const TEXT_X = EDGE + OUTER_BORDER + BORDER_GAP + INNER_BORDER + PADDING;
const TEXT_WIDTH = WIDTH - 2 * TEXT_X;
const LONG_MISSION_CHARS = 110;

const defaultFactory: CanvasFactory = (width, height) =>
  Object.assign(document.createElement('canvas'), { width, height });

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
  theme = DEFAULT_THEME_ID,
  canvasFactory = defaultFactory,
}: {
  directiveNum: number;
  missionText: string;
  isTestPrint?: boolean;
  theme?: ThemeId;
  canvasFactory?: CanvasFactory;
}): SlipRenderResult {
  const { slip } = getTheme(theme);
  const mission = missionText.trim();
  const long = mission.length > LONG_MISSION_CHARS;
  const bodyFamily = BODY_FONTS[slip.bodyStyle];
  const bodySize = slip.bodyStyle === 'mono' ? (long ? 20 : 23) : (long ? 22 : 26);
  const bodyFont = `bold ${bodySize}px ${bodyFamily}`;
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
  const frame = (inset: number, thickness: number, color = BLACK) => {
    const x = EDGE + inset;
    const y = boxTop + inset;
    const w = WIDTH - 2 * x;
    const h = boxHeight - 2 * inset;
    rect(x, y, w, thickness, color);
    rect(x, y + h - thickness, w, thickness, color);
    rect(x, y, thickness, h, color);
    rect(x + w - thickness, y, thickness, h, color);
  };
  const diamond = (cx: number, cy: number, radius: number, color = BLACK) => {
    for (let dy = -radius; dy <= radius; dy += 2) {
      const span = Math.max(1, radius - Math.abs(dy));
      rect(cx - span, cy + dy, span * 2 + 1, 2, color);
    }
  };
  const starSigil = (cx: number, cy: number, arm: number, color = BLACK) => {
    rect(cx - arm, cy - 1, arm * 2 + 1, 2, color);
    rect(cx - 1, cy - arm, 2, arm * 2 + 1, color);
    rect(cx - 2, cy - 2, 4, 4, color);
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

  const drawBanner = (style: SlipFrameStyle) => {
    const bannerFont =
      slip.bodyStyle === 'serif' ? `bold 21px ${SERIF}` : `bold 22px ${MONO}`;
    rect(0, bannerTop, WIDTH, 44);
    if (style === 'scroll') {
      rect(4, bannerTop + 4, WIDTH - 8, 2, WHITE);
      rect(4, bannerTop + 38, WIDTH - 8, 2, WHITE);
      rect(0, bannerTop, 6, 6, WHITE);
      rect(WIDTH - 6, bannerTop, 6, 6, WHITE);
      rect(0, bannerTop + 38, 6, 6, WHITE);
      rect(WIDTH - 6, bannerTop + 38, 6, 6, WHITE);
    } else if (style === 'brackets') {
      rect(0, bannerTop, 10, 6, WHITE);
      rect(WIDTH - 10, bannerTop + 38, 10, 6, WHITE);
      rect(14, bannerTop + 5, 4, 34, WHITE);
      rect(WIDTH - 18, bannerTop + 5, 4, 34, WHITE);
    } else if (style === 'pixel') {
      for (let x = 0; x < WIDTH; x += 8) {
        rect(x, bannerTop, 4, 4, WHITE);
        rect(x + 4, bannerTop + 40, 4, 4, WHITE);
      }
    } else if (style === 'deco') {
      rect(6, bannerTop + 5, WIDTH - 12, 1, WHITE);
      rect(6, bannerTop + 38, WIDTH - 12, 1, WHITE);
      rect(6, bannerTop + 5, 1, 34, WHITE);
      rect(WIDTH - 7, bannerTop + 5, 1, 34, WHITE);
    } else if (style === 'telemetry') {
      rect(12, bannerTop + 4, 3, 36, WHITE);
      rect(18, bannerTop + 4, 1, 36, WHITE);
      rect(WIDTH - 15, bannerTop + 4, 3, 36, WHITE);
      rect(WIDTH - 19, bannerTop + 4, 1, 36, WHITE);
    } else if (style === 'tarot') {
      rect(4, bannerTop + 4, WIDTH - 8, 2, WHITE);
      rect(4, bannerTop + 38, WIDTH - 8, 2, WHITE);
      rect(4, bannerTop + 4, 2, 36, WHITE);
      rect(WIDTH - 6, bannerTop + 4, 2, 36, WHITE);
    }
    write(slip.bannerText, WIDTH / 2, bannerTop + 11, bannerFont, 'center', WHITE);
  };

  const drawRule = (style: SlipFrameStyle) => {
    if (style === 'pixel') {
      for (let x = 0; x < WIDTH; x += 8) rect(x, ruleTop, 4, 3);
    } else if (style === 'deco') {
      rect(0, ruleTop - 1, WIDTH, 2);
      rect(16, ruleTop + 3, WIDTH - 32, 1);
    } else if (style === 'scroll' || style === 'tarot') {
      rect(0, ruleTop, WIDTH, 2);
      diamond(WIDTH / 2, ruleTop + 1, 4);
    } else if (style === 'telemetry') {
      rect(0, ruleTop, WIDTH, 2);
      for (let x = EDGE; x < WIDTH - EDGE; x += 24) rect(x, ruleTop - 3, 2, 5);
    } else {
      rect(0, ruleTop, WIDTH, 2);
    }
  };

  const drawBox = (style: SlipFrameStyle) => {
    const left = EDGE;
    const right = WIDTH - EDGE;
    const top = boxTop;
    const bottom = boxTop + boxHeight;

    if (style === 'scroll') {
      frame(0, 2);
      frame(5, 1);
      // Scroll end-caps and diamond corner ornaments
      rect(left - 4, top + 2, 4, 10);
      rect(right, top + 2, 4, 10);
      rect(left - 4, bottom - 12, 4, 10);
      rect(right, bottom - 12, 4, 10);
      diamond(left + 4, top + 4, 4);
      diamond(right - 5, top + 4, 4);
      diamond(left + 4, bottom - 5, 4);
      diamond(right - 5, bottom - 5, 4);
    } else if (style === 'brackets') {
      frame(4, 1);
      const arm = 22;
      const thick = 4;
      // Four heavy HUD corner brackets
      rect(left, top, arm, thick);
      rect(left, top, thick, arm);
      rect(right - arm, top, arm, thick);
      rect(right - thick, top, thick, arm);
      rect(left, bottom - thick, arm, thick);
      rect(left, bottom - arm, thick, arm);
      rect(right - arm, bottom - thick, arm, thick);
      rect(right - thick, bottom - arm, thick, arm);
    } else if (style === 'pixel') {
      frame(0, 3);
      // Cut out corners and add stepped 8-bit inner corner pixels
      rect(left, top, 6, 6, WHITE);
      rect(right - 6, top, 6, 6, WHITE);
      rect(left, bottom - 6, 6, 6, WHITE);
      rect(right - 6, bottom - 6, 6, 6, WHITE);
      rect(left + 3, top + 3, 6, 6, BLACK);
      rect(right - 9, top + 3, 6, 6, BLACK);
      rect(left + 3, bottom - 9, 6, 6, BLACK);
      rect(right - 9, bottom - 9, 6, 6, BLACK);
    } else if (style === 'deco') {
      frame(0, 3);
      frame(6, 1);
      // Art Deco stepped corner squares
      rect(left, top, 12, 12);
      rect(left + 3, top + 3, 6, 6, WHITE);
      rect(right - 12, top, 12, 12);
      rect(right - 9, top + 3, 6, 6, WHITE);
      rect(left, bottom - 12, 12, 12);
      rect(left + 3, bottom - 9, 6, 6, WHITE);
      rect(right - 12, bottom - 12, 12, 12);
      rect(right - 9, bottom - 9, 6, 6, WHITE);
    } else if (style === 'telemetry') {
      frame(0, 2);
      frame(5, 1);
      for (let y = top + 16; y < bottom - 16; y += 18) {
        rect(left + 2, y, 5, 2);
        rect(right - 7, y, 5, 2);
      }
    } else if (style === 'tarot') {
      frame(0, 2);
      frame(5, 1);
      starSigil(left + 6, top + 6, 4);
      starSigil(right - 7, top + 6, 4);
      starSigil(left + 6, bottom - 7, 4);
      starSigil(right - 7, bottom - 7, 4);
    } else {
      frame(0, OUTER_BORDER);
      frame(OUTER_BORDER + BORDER_GAP, INNER_BORDER);
    }
  };

  ctx.textBaseline = 'top';
  rect(0, 0, WIDTH, height, WHITE);

  drawBanner(slip.frameStyle);

  const metaFont = slip.bodyStyle === 'serif' ? `bold 16px ${SERIF}` : `bold 16px ${MONO}`;
  const labelFont = slip.bodyStyle === 'serif' ? `bold 14px ${SERIF}` : `bold 14px ${MONO}`;
  const number = String(isTestPrint ? 0 : directiveNum).padStart(3, '0');
  write(`${slip.unitPrefix} #${number}`, EDGE, headerTop, metaFont);
  write(slip.clearanceText, WIDTH - EDGE, headerTop, metaFont, 'right');
  drawRule(slip.frameStyle);

  drawBox(slip.frameStyle);
  write(slip.assignmentLabel, TEXT_X, labelTop, labelFont);
  rect(TEXT_X, labelTop + 18, Math.ceil(ctx.measureText(slip.assignmentLabel).width), 1);
  lines.forEach((line, i) => write(line, TEXT_X, bodyTop + i * lineHeight, bodyFont));

  write(slip.checkLeft, EDGE, footerTop, `bold 16px ${MONO}`);
  write(slip.checkRight, WIDTH - EDGE, footerTop, `bold 16px ${MONO}`, 'right');
  for (let x = 0; x < WIDTH; x += 16) rect(x, tearTop, 10, 2);

  return {
    width: WIDTH,
    height,
    imageData: ctx.getImageData(0, 0, WIDTH, height),
    previewDataUrl: canvas.toDataURL?.('image/png') ?? null,
  };
}

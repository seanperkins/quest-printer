import { DEFAULT_THEME_ID, getTheme, type ThemeId } from '../../shared/themes';
import type { DarknessLevel } from '../../shared/types';
import { wrapLines } from '../slip/text-wrap';

export const PERIPAGE_SERVICE_UUID = '0000ff00-0000-1000-8000-00805f9b34fb';
export const PERIPAGE_NOTIFY_UUID = '0000ff01-0000-1000-8000-00805f9b34fb';
export const PERIPAGE_WRITE_UUID = '0000ff02-0000-1000-8000-00805f9b34fb';
export const PERIPAGE_FLOW_UUID = '0000ff03-0000-1000-8000-00805f9b34fb';

export const PRINTER_WIDTH_DOTS = 384;
export const PRINTER_WIDTH_BYTES = PRINTER_WIDTH_DOTS / 8;
export const MAX_BAND_ROWS = 48;

export const CMD_QUERY_NAME = Uint8Array.of(0x10, 0xff, 0x30, 0x11);
export const CMD_QUERY_FIRMWARE = Uint8Array.of(0x10, 0xff, 0x20, 0xf1);
export const CMD_QUERY_SERIAL = Uint8Array.of(0x10, 0xff, 0x20, 0xf2);
export const CMD_QUERY_BATTERY = Uint8Array.of(0x10, 0xff, 0x50, 0xf1);
export const CMD_INIT_JOB = Uint8Array.of(
  0x10, 0xff, 0xfe, 0x01, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
);
export const CMD_FINALIZE_JOB = Uint8Array.of(0x10, 0xff, 0xfe, 0x45);

const CONCENTRATION: Record<DarknessLevel, number> = { light: 0, normal: 1, dark: 2 };
const TEXT_COLUMNS = 32;

export function encodeConcentration(level: DarknessLevel): Uint8Array {
  return Uint8Array.of(0x10, 0xff, 0x10, 0x00, CONCENTRATION[level]);
}

export function encodeRasterBand(rows: number, data: Uint8Array): Uint8Array {
  if (data.length !== rows * PRINTER_WIDTH_BYTES) {
    throw new RangeError(`Band of ${rows} rows needs ${rows * PRINTER_WIDTH_BYTES} bytes, got ${data.length}`);
  }
  const band = new Uint8Array(8 + data.length);
  band.set([0x1d, 0x76, 0x30, 0x00, PRINTER_WIDTH_BYTES, 0x00, rows & 0xff, rows >> 8]);
  band.set(data, 8);
  return band;
}

export function encodeFeed(dots: number): Uint8Array[] {
  const commands: Uint8Array[] = [];
  for (let left = dots; left > 0; left -= 255) {
    commands.push(Uint8Array.of(0x1b, 0x4a, Math.min(left, 255)));
  }
  return commands;
}

export function parseBatteryReply(bytes: Uint8Array): number | null {
  return bytes.length === 2 && bytes[1] <= 100 ? bytes[1] : null;
}

export function parseAsciiReply(bytes: Uint8Array): string | null {
  const text = String.fromCharCode(...bytes).trim();
  return /^[\x20-\x7e]{3,}$/.test(text) ? text : null;
}

export type FlowEvent = { type: 'credits'; count: number } | { type: 'chunkSize'; bytes: number };

export function parseFlowControl(bytes: Uint8Array): FlowEvent | null {
  if (bytes.length === 2 && bytes[0] === 0x01) return { type: 'credits', count: bytes[1] };
  if (bytes.length === 3 && bytes[0] === 0x02) {
    const size = bytes[1] | (bytes[2] << 8);
    return { type: 'chunkSize', bytes: Math.min(512, Math.max(20, size)) };
  }
  return null;
}

/** Keeps only printable ASCII and newlines, so mission text can never carry printer command bytes. */
export function sanitizeAscii(text: string): string {
  return text
    .replace(/—/g, '--')
    .replace(/–/g, '-')
    .replace(/[‘’“”]/g, "'")
    .replace(/\t/g, ' ')
    .replace(/[^\n\x20-\x7e]/g, '');
}

export function encodePlainTextSlip(
  directiveNum: number,
  missionText: string,
  feedDots: number,
  theme: ThemeId = DEFAULT_THEME_ID,
): Uint8Array[] {
  const { id, slip } = getTheme(theme);
  const heavy = '='.repeat(TEXT_COLUMNS);
  const num = String(directiveNum).padStart(3, '0');
  const headerLines =
    id === 'classified'
      ? [` TOP SECRET // DIRECTIVE #${num}`]
      : [
          ` ${slip.bannerText}`.slice(0, TEXT_COLUMNS),
          ` ${slip.unitPrefix} #${num} // ${slip.clearanceText}`.slice(0, TEXT_COLUMNS),
        ];
  const lines = [
    heavy,
    ...headerLines,
    heavy,
    ' ',
    ...wrapLines(sanitizeAscii(missionText), TEXT_COLUMNS, (line) => line.length),
    ' ',
    `${slip.checkLeft}  ${slip.checkRight}`.slice(0, TEXT_COLUMNS),
    '-'.repeat(TEXT_COLUMNS),
    ' ',
  ];
  return [CMD_INIT_JOB, new TextEncoder().encode(lines.join('\n')), ...encodeFeed(feedDots), CMD_FINALIZE_JOB];
}

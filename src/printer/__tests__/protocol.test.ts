import {
  CMD_FINALIZE_JOB,
  CMD_INIT_JOB,
  CMD_QUERY_BATTERY,
  CMD_QUERY_FIRMWARE,
  CMD_QUERY_NAME,
  CMD_QUERY_SERIAL,
  PERIPAGE_FLOW_UUID,
  PERIPAGE_NOTIFY_UUID,
  PERIPAGE_SERVICE_UUID,
  PERIPAGE_WRITE_UUID,
  encodeConcentration,
  encodeFeed,
  encodePlainTextSlip,
  encodeRasterBand,
  parseAsciiReply,
  parseBatteryReply,
  parseFlowControl,
  sanitizeAscii,
} from '../protocol';

const bytes = (...values: number[]) => Uint8Array.from(values);
const ascii = (text: string) => new TextEncoder().encode(text);

describe('PeriPage protocol', () => {
  it('uses the verified GATT UUIDs', () => {
    const uuid = (short: string) => `0000${short}-0000-1000-8000-00805f9b34fb`;
    expect([PERIPAGE_SERVICE_UUID, PERIPAGE_NOTIFY_UUID, PERIPAGE_WRITE_UUID, PERIPAGE_FLOW_UUID]).toEqual(
      ['ff00', 'ff01', 'ff02', 'ff03'].map(uuid),
    );
  });

  it('encodes exact command bytes', () => {
    expect(CMD_QUERY_NAME).toEqual(bytes(0x10, 0xff, 0x30, 0x11));
    expect(CMD_QUERY_FIRMWARE).toEqual(bytes(0x10, 0xff, 0x20, 0xf1));
    expect(CMD_QUERY_SERIAL).toEqual(bytes(0x10, 0xff, 0x20, 0xf2));
    expect(CMD_QUERY_BATTERY).toEqual(bytes(0x10, 0xff, 0x50, 0xf1));
    expect(CMD_INIT_JOB).toEqual(
      bytes(0x10, 0xff, 0xfe, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    );
    expect(CMD_FINALIZE_JOB).toEqual(bytes(0x10, 0xff, 0xfe, 0x45));
    expect(encodeConcentration('light')).toEqual(bytes(0x10, 0xff, 0x10, 0x00, 0x00));
    expect(encodeConcentration('normal')).toEqual(bytes(0x10, 0xff, 0x10, 0x00, 0x01));
    expect(encodeConcentration('dark')).toEqual(bytes(0x10, 0xff, 0x10, 0x00, 0x02));
  });

  it('prefixes a raster band with a little-endian row count', () => {
    const data = new Uint8Array(48 * 300).fill(0xaa);
    const band = encodeRasterBand(300, data);
    expect(band.slice(0, 8)).toEqual(bytes(0x1d, 0x76, 0x30, 0x00, 0x30, 0x00, 0x2c, 0x01));
    expect(band.slice(8)).toEqual(data);
  });

  it('rejects band data that does not match the row count', () => {
    expect(() => encodeRasterBand(2, new Uint8Array(48))).toThrow(RangeError);
  });

  it('splits feeds longer than 255 dots', () => {
    expect(encodeFeed(96)).toEqual([bytes(0x1b, 0x4a, 96)]);
    expect(encodeFeed(300)).toEqual([bytes(0x1b, 0x4a, 0xff), bytes(0x1b, 0x4a, 0x2d)]);
    expect(encodeFeed(0)).toEqual([]);
  });

  it('parses only well-formed battery replies', () => {
    expect(parseBatteryReply(bytes(0x00, 0x1b))).toBe(27);
    expect(parseBatteryReply(bytes(0x00, 101))).toBeNull();
    expect(parseBatteryReply(bytes(0x1b))).toBeNull();
    expect(parseBatteryReply(bytes(0x00, 0x1b, 0x00))).toBeNull();
  });

  it('parses only printable ASCII replies of at least 3 characters', () => {
    expect(parseAsciiReply(ascii(' PeriPage_E04E '))).toBe('PeriPage_E04E');
    expect(parseAsciiReply(ascii('ab'))).toBeNull();
    expect(parseAsciiReply(bytes(0x41, 0x00, 0x42, 0x43))).toBeNull();
    expect(parseAsciiReply(bytes(0x00, 0x1b))).toBeNull();
  });

  it('parses flow control and clamps chunk size', () => {
    expect(parseFlowControl(bytes(0x01, 0x04))).toEqual({ type: 'credits', count: 4 });
    expect(parseFlowControl(bytes(0x01, 0x01))).toEqual({ type: 'credits', count: 1 });
    expect(parseFlowControl(bytes(0x02, 0x64, 0x00))).toEqual({ type: 'chunkSize', bytes: 100 });
    expect(parseFlowControl(bytes(0x02, 0x05, 0x00))).toEqual({ type: 'chunkSize', bytes: 20 });
    expect(parseFlowControl(bytes(0x02, 0x00, 0x04))).toEqual({ type: 'chunkSize', bytes: 512 });
    expect(parseFlowControl(bytes(0x03, 0x01))).toBeNull();
    expect(parseFlowControl(bytes(0x01))).toBeNull();
  });

  it('sanitizes text to printable ASCII, dropping printer control bytes', () => {
    expect(sanitizeAscii('a—b ‘c’ “d” é\u001b\u0010\te')).toBe("a--b 'c' 'd'  e");
  });

  it('encodes a 32-column plain text slip', () => {
    const chunks = encodePlainTextSlip(14, 'Convince someone to sit on your lap or give you their seat—now', 300);
    expect(chunks[0]).toEqual(CMD_INIT_JOB);
    expect(chunks.slice(2)).toEqual([...encodeFeed(300), CMD_FINALIZE_JOB]);
    expect(new TextDecoder().decode(chunks[1]).split('\n')).toEqual([
      '================================',
      ' TOP SECRET // DIRECTIVE #014',
      '================================',
      ' ',
      'Convince someone to sit on your',
      'lap or give you their seat--now',
      ' ',
      '[ ] COMPLETE  [ ] BURN AFTER',
      '--------------------------------',
      ' ',
    ]);
  });

  it('encodes themed 32-column plain text slips without empty double-newlines', () => {
    const chunks = encodePlainTextSlip(7, 'Do a yoga pose', 96, 'fantasy');
    const decoded = new TextDecoder().decode(chunks[1]);
    expect(decoded).not.toContain('\n\n');
    expect(decoded.split('\n')).toEqual([
      '================================',
      ' + ROYAL QUEST SCROLL +',
      ' QUEST #007 // GUILD: PARTY',
      '================================',
      ' ',
      'Do a yoga pose',
      ' ',
      '[ ] VANQUISHED  [ ] LEGENDARY',
      '--------------------------------',
      ' ',
    ]);
  });
});

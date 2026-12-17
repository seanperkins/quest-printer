import { DEFAULT_MISSIONS } from '../../../shared/default-missions';
import { wrapLines } from '../text-wrap';

const measure = (text: string) => text.length * 10;
const mission = (id: string) => DEFAULT_MISSIONS.find((m) => m.id === id)!.text;

describe('wrapLines', () => {
  it('keeps a short mission on one line', () => {
    expect(wrapLines('Do a yoga pose', 200, measure)).toEqual(['Do a yoga pose']);
  });

  it.each(['default-31', 'default-39'])('wraps %s without losing words', (id) => {
    const lines = wrapLines(mission(id), 200, measure);
    expect(lines.length).toBeGreaterThan(4);
    expect(lines.every((line) => measure(line) <= 200)).toBe(true);
    expect(lines.join(' ')).toBe(mission(id));
  });

  it('splits an oversized unbroken token', () => {
    const token = 'x'.repeat(60);
    expect(wrapLines(`go ${token} now`, 250, measure)).toEqual([
      'go',
      'x'.repeat(25),
      'x'.repeat(25),
      `${'x'.repeat(10)} now`,
    ]);
  });

  it('collapses whitespace and returns nothing for blank text', () => {
    expect(wrapLines('  a \n\n b  ', 100, measure)).toEqual(['a b']);
    expect(wrapLines('   ', 100, measure)).toEqual([]);
    expect(wrapLines('', 100, measure)).toEqual([]);
  });
});

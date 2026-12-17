import { describe, expect, it } from 'vitest';
import { DEFAULT_THEME_ID, THEME_IDS, THEME_LIST, getTheme, isThemeId } from '../themes';

describe('themes', () => {
  it('defines 7 distinct themes including classified, fantasy, and 5 others', () => {
    expect(THEME_LIST).toHaveLength(7);
    expect(new Set(THEME_IDS).size).toBe(7);
    expect(THEME_IDS).toContain('classified');
    expect(THEME_IDS).toContain('fantasy');
    expect(THEME_IDS).toEqual([
      'classified',
      'fantasy',
      'cyberpunk',
      'arcade',
      'speakeasy',
      'scifi',
      'occult',
    ]);
  });

  it('uses ASCII-safe thermal slip copy and unique frame styles across all themes', () => {
    const frames = new Set(THEME_LIST.map((t) => t.slip.frameStyle));
    expect(frames.size).toBe(7);
    for (const theme of THEME_LIST) {
      expect(theme.slip.bannerText).toMatch(/^[\x20-\x7e]+$/);
      expect(theme.slip.unitPrefix).toMatch(/^[\x20-\x7e]+$/);
      expect(theme.slip.checkLeft).toMatch(/^[\x20-\x7e]+$/);
      expect(theme.slip.checkRight).toMatch(/^[\x20-\x7e]+$/);
      expect(theme.swatches).toHaveLength(4);
    }
  });

  it('validates theme IDs and falls back to classified for unknown values', () => {
    expect(isThemeId('fantasy')).toBe(true);
    expect(isThemeId('unknown')).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(getTheme('occult').id).toBe('occult');
    expect(getTheme('bogus').id).toBe(DEFAULT_THEME_ID);
  });
});

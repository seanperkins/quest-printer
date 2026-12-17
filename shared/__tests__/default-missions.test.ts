import { describe, it, expect } from 'vitest';
import { DEFAULT_MISSIONS } from '../default-missions';

describe('DEFAULT_MISSIONS', () => {
  it('contains exactly 39 canonical missions with stable IDs default-01..default-39', () => {
    expect(DEFAULT_MISSIONS).toHaveLength(39);
    const ids = DEFAULT_MISSIONS.map((m) => m.id);
    expect(new Set(ids).size).toBe(39);
    for (let i = 0; i < 39; i++) {
      const expectedId = `default-${String(i + 1).padStart(2, '0')}`;
      expect(DEFAULT_MISSIONS[i].id).toBe(expectedId);
    }
  });

  it('has clean, non-empty, bounded text without raw paste typos', () => {
    for (const mission of DEFAULT_MISSIONS) {
      expect(mission.text.trim()).toBe(mission.text);
      expect(mission.text.length).toBeGreaterThan(0);
      expect(mission.text.length).toBeLessThanOrEqual(500);
      expect(mission.text).not.toContain('everytime');
      expect(mission.text).not.toContain('—-');
      expect(mission.text).not.toMatch(/ {2,}/);
    }
  });

  it('preserves key party missions verbatim after light cleanup', () => {
    expect(DEFAULT_MISSIONS[0].text).toBe('Pickpocket or reverse pickpocket someone');
    expect(DEFAULT_MISSIONS[6].text).toBe('Start a rumor about Nat');
    expect(DEFAULT_MISSIONS[7].text).toBe(
      'Be the flirt of the party and flirt with as many people as you can—eye contact, winks, and compliments count!',
    );
    expect(DEFAULT_MISSIONS[8].text).toBe(
      "Spill a drink on someone—without fucking up their costume—and tell them they've been baptized",
    );
    expect(DEFAULT_MISSIONS[30].text).toBe(
      'Convince someone to sit on your lap or give you their seat—extra points for interrupting a conversation to do it',
    );
    expect(DEFAULT_MISSIONS[38].text).toBe(
      'Carry a roll of toilet paper around and give a square out every time you agree with someone',
    );
  });
});

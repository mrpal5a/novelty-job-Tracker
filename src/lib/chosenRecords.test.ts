import { describe, it, expect } from 'vitest';
import { chosenFrom, chosenSummary } from './chosenRecords';

const ID = '11111111-1111-4111-8111-111111111111';

describe('chosenFrom', () => {
  it('keeps each once, fills the missing kinds, and is null when nothing is chosen', () => {
    expect(chosenFrom({ plates: [ID, ID], cylinders: [88] })).toEqual({ value: { cylinders: [88], plates: [ID], dies: [], shade_cards: [] } });
    expect(chosenFrom({ plates: [], dies: [] })).toEqual({ value: null });
    expect(chosenFrom(null)).toEqual({ value: null });
  });

  it('refuses anything that is not a list of ids, teeth or card numbers', () => {
    for (const bad of ['x', [ID], { plates: ID }, { plates: ['p1'] }, { dies: [1] }, { cylinders: ['88'] }, { cylinders: [-1] },
      { shade_cards: [''] }, { shade_cards: ['9'.repeat(101)] }, { plates: Array(51).fill(ID) }]) {
      expect(chosenFrom(bad), JSON.stringify(bad)).toHaveProperty('error');
    }
  });
});

it('chosenSummary reads as counts, not ids', () => {
  expect(chosenSummary({ cylinders: [], plates: [ID], dies: [ID, ID], shade_cards: [] })).toBe('1 plate, 2 dies');
  expect(chosenSummary(null)).toBe('blank');
});

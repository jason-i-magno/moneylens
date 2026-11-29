import { describe, it, expect } from 'vitest';
import { levelStats, payPosition, positionText, talkFacts, yearlyRange } from './pay';

const TODAY = '2026-11-29';
const pay = {
  current: { title: 'Engineer II', levelId: 'l2', base: 105000, targetLevelId: 'l3' },
  levels: [{ id: 'l1', name: 'Engineer I' }, { id: 'l2', name: 'Engineer II', note: '2-5 years' }, { id: 'l3', name: 'Senior Engineer' }],
  postings: [
    { id: 'p1', company: 'Example Corp', levelId: 'l2', payMin: 90000, payMax: 130000, period: 'year', posted: '2026-10-01' },
    { id: 'p2', company: 'Sample Systems', levelId: 'l2', payMin: 100000, payMax: 140000, period: 'year', posted: '2026-09-01' },
    { id: 'p3', company: 'Demo Labs', levelId: 'l2', payMin: 50, payMax: 60, period: 'hour', posted: '2026-11-01' }, // 104,000 to 124,800
    { id: 'p4', company: 'Old Co', levelId: 'l2', payMin: 10000, payMax: 20000, period: 'year', posted: '2024-01-01' }, // too old to count
    { id: 'p5', company: 'Example Corp', levelId: 'l3', payMin: 130000, payMax: 170000, period: 'year', posted: '2026-10-15' },
    { id: 'p6', company: 'No Range Inc', levelId: 'l3', period: 'year', posted: '2026-10-15' },
  ],
};

describe('pay ranges', () => {
  it('reads ranges as yearly pay, hourly ones times 2,080, one figure as both ends', () => {
    expect(yearlyRange({ payMin: 50, payMax: 60, period: 'hour' })).toEqual({ low: 104000, high: 124800, mid: 114400 });
    expect(yearlyRange({ payMax: 120000 })).toEqual({ low: 120000, high: 120000, mid: 120000 });
    expect(yearlyRange({ payMin: 140000, payMax: 100000 })).toEqual({ low: 100000, high: 140000, mid: 120000 });
    expect(yearlyRange({})).toBeNull();
  });

  it('works out each level from its recent postings', () => {
    const [l1, l2, l3] = levelStats(pay, TODAY);
    expect(l1).toMatchObject({ count: 0, median: null });
    expect(l2).toMatchObject({ count: 3, low: 90000, high: 140000, typicalLow: 100000, typicalHigh: 130000, median: 114400 });
    expect(l3).toMatchObject({ count: 1, typicalLow: 130000, typicalHigh: 170000, median: 150000 });
  });

  it("places the user's pay in their level's typical range and against the next level", () => {
    const pos = payPosition(pay, levelStats(pay, TODAY));
    expect(pos).toMatchObject({ base: 105000, share: (105000 - 100000) / 30000, vsMedian: 105000 - 114400, toNextMedian: 150000 - 105000 });
    expect(positionText(pos.share)).toBe('in the lower third of the typical range');
    expect(positionText(-0.2)).toBe('below the typical range');
    expect(positionText(0.5)).toBe('in the middle of the typical range');
    expect(payPosition({ ...pay, current: {} }, levelStats(pay, TODAY))).toBeNull();
  });

  it('gives Claude whole-dollar figures, levels and companies, no posting text', () => {
    const facts = talkFacts({ ...pay, postings: [...pay.postings, { id: 'p7', company: 'Text Co', levelId: 'l1', payMin: 70000, payMax: 90000, text: 'secret posting text', url: 'https://example.com/job' }] }, TODAY);
    expect(facts.role).toEqual({ title: 'Engineer II', level: 'Engineer II', basePay: 105000, targetLevel: 'Senior Engineer' });
    expect(facts.levels[1]).toEqual({ level: 'Engineer II', note: '2-5 years', postings: 3, typicalRange: [100000, 130000], median: 114400, lowest: 90000, highest: 140000 });
    expect(facts.position).toEqual({ inLevelRange: 'in the lower third of the typical range', vsLevelMedian: -9400, toNextLevelMedian: 45000 });
    expect(facts.companies).toEqual(['Example Corp', 'Sample Systems', 'Demo Labs', 'Text Co']);
    expect(JSON.stringify(facts)).not.toContain('secret');
    expect(JSON.stringify(facts)).not.toContain('example.com');
  });
});

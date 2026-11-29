// Market pay: job postings with pay ranges (where pay transparency laws require them), placed on the user's own career
// ladder, and where the user's pay sits among them. Postings come in by paste or screenshot (read by Claude when set
// up, server/payApi.js) or by hand; nothing is scraped. All of it lives in data.pay.

export const HOURS_A_YEAR = 2080;
// Postings older than this don't count toward the ranges (still listed, greyed)
export const FRESH_MONTHS = 18;
export const WORKPLACES = [
  { id: 'onsite', name: 'On site' },
  { id: 'hybrid', name: 'Hybrid' },
  { id: 'remote', name: 'Remote' },
  { id: 'unknown', name: 'Not stated' },
];

const num = (v) => Number(v) || 0;
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const payOf = (data) => ({ current: {}, levels: [], postings: [], ...data.pay });

// A posting's range as yearly pay (hourly ranges times HOURS_A_YEAR); null without a usable range. A posting with only
// one figure counts it as both ends.
export function yearlyRange(p) {
  const factor = p.period === 'hour' ? HOURS_A_YEAR : 1;
  let low = num(p.payMin) * factor;
  let high = num(p.payMax) * factor;
  if (!low && !high) return null;
  if (!low) low = high;
  if (!high) high = low;
  if (low > high) [low, high] = [high, low];
  return { low, high, mid: (low + high) / 2 };
}

const monthsAgo = (date, today) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return 0;
  const [y1, m1] = date.split('-').map(Number);
  const [y2, m2] = today.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
};
// A posting's date: when it was posted, else when it was added
const dateOf = (p) => p.posted || p.addedAt?.slice(0, 10) || '';
export const isFresh = (p, today) => monthsAgo(dateOf(p), today) <= FRESH_MONTHS;

// Each ladder level, in order, with the fresh postings placed on it: their count, the lowest and highest pay, the
// typical range (the median low end to the median high end) and the median midpoint
export function levelStats(pay, today) {
  return pay.levels.map((level, index) => {
    const ranges = pay.postings.filter((p) => p.levelId === level.id && isFresh(p, today)).map(yearlyRange).filter(Boolean);
    return {
      ...level,
      index,
      count: ranges.length,
      low: ranges.length ? Math.min(...ranges.map((r) => r.low)) : null,
      high: ranges.length ? Math.max(...ranges.map((r) => r.high)) : null,
      typicalLow: median(ranges.map((r) => r.low)),
      typicalHigh: median(ranges.map((r) => r.high)),
      median: median(ranges.map((r) => r.mid)),
    };
  });
}

// Where the user's base pay sits: in their level's typical range (0 at its low end, 1 at its high end; below 0 or
// above 1 outside it), against its median, and what the next level's median would add. null pieces when unknown.
export function payPosition(pay, stats) {
  const base = num(pay.current.base);
  const at = stats.findIndex((s) => s.id === pay.current.levelId);
  if (!base || at < 0) return null;
  const level = stats[at];
  const next = stats[at + 1] || null;
  const span = level.typicalHigh - level.typicalLow;
  return {
    base,
    level,
    next,
    share: level.count && span > 0 ? (base - level.typicalLow) / span : null,
    vsMedian: level.count ? base - level.median : null,
    toNextMedian: next?.count ? next.median - base : null,
  };
}

// How a share of the typical range reads
export function positionText(share) {
  if (share === null) return null;
  if (share < 0) return 'below the typical range';
  if (share > 1) return 'above the typical range';
  if (share < 1 / 3) return 'in the lower third of the typical range';
  if (share < 2 / 3) return 'in the middle of the typical range';
  return 'in the upper third of the typical range';
}

// What Claude drafts talking points from: the user's level and pay, each level's figures (whole dollars), the
// companies and how recent the postings are. No posting text or links.
export function talkFacts(pay, today) {
  const stats = levelStats(pay, today);
  const position = payPosition(pay, stats);
  const fresh = pay.postings.filter((p) => isFresh(p, today) && yearlyRange(p));
  const dates = fresh.map(dateOf).filter(Boolean).sort();
  const r = (n) => (n === null || n === undefined ? null : Math.round(n));
  return {
    today,
    role: { title: pay.current.title || null, level: position?.level.name || null, basePay: r(num(pay.current.base)) || null, targetLevel: pay.levels.find((l) => l.id === pay.current.targetLevelId)?.name || null },
    levels: stats.map((s) => ({ level: s.name, note: s.note || null, postings: s.count, typicalRange: s.count ? [r(s.typicalLow), r(s.typicalHigh)] : null, median: r(s.median), lowest: r(s.low), highest: r(s.high) })),
    position: position ? { inLevelRange: positionText(position.share), vsLevelMedian: r(position.vsMedian), toNextLevelMedian: r(position.toNextMedian) } : null,
    companies: [...new Set(fresh.map((p) => p.company).filter(Boolean))].slice(0, 20),
    postingsFrom: dates[0] || null,
    postingsTo: dates.at(-1) || null,
  };
}

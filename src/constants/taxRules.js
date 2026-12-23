// Income tax figures by tax year: public law, the same for everyone. Add each year's when the IRS publishes them
// (in the fall, as a Revenue Procedure); a later year uses the latest here until then (taxRulesFor says so).
// 2025: Rev. Proc. 2024-40, with the standard deduction and SALT cap as amended by Public Law 119-21 (2025).
// 2026: Rev. Proc. 2025-32. Married filing separately uses half of the joint figures (true for every figure here).

export const FEDERAL_RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];

export const FEDERAL_YEARS = {
  2025: {
    // Top of each bracket but the last, for FEDERAL_RATES
    brackets: {
      single: [11925, 48475, 103350, 197300, 250525, 626350],
      hoh: [17000, 64850, 103350, 197300, 250500, 626350],
      mfj: [23850, 96950, 206700, 394600, 501050, 751600],
    },
    standard: { single: 15750, hoh: 23625, mfj: 31500 },
    // Long-term gains and qualified dividends: taxable income where the 0% and 15% rates stop
    capitalGains: { single: [48350, 533400], hoh: [64750, 566700], mfj: [96700, 600050] },
    saltCap: 40000,
    saltPhaseDownFrom: 500000,
  },
  2026: {
    brackets: {
      single: [12400, 50400, 105700, 201775, 256225, 640600],
      hoh: [17700, 67450, 105700, 201750, 256200, 640600],
      mfj: [24800, 100800, 211400, 403550, 512450, 768700],
    },
    standard: { single: 16100, hoh: 24150, mfj: 32200 },
    capitalGains: { single: [49450, 545500], hoh: [66200, 579600], mfj: [98900, 613700] },
    saltCap: 40400,
    saltPhaseDownFrom: 505000,
  },
};

// Rules that aren't indexed each year
export const SALT_FLOOR = 10000; // the cap phases down by 30% of income over the threshold, not below this
export const SALT_PHASE_DOWN_RATE = 0.3;
export const CHILD_CREDIT = {
  perChild: 2200, // under 17 at the end of the year (2025 on; indexed from 2026, unchanged for 2026)
  refundablePerChild: 1700,
  otherDependent: 500,
  phaseOutFrom: { single: 200000, hoh: 200000, mfj: 400000, mfs: 200000 },
  phaseOutPer1000: 50,
  earnedFloor: 2500, // the refundable part: 15% of earned income over this
  earnedRate: 0.15,
};
// Dependent care FSA: the most that can come out of pay before tax, per household (half when
// married filing separately)
export const DEPENDENT_CARE_FSA = { 2025: 5000, 2026: 7500 };
// Charitable gifts from 2026 on (P.L. 119-21, sections 70424 and 70425): itemizing, only what's over 0.5% of income
// counts; without itemizing, cash gifts up to a limit come off taxable income
const CHARITY_CHANGE_YEAR = 2026;
const CHARITY_FLOOR_RATE = 0.005;
const CHARITY_NON_ITEMIZER = { single: 1000, hoh: 1000, mfj: 2000, mfs: 1000 };
// Employee Social Security and Medicare, which pre-tax dependent care money also skips
export const FICA_RATE = 0.0765;

// State income tax isn't here: each state's rules differ, so the household enters its own on the page (a flat rate on
// federal taxable income, and whether the state adds back the state income tax deducted federally and subtracts
// U.S. Treasury interest), stored in data.taxes.profile.stateTax.

export const FILING_STATUSES = [
  { id: 'single', name: 'Single' },
  { id: 'hoh', name: 'Head of household' },
  { id: 'mfj', name: 'Married filing jointly' },
  { id: 'mfs', name: 'Married filing separately' },
];

const half = (xs) => xs.map((x) => x / 2);

// The federal figures for `year` and `status`: { year (the figures' year), estimated (a later year using the latest
// figures), brackets, standard, capitalGains, saltCap, saltPhaseDownFrom }
export function taxRulesFor(year, status) {
  const known = Object.keys(FEDERAL_YEARS).map(Number).sort((a, b) => a - b);
  const used = known.filter((y) => y <= year).at(-1) ?? known[0];
  const r = FEDERAL_YEARS[used];
  const mfs = status === 'mfs';
  const key = mfs ? 'mfj' : status;
  return {
    year: used,
    estimated: used !== year,
    brackets: mfs ? half(r.brackets.mfj) : r.brackets[key],
    standard: mfs ? r.standard.single : r.standard[key],
    capitalGains: mfs ? half(r.capitalGains.mfj) : r.capitalGains[key],
    saltCap: mfs ? r.saltCap / 2 : r.saltCap,
    saltPhaseDownFrom: mfs ? r.saltPhaseDownFrom / 2 : r.saltPhaseDownFrom,
    saltFloor: mfs ? SALT_FLOOR / 2 : SALT_FLOOR,
    charityFloorRate: year >= CHARITY_CHANGE_YEAR ? CHARITY_FLOOR_RATE : 0,
    charityNonItemizer: year >= CHARITY_CHANGE_YEAR ? CHARITY_NON_ITEMIZER[status] : 0,
  };
}

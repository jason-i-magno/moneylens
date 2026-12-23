import { describe, it, expect } from 'vitest';
import { combineTimelines, extraPaymentImpact, generateAmortization, loanEndMonth, readMortgageJson } from './mortgageCalculations';

const loan = { id: 'l1', label: 'Home', status: 'active', loanAmount: 300000, interestRate: 6, termYears: 30, monthlyPI: 1798.65, startDate: '2023-01-01' };
const schedule = generateAmortization(300000, 6, 30, '2023-01-01');
const paid = (rows) => rows.map((r) => ({ id: r.date, loanId: 'l1', forMonth: r.date, principal: r.principal, interest: r.interest, balanceAfter: r.balance }));

describe('generateAmortization', () => {
  it('splits a loan without interest evenly', () => {
    expect(generateAmortization(12000, 0, 1, '2026-01-01').map((r) => r.principal)).toEqual(Array(12).fill(1000));
  });
});

describe('extraPaymentImpact', () => {
  it('finds no savings on a loan that is on schedule, however many of its payments are recorded', () => {
    for (const payments of [paid(schedule.slice(0, 40)), paid(schedule.slice(34, 40)), []]) {
      const impact = extraPaymentImpact([loan], payments);
      expect(Math.abs(impact.interestSaved)).toBeLessThan(1);
      expect(impact.monthsSaved).toBe(0);
    }
  });

  it('counts what extra principal saves', () => {
    const payments = paid(schedule.slice(0, 40));
    payments.at(-1).balanceAfter -= 20000;
    const impact = extraPaymentImpact([loan], payments);
    expect(impact.interestSaved).toBeGreaterThan(20000);
    expect(impact.monthsSaved).toBeGreaterThan(24);
  });

  it('compares a paid-off loan only up to its payoff', () => {
    const done = { ...loan, status: 'paid_off', payoffDate: `${schedule[12].date}-10` };
    expect(extraPaymentImpact([done], paid(schedule.slice(6, 12)))).toMatchObject({ interestSaved: 0, monthsSaved: 0 });
  });
});

describe('readMortgageJson', () => {
  const data = { properties: [{ id: 'p1' }], loans: [loan], payments: paid(schedule.slice(0, 1)) };
  it('reads an export or a full backup', () => {
    expect(readMortgageJson(JSON.stringify({ version: 1, ...data }))).toEqual(data);
    expect(readMortgageJson(JSON.stringify({ transactions: [], mortgages: data }))).toEqual(data);
  });

  it('refuses records the page could not show', () => {
    const undated = { ...loan, startDate: undefined };
    for (const bad of [{ ...data, loans: [undated] }, { ...data, payments: [{ ...data.payments[0], forMonth: '2026-9' }] }, { ...data, payments: {} }, {}, null]) {
      expect(readMortgageJson(JSON.stringify(bad))).toBeNull();
    }
    expect(readMortgageJson('not json')).toBeNull();
  });
});

describe('the combined balance', () => {
  const line = (from, ...balances) => balances.map((balance, i) => ({ date: `2026-0${from + i}`, balance }));

  it('adds up loans owed at the same time instead of keeping the last one', () => {
    const rows = combineTimelines([
      { end: null, projected: line(1, 100, 90, 80, 70), actual: line(1, 100, 85), extrapolated: line(2, 85, 75, 65), withExtra: line(2, 85, 60, 40) },
      { end: null, projected: line(2, 50, 40, 30), actual: line(2, 50, 38), extrapolated: line(3, 38, 28), withExtra: null },
    ]);
    expect(rows).toEqual([
      { date: '2026-01', projected: 100, actual: 100 },
      { date: '2026-02', projected: 140, actual: 135 },
      { date: '2026-03', projected: 120, actual: 113, extrapolated: 113, withExtra: 98 }, // the first loan's March isn't in yet
      { date: '2026-04', projected: 100, extrapolated: 93, withExtra: 68 },
    ]);
  });

  it('hands over from a refinanced loan to the new one without counting both or neither', () => {
    const loans = [{ id: 'old', status: 'paid_off', payoffDate: '2026-02-20' }, { id: 'new', status: 'active', startDate: '2026-03-01', refinancesLoanId: 'old' }];
    expect(loanEndMonth(loans[0], loans, [])).toBe('2026-03');
    expect(loanEndMonth(loans[1], loans, [])).toBeNull();
    const rows = combineTimelines([
      { end: '2026-03', projected: line(1, 100, 90, 80, 70), actual: line(1, 100, 90), extrapolated: null },
      { end: null, projected: line(3, 88, 80), actual: line(3, 88), extrapolated: null },
    ]);
    expect(rows.map((r) => [r.date, r.projected, r.actual])).toEqual([['2026-01', 100, 100], ['2026-02', 90, 90], ['2026-03', 88, 88], ['2026-04', 80, undefined]]);
  });
});

import { describe, it, expect } from 'vitest';
import { extraPaymentImpact, generateAmortization, readMortgageJson } from './mortgageCalculations';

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

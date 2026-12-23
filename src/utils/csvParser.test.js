import { describe, it, expect } from 'vitest';
import { detectDateFormat, parseAmount, parseBalanceHistory, parseDate } from './csvParser';

describe('parseBalanceHistory', () => {
  it('reads a date and a balance per row, with or without a header', () => {
    expect(parseBalanceHistory('date,balance\n2026-01-31,1000\n2026-02-28,1250.50\n').balances).toEqual([
      { date: '2026-01-31', balance: 1000 }, { date: '2026-02-28', balance: 1250.5 },
    ]);
    expect(parseBalanceHistory('2026-02-28,1250.50\n2026-01-31,1000').balances).toEqual([
      { date: '2026-01-31', balance: 1000 }, { date: '2026-02-28', balance: 1250.5 },
    ]);
  });

  it('finds the columns by their headers and reads money and US dates', () => {
    const csv = 'Fund,Value,As of Date\nTotal,"$12,345.67",01/31/2026\nTotal,(25.00),2/28/2026\n';
    expect(parseBalanceHistory(csv).balances).toEqual([
      { date: '2026-01-31', balance: 12345.67 }, { date: '2026-02-28', balance: -25 },
    ]);
  });

  it('skips rows without a date and a balance, and keeps the last row for a repeated date', () => {
    const { balances, skipped } = parseBalanceHistory('Date,Balance\n2026-01-31,1000\nTotal,\n2026-02-28,n/a\n2026-01-31,1100\n');
    expect(balances).toEqual([{ date: '2026-01-31', balance: 1100 }]);
    expect(skipped).toEqual([{ row: 3, text: 'Total, ' }, { row: 4, text: '2026-02-28, n/a' }]);
  });

  it('returns nothing for an empty file', () => {
    expect(parseBalanceHistory('')).toEqual({ balances: [], skipped: [] });
  });
});

describe('parseAmount', () => {
  const amount = (text, amountFormat = 'negative_is_debit') => parseAmount({ a: text }, { amountColumn: 'a', amountFormat });
  it('reads every way banks write a negative', () => {
    for (const text of ['-25.00', '(25.00)', '($25.00)', '-$25.00', '$-25.00', '25.00-', '\u221225.00']) {
      expect(amount(text), text).toEqual({ amount: 25, isDebit: true });
    }
    for (const text of ['25', '+25.00', '$ 25.00', '25.00 USD']) expect(amount(text), text).toEqual({ amount: 25, isDebit: false });
    expect(amount('(1,234.50)', 'positive_is_debit')).toEqual({ amount: 1234.5, isDebit: false });
    expect(amount('n/a').amount).toBe(0);
  });

  it('takes the direction from the column when there are two, whatever the sign', () => {
    const two = (d, c) => parseAmount({ d, c }, { amountFormat: 'two_columns', debitColumn: 'd', creditColumn: 'c' });
    expect(two('-25.00', '')).toEqual({ amount: 25, isDebit: true });
    expect(two('25.00', '0.00')).toEqual({ amount: 25, isDebit: true });
    expect(two('', '10')).toEqual({ amount: 10, isDebit: false });
  });
});

describe('parseDate', () => {
  it("refuses days that don't exist", () => {
    expect(parseDate('13/05/2026', 'MM/DD/YYYY')).toBeNull();
    expect(parseDate('02/30/2026', 'MM/DD/YYYY')).toBeNull();
    expect(parseDate('02/29/2028', 'MM/DD/YYYY')).toBe('2028-02-29');
  });

  it('reads two-digit years and dates with a time', () => {
    expect(parseDate('3/8/26', 'MM/DD/YYYY')).toBe('2026-03-08');
    expect(parseDate('2026-03-08 14:05:00', 'YYYY-MM-DD')).toBe('2026-03-08');
    expect(detectDateFormat(['2026-03-08T14:05:00Z'])).toBe('YYYY-MM-DD');
    expect(detectDateFormat(['3/8/26', '18/3/26'])).toBe('DD/MM/YYYY');
  });
});

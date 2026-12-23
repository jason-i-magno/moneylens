import { describe, it, expect } from 'vitest';
import {
  annualPremium, currentPolicies, messageFacts, messageTemplate, policyChecks, policyFacts, policySeries, recurringCosts, termMonths,
} from './policies';

const tx = (name, date, amount, category = 'utilities', extra = {}) => ({ id: `${name}:${date}:${amount}`, name, date, amount, category, type: 'debit', ...extra });
const monthly = (name, from, count, amountFor, day = 12, category = 'utilities', extra = {}) =>
  Array.from({ length: count }, (_, i) => {
    const d = new Date(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1 + i, day);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    return tx(name, date, amountFor(i), category, extra);
  });

const TODAY = '2026-11-20';

describe('recurring costs', () => {
  const transactions = [
    // Internet: $60 for six months, then $70 (Nov is this month)
    ...monthly('EXAMPLE INTERNET CO', '2025-11', 13, (i) => (i < 6 ? 60 : 70), 15),
    // Electric: varies
    ...monthly('EXAMPLE ELECTRIC', '2025-11', 12, (i) => [90, 120, 140, 130, 100, 80, 85, 110, 150, 160, 120, 95][i], 18),
    // Streaming: same price, a subscription
    ...monthly('STREAMCO', '2025-11', 13, () => 15.49, 5, 'entertainment', { isSubscription: true }),
    // Gym: cancelled in May
    ...monthly('EXAMPLE GYM', '2025-11', 7, () => 40, 3, 'health'),
    // Mortgage: left out (a loan with payment keywords)
    ...monthly('EXAMPLE SERVICER PAYMENT', '2025-11', 12, () => 2000, 1, 'housing'),
    // Not bills: shopping on random days; groceries every week; gas about monthly, at varying prices
    tx('SHOPCO', '2026-03-02', 80, 'shopping'), tx('SHOPCO', '2026-06-25', 30, 'shopping'),
    ...[3, 10, 17, 24].flatMap((day) => monthly('EXAMPLE MARKET', '2025-11', 12, (i) => 50 + i, day, 'groceries')),
    ...monthly('EXAMPLE FUEL', '2025-11', 12, (i) => 40 + (i % 3) * 7, 8, 'transport'),
  ];
  const data = {
    transactions,
    subscriptions: [
      { id: 's1', name: 'Medical premium', amount: 10, frequency: 'weekly', category: 'insurance' },
      { id: 's2', name: 'Streamco', amount: 15.49, frequency: 'monthly', category: 'entertainment' },
    ],
    bills: [{ id: 'b1', name: 'Water', amount: 80, day: 20 }],
    mortgages: {
      properties: [],
      loans: [{ id: 'l1', status: 'active', monthlyPI: 2000, startDate: '2025-01-01', paymentKeywords: ['example servicer'], loanAmount: 300000, interestRate: 6 }],
      payments: [],
    },
  };
  const { bills, total, increases, increaseTotal } = recurringCosts(data, TODAY);
  const byName = Object.fromEntries(bills.map((b) => [b.name, b]));

  it('finds the bills still charged, and leaves out mortgages, stopped bills and random shopping', () => {
    expect(Object.keys(byName).sort()).toEqual(['EXAMPLE ELECTRIC', 'EXAMPLE INTERNET CO', 'Medical premium', 'STREAMCO', 'Water']);
  });

  it('shows a fixed price, its change over the year, and what it cost in the 12 full months', () => {
    const internet = byName['EXAMPLE INTERNET CO'];
    expect(internet).toMatchObject({ fixed: true, amount: 70, perYear: 840, change: 10, changePerYear: 120, increased: true, since: '2025-11-15' });
    expect(internet.changes).toEqual([{ date: '2026-05-15', from: 60, to: 70 }]);
    expect(internet.lastYear).toBe(6 * 60 + 6 * 70);
    expect(internet.yearAgo).toEqual({ date: '2025-11-15', amount: 60 });
    expect(increases.map((b) => b.name)).toEqual(['EXAMPLE INTERNET CO']);
    expect(increaseTotal).toBe(120);
  });

  it('averages a bill that varies, with its range and the same month a year before', () => {
    const electric = byName['EXAMPLE ELECTRIC'];
    expect(electric).toMatchObject({ fixed: false, change: null, increased: false, low: 80, high: 160, changes: [] });
    expect(electric.perYear).toBe(1380);
    expect(electric.yearAgo).toBeNull(); // its latest is October; the window starts in November a year ago
  });

  it('adds bills set up by hand and manual subscriptions no charge covers, most expensive first', () => {
    expect(byName.Water).toMatchObject({ manual: true, perYear: 960 });
    expect(byName['Medical premium']).toMatchObject({ manual: true, perYear: 520, frequency: 'weekly' });
    expect(bills.filter((b) => b.name.toLowerCase().startsWith('streamco'))).toHaveLength(1);
    expect(bills.map((b) => b.perYear)).toEqual([...bills.map((b) => b.perYear)].sort((a, b) => b - a));
    expect(total).toBe(840 + 1380 + 960 + 520 + 185.88);
  });
});

describe('policies', () => {
  const auto1 = { id: 'p1', kind: 'auto', carrier: 'Example Mutual', termStart: '2025-12-01', termEnd: '2026-06-01', premium: 600, liabilityLimit: 300000, deductible: 500 };
  const auto2 = { ...auto1, id: 'p2', termStart: '2026-06-01', termEnd: '2026-12-01', premium: 690 };
  const home = { id: 'p3', kind: 'home', carrier: 'Example Home Insurance', termStart: '2026-03-20', termEnd: '2027-03-20', premium: 1500, liabilityLimit: 300000, dwellingLimit: 450000, deductible: 2500 };
  const otherCar = { id: 'p4', kind: 'auto', carrier: 'Example Mutual', termStart: '2026-06-01', termEnd: '2026-12-01', premium: 400, policyNumber: 'B-2' };

  it('works out the term and a year of premium', () => {
    expect(termMonths(auto1)).toBe(6);
    expect(annualPremium(auto1)).toBe(1200);
    expect(termMonths({ premium: 100 })).toBe(12);
    expect(annualPremium({ premium: 0 })).toBe(0);
  });

  it('groups renewals of the same policy, and keeps two policies with the same term apart', () => {
    const series = policySeries([auto2, home, auto1, { ...otherCar, policyNumber: undefined }]);
    expect(series.map((s) => s.map((p) => p.id))).toEqual([['p1', 'p2'], ['p3'], ['p4']]);
    const current = currentPolicies([auto1, auto2]);
    expect(current).toEqual([{ policy: auto2, previous: auto1, since: '2025-12-01' }]);
    expect(policySeries([auto1, { ...otherCar, termStart: '2026-12-01', policyNumber: 'B-2' }, { ...auto2, policyNumber: 'A-1' }]).map((s) => s.length)).toEqual([2, 1]);
  });

  it('checks renewals, increases, deductibles, liability and a missing home policy', () => {
    const checks = policyChecks([auto1, auto2], { today: TODAY, netWorth: 900000, cash: 400, ownsHome: true });
    expect(checks.map((c) => [c.kind, c.title])).toEqual([
      ['gap', 'Auto · Example Mutual: the deductible is more than your cash'],
      ['gap', 'Your net worth is more than your liability coverage'],
      ['check', 'Auto · Example Mutual went up 15% at renewal'],
      ['check', 'No homeowners policy here yet'],
      ['save', 'Auto · Example Mutual renews in 11 days'],
    ]);
    expect(checks[1].detail).toContain('$900,000');
    expect(checks[1].detail).toContain('$300,000');
  });

  it('counts an umbrella on top, and says nothing when coverage and cash are enough', () => {
    const umbrella = { id: 'p5', kind: 'umbrella', carrier: 'Example Mutual', termStart: '2026-03-01', termEnd: '2027-03-01', premium: 300, liabilityLimit: 1000000 };
    expect(policyChecks([home, umbrella], { today: TODAY, netWorth: 900000, cash: 20000, ownsHome: true })).toEqual([]);
    const ended = policyChecks([{ ...home, termEnd: '2026-10-01' }], { today: TODAY, netWorth: null, cash: null, ownsHome: true });
    expect(ended.map((c) => c.title)).toEqual(['Homeowners · Example Home Insurance: its term has ended', 'No homeowners policy here yet']);
  });
});

describe('facts for Claude and plain messages', () => {
  it("gives the review the current policies without numbers, the home, and rounded balances", () => {
    const data = {
      transactions: [],
      netWorth: {
        accounts: [{ id: 'a1', name: 'Checking', type: 'asset', category: 'bank' }],
        snapshots: [{ id: 's1', accountId: 'a1', date: '2026-11-01', balance: 12345.67 }],
      },
      mortgages: { properties: [{ id: 'h', purchasePrice: 500000, purchaseDate: '2025-03-01', estimatedValue: 520000, tax: { sqft: 2000, yearBuilt: 2001 } }], loans: [], payments: [] },
      policies: { items: [{ id: 'p', kind: 'home', carrier: 'Example Home Insurance', policyNumber: 'SECRET-1', termStart: '2026-03-20', termEnd: '2027-03-20', premium: 1500, coverages: [{ name: 'Dwelling', limit: '$450,000', deductible: '$2,500', premium: 0 }], fileName: 'dec.pdf' }] },
    };
    const facts = policyFacts(data, TODAY, { checks: [{ title: 'A check' }], bills: [{ name: 'EXAMPLE INS', category: 'insurance', perYear: 1200 }], notes: '  Two cars.  ' });
    expect(JSON.stringify(facts)).not.toContain('SECRET-1');
    expect(JSON.stringify(facts)).not.toContain('dec.pdf');
    expect(facts.policies[0]).toMatchObject({ policy: 'Homeowners · Example Home Insurance', termMonths: 12, premiumPerYear: 1500, ended: false });
    expect(facts.policies[0].coverages[0]).toEqual({ name: 'Dwelling', limit: '$450,000', deductible: '$2,500', premiumForTerm: null });
    expect(facts.home).toEqual({ estimatedValue: 520000, purchasePrice: 500000, purchased: '2025', squareFeet: 2000, yearBuilt: 2001 });
    expect(facts.cashInBank).toBe(12300);
    expect(facts).toMatchObject({ insuranceBills: [{ name: 'EXAMPLE INS', perYear: 1200 }], appChecks: ['A check'], notes: 'Two cars.' });
  });

  it('writes plain messages to lower a bill, cancel it or ask for a quote', () => {
    const bill = { name: 'EXAMPLE INTERNET CO', category: 'utilities', amount: 70, every: 1, fixed: true, perYear: 840, since: '2025-11-21', changes: [{ date: '2026-05-21', from: 60, to: 70 }] };
    const lower = messageTemplate(messageFacts({ bill, goal: 'lower', today: TODAY }));
    expect(lower.subject).toBe('Lowering my EXAMPLE INTERNET CO bill');
    expect(lower.message).toContain("I've been a customer of EXAMPLE INTERNET CO since November 2025.");
    expect(lower.message).toContain("I'm paying $70.00 a month, up from $60.00 before May 2026.");
    expect(lower.message).toContain('[Account number]');

    const cancel = messageTemplate(messageFacts({ bill, goal: 'cancel', notes: 'At the end of this billing cycle.', today: TODAY }));
    expect(cancel.message).toContain('Please cancel my utilities with EXAMPLE INTERNET CO');
    expect(cancel.message).toContain('At the end of this billing cycle.');

    const policy = { kind: 'auto', carrier: 'Example Mutual', termStart: '2026-06-01', termEnd: '2026-12-01', premium: 690, deductible: 500, coverages: [{ name: 'Bodily injury', limit: '$100,000/$300,000', deductible: '' }] };
    const facts = messageFacts({ policy, series: [{ ...policy, termStart: '2025-12-01', termEnd: '2026-06-01', premium: 600 }, policy], goal: 'quote', today: TODAY });
    expect(facts).toMatchObject({ provider: 'Example Mutual', what: 'auto insurance', perYear: 1380, previousTermPerYear: 1200, customerSince: 'December 2025', renews: '2026-12-01' });
    const quote = messageTemplate(facts);
    expect(quote.message).toContain('- Bodily injury: $100,000/$300,000');
    expect(quote.message).toContain('which renews on 2026-12-01');
    expect(quote.message).not.toContain('[Account number]');
  });
});

describe('manual subscriptions next to detected bills', () => {
  it('are left out only when a bill is from the same merchant, not when a word merely contains the name', () => {
    const data = {
      transactions: monthly('HEALTHCARE PLUS', '2026-05', 6, () => 90),
      subscriptions: [{ id: 's1', name: 'Car Registration', amount: 300, frequency: 'yearly' }, { id: 's2', name: 'Healthcare', amount: 90, frequency: 'monthly' }],
    };
    expect(recurringCosts(data, TODAY).bills.map((b) => b.name)).toEqual(expect.arrayContaining(['Car Registration']));
    expect(recurringCosts(data, TODAY).bills.map((b) => b.name)).not.toContain('Healthcare');
  });
});

describe('a price rise in its first month', () => {
  it("keeps the bill, at its new price, with the change", () => {
    const [bill] = recurringCosts({ transactions: monthly('DEMO GYM', '2026-05', 6, (i) => (i === 5 ? 35 : 30), 12, 'health') }, TODAY).bills;
    expect(bill).toMatchObject({ fixed: true, amount: 35, perYear: 420, change: 5, increased: true });
    expect(bill.changes).toHaveLength(1);
  });
});

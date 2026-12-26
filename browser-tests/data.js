// Made-up data for the browser tests (see Personal Data in CLAUDE.md). Dates fit NOW in fixtures.js.
const MONTHS = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03'];

const EMPTY = {
  version: 3,
  transactions: [],
  subscriptions: [],
  budgets: {},
  bankProfiles: {},
  categoryKeywords: {},
  removedKeywords: {},
  mortgages: { properties: [], loans: [], payments: [] },
  netWorth: { accounts: [], snapshots: [] },
  plaid: { items: [] },
};

const tx = (id, name, amount, type, category, date) => ({
  id: `tx_${id}`, name, amount, type, category, date, isSubscription: false, source: 'csv_import', importedFrom: 'usbank_checking',
});

// One purchase this month
export const smallData = () => ({
  ...structuredClone(EMPTY),
  transactions: [tx('1', 'EXAMPLE MARKET', 40, 'debit', 'groceries', '2026-03-10')],
});

// Something for every page to show
export const fullData = () => ({
  ...structuredClone(EMPTY),
  transactions: MONTHS.flatMap((m, i) => [
    tx(`a${i}`, 'EXAMPLE EMPLOYER PAYROLL', 2000, 'credit', 'salary', `${m}-01`),
    tx(`b${i}`, 'EXAMPLE EMPLOYER PAYROLL', 2000, 'credit', 'salary', `${m}-15`),
    tx(`c${i}`, 'EXAMPLE ELECTRIC', 90 + i, 'debit', 'utilities', `${m}-10`),
    tx(`d${i}`, 'EXAMPLE MARKET', 200 + 10 * i, 'debit', 'groceries', `${m}-20`),
    tx(`e${i}`, 'AMEX EPAYMENT', 300, 'debit', 'transfers', `${m}-22`),
    tx(`f${i}`, 'EXAMPLE CLINIC', 50, 'debit', 'health', `${m}-25`),
  ]),
  subscriptions: [{ id: 'sub_1', name: 'Example Stream', amount: 10, frequency: 'monthly', category: 'entertainment', nextDate: '2026-04-15' }],
  budgets: { groceries: 300, utilities: 80 },
  mortgages: {
    properties: [{
      id: 'prop_1', address: '1 Example Street', purchasePrice: 200000, purchaseDate: '2024-01-10', estimatedValue: 210000,
      tax: { appraisalDate: '2026-01-01', noticeValue: 220000, sqft: 1500, comps: [{ id: 'comp_1', address: '2 Example Street', saleDate: '2025-11-01', price: 195000, sqft: 1500, include: true }] },
    }],
    loans: [{
      id: 'loan_1', label: 'Example Loan', servicer: 'Example Servicer', servicerType: 'rocket', loanAmount: 100000, interestRate: 6, termYears: 30,
      monthlyPI: 599.55, startDate: '2024-02-01', closingDate: '2024-01-10', status: 'active', propertyId: 'prop_1',
    }],
    payments: [{ id: 'mpay_1', loanId: 'loan_1', date: '2026-03-01', forMonth: '2026-03', principal: 110, interest: 489.55, escrow: 0, extraPrincipal: 0, balanceAfter: 97800, source: 'manual' }],
  },
  netWorth: {
    accounts: [
      { id: 'acct_1', name: 'Example Checking', type: 'asset', category: 'bank', linkedBankProfile: 'usbank_checking' },
      { id: 'acct_2', name: 'Example Retirement', type: 'asset', category: 'investment' },
    ],
    snapshots: [
      { id: 'snap_1', accountId: 'acct_1', date: '2026-03-31', balance: 5000, source: 'manual' },
      { id: 'snap_2', accountId: 'acct_2', date: '2026-03-31', balance: 20000, source: 'manual' },
    ],
    projection: { changes: [{ id: 'chg_1', month: '2030-01', kind: 'oneTime', amount: -500, label: 'Example trip' }] },
  },
  hsa: { receipts: [{ id: 'rcpt_1', provider: 'Example Clinic', serviceDate: '2026-02-20', amount: 50, category: 'doctor', eligible: 'yes' }] },
  policies: { items: [{ id: 'pol_1', kind: 'auto', carrier: 'Example Mutual', termStart: '2025-11-01', termEnd: '2026-05-01', premium: 600, coverages: [], discounts: [] }] },
  taxes: { profile: { filingStatus: 'single' }, years: { 2025: { wages: 50000 } } },
  pay: {
    current: { title: 'Example Role', levelId: 'lvl_1', base: 50000 },
    levels: [{ id: 'lvl_1', name: 'Level 1' }, { id: 'lvl_2', name: 'Level 2' }],
    postings: [{ id: 'post_1', company: 'Example Company', title: 'Example Role', levelId: 'lvl_1', payMin: 45000, payMax: 60000, period: 'year', workplace: 'remote', posted: '2026-02-01' }],
  },
});

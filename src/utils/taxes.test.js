import { describe, it, expect } from 'vitest';
import { taxRulesFor } from '../constants/taxRules';
import {
  dependentCareSavings, dependentsIn, expectedForms, incomeTax, investmentIncomeFor, mortgageInterestFor, paychecksAfter,
  taxEstimate, taxFacts, taxTimeline, wagesFor,
} from './taxes';

const empty = () => ({ transactions: [], mortgages: { properties: [], loans: [], payments: [] }, netWorth: { accounts: [], snapshots: [] }, bankProfiles: {} });
const monthlyPayments = (loanId, from, count, interest, day = 15) => Array.from({ length: count }, (_, i) => {
  const m = Number(from.slice(5, 7)) + i;
  const date = `${from.slice(0, 4)}-${String(m).padStart(2, '0')}-${day}`;
  return { id: `mpay_${loanId}_${i}`, loanId, date, forMonth: date.slice(0, 7), interest, principal: 500, escrow: 0 };
});

describe('tax figures', () => {
  it('uses the year asked for, the latest known for a later year, and half the joint figures when married filing separately', () => {
    expect(taxRulesFor(2026, 'hoh')).toMatchObject({ year: 2026, estimated: false, standard: 24150 });
    expect(taxRulesFor(2025, 'single').standard).toBe(15750);
    expect(taxRulesFor(2027, 'mfj')).toMatchObject({ year: 2026, estimated: true, standard: 32200 });
    expect(taxRulesFor(2026, 'mfs')).toMatchObject({ standard: 16100, saltCap: 20200, saltFloor: 5000 });
    expect(taxRulesFor(2026, 'mfs').brackets.at(-1)).toBe(384350);
  });

  it('taxes ordinary income by bracket', () => {
    // 10% of 17,700 + 12% of 49,750 + 22% of 32,550
    expect(incomeTax(100000, 0, taxRulesFor(2026, 'hoh'))).toBe(14901);
    expect(incomeTax(0, 0, taxRulesFor(2026, 'hoh'))).toBe(0);
  });

  it('taxes qualified dividends and long-term gains at 0%, 15% and 20%, stacked on top of ordinary income', () => {
    // Ordinary 40,000: 1,240 + 3,312; then 9,450 of the dividends at 0% (to 49,450) and 10,550 at 15%
    expect(incomeTax(60000, 20000, taxRulesFor(2026, 'single'))).toBe(6134.5);
  });
});

describe('dependents', () => {
  it('works out ages and what each age qualifies for', () => {
    const profile = { dependents: [{ id: 'd1', birthYear: 2025 }, { id: 'd2', birthYear: 2004, studentThrough: 22 }, { id: 'd3', birthYear: 2030 }] };
    const deps = dependentsIn(profile, 2026);
    expect(deps.map((d) => [d.id, d.age, d.under17, d.qualifying, d.under13])).toEqual([['d1', 1, true, true, true], ['d2', 22, false, true, false]]);
    expect(dependentsIn(profile, 2027).find((d) => d.id === 'd2').qualifying).toBe(false);
  });
});

describe('wages and withholding', () => {
  const stub = { form: 'paystub', year: 2026, payer: 'Example Employer', payDate: '2026-11-20', payFrequency: 'weekly', wages: 100000, periodWages: 2000, federalWithheld: 12000, periodFederalWithheld: 240, stateWithheld: 4000, periodStateWithheld: 80 };

  it('projects the latest pay stub over the paydays left in the year', () => {
    const data = { ...empty(), taxes: { documents: [{ ...stub, payDate: '2026-11-13', wages: 98000 }, stub] } };
    expect(wagesFor(data, 2026, '2026-11-28')).toEqual({ from: 'paystub', payDate: '2026-11-20', paychecksLeft: 5, paychecksToCome: 4, wages: 110000, federalWithheld: 13200, stateWithheld: 4400 });
  });

  it('counts paydays from the deposits when the stub does not say how often, and asks when neither does', () => {
    const deposits = ['2026-10-23', '2026-10-30', '2026-11-06', '2026-11-13', '2026-11-20'].map((date, i) => ({ id: `p${i}`, name: 'EXAMPLE EMPLOYER PAYROLL', date, amount: 1500, type: 'credit', category: 'salary' }));
    expect(paychecksAfter({ ...stub, payFrequency: 'unknown' }, 2026, deposits, '2026-11-28')).toBe(6); // January 1's comes on December 31
    expect(paychecksAfter({ ...stub, payFrequency: 'unknown' }, 2026, [], '2026-11-28')).toBeNull();
    expect(paychecksAfter({ ...stub, payFrequency: 'semimonthly', payDate: '2026-11-15' }, 2026, [], '2026-11-28')).toBe(3);
    expect(paychecksAfter({ ...stub, payFrequency: 'monthly', payDate: '2026-10-31' }, 2026, [], '2026-11-28')).toBe(2);
  });

  it('uses W-2s once any is in, and amounts entered by hand before any form', () => {
    const w2 = { form: 'W-2', year: 2026, payer: 'Example Employer', wages: 150000, federalWithheld: 18000, stateWithheld: 6000 };
    expect(wagesFor({ ...empty(), taxes: { documents: [stub, w2] } }, 2026, '2027-02-01')).toMatchObject({ from: 'w2', wages: 150000, federalWithheld: 18000 });
    expect(wagesFor({ ...empty(), taxes: { years: { 2026: { wages: 90000, federalWithheld: 9000 } } } }, 2026, '2026-06-01')).toMatchObject({ from: 'manual', wages: 90000, federalWithheld: 9000, stateWithheld: 0 });
  });
});

describe('interest and mortgage interest', () => {
  it('projects interest deposits to the end of the year until 1099-INTs come in', () => {
    const data = { ...empty(), transactions: [{ id: 'i1', name: 'INTEREST PAID', date: '2026-06-30', amount: 91, type: 'credit', category: 'interest' }] };
    expect(investmentIncomeFor(data, 2026, '2026-07-01')).toMatchObject({ interest: 182, interestFrom: 'deposits, projected' });
    const withForm = { ...data, taxes: { documents: [{ form: '1099-INT', year: 2026, payer: 'Example Bank', interest: 150, treasuryInterest: 20 }] } };
    expect(investmentIncomeFor(withForm, 2026, '2026-07-01')).toMatchObject({ interest: 150, treasuryInterest: 20, interestFrom: 'forms' });
  });

  it("adds each active loan's latest interest for the months left, until 1098s come in", () => {
    const data = { ...empty(), mortgages: { properties: [], loans: [{ id: 'l1', status: 'active' }], payments: monthlyPayments('l1', '2026-01', 10, 1700, 25) } };
    expect(mortgageInterestFor(data, 2026, '2026-11-28')).toEqual({ amount: 20400, from: 'statements, projected', projected: 3400 });
    expect(mortgageInterestFor(data, 2026, '2027-01-10')).toEqual({ amount: 17000, from: 'statements', projected: 0 });
    const withForms = { ...data, taxes: { documents: [{ form: '1098', year: 2026, payer: 'A', mortgageInterest: 12000, points: 0 }, { form: '1098', year: 2026, payer: 'B', mortgageInterest: 8000 }] } };
    expect(mortgageInterestFor(withForms, 2026, '2026-11-28')).toMatchObject({ amount: 20000, from: 'forms' });
  });
});

describe('the estimate', () => {
  const base = () => ({
    ...empty(),
    mortgages: { properties: [{ id: 'h' }], loans: [{ id: 'l1', status: 'active' }], payments: monthlyPayments('l1', '2026-01', 12, 2000) },
    taxes: {
      profile: { filingStatus: 'hoh', stateTax: { name: 'Example State', rate: 4.4, addsBackStateTax: true, subtractsTreasuryInterest: true }, dependents: [{ id: 'd1', label: 'Kiddo', birthYear: 2025 }] },
      documents: [{ form: 'W-2', year: 2026, payer: 'Example Employer', wages: 150000, federalWithheld: 18000, stateWithheld: 6000 }],
      years: { 2026: { propertyTax: 3000 } },
    },
  });

  it('itemizes when it beats the standard deduction, takes the child credit, and compares with withholding', () => {
    const est = taxEstimate(base(), 2026, '2027-02-01');
    expect(est.agi).toBe(150000);
    expect(est.deduction).toMatchObject({ itemizes: true, amount: 33000, savedByItemizing: 8850 });
    expect(est.deduction.itemized).toMatchObject({ mortgageInterest: 24000, propertyTax: 3000, stateIncomeTax: 6000, salt: 9000 });
    expect(est.taxable).toBe(117000);
    // 1,770 + 5,970 + 8,415 + 24% of 11,300
    expect(est.federal).toMatchObject({ tax: 18867, credits: 2200, total: 16667, paid: 18000, balance: 1333, marginalRate: 0.24 });
    // The state adds back the 6,000 of state tax deducted: 123,000 at 4.4%
    expect(est.state).toMatchObject({ name: 'Example State', addback: 6000, taxable: 123000, tax: 5412, paid: 6000, balance: 588, rate: 0.044 });
    expect(est.w4).toBeNull();
    expect(est.missing).toEqual([]);
  });

  it('takes the standard deduction when it is larger, and phases out the child credit at high income', () => {
    const data = base();
    data.mortgages.payments = [];
    data.taxes.documents[0].wages = 210500;
    const est = taxEstimate(data, 2026, '2027-02-01');
    expect(est.deduction).toMatchObject({ itemizes: false, amount: 24150, savedByItemizing: 0 });
    expect(est.federal).toMatchObject({ credits: 1650, creditReduction: 550 });
    expect(est.state.addback).toBe(0);
  });

  it('suggests a W-4 change per paycheck while a pay stub drives the estimate, and uses a state rate set for the year', () => {
    const data = base();
    data.taxes.documents = [{ form: 'paystub', year: 2026, payer: 'Example Employer', payDate: '2026-11-20', payFrequency: 'weekly', wages: 140000, periodWages: 2000, federalWithheld: 14000, periodFederalWithheld: 300, stateWithheld: 5000, periodStateWithheld: 100 }];
    data.taxes.years[2026].stateRate = 4.25;
    const est = taxEstimate(data, 2026, '2026-11-28');
    expect(est.wages).toMatchObject({ from: 'paystub', paychecksLeft: 5, wages: 150000, federalWithheld: 15500 });
    // One of the 5 since the stub has gone by, so 4 are left to change
    expect(est.w4).toEqual({ paychecksLeft: 4, federal: Math.round(-est.federal.balance / 4), state: Math.round(-est.state.balance / 4) });
    expect(est.federal.balance).toBeLessThan(0);
    expect(est.state).toMatchObject({ rate: 0.0425, rateSet: true });
  });

  it('leaves state tax out until a rate is set, and asks for it when state tax is withheld', () => {
    const data = base();
    data.taxes.profile.stateTax = null;
    const est = taxEstimate(data, 2026, '2027-02-01');
    expect(est.state).toBeNull();
    expect(est.missing).toEqual(["State tax is withheld: set your state's rate (Your Tax Situation) to estimate it."]);
    data.taxes.profile.stateTax = { name: 'Example State', rate: 5, addsBackStateTax: false };
    expect(taxEstimate(data, 2026, '2027-02-01').state).toMatchObject({ addback: 0, taxable: 117000, tax: 5850 });
  });

  it('says what is missing', () => {
    const est = taxEstimate({ ...empty(), mortgages: { properties: [{ id: 'h' }], loans: [], payments: [] } }, 2026, '2026-05-01');
    expect(est.missing).toEqual([
      'Set your filing status, state and dependents (Your Tax Situation).',
      'Add a recent pay stub (or the W-2, once it comes) for wages and withholding.',
      'Enter the property tax you paid this year.',
    ]);
  });

  it('values a dependent care FSA at the federal and state rates plus Social Security and Medicare', () => {
    const est = taxEstimate(base(), 2026, '2027-02-01');
    const care = dependentCareSavings(est);
    expect(care).toMatchObject({ limit: 7500, savings: 2704 }); // 7,500 × 36.05%
    expect(care.rate).toBeCloseTo(0.3605, 10);
    const noWages = base();
    noWages.taxes.documents = [];
    expect(dependentCareSavings(taxEstimate(noWages, 2026, '2027-02-01'))).toBeNull();
    const grown = base();
    grown.taxes.profile.dependents[0].birthYear = 2010;
    expect(dependentCareSavings(taxEstimate(grown, 2026, '2027-02-01'))).toBeNull();
  });

  it('gives Claude whole dollars and ages, never names or issuers', () => {
    const est = taxEstimate(base(), 2026, '2027-02-01');
    const facts = taxFacts(est, { forms: [{ form: '1098', issuer: 'Example Servicer', received: false }], timeline: taxTimeline(base().taxes.profile, 2026) });
    const text = JSON.stringify(facts);
    expect(text).not.toContain('Kiddo');
    expect(text).not.toContain('Example Servicer');
    expect(facts.dependents).toEqual([{ ageAtYearEnd: 1, childTaxCredit: true, qualifyingChild: true, under13: true }]);
    expect(facts.federal).toMatchObject({ total: 16667, refundIfPositive: 1333 });
    expect(facts.comingChanges[0]).toEqual({ year: 2038, change: 'A dependent turns 13: childcare no longer counts for a dependent care FSA or credit.' });
  });
});

describe('forms to expect', () => {
  it('expects a W-2 from the employer (its descriptions merged), a 1099-INT per account with $10 of interest, and a 1098 from each servicer of the year', () => {
    const data = {
      ...empty(),
      netWorth: { accounts: [{ id: 'a1', name: 'Example Savings', linkedBankProfile: 'src_savings' }], snapshots: [] },
      transactions: [
        { id: 't1', name: 'EXAMPLE EMPLOYER PAYROLL', date: '2026-01-09', amount: 2000, type: 'credit', category: 'salary' },
        { id: 't2', name: 'EXAMPLE EMPLOYER PAYROLL', date: '2026-01-16', amount: 2000, type: 'credit', category: 'salary' },
        { id: 't2b', name: 'ELECTRONIC DEPOSIT EXAMPLE EMPLOYER', date: '2026-01-23', amount: 2000, type: 'credit', category: 'salary' },
        ...['01-05', '02-05', '03-05'].map((d, i) => ({ id: `o${i}`, name: 'OTHER BANK', date: `2026-${d}`, amount: 1000, type: 'credit', category: 'salary' })),
        { id: 't3', name: 'INTEREST', date: '2026-03-31', amount: 12, type: 'credit', category: 'interest', importedFrom: 'src_savings' },
        { id: 't4', name: 'INTEREST', date: '2026-03-31', amount: 2, type: 'credit', category: 'interest', importedFrom: 'src_other' },
      ],
      mortgages: {
        properties: [],
        loans: [{ id: 'l1', label: 'Mortgage', servicer: 'Second Servicer', pastServicers: [{ servicer: 'First Servicer', until: '2026-05-01' }] }],
        payments: monthlyPayments('l1', '2026-01', 10, 1000),
      },
      taxes: { documents: [{ form: '1098', year: 2026, payer: 'FIRST SERVICER LLC', mortgageInterest: 4000 }] },
    };
    expect(expectedForms(data, 2026)).toEqual([
      { form: 'W-2', issuer: 'EXAMPLE EMPLOYER PAYROLL', detail: '3 paychecks deposited', received: false },
      { form: '1099-INT', issuer: 'Example Savings', amount: 12, received: false },
      { form: '1098', issuer: 'First Servicer', amount: 4000, detail: 'Mortgage', received: true },
      { form: '1098', issuer: 'Second Servicer', amount: 6000, detail: 'Mortgage', received: false },
    ]);
  });
});

describe('the timeline', () => {
  it('lists when credits, dependent care and head of household change', () => {
    const profile = { filingStatus: 'hoh', dependents: [{ id: 'd1', label: 'Kiddo', birthYear: 2025, studentThrough: 22 }] };
    expect(taxTimeline(profile, 2026).map((e) => [e.year, e.kind])).toEqual([[2038, 'care'], [2042, 'credit'], [2048, 'status']]);
    const noStudent = { ...profile, dependents: [{ id: 'd1', birthYear: 2025 }] };
    expect(taxTimeline(noStudent, 2026).at(-1)).toMatchObject({ year: 2044, kind: 'status', who: 'Your dependent' });
    const twoKids = { filingStatus: 'hoh', dependents: [{ id: 'a', birthYear: 2025 }, { id: 'b', birthYear: 2028 }] };
    expect(taxTimeline(twoKids, 2026).filter((e) => e.year === 2044).map((e) => e.kind)).toEqual(['dependent']);
  });
});

describe('early in the year and at the edges', () => {
  const interest = (list, today) => investmentIncomeFor({ ...empty(), transactions: list.map(([date, amount], i) => ({ id: `n${i}`, name: 'INTEREST', date, amount, type: 'credit', category: 'interest' })) }, Number(today.slice(0, 4)), today).interest;

  it("doesn't blow up one deposit into a year of them", () => {
    expect(interest([['2027-01-01', 100]], '2027-01-02')).toBe(1200);
    expect(interest([['2026-11-30', 50], ['2026-12-31', 70], ['2027-01-01', 5]], '2027-01-20')).toBe(720); // last year's average month
    expect(interest([['2026-01-31', 100], ['2026-02-28', 100]], '2026-03-30')).toBe(1200);
    expect(interest([['2026-01-31', 100]], '2026-12-31')).toBe(100);
  });

  const mortgage = (payments, today) => mortgageInterestFor({ ...empty(), mortgages: { properties: [], loans: [{ id: 'l1', status: 'active' }], payments: payments.map(([date, amount]) => ({ loanId: 'l1', date, interest: amount })) } }, Number(today.slice(0, 4)), today);
  it("projects mortgage interest from last year's statement, and past a payment that was all principal", () => {
    expect(mortgage([['2026-12-01', 1000]], '2027-01-20')).toMatchObject({ amount: 12000, from: 'statements, projected' });
    expect(mortgage([['2026-06-01', 1000], ['2026-06-15', 0]], '2026-07-01')).toMatchObject({ amount: 7000, projected: 6000 });
  });

  const gifts = (charity, year, extra = {}) => taxEstimate({ ...empty(), taxes: { profile: { filingStatus: 'single' }, years: { [year]: { wages: 90000, charity, ...extra } } } }, year, `${year + 1}-02-01`);
  it("counts gifts by each year's rules", () => {
    const standard = taxRulesFor(2026, 'single').standard;
    expect(gifts(2000, 2026).taxable).toBe(90000 - standard - 1000);
    expect(gifts(300, 2026).taxable).toBe(90000 - standard - 300);
    expect(gifts(2000, 2025).taxable).toBe(90000 - taxRulesFor(2025, 'single').standard);
    // Itemizing: what's over 0.5% of 90,000
    expect(gifts(2000, 2026, { otherItemized: 30000 }).deduction).toMatchObject({ itemizes: true, amount: 31550, charityNonItemizer: 0 });
  });

  it('halves the dependent care limit when married filing separately', () => {
    const est = { year: 2026, status: 'mfs', wages: { from: 'w2' }, dependents: [{ under13: true }], federal: { marginalRate: 0.22 }, state: null };
    expect(dependentCareSavings(est).limit).toBe(3750);
    expect(dependentCareSavings({ ...est, status: 'mfj' }).limit).toBe(7500);
  });

  it("doesn't take one bank's form for another's", () => {
    const received = (payer, account = 'US Bank Checking') => expectedForms({
      ...empty(),
      netWorth: { accounts: [{ id: 'a1', name: account, linkedBankProfile: 'src' }], snapshots: [] },
      transactions: [{ id: 't', name: 'INTEREST', date: '2026-03-31', amount: 50, type: 'credit', category: 'interest', importedFrom: 'src' }],
      taxes: { documents: [{ form: '1099-INT', year: 2026, payer }] },
    }, 2026).find((f) => f.form === '1099-INT').received;
    expect(received('Demo Savings Bank')).toBe(false);
    expect(received('U.S. Bank National Association')).toBe(true);
    expect(received('Demobank NA', 'Demo Savings')).toBe(true);
  });
});

// Year-round tax assistant: tax forms (data.taxes.documents, read by Claude when set up), a running estimate of a
// year's federal and state income tax and how it compares with what's withheld, the forms to expect, when credits and
// filing status change, and the facts Claude explains the estimate from (server/taxesApi.js). Tax figures by year are
// in src/constants/taxRules.js; nothing here is specific to one household.
import { isIncome, roundCents } from './transactions';
import { daysBetween } from './dates';
import { merchantKey } from './review';
import { detectPaySchedule, scheduledPaydays } from './billCalendar';
import { servicerOn } from './mortgageCalculations';
import { CHILD_CREDIT, DEPENDENT_CARE_FSA, FEDERAL_RATES, FICA_RATE, FILING_STATUSES, taxRulesFor } from '../constants/taxRules';
import { BUILTIN_BANK_PROFILES } from '../constants/bankProfiles';

export const TAX_FORMS = [
  { id: 'W-2', name: 'W-2 (wages)' },
  { id: 'paystub', name: 'Pay stub' },
  { id: '1099-INT', name: '1099-INT (interest)' },
  { id: '1099-DIV', name: '1099-DIV (dividends)' },
  { id: '1099-B', name: '1099-B (investment sales)' },
  { id: '1098', name: '1098 (mortgage interest)' },
  { id: '1099-R', name: '1099-R (retirement)' },
  { id: '1099-G', name: '1099-G (government payments)' },
  { id: '1099-NEC', name: '1099-NEC (contract work)' },
  { id: '1099-MISC', name: '1099-MISC' },
  { id: '1099-SA', name: '1099-SA (HSA withdrawals)' },
  { id: '5498-SA', name: '5498-SA (HSA contributions)' },
  { id: '1098-E', name: '1098-E (student loan interest)' },
  { id: '1098-T', name: '1098-T (tuition)' },
  { id: '1095', name: '1095 (health coverage)' },
  { id: 'other', name: 'Other' },
];
export const FORM_NAME = Object.fromEntries(TAX_FORMS.map((f) => [f.id, f.name]));
export const PAY_FREQUENCIES = [
  { id: 'weekly', name: 'Weekly' },
  { id: 'biweekly', name: 'Every two weeks' },
  { id: 'semimonthly', name: 'Twice a month' },
  { id: 'monthly', name: 'Monthly' },
  { id: 'unknown', name: 'Not sure' },
];
const STEP_DAYS = { weekly: 7, biweekly: 14 };
const STATUS_NAME = Object.fromEntries(FILING_STATUSES.map((s) => [s.id, s.name]));

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const num = (v) => Number(v) || 0;
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const sumOf = (docs, key) => roundCents(sum(docs.map((d) => num(d[key]))));

export const taxProfile = (data) => ({ filingStatus: 'single', stateTax: null, dependents: [], ...data.taxes?.profile });
export const documentsFor = (data, year) => (data.taxes?.documents || []).filter((d) => Number(d.year) === Number(year));
export const yearInputs = (data, year) => data.taxes?.years?.[year] || {};

// Each dependent's age at the end of `year` and what that makes them: a child for the child tax credit (under 17),
// a qualifying child (under 19, or under 24 while a full-time student through `studentThrough`), under 13 (dependent
// care). Dependents not born yet are left out.
export function dependentsIn(profile, year) {
  return (profile.dependents || [])
    .filter((d) => Number(d.birthYear) > 0 && year >= Number(d.birthYear))
    .map((d) => {
      const age = year - Number(d.birthYear);
      const studentThrough = Math.min(num(d.studentThrough), 23);
      return { ...d, age, under17: age < 17, under13: age < 13, qualifying: age <= 18 || age <= studentThrough };
    });
}

// Federal income tax on `taxable` income, `preferential` of it (qualified dividends, long-term gains) at the capital
// gains rates stacked on top of the ordinary income (the IRS's Qualified Dividends and Capital Gain Tax Worksheet)
export function incomeTax(taxable, preferential, rules) {
  const pref = Math.min(Math.max(preferential, 0), Math.max(taxable, 0));
  const ordinary = Math.max(taxable, 0) - pref;
  let tax = 0;
  let low = 0;
  for (const [i, top] of [...rules.brackets, Infinity].entries()) {
    if (ordinary <= low) break;
    tax += (Math.min(ordinary, top) - low) * FEDERAL_RATES[i];
    low = top;
  }
  const [zeroTop, fifteenTop] = rules.capitalGains;
  const atZero = Math.max(0, Math.min(taxable, zeroTop) - ordinary);
  const atFifteen = Math.max(0, Math.min(taxable, fifteenTop) - Math.max(ordinary, zeroTop));
  const atTwenty = Math.max(0, pref - atZero - atFifteen);
  return roundCents(tax + atFifteen * 0.15 + atTwenty * 0.2);
}

// The ordinary rate on one more dollar of income
export const marginalRate = (ordinaryTaxable, rules) => FEDERAL_RATES[rules.brackets.findIndex((top) => ordinaryTaxable < top)] ?? FEDERAL_RATES.at(-1);

// Paydays after a pay stub's date through the end of `year`: from the employer's schedule seen in deposits when it
// matches the stub's frequency (weekends and holidays move paydays), else stepped by the stub's frequency. null when
// the frequency isn't known either way.
export function paychecksAfter(stub, year, transactions, today) {
  const end = `${year}-12-31`;
  if (!ISO.test(stub.payDate || '') || stub.payDate >= end) return 0;
  const freq = PAY_FREQUENCIES.some((f) => f.id === stub.payFrequency && f.id !== 'unknown') ? stub.payFrequency : null;
  const schedule = detectPaySchedule(transactions, today);
  if (schedule && (!freq || freq === schedule.kind)) {
    let count = 0;
    for (let m = stub.payDate.slice(0, 7); m <= `${year}-12`; m = addMonthsTo(m)) {
      count += scheduledPaydays(schedule, m).filter((p) => p.date > stub.payDate && p.date <= end).length;
    }
    return count;
  }
  if (!freq) return null;
  if (STEP_DAYS[freq]) return Math.floor(daysBetween(stub.payDate, end) / STEP_DAYS[freq]);
  const day = Number(stub.payDate.slice(8, 10));
  const month = Number(stub.payDate.slice(5, 7));
  if (freq === 'monthly') return 12 - month;
  return (12 - month) * 2 + (day <= 15 ? 1 : 0); // twice a month: the 15th and the last day
}
const addMonthsTo = (m) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

// How many of those paydays are still to come after `today`: what a W-4 change can be spread over
function paychecksToCome(stub, year, transactions, today) {
  const all = paychecksAfter(stub, year, transactions, today);
  if (!all || today <= stub.payDate) return all;
  const schedule = detectPaySchedule(transactions, today);
  if (schedule && (stub.payFrequency === schedule.kind || !PAY_FREQUENCIES.some((f) => f.id === stub.payFrequency && f.id !== 'unknown'))) {
    return paychecksAfter({ ...stub, payDate: today }, year, transactions, today);
  }
  const passed = stub.payFrequency === 'monthly'
    ? Number(today.slice(5, 7)) - Number(stub.payDate.slice(5, 7)) - (today.slice(8, 10) < stub.payDate.slice(8, 10) ? 1 : 0)
    : Math.floor(daysBetween(stub.payDate, today) / (STEP_DAYS[stub.payFrequency] || 365.25 / 24));
  return Math.max(0, all - passed);
}

// Wages and withholding for the year: from W-2s once any is in (final); else from the latest pay stub of each
// employer, its year-to-date figures plus this paycheck's for each payday left; else as entered for the year
export function wagesFor(data, year, today) {
  const docs = documentsFor(data, year);
  const w2s = docs.filter((d) => d.form === 'W-2');
  if (w2s.length) {
    return { from: 'w2', count: w2s.length, wages: sumOf(w2s, 'wages'), federalWithheld: sumOf(w2s, 'federalWithheld'), stateWithheld: sumOf(w2s, 'stateWithheld') };
  }
  const latest = new Map();
  for (const d of docs) {
    if (d.form !== 'paystub' || !ISO.test(d.payDate || '')) continue;
    const key = merchantKey(d.payer) || d.payer || '';
    if (!latest.has(key) || d.payDate > latest.get(key).payDate) latest.set(key, d);
  }
  if (latest.size) {
    const stubs = [...latest.values()].map((s) => ({ stub: s, left: paychecksAfter(s, year, data.transactions || [], today), toCome: paychecksToCome(s, year, data.transactions || [], today) }));
    const ahead = (key, period) => roundCents(sum(stubs.map(({ stub, left }) => num(stub[key]) + (left || 0) * num(stub[period]))));
    return {
      from: 'paystub',
      payDate: stubs.map((s) => s.stub.payDate).sort().at(-1),
      paychecksLeft: stubs.some((s) => s.left === null) ? null : Math.max(...stubs.map((s) => s.left)), // since the stub: what's projected
      paychecksToCome: stubs.some((s) => s.toCome === null) ? null : Math.max(...stubs.map((s) => s.toCome)), // from today
      wages: ahead('wages', 'periodWages'),
      federalWithheld: ahead('federalWithheld', 'periodFederalWithheld'),
      stateWithheld: ahead('stateWithheld', 'periodStateWithheld'),
    };
  }
  const inputs = yearInputs(data, year);
  if (num(inputs.wages) > 0) {
    return { from: 'manual', wages: num(inputs.wages), federalWithheld: num(inputs.federalWithheld), stateWithheld: num(inputs.stateWithheld) };
  }
  return { from: null, wages: 0, federalWithheld: 0, stateWithheld: 0 };
}

// A year's interest from its deposits so far. Interest posts once a month, so it goes by full months, not days: their
// average; before there's one with interest, last year's average month, else what this month paid.
function projectedInterest(all, deposits, today) {
  const month = Number(today.slice(5, 7));
  const soFar = sum(deposits.map((t) => t.amount));
  const inFullMonths = sum(deposits.filter((t) => t.date.slice(0, 7) < today.slice(0, 7)).map((t) => t.amount));
  if (inFullMonths > 0) return Math.max(soFar, (inFullMonths / (month - 1)) * 12);
  const lastYear = all.filter((t) => t.date.startsWith(`${Number(today.slice(0, 4)) - 1}-`));
  if (month === 1 && lastYear.length) {
    const first = Math.min(...lastYear.map((t) => Number(t.date.slice(5, 7))));
    return Math.max(soFar, (sum(lastYear.map((t) => t.amount)) / (13 - first)) * 12);
  }
  return (soFar / month) * 12;
}

// Interest, dividends and gains: from the 1099s once any is in; interest before that from the interest deposits in
// the year (for this year, projected to the end of it from the average month so far)
export function investmentIncomeFor(data, year, today) {
  const docs = documentsFor(data, year);
  const ints = docs.filter((d) => d.form === '1099-INT');
  const divs = docs.filter((d) => d.form === '1099-DIV');
  const sales = docs.filter((d) => d.form === '1099-B');
  let interest = sumOf(ints, 'interest');
  let interestFrom = ints.length ? 'forms' : null;
  if (!ints.length) {
    const all = (data.transactions || []).filter((t) => isIncome(t) && t.category === 'interest' && t.date);
    const deposits = all.filter((t) => t.date.startsWith(`${year}-`));
    const projecting = today.startsWith(`${year}-`) && today < `${year}-12-31`;
    interest = roundCents(projecting ? projectedInterest(all, deposits, today) : sum(deposits.map((t) => t.amount)));
    interestFrom = interest > 0 ? (projecting ? 'deposits, projected' : 'deposits') : null;
  }
  return {
    interest,
    interestFrom,
    treasuryInterest: sumOf(ints, 'treasuryInterest'),
    ordinaryDividends: sumOf(divs, 'ordinaryDividends'),
    qualifiedDividends: sumOf(divs, 'qualifiedDividends'),
    longTermGains: roundCents(sumOf(divs, 'capitalGainDistributions') + sumOf(sales, 'longTermGain')),
    shortTermGains: sumOf(sales, 'shortTermGain'),
    federalWithheld: roundCents(sumOf([...ints, ...divs, ...sales], 'federalWithheld')),
  };
}

// Mortgage interest paid in the year: from 1098s once any is in; else the statements' interest for payments dated in
// the year, plus (for this year) each active loan's latest interest for each month left after its latest payment that
// paid any (all 12 when that was last year)
export function mortgageInterestFor(data, year, today) {
  const docs = documentsFor(data, year).filter((d) => d.form === '1098');
  if (docs.length) return { amount: roundCents(sumOf(docs, 'mortgageInterest') + sumOf(docs, 'points')), from: 'forms', projected: 0 };
  const loans = data.mortgages?.loans || [];
  const allPayments = (data.mortgages?.payments || []).filter((p) => p.date);
  const payments = allPayments.filter((p) => p.date.startsWith(`${year}-`));
  const paid = sum(payments.map((p) => num(p.interest)));
  let projected = 0;
  if (today.startsWith(`${year}-`)) {
    for (const loan of loans.filter((l) => l.status === 'active')) {
      const latest = allPayments.filter((p) => p.loanId === loan.id && num(p.interest) > 0 && p.date <= `${year}-12-31`).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
      if (latest) projected += num(latest.interest) * (latest.date.startsWith(`${year}-`) ? 12 - Number(latest.date.slice(5, 7)) : 12);
    }
  }
  return { amount: roundCents(paid + projected), from: projected ? 'statements, projected' : payments.length ? 'statements' : null, projected: roundCents(projected) };
}

// Property tax paid in the year: from 1098s (paid through escrow), else as entered, else each property's last bill
// on the Property Tax page
export function propertyTaxFor(data, year) {
  const fromForms = sumOf(documentsFor(data, year).filter((d) => d.form === '1098'), 'propertyTax');
  if (fromForms > 0) return { amount: fromForms, from: 'forms' };
  const entered = yearInputs(data, year).propertyTax;
  if (entered !== undefined && entered !== '') return { amount: num(entered), from: 'entered' };
  const bills = (data.mortgages?.properties || []).map((p) => num(p.tax?.lastTax)).filter((n) => n > 0);
  if (bills.length) return { amount: roundCents(sum(bills)), from: 'Property Tax page' };
  return { amount: 0, from: null };
}

// The year's estimate: income, the deduction (itemized when it beats the standard one), federal tax with the child
// and other-dependent credits, state tax, and each against what's withheld and paid (balance: positive is a refund,
// negative is owed). `w4` is the change per paycheck that would end the year even, while pay stubs drive the estimate.
export function taxEstimate(data, year, today) {
  const profile = taxProfile(data);
  const status = profile.filingStatus;
  const inputs = yearInputs(data, year);
  const rules = taxRulesFor(year, status);
  const dependents = dependentsIn(profile, year);
  const wages = wagesFor(data, year, today);
  const inv = investmentIncomeFor(data, year, today);
  const docs = documentsFor(data, year);
  const otherForms = docs.filter((d) => !['W-2', 'paystub', '1099-INT', '1099-DIV', '1099-B', '1098'].includes(d.form));
  const otherIncome = roundCents(num(inputs.otherIncome) + sumOf(otherForms, 'otherIncome'));

  const lossLimit = status === 'mfs' ? -1500 : -3000;
  const netGains = inv.shortTermGains + inv.longTermGains;
  const gains = netGains >= 0 ? netGains : Math.max(netGains, lossLimit);
  const preferential = inv.qualifiedDividends + Math.max(0, Math.min(inv.longTermGains, netGains));
  const interest = roundCents(inv.interest + inv.treasuryInterest);
  const agi = roundCents(Math.max(0, wages.wages + interest + inv.ordinaryDividends + gains + otherIncome - num(inputs.adjustments)));

  const mortgage = mortgageInterestFor(data, year, today);
  const propertyTax = propertyTaxFor(data, year);
  const stateIncomeTax = roundCents(wages.stateWithheld + num(inputs.stateEstimated));
  const saltCap = Math.max(rules.saltFloor, rules.saltCap - 0.3 * Math.max(0, agi - rules.saltPhaseDownFrom));
  const saltTotal = roundCents(stateIncomeTax + propertyTax.amount);
  const salt = roundCents(Math.min(saltTotal, saltCap));
  // Gifts: over a share of income when itemizing, up to a limit on top of the standard deduction when not
  const charity = roundCents(Math.max(0, num(inputs.charity) - agi * rules.charityFloorRate));
  const charityNonItemizer = Math.min(num(inputs.charity), rules.charityNonItemizer);
  const itemizedTotal = roundCents(mortgage.amount + salt + charity + num(inputs.otherItemized));
  const unitemized = roundCents(rules.standard + charityNonItemizer);
  const itemizes = itemizedTotal > unitemized;
  const deduction = itemizes ? itemizedTotal : unitemized;
  const taxable = roundCents(Math.max(0, agi - deduction));
  const pref = Math.min(preferential, taxable);
  const tax = incomeTax(taxable, pref, rules);

  const children = dependents.filter((d) => d.under17).length;
  const others = dependents.filter((d) => !d.under17 && d.qualifying).length;
  const threshold = CHILD_CREDIT.phaseOutFrom[status];
  const reduction = agi > threshold ? Math.ceil((agi - threshold) / 1000) * CHILD_CREDIT.phaseOutPer1000 : 0;
  const credits = Math.max(0, children * CHILD_CREDIT.perChild + others * CHILD_CREDIT.otherDependent - reduction);
  const nonrefundable = Math.min(credits, tax);
  const refundable = Math.max(0, Math.min(credits - nonrefundable, children * CHILD_CREDIT.refundablePerChild, (wages.wages - CHILD_CREDIT.earnedFloor) * CHILD_CREDIT.earnedRate));
  const federalTotal = roundCents(tax - nonrefundable - refundable);
  const federalPaid = roundCents(wages.federalWithheld + inv.federalWithheld + sumOf(otherForms, 'federalWithheld') + num(inputs.federalEstimated));
  const ordinaryTaxable = taxable - pref;

  const estimate = {
    year,
    rulesYear: rules.year,
    rulesEstimated: rules.estimated,
    status,
    dependents,
    wages,
    income: { wages: wages.wages, interest, interestFrom: inv.interestFrom, treasuryInterest: inv.treasuryInterest, ordinaryDividends: inv.ordinaryDividends, qualifiedDividends: inv.qualifiedDividends, gains: roundCents(gains), other: otherIncome, adjustments: num(inputs.adjustments) },
    agi,
    deduction: {
      standard: rules.standard,
      charityNonItemizer: itemizes ? 0 : charityNonItemizer, // on top of the standard deduction
      itemized: { mortgageInterest: mortgage.amount, mortgageFrom: mortgage.from, mortgageProjected: mortgage.projected, propertyTax: propertyTax.amount, propertyTaxFrom: propertyTax.from, stateIncomeTax, saltTotal, saltCap: roundCents(saltCap), salt, charity, other: num(inputs.otherItemized), total: itemizedTotal },
      itemizes,
      amount: deduction,
      savedByItemizing: itemizes ? roundCents(itemizedTotal - unitemized) : 0,
    },
    taxable,
    federal: {
      tax,
      credits: roundCents(nonrefundable + refundable),
      children,
      otherDependents: others,
      creditReduction: reduction,
      total: federalTotal,
      paid: federalPaid,
      balance: roundCents(federalPaid - federalTotal),
      marginalRate: marginalRate(ordinaryTaxable, rules),
      effectiveRate: agi > 0 ? Math.max(0, federalTotal) / agi : 0,
    },
  };
  estimate.state = stateEstimate(profile.stateTax, estimate, { inputs, treasuryInterest: inv.treasuryInterest, stateWithheld: wages.stateWithheld });
  const left = wages.from === 'paystub' && today.startsWith(`${year}-`) ? wages.paychecksToCome : null;
  estimate.w4 = left > 0 ? {
    paychecksLeft: left,
    federal: Math.round(-estimate.federal.balance / left),
    state: estimate.state ? Math.round(-estimate.state.balance / left) : null,
  } : null;
  estimate.missing = missingFor(data, estimate);
  return estimate;
}

// State tax for a state with a flat income tax, as the household set it (profile.stateTax: name, rate in percent,
// addsBackStateTax, subtractsTreasuryInterest): federal taxable income, plus the state income tax deducted federally
// (when the state adds it back: up to what itemizing saved; property tax counted first when the SALT cap cuts the
// deduction), minus U.S. Treasury interest (when the state subtracts it), at the rate (one set for the year wins).
// null until a rate is set.
function stateEstimate(stateTax, est, { inputs, treasuryInterest, stateWithheld }) {
  const set = num(inputs.stateRate) > 0;
  const percent = set ? num(inputs.stateRate) : num(stateTax?.rate);
  if (!(percent > 0)) return null;
  const rate = Math.round(percent * 10000) / 1000000; // 4.4% as 0.044, without float noise
  const it = est.deduction.itemized;
  const deducted = est.deduction.itemizes ? (it.saltTotal <= it.saltCap ? it.stateIncomeTax : Math.max(0, it.salt - it.propertyTax)) : 0;
  const addback = stateTax?.addsBackStateTax && est.deduction.itemizes ? roundCents(Math.min(deducted, est.deduction.savedByItemizing)) : 0;
  const subtraction = stateTax?.subtractsTreasuryInterest ? treasuryInterest : 0;
  const taxable = roundCents(Math.max(0, est.taxable + addback - subtraction));
  const tax = roundCents(taxable * rate);
  const paid = roundCents(stateWithheld + num(inputs.stateEstimated));
  return { name: stateTax?.name?.trim() || 'State', rate, rateSet: set, addback, subtraction, taxable, tax, paid, balance: roundCents(paid - tax) };
}

// What would make the estimate better, in the order worth doing
function missingFor(data, est) {
  const out = [];
  if (!data.taxes?.profile) out.push('Set your filing status, state and dependents (Your Tax Situation).');
  if (!est.wages.from) out.push('Add a recent pay stub (or the W-2, once it comes) for wages and withholding.');
  if (!est.state && est.wages.stateWithheld > 0) out.push("State tax is withheld: set your state's rate (Your Tax Situation) to estimate it.");
  if (est.wages.from === 'paystub' && est.wages.paychecksLeft === null) out.push("Set how often you're paid on the pay stub, so the rest of the year can be projected.");
  if ((data.mortgages?.properties || []).length && !est.deduction.itemized.propertyTaxFrom) out.push('Enter the property tax you paid this year.');
  return out;
}

const DEPENDENT_CARE_LATEST = DEPENDENT_CARE_FSA[Math.max(...Object.keys(DEPENDENT_CARE_FSA).map(Number))];

// What a dependent care FSA would save in a year with a child under 13: the limit times the federal and state rates
// plus Social Security and Medicare, which pre-tax pay also skips. null without a child that young, or before any
// wages are known.
export function dependentCareSavings(est) {
  if (!est.wages.from || !est.dependents.some((d) => d.under13)) return null; // the rates need the wages
  const limit = (DEPENDENT_CARE_FSA[est.year] ?? DEPENDENT_CARE_LATEST) / (est.status === 'mfs' ? 2 : 1);
  const rate = est.federal.marginalRate + (est.state?.rate || 0) + FICA_RATE;
  return { limit, rate, savings: Math.round(limit * rate) };
}

// Accounts and loans

function accountName(data, source) {
  const account = (data.netWorth?.accounts || []).find((a) => a.linkedBankProfile === source);
  return account?.name || data.bankProfiles?.[source]?.name || BUILTIN_BANK_PROFILES[source]?.name || 'A bank account';
}
// Words that many issuers' and accounts' names share, so they don't tell one from another
const GENERIC_WORDS = new Set(['the', 'of', 'bank', 'banking', 'checking', 'savings', 'saving', 'credit', 'union', 'card', 'account', 'high', 'yield',
  'money', 'market', 'national', 'association', 'federal', 'financial', 'services', 'mortgage', 'inc', 'llc', 'na', 'co', 'corp', 'company']);
const nameWords = (s) => (s || '').toLowerCase().replace(/\./g, '').split(/[^a-z0-9]+/).filter((w) => w && !/\d/.test(w));
const issuerWords = (s) => {
  const words = nameWords(s);
  const own = words.filter((w) => !GENERIC_WORDS.has(w));
  return own.length ? own : words;
};
// Whether a form's payer is the expected issuer: one name has the other's first distinctive word, whole or as the start
// of a longer one ("Demo" and "Demobank"). Names of generic words only have to match in full.
const sameIssuer = (a, b) => {
  const [x, y] = [issuerWords(a), issuerWords(b)];
  if (!x.length || !y.length) return false;
  if (GENERIC_WORDS.has(x[0]) || GENERIC_WORDS.has(y[0])) return nameWords(a).join(' ') === nameWords(b).join(' ');
  const has = (words, word) => words.some((w) => w === word || (word.length >= 4 && w.startsWith(word)));
  return has(x, y[0]) || has(y, x[0]);
};

// A second payer of Salary deposits counts as an employer with at least this many paydays in the year (a real second
// job), so a few deposits marked Salary from somewhere else (a bonus, money moved from another bank) don't
const SECOND_EMPLOYER_PAYDAYS = 6;

// The forms to expect for the year, each with whether one has been added: a W-2 from the employer (the payer of Salary
// deposits on the most days, at least two) and any other with SECOND_EMPLOYER_PAYDAYS, the payers' descriptions merged
// when they share a name (a bank's two ways of describing one employer); a 1099-INT for each account that paid at least
// $10 of interest; and a 1098 from each servicer that received mortgage interest (a loan transferred during the year
// gets one from each)
export function expectedForms(data, year) {
  const inYear = (data.transactions || []).filter((t) => t.date?.startsWith(`${year}-`) && isIncome(t));
  const items = [];
  const employers = [];
  for (const t of inYear.filter((t) => t.category === 'salary')) {
    const name = t.merchantName || t.name;
    if (!merchantKey(name)) continue;
    let e = employers.find((x) => sameIssuer(x.name, name));
    if (!e) employers.push((e = { name, days: new Set() }));
    if (name.length < e.name.length) e.name = name; // the shortest description is usually the plainest
    e.days.add(t.date);
  }
  employers.sort((a, b) => b.days.size - a.days.size);
  employers
    .filter((e, i) => e.days.size >= (i === 0 ? 2 : SECOND_EMPLOYER_PAYDAYS))
    .forEach((e) => items.push({ form: 'W-2', issuer: e.name, detail: `${e.days.size} paychecks deposited` }));

  const interest = new Map();
  for (const t of inYear.filter((t) => t.category === 'interest')) interest.set(t.importedFrom, (interest.get(t.importedFrom) || 0) + t.amount);
  for (const [source, amount] of interest) if (amount >= 10) items.push({ form: '1099-INT', issuer: accountName(data, source), amount: roundCents(amount) });

  for (const loan of data.mortgages?.loans || []) {
    const byServicer = new Map();
    for (const p of (data.mortgages?.payments || []).filter((p) => p.loanId === loan.id && p.date?.startsWith(`${year}-`))) {
      const servicer = servicerOn(loan, p.date)?.servicer || loan.servicer || loan.lender || 'Mortgage servicer';
      byServicer.set(servicer, (byServicer.get(servicer) || 0) + num(p.interest));
    }
    for (const [servicer, amount] of byServicer) if (amount > 0) items.push({ form: '1098', issuer: servicer, amount: roundCents(amount), detail: loan.label || 'Mortgage' });
  }

  const docs = documentsFor(data, year);
  return items.map((it) => ({ ...it, received: docs.some((d) => d.form === it.form && sameIssuer(d.payer, it.issuer)) }));
}

// When the household's taxes change, from `fromYear` on: each dependent turning 13 (dependent care ends) and 17 (the
// child tax credit becomes the credit for other dependents), and the first year they're no longer a qualifying child
// (head of household ends then, unless another dependent still qualifies)
export function taxTimeline(profile, fromYear, toYear = fromYear + 30) {
  const events = [];
  const deps = (profile.dependents || []).filter((d) => Number(d.birthYear) > 0);
  for (const d of deps) {
    const born = Number(d.birthYear);
    const who = d.label?.trim() || 'Your dependent';
    events.push({ year: born + 13, who, kind: 'care', text: `${who} turns 13: childcare no longer counts for a dependent care FSA or credit.` });
    events.push({ year: born + 17, who, kind: 'credit', text: `${who} turns 17: the $${CHILD_CREDIT.perChild.toLocaleString('en-US')} child tax credit becomes the $${CHILD_CREDIT.otherDependent} credit for other dependents. Update your W-4 (Step 3).` });
    const lastAge = Math.max(18, Math.min(num(d.studentThrough), 23));
    const year = born + lastAge + 1;
    const othersQualify = deps.some((o) => o !== d && dependentsIn({ dependents: [o] }, year).some((x) => x.qualifying));
    const hoh = profile.filingStatus === 'hoh' && !othersQualify;
    events.push({
      year, who, kind: hoh ? 'status' : 'dependent',
      text: hoh
        ? `${who} is no longer a qualifying child: head of household ends (filing single has a smaller standard deduction and narrower brackets), and so does the $${CHILD_CREDIT.otherDependent} credit. Update your W-4.`
        : `${who} is no longer a qualifying child: the $${CHILD_CREDIT.otherDependent} credit for other dependents ends.`,
    });
  }
  return events.filter((e) => e.year >= fromYear && e.year <= toYear).sort((a, b) => a.year - b.year || a.who.localeCompare(b.who));
}

// What Claude explains the estimate from: whole dollars, ages instead of names, form types instead of issuers
export function taxFacts(est, { forms = [], timeline = [], dependentCare = null } = {}) {
  const r = (n) => (n === null || n === undefined ? null : Math.round(n));
  return {
    year: est.year,
    taxFiguresFrom: est.rulesEstimated ? `${est.rulesYear} (the ${est.year} figures aren't in the app yet)` : est.rulesYear,
    filingStatus: STATUS_NAME[est.status] || est.status,
    dependents: est.dependents.map((d) => ({ ageAtYearEnd: d.age, childTaxCredit: d.under17, qualifyingChild: d.qualifying, under13: d.under13 })),
    wagesFrom: { w2: 'W-2s (final)', paystub: `the latest pay stub (dated ${est.wages.payDate}), projected over ${est.wages.paychecksLeft ?? 'an unknown number of'} more paychecks`, manual: 'amounts entered by hand' }[est.wages.from] || 'nothing yet',
    income: Object.fromEntries(Object.entries(est.income).map(([k, v]) => [k, typeof v === 'number' ? r(v) : v])),
    agi: r(est.agi),
    deduction: {
      used: est.deduction.itemizes ? 'itemized' : 'standard',
      standard: r(est.deduction.standard),
      itemized: { mortgageInterest: r(est.deduction.itemized.mortgageInterest), mortgageInterestFrom: est.deduction.itemized.mortgageFrom, propertyTax: r(est.deduction.itemized.propertyTax), stateIncomeTax: r(est.deduction.itemized.stateIncomeTax), saltAllowed: r(est.deduction.itemized.salt), charity: r(est.deduction.itemized.charity), total: r(est.deduction.itemized.total) },
    },
    taxableIncome: r(est.taxable),
    federal: { taxBeforeCredits: r(est.federal.tax), credits: r(est.federal.credits), total: r(est.federal.total), withheldAndPaid: r(est.federal.paid), refundIfPositive: r(est.federal.balance), marginalRate: est.federal.marginalRate, effectiveRate: Math.round(est.federal.effectiveRate * 1000) / 1000 },
    state: est.state ? { name: est.state.name, rate: est.state.rate, addback: r(est.state.addback), tax: r(est.state.tax), withheldAndPaid: r(est.state.paid), refundIfPositive: r(est.state.balance) } : null,
    w4: est.w4 ? { paychecksLeft: est.w4.paychecksLeft, changeFederalPerPaycheck: est.w4.federal, changeStatePerPaycheck: est.w4.state } : null,
    missing: est.missing,
    formsExpected: forms.map((f) => ({ form: f.form, received: f.received })),
    comingChanges: timeline.slice(0, 6).map((e) => ({ year: e.year, change: e.text.replace(e.who, 'A dependent') })),
    dependentCareFsa: dependentCare,
    notIncluded: 'Self-employment tax, the alternative minimum tax, the 3.8% investment income tax, the additional Medicare tax, education and energy credits, the 2025-2028 deductions for tips, overtime, car loan interest and seniors, and state credits.',
  };
}

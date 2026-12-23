// Net worth projection (Net Worth page): today's balances carried forward month by month with what's
// saved, paycheck contributions, the mortgage paydown and growth. Pure: the page passes today's balances.
import { isIncome, isSpending } from './transactions';
import { keywordRegex } from './categorizer';
import { addMonths, formatShortMonth } from './dates';
import { formatCurrency } from '../constants/categories';
import { paycheckContributions } from './netWorth';
import { averageExtraPrincipal } from './mortgageCalculations';

// Rates are % a year. `raise` grows take-home pay and paycheck contributions; `inflation` grows spending
// (and escrow) and gives the today's-dollars view. `withdrawalTax` is the share of a withdrawal from an
// investment account (a 401(k)) that goes to tax.
export const PROJECTION_DEFAULTS = { years: 20, investReturn: 6.5, cashReturn: 3, homeGrowth: 3, raise: 3, inflation: 2.5, withdrawalTax: 15 };
const RATE_KEYS = Object.keys(PROJECTION_DEFAULTS);
// The range drawn around the expected line: investment returns this many points lower and higher, home
// growth half as many
export const RANGE_POINTS = 2;
export const MAX_YEARS = 70;

// Saved settings (data.netWorth.projection) over the defaults; anything missing or not a number falls back
export function resolveProjectionSettings(saved = {}) {
  const out = { ...PROJECTION_DEFAULTS };
  for (const key of RATE_KEYS) if (Number.isFinite(saved[key])) out[key] = saved[key];
  out.years = Math.min(MAX_YEARS, Math.max(1, Math.round(out.years)));
  out.withdrawalTax = Math.min(90, Math.max(0, out.withdrawalTax));
  return out;
}

const textOf = (tx) => `${tx.name} ${tx.merchantName || ''}`;

// The loans as cashFlowBaseline takes them: each with its scheduled payment (P&I plus the escrow of its latest
// statement), for the months a loan without payment keywords is assumed paid
export function baselineLoans(mortgages) {
  const escrowOf = (loan) => {
    const latest = mortgages.payments
      .filter((p) => p.loanId === loan.id)
      .sort((a, b) => (b.forMonth || '').localeCompare(a.forMonth || ''))[0];
    return latest?.escrow || 0;
  };
  return mortgages.loans.map((l) => ({ ...l, scheduled: (l.monthlyPI || 0) + escrowOf(l) }));
}

// Average month of the `count` (12) full months before `month` ('YYYY-MM'): money in (income) and spending, with
// mortgage payments taken out of spending, since the projection pays the loans itself. Mortgage payments are
// the ones matching a loan's payment keywords; for an active loan without keywords its scheduled payment
// (P&I plus escrow) is taken out for each month since it started (`estimatedMortgage`). Months without any
// transactions are left out of the average, so a few months of data give their own average.
// loans: [{ paymentKeywords, status, startDate, scheduled }]
export function cashFlowBaseline(transactions, loans, month, count = 12) {
  const from = addMonths(month, -count);
  const to = addMonths(month, -1);
  const patterns = loans.flatMap((l) => (l.paymentKeywords || []).filter((k) => k.trim()).map(keywordRegex));
  const isMortgage = (tx) => patterns.some((re) => re.test(textOf(tx)));
  const months = new Set();
  let income = 0;
  let spending = 0;
  let mortgage = 0;
  for (const tx of transactions) {
    const m = tx.date?.slice(0, 7);
    if (!m || m < from || m > to) continue;
    months.add(m);
    if (isIncome(tx)) income += tx.amount;
    else if (isSpending(tx)) {
      if (isMortgage(tx)) mortgage += tx.amount;
      else spending += tx.amount;
    }
  }
  const unmatched = loans.filter((l) => l.status === 'active' && !(l.paymentKeywords || []).some((k) => k.trim()));
  for (const loan of unmatched) {
    const since = (loan.startDate || from).slice(0, 7);
    const paid = [...months].filter((m) => m >= since).length * (loan.scheduled || 0);
    mortgage += paid;
    spending -= paid;
  }
  const n = months.size || 1;
  return {
    takeHome: income / n,
    spending: Math.max(0, spending) / n,
    mortgage: mortgage / n,
    months: months.size,
    monthList: [...months].sort(),
    estimatedMortgage: unmatched.length > 0,
  };
}

// A change that began during the months the baseline averages is partly in that average already: only the share of
// those months before it began is still to come (all of it for a change after them, none for an old one).
// `derived` says which figures come from the baseline; one the user typed is taken as it is.
export function withoutCountedChanges(changes, monthList, derived) {
  const fromBaseline = { takeHome: derived.takeHome, payRaise: derived.takeHome, income: derived.takeHome, spending: derived.spending };
  return changes.map((c) => {
    if (!fromBaseline[c.kind] || !monthList.length) return c;
    const share = monthList.filter((m) => m < c.month).length / monthList.length;
    return share === 1 ? c : { ...c, amount: c.amount * share };
  });
}

// Paycheck contributions (see paycheckContributions) as a monthly amount: the account's amount times its
// paydays in the same 12 months, per month that had transactions
export function monthlyPaycheckContribution(account, transactions, month, monthsCovered) {
  const from = addMonths(month, -12);
  const to = addMonths(month, -1);
  const paydays = paycheckContributions(account, transactions).filter((c) => c.date.slice(0, 7) >= from && c.date.slice(0, 7) <= to);
  return monthsCovered ? (paydays.length * (Number(account.paycheckContribution) || 0)) / monthsCovered : 0;
}

// Each active loan as the projection pays it: today's balance (`balances` maps loan id → balance, the Net
// Worth page's figure), rate, monthly P&I, escrow from the latest payment, and the extra principal of the
// latest 6 statements on average
export function projectionLoans(loans, payments, balances) {
  return loans.filter((l) => l.status === 'active').map((loan) => {
    const own = payments.filter((p) => p.loanId === loan.id);
    const latest = [...own].sort((a, b) => (b.forMonth || '').localeCompare(a.forMonth || ''))[0];
    return {
      id: loan.id,
      name: loan.label || loan.lender || 'Mortgage',
      balance: balances[loan.id] ?? loan.loanAmount ?? 0,
      rate: loan.interestRate || 0,
      payment: loan.monthlyPI || 0,
      escrow: latest?.escrow || 0,
      extra: averageExtraPrincipal(own),
    };
  });
}

const growth = (pct) => (1 + pct / 100) ** (1 / 12);

// Future changes (netWorth.projection.changes): from `month` on, take-home or spending goes up (+) or down
// (-) by `amount` a month; or pay rises by `amount` percent (a promotion: paycheck contributions rise by all
// of it, take-home by RAISE_TAKE_HOME_SHARE of it); or `amount` comes in (+) or goes out (-) once that month;
// or paychecks stop (take-home and paycheck contributions); or other income of `amount` a month starts
// (after tax: Social Security, a pension), which paychecks stopping doesn't stop. Two act on one account (`accountId`):
// 'contribution' deposits `amount` into it every `every` months from `month`, `times` times (or for good),
// out of what's saved, plus a `match` (% of each deposit) from outside, like a state or employer match;
// 'spendAccount' spends its balance down evenly over `years` from `month`: that money leaves net worth.
// 'periodCost' is a cost of `amount` a year for `years` from `month` (college), paid each month first from
// the account `accountId` if given (a 529) and the rest from savings; it rises by `growth` % a year if given,
// else with inflation. 'payOff' pays the debt `debtId` (a debt account or a mortgage loan) from the account
// `accountId` in `month`: `amount` (today's dollars, not grown) if given, else all of it, as far as the account
// covers it; the money leaves both, so net worth doesn't change. Dollar amounts are in today's dollars and grow
// like what they change: take-home with raises, spending, one-time amounts and deposits with inflation.
export const CHANGE_KINDS = ['takeHome', 'payRaise', 'spending', 'oneTime', 'stopPaychecks', 'income', 'contribution', 'spendAccount', 'periodCost', 'payOff'];
export const DEPOSIT_EVERY = [1, 3, 6, 12];
// A raise is taxed at the top rate, above the average rate on all of pay, so take-home grows by less than
// the raise: about 85% of it for a typical salaried household (federal 22-24%, FICA, a state tax, a 401(k)
// percentage). Paycheck contributions that are a percentage of pay grow by all of it.
export const RAISE_TAKE_HOME_SHARE = 0.85;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const dollars = (n) => formatCurrency(Math.abs(n)).replace(/\.00$/, '');
const EVERY_TEXT = { 1: 'a month', 3: 'a quarter', 6: 'twice a year', 12: 'a year' };
// '4 years', '1 year', '1 month' (under a year, in whole months)
const spanText = (years) => {
  if (years >= 1) return `${years} year${years !== 1 ? 's' : ''}`;
  const months = Math.max(1, Math.round(years * 12));
  return `${months} month${months !== 1 ? 's' : ''}`;
};
const monthIndex = (month) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const isMonth = (m) => typeof m === 'string' && MONTH_RE.test(m);
const signed = (n) => `${n < 0 ? '\u2212' : '+'}${dollars(n)}`;

// What a change does, without when: 'Take-home −$500 a month', 'Pay +8%', 'One-time −$30,000', 'Paychecks stop',
// '529 +$500 a year, matched 100%, 3 times', '529 spent over 4 years'. `nameOf(accountId)` names accounts.
export function changeEffectText(c, nameOf = () => 'An account') {
  if (c.kind === 'contribution') {
    const times = c.times ? `, ${c.times} time${c.times !== 1 ? 's' : ''}` : '';
    return `${nameOf(c.accountId)} +${dollars(c.amount)} ${EVERY_TEXT[c.every]}${c.match ? `, matched ${c.match}%` : ''}${times}`;
  }
  if (c.kind === 'spendAccount') return `${nameOf(c.accountId)} spent over ${spanText(c.years)}`;
  if (c.kind === 'payOff') return `${nameOf(c.debtId)} paid ${c.amount ? dollars(c.amount) : 'off'} from ${nameOf(c.accountId)}`;
  if (c.kind === 'periodCost') {
    const from = c.accountId ? `, paid first from ${nameOf(c.accountId)}` : '';
    const growth = Number.isFinite(c.growth) ? `, rising ${c.growth}% a year` : '';
    return `Cost ${dollars(c.amount)} a year for ${c.years} year${c.years !== 1 ? 's' : ''}${from}${growth}`;
  }
  if (c.kind === 'stopPaychecks') return 'Paychecks stop';
  if (c.kind === 'income') return `Income ${signed(c.amount)} a month`;
  if (c.kind === 'oneTime') return `One-time ${signed(c.amount)}`;
  if (c.kind === 'payRaise') return `Pay ${c.amount < 0 ? '\u2212' : '+'}${Math.abs(c.amount)}%`;
  return `${c.kind === 'takeHome' ? 'Take-home' : 'Spending'} ${signed(c.amount)} a month`;
}

// 'Take-home −$500 a month from Jun 2040', 'One-time −$30,000 in Mar 2031', 'Paychecks stop from Jan 2055'
export function describeChange(c, nameOf) {
  return `${changeEffectText(c, nameOf)} ${c.kind === 'oneTime' || c.kind === 'payOff' ? 'in' : 'from'} ${formatShortMonth(c.month)}`;
}

// Why a change does nothing in the projection, or less than it says, for the list to show; null when it does all of it.
// `start` is projectNetWorth's (its month, accounts and loans), `counted` the change after withoutCountedChanges.
export function changeNote(c, counted, { month, accounts, loans }) {
  const account = accounts.find((a) => a.id === c.accountId);
  const over = (months) => monthIndex(c.month) + months <= monthIndex(month) + 1; // nothing left after this month
  const past = `no effect: the projection starts after ${formatShortMonth(month)}`;
  if (c.kind === 'oneTime') return over(1) ? past : null;
  if (counted?.amount === 0 && c.amount) return 'no effect: already in your average months';
  if (counted && c.amount && counted.amount !== c.amount) return 'partly in your average months already, so only the rest is added';
  if (c.kind === 'periodCost') {
    if (over(Math.round(c.years * 12))) return past;
    return c.accountId && !account ? 'paid from savings: its account was removed' : null;
  }
  if (!['contribution', 'spendAccount', 'payOff'].includes(c.kind)) return null;
  if (!account) return 'no effect: its account was removed';
  if (c.kind === 'contribution') {
    if (account.kind === 'home') return "no effect: a property can't take deposits";
    if (account.kind === 'flat') return 'no effect: the account is held as it is';
    if (c.times && over((c.times - 1) * c.every + 1)) return past;
  }
  if (c.kind === 'payOff') {
    if (over(1)) return past;
    if (account.kind === 'home') return "no effect: a property can't pay a debt";
    if (![...accounts.filter((a) => a.kind === 'debt'), ...loans].some((d) => d.id === c.debtId)) return "no effect: the debt isn't owed any more";
  }
  return null;
}

// The saved changes that are well formed; `enabled: false` ones are kept (the list shows them) but marked
const wellFormed = {
  takeHome: (c) => Number.isFinite(c.amount),
  payRaise: (c) => Number.isFinite(c.amount),
  spending: (c) => Number.isFinite(c.amount),
  oneTime: (c) => Number.isFinite(c.amount),
  stopPaychecks: () => true,
  income: (c) => Number.isFinite(c.amount),
  contribution: (c) => typeof c.accountId === 'string' && c.amount > 0 && DEPOSIT_EVERY.includes(c.every)
    && (c.times === undefined || (Number.isInteger(c.times) && c.times > 0)) && (c.match === undefined || c.match >= 0),
  spendAccount: (c) => typeof c.accountId === 'string' && Number.isFinite(c.years) && c.years > 0,
  payOff: (c) => typeof c.accountId === 'string' && typeof c.debtId === 'string' && (c.amount === undefined || c.amount > 0),
  periodCost: (c) => c.amount > 0 && Number.isFinite(c.years) && c.years > 0
    && (c.accountId === undefined || typeof c.accountId === 'string') && (c.growth === undefined || Number.isFinite(c.growth)),
};
export function resolveChanges(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((c) => c && typeof c.id === 'string' && isMonth(c.month) && Object.hasOwn(wellFormed, c.kind) && wellFormed[c.kind](c))
    .sort((a, b) => a.month.localeCompare(b.month));
}

// start: {
//   month: 'YYYY-MM' (today),
//   accounts: [{ id, kind, balance, monthly }]: kind 'invest' | 'cash' | 'home' (grow at their rate; invest
//     and cash also get `monthly` contributions, rising with raises), 'flat' (an asset held as it is) or
//     'debt' (owed, held as it is);
//   loans: [{ id, balance, rate, payment, escrow, extra }],
//   takeHome, spending (a month, today), cashCushion (today's dollars),
//   changes: future changes (see resolveChanges); ones with `enabled: false` are left out
// }
// Each month, take-home pay minus spending, escrow and loan payments is saved: into cash until cash
// accounts and savings reach the cushion (rising with inflation), then invested. A shortfall comes out of
// savings kept as cash, bank accounts, invested savings, then investment accounts (taxed); see below. A
// loan's payment goes to savings once it's paid off. Returns { points: one per month from 0 (today) with
// netWorth, invested, cash, home, other, owed, byAccount (account id → balance), byLoan (loan id → balance),
// savedCash and savedInvested (what the projection has saved, kept as cash and invested); payoffs: loan id →
// 'YYYY-MM' }.
export function projectNetWorth(start, settings) {
  const { years, investReturn, cashReturn, homeGrowth, raise, inflation, withdrawalTax = 0 } = settings;
  const g = { invest: growth(investReturn), cash: growth(cashReturn), home: growth(homeGrowth) };
  const gPay = growth(raise);
  const gLiving = growth(inflation);
  const accounts = start.accounts.map((a) => ({ ...a }));
  const loans = start.loans.map((l) => ({ ...l }));
  const changes = (start.changes || []).filter((c) => c.enabled !== false);
  const payoffs = {};
  let saved = 0; // savings kept as cash
  let invested = 0; // savings invested
  let pay = 1;
  let living = 1;

  const sum = (kind) => accounts.reduce((s, a) => s + (a.kind === kind ? a.balance : 0), 0);
  const point = (m) => {
    const totals = {
      month: addMonths(start.month, m),
      invested: sum('invest') + invested,
      cash: sum('cash') + saved,
      home: sum('home'),
      other: sum('flat'),
      owed: sum('debt') + loans.reduce((s, l) => s + l.balance, 0),
    };
    return {
      ...totals,
      netWorth: totals.invested + totals.cash + totals.home + totals.other - totals.owed,
      byAccount: Object.fromEntries(accounts.map((a) => [a.id, a.balance])),
      byLoan: Object.fromEntries(loans.map((l) => [l.id, l.balance])),
      savedCash: saved,
      savedInvested: invested,
    };
  };

  const points = [point(0)];
  for (let m = 1; m <= years * 12; m++) {
    pay *= gPay;
    living *= gLiving;
    const month = addMonths(start.month, m);
    const active = changes.filter((c) => c.month <= month);
    const paid = !active.some((c) => c.kind === 'stopPaychecks');
    const monthlyChange = (kind) => active.reduce((s, c) => s + (c.kind === kind ? c.amount : 0), 0);
    const raises = active.filter((c) => c.kind === 'payRaise');
    const grossRaise = raises.reduce((f, c) => f * (1 + c.amount / 100), 1);
    const takeHomeRaise = raises.reduce((f, c) => f * (1 + (c.amount / 100) * RAISE_TAKE_HOME_SHARE), 1);
    for (const a of accounts) {
      if (!g[a.kind]) continue;
      a.balance = a.balance * g[a.kind] + (a.kind === 'home' || !paid ? 0 : (a.monthly || 0) * pay * grossRaise);
    }
    saved *= g.cash;
    invested *= g.invest;

    const takeHome = paid ? Math.max(0, start.takeHome * takeHomeRaise + monthlyChange('takeHome')) * pay : 0;
    const spending = Math.max(0, start.spending + monthlyChange('spending')) * living;
    const once = changes.reduce((s, c) => s + (c.kind === 'oneTime' && c.month === month ? c.amount : 0), 0) * living;
    let surplus = takeHome - spending + once + monthlyChange('income') * living;

    // Deposits into an account come out of what's saved (a match comes from outside); an account held as
    // it is gets none, so the money stays in savings
    for (const c of changes) {
      if (c.kind !== 'contribution') continue;
      const account = accounts.find((a) => a.id === c.accountId && g[a.kind] && a.kind !== 'home');
      const k = monthIndex(month) - monthIndex(c.month);
      if (!account || k < 0 || k % c.every !== 0 || (c.times && k / c.every >= c.times)) continue;
      const deposit = c.amount * living;
      account.balance += deposit * (1 + (c.match || 0) / 100);
      surplus -= deposit;
    }
    // Paying a debt off from an account, in its month: the money leaves both, so net worth doesn't change
    for (const c of changes) {
      if (c.kind !== 'payOff' || c.month !== month) continue;
      const from = accounts.find((a) => a.id === c.accountId && a.kind !== 'debt' && a.kind !== 'home');
      const debt = accounts.find((a) => a.id === c.debtId && a.kind === 'debt') || loans.find((l) => l.id === c.debtId);
      if (!from || !debt) continue;
      const pay = Math.max(0, Math.min(c.amount ?? debt.balance, debt.balance, from.balance));
      from.balance -= pay;
      debt.balance -= pay;
      if (loans.includes(debt) && debt.balance < 0.005) {
        debt.balance = 0;
        payoffs[debt.id] = month;
      }
    }
    // A cost over several years: a twelfth of the year's cost each month, from the account first
    for (const c of changes) {
      if (c.kind !== 'periodCost') continue;
      const k = monthIndex(month) - monthIndex(c.month);
      if (k < 0 || k >= Math.round(c.years * 12)) continue;
      const grown = Number.isFinite(c.growth) ? (1 + c.growth / 100) ** (m / 12) : living;
      let cost = (c.amount / 12) * grown;
      const account = c.accountId && accounts.find((a) => a.id === c.accountId && a.kind !== 'debt');
      if (account && account.balance > 0) {
        const fromAccount = Math.min(cost, account.balance);
        account.balance -= fromAccount;
        cost -= fromAccount;
      }
      surplus -= cost;
    }
    // An account spent down: an even share of what's left each month until the last month, then nothing
    for (const c of changes) {
      if (c.kind !== 'spendAccount') continue;
      const account = accounts.find((a) => a.id === c.accountId && a.kind !== 'debt');
      const left = monthIndex(c.month) + Math.round(c.years * 12) - monthIndex(month);
      const started = monthIndex(month) >= monthIndex(c.month);
      if (!account || !started) continue;
      account.balance -= left > 0 ? account.balance / left : account.balance;
    }
    for (const loan of loans) {
      surplus -= (loan.escrow || 0) * living; // taxes and insurance, still owed once the loan is paid off
      if (loan.balance <= 0) continue;
      const interest = (loan.balance * loan.rate) / 1200;
      const payment = Math.min(loan.balance + interest, loan.payment + (loan.extra || 0));
      loan.balance += interest - payment;
      surplus -= payment;
      if (loan.balance < 0.005) {
        loan.balance = 0;
        payoffs[loan.id] = month;
      }
    }
    if (surplus > 0) {
      const room = Math.max(0, start.cashCushion * living - (sum('cash') + saved));
      const toCash = Math.min(surplus, room);
      saved += toCash;
      invested += surplus - toCash;
    } else {
      // A shortfall (in retirement, say) comes out of savings kept as cash, then bank accounts, then
      // invested savings, then investment accounts in proportion to their balances, where tax takes
      // `withdrawalTax` % of each withdrawal; beyond all that, cash goes below zero
      let need = -surplus;
      const take = (available) => {
        const amount = Math.min(need, Math.max(available, 0));
        need -= amount;
        return amount;
      };
      saved -= take(saved);
      for (const a of accounts) if (a.kind === 'cash') a.balance -= take(a.balance);
      invested -= take(invested);
      const pool = accounts.filter((a) => a.kind === 'invest' && a.balance > 0);
      const total = pool.reduce((s, a) => s + a.balance, 0);
      if (need > 0 && total > 0) {
        const keep = 1 - withdrawalTax / 100;
        const out = Math.min(need / keep, total);
        for (const a of pool) a.balance -= out * (a.balance / total);
        need -= out * keep;
      }
      saved -= need;
    }
    points.push(point(m));
  }
  return { points, payoffs };
}

// The first month the projection reaches each round amount above where it starts
const ROUND_AMOUNTS = [250e3, 500e3, 1e6, 2e6, 3e6, 5e6, 10e6, 20e6];
export function projectionMilestones(points) {
  const startValue = points[0]?.netWorth ?? 0;
  return ROUND_AMOUNTS.filter((amount) => amount > startValue)
    .map((amount) => ({ amount, month: points.find((p) => p.netWorth >= amount)?.month }))
    .filter((m) => m.month);
}

// Bills and policies: what each recurring bill cost over the past year and how its price changed, the insurance
// policies (data.policies.items, read from declarations pages), checks on the coverage, and the facts Claude
// reviews the coverage and drafts messages from (server/policiesApi.js).
import { roundCents } from './transactions';
import { addMonths, daysBetween, daysInMonth, formatMonth } from './dates';
import { chargesByMerchant, detectBills, detectSparseBills, dueBills, merchantKey, withoutPaymentsTo } from './review';
import { buildBalanceTimeline, buildNetWorthHistory } from './netWorth';
import { getMonthlyAmount } from './subscriptions';
import { CATEGORY_MAP, formatCurrency } from '../constants/categories';

export const POLICY_KINDS = [
  { id: 'home', name: 'Homeowners' },
  { id: 'auto', name: 'Auto' },
  { id: 'renters', name: 'Renters' },
  { id: 'umbrella', name: 'Umbrella' },
  { id: 'life', name: 'Life' },
  { id: 'disability', name: 'Disability' },
  { id: 'health', name: 'Health' },
  { id: 'other', name: 'Other' },
];
export const KIND_NAME = Object.fromEntries(POLICY_KINDS.map((k) => [k.id, k.name]));

// A policy renewing within this many days is worth comparing quotes for
export const RENEWAL_SOON_DAYS = 60;
// A renewal at least this much more a year than the term before is worth asking about
export const PREMIUM_CHANGE_SHARE = 0.05;
// A fixed-price bill that went up by at least this much a charge counts as an increase
const INCREASE_MIN = 0.5;
// Spending whose price varies but is still a bill (utilities, insurance); a varying monthly charge from anywhere
// else is a routine purchase (groceries, gas) that happened to land on about the same day each month
const VARYING_BILLS = new Set(['utilities', 'insurance', 'housing', 'subscriptions']);
// A merchant charged more than this many times a month, on average, is a store, not a bill
const MAX_CHARGES_A_MONTH = 2;
// Policies that carry liability coverage an umbrella sits on
const LIABILITY_KINDS = new Set(['home', 'auto', 'renters']);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n) => String(n).padStart(2, '0');
const cents = (n) => Math.round(n * 100);
const lastDay = (month) => `${month}-${pad(daysInMonth(month))}`;
const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const displayName = (tx) => tx.merchantName || tx.name;
const money = (n) => formatCurrency(n);
const wholeMoney = (n) => formatCurrency(Math.round(n)).replace(/\.00$/, '');

export const policiesOf = (data) => data.policies?.items || [];
export const policyName = (p) => [KIND_NAME[p.kind] || 'Policy', p.carrier?.trim()].filter(Boolean).join(' · ');

// Recurring bills

// Each recurring bill paid in the last year, most expensive a year first: bills the review and calendar find
// (detectBills for any of the 12 full months before today's, bills every two or three months), still charged
// lately (within a month after the next one was due); bills the user set up; and manual subscriptions no charge
// covers (premiums taken from a paycheck). Mortgages are left out, and so are routine purchases that look regular:
// a merchant charged more than twice a month, or a varying amount that isn't bill-like spending. Each with its latest charge, what it costs a
// year at that price (or its average, for a bill that varies), what it cost in the 12 full months, and for a
// fixed price, each change and the change since the start of the window.
export function recurringCosts(data, today) {
  const month = today.slice(0, 7);
  const last = addMonths(month, -1);
  const transactions = data.transactions || [];
  const others = withoutPaymentsTo(transactions, dueBills(data.mortgages, data.bills));

  const found = new Map(); // merchant key → every how many months
  for (let i = 0; i < 12; i++) for (const b of detectBills(others, addMonths(last, -i))) if (!found.has(b.key)) found.set(b.key, 1);
  for (let i = 0; i < 3; i++) for (const b of detectSparseBills(others, addMonths(last, -i))) if (!found.has(b.key)) found.set(b.key, b.every);

  const yearFrom = `${addMonths(month, -12)}-01`;
  const yearTo = lastDay(last);
  const recent = chargesByMerchant(others, yearFrom, today);
  const firstSeen = new Map([...chargesByMerchant(others, '0000-01-01', today)].map(([k, list]) => [k, list[0].date]));

  const bills = [];
  for (const [key, every] of found) {
    const list = recent.get(key);
    if (!list?.length || list.at(-1).date < `${addMonths(month, -(every + 1))}-01`) continue;
    // The largest charge each month, like detectBills (a payment, not a small fee from the same place)
    const byMonth = new Map();
    for (const tx of list) {
      const m = tx.date.slice(0, 7);
      if (!byMonth.has(m) || tx.amount > byMonth.get(m).amount) byMonth.set(m, tx);
    }
    const monthly = [...byMonth.values()].sort((a, b) => a.date.localeCompare(b.date));
    const now = monthly.at(-1);
    const first = monthly[0];
    const fixed = monthly.length >= 2 && cents(now.amount) === cents(monthly.at(-2).amount);
    if (list.length > MAX_CHARGES_A_MONTH * monthly.length) continue;
    if (!fixed && !VARYING_BILLS.has(now.category) && !now.isSubscription) continue;
    const amounts = monthly.map((t) => t.amount);
    const changes = fixed
      ? monthly.slice(1).flatMap((t, i) => (cents(t.amount) === cents(monthly[i].amount) ? [] : [{ date: t.date, from: monthly[i].amount, to: t.amount }]))
      : [];
    const change = fixed ? roundCents(now.amount - first.amount) : null;
    const yearAgo = byMonth.get(addMonths(now.date.slice(0, 7), -12)) || null;
    bills.push({
      key,
      name: displayName(now),
      category: now.category,
      every,
      fixed,
      amount: now.amount,
      date: now.date,
      perYear: roundCents(((fixed ? now.amount : sum(amounts) / amounts.length) * 12) / every),
      lastYear: roundCents(sum(list.filter((t) => t.date >= yearFrom && t.date <= yearTo).map((t) => t.amount))),
      first: { date: first.date, amount: first.amount },
      change,
      changePerYear: change === null ? null : roundCents((change * 12) / every),
      changes,
      low: Math.min(...amounts),
      high: Math.max(...amounts),
      yearAgo: yearAgo && yearAgo.id !== now.id ? { date: yearAgo.date, amount: yearAgo.amount } : null,
      increased: fixed && change >= INCREASE_MIN,
      since: firstSeen.get(key) || first.date,
      subscription: Boolean(now.isSubscription),
    });
  }

  for (const b of data.bills || []) {
    const amount = Number(b.amount);
    if (!b.name?.trim() || !(amount > 0)) continue;
    bills.push({ key: `bill:${b.id}`, name: b.name.trim(), category: b.category || 'utilities', every: 1, fixed: !b.varies, amount, perYear: roundCents(amount * 12), manual: true });
  }

  // Manual subscriptions that no charge found above covers (same first word as a bill's merchant)
  for (const sub of data.subscriptions || []) {
    const word = merchantKey(sub.name).split(' ')[0];
    const amount = Number(sub.amount);
    if (!(amount > 0) || (word && bills.some((b) => !b.manual && b.key.includes(word)))) continue;
    bills.push({
      key: `sub:${sub.id}`, name: sub.name, category: sub.category || 'subscriptions', every: 1, fixed: true, amount,
      frequency: sub.frequency, perYear: roundCents(getMonthlyAmount(amount, sub.frequency) * 12), manual: true, subscription: true,
    });
  }

  bills.sort((a, b) => b.perYear - a.perYear || a.name.localeCompare(b.name));
  const increases = bills.filter((b) => b.increased).sort((a, b) => b.changePerYear - a.changePerYear);
  return {
    bills,
    total: roundCents(sum(bills.map((b) => b.perYear))),
    increases,
    increaseTotal: roundCents(sum(increases.map((b) => b.changePerYear))),
  };
}

// How often a bill comes, for showing next to its price
export function billCadence(bill) {
  if (bill.frequency === 'weekly') return 'a week';
  if (bill.frequency === 'quarterly') return 'a quarter';
  if (bill.frequency === 'yearly') return 'a year';
  return bill.every > 1 ? `every ${bill.every} months` : 'a month';
}

// Policies

// Months a policy's term covers (6 or 12, as its dates say), 12 when its dates aren't known
export function termMonths(p) {
  if (!ISO.test(p.termStart || '') || !ISO.test(p.termEnd || '') || p.termEnd <= p.termStart) return 12;
  return Math.min(Math.max(Math.round(daysBetween(p.termStart, p.termEnd) / 30.44), 1), 120);
}

export const annualPremium = (p) => (Number(p.premium) > 0 ? roundCents((Number(p.premium) * 12) / termMonths(p)) : 0);

const carrierKey = (p) => merchantKey(p.carrier) || String(p.carrier || '').trim().toLowerCase();
const termKey = (p) => p.termStart || p.createdAt || '';

// Policies grouped into series, one per policy renewed over the years, each oldest term first: the same kind and
// carrier, a later term start, and the same policy number when both have one (two cars on separate policies from
// one insurer, with the same term, stay apart)
export function policySeries(policies) {
  const series = [];
  for (const p of [...policies].sort((a, b) => termKey(a).localeCompare(termKey(b)))) {
    const s = series.find((list) => {
      const l = list.at(-1);
      return l.kind === p.kind && carrierKey(l) === carrierKey(p) && termKey(p) > termKey(l)
        && (!l.policyNumber || !p.policyNumber || l.policyNumber.trim() === p.policyNumber.trim());
    });
    if (s) s.push(p);
    else series.push([p]);
  }
  return series;
}

// Each series' latest term, with the one before it
export const currentPolicies = (policies) => policySeries(policies).map((s) => ({ policy: s.at(-1), previous: s.at(-2) || null, since: s[0].termStart || null }));

const hasEnded = (p, today) => ISO.test(p.termEnd || '') && p.termEnd < today;

// Net worth and cash in bank accounts today, from the same history the Net Worth page charts (null when unknown)
export function balancesToday(data, today) {
  const nw = data.netWorth || { accounts: [], snapshots: [] };
  const mortgages = data.mortgages || { properties: [], loans: [], payments: [] };
  const transactions = data.transactions || [];
  const timelines = Object.fromEntries(nw.accounts.map((a) => [a.id, buildBalanceTimeline(a, nw.snapshots, transactions)]));
  const history = buildNetWorthHistory(nw.accounts, timelines, mortgages, transactions);
  const netWorth = history.reduce((v, p) => (p.date <= today ? p.netWorth : v), null);
  const latest = (points) => points.reduce((v, p) => (p.date <= today ? p.balance : v), null);
  const banks = nw.accounts.filter((a) => a.type === 'asset' && a.category === 'bank').map((a) => latest(timelines[a.id] || [])).filter((v) => v !== null);
  return { netWorth, cash: banks.length ? roundCents(sum(banks)) : null };
}

const CHECK_ORDER = { gap: 0, check: 1, save: 2 };

// What the app can tell about the coverage without Claude, most important first. Each { kind: 'gap' | 'check' |
// 'save', title, detail, policyId? }. `netWorth` and `cash` from balancesToday; `ownsHome` when the Mortgage page
// has a property.
export function policyChecks(policies, { today, netWorth = null, cash = null, ownsHome = false }) {
  const checks = [];
  const current = currentPolicies(policies);
  for (const { policy: p, previous } of current) {
    const name = policyName(p);
    if (ISO.test(p.termEnd || '')) {
      const days = daysBetween(today, p.termEnd);
      if (days < 0) {
        checks.push({ kind: 'check', policyId: p.id, title: `${name}: its term has ended`, detail: `This term ended on ${p.termEnd}. Add the renewal's declarations page so the checks use the current coverage and price.` });
      } else if (days <= RENEWAL_SOON_DAYS) {
        checks.push({ kind: 'save', policyId: p.id, title: `${name} renews in ${days} day${days === 1 ? '' : 's'}`, detail: `Insurers often raise premiums at renewal. Quotes for the same coverage from two or three other insurers, a few weeks before ${p.termEnd}, show whether this price is still competitive.` });
      }
    }
    const now = annualPremium(p);
    const before = previous ? annualPremium(previous) : 0;
    if (now > 0 && before > 0 && (now - before) / before >= PREMIUM_CHANGE_SHARE) {
      const pct = Math.round(((now - before) / before) * 100);
      checks.push({ kind: 'check', policyId: p.id, title: `${name} went up ${pct}% at renewal`, detail: `${money(before)} a year for the term before, ${money(now)} for this one: ${money(now - before)} more. Ask the insurer what changed, and compare quotes.` });
    }
    if (!hasEnded(p, today) && Number(p.deductible) > 0 && cash !== null && Number(p.deductible) > cash) {
      checks.push({ kind: 'gap', policyId: p.id, title: `${name}: the deductible is more than your cash`, detail: `The deductible is ${money(p.deductible)}, and your bank accounts hold ${money(cash)}. A claim would need that much in cash before the policy pays.` });
    }
  }

  const live = current.map((c) => c.policy).filter((p) => !hasEnded(p, today));
  const underlying = Math.max(0, ...live.filter((p) => LIABILITY_KINDS.has(p.kind)).map((p) => Number(p.liabilityLimit) || 0));
  const umbrella = sum(live.filter((p) => p.kind === 'umbrella').map((p) => Number(p.liabilityLimit) || 0));
  if (netWorth > 0 && underlying > 0 && underlying + umbrella < netWorth) {
    checks.push({
      kind: 'gap',
      title: 'Your net worth is more than your liability coverage',
      detail: `Your net worth is about ${wholeMoney(netWorth)}, and your liability coverage goes up to ${wholeMoney(underlying + umbrella)}${umbrella ? ' with the umbrella' : ''}. `
        + 'If someone sues you for more, the rest can come from your savings, home equity and future pay (retirement accounts are usually protected). '
        + `${umbrella ? 'A higher umbrella limit' : 'An umbrella policy'} covers the difference: ask your home or auto insurer what it costs.`,
    });
  }
  if (ownsHome && !live.some((p) => p.kind === 'home')) {
    checks.push({ kind: 'check', title: 'No homeowners policy here yet', detail: "Add your homeowners declarations page (from the insurer's website or the renewal notice) so its coverage is checked too." });
  }
  return checks.sort((a, b) => CHECK_ORDER[a.kind] - CHECK_ORDER[b.kind]);
}

// Facts for Claude

const roundTo = (n, step) => (n === null || n === undefined ? null : Math.round(n / step) * step);
const orNull = (n) => (Number(n) > 0 ? Number(n) : null);

// What Claude reviews the coverage from: the current policies (no policy numbers or file names), the home, net
// worth and cash (rounded), what the insurance bills cost, the app's own checks and the person's notes
export function policyFacts(data, today, { checks = [], bills = [], notes = '' } = {}) {
  const { netWorth, cash } = balancesToday(data, today);
  const property = data.mortgages?.properties?.[0];
  const tax = property?.tax || {};
  return {
    today,
    policies: currentPolicies(policiesOf(data)).map(({ policy: p, previous }) => ({
      policy: policyName(p),
      termStart: p.termStart || null,
      termEnd: p.termEnd || null,
      ended: hasEnded(p, today),
      termMonths: termMonths(p),
      premiumPerYear: annualPremium(p) || null,
      previousTermPerYear: previous ? annualPremium(previous) || null : null,
      covers: p.covers || null,
      liabilityLimit: orNull(p.liabilityLimit),
      dwellingLimit: orNull(p.dwellingLimit),
      deductible: orNull(p.deductible),
      // Each coverage's premium is for the term, like the declarations page shows it
      coverages: (p.coverages || []).map((c) => ({ name: c.name, limit: c.limit || null, deductible: c.deductible || null, premiumForTerm: orNull(c.premium) })),
      discounts: p.discounts?.length ? p.discounts : null,
      notes: p.notes || null,
    })),
    home: property ? {
      estimatedValue: orNull(property.estimatedValue),
      purchasePrice: orNull(property.purchasePrice),
      purchased: property.purchaseDate?.slice(0, 4) || null,
      squareFeet: orNull(tax.sqft),
      yearBuilt: orNull(tax.yearBuilt),
    } : null,
    netWorth: roundTo(netWorth, 1000),
    cashInBank: roundTo(cash, 100),
    insuranceBills: bills.filter((b) => b.category === 'insurance').map((b) => ({ name: b.name, perYear: b.perYear })),
    appChecks: checks.map((c) => c.title),
    notes: notes.trim() || null,
  };
}

export const MESSAGE_GOALS = [
  { id: 'lower', name: 'Ask for a lower price' },
  { id: 'cancel', name: 'Cancel' },
  { id: 'quote', name: 'Ask for a quote' },
];

// What a message to a company is written from: a recurring bill (recurringCosts) or a policy, the goal, and the
// person's notes (a competitor's offer, when to cancel)
export function messageFacts({ bill, policy, series = [], goal, notes = '', today }) {
  const base = { goal, today, notes: notes.trim() || null };
  if (policy) {
    const previous = series.length > 1 ? series.at(-2) : null;
    return {
      ...base,
      provider: policy.carrier?.trim() || 'the insurer',
      what: `${KIND_NAME[policy.kind] || ''} insurance`.trim().toLowerCase(),
      premium: orNull(policy.premium),
      termMonths: termMonths(policy),
      perYear: annualPremium(policy) || null,
      previousTermPerYear: previous ? annualPremium(previous) || null : null,
      renews: policy.termEnd || null,
      customerSince: series[0]?.termStart ? formatMonth(series[0].termStart.slice(0, 7)) : null,
      covers: policy.covers || null,
      deductible: orNull(policy.deductible),
      coverages: (policy.coverages || []).map((c) => ({ name: c.name, limit: c.limit || null, deductible: c.deductible || null })),
      discounts: policy.discounts?.length ? policy.discounts : null,
    };
  }
  return {
    ...base,
    provider: bill.name,
    what: (CATEGORY_MAP[bill.category]?.name || 'service').toLowerCase(),
    subscription: Boolean(bill.subscription),
    paysNow: bill.amount,
    how: billCadence(bill),
    perYear: bill.perYear,
    customerSince: bill.since ? formatMonth(bill.since.slice(0, 7)) : null,
    priceChanges: (bill.changes || []).map((c) => ({ month: formatMonth(c.date.slice(0, 7)), from: c.from, to: c.to })),
    varies: bill.fixed ? null : { low: bill.low, high: bill.high },
  };
}

// A plain message from the same facts, for when Claude isn't set up (or the person prefers it)
export function messageTemplate(f) {
  const sign = f.goal === 'quote' ? 'Thank you,\n[Your name]' : 'Thank you,\n[Your name]\n[Account number]';
  const note = f.notes ? `\n\n${f.notes}` : '';
  const customer = f.customerSince ? `I've been a customer of ${f.provider} since ${f.customerSince}.` : `I'm a customer of ${f.provider}.`;
  const raised = f.priceChanges?.length ? f.priceChanges.at(-1) : null;
  const paying = f.paysNow !== undefined
    ? `I'm paying ${money(f.paysNow)} ${f.how}${raised && raised.to > raised.from ? `, up from ${money(raised.from)} before ${raised.month}` : ''}.`
    : `My premium is ${f.perYear ? `${money(f.perYear)} a year` : 'shown on my declarations page'}${f.previousTermPerYear && f.perYear > f.previousTermPerYear ? `, up from ${money(f.previousTermPerYear)} for the term before` : ''}.`;

  if (f.goal === 'cancel') {
    return {
      subject: `Cancel my ${f.provider} ${f.what}`,
      message: `Hello,\n\nPlease cancel my ${f.what} with ${f.provider}, effective [date, or right away]. Please confirm the cancellation in writing and tell me the amount of any final charge or refund.${note}\n\n${sign}`,
    };
  }
  if (f.goal === 'quote') {
    const lines = (f.coverages || []).map((c) => `- ${c.name}: ${c.limit || 'included'}${c.deductible ? `, deductible ${c.deductible}` : ''}`).join('\n');
    return {
      subject: `Quote request: ${f.what}`,
      message: `Hello,\n\nI'm comparing ${f.what} and would like a quote for coverage like my current policy${f.renews ? `, which renews on ${f.renews}` : ''}${f.covers ? ` (${f.covers})` : ''}.${lines ? `\n\nCurrent coverage:\n${lines}` : ''}${f.deductible ? `\n\nDeductible: ${money(f.deductible)}.` : ''}${note}\n\n${sign}`,
    };
  }
  return {
    subject: `Lowering my ${f.provider} bill`,
    message: `Hello,\n\n${customer} ${paying} I'm going through my bills and comparing other options. I'd like to stay, but at a lower price: is there a promotion, a loyalty discount or a less expensive plan that would lower what I pay?${note}\n\n${sign}`,
  };
}

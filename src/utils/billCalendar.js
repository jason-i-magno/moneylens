// Bills calendar: the days recurring charges land on in a month: charged already, still to come, or late
import { addDays, addMonths, daysBetween, daysInMonth } from './dates';
import { comesIn, detectBills, detectSparseBills, dueBills, dueDateIn, merchantKey, otherCharges, subscriptionsDue } from './review';
import { isIncome, isSpending, roundCents, sumAmounts } from './transactions';

const pad = (n) => String(n).padStart(2, '0');
// Card charges take a day or two to post, so a bill is late only this many days after its day
export const LATE_AFTER_DAYS = 3;

const weekday = (date) => new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))).getDay();

// The nth weekday (0 = Sunday) of a month, or the last one with n = -1
function nthWeekday(year, month, day, n) {
  const ym = `${year}-${pad(month)}`;
  if (n > 0) return `${ym}-${pad(1 + ((day - weekday(`${ym}-01`) + 7) % 7) + (n - 1) * 7)}`;
  const last = daysInMonth(ym);
  return `${ym}-${pad(last - ((weekday(`${ym}-${pad(last)}`) - day + 7) % 7))}`;
}

// Federal bank holidays in a year, as the Federal Reserve observes them: one on a Sunday moves to Monday, one on
// a Saturday isn't moved (banks open the Friday before)
const holidayCache = new Map();
export function bankHolidays(year) {
  if (!holidayCache.has(year)) {
    const fixed = [[1, 1], [6, 19], [7, 4], [11, 11], [12, 25]].flatMap(([m, d]) => {
      const date = `${year}-${pad(m)}-${pad(d)}`;
      const dow = weekday(date);
      return dow === 6 ? [] : [dow === 0 ? addDays(date, 1) : date];
    });
    holidayCache.set(year, new Set([
      ...fixed,
      nthWeekday(year, 1, 1, 3), // Martin Luther King Jr. Day
      nthWeekday(year, 2, 1, 3), // Washington's Birthday
      nthWeekday(year, 5, 1, -1), // Memorial Day
      nthWeekday(year, 9, 1, 1), // Labor Day
      nthWeekday(year, 10, 1, 2), // Columbus Day
      nthWeekday(year, 11, 4, 4), // Thanksgiving
    ]));
  }
  return holidayCache.get(year);
}

export const isBusinessDay = (date) => weekday(date) % 6 !== 0 && !bankHolidays(Number(date.slice(0, 4))).has(date);

// Why a day isn't a business day, for showing a bill that moved
export const offDayReason = (date) => (weekday(date) % 6 === 0 ? 'weekend' : 'bank holiday');

// How a bill lands when its day isn't a business day: 'stay', 'later' (the next business day) or 'earlier' (the
// business day before). Learned from the times its day fell on a weekend or bank holiday in the 12 months before
// `month`, counting only charges from the account it's paid from now (a bill that moved to a card behaves like the
// card). A charge that still landed on a weekend or holiday counts as staying: it doesn't avoid them, it was just
// a day off. Without any, a bank account's bills move later (debits don't post on weekends or bank holidays) and a
// card's stay. { rule, learned }
export function offDayRule(bill, transactions, month, accounts = []) {
  const votes = { stay: 0, later: 0, earlier: 0 };
  for (let i = 1; i <= 12; i++) {
    const m = addMonths(month, -i);
    const usual = `${m}-${pad(Math.min(bill.day, daysInMonth(m)))}`;
    if (isBusinessDay(usual)) continue;
    const charge = transactions
      .filter((tx) => tx.importedFrom === bill.source && tx.date && Math.abs(daysBetween(usual, tx.date)) <= 5 && isSpending(tx)
        && tx.amount >= bill.amount / 2 && tx.amount <= bill.amount * 2 && merchantKey(tx.name) === bill.key)
      .sort((a, b) => Math.abs(daysBetween(usual, a.date)) - Math.abs(daysBetween(usual, b.date)))[0];
    if (charge) votes[charge.date === usual || !isBusinessDay(charge.date) ? 'stay' : charge.date > usual ? 'later' : 'earlier'] += 1;
  }
  const [rule, count] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  if (count > 0) return { rule, learned: true };
  const account = accounts.find((a) => a.linkedBankProfile && a.linkedBankProfile === bill.source);
  return { rule: account?.type === 'asset' ? 'later' : 'stay', learned: false };
}

// The day a bill lands: its day, or the next or previous business day by its rule (which can be in the next or
// previous month)
export function landingDate(date, rule) {
  if (rule === 'stay' || isBusinessDay(date)) return date;
  const dir = rule === 'later' ? 1 : -1;
  let d = addDays(date, dir);
  while (!isBusinessDay(d)) d = addDays(d, dir);
  return d;
}

// A charge is a bill's when it's from the same merchant, between half and double the bill's amount (so a
// mortgage's small extra-principal payments aren't taken for the payment itself), within this many days of the
// day the bill lands (more for a bill every few months, whose day drifts more)
const CHARGE_WITHIN_DAYS = 7;
const SPARSE_CHARGE_WITHIN_DAYS = 15;
function chargeNear(bill, transactions, date, today) {
  const within = bill.every > 1 ? SPARSE_CHARGE_WITHIN_DAYS : CHARGE_WITHIN_DAYS;
  return transactions
    .filter((tx) => tx.date && tx.date <= today && Math.abs(daysBetween(date, tx.date)) <= within && isSpending(tx)
      && tx.amount >= bill.amount / 2 && tx.amount <= bill.amount * 2 && merchantKey(tx.name) === bill.key)
    .sort((a, b) => Math.abs(daysBetween(date, a.date)) - Math.abs(daysBetween(date, b.date)))[0] || null;
}

// A payment counts toward the due date it's closest to, from this many days before it to this many after
const PAID_BEFORE_DAYS = 25;
const PAID_AFTER_DAYS = 15;

// A bill with a due date (dueBills: a mortgage loan, or a bill the user set up) in `month`: its due date (paid,
// with the day it was paid; or expected, or unpaid once it has gone by), and each payment made in the month, on the
// day it left the account. Due dates from two months before through the month after are matched in order, each to
// the closest payment of at least `minShare` of the amount that an earlier one didn't take.
function dueEntries(bill, transactions, month, today) {
  const payments = transactions.filter((tx) => tx.date && tx.date <= today && isSpending(tx) && tx.amount >= bill.amount * bill.minShare && bill.isPayment(tx));
  const taken = new Set();
  const entries = [];
  const base = { name: bill.dueName, detail: bill.label, category: bill.category, varies: bill.varies, ...(bill.mortgage && { mortgage: true }) };
  for (const m of [addMonths(month, -2), addMonths(month, -1), month, addMonths(month, 1)]) {
    const due = dueDateIn(bill, m);
    if (!due) continue;
    const payment = payments
      .filter((tx) => !taken.has(tx.id) && daysBetween(tx.date, due) <= PAID_BEFORE_DAYS && daysBetween(due, tx.date) <= PAID_AFTER_DAYS)
      .sort((a, b) => Math.abs(daysBetween(a.date, due)) - Math.abs(daysBetween(b.date, due)))[0];
    if (payment) taken.add(payment.id);
    if (due.startsWith(month)) {
      entries.push({
        ...base,
        key: `due:${bill.id}:${due}`,
        date: due,
        amount: bill.amount,
        ...(payment ? { status: 'paid', paidOn: payment.date } : { status: due < today ? 'unpaid' : 'expected' }),
      });
    }
    if (payment?.date.startsWith(month)) {
      entries.push({ ...base, key: `pay:${bill.id}:${due}`, name: bill.payName, date: payment.date, amount: payment.amount, varies: false, status: 'charged', forDue: due, transactionId: payment.id });
    }
  }
  return entries;
}

const usualDate = (bill, month) => `${month}-${pad(Math.min(bill.day, daysInMonth(month)))}`;

// The bills of `month` ('YYYY-MM') as of `today`, by date. Recurring bills are the ones charged on about the same
// day in each of the 3 full months before today's month (detectBills), and those every two or three months in the 6
// before it (detectSparseBills), in the months they come. Each month's bill lands on its day, or, when
// that isn't a business day, where the bill has moved before (offDayRule, landingDate; `movedFrom`), which can be in
// the month before or after. A bill whose charge has posted shows the charge (its real date and amount); one that
// hasn't is expected, or late LATE_AFTER_DAYS after it lands; in a past month only charges show. A later month uses
// this month's amount once it has posted (a fixed price that just changed). Mortgage loans and bills the user set
// up show on their due date and their payments on the day they were made (dueEntries), not as a guessed day: a
// payment by hand lands whenever the user makes it. Quarterly and yearly manual subscriptions are added on their
// due dates (`manual`).
// status: 'charged' | 'expected' | 'late' | 'due' (a manual subscription's day, nothing to match it against) |
// 'paid' (a mortgage due date already paid: its money left with the payment, so it isn't counted again) | 'unpaid'
// accounts: the Net Worth accounts, to tell a bank account's bills from a card's; mortgages: data.mortgages;
// manual: data.bills
export function billsForMonth(transactions, subscriptions, month, today, accounts = [], mortgages = null, manual = []) {
  const current = today.slice(0, 7);
  const bills = [];
  const dues = dueBills(mortgages, manual);
  const others = otherCharges(transactions, dues, mortgages);
  const series = [...detectBills(others, addMonths(current, -1)), ...detectSparseBills(others, addMonths(current, -1))];
  for (const bill of series) {
    const { rule } = offDayRule(bill, others, current, accounts);
    const base = { key: bill.key, name: bill.name, category: bill.category, varies: bill.varies };
    const thisMonth = bill.varies || !comesIn(bill, current) ? null : chargeNear(bill, others, landingDate(usualDate(bill, current), rule), today);
    for (const m of [addMonths(month, -1), month, addMonths(month, 1)].filter((c) => comesIn(bill, c))) {
      const usual = usualDate(bill, m);
      const date = landingDate(usual, rule);
      const charged = chargeNear(bill, others, date, today);
      if ((charged ? charged.date : date).slice(0, 7) !== month) continue;
      if (charged) {
        bills.push({ ...base, key: `${bill.key}:${m}`, date: charged.date, amount: charged.amount, varies: false, status: 'charged', transactionId: charged.id });
      } else if (date >= `${current}-01`) {
        bills.push({
          ...base,
          key: `${bill.key}:${m}`,
          date,
          ...(date !== usual && { movedFrom: usual }),
          amount: m > current && thisMonth ? thisMonth.amount : bill.amount,
          status: addDays(date, LATE_AFTER_DAYS) < today ? 'late' : 'expected',
        });
      }
    }
  }
  for (const due of dues) bills.push(...dueEntries(due, transactions, month, today));
  for (const sub of subscriptionsDue(subscriptions, month, series)) {
    bills.push({ ...sub, status: sub.date < today ? 'due' : 'expected' });
  }
  return bills.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

// Whether an entry is money leaving in its month (a mortgage due date paid ahead isn't: its payment is)
export const counts = (bill) => bill.status !== 'paid';

// The month's totals: everything, what has been charged, what's still to come (expected, late or unpaid), and the
// biggest day; mortgage due dates paid ahead don't count
export function monthTotals(entries) {
  const bills = entries.filter(counts);
  const byDay = new Map();
  for (const b of bills) byDay.set(b.date, (byDay.get(b.date) || 0) + b.amount);
  const [biggestDate, biggestAmount] = [...byDay].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const toCome = bills.filter((b) => b.status === 'expected' || b.status === 'late' || b.status === 'unpaid');
  return {
    total: roundCents(sumAmounts(bills)),
    charged: roundCents(sumAmounts(bills.filter((b) => b.status === 'charged'))),
    toCome: roundCents(sumAmounts(toCome)),
    toComeCount: toCome.length,
    biggestDay: biggestDate && { date: biggestDate, amount: roundCents(biggestAmount) },
  };
}

// The weeks of `month` for a calendar grid, Sunday first: each a list of 7 dates, null outside the month
export function calendarWeeks(month) {
  const [y, m] = month.split('-').map(Number);
  const lead = new Date(y, m - 1, 1).getDay();
  const days = [...Array(lead).fill(null), ...Array.from({ length: daysInMonth(month) }, (_, i) => `${month}-${pad(i + 1)}`)];
  while (days.length % 7) days.push(null);
  return Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7));
}

// Paychecks: deposits categorized Salary from the employer, the payer that deposited on the most days in the 120
// days before today (bank bonuses and other Salary deposits from someone else aren't paychecks). Deposits on the
// same day are one paycheck (a paycheck split across accounts).
const PAY_LOOKBACK_DAYS = 120;
// A payday more than this many days late without a deposit is "not deposited yet"
export const PAY_LATE_AFTER_DAYS = 2;
// A deposit within this many days of a payday is that payday's paycheck (paid early before a holiday, or by a bank
// that releases direct deposits early)
const PAY_WITHIN_DAYS = 3;

function paydaysOf(transactions, key) {
  const byDate = new Map();
  for (const tx of transactions) {
    if (!tx.date || !isIncome(tx) || tx.category !== 'salary' || merchantKey(tx.name) !== key) continue;
    byDate.set(tx.date, [...(byDate.get(tx.date) || []), tx]);
  }
  return [...byDate].sort((a, b) => a[0].localeCompare(b[0])).map(([date, txs]) => ({ date, amount: roundCents(sumAmounts(txs)), txs }));
}

const mode = (values) => {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
};

// The day or two of the month the paydays fall on (28 stands for the last day). One on the last business day before a
// weekend or holiday may have been moved earlier, so it fits those days too: pay for Sunday the 1st comes on Friday the
// 30th. Takes the days that fit the most paydays, then the most exactly; two are at least 10 days apart.
// Returns { days, fits: how many paydays fit }
function monthDays(paydays, count) {
  const dayOf = (date) => (Number(date.slice(8, 10)) >= 28 ? 28 : Number(date.slice(8, 10)));
  const options = paydays.map(({ date }) => {
    const days = new Set([dayOf(date)]);
    for (let d = addDays(date, 1); !isBusinessDay(d); d = addDays(d, 1)) days.add(dayOf(d));
    return { exact: dayOf(date), days };
  });
  const pool = [...new Set(options.flatMap((o) => [...o.days]))].sort((a, b) => a - b);
  const pairs = pool.flatMap((a) => pool.filter((b) => b - a >= 10 && a + 30 - b >= 10).map((b) => [a, b]));
  const choices = count === 2 && pairs.length ? pairs : pool.map((d) => [d]);
  let best = null;
  for (const days of choices) {
    const fits = options.filter((o) => days.some((d) => o.days.has(d))).length;
    const exact = options.filter((o) => days.includes(o.exact)).length;
    if (!best || fits > best.fits || (fits === best.fits && exact > best.exact)) best = { days, fits, exact };
  }
  return best;
}

// The pay schedule from the employer's recent paydays, or null without at least 3 of them. kind: 'weekly' or
// 'biweekly' (an anchor payday on the usual weekday, stepped by 7 or 14 days), 'semimonthly' (two days of the
// month; 28 or later means the last day) or 'monthly' (one day). With the payer's key and name and the usual
// amount (the median of the last 4 paychecks; `varies` when they differ by more than 1%).
export function detectPaySchedule(transactions, today) {
  const since = addDays(today, -PAY_LOOKBACK_DAYS);
  const recent = transactions.filter((tx) => tx.date >= since && tx.date <= today && isIncome(tx) && tx.category === 'salary');
  const key = mode([...new Set(recent.map((tx) => `${merchantKey(tx.name)}|${tx.date}`))].map((k) => k.split('|')[0]).filter(Boolean));
  if (!key) return null;
  const paydays = paydaysOf(transactions, key).filter((p) => p.date >= since && p.date <= today);
  if (paydays.length < 3) return null;
  const gaps = paydays.slice(1).map((p, i) => daysBetween(paydays[i].date, p.date)).sort((a, b) => a - b);
  const gap = gaps[gaps.length >> 1];
  const last4 = paydays.slice(-4).map((p) => p.amount).sort((a, b) => a - b);
  const amount = roundCents((last4[(last4.length - 1) >> 1] + last4[last4.length >> 1]) / 2);
  const latest = paydays.at(-1).txs.at(-1);
  const base = { key, name: latest.merchantName || latest.name, amount, varies: last4.at(-1) - last4[0] > amount * 0.01 };
  // The 1st and 15th are often 14 days apart, so twice a month is tried before every two weeks: the same two days of
  // the month every time, with a longer gap somewhere
  const twice = gap > 10 && gap <= 20 ? monthDays(paydays.slice(-8), 2) : null;
  if (twice?.days.length === 2 && twice.fits === Math.min(paydays.length, 8) && gaps.at(-1) >= 15) {
    return { ...base, kind: 'semimonthly', days: twice.days };
  }
  if (gap <= 10 || (gap >= 12 && gap <= 16 && new Set(paydays.map((p) => weekday(p.date))).size <= 2)) {
    const day = mode(paydays.slice(-8).map((p) => weekday(p.date)));
    const anchor = [...paydays].reverse().find((p) => weekday(p.date) === day).date;
    return { ...base, kind: gap <= 10 ? 'weekly' : 'biweekly', anchor, every: gap <= 10 ? 7 : 14 };
  }
  if (twice) return { ...base, kind: 'semimonthly', days: twice.days };
  return { ...base, kind: 'monthly', days: monthDays(paydays.slice(-6), 1).days };
}

// A schedule's paydays in `month`, each moved to the business day before when it falls on a weekend or holiday
// (`movedFrom`). A payday early in the next month can move back into this one, and one of this month's out of it.
export function scheduledPaydays(schedule, month) {
  return [month, addMonths(month, 1)]
    .flatMap((m) => usualPaydays(schedule, m))
    .map((usual) => {
      let date = usual;
      while (!isBusinessDay(date)) date = addDays(date, -1);
      return { date, usual };
    })
    .filter((p) => p.date.startsWith(month));
}

function usualPaydays(schedule, month) {
  const first = `${month}-01`;
  const last = `${month}-${pad(daysInMonth(month))}`;
  if (schedule.every) {
    const start = daysBetween(schedule.anchor, first);
    let d = addDays(schedule.anchor, Math.ceil(start / schedule.every) * schedule.every);
    const dates = [];
    for (; d <= last; d = addDays(d, schedule.every)) dates.push(d);
    return dates;
  }
  return schedule.days.map((day) => `${month}-${pad(day >= 28 ? daysInMonth(month) : day)}`);
}

// The paychecks of `month` as of `today`, by date: each deposit from the employer (status 'received', its real
// date and amount), and each scheduled payday from today's month on that no deposit within 3 days covers:
// 'expected', or 'late' PAY_LATE_AFTER_DAYS after it
export function paychecksForMonth(transactions, month, today) {
  const schedule = detectPaySchedule(transactions, today);
  if (!schedule) return [];
  const all = paydaysOf(transactions, schedule.key);
  const base = { name: 'Paycheck', payer: schedule.name, category: 'salary', income: true };
  const entries = all
    .filter((p) => p.date.startsWith(month) && p.date <= today)
    .map((p) => ({ ...base, key: `pay:${p.date}`, date: p.date, amount: p.amount, varies: false, status: 'received', transactionIds: p.txs.map((tx) => tx.id) }));
  if (month < today.slice(0, 7)) return entries;
  for (const { date, usual } of scheduledPaydays(schedule, month)) {
    if (all.some((p) => Math.abs(daysBetween(date, p.date)) <= PAY_WITHIN_DAYS)) continue;
    entries.push({
      ...base,
      key: `payday:${date}`,
      date,
      ...(date !== usual && { movedFrom: usual }),
      amount: schedule.amount,
      varies: schedule.varies,
      status: addDays(date, PAY_LATE_AFTER_DAYS) < today ? 'late' : 'expected',
    });
  }
  return entries.sort((a, b) => a.date.localeCompare(b.date));
}

// Everything else spent in `month` up to `today`, by date (largest first on a day): spending (transfers and money in
// left out, as everywhere) that none of `shown` (the month's bills and payments, by transactionId) already is
export function otherPurchases(transactions, month, today, shown = []) {
  const taken = new Set(shown.map((e) => e.transactionId).filter(Boolean));
  return transactions
    .filter((tx) => tx.date?.startsWith(month) && tx.date <= today && isSpending(tx) && !taken.has(tx.id))
    .map((tx) => ({ key: `buy:${tx.id}`, name: tx.merchantName || tx.name, date: tx.date, amount: tx.amount, category: tx.category, status: 'purchase', purchase: true, transactionId: tx.id }))
    .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

// Everything else that came in during `month` up to `today`, by date (largest first on a day): income (money in that
// isn't a transfer: interest, refunds, bonuses, gifts) that isn't one of `paychecks`' deposits
export function otherIncome(transactions, month, today, paychecks = []) {
  const taken = new Set(paychecks.flatMap((p) => p.transactionIds || []));
  return transactions
    .filter((tx) => tx.date?.startsWith(month) && tx.date <= today && isIncome(tx) && !taken.has(tx.id))
    .map((tx) => ({ key: `in:${tx.id}`, name: tx.merchantName || tx.name, date: tx.date, amount: tx.amount, category: tx.category, status: 'income', otherIncome: true, transactionId: tx.id }))
    .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

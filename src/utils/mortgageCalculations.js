import { addMonths } from './dates';

export function generateAmortization(loanAmount, annualRate, termYears, startDate) {
  const monthlyRate = annualRate / 100 / 12;
  const numPayments = termYears * 12;
  const monthlyPayment = monthlyRate === 0 ? loanAmount / numPayments : loanAmount * (monthlyRate * Math.pow(1 + monthlyRate, numPayments)) /
    (Math.pow(1 + monthlyRate, numPayments) - 1);

  const schedule = [];
  let balance = loanAmount;
  const [startYear, startMonth] = startDate.split('-').map(Number);

  for (let i = 0; i < numPayments; i++) {
    const interest = Math.round(balance * monthlyRate * 100) / 100;
    const principal = Math.round((monthlyPayment - interest) * 100) / 100;
    balance = Math.round((balance - principal) * 100) / 100;
    if (balance < 0) balance = 0;

    // Payment 1 is due the month after the loan starts (interest is paid in arrears), the last on the maturity date
    const month = ((startMonth + i) % 12) + 1;
    const year = startYear + Math.floor((startMonth + i) / 12);
    const dateStr = `${year}-${String(month).padStart(2, '0')}`;

    schedule.push({
      paymentNumber: i + 1,
      date: dateStr,
      principal,
      interest,
      totalPayment: Math.round(monthlyPayment * 100) / 100,
      balance,
    });
  }

  return schedule;
}

// Generate projected payoff from a given balance forward using minimum payments, plus optional extra principal:
// `extraMonthly` with every payment and `oneTime` ({ month: 'YYYY-MM', amount }) once. `principal` includes the extra.
export function extrapolateFromBalance(currentBalance, annualRate, monthlyPayment, startMonth, { extraMonthly = 0, oneTime = null } = {}) {
  const monthlyRate = annualRate / 100 / 12;
  const timeline = [];
  let balance = currentBalance;
  const [startYear, startMo] = startMonth.split('-').map(Number);

  for (let i = 0; balance > 0 && i < 360; i++) {
    const month = ((startMo - 1 + i) % 12) + 1;
    const year = startYear + Math.floor((startMo - 1 + i) / 12);
    const dateStr = `${year}-${String(month).padStart(2, '0')}`;

    const interest = Math.round(balance * monthlyRate * 100) / 100;
    const extra = extraMonthly + (oneTime?.month === dateStr ? oneTime.amount : 0);
    const principal = Math.min(Math.round((monthlyPayment - interest + extra) * 100) / 100, balance);
    balance = Math.round((balance - principal) * 100) / 100;
    if (balance < 0) balance = 0;

    timeline.push({ date: dateStr, principal, interest, balance });
  }

  return timeline;
}

// Where a loan's New Trajectory starts: the month after its latest payment, at that payment's balance, or the
// first scheduled month at the loan amount when it has no payments yet
export function trajectoryStart(loan, payments) {
  const latest = payments.reduce((a, p) => (!a || p.forMonth > a.forMonth ? p : a), null);
  return latest
    ? { month: addMonths(latest.forMonth, 1), balance: latest.balanceAfter }
    : { month: addMonths(loan.startDate.slice(0, 7), 1), balance: loan.loanAmount };
}

// The New Trajectory (minimum payments from the latest balance) with and without extra payments
// (`extraMonthly`, `oneTime` as in extrapolateFromBalance). Each side has its timeline, number of payments, payoff
// month (null when not paid off within 30 years) and total interest.
export function compareExtraPayments(loan, payments, extra = {}) {
  const start = trajectoryStart(loan, payments);
  const run = (options) => {
    const timeline = extrapolateFromBalance(start.balance, loan.interestRate, loan.monthlyPI, start.month, options);
    const last = timeline.at(-1);
    return {
      timeline,
      months: timeline.length,
      payoffMonth: last?.balance === 0 ? last.date : null,
      interest: Math.round(timeline.reduce((sum, t) => sum + t.interest, 0) * 100) / 100,
    };
  };
  const base = run();
  const withExtra = run(extra);
  return {
    start,
    base,
    withExtra,
    monthsSaved: base.months - withExtra.months,
    interestSaved: Math.round((base.interest - withExtra.interest) * 100) / 100,
  };
}

// What the payments change against the original schedule: total interest and months to payoff on each side, over all
// loans. A month before the latest payment without one recorded (statements that weren't imported) counts at its
// scheduled interest, so missing records never look like savings. An active loan runs on from its latest balance
// (the New Trajectory); a paid-off one is compared only up to its payoff.
export function extraPaymentImpact(loans, payments) {
  const monthIndex = (m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7));
  let originalInterest = 0;
  let newInterest = 0;
  let monthsSaved = 0;
  for (const loan of loans) {
    const schedule = generateAmortization(loan.loanAmount, loan.interestRate, loan.termYears, loan.startDate);
    if (!schedule.length) continue;
    const own = payments.filter((p) => p.loanId === loan.id);
    const recorded = new Set(own.map((p) => p.forMonth));
    const interestOf = (rows) => rows.reduce((sum, r) => sum + r.interest, 0);
    // The scheduled interest before `month`, but only for months without a recorded payment
    const unrecorded = (month) => interestOf(schedule.filter((r) => r.date < month && !recorded.has(r.date)));

    newInterest += interestOf(own);
    const start = trajectoryStart(loan, own);
    if (loan.status === 'paid_off') {
      const end = loan.payoffDate ? loan.payoffDate.slice(0, 7) : start.month;
      originalInterest += interestOf(schedule.filter((r) => r.date < end));
      newInterest += unrecorded(end);
      continue;
    }
    const rest = extrapolateFromBalance(start.balance, loan.interestRate, loan.monthlyPI, start.month);
    originalInterest += interestOf(schedule);
    newInterest += unrecorded(start.month) + interestOf(rest);
    // A last payment of a dollar or two is only cents rounded along the way, not another month
    const last = rest.length > 1 && rest.at(-1).principal < loan.monthlyPI * 0.01 ? rest.at(-2) : rest.at(-1);
    monthsSaved += monthIndex(schedule.at(-1).date) - monthIndex(last?.date ?? addMonths(start.month, -1));
  }
  const cents = (n) => Math.round(n * 100) / 100;
  return {
    originalInterest: cents(originalInterest),
    newInterest: cents(newInterest),
    interestSaved: cents(originalInterest - newInterest),
    monthsSaved,
  };
}

const isNumber = (n) => typeof n === 'number' && Number.isFinite(n);
const isMonth = (m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

// The { properties, loans, payments } in a mortgage export or a full backup; null when it isn't one or a record
// lacks what the pages need to show it
export function readMortgageJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const { properties, loans, payments } = (parsed?.properties ? parsed : parsed?.mortgages) || {};
  if (![properties, loans, payments].every(Array.isArray)) return null;
  const valid = properties.every((p) => p?.id)
    && loans.every((l) => l?.id && typeof l.label === 'string' && isDay(l.startDate)
      && [l.loanAmount, l.interestRate, l.termYears, l.monthlyPI].every(isNumber))
    && payments.every((p) => p?.id && p.loanId && isMonth(p.forMonth) && [p.principal, p.interest, p.balanceAfter].every(isNumber));
  return valid ? { properties, loans, payments } : null;
}

// Average extra principal a month over the latest `count` payments (by installment month)
export function averageExtraPrincipal(payments, count = 6) {
  const latest = [...payments].sort((a, b) => b.forMonth.localeCompare(a.forMonth)).slice(0, count);
  if (latest.length === 0) return 0;
  return Math.round((latest.reduce((sum, p) => sum + (p.extraPrincipal || 0), 0) / latest.length) * 100) / 100;
}

// The amortization table's rows, one per installment month: the original schedule, the actual payment for
// that month (by `forMonth`; principal includes extra principal), the new trajectory (`extrapolateFromBalance`),
// and the same with the Extra Payment Calculator's extra payments (`withExtra`, principal including the extra).
// Trajectory months past the original maturity (a loan behind schedule) are added at the end without
// scheduled values.
export function amortizationRows(schedule, payments, trajectory = [], withExtra = []) {
  const actualByMonth = new Map(payments.map((p) => [p.forMonth, p]));
  const trajectoryByMonth = new Map(trajectory.map((t) => [t.date, t]));
  const withExtraByMonth = new Map(withExtra.map((t) => [t.date, t]));
  const lastScheduled = schedule.at(-1)?.date ?? '';
  const beyond = [...new Set([...trajectory, ...withExtra].map((t) => t.date).filter((d) => d > lastScheduled))]
    .sort()
    .map((date, i) => ({ paymentNumber: schedule.length + i + 1, date, principal: null, interest: null, balance: null }));

  return [...schedule, ...beyond].map((row) => {
    const actual = actualByMonth.get(row.date);
    const next = trajectoryByMonth.get(row.date);
    const extra = withExtraByMonth.get(row.date);
    return {
      ...row,
      actualPrincipal: actual ? actual.principal + (actual.extraPrincipal || 0) : null,
      actualInterest: actual ? actual.interest : null,
      actualBalance: actual ? actual.balanceAfter : null,
      hasActual: !!actual,
      trajectoryPrincipal: next ? next.principal : null,
      trajectoryInterest: next ? next.interest : null,
      trajectoryBalance: next ? next.balance : null,
      hasTrajectory: !!next,
      withExtraPrincipal: extra ? extra.principal : null,
      withExtraInterest: extra ? extra.interest : null,
      withExtraBalance: extra ? extra.balance : null,
      hasWithExtra: !!extra,
    };
  });
}

export function buildActualTimeline(payments, startBalance, startDate) {
  const timeline = [{ date: startDate, balance: startBalance }];
  const sorted = [...payments].sort((a, b) => a.forMonth.localeCompare(b.forMonth));
  for (const p of sorted) {
    timeline.push({ date: p.forMonth, balance: p.balanceAfter });
  }
  return timeline;
}

// The month a loan is no longer owed: its refinance's first month, else its payoff's, else the one after its last
// payment. null while it's active.
export function loanEndMonth(loan, loans, payments) {
  if (loan.status !== 'paid_off') return null;
  const refinance = loans.find((l) => l.refinancesLoanId === loan.id);
  if (refinance) return refinance.startDate.slice(0, 7);
  return loan.payoffDate ? loan.payoffDate.slice(0, 7) : trajectoryStart(loan, payments.filter((p) => p.loanId === loan.id)).month;
}

// Every loan's balance added up month by month, for the combined chart. `items`: one per loan with its `end`
// (loanEndMonth) and timelines ({ date, balance }, by month, starting with the loan amount): `projected` (the original
// schedule), `actual`, `extrapolated` (the New Trajectory; null without payments) and `withExtra` (null without extra
// payments). Returns [{ date, projected, actual?, extrapolated?, withExtra? }]: `actual` through the latest payment on
// any loan (a loan with an older one, or none, counts at its trajectory or schedule from there), the other two from
// that month on, so the lines meet.
export function combineTimelines(items) {
  // The latest balance by `month`; 0 before the first
  const at = (points, month) => points.reduce((balance, p) => (p.date <= month ? p.balance : balance), 0);
  const owed = (item, month) => month >= item.projected[0].date && (!item.end || month < item.end);
  const ahead = (item) => item.extrapolated || item.projected;
  const months = new Set();
  let latest = ''; // the latest month with an actual balance
  for (const item of items) {
    for (const series of ['projected', 'actual', 'extrapolated', 'withExtra']) {
      for (const p of item[series] || []) {
        if (!owed(item, p.date)) continue;
        months.add(p.date);
        if (series === 'actual' && p.date > latest) latest = p.date;
      }
    }
  }
  const hasTrajectory = items.some((i) => i.extrapolated);
  const hasExtra = items.some((i) => i.withExtra);
  return [...months].sort().map((date) => {
    const total = (balance) => Math.round(items.filter((i) => owed(i, date)).reduce((sum, i) => sum + balance(i), 0) * 100) / 100;
    const current = (i) => (date <= i.actual.at(-1).date ? at(i.actual, date) : at(ahead(i), date));
    return {
      date,
      projected: total((i) => at(i.projected, date)),
      ...(date <= latest && { actual: total(current) }),
      ...(date >= latest && hasTrajectory && { extrapolated: total(current) }),
      ...(date >= latest && hasExtra && { withExtra: total((i) => (i.withExtra && date > i.actual.at(-1).date ? at(i.withExtra, date) : current(i))) }),
    };
  });
}

// A loan's servicers, oldest first: the past ones (`pastServicers`, each serving `until` the day the next
// one took over), then the current one from the loan's own fields. A servicing transfer changes who
// collects the payments and the loan number, not the loan.
export function loanServicers(loan) {
  const past = [...(loan.pastServicers || [])].sort((a, b) => (a.until || '').localeCompare(b.until || ''));
  return [...past, { servicer: loan.servicer, servicerType: loan.servicerType, loanNumber: loan.loanNumber, until: null }];
}

// The servicer a payment on `date` went to
export function servicerOn(loan, date) {
  return loanServicers(loan).find((s) => !s.until || date < s.until);
}

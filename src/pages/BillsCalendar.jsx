import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import SummaryCard from '../components/SummaryCard';
import ConfirmButton from '../components/ConfirmButton';
import { CATEGORY_MAP, SPENDING_CATEGORIES, formatCurrency } from '../constants/categories';
import { parseKeywordList } from '../utils/categorizer';
import { addMonths, currentMonth, formatMonth, formatShortMonth, todayISO } from '../utils/dates';
import { billsForMonth, calendarWeeks, counts, monthTotals, offDayReason, otherIncome, otherPurchases, paychecksForMonth } from '../utils/billCalendar';
import { sumAmounts } from '../utils/transactions';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
// Back over the months bills are found from, and a year ahead
const MONTHS_BACK = 3;
const MONTHS_AHEAD = 12;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS = {
  charged: { label: 'Charged', tone: 'good' },
  expected: { label: 'Expected', tone: 'info' },
  late: { label: 'Not charged yet', tone: 'warn' },
  due: { label: 'Was due', tone: 'muted' },
  paid: { label: 'Paid', tone: 'good' },
  unpaid: { label: 'Not paid yet', tone: 'warn' },
};
const PAY_STATUS = {
  received: { label: 'Received', tone: 'good' },
  expected: { label: 'Expected', tone: 'info' },
  late: { label: 'Not deposited yet', tone: 'warn' },
};
const statusOf = (entry) => (entry.income ? PAY_STATUS : STATUS)[entry.status];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const whole = (n) => formatCurrency(Math.round(n)).replace(/\.00$/, '');
const colorOf = (bill) => CATEGORY_MAP[bill.category]?.color || '#9CA3AF';
const amountText = (bill) => (bill.varies ? `about ${formatCurrency(bill.amount)}` : formatCurrency(bill.amount));
const shortDay = (date) => new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const dayLabel = (date) => new Date(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
  .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

// A bill the user sets up: one paid by hand that the calendar can't learn from charges
function BillForm({ bill, onSave, onCancel }) {
  const [form, setForm] = useState({
    name: bill?.name || '',
    amount: bill?.amount ?? '',
    day: bill?.day ?? '',
    category: bill?.category || 'utilities',
    keywords: (bill?.keywords || []).join(', '),
    varies: bill?.varies ?? false,
    since: bill ? bill.since || '' : currentMonth(), // a saved bill without a start keeps none
  });
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const day = Number(form.day);
  const valid = form.name.trim() && Number(form.amount) > 0 && Number.isInteger(day) && day >= 1 && day <= 31
    && (!form.since || MONTH.test(form.since)); // some browsers show a month field as plain text
  const save = () => onSave({
    name: form.name.trim(),
    amount: Math.round(Number(form.amount) * 100) / 100,
    day,
    category: form.category,
    keywords: parseKeywordList(form.keywords),
    varies: form.varies || undefined,
    since: form.since || undefined,
  });
  return (
    <div className="bill-form">
      <div className="form-grid">
        <div className="form-group"><label>Name</label><input value={form.name} onChange={set('name')} placeholder="e.g. Water" /></div>
        <div className="form-group"><label>Amount</label><input type="number" step="0.01" min="0" value={form.amount} onChange={set('amount')} /></div>
        <div className="form-group"><label>Due on day of the month</label><input type="number" min="1" max="31" value={form.day} onChange={set('day')} placeholder="1 to 31" /></div>
        <div className="form-group">
          <label>Category</label>
          <select value={form.category} onChange={set('category')}>
            {SPENDING_CATEGORIES.filter((c) => c.id !== 'transfers').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        <div className="form-group"><label>Starting (YYYY-MM)</label><input type="month" placeholder="2026-01" value={form.since} onChange={set('since')} /></div>
        <div className="form-group">
          <label>Shows in your bank as (optional)</label>
          <input value={form.keywords} onChange={set('keywords')} placeholder="words from the charge, comma-separated" />
        </div>
      </div>
      <label className="cal-toggle bill-varies"><input type="checkbox" checked={form.varies} onChange={set('varies')} /> The amount varies</label>
      <div className="data-actions">
        <button className="btn-primary" disabled={!valid} onClick={save}>{bill ? 'Save Bill' : 'Add Bill'}</button>
        <button className="btn-secondary" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

export default function BillsCalendar({ data, addBill, updateBill, deleteBill }) {
  const today = todayISO();
  const current = currentMonth();
  const first = addMonths(current, -MONTHS_BACK);
  const last = addMonths(current, MONTHS_AHEAD);
  const [params, setParams] = useSearchParams();
  const asked = params.get('month');
  const month = asked && MONTH.test(asked) && asked >= first && asked <= last ? asked : current;
  const months = useMemo(() => Array.from({ length: MONTHS_BACK + MONTHS_AHEAD + 1 }, (_, i) => addMonths(first, i)), [first]);
  // Other purchases and other income on or off, kept in the address (?purchases=1, ?income=1) so they stay on from
  // month to month
  const showPurchases = params.get('purchases') === '1';
  const showIncome = params.get('income') === '1';
  const [selected, setSelected] = useState(null);
  // The bill being added ('new') or edited (its id)
  const [billForm, setBillForm] = useState(null);

  const transactions = data.transactions;
  const subscriptions = data.subscriptions;
  const accounts = data.netWorth?.accounts;
  const mortgages = data.mortgages;
  const manual = data.bills;
  const bills = useMemo(
    () => billsForMonth(transactions || [], subscriptions || [], month, today, accounts || [], mortgages, manual || []),
    [transactions, subscriptions, month, today, accounts, mortgages, manual]
  );
  const paychecks = useMemo(() => paychecksForMonth(transactions || [], month, today), [transactions, month, today]);
  const purchases = useMemo(
    () => (showPurchases ? otherPurchases(transactions || [], month, today, bills) : []),
    [showPurchases, transactions, month, today, bills]
  );
  const gains = useMemo(
    () => (showIncome ? otherIncome(transactions || [], month, today, paychecks) : []),
    [showIncome, transactions, month, today, paychecks]
  );
  // On each day: paychecks, other income, bills, then other purchases
  const order = (e) => (e.income ? 0 : e.otherIncome ? 1 : e.purchase ? 3 : 2);
  const entries = useMemo(
    () => [...paychecks, ...gains, ...bills, ...purchases].sort((a, b) => a.date.localeCompare(b.date) || order(a) - order(b)),
    [paychecks, gains, bills, purchases]
  );
  const byDay = useMemo(() => {
    const map = new Map();
    for (const e of entries) map.set(e.date, [...(map.get(e.date) || []), e]);
    return map;
  }, [entries]);
  const totals = monthTotals(bills);
  const payTotal = sumAmounts(paychecks);
  const received = paychecks.filter((p) => p.status === 'received').length;
  const day = selected?.startsWith(month) ? selected : null;
  const dates = day ? [day] : [...byDay.keys()];

  const purchaseTotal = sumAmounts(purchases);
  const gainTotal = sumAmounts(gains);
  const setView = (changes) => {
    const v = { month, purchases: showPurchases, income: showIncome, ...changes };
    setParams({ ...(v.month !== current && { month: v.month }), ...(v.purchases && { purchases: '1' }), ...(v.income && { income: '1' }) });
  };
  const go = (m) => {
    setSelected(null);
    setView({ month: m });
  };

  return (
    <div className="page bills-calendar">
      <div className="page-header">
        <div>
          <h2>Bills Calendar</h2>
          <p className="page-subtitle">The days recurring charges and paychecks land on</p>
        </div>
        <div className="page-header-actions">
          <button className="btn-secondary month-step" aria-label="Previous month" disabled={month <= first} onClick={() => go(addMonths(month, -1))}>‹</button>
          <select className="month-select" aria-label="Month" value={month} onChange={(e) => go(e.target.value)}>
            {months.map((m) => <option key={m} value={m}>{formatMonth(m)}</option>)}
          </select>
          <button className="btn-secondary month-step" aria-label="Next month" disabled={month >= last} onClick={() => go(addMonths(month, 1))}>›</button>
        </div>
      </div>

      <div className="summary-grid cal-summary">
        <SummaryCard
          label="Bills This Month"
          value={whole(totals.total)}
          accent
          note={`${plural(bills.filter(counts).length, 'bill')}${month <= current && totals.charged > 0 ? `, ${whole(totals.charged)} charged${month === current ? ' so far' : ''}` : ''}`}
        />
        {month >= current && <SummaryCard label="Still to Come" value={whole(totals.toCome)} note={plural(totals.toComeCount, 'bill')} />}
        {showPurchases ? (
          <SummaryCard
            label="Other Purchases"
            value={whole(purchaseTotal)}
            note={month > current ? 'none yet' : `${plural(purchases.length, 'purchase')}${month === current ? ' so far' : ''}`}
          />
        ) : (
          <SummaryCard
            label="Biggest Day"
            value={totals.biggestDay ? whole(totals.biggestDay.amount) : '-'}
            note={totals.biggestDay ? dayLabel(totals.biggestDay.date) : null}
          />
        )}
        {paychecks.length > 0 && (
          <SummaryCard
            label="Paychecks"
            value={whole(payTotal)}
            tone="good"
            note={`${plural(paychecks.length, 'payday')}${received && received < paychecks.length ? `, ${received} received` : ''} · `
              + `${whole(Math.abs(payTotal - totals.total))} ${payTotal >= totals.total ? 'more' : 'less'} than bills`}
          />
        )}
        {showIncome && (
          <SummaryCard
            label="Other Income"
            value={whole(gainTotal)}
            tone={gainTotal > 0 ? 'good' : undefined}
            note={month > current ? 'none yet' : `${plural(gains.length, 'deposit')}${month === current ? ' so far' : ''}`}
          />
        )}
      </div>

      <div className="card">
        <div className="cal-toggles">
          <label className="cal-toggle">
            <input type="checkbox" checked={showPurchases} onChange={(e) => setView({ purchases: e.target.checked })} />
            Show other purchases
          </label>
          <label className="cal-toggle">
            <input type="checkbox" checked={showIncome} onChange={(e) => setView({ income: e.target.checked })} />
            Show other income
          </label>
        </div>
        <div className="cal-head" aria-hidden="true">{WEEKDAYS.map((w) => <span key={w}>{w}</span>)}</div>
        {calendarWeeks(month).map((week) => (
          <div key={week.find(Boolean)} className="cal-week">
            {week.map((date, i) => {
              if (!date) return <span key={`blank-${i}`} className="cal-day empty" />;
              const dayEntries = byDay.get(date) || [];
              const dayMain = dayEntries.filter((e) => !e.purchase && !e.otherIncome);
              const dayBuys = dayEntries.filter((e) => e.purchase);
              const dayGains = dayEntries.filter((e) => e.otherIncome);
              const cameIn = sumAmounts(dayMain.filter((e) => e.income)) + sumAmounts(dayGains);
              const dayBills = dayMain.filter((e) => !e.income && counts(e));
              const dayPay = dayMain.filter((e) => e.income);
              const spent = sumAmounts(dayBills) + sumAmounts(dayBuys);
              const label = [
                dayPay.length && `paycheck ${whole(sumAmounts(dayPay))}`,
                dayBills.length && `${plural(dayBills.length, 'bill')}, ${whole(sumAmounts(dayBills))}`,
                dayGains.length && `other income ${whole(sumAmounts(dayGains))}`,
                dayBuys.length && `${plural(dayBuys.length, 'other purchase')}, ${whole(sumAmounts(dayBuys))}`,
              ].filter(Boolean).join('; ');
              const classes = ['cal-day', date === today && 'today', day === date && 'selected', dayEntries.length > 0 && 'has-bills'].filter(Boolean).join(' ');
              return (
                <button
                  key={date}
                  className={classes}
                  disabled={!dayEntries.length}
                  aria-label={label ? `${dayLabel(date)}: ${label}` : dayLabel(date)}
                  onClick={() => setSelected((s) => (s === date ? null : date))}
                >
                  <span className="cal-num">{Number(date.slice(8, 10))}</span>
                  <span className="cal-bills">
                    {dayMain.slice(0, 3).map((e) => (
                      <span key={e.key} className={`cal-bill ${e.status} ${e.income ? 'cal-pay' : ''}`} style={{ borderLeftColor: colorOf(e) }}>
                        <span className="cal-name">{e.name}</span>
                        <span className="cal-amt">{e.income ? '+' : ''}{whole(e.amount)}</span>
                      </span>
                    ))}
                    {dayMain.length > 3 && <span className="cal-more">+{dayMain.length - 3} more</span>}
                    {dayGains.length > 0 && (
                      <span className="cal-bill cal-gains">
                        <span className="cal-name">{dayGains.length === 1 ? dayGains[0].name : plural(dayGains.length, 'deposit')}</span>
                        <span className="cal-amt">+{whole(sumAmounts(dayGains))}</span>
                      </span>
                    )}
                    {dayBuys.length > 0 && (
                      <span className="cal-bill cal-buys">
                        <span className="cal-name">{plural(dayBuys.length, 'purchase')}</span>
                        <span className="cal-amt">{whole(sumAmounts(dayBuys))}</span>
                      </span>
                    )}
                  </span>
                  {dayEntries.length > 0 && (
                    <>
                      <span className="cal-dots">
                        {dayMain.map((e) => <span key={e.key} className={`cal-dot ${e.status}`} style={{ background: colorOf(e) }} />)}
                        {dayGains.length > 0 && <span className="cal-dot cal-gains-dot" />}
                        {dayBuys.length > 0 && <span className="cal-dot cal-buys-dot" />}
                      </span>
                      {cameIn > 0 && <span className="cal-income">+{whole(cameIn)}</span>}
                      {spent > 0 && <span className="cal-total">{whole(spent)}</span>}
                    </>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="amort-header">
          <h3>{day ? dayLabel(day) : `${showPurchases || showIncome ? 'Everything' : paychecks.length ? 'Bills and Paychecks' : 'Bills'} in ${formatMonth(month)}`}</h3>
          {day && <button className="btn-icon" onClick={() => setSelected(null)}>Show All</button>}
        </div>
        {entries.length === 0 ? (
          <p className="muted">No recurring bills found yet: a bill shows here once it has come on about the same day for three months in a row.</p>
        ) : dates.map((date) => (
          <div key={date} className="cal-group">
            {!day && <div className="cal-group-date">{dayLabel(date)}</div>}
            {(byDay.get(date) || []).map((b) => (
              <div key={b.key} className="item-row">
                <div className="item-main">
                  <div className="item-title"><span className="cal-dot" style={{ background: colorOf(b) }} />{b.name}</div>
                  <div className="item-meta">
                    {[
                      b.income ? b.payer : b.detail || CATEGORY_MAP[b.category]?.name,
                      b.manual && 'from Subscriptions',
                      b.movedFrom && `moved from ${shortDay(b.movedFrom)} (${offDayReason(b.movedFrom)})`,
                      b.paidOn && `paid ${shortDay(b.paidOn)}`,
                      b.forDue && `for the ${shortDay(b.forDue)} due date`,
                    ].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <div className="item-side">
                  <span className={`item-amount ${b.income || b.otherIncome ? 'income' : ''}`}>
                    {b.income || b.otherIncome ? `${b.varies ? 'about ' : ''}+${formatCurrency(b.amount)}` : amountText(b)}
                  </span>
                  {!b.purchase && !b.otherIncome && <span className={`chip ${statusOf(b).tone}`}>{statusOf(b).label}</span>}
                </div>
              </div>
            ))}
          </div>
        ))}
        <p className="muted settings-help mt-12">
          Bills are charges from the same place on about the same day in each of the last three full months, plus the quarterly and yearly
          subscriptions on the Subscriptions page. One stops showing once a full month goes by without it. A bill due on a weekend or bank
          holiday moves the way it has before from the account it&apos;s paid from (bank accounts to the next business day if it never has). A
          mortgage shows on its due date, and each payment on the day you made it (matched by the loan&apos;s payment keywords); a due date
          you paid ahead isn&apos;t counted again. Paychecks come from your employer&apos;s deposits (Salary from whoever deposited most often
          lately) on the schedule they follow, a day early when payday is a weekend or bank holiday; they aren&apos;t in the bill totals. Other
          purchases are everything else you spent, and other income everything else that came in (interest, refunds, bonuses), transfers
          left out of both.
        </p>
      </div>
      <div className="card">
        <h3>Bills You Set Up</h3>
        <p className="muted settings-help">
          For a bill the calendar can&apos;t learn from your charges, like one someone else used to pay, or one you pay by hand on no set day. It
          shows on its due day each month, as paid once a payment matching how it shows in your bank (at least half the amount) comes in.
        </p>
        {(manual || []).map((b) => (billForm === b.id ? (
          <BillForm key={b.id} bill={b} onSave={(changes) => { updateBill(b.id, changes); setBillForm(null); }} onCancel={() => setBillForm(null)} />
        ) : (
          <div key={b.id} className="item-row">
            <div className="item-main">
              <div className="item-title"><span className="cal-dot" style={{ background: colorOf(b) }} />{b.name}</div>
              <div className="item-meta">
                {[
                  `due the ${ordinal(b.day)} every month`,
                  b.since && `from ${formatShortMonth(b.since)}`,
                  b.keywords?.length ? `matches ${b.keywords.map((k) => `\u201c${k}\u201d`).join(', ')}` : 'no bank text, so payments aren\u2019t matched',
                ].filter(Boolean).join(' · ')}
              </div>
            </div>
            <div className="item-side">
              <span className="item-amount">{b.varies ? 'about ' : ''}{formatCurrency(b.amount)}</span>
              <span className="bill-actions">
                <button className="btn-icon" onClick={() => setBillForm(b.id)}>Edit</button>
                <ConfirmButton label="Delete" confirmLabel="Delete bill?" className="btn-icon danger" onConfirm={() => deleteBill(b.id)} />
              </span>
            </div>
          </div>
        )))}
        {billForm === 'new' ? (
          <BillForm onSave={(bill) => { addBill(bill); setBillForm(null); }} onCancel={() => setBillForm(null)} />
        ) : (
          <button className="btn-secondary mt-12" onClick={() => setBillForm('new')}>Add a Bill</button>
        )}
      </div>
    </div>
  );
}

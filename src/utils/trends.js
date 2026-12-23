// Totals per period for the Trends charts. `groupBy` is 'monthly' or 'daily'. With `cumulative`, each
// period holds the running total since the first period instead of its own total.
import { CATEGORIES } from '../constants/categories';
import { addMonths } from './dates';
import { isIncome, isTransfer, roundCents } from './transactions';

const periodOf = (date, groupBy) => (groupBy === 'daily' ? date : date.slice(0, 7));

// Months without any get a row of zeros, so the time axis has no gaps. A mistyped year (0206) isn't filled in.
const MAX_MONTHS = 1200;
function fillMonths(buckets, keys) {
  const labels = Object.keys(buckets).sort();
  const last = labels.at(-1);
  let month = labels[0];
  for (let i = 0; month < last && i < MAX_MONTHS; i++) {
    buckets[month] ??= { label: month, ...Object.fromEntries(keys.map((k) => [k, 0])) };
    month = addMonths(month, 1);
  }
}

function toRows(buckets, keys, { groupBy, cumulative }) {
  if (groupBy === 'monthly') fillMonths(buckets, keys);
  const rows = Object.values(buckets).sort((a, b) => a.label.localeCompare(b.label));
  const running = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const row of rows) {
    for (const k of keys) {
      running[k] += row[k];
      row[k] = roundCents(cumulative ? running[k] : row[k]);
    }
  }
  return rows;
}

// `total` plus one key per category, for the transactions `include` picks (isSpending or isIncome)
export function buildCategoryData(transactions, include, { groupBy, cumulative = false }) {
  const keys = ['total', ...CATEGORIES.map((c) => c.id)];
  const buckets = {};
  for (const tx of transactions) {
    if (!tx.date || !include(tx)) continue;
    const label = periodOf(tx.date, groupBy);
    buckets[label] ??= { label, ...Object.fromEntries(keys.map((k) => [k, 0])) };
    buckets[label][tx.category] = (buckets[label][tx.category] || 0) + tx.amount;
    buckets[label].total += tx.amount;
  }
  return toRows(buckets, keys, { groupBy, cumulative });
}

// Income, spending and net (income − spending); transfers are neither
export function buildNetData(transactions, { groupBy, cumulative = false }) {
  const buckets = {};
  for (const tx of transactions) {
    if (!tx.date || isTransfer(tx)) continue;
    const label = periodOf(tx.date, groupBy);
    buckets[label] ??= { label, income: 0, spending: 0 };
    buckets[label][isIncome(tx) ? 'income' : 'spending'] += tx.amount;
  }
  return toRows(buckets, ['income', 'spending'], { groupBy, cumulative })
    .map((row) => ({ ...row, net: roundCents(row.income - row.spending) }));
}

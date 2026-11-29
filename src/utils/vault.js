// Family document vault: what kinds of documents there are (ID documents are never sent to Claude), finding documents
// by keyword, expiring IDs, and what a question to Claude is answered from. Each document's description is encrypted
// in data.vault.documents (src/utils/vaultCrypto.js); these work on the decrypted descriptions, in the browser.
import { addDays, daysBetween } from './dates';
import { redactDeep } from './redact';

export const VAULT_KINDS = [
  { id: 'birth_certificate', name: 'Birth certificate', id_document: true },
  { id: 'social_security', name: 'Social Security card', id_document: true },
  { id: 'passport', name: 'Passport', id_document: true },
  { id: 'drivers_license', name: "Driver's license or state ID", id_document: true },
  { id: 'other_id', name: 'Other ID document', id_document: true },
  { id: 'account_statement', name: 'Account statement' },
  { id: 'insurance', name: 'Insurance' },
  { id: 'tax', name: 'Tax document' },
  { id: 'medical', name: 'Medical' },
  { id: 'legal', name: 'Legal (will, deed, power of attorney)' },
  { id: 'home', name: 'Home' },
  { id: 'vehicle', name: 'Vehicle' },
  { id: 'school', name: 'School' },
  { id: 'other', name: 'Other' },
];
export const KIND_NAME = Object.fromEntries(VAULT_KINDS.map((k) => [k.id, k.name]));
// IDs are never sent to Claude; the server refuses them too (server/vaultApi.js keeps its own copy of this list)
export const ID_KINDS = VAULT_KINDS.filter((k) => k.id_document).map((k) => k.id);
export const isIdKind = (kind) => ID_KINDS.includes(kind);

// IDs worth renewing within this many days of expiring (a passport renewal takes weeks)
export const EXPIRING_DAYS = 180;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const textOf = (d) => [d.title, KIND_NAME[d.kind], d.person, d.issuer, d.date, d.expires, d.summary, ...(d.facts || []), d.notes].join(' ');

// Documents with every word of the query somewhere in their description (prefix matches count: "pass" finds passports),
// newest first
export function searchDocuments(docs, query) {
  const q = words(query);
  const byDate = [...docs].sort((a, b) => (b.date || b.addedAt || '').localeCompare(a.date || a.addedAt || ''));
  if (!q.length) return byDate;
  return byDate.filter((d) => {
    const w = words(textOf(d));
    return q.every((term) => w.some((x) => x.startsWith(term)));
  });
}

// Documents with an expiry date that has passed or comes within EXPIRING_DAYS, soonest first
export function expiringDocuments(docs, today) {
  const until = addDays(today, EXPIRING_DAYS);
  return docs
    .filter((d) => ISO.test(d.expires || '') && d.expires <= until)
    .map((d) => ({ ...d, daysLeft: daysBetween(today, d.expires) }))
    .sort((a, b) => a.expires.localeCompare(b.expires));
}

// What Claude answers a question from: each document's description (never the file), numbers removed again in case
// one was typed into a note. Each is referred to as D1, D2…, in the order given (refFor maps them back): the documents'
// own ids are long digit runs that the number removal would erase.
export const refFor = (index) => `D${index + 1}`;
export function askDocuments(docs) {
  return docs.map((d, i) => ({ id: refFor(i), ...redactDeep({
    title: d.title, kind: KIND_NAME[d.kind] || d.kind, person: d.person || null, issuer: d.issuer || null,
    date: d.date || null, expires: d.expires || null, summary: d.summary || null, facts: d.facts?.length ? d.facts : null, notes: d.notes || null,
  }) }));
}

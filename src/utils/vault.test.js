import { describe, it, expect } from 'vitest';
import { redactDeep, redactNumbers } from './redact';
import { askDocuments, expiringDocuments, isIdKind, searchDocuments } from './vault';
import { MIN_PASSPHRASE, changePassphrase, createVault, decryptBytes, decryptJson, encryptBytes, encryptJson, unlockVault } from './vaultCrypto';

const FAST = { iterations: 1000 }; // the real 600,000 only slows tests down

describe('removing numbers', () => {
  it('removes SSNs, long digit runs and card-style groups, and keeps dates, amounts and masked numbers', () => {
    expect(redactNumbers('SSN 123-45-6789 on file')).toBe('SSN [number removed] on file');
    expect(redactNumbers('Account 1234567890123.')).toBe('Account [number removed].');
    expect(redactNumbers('Card 1234 5678 9012 3456')).toBe('Card [number removed]');
    expect(redactNumbers('Balance $1,234,567.89 on 2026-11-20 for account ••1234, 1234567.89 total')).toBe('Balance $1,234,567.89 on 2026-11-20 for account ••1234, 1234567.89 total');
    expect(redactNumbers('Member ID 9876543')).toBe('Member ID [number removed]');
    for (const text of ['SSN 123456789, issued 1990', 'SSN 123 45 6789', 'Card 3712 345678 90123', 'Account 1-234-5678-9012', 'Acct No.123456789', 'SSN123-45-6789', '12345678,87654321']) {
      expect(redactNumbers(text).replace(' 1990', ''), text).not.toMatch(/\d{2}/);
      expect(redactNumbers(text), text).toContain('[number removed]');
    }
    expect(redactNumbers('Paid $1234567 on 11/20/2026, call 555-010-1234')).toBe('Paid $1234567 on 11/20/2026, call 555-010-1234');
    expect(redactDeep({ a: ['x 1234567', 2], b: { c: '123-45-6789' } })).toEqual({ a: ['x [number removed]', 2], b: { c: '[number removed]' } });
  });
});

describe('the vault key', () => {
  it('encrypts files and descriptions so only the passphrase opens them', async () => {
    const { header, key } = await createVault('correct horse battery', FAST);
    expect(Object.keys(header).sort()).toEqual(['iterations', 'salt', 'wrappedKey']);
    const bytes = new TextEncoder().encode('%PDF-1.7 a family document');
    const sealed = await encryptBytes(key, bytes);
    expect(sealed.length).toBe(bytes.length + 12 + 16); // IV and GCM tag
    expect(new TextDecoder().decode(sealed)).not.toContain('family');
    const again = await unlockVault(header, 'correct horse battery');
    expect(new TextDecoder().decode(await decryptBytes(again, sealed))).toBe('%PDF-1.7 a family document');
    const text = await encryptJson(key, { title: 'Birth certificate', person: 'Pat' });
    expect(text).not.toContain('Birth');
    expect(await decryptJson(again, text)).toEqual({ title: 'Birth certificate', person: 'Pat' });
  });

  it('refuses a wrong passphrase, a short one, and a tampered file', async () => {
    const { header, key } = await createVault('correct horse battery', FAST);
    await expect(unlockVault(header, 'wrong horse battery')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    await expect(createVault('short', FAST)).rejects.toMatchObject({ code: 'WEAK_PASSPHRASE' });
    expect(MIN_PASSPHRASE).toBe(12);
    const sealed = await encryptBytes(key, new Uint8Array([1, 2, 3]));
    sealed[20] ^= 1;
    await expect(decryptBytes(key, sealed)).rejects.toThrow();
    // Two encryptions of the same bytes differ (a fresh IV each time)
    const a = await encryptJson(key, 'same');
    expect(await encryptJson(key, 'same')).not.toBe(a);
  });

  it('changes the passphrase without re-encrypting anything', async () => {
    const { header, key } = await createVault('correct horse battery', FAST);
    const text = await encryptJson(key, { title: 'Deed' });
    await expect(changePassphrase(header, 'not it at all', 'a brand new passphrase')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    const next = await changePassphrase(header, 'correct horse battery', 'a brand new passphrase');
    await expect(unlockVault(next, 'correct horse battery')).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' });
    expect(await decryptJson(await unlockVault(next, 'a brand new passphrase'), text)).toEqual({ title: 'Deed' });
  });
});

describe('finding documents', () => {
  const docs = [
    { id: 'd1', title: 'Birth certificate', kind: 'birth_certificate', person: 'Son', date: '2025-06-01' },
    { id: 'd2', title: '529 statement Q3', kind: 'account_statement', issuer: 'Example 529 Plan', date: '2026-09-30', facts: ['Balance $5,200'] },
    { id: 'd3', title: 'Passport', kind: 'passport', person: 'Pat', expires: '2027-03-01', notes: 'Number 123456789 in the safe' },
    { id: 'd4', title: "Driver's license", kind: 'drivers_license', person: 'Pat', expires: '2030-01-01' },
  ];

  it('searches every word of the description, prefixes included, newest first', () => {
    expect(searchDocuments(docs, 'son birth').map((d) => d.id)).toEqual(['d1']);
    expect(searchDocuments(docs, '529 bal').map((d) => d.id)).toEqual(['d2']);
    expect(searchDocuments(docs, 'pat').map((d) => d.id)).toEqual(['d3', 'd4']);
    expect(searchDocuments(docs, '').map((d) => d.id)).toEqual(['d2', 'd1', 'd3', 'd4']);
  });

  it('lists IDs expiring within six months, and marks ID kinds', () => {
    expect(expiringDocuments(docs, '2026-11-29').map((d) => [d.id, d.daysLeft])).toEqual([['d3', 92]]);
    expect(isIdKind('passport')).toBe(true);
    expect(isIdKind('account_statement')).toBe(false);
  });

  it('gives Claude descriptions only, with numbers removed', () => {
    const asked = askDocuments(docs);
    expect(asked[2]).toMatchObject({ id: 'D3', kind: 'Passport', notes: 'Number [number removed] in the safe' });
    expect(askDocuments([{ id: 'vdoc_1795926000000_2', title: 'Deed' }])[0].id).toBe('D1');
    expect(JSON.stringify(asked)).not.toContain('123456789');
  });
});

// The document vault's encryption, done in the browser (Web Crypto) so the server and database only ever hold
// ciphertext. A passphrase derives a key-encryption key (PBKDF2-SHA-256); it unwraps a random 256-bit vault key
// (AES-GCM), which encrypts each file and each document's description (AES-GCM, a fresh 96-bit IV every time).
// Changing the passphrase rewraps the vault key; nothing else is re-encrypted. A lost passphrase can't be recovered.

export const PBKDF2_ITERATIONS = 600000; // OWASP's 2023 figure for PBKDF2-HMAC-SHA256
export const MIN_PASSPHRASE = 12;
const IV_BYTES = 12;

export class VaultError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const subtle = () => {
  if (!globalThis.crypto?.subtle) {
    throw new VaultError('NO_CRYPTO', 'This browser can only use the vault over HTTPS or on localhost (open MoneyLens at its https:// address).');
  }
  return globalThis.crypto.subtle;
};
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const toBase64 = (bytes) => {
  let s = '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function passphraseKey(passphrase, salt, iterations) {
  const material = await subtle().importKey('raw', new TextEncoder().encode(passphrase.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

const importVaultKey = (raw) => subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

// iv || ciphertext (with GCM's tag)
async function seal(key, bytes) {
  const iv = randomBytes(IV_BYTES);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return out;
}
async function open(key, sealed) {
  const b = sealed instanceof Uint8Array ? sealed : new Uint8Array(sealed);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: b.subarray(0, IV_BYTES) }, key, b.subarray(IV_BYTES)));
}

async function wrap(rawKey, passphrase, iterations) {
  const salt = randomBytes(16);
  const kek = await passphraseKey(passphrase, salt, iterations);
  return { salt: toBase64(salt), iterations, wrappedKey: toBase64(await seal(kek, rawKey)) };
}

// A new vault: { header (to store: salt, iterations, wrappedKey), key (the unlocked vault key, kept in memory) }
export async function createVault(passphrase, { iterations = PBKDF2_ITERATIONS } = {}) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE) {
    throw new VaultError('WEAK_PASSPHRASE', `Use at least ${MIN_PASSPHRASE} characters: a few random words work well.`);
  }
  const raw = randomBytes(32);
  const header = await wrap(raw, passphrase, iterations);
  return { header, key: await importVaultKey(raw) };
}

// The vault key from the stored header and the passphrase; WRONG_PASSPHRASE when it doesn't open
export async function unlockVault(header, passphrase) {
  const kek = await passphraseKey(passphrase, fromBase64(header.salt), header.iterations);
  let raw;
  try {
    raw = await open(kek, fromBase64(header.wrappedKey));
  } catch {
    throw new VaultError('WRONG_PASSPHRASE', "That passphrase doesn't open the vault.");
  }
  return importVaultKey(raw);
}

// A new header for a new passphrase, after checking the current one (the vault key stays the same)
export async function changePassphrase(header, current, next) {
  const kek = await passphraseKey(current, fromBase64(header.salt), header.iterations);
  let raw;
  try {
    raw = await open(kek, fromBase64(header.wrappedKey));
  } catch {
    throw new VaultError('WRONG_PASSPHRASE', "The current passphrase isn't right.");
  }
  if (typeof next !== 'string' || next.length < MIN_PASSPHRASE) throw new VaultError('WEAK_PASSPHRASE', `Use at least ${MIN_PASSPHRASE} characters.`);
  return wrap(raw, next, header.iterations);
}

export const encryptBytes = (key, bytes) => seal(key, bytes);
export const decryptBytes = (key, sealed) => open(key, sealed);
export const encryptJson = async (key, value) => toBase64(await seal(key, new TextEncoder().encode(JSON.stringify(value))));
export const decryptJson = async (key, text) => JSON.parse(new TextDecoder().decode(await open(key, fromBase64(text))));

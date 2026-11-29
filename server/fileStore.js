// Uploaded files (photos and PDFs) in a table of MoneyLens's database: HSA receipts and insurance policy documents.
// Each feature keeps its files in its own table; the details live in the app's data, which names each file's id.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ApiError } from './http.js';

// What can be stored and read: what Claude accepts as images, plus PDFs
export const FILE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'];
export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_BODY_BYTES = 22 * 1024 * 1024; // a 15 MB file as base64, plus the JSON around it

// The first bytes of each type, so a file can't be stored under a type it isn't
const SIGNATURES = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/gif': (b) => b.subarray(0, 4).toString('latin1') === 'GIF8',
  'image/webp': (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

// file: a path, or ':memory:' for tests. `table` is the feature's own table in the shared database file.
export async function openFileStore(file, table, { now = () => new Date() } = {}) {
  if (!/^[a-z_]+$/.test(table)) throw new Error(`Bad table name "${table}"`);
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:' && !existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, '', { mode: 0o600 });
  }
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL
    )`);
  const insert = db.prepare(`INSERT INTO ${table} (id, name, mime, data, created_at) VALUES (?, ?, ?, ?, ?)`);
  const select = db.prepare(`SELECT id, name, mime, data FROM ${table} WHERE id = ?`);
  const drop = db.prepare(`DELETE FROM ${table} WHERE id = ?`);
  return {
    add(name, mime, bytes) {
      const id = `file_${randomUUID()}`;
      insert.run(id, name, mime, bytes, now().toISOString());
      return id;
    },
    get: (id) => select.get(id) || null,
    remove: (id) => drop.run(id).changes > 0,
    close: () => db.close(),
  };
}

// A stored file as Claude message content: a PDF as a document, a photo as an image
export function fileContent(file) {
  const source = { type: 'base64', media_type: file.mime, data: Buffer.from(file.data).toString('base64') };
  return file.mime === 'application/pdf' ? { type: 'document', source } : { type: 'image', source };
}

const cleanName = (name, fallback) => (typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : fallback);

// A photo's or PDF's bytes from an upload's { mime, data (base64) }, after checking the type, the size and that the
// bytes are what the type says; `plural` names what's uploaded in the messages ("Receipts")
export function checkedBytes({ mime, data }, plural) {
  if (!FILE_TYPES.includes(mime)) throw new ApiError('UNSUPPORTED_TYPE', `${plural} can be JPEG, PNG, WebP or GIF photos, or PDFs.`, 415);
  if (typeof data !== 'string' || !data) throw new ApiError('BAD_REQUEST', 'data (base64) is required.');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > MAX_FILE_BYTES) throw new ApiError('TOO_LARGE', `${plural} can be up to 15 MB.`, 413);
  if (!SIGNATURES[mime](bytes)) throw new ApiError('UNSUPPORTED_TYPE', `That file isn't a ${mime.split('/')[1].toUpperCase()}.`, 415);
  return bytes;
}

// The upload, file and delete actions of an API over `store`, and `fileOf` for its other actions. `plural` and
// `singular` name what's stored in the messages ("Receipts", "receipt").
export function fileActions(store, { plural, singular }) {
  const fileOf = (fileId) => {
    const file = typeof fileId === 'string' ? store.get(fileId) : null;
    if (!file) throw new ApiError('NOT_FOUND', `That ${singular} file is not stored here.`, 404);
    return file;
  };
  return {
    fileOf,
    actions: {
      upload({ name, mime, data }) {
        return { fileId: store.add(cleanName(name, singular), mime, checkedBytes({ mime, data }, plural)) };
      },
      file({ fileId }) {
        const file = fileOf(fileId);
        return { name: file.name, mime: file.mime, data: Buffer.from(file.data).toString('base64') };
      },
      delete({ fileId }) {
        return { ok: typeof fileId === 'string' && store.remove(fileId) };
      },
    },
  };
}

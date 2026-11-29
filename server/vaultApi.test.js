import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { MODEL } from './anthropic.js';
import { ID_KINDS, OTHER_KINDS, createVaultClaude, createVaultHandler, openVaultStore } from './vaultApi.js';
import { ID_KINDS as PAGE_ID_KINDS, VAULT_KINDS } from '../src/utils/vault.js';

function request(handler, action, body = {}, { headers = {} } = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  Object.assign(req, {
    method: 'POST',
    url: `/${action}`,
    headers: { host: 'localhost:5173', origin: 'http://localhost:5173', 'content-type': 'application/json', ...headers },
  });
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(text) { resolve({ status: this.statusCode, body: JSON.parse(text) }); },
    };
    handler(req, res);
  });
}

const PDF = Buffer.from('%PDF-1.7\nfake statement');
const SEALED = Buffer.alloc(64, 7); // stands in for ciphertext
const b64 = (buf) => buf.toString('base64');

let store;
beforeEach(async () => {
  store = await openVaultStore(':memory:');
});
afterEach(() => store.close());

describe('vault API', () => {
  it('keeps the same ID kinds as the page', () => {
    expect(ID_KINDS).toEqual(PAGE_ID_KINDS);
    expect([...ID_KINDS, ...OTHER_KINDS].sort()).toEqual(VAULT_KINDS.map((k) => k.id).sort());
  });

  it('stores and returns encrypted files as opaque bytes', async () => {
    const handler = createVaultHandler({ store });
    const up = await request(handler, 'upload', { data: b64(SEALED) });
    expect(up.body.fileId).toMatch(/^file_/);
    expect((await request(handler, 'file', { fileId: up.body.fileId })).body).toEqual({ data: b64(SEALED) });
    expect((await request(handler, 'upload', { data: b64(Buffer.alloc(10)) })).status).toBe(400);
    expect((await request(handler, 'delete', { fileId: up.body.fileId })).body).toEqual({ ok: true });
    expect((await request(handler, 'file', { fileId: up.body.fileId })).status).toBe(404);
  });

  it('never sends an ID document to Claude, and checks the file and the question', async () => {
    const calls = [];
    const claude = {
      describe: async (file) => { calls.push(file.mime); return { title: 'Statement', model: MODEL }; },
      ask: async (question, docs) => { calls.push(question, docs); return { answer: 'In the 529 statement.', documentIds: ['d1'], model: MODEL }; },
    };
    const handler = createVaultHandler({ store, claude });
    for (const kind of ID_KINDS) {
      const res = await request(handler, 'describe', { kind, mime: 'application/pdf', data: b64(PDF) });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('ID_DOCUMENT');
    }
    expect((await request(handler, 'describe', { kind: 'nonsense', mime: 'application/pdf', data: b64(PDF) })).status).toBe(400);
    expect((await request(handler, 'describe', { kind: 'account_statement', mime: 'application/pdf', data: b64(SEALED) })).status).toBe(415);
    expect((await request(handler, 'describe', { kind: 'account_statement', mime: 'application/pdf', data: b64(PDF) })).body.title).toBe('Statement');
    expect(calls).toEqual(['application/pdf']);

    const docs = [{ id: 'd1', title: '529 statement', notes: 'account 1234567890123' }];
    expect((await request(handler, 'ask', { question: '  What is the 529 balance? ', documents: docs })).body.answer).toBe('In the 529 statement.');
    expect(calls[1]).toBe('What is the 529 balance?');
    expect(calls[2][0].notes).toBe('account [number removed]');
    expect((await request(handler, 'ask', { question: '', documents: docs })).status).toBe(400);
    expect((await request(handler, 'ask', { question: 'x'.repeat(1001), documents: docs })).status).toBe(400);
  });

  it('without Claude, still stores files and refuses only describe and ask', async () => {
    const handler = createVaultHandler({ store });
    expect((await request(handler, 'status')).body).toMatchObject({ writing: false });
    expect((await request(handler, 'upload', { data: b64(SEALED) })).status).toBe(200);
    expect((await request(handler, 'describe', { kind: 'tax', mime: 'application/pdf', data: b64(PDF) })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(handler, 'status', {}, { headers: { host: 'evil.example' } })).status).toBe(403);
  });
});

describe('Claude for the vault', () => {
  it('removes numbers from what Claude returns', async () => {
    const result = { title: 'Statement', kind: 'account_statement', person: '', issuer: 'Example Bank', date: '2026-09-30', expires: '', summary: 'Account 123456789 had $5,200.', facts: ['SSN 123-45-6789'] };
    const client = { beta: { messages: { parse: async () => ({ stop_reason: 'end_turn', parsed_output: result, model: MODEL }) } } };
    const claude = await createVaultClaude({ client });
    const out = await claude.describe({ mime: 'application/pdf', data: PDF });
    expect(out.summary).toBe('Account [number removed] had $5,200.');
    expect(out.facts).toEqual(['SSN [number removed]']);
  });
});

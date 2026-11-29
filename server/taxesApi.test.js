import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { MODEL } from './anthropic.js';
import { createTaxClaude, createTaxesHandler, openTaxStore } from './taxesApi.js';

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

const PDF = Buffer.from('%PDF-1.7\nfake W-2');
const b64 = (buf) => buf.toString('base64');
const FORM = { form: 'W-2', taxYear: 2026, payer: 'Example Employer', wages: 90000, federalWithheld: 9000, box12: [{ code: 'D', amount: 7000 }], notes: '' };
const EXPLAINED = { summary: 'A small refund.', suggestions: [{ title: 'Keep it', detail: 'Withholding is about right.' }] };
const FACTS = { year: 2026, federal: { total: 9000 } };

let store;
beforeEach(async () => {
  store = await openTaxStore(':memory:');
});
afterEach(() => store.close());

describe('taxes API', () => {
  it('stores tax forms with the shared checks, and refuses Claude actions without a key', async () => {
    const handler = createTaxesHandler({ store });
    const up = await request(handler, 'upload', { name: 'w2.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect(up.body.fileId).toMatch(/^file_/);
    expect((await request(handler, 'file', { fileId: up.body.fileId })).body.name).toBe('w2.pdf');
    expect((await request(handler, 'upload', { name: 'a.txt', mime: 'text/plain', data: b64(PDF) })).body.error.message).toBe('Tax forms can be JPEG, PNG, WebP or GIF photos, or PDFs.');
    expect((await request(handler, 'status')).body).toMatchObject({ writing: false });
    expect((await request(handler, 'read', { fileId: up.body.fileId })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(handler, 'explain', { facts: FACTS })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(handler, 'delete', { fileId: up.body.fileId })).body).toEqual({ ok: true });
  });

  it('reads forms and explains estimates with Claude, checking the facts first; explaining works without the database', async () => {
    const claude = { read: async () => ({ ...FORM, model: MODEL }), explain: async () => ({ ...EXPLAINED, model: MODEL }) };
    const handler = createTaxesHandler({ store, claude });
    const up = await request(handler, 'upload', { name: 'w2.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect((await request(handler, 'read', { fileId: up.body.fileId })).body).toEqual({ ...FORM, model: MODEL });
    expect((await request(handler, 'explain', { facts: FACTS })).body).toEqual({ ...EXPLAINED, model: MODEL });
    expect((await request(handler, 'explain', { facts: { year: '2026' } })).status).toBe(400);
    const noDb = createTaxesHandler({ store: null, openError: new Error('locked'), claude });
    expect((await request(noDb, 'explain', { facts: FACTS })).status).toBe(200);
    expect((await request(noDb, 'upload', { name: 'w2.pdf', mime: 'application/pdf', data: b64(PDF) })).body.error.code).toBe('STORAGE_UNAVAILABLE');
    expect((await request(handler, 'status', {}, { headers: { host: 'evil.example' } })).status).toBe(403);
  });
});

describe('Claude for taxes', () => {
  it('reads a form as a document at low effort, and explains from the facts', async () => {
    const calls = [];
    const client = { beta: { messages: { parse: async (params) => { calls.push(params); return { stop_reason: 'end_turn', parsed_output: FORM, model: MODEL }; } } } };
    const claude = await createTaxClaude({ client });
    expect(await claude.read({ mime: 'application/pdf', data: PDF })).toEqual({ ...FORM, model: MODEL });
    await claude.explain({ ...FACTS, agi: 95000 });
    expect(calls[0].messages[0].content[0].type).toBe('document');
    expect(calls[0].output_config.effort).toBe('low');
    expect(calls[0].system).toMatch(/box 12/);
    expect(calls[1].messages[0].content).toContain('"agi": 95000');
    expect(calls[1].system).toMatch(/W-4 Step 4\(c\)/);
  });
});

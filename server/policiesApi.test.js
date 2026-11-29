import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import { MODEL } from './anthropic.js';
import { createPoliciesHandler, createPolicyClaude, openPolicyStore } from './policiesApi.js';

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

const PDF = Buffer.from('%PDF-1.7\nfake declarations page');
const b64 = (buf) => buf.toString('base64');

const POLICY = {
  kind: 'auto', carrier: 'Example Mutual', termStart: '2026-06-01', termEnd: '2026-12-01', premium: 600,
  covers: '2019 Example Sedan', liabilityLimit: 300000, dwellingLimit: 0, deductible: 500,
  coverages: [{ name: 'Bodily injury', limit: '$100,000/$300,000', deductible: '', premium: 200 }],
  discounts: ['Multi-policy'], notes: '',
};
const REVIEW = { summary: 'Mostly fine.', findings: [{ kind: 'gap', title: 'Liability', detail: 'Low.', policy: 'Auto, Example Mutual' }] };
const MESSAGE = { subject: 'My bill', message: 'Hello,\n…', phoneScript: '- Ask for retention' };

let store;
beforeEach(async () => {
  store = await openPolicyStore(':memory:');
});
afterEach(() => store.close());

describe('policies API', () => {
  it('stores, returns and deletes policy documents, with the same checks as receipts', async () => {
    const handler = createPoliciesHandler({ store });
    const up = await request(handler, 'upload', { name: 'auto.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect(up.body.fileId).toMatch(/^file_/);
    expect((await request(handler, 'file', { fileId: up.body.fileId })).body).toEqual({ name: 'auto.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect((await request(handler, 'delete', { fileId: up.body.fileId })).body).toEqual({ ok: true });
    expect((await request(handler, 'file', { fileId: up.body.fileId })).body.error.message).toBe('That policy document file is not stored here.');
    const wrong = await request(handler, 'upload', { name: 'a.png', mime: 'image/png', data: b64(PDF) });
    expect(wrong.status).toBe(415);
    const text = await request(handler, 'upload', { name: 'a.txt', mime: 'text/plain', data: b64(PDF) });
    expect(text.body.error.message).toBe('Policy documents can be JPEG, PNG, WebP or GIF photos, or PDFs.');
  });

  it("without Claude, says how to set it up and refuses only Claude's actions", async () => {
    const handler = createPoliciesHandler({ store });
    expect((await request(handler, 'status')).body).toMatchObject({ writing: false, model: null });
    const up = await request(handler, 'upload', { name: 'auto.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect(up.status).toBe(200);
    expect((await request(handler, 'read', { fileId: up.body.fileId })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(handler, 'review', { facts: { policies: [] } })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(handler, 'message', { facts: { provider: 'X', goal: 'lower' } })).body.error.code).toBe('NOT_CONFIGURED');
  });

  it('passes files and facts to Claude, and checks the facts first', async () => {
    const seen = [];
    const claude = {
      read: async (file) => { seen.push(['read', file.mime]); return { ...POLICY, model: MODEL }; },
      review: async (facts) => { seen.push(['review', facts.policies.length]); return { ...REVIEW, model: MODEL }; },
      message: async (facts) => { seen.push(['message', facts.goal]); return { ...MESSAGE, model: MODEL }; },
    };
    const handler = createPoliciesHandler({ store, claude });
    expect((await request(handler, 'status')).body).toEqual({ writing: true, model: MODEL, problem: null });
    const up = await request(handler, 'upload', { name: 'auto.pdf', mime: 'application/pdf', data: b64(PDF) });
    expect((await request(handler, 'read', { fileId: up.body.fileId })).body).toEqual({ ...POLICY, model: MODEL });
    expect((await request(handler, 'read', { fileId: 'file_missing' })).status).toBe(404);
    expect((await request(handler, 'review', { facts: { policies: [{}] } })).body).toEqual({ ...REVIEW, model: MODEL });
    expect((await request(handler, 'review', { facts: {} })).status).toBe(400);
    expect((await request(handler, 'message', { facts: { provider: 'Example Internet', goal: 'cancel' } })).body.subject).toBe('My bill');
    expect((await request(handler, 'message', { facts: { provider: 'Example Internet', goal: 'win' } })).status).toBe(400);
    expect(seen).toEqual([['read', 'application/pdf'], ['review', 1], ['message', 'cancel']]);
  });

  it('reviews and drafts messages even when the database is unavailable, but not files', async () => {
    const claude = { review: async () => ({ ...REVIEW, model: MODEL }), message: async () => ({ ...MESSAGE, model: MODEL }) };
    const handler = createPoliciesHandler({ store: null, openError: new Error('disk I/O error'), claude });
    expect((await request(handler, 'review', { facts: { policies: [] } })).status).toBe(200);
    expect((await request(handler, 'upload', { name: 'a.pdf', mime: 'application/pdf', data: b64(PDF) })).body.error.code).toBe('STORAGE_UNAVAILABLE');
  });

  it('answers only localhost and the extra hosts', async () => {
    const handler = createPoliciesHandler({ store, allowedHosts: ['box.example.ts.net'] });
    expect((await request(handler, 'status', {}, { headers: { host: 'evil.example' } })).status).toBe(403);
    expect((await request(handler, '__proto__')).status).toBe(404);
  });
});

describe('Claude for policies', () => {
  const fakeClient = (result) => {
    const calls = [];
    return { calls, client: { beta: { messages: { parse: async (params) => { calls.push(params); return result; } } } } };
  };

  it('reads a declarations page as a document, and sends facts as text for the review and messages', async () => {
    const { calls, client } = fakeClient({ stop_reason: 'end_turn', parsed_output: POLICY, model: MODEL });
    const claude = await createPolicyClaude({ client });
    expect(await claude.read({ mime: 'application/pdf', data: PDF })).toEqual({ ...POLICY, model: MODEL });
    await claude.review({ policies: [{ kind: 'auto' }], netWorth: 100000 });
    await claude.message({ provider: 'Example Internet', goal: 'lower' });
    const [read, review, message] = calls;
    expect(read.messages[0].content[0]).toEqual({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64(PDF) } });
    expect(read.output_config).toMatchObject({ effort: 'low' });
    expect(read.system).toMatch(/declarations pages/);
    expect(review.messages[0].content).toContain('"netWorth": 100000');
    expect(review.system).toMatch(/umbrella/);
    expect(message.messages[0].content).toContain('"goal": "lower"');
    expect(message.system).toMatch(/retention/);
  });

  it('asks for the details by hand when Claude declines', async () => {
    const claude = await createPolicyClaude(fakeClient({ stop_reason: 'refusal', parsed_output: null }));
    await expect(claude.read({ mime: 'application/pdf', data: PDF })).rejects.toMatchObject({ code: 'REFUSED', status: 422 });
  });
});

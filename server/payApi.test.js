import { describe, it, expect } from 'vitest';
import { Readable } from 'node:stream';
import { MODEL } from './anthropic.js';
import { createPayClaude, createPayHandler } from './payApi.js';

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

const LEVELS = [{ id: 'l1', name: 'Engineer I' }, { id: 'l2', name: 'Engineer II', note: '2-5 years' }];
const POSTING = { company: 'Example Corp', title: 'Software Engineer II', statedLevel: 'II', levelId: 'l2', levelReason: 'Asks for 3+ years.', payMin: 100000, payMax: 130000, period: 'year', location: 'Exampletown, ST', workplace: 'hybrid', posted: '2026-11-01', experience: '3+ years', clearance: '', notes: '' };

describe('pay API', () => {
  it('reads pasted postings with the ladder, and keeps the level to one of its ids', async () => {
    const seen = [];
    const claude = { read: async (args) => { seen.push(args); return { ...POSTING, model: MODEL }; } };
    const handler = createPayHandler({ claude });
    const res = await request(handler, 'read', { text: '  Software Engineer II at Example Corp, $100,000-$130,000  ', levels: [...LEVELS, { id: 5 }, 'junk'], today: '2026-11-29T10:00' });
    expect(res.body).toEqual({ ...POSTING, model: MODEL });
    expect(seen[0]).toEqual({ text: 'Software Engineer II at Example Corp, $100,000-$130,000', file: null, levels: LEVELS, today: '2026-11-29' });

    const odd = createPayHandler({ claude: { read: async () => ({ ...POSTING, levelId: 'l9' }) } });
    expect((await request(odd, 'read', { text: 'a posting', levels: LEVELS })).body.levelId).toBe('none');
  });

  it('takes a screenshot or PDF instead, and checks what it gets', async () => {
    const seen = [];
    const handler = createPayHandler({ claude: { read: async (args) => { seen.push(args.file?.mime); return POSTING; } } });
    const pdf = Buffer.from('%PDF-1.7\nposting').toString('base64');
    expect((await request(handler, 'read', { mime: 'application/pdf', data: pdf, levels: LEVELS })).status).toBe(200);
    expect(seen).toEqual(['application/pdf']);
    expect((await request(handler, 'read', { mime: 'application/pdf', data: Buffer.from('not a pdf').toString('base64') })).status).toBe(415);
    expect((await request(handler, 'read', { text: '   ' })).status).toBe(400);
    expect((await request(handler, 'read', { text: 'x'.repeat(30001) })).status).toBe(413);
  });

  it('drafts talking points from facts, and says when Claude is not set up', async () => {
    const handler = createPayHandler({ claude: { talk: async () => ({ summary: 'S', points: ['P'], caution: 'C', model: MODEL }) } });
    expect((await request(handler, 'talk', { facts: { levels: [] } })).body).toMatchObject({ summary: 'S', points: ['P'] });
    expect((await request(handler, 'talk', { facts: {} })).status).toBe(400);
    const off = createPayHandler({});
    expect((await request(off, 'status')).body).toMatchObject({ writing: false });
    expect((await request(off, 'read', { text: 'a posting' })).body.error.code).toBe('NOT_CONFIGURED');
    expect((await request(off, 'status', {}, { headers: { host: 'evil.example' } })).status).toBe(403);
  });
});

describe('Claude for market pay', () => {
  it('sends the ladder and the posting together, and the facts for talking points', async () => {
    const calls = [];
    const client = { beta: { messages: { parse: async (p) => { calls.push(p); return { stop_reason: 'end_turn', parsed_output: POSTING, model: MODEL }; } } } };
    const claude = await createPayClaude({ client });
    await claude.read({ text: 'Engineer II posting', file: null, levels: LEVELS, today: '2026-11-29' });
    await claude.talk({ levels: [], role: { basePay: 105000 } });
    expect(calls[0].messages[0].content[0].text).toContain('"name": "Engineer II"');
    expect(calls[0].messages[0].content[0].text).toContain('<posting>\nEngineer II posting\n</posting>');
    expect(calls[1].messages[0].content).toContain('"basePay": 105000');
    expect(calls[1].system).toMatch(/new hires/);
  });
});

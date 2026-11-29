// Market pay: Claude reads a job posting the user pasted or screenshotted into its pay range and other fields, and
// suggests where it sits on the user's career ladder; and drafts talking points for a pay conversation from figures the
// page worked out (talkFacts in src/utils/pay.js). Nothing is stored here, and nothing is fetched from job sites.
import { ApiError, actionName, checkRequest, parseHostList, readJson, sendError, sendJson } from './http.js';
import { MODEL, anthropicClient, asApiError, notConfigured, parseWithClaude } from './anthropic.js';
import { MAX_BODY_BYTES, checkedBytes, fileContent } from './fileStore.js';

const MAX_TEXT = 30000;
const MAX_LEVELS = 30;

const READ_SYSTEM = `You read a job posting for someone tracking market pay for their kind of job.

- company, title: as the posting gives them.
- statedLevel: the level or seniority the posting states, if any (e.g. "Level 3", "Senior", "II"); else empty.
- levelId: the id of the rung on the person's own career ladder (given with the posting) that this job best matches,
  judged from the title, stated level, years of experience asked for and responsibilities; "none" when none fits.
  levelReason: one short sentence on why.
- payMin, payMax: the pay range as stated (base pay, not bonuses or equity); 0 for a missing end. period: "hour" when
  the range is hourly, else "year".
- location: city and state (or "Remote"); workplace: onsite, hybrid, remote, or unknown.
- posted: the posting date as YYYY-MM-DD, or empty.
- experience: the experience asked for, briefly (e.g. "5+ years"), or empty.
- clearance: the security clearance required, if any (e.g. "Secret"), or empty.
- notes: anything that affects comparing pay: a range covering several levels, a geographic pay differential, a sign-on
  bonus, a shift premium. Empty when there's nothing to add.
- Don't guess a pay range that isn't stated.`;

const TALK_SYSTEM = `You help someone prepare for a conversation with their manager about pay or promotion, from market figures
their finance app gathered from job postings.

- summary: two to four sentences on where their pay sits against the postings for their level and the next one.
- points: three to six talking points they could actually say, each one or two sentences, grounded in the figures
  (ranges, medians, how many postings, how recent). Constructive and factual, not adversarial.
- caution: one or two sentences on the limits: postings show ranges offered to new hires, not what current employees
  are paid; a company's own bands and the level match may differ; few postings make a weak sample.
- Use only the figures given. Don't invent the person's accomplishments; where those would help, say to add them.`;

export async function createPayClaude({ client }) {
  const { z } = await import('zod');
  const { betaZodOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/zod');
  const Posting = z.object({
    company: z.string(),
    title: z.string(),
    statedLevel: z.string(),
    levelId: z.string(),
    levelReason: z.string(),
    payMin: z.number(),
    payMax: z.number(),
    period: z.enum(['year', 'hour']),
    location: z.string(),
    workplace: z.enum(['onsite', 'hybrid', 'remote', 'unknown']),
    posted: z.string(),
    experience: z.string(),
    clearance: z.string(),
    notes: z.string(),
  });
  const Talk = z.object({ summary: z.string(), points: z.array(z.string()), caution: z.string() });
  return {
    read: ({ text, file, levels, today }) => parseWithClaude(client, {
      system: READ_SYSTEM,
      content: [
        ...(file ? [fileContent(file)] : []),
        { type: 'text', text: `<career_ladder>\n${JSON.stringify(levels, null, 1)}\n</career_ladder>\n<today>${today}</today>\n${text ? `<posting>\n${text}\n</posting>\n` : ''}Read this job posting.` },
      ],
      format: betaZodOutputFormat(Posting),
      fallbackHint: 'Enter the posting by hand.',
    }),
    talk: (facts) => parseWithClaude(client, {
      system: TALK_SYSTEM,
      content: `<facts>\n${JSON.stringify(facts, null, 1)}\n</facts>\n\nDraft the talking points.`,
      format: betaZodOutputFormat(Talk),
      fallbackHint: 'The figures on the page still stand.',
    }),
  };
}

const NOT_CONFIGURED = notConfigured('Reading postings and drafting talking points with Claude');
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
const cleanLevels = (levels) => (Array.isArray(levels) ? levels : [])
  .filter((l) => isObject(l) && typeof l.id === 'string' && typeof l.name === 'string')
  .slice(0, MAX_LEVELS)
  .map((l) => ({ id: l.id, name: l.name, ...(typeof l.note === 'string' && l.note && { note: l.note }) }));

export function createPayHandler({ claude, allowedHosts = [] }) {
  const ask = async (work) => {
    if (!claude) throw new ApiError('NOT_CONFIGURED', NOT_CONFIGURED, 400);
    try {
      return await work();
    } catch (err) {
      throw await asApiError(err);
    }
  };

  const actions = {
    status: () => ({ writing: Boolean(claude), model: claude ? MODEL : null, problem: claude ? null : NOT_CONFIGURED }),

    // { text } (pasted) or { mime, data } (a screenshot or PDF), with the ladder; levelId comes back as one of the
    // ladder's ids or 'none'
    async read({ text, mime, data, levels, today }) {
      const pasted = typeof text === 'string' ? text.trim() : '';
      if (!pasted && !data) throw new ApiError('BAD_REQUEST', 'Paste the posting, or add a screenshot or PDF of it.');
      if (pasted.length > MAX_TEXT) throw new ApiError('TOO_LARGE', `Paste up to ${MAX_TEXT.toLocaleString('en-US')} characters (the posting itself is enough).`, 413);
      const file = data ? { mime, data: checkedBytes({ mime, data }, 'Postings') } : null;
      const ladder = cleanLevels(levels);
      const out = await ask(() => claude.read({ text: pasted, file, levels: ladder, today: typeof today === 'string' ? today.slice(0, 10) : '' }));
      return { ...out, levelId: ladder.some((l) => l.id === out.levelId) ? out.levelId : 'none' };
    },

    talk({ facts }) {
      if (!isObject(facts) || !Array.isArray(facts.levels)) throw new ApiError('BAD_REQUEST', 'facts (with the levels) are required.');
      return ask(() => claude.talk(facts));
    },
  };

  return async function handler(req, res) {
    try {
      checkRequest(req, allowedHosts);
      const name = actionName(req);
      if (!Object.hasOwn(actions, name)) throw new ApiError('NOT_FOUND', `Unknown action "${name}".`, 404);
      const body = await readJson(req, MAX_BODY_BYTES);
      sendJson(req, res, 200, await actions[name](body));
    } catch (err) {
      sendError(req, res, err);
    }
  };
}

// Vite plugin: mounts the API at /api/pay on `npm run dev` and `npm run preview`
export function payApiPlugin(vars) {
  const allowedHosts = parseHostList(vars.MONEYLENS_ALLOWED_HOSTS);
  const attach = async (server) => {
    const client = await anthropicClient(vars);
    const claude = client ? await createPayClaude({ client }) : null;
    server.middlewares.use('/api/pay', createPayHandler({ claude, allowedHosts }));
  };
  return { name: 'moneylens-pay-api', configureServer: attach, configurePreviewServer: attach };
}

// Bills and insurance policies: policy documents (declarations pages) in their own table of MoneyLens's database,
// and three uses of Claude: reading a declarations page into fields, reviewing the coverage, and drafting a
// message to a company (a lower price, a cancellation, a quote). The page works out the facts it sends
// (src/utils/policies.js); each policy's details live in the app's data (data.policies).
import { ApiError, actionName, checkRequest, parseHostList, readJson, sendError, sendJson } from './http.js';
import { DEFAULT_DATA_FILE } from './dataApi.js';
import { MODEL, anthropicClient, asApiError, notConfigured, parseWithClaude } from './anthropic.js';
import { MAX_BODY_BYTES, fileActions, fileContent, openFileStore } from './fileStore.js';

export const openPolicyStore = (file, options) => openFileStore(file, 'policy_files', options);

export const POLICY_KINDS = ['home', 'auto', 'renters', 'umbrella', 'life', 'disability', 'health', 'other'];

const READ_SYSTEM = `You read insurance documents (declarations pages, renewal notices, policy summaries) for someone reviewing
their own coverage and what it costs.

- kind: what the policy insures. "home" for homeowners or condo policies.
- carrier: the insurance company, as its name is usually written.
- termStart, termEnd: the policy period as YYYY-MM-DD, or empty strings when not shown.
- premium: the total premium for that policy period, including policy fees; 0 when it isn't shown.
- covers: what is insured, briefly: vehicles (year, make, model) or the kind of home. Never the address.
- liabilityLimit: the most it pays others per occurrence or accident: personal liability (home, renters), bodily
  injury per accident (auto), or the umbrella's limit. 0 when there's none.
- dwellingLimit: Coverage A (dwelling) for a home policy, else 0.
- deductible: the main deductible: all perils (home) or collision (auto). 0 when there's none.
- coverages: each coverage line as printed: name, limit as written (e.g. "$100,000/$300,000", "Actual cash value",
  "Included"), deductible as written (e.g. "$1,000", "1% of Coverage A"; empty when none) and its premium (0 when
  not shown).
- discounts: each discount listed.
- notes: what the person should check: percentage deductibles (wind or hail), actual-cash-value roof settlement,
  exclusions, coverages declined or missing, anything you couldn't read. Empty when there's nothing to add.
- Use empty strings and zeros for anything the document doesn't show; don't guess. Leave out policy numbers,
  names, addresses and VINs.`;

const REVIEW_SYSTEM = `You review a household's insurance from facts their finance app gathered (current policies, what each
costs, earlier terms, the home, net worth, cash on hand, the person's own notes), to point out gaps in coverage and
ways to pay less.

- summary: two to four plain sentences on the overall picture.
- findings: at most eight, most important first. kind is "gap" (coverage that could leave them exposed), "save" (a
  likely way to pay less) or "check" (something to confirm with the insurer or an agent). title is short; detail is
  two or three sentences saying why, with the figures from the facts, and what to ask or do. policy names the
  policy it's about (its kind and carrier as given) or is empty.
- Things worth weighing: liability limits against net worth (an umbrella policy); uninsured/underinsured motorist
  coverage against bodily injury limits; dwelling coverage is rebuild cost, not market value (which includes land),
  and extended replacement cost; percentage wind and hail deductibles; roofs settled at actual cash value; water
  backup; deductibles against cash on hand (a higher deductible lowers the premium when cash covers it); collision
  and comprehensive on low-value cars; bundling and other discounts; premium increases at renewal and shopping
  around; life or disability insurance when the notes mention dependents and none is listed.
- Use only the facts given and general insurance knowledge. Don't quote prices for coverage or name companies to
  switch to, and don't invent details of the policies; when something depends on details not given, make it a
  "check". The checks the app already made are listed: build on them rather than repeating them word for word.`;

const MESSAGE_SYSTEM = `You draft a message from a customer to a company, from facts their finance app gathered: what they pay, how
it changed, how long they've been a customer, and their goal.

- goal "lower": ask politely and firmly for a lower price (promotions, loyalty or retention offers, a cheaper plan
  with what they actually use), mentioning how long they've been a customer and any increase; say they're comparing
  other options. goal "cancel": ask to cancel, effective on a date or right away, and ask for written confirmation
  and the final charge; don't ask for offers. goal "quote": for insurance, ask for a quote for coverage like their
  current policy (its coverages and limits as given), saying when it renews.
- subject: a short email subject line.
- message: the email or chat message in plain text (no markdown), addressed "Hello,", ending with "Thank you," and the
  placeholders [Your name] and, unless goal is "quote", [Account number].
- phoneScript: for calling instead: four to seven short lines to say or ask, one per line, starting each with "- ".
  For "lower", include asking for the retention or loyalty department.
- Use only the facts given, and only figures that appear in them. Work in the person's own notes when given. Don't
  invent competitor prices, contract terms or account details.`;

export async function createPolicyClaude({ client }) {
  const { z } = await import('zod');
  const { betaZodOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/zod');
  const Policy = z.object({
    kind: z.enum(POLICY_KINDS),
    carrier: z.string(),
    termStart: z.string(),
    termEnd: z.string(),
    premium: z.number(),
    covers: z.string(),
    liabilityLimit: z.number(),
    dwellingLimit: z.number(),
    deductible: z.number(),
    // Before the long coverage list: after it, discounts and notes sometimes came back empty
    discounts: z.array(z.string()),
    notes: z.string(),
    coverages: z.array(z.object({ name: z.string(), limit: z.string(), deductible: z.string(), premium: z.number() })),
  });
  const Review = z.object({
    summary: z.string(),
    findings: z.array(z.object({ kind: z.enum(['gap', 'save', 'check']), title: z.string(), detail: z.string(), policy: z.string() })),
  });
  const Message = z.object({ subject: z.string(), message: z.string(), phoneScript: z.string() });
  const factsText = (facts) => `<facts>\n${JSON.stringify(facts, null, 1)}\n</facts>`;

  return {
    read: (file) => parseWithClaude(client, {
      system: READ_SYSTEM,
      content: [fileContent(file), { type: 'text', text: 'Read this insurance document.' }],
      format: betaZodOutputFormat(Policy),
      fallbackHint: 'Enter the policy details by hand.',
    }),
    review: (facts) => parseWithClaude(client, {
      system: REVIEW_SYSTEM,
      content: `${factsText(facts)}\n\nReview this coverage.`,
      format: betaZodOutputFormat(Review),
      fallbackHint: 'The checks the app made still apply.',
    }),
    message: (facts) => parseWithClaude(client, {
      system: MESSAGE_SYSTEM,
      content: `${factsText(facts)}\n\nDraft the message.`,
      format: betaZodOutputFormat(Message),
      fallbackHint: 'Use the plain message instead.',
    }),
  };
}

const NOT_CONFIGURED = notConfigured('Reading policies and writing with Claude');
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

// `store` is null when the database couldn't be opened (`openError` says why); `claude` is null when Claude isn't
// set up, and then only its three actions are refused
export function createPoliciesHandler({ store, openError, claude, allowedHosts = [] }) {
  const files = store ? fileActions(store, { plural: 'Policy documents', singular: 'policy document' }) : null;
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
    upload: (body) => files.actions.upload(body),
    file: (body) => files.actions.file(body),
    delete: (body) => files.actions.delete(body),
    read: ({ fileId }) => ask(() => claude.read(files.fileOf(fileId))),
    review({ facts }) {
      if (!isObject(facts) || !Array.isArray(facts.policies)) throw new ApiError('BAD_REQUEST', 'facts (with policies) are required.');
      return ask(() => claude.review(facts));
    },
    message({ facts }) {
      if (!isObject(facts) || typeof facts.provider !== 'string' || !['lower', 'cancel', 'quote'].includes(facts.goal)) {
        throw new ApiError('BAD_REQUEST', 'facts (with the provider and a goal of lower, cancel or quote) are required.');
      }
      return ask(() => claude.message(facts));
    },
  };
  // Actions that work without the database
  const noStore = new Set(['status', 'review', 'message']);

  return async function handler(req, res) {
    try {
      checkRequest(req, allowedHosts);
      const name = actionName(req);
      if (!Object.hasOwn(actions, name)) throw new ApiError('NOT_FOUND', `Unknown action "${name}".`, 404);
      if (!store && !noStore.has(name)) throw new ApiError('STORAGE_UNAVAILABLE', `MoneyLens couldn't open its database: ${openError?.message}`, 500);
      const body = await readJson(req, MAX_BODY_BYTES);
      sendJson(req, res, 200, await actions[name](body));
    } catch (err) {
      sendError(req, res, err);
    }
  };
}

// Vite plugin: mounts the API at /api/policies on `npm run dev` and `npm run preview`. `vars`: MONEYLENS_DB,
// MONEYLENS_ALLOWED_HOSTS and ANTHROPIC_API_KEY (never with a VITE_ prefix).
export function policiesApiPlugin(vars) {
  const allowedHosts = parseHostList(vars.MONEYLENS_ALLOWED_HOSTS);
  const attach = async (server) => {
    const file = vars.MONEYLENS_DB || DEFAULT_DATA_FILE;
    const opened = await openPolicyStore(file).then((store) => ({ store }), (openError) => ({ store: null, openError }));
    if (opened.openError) server.config.logger.error(`MoneyLens couldn't open ${file} for policies: ${opened.openError.message}`);
    const client = await anthropicClient(vars);
    const claude = client ? await createPolicyClaude({ client }) : null;
    server.middlewares.use('/api/policies', createPoliciesHandler({ ...opened, claude, allowedHosts }));
  };
  return { name: 'moneylens-policies-api', configureServer: attach, configurePreviewServer: attach };
}

// Taxes: tax forms and pay stubs in their own table of MoneyLens's database, Claude reading one into the boxes the
// estimate uses, and Claude explaining an estimate the page worked out (taxFacts in src/utils/taxes.js). Each form's
// fields live in the app's data (data.taxes.documents).
import { ApiError, actionName, checkRequest, parseHostList, readJson, sendError, sendJson } from './http.js';
import { DEFAULT_DATA_FILE } from './dataApi.js';
import { MODEL, anthropicClient, asApiError, notConfigured, parseWithClaude } from './anthropic.js';
import { MAX_BODY_BYTES, fileActions, fileContent, openFileStore } from './fileStore.js';

export const openTaxStore = (file, options) => openFileStore(file, 'tax_files', options);

export const FORM_IDS = ['W-2', 'paystub', '1099-INT', '1099-DIV', '1099-B', '1098', '1099-R', '1099-G', '1099-NEC', '1099-MISC', '1099-SA', '5498-SA', '1098-E', '1098-T', '1095', 'other'];

const READ_SYSTEM = `You read US tax forms and pay stubs for someone estimating their own income tax during the year.

- form: the form type; "paystub" for a pay stub or earnings statement.
- taxYear: the tax year (for a pay stub, the year of the pay date).
- payer: who issued it: the employer, bank, brokerage or mortgage servicer, as its name is usually written.
- Amounts are dollars; 0 for a box that's empty or not on this form.
- W-2: wages = box 1, federalWithheld = box 2, stateWages = box 16, stateWithheld = box 17; box12 = each box 12 code
  and amount.
- Pay stub: wages = year-to-date federal taxable wages (after pre-tax deductions such as 401(k), HSA and health
  premiums; if only gross is shown, year-to-date gross minus year-to-date pre-tax deductions), federalWithheld and
  stateWithheld = year-to-date federal and state income tax withheld; periodWages, periodFederalWithheld and
  periodStateWithheld = the same for this paycheck alone; payDate = the pay date as YYYY-MM-DD; payFrequency from the
  pay period's length.
- 1099-INT: interest = box 1, treasuryInterest = box 3, federalWithheld = box 4.
- 1099-DIV: ordinaryDividends = box 1a, qualifiedDividends = box 1b, capitalGainDistributions = box 2a,
  federalWithheld = box 4.
- 1099-B: the totals of short-term and long-term gains (proceeds minus cost basis; negative for a loss).
- 1098: mortgageInterest = box 1, points = box 6, propertyTax = box 10.
- Other 1099s: otherIncome = the taxable amount (1099-R box 2a, 1099-G box 1, 1099-NEC box 1, 1099-MISC's income
  boxes); federalWithheld = box 4.
- notes: anything to check: a corrected form, a partial year, figures you couldn't read, a stub that looks like a
  bonus or an unusual paycheck. Empty when there's nothing to add.
- Leave out Social Security numbers, account numbers, addresses and names of people.`;

const EXPLAIN_SYSTEM = `You explain a household's income tax estimate, worked out by their finance app, in plain words, and point out
what they could do about it.

- summary: three to five sentences: what the year looks like (tax, refund or amount owed), where the estimate's
  figures come from and how sure they are, and the one or two things that matter most.
- suggestions: at most six, most useful first, each a short title and two or three sentences of detail with the
  figures from the facts. Consider: the W-4 change per paycheck (federal W-4 Step 4(c); the state's own withholding
  certificate) when withholding is off by a meaningful amount; itemizing versus the standard deduction and what moves it; a dependent
  care FSA when the facts give one; the forms still to come; coming changes from the timeline; making the estimate
  more reliable (a regular pay stub, the property tax paid).
- Use only the facts given, and only figures that appear in them; say "about" for projected figures. Don't present
  this as tax advice or invent rules, rates or deductions; where it depends on details not given, suggest checking.
  The facts list what the estimate doesn't include: mention it only if it seems relevant.`;

export async function createTaxClaude({ client }) {
  const { z } = await import('zod');
  const { betaZodOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/zod');
  const money = () => z.number();
  const Form = z.object({
    form: z.enum(FORM_IDS),
    taxYear: z.number(),
    payer: z.string(),
    wages: money(),
    federalWithheld: money(),
    stateWages: money(),
    stateWithheld: money(),
    payDate: z.string(),
    payFrequency: z.enum(['weekly', 'biweekly', 'semimonthly', 'monthly', 'unknown']),
    periodWages: money(),
    periodFederalWithheld: money(),
    periodStateWithheld: money(),
    interest: money(),
    treasuryInterest: money(),
    ordinaryDividends: money(),
    qualifiedDividends: money(),
    capitalGainDistributions: money(),
    shortTermGain: money(),
    longTermGain: money(),
    mortgageInterest: money(),
    points: money(),
    propertyTax: money(),
    otherIncome: money(),
    // Before the list: fields after a long list sometimes came back empty (see policiesApi.js)
    notes: z.string(),
    box12: z.array(z.object({ code: z.string(), amount: z.number() })),
  });
  const Explanation = z.object({ summary: z.string(), suggestions: z.array(z.object({ title: z.string(), detail: z.string() })) });

  return {
    read: (file) => parseWithClaude(client, {
      system: READ_SYSTEM,
      content: [fileContent(file), { type: 'text', text: 'Read this tax form.' }],
      format: betaZodOutputFormat(Form),
      fallbackHint: 'Enter the form by hand.',
    }),
    explain: (facts) => parseWithClaude(client, {
      system: EXPLAIN_SYSTEM,
      content: `<facts>\n${JSON.stringify(facts, null, 1)}\n</facts>\n\nExplain this estimate.`,
      format: betaZodOutputFormat(Explanation),
      fallbackHint: 'The estimate itself still stands.',
    }),
  };
}

const NOT_CONFIGURED = notConfigured('Reading tax forms and explaining with Claude');
const isObject = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);

// `store` is null when the database couldn't be opened (`openError` says why); `claude` is null when Claude isn't set
// up, and then only its actions are refused
export function createTaxesHandler({ store, openError, claude, allowedHosts = [] }) {
  const files = store ? fileActions(store, { plural: 'Tax forms', singular: 'tax form' }) : null;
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
    explain({ facts }) {
      if (!isObject(facts) || !Number.isInteger(facts.year) || !isObject(facts.federal)) throw new ApiError('BAD_REQUEST', 'facts (with the year and federal figures) are required.');
      return ask(() => claude.explain(facts));
    },
  };
  const noStore = new Set(['status', 'explain']);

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

// Vite plugin: mounts the API at /api/taxes on `npm run dev` and `npm run preview`. `vars`: MONEYLENS_DB,
// MONEYLENS_ALLOWED_HOSTS and ANTHROPIC_API_KEY (never with a VITE_ prefix).
export function taxesApiPlugin(vars) {
  const allowedHosts = parseHostList(vars.MONEYLENS_ALLOWED_HOSTS);
  const attach = async (server) => {
    const file = vars.MONEYLENS_DB || DEFAULT_DATA_FILE;
    const opened = await openTaxStore(file).then((store) => ({ store }), (openError) => ({ store: null, openError }));
    if (opened.openError) server.config.logger.error(`MoneyLens couldn't open ${file} for tax forms: ${opened.openError.message}`);
    const client = await anthropicClient(vars);
    const claude = client ? await createTaxClaude({ client }) : null;
    server.middlewares.use('/api/taxes', createTaxesHandler({ ...opened, claude, allowedHosts }));
  };
  return { name: 'moneylens-taxes-api', configureServer: attach, configurePreviewServer: attach };
}

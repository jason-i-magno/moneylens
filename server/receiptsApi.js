// Receipts for the HSA receipt vault: the files (photos and PDFs) in their own table of MoneyLens's database,
// and reading a receipt with Claude. Runs inside the Vite dev/preview server like the data API. Each
// receipt's details live in the app's data (data.hsa.receipts); the browser never sees the API key.
import { ApiError, actionName, checkRequest, parseHostList, readJson, sendError, sendJson } from './http.js';
import { DEFAULT_DATA_FILE } from './dataApi.js';
import { MODEL, anthropicClient, asApiError, notConfigured, parseWithClaude } from './anthropic.js';
import { FILE_TYPES, MAX_BODY_BYTES, MAX_FILE_BYTES, fileActions, fileContent, openFileStore } from './fileStore.js';

export const RECEIPT_TYPES = FILE_TYPES;
export { MAX_FILE_BYTES };
export const RECEIPT_MODEL = MODEL;

// file: a path, or ':memory:' for tests. Shares MoneyLens's database file with the data API (its own table).
export const openReceiptStore = (file, options) => openFileStore(file, 'receipt_files', options);

const SYSTEM = `You read medical receipts, bills, pharmacy receipts and explanation-of-benefits documents for someone
keeping records of medical expenses they paid out of pocket, to reimburse themselves later from a health savings
account (HSA).

- amount: what the patient paid or owes, not the billed charge or what insurance paid. 0 when it isn't shown.
- serviceDate: the date of service or purchase as YYYY-MM-DD, or an empty string when it isn't shown.
- eligible: whether this is a qualified medical expense under IRS rules (Publication 502); "unsure" when it depends
  on details the document doesn't give (cosmetic work, supplements, mixed purchases).
- notes: anything the person should check, such as insurance still pending, a partial payment, or text you
  couldn't read. Empty when there's nothing to add.
- Use empty strings for anything else the document doesn't show; don't guess.`;

// Reads one stored file with Claude. `client` is an Anthropic SDK client. Returns the fields the review form
// starts from; the person checks them before anything is saved.
export async function createReceiptReader({ client }) {
  const { z } = await import('zod');
  const { betaZodOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/zod');
  const Fields = z.object({
    provider: z.string(),
    serviceDate: z.string(),
    amount: z.number(),
    patient: z.string(),
    category: z.enum(['doctor', 'dental', 'vision', 'pharmacy', 'hospital', 'lab', 'therapy', 'equipment', 'other']),
    description: z.string(),
    eligible: z.enum(['yes', 'no', 'unsure']),
    notes: z.string(),
  });

  return async function read(file) {
    return parseWithClaude(client, {
      system: SYSTEM,
      content: [fileContent(file), { type: 'text', text: 'Read this receipt.' }],
      format: betaZodOutputFormat(Fields),
      fallbackHint: 'Enter the receipt details by hand.',
    });
  };
}

const NOT_CONFIGURED = `${notConfigured('Reading receipts')} Until then, enter receipt details by hand.`;

// `store` is null when the database couldn't be opened (`openError` says why); `read` is null when Claude isn't
// set up, and then only reading is refused
export function createReceiptsHandler({ store, openError, read, allowedHosts = [] }) {
  const files = store ? fileActions(store, { plural: 'Receipts', singular: 'receipt' }) : null;

  const actions = {
    status: () => ({ reading: Boolean(read), model: read ? RECEIPT_MODEL : null, problem: read ? null : NOT_CONFIGURED }),
    upload: (body) => files.actions.upload(body),
    file: (body) => files.actions.file(body),
    delete: (body) => files.actions.delete(body),

    async read({ fileId }) {
      if (!read) throw new ApiError('NOT_CONFIGURED', NOT_CONFIGURED, 400);
      try {
        return await read(files.fileOf(fileId));
      } catch (err) {
        throw await asApiError(err);
      }
    },
  };

  return async function handler(req, res) {
    try {
      checkRequest(req, allowedHosts);
      const name = actionName(req);
      if (!Object.hasOwn(actions, name)) throw new ApiError('NOT_FOUND', `Unknown action "${name}".`, 404);
      if (!store) throw new ApiError('STORAGE_UNAVAILABLE', `MoneyLens couldn't open its database: ${openError?.message}`, 500);
      const body = await readJson(req, MAX_BODY_BYTES);
      sendJson(req, res, 200, await actions[name](body));
    } catch (err) {
      sendError(req, res, err);
    }
  };
}

// Vite plugin: mounts the API at /api/receipts on `npm run dev` and `npm run preview`. `vars`: MONEYLENS_DB,
// MONEYLENS_ALLOWED_HOSTS and ANTHROPIC_API_KEY (never with a VITE_ prefix). `overrides.file` is for testing.
export function receiptsApiPlugin(vars, overrides = {}) {
  const allowedHosts = parseHostList(vars.MONEYLENS_ALLOWED_HOSTS);
  const attach = async (server) => {
    const file = overrides.file || vars.MONEYLENS_DB || DEFAULT_DATA_FILE;
    const opened = await openReceiptStore(file).then((store) => ({ store }), (openError) => ({ store: null, openError }));
    if (opened.openError) server.config.logger.error(`MoneyLens couldn't open ${file} for receipts: ${opened.openError.message}`);
    const client = await anthropicClient(vars);
    const read = client ? await createReceiptReader({ client }) : null;
    server.middlewares.use('/api/receipts', createReceiptsHandler({ ...opened, read, allowedHosts }));
  };
  return { name: 'moneylens-receipts-api', configureServer: attach, configurePreviewServer: attach };
}

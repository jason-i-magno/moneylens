// Family document vault: stores the browser's encrypted files (ciphertext only: the passphrase and the vault key never
// reach the server, see src/utils/vaultCrypto.js), and two uses of Claude: describing a document that isn't an ID (the
// browser sends that one file decrypted; it isn't stored), and answering a question from the documents' descriptions.
// ID documents are refused here too, whatever the page sends, and numbers are removed from everything Claude returns.
import { ApiError, actionName, checkRequest, parseHostList, readJson, sendError, sendJson } from './http.js';
import { DEFAULT_DATA_FILE } from './dataApi.js';
import { MODEL, anthropicClient, asApiError, notConfigured, parseWithClaude } from './anthropic.js';
import { MAX_BODY_BYTES, MAX_FILE_BYTES, checkedBytes, fileContent, openFileStore } from './fileStore.js';
import { redactDeep } from '../src/utils/redact.js';

export const openVaultStore = (file, options) => openFileStore(file, 'vault_files', options);

// The same lists as src/utils/vault.js
export const ID_KINDS = ['birth_certificate', 'social_security', 'passport', 'drivers_license', 'other_id'];
export const OTHER_KINDS = ['account_statement', 'insurance', 'tax', 'medical', 'legal', 'home', 'vehicle', 'school', 'other'];
const SEAL_OVERHEAD = 12 + 16; // IV and GCM tag
const MAX_QUESTION = 1000;
const MAX_DOCUMENTS = 1000;

const DESCRIBE_SYSTEM = `You describe a household document for its owner's private archive, so they can find it later and answer
questions about it without opening it.

- title: a short, specific name, e.g. "529 plan statement, Q3 2026" or "Homeowners policy renewal 2027".
- kind: the closest kind.
- person: whose document it is or who it's about (a name as written, or empty).
- issuer: the organization that issued it.
- date: the document's date (statement, issue or effective date) as YYYY-MM-DD, or empty.
- expires: when it expires or ends as YYYY-MM-DD (a policy term, a card, a certificate), or empty.
- summary: two or three sentences on what it is and what matters in it.
- facts: up to eight short facts worth knowing later: balances and their dates, coverage amounts, beneficiaries,
  contribution totals, renewal or deadline dates, contacts. One fact per entry.
- Never include account numbers, policy or member numbers, Social Security numbers, passwords or full addresses
  anywhere; refer to an account by its type and the last four digits at most.`;

const ASK_SYSTEM = `You answer questions about a household's documents from short descriptions of them (not the documents
themselves), for the person who owns them.

- answer: a direct, plain answer in one to four sentences, naming the document or documents it comes from by title.
  When the descriptions don't answer it, say so and say which document would (or that none seems to be in the vault).
- documentIds: the ids of the documents the answer relies on or points to, most relevant first.
- Use only what the descriptions say; don't guess figures or dates. Never write out ID or account numbers.`;

export async function createVaultClaude({ client }) {
  const { z } = await import('zod');
  const { betaZodOutputFormat } = await import('@anthropic-ai/sdk/helpers/beta/zod');
  const Description = z.object({
    title: z.string(),
    kind: z.enum(OTHER_KINDS),
    person: z.string(),
    issuer: z.string(),
    date: z.string(),
    expires: z.string(),
    summary: z.string(),
    facts: z.array(z.string()),
  });
  const Answer = z.object({ answer: z.string(), documentIds: z.array(z.string()) });
  return {
    describe: async (file) => redactDeep(await parseWithClaude(client, {
      system: DESCRIBE_SYSTEM,
      content: [fileContent(file), { type: 'text', text: 'Describe this document.' }],
      format: betaZodOutputFormat(Description),
      fallbackHint: 'Describe it by hand.',
    })),
    // documentIds are the page's short references (D1, D2…), kept as they are
    ask: async (question, documents) => redactDeep(await parseWithClaude(client, {
      system: ASK_SYSTEM,
      content: `<documents>\n${JSON.stringify(documents, null, 1)}\n</documents>\n\n<question>${question}</question>`,
      format: betaZodOutputFormat(Answer),
      fallbackHint: 'Try the keyword search instead.',
    })),
  };
}

const NOT_CONFIGURED = notConfigured('Describing documents and answering questions with Claude');

// `store` is null when the database couldn't be opened (`openError` says why); `claude` is null when Claude isn't set
// up, and then only describe and ask are refused
export function createVaultHandler({ store, openError, claude, allowedHosts = [] }) {
  const fileOf = (fileId) => {
    const file = typeof fileId === 'string' ? store.get(fileId) : null;
    if (!file) throw new ApiError('NOT_FOUND', 'That document file is not stored here.', 404);
    return file;
  };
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

    // An encrypted file from the browser: opaque bytes, so no type check, just the size
    upload({ data }) {
      if (typeof data !== 'string' || !data) throw new ApiError('BAD_REQUEST', 'data (base64) is required.');
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length <= SEAL_OVERHEAD) throw new ApiError('BAD_REQUEST', "That isn't an encrypted file.");
      if (bytes.length > MAX_FILE_BYTES + SEAL_OVERHEAD) throw new ApiError('TOO_LARGE', 'Documents can be up to 15 MB.', 413);
      return { fileId: store.add('sealed', 'application/octet-stream', bytes) };
    },
    file: ({ fileId }) => ({ data: Buffer.from(fileOf(fileId).data).toString('base64') }),
    delete: ({ fileId }) => ({ ok: typeof fileId === 'string' && store.remove(fileId) }),

    // One document, decrypted by the browser, described by Claude and not stored
    describe({ kind, mime, data }) {
      if (ID_KINDS.includes(kind)) throw new ApiError('ID_DOCUMENT', 'ID documents are never sent to Claude: describe this one yourself.', 403);
      if (!OTHER_KINDS.includes(kind)) throw new ApiError('BAD_REQUEST', 'Choose what kind of document this is first.');
      const bytes = checkedBytes({ mime, data }, 'Documents');
      return ask(() => claude.describe({ mime, data: bytes }));
    },

    ask({ question, documents }) {
      if (typeof question !== 'string' || !question.trim() || question.length > MAX_QUESTION) throw new ApiError('BAD_REQUEST', `Ask a question of up to ${MAX_QUESTION} characters.`);
      if (!Array.isArray(documents) || documents.length > MAX_DOCUMENTS) throw new ApiError('BAD_REQUEST', 'documents (the descriptions) are required.');
      return ask(() => claude.ask(question.trim(), redactDeep(documents)));
    },
  };
  const noStore = new Set(['status', 'describe', 'ask']);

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

// Vite plugin: mounts the API at /api/vault on `npm run dev` and `npm run preview`
export function vaultApiPlugin(vars) {
  const allowedHosts = parseHostList(vars.MONEYLENS_ALLOWED_HOSTS);
  const attach = async (server) => {
    const file = vars.MONEYLENS_DB || DEFAULT_DATA_FILE;
    const opened = await openVaultStore(file).then((store) => ({ store }), (openError) => ({ store: null, openError }));
    if (opened.openError) server.config.logger.error(`MoneyLens couldn't open ${file} for the vault: ${opened.openError.message}`);
    const client = await anthropicClient(vars);
    const claude = client ? await createVaultClaude({ client }) : null;
    server.middlewares.use('/api/vault', createVaultHandler({ ...opened, claude, allowedHosts }));
  };
  return { name: 'moneylens-vault-api', configureServer: attach, configurePreviewServer: attach };
}

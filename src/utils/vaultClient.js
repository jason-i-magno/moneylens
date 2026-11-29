// Browser side of the document vault: the local vault API (server/vaultApi.js) stores ciphertext the browser made
// (src/utils/vaultCrypto.js); describing and asking go to Claude through it
import { localApiRequest } from './localApi';
import { fromBase64, toBase64 } from './vaultCrypto';

export { RECEIPT_ACCEPT as VAULT_ACCEPT, RECEIPT_MAX_BYTES as VAULT_MAX_BYTES } from './receiptsClient';

const NO_SERVER = "The vault keeps its files on MoneyLens's local server. Open the app through it (npm run dev, or the address it serves) to use it.";

export const vaultRequest = (action, body = {}) => localApiRequest(`/api/vault/${action}`, body, NO_SERVER);

export const uploadSealed = async (sealed) => (await vaultRequest('upload', { data: toBase64(sealed) })).fileId;
export const downloadSealed = async (fileId) => fromBase64((await vaultRequest('file', { fileId })).data);

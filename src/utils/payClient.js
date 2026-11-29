// Browser side of the Market Pay page: calls the local pay API (server/payApi.js) to read postings and draft talking
// points with Claude
import { localApiRequest } from './localApi';

export { RECEIPT_ACCEPT as POSTING_ACCEPT, RECEIPT_MAX_BYTES as POSTING_MAX_BYTES, fileToBase64 } from './receiptsClient';

const NO_SERVER = "Reading postings with Claude needs MoneyLens's local server; postings can still be entered by hand.";

export const payRequest = (action, body = {}) => localApiRequest(`/api/pay/${action}`, body, NO_SERVER);

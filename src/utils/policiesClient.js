// Browser side of the Bills & Policies page: calls the local policies API (server/policiesApi.js) for policy
// documents and for Claude (reading a declarations page, reviewing coverage, drafting a message)
import { localApiRequest } from './localApi';
import { storedFileUrl } from './receiptsClient';

export { RECEIPT_ACCEPT as POLICY_ACCEPT, RECEIPT_MAX_BYTES as POLICY_MAX_BYTES, fileToBase64 } from './receiptsClient';

const NO_SERVER = "Policy documents and writing with Claude need MoneyLens's local server. Open the app through it (npm run dev, or the address it serves); the bills and plain messages work without it.";

export const policiesRequest = (action, body = {}) => localApiRequest(`/api/policies/${action}`, body, NO_SERVER);

export const policyFileUrl = (fileId) => storedFileUrl(policiesRequest, fileId);

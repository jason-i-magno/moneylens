// Browser side of the Taxes page: calls the local taxes API (server/taxesApi.js) for tax forms and for Claude
// (reading a form, explaining the estimate)
import { localApiRequest } from './localApi';
import { storedFileUrl } from './receiptsClient';

export { RECEIPT_ACCEPT as TAX_ACCEPT, RECEIPT_MAX_BYTES as TAX_MAX_BYTES, fileToBase64 } from './receiptsClient';

const NO_SERVER = "Tax forms and explanations by Claude need MoneyLens's local server. Open the app through it (npm run dev, or the address it serves); the estimate works without it.";

export const taxesRequest = (action, body = {}) => localApiRequest(`/api/taxes/${action}`, body, NO_SERVER);

export const taxFileUrl = (fileId) => storedFileUrl(taxesRequest, fileId);

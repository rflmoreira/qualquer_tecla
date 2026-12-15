/**
 * Adapter Netlify (Web Response) sobre o router em scripts/ai-summary-api.mjs.
 */
import { handleAiSummaryApi } from '../../../scripts/ai-summary-api.mjs';
import { clientIpFromRequest, headerFromRequest, toResponse } from './adapter-utils.mjs';

export { clientIpFromRequest, headerFromRequest, toResponse };

export async function handleAiSummary(req) {
    return toResponse(
        await handleAiSummaryApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer'),
            headers: req.headers,
            rawRequest: req
        })
    );
}

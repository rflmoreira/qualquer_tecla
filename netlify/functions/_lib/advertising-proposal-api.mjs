/**
 * Adapter Netlify (Web Response) sobre o router em scripts/advertising-proposal-api.mjs.
 */
import { handleAdvertisingProposalApi } from '../../../scripts/advertising-proposal-api.mjs';
import { clientIpFromRequest, headerFromRequest, toResponse } from './adapter-utils.mjs';

export { clientIpFromRequest, headerFromRequest, toResponse };

export async function handleAdvertisingProposal(req) {
    return toResponse(
        await handleAdvertisingProposalApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer'),
            headers: req.headers,
            rawRequest: req
        })
    );
}

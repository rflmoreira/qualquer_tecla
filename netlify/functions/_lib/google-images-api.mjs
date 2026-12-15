/**
 * Adapter Netlify (Web Response) sobre o router em scripts/google-images-api.mjs.
 * Core Serper: scripts/google-images-fetch.mjs
 */
import { handleGoogleImagesApi } from '../../../scripts/google-images-api.mjs';
import { clientIpFromRequest, headerFromRequest, toResponse } from './adapter-utils.mjs';

export { clientIpFromRequest, headerFromRequest, toResponse };

export async function handleSearch(req) {
    return toResponse(
        await handleGoogleImagesApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer'),
            headers: req.headers
        })
    );
}

export async function handleHealth(req) {
    return toResponse(
        await handleGoogleImagesApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer'),
            headers: req.headers
        })
    );
}

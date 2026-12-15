/**
 * Adapter Netlify (Web Response) sobre scripts/unsplash-background-api.mjs.
 */
import { handleUnsplashBackgroundApi } from '../../../scripts/unsplash-background-api.mjs';
import { clientIpFromRequest, headerFromRequest, toResponse } from './adapter-utils.mjs';

export { clientIpFromRequest, headerFromRequest, toResponse };

export async function handleUnsplashBackground(req) {
    return toResponse(
        await handleUnsplashBackgroundApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer')
        })
    );
}

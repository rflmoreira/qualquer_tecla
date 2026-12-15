/**
 * Adapter Netlify (Web Response) sobre scripts/article-audio/service.mjs.
 */
import { handleArticleAudioApi } from '../../../scripts/article-audio/service.mjs';
import { clientIpFromRequest, headerFromRequest, toResponse } from './adapter-utils.mjs';

export { clientIpFromRequest, headerFromRequest, toResponse };

export async function handleArticleAudio(req) {
    return toResponse(
        await handleArticleAudioApi(new URL(req.url), req.method || 'GET', {
            clientIp: clientIpFromRequest(req),
            origin: headerFromRequest(req, 'origin'),
            referer: headerFromRequest(req, 'referer'),
            headers: req.headers,
            rawRequest: req
        })
    );
}

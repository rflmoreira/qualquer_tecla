/**
 * Router HTTP compartilhado: /api/unsplash/background (local + Netlify).
 * Público (login) com rate limit; chave só no servidor.
 */
import { fetchUnsplashBackground, isUnsplashConfigured } from './unsplash-background.mjs';
import { createJsonBody, createRateLimiter, isSameSiteBrowserRequest } from './lib/http-api-utils.mjs';

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 20;

export const CORS_HEADERS = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type'
};

const checkRateLimit = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX
});

export const jsonBody = createJsonBody({
    'Cache-Control': 'no-store',
    ...CORS_HEADERS
});

/**
 * @param {URL} url
 * @param {string} method
 * @param {{ clientIp?: string, origin?: string, referer?: string }} [opts]
 */
export async function handleUnsplashBackgroundApi(url, method, opts = {}) {
    if (method === 'OPTIONS') {
        return { status: 204, headers: CORS_HEADERS, body: null };
    }

    if (method !== 'GET') {
        return jsonBody({ error: 'Método não permitido' }, 405);
    }

    const path = url.pathname.replace(/\/+$/, '');
    if (!path.endsWith('/background') && !path.endsWith('/unsplash/background')) {
        return jsonBody({ error: 'Não encontrado' }, 404);
    }

    if (!isSameSiteBrowserRequest(url, opts, { allowLocalWithoutOrigin: true })) {
        return jsonBody({ error: 'Disponível apenas a partir do site.' }, 403);
    }

    if (!checkRateLimit(opts.clientIp)) {
        return jsonBody({ error: 'Muitas solicitações. Tente novamente em instantes.' }, 429);
    }

    if (!isUnsplashConfigured()) {
        return jsonBody(
            {
                error: 'Unsplash não configurado no servidor.',
                code: 'UNSPLASH_NOT_CONFIGURED'
            },
            503
        );
    }

    const collection = String(url.searchParams.get('collection') || '').trim();
    try {
        const photo = await fetchUnsplashBackground(collection);
        return jsonBody({
            ok: true,
            ...photo,
            fetchedAt: Date.now()
        });
    } catch (err) {
        const isTimeout = Boolean(
            err &&
                (err.name === 'TimeoutError' ||
                    err.name === 'AbortError' ||
                    err.code === 'UNSPLASH_TIMEOUT')
        );
        if (isTimeout) {
            return jsonBody(
                {
                    error: 'Tempo esgotado ao consultar o Unsplash.',
                    code: 'UNSPLASH_TIMEOUT'
                },
                504
            );
        }
        const knownCode = err && typeof err.code === 'string' ? err.code : '';
        if (knownCode === 'BAD_COLLECTION') {
            return jsonBody({ error: 'Informe o ID da coleção Unsplash.', code: 'BAD_COLLECTION' }, 400);
        }
        if (knownCode === 'UNSPLASH_NOT_CONFIGURED') {
            return jsonBody({ error: 'Unsplash não configurado no servidor.', code: 'UNSPLASH_NOT_CONFIGURED' }, 503);
        }
        if (knownCode === 'UNSPLASH_HTTP' && err.status === 404) {
            return jsonBody({ error: 'Coleção Unsplash não encontrada.', code: 'UNSPLASH_HTTP' }, 404);
        }
        if (knownCode === 'UNSPLASH_HTTP' || knownCode === 'UNSPLASH_EMPTY') {
            return jsonBody(
                {
                    error: (err && err.message) || 'Falha ao obter imagem Unsplash.',
                    code: knownCode
                },
                502
            );
        }
        return jsonBody(
            {
                error: 'Falha ao obter imagem Unsplash.',
                code: 'UNSPLASH_ERROR'
            },
            502
        );
    }
}

/**
 * Router HTTP compartilhado da API de imagens (local + Netlify).
 * Core Serper: ./google-images-fetch.mjs
 * Auth: ./admin-auth.mjs (Bearer Supabase ou allowlist local explícita)
 */
import { searchGoogleImages, getGoogleImagesProviders } from './google-images-fetch.mjs';
import { requireAdminAuth } from './admin-auth.mjs';
import { createJsonBody, createRateLimiter, isSameSiteBrowserRequest } from './lib/http-api-utils.mjs';

const MAX_QUERY_LEN = 200;
const MAX_PAGE = 20;
const MAX_PER_PAGE = 30;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 15;

/** Same-origin; Authorization para JWT quando Supabase Auth estiver no servidor. */
export const CORS_HEADERS = {
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, Authorization'
};

/** Rate limit in-memory por IP (por instância). */
const checkRateLimit = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX
});

function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.trunc(n)));
}

export const jsonBody = createJsonBody(CORS_HEADERS);

/**
 * @param {URL} url
 * @param {string} method
 * @param {{ clientIp?: string, origin?: string, referer?: string, headers?: object }} [opts]
 */
export async function handleGoogleImagesApi(url, method, opts = {}) {
    if (method === 'OPTIONS') {
        return { status: 204, headers: CORS_HEADERS, body: null };
    }

    if (method !== 'GET') {
        return jsonBody({ error: 'Método não permitido' }, 405);
    }

    const path = url.pathname.replace(/\/+$/, '');

    if (path.endsWith('/health')) {
        const auth = await requireAdminAuth({ headers: opts.headers || {} });
        if (!auth.ok) {
            return jsonBody({ ok: true, search: 'auth_required', providers: { serper: false } });
        }
        return jsonBody({
            ok: true,
            provider: 'google-images',
            providers: getGoogleImagesProviders()
        });
    }

    if (path.endsWith('/search')) {
        const auth = await requireAdminAuth({ headers: opts.headers || {} });
        if (!auth.ok) {
            return jsonBody({ error: auth.error || 'Não autenticado.' }, auth.status || 401);
        }

        if (!isSameSiteBrowserRequest(url, opts)) {
            return jsonBody(
                { error: 'Busca de imagens disponível apenas a partir do painel do site.' },
                403
            );
        }

        if (!checkRateLimit(opts.clientIp)) {
            return jsonBody({ error: 'Muitas requisições. Tente novamente em instantes.' }, 429);
        }

        const query = String(url.searchParams.get('query') || '').trim();
        if (!query) {
            return jsonBody({ error: 'Parâmetro query obrigatório' }, 400);
        }
        if (query.length > MAX_QUERY_LEN) {
            return jsonBody(
                { error: `Parâmetro query excede ${MAX_QUERY_LEN} caracteres` },
                400
            );
        }

        try {
            const page = clampInt(url.searchParams.get('page') || 1, 1, 1, MAX_PAGE);
            const perPage = clampInt(
                url.searchParams.get('per_page') || 18,
                18,
                1,
                MAX_PER_PAGE
            );
            const data = await searchGoogleImages(query, page, perPage);
            return jsonBody(data);
        } catch (err) {
            const msg = String(err && err.message ? err.message : '');
            if (/Configure SERPER_API_KEY/.test(msg)) {
                return jsonBody(
                    {
                        error:
                            'Busca de imagens indisponível. Configure SERPER_API_KEY no servidor.'
                    },
                    502
                );
            }
            return jsonBody({ error: 'Não foi possível obter resultados da busca de imagens.' }, 502);
        }
    }

    return jsonBody({ error: 'Use /api/google-images/health ou /api/google-images/search' }, 404);
}

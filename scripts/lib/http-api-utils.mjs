/**
 * Utilitários HTTP compartilhados pelos routers de API (local + Netlify Functions).
 * Centraliza normalização de IP, rate limit por janela, validação same-site e resposta JSON.
 */

/**
 * Normaliza o identificador de cliente (IP) para chaves de rate limit.
 * @param {string} ip
 * @returns {string}
 */
export function clientKey(ip) {
    return String(ip || 'unknown').slice(0, 128);
}

/**
 * Cria um limitador de taxa em memória por instância/worker.
 * @param {{ windowMs: number, max: number, maxBuckets?: number }} opts
 * @returns {(ip: string) => boolean}
 */
export function createRateLimiter({ windowMs, max, maxBuckets = 5000 }) {
    /** @type {Map<string, { count: number, resetAt: number }>} */
    const buckets = new Map();

    return function checkRateLimit(ip) {
        const key = clientKey(ip);
        const now = Date.now();
        if (buckets.size > maxBuckets) {
            for (const [k, v] of buckets) {
                if (now >= v.resetAt) buckets.delete(k);
            }
        }
        let bucket = buckets.get(key);
        if (!bucket || now >= bucket.resetAt) {
            bucket = { count: 0, resetAt: now + windowMs };
            buckets.set(key, bucket);
        }
        bucket.count += 1;
        if (bucket.count > max) {
            return false;
        }
        return true;
    };
}

function effectivePort(parsedUrl) {
    if (parsedUrl.port) return String(parsedUrl.port);
    if (parsedUrl.protocol === 'https:') return '443';
    if (parsedUrl.protocol === 'http:') return '80';
    return '';
}

function isSameOriginHeader(targetUrl, rawHeader) {
    try {
        const candidate = new URL(String(rawHeader));
        if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') {
            return false;
        }
        return (
            candidate.protocol === targetUrl.protocol &&
            candidate.hostname.toLowerCase() === targetUrl.hostname.toLowerCase() &&
            effectivePort(candidate) === effectivePort(targetUrl)
        );
    } catch (_) {
        return false;
    }
}

/**
 * Valida se a requisição browser possui mesma origem (protocolo, host e porta efetiva).
 * Quando Origin está presente, é avaliado de forma autoritativa (Referer só é usado como fallback se Origin estiver ausente).
 * Defesa em profundidade — não substitui requireAdminAuth nos endpoints protegidos.
 * @param {URL} url
 * @param {{ origin?: string, referer?: string }} [opts]
 * @param {{ allowLocalWithoutOrigin?: boolean }} [config]
 * @returns {boolean}
 */
export function isSameSiteBrowserRequest(url, opts = {}, config = {}) {
    if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return false;
    const reqHost = String(url.hostname || '').toLowerCase();
    if (!reqHost) return false;

    const rawOrigin = String(opts.origin || '').trim();
    const rawReferer = String(opts.referer || '').trim();

    if (rawOrigin) {
        return isSameOriginHeader(url, rawOrigin);
    }
    if (rawReferer) {
        return isSameOriginHeader(url, rawReferer);
    }
    if (config.allowLocalWithoutOrigin === true) {
        return reqHost === '127.0.0.1' || reqHost === 'localhost';
    }
    return false;
}

/**
 * Cria serializador padrão de resposta JSON preservando cabeçalhos específicos do endpoint.
 * @param {Record<string, string>} defaultHeaders
 * @returns {(body: unknown, status?: number) => { status: number, headers: Record<string, string>, body: string }}
 */
export function createJsonBody(defaultHeaders = {}) {
    return function jsonBody(body, status = 200) {
        return {
            status,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                ...defaultHeaders
            },
            body: JSON.stringify(body)
        };
    };
}

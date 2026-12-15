/**
 * Utilitários compartilhados para adaptadores de Netlify Functions (Web API Response).
 */

export function clientIpFromRequest(req) {
    try {
        const h = req && req.headers;
        if (!h || typeof h.get !== 'function') return '';
        return (
            h.get('x-nf-client-connection-ip') ||
            (h.get('x-forwarded-for') || '').split(',')[0].trim() ||
            ''
        );
    } catch (_) {
        return '';
    }
}

export function headerFromRequest(req, name) {
    try {
        const h = req && req.headers;
        if (!h || typeof h.get !== 'function') return '';
        return (h.get(name) || '').toString();
    } catch (_) {
        return '';
    }
}

export function toResponse(out) {
    return new Response(out?.body, {
        status: out?.status || 200,
        headers: out?.headers || {}
    });
}

/**
 * Utilitários compartilhados de escape e construção de meta tags SEO (server-side).
 */

export function escapeHtml(s) {
    return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

export function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, '&#39;');
}

export function metaName(name, content) {
    if (!content) return '';
    return `<meta name="${escapeAttr(name)}" content="${escapeAttr(content)}">\n`;
}

export function metaProp(prop, content) {
    if (!content) return '';
    return `<meta property="${escapeAttr(prop)}" content="${escapeAttr(content)}">\n`;
}

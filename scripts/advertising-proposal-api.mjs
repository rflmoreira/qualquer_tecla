/**
 * Router HTTP compartilhado para encaminhamento de propostas comerciais da Iara.
 * Envio real via API REST do Resend (fetch nativo do Node 20, sem dependências extras).
 * Credenciais exclusivamente via variáveis de ambiente (nunca expostas ao navegador).
 *
 * Limitação conhecida em serverless (Netlify Functions):
 * - O rate limiter, o cooldown e a deduplicação abaixo vivem em memória por
 *   instância/worker (best-effort) e NÃO garantem controle distribuído global
 *   entre múltiplas instâncias concorrentes.
 * - O sinal `elapsedMs`/`startedAt` é apenas uma heurística complementar contra
 *   submissões automatizadas instantâneas, nunca uma garantia de segurança.
 */
import { createHash } from 'node:crypto';
import {
    clientKey,
    createJsonBody,
    createRateLimiter,
    isSameSiteBrowserRequest
} from './lib/http-api-utils.mjs';

export const ROUTE_PATH = '/api/advertising-proposal';
export const MAX_BODY_BYTES = 16_000;
export const MIN_PROPOSAL_LEN = 15;
export const MAX_PROPOSAL_LEN = 4_000;
export const MIN_HUMAN_ELAPSED_MS = 1_200;
export const MAX_HUMAN_ELAPSED_MS = 24 * 60 * 60_000;
export const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
export const RATE_LIMIT_MAX = 3;
export const COOLDOWN_MS = 30_000;
export const DEDUPE_WINDOW_MS = 10 * 60_000;
export const RESEND_URL = 'https://api.resend.com/emails';
export const DEFAULT_RECIPIENT = 'redacao@qualquertecla.com.br';
export const EMAIL_SUBJECT = 'Nova proposta de publicidade — Qualquer Tecla';
export const ORIGIN_LABEL = 'Iara — Assistente do Qualquer Tecla';

const MAX_CONTEXT_TEXT_LEN = 240;
const MAX_URL_LEN = 500;
const MAX_TRACKED_KEYS = 5_000;
const EMAIL_ADDRESS_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const NAMED_ADDRESS_RE = /^[^<>\r\n"]{1,100}<([^<>\r\n]+)>$/;
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

// Same-origin estrito: não inclui cabeçalhos CORS permissivos.
export const RESPONSE_HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
};

export const jsonBody = createJsonBody(RESPONSE_HEADERS);

function getHeader(headers, name) {
    if (!headers) return '';
    const target = String(name || '').toLowerCase();
    if (typeof headers.get === 'function') {
        return String(headers.get(name) || headers.get(target) || '');
    }
    for (const [k, v] of Object.entries(headers)) {
        if (String(k).toLowerCase() === target) {
            return Array.isArray(v) ? String(v[0] || '') : String(v || '');
        }
    }
    return '';
}

function isValidEmailSpec(raw) {
    const value = String(raw || '').trim();
    if (!value || /[\r\n]/.test(value)) return false;
    if (EMAIL_ADDRESS_RE.test(value)) return true;
    const match = value.match(NAMED_ADDRESS_RE);
    if (!match) return false;
    return EMAIL_ADDRESS_RE.test(String(match[1] || '').trim());
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function sanitizeProposalText(raw) {
    return String(raw || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(CONTROL_CHARS_RE, '')
        .trim();
}

function sanitizeInlineText(raw, maxLen = MAX_CONTEXT_TEXT_LEN) {
    return String(raw || '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(CONTROL_CHARS_RE, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function sanitizePageUrl(raw) {
    const value = String(raw || '').trim().slice(0, MAX_URL_LEN);
    if (!value) return '';
    try {
        const parsed = new URL(value);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return '';
        }
        return parsed.href;
    } catch (_) {
        return '';
    }
}

function hasMeaningfulContent(text) {
    const alnumMatches = text.match(/[\p{L}\p{N}]/gu) || [];
    if (alnumMatches.length < 6) return false;
    const distinctChars = new Set(alnumMatches.map((ch) => ch.toLowerCase()));
    return distinctChars.size >= 4;
}

function formatReceivedAt(date) {
    const iso = date.toISOString();
    const brDate = new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeStyle: 'medium',
        timeZone: 'America/Sao_Paulo'
    }).format(date);
    return { iso, brDate };
}

function getEmailConfig() {
    const apiKey = String(process.env.RESEND_API_KEY || '').trim();
    const from = String(process.env.ADVERTISING_EMAIL_FROM || '').trim();
    const rawTo = String(process.env.ADVERTISING_EMAIL_TO || '').trim();
    const to = rawTo || DEFAULT_RECIPIENT;

    // Não assume remetente padrão nem domínio pré-verificado no Resend.
    if (!apiKey || !from || !isValidEmailSpec(from) || !isValidEmailSpec(to)) {
        return { ready: false, apiKey: '', from: '', to: DEFAULT_RECIPIENT };
    }
    return { ready: true, apiKey, from, to };
}

export function isAdvertisingEmailConfigured() {
    return getEmailConfig().ready;
}

async function readJsonPayload(opts = {}) {
    if (opts.body != null) {
        if (typeof opts.body === 'string') {
            if (Buffer.byteLength(opts.body, 'utf8') > MAX_BODY_BYTES) {
                return {
                    error: jsonBody(
                        { ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload muito grande.' },
                        413
                    )
                };
            }
            try {
                const parsed = JSON.parse(opts.body || '{}');
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('INVALID_SHAPE');
                }
                return { data: parsed };
            } catch (_) {
                return {
                    error: jsonBody(
                        { ok: false, code: 'INVALID_JSON', error: 'JSON inválido.' },
                        400
                    )
                };
            }
        }
        if (typeof opts.body === 'object' && !Array.isArray(opts.body)) {
            return { data: opts.body };
        }
        return {
            error: jsonBody({ ok: false, code: 'INVALID_JSON', error: 'JSON inválido.' }, 400)
        };
    }

    const req = opts.rawRequest;
    if (!req || typeof req.text !== 'function') {
        return {
            error: jsonBody(
                { ok: false, code: 'MISSING_BODY', error: 'Corpo da requisição ausente.' },
                400
            )
        };
    }

    let text;
    try {
        text = await req.text();
    } catch (_) {
        return {
            error: jsonBody(
                {
                    ok: false,
                    code: 'BODY_READ_ERROR',
                    error: 'Não foi possível ler o corpo da requisição.'
                },
                400
            )
        };
    }

    if (Buffer.byteLength(text || '', 'utf8') > MAX_BODY_BYTES) {
        return {
            error: jsonBody(
                { ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Payload muito grande.' },
                413
            )
        };
    }

    try {
        const parsed = JSON.parse(text || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('INVALID_SHAPE');
        }
        return { data: parsed };
    } catch (_) {
        return {
            error: jsonBody({ ok: false, code: 'INVALID_JSON', error: 'JSON inválido.' }, 400)
        };
    }
}

function buildEmailBodies({ proposal, brDate, iso, articleTitle, articleSlug, pageUrl }) {
    const contextLines = [];
    if (articleTitle) contextLines.push(`Matéria de origem: ${articleTitle}`);
    if (articleSlug) contextLines.push(`Slug: ${articleSlug}`);
    if (pageUrl) contextLines.push(`Página: ${pageUrl}`);

    const textParts = [
        EMAIL_SUBJECT,
        '='.repeat(EMAIL_SUBJECT.length),
        '',
        `Origem: ${ORIGIN_LABEL}`,
        `Recebido em: ${brDate} (Horário de Brasília) | ${iso}`,
        ...contextLines,
        '',
        'Proposta enviada:',
        '-'.repeat(40),
        proposal,
        '-'.repeat(40)
    ];

    const htmlContextItems = [];
    if (articleTitle) {
        htmlContextItems.push(
            `<li><strong>Matéria de origem:</strong> ${escapeHtml(articleTitle)}</li>`
        );
    }
    if (articleSlug) {
        htmlContextItems.push(`<li><strong>Slug:</strong> ${escapeHtml(articleSlug)}</li>`);
    }
    if (pageUrl) {
        const safeHref = escapeHtml(pageUrl);
        htmlContextItems.push(
            `<li><strong>Página:</strong> <a href="${safeHref}">${safeHref}</a></li>`
        );
    }

    const htmlProposal = escapeHtml(proposal).replace(/\n/g, '<br>');

    const html = [
        '<!DOCTYPE html>',
        '<html lang="pt-BR">',
        '<body style="font-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', sans-serif; color: #1a1a1a; line-height: 1.5; max-width: 640px; margin: 0 auto; padding: 16px;">',
        `<h2 style="margin: 0 0 12px; font-size: 18px;">${escapeHtml(EMAIL_SUBJECT)}</h2>`,
        '<ul style="margin: 0 0 16px; padding-left: 18px; color: #333; font-size: 14px;">',
        `<li><strong>Origem:</strong> ${escapeHtml(ORIGIN_LABEL)}</li>`,
        `<li><strong>Recebido em:</strong> ${escapeHtml(brDate)} (Horário de Brasília) &mdash; <code>${escapeHtml(iso)}</code></li>`,
        ...htmlContextItems,
        '</ul>',
        '<h3 style="margin: 16px 0 8px; font-size: 15px;">Proposta enviada</h3>',
        `<div style="background: #f5f5f5; border-left: 3px solid #d4a017; padding: 12px 14px; border-radius: 4px; font-size: 14px; word-break: break-word;">${htmlProposal}</div>`,
        '</body>',
        '</html>'
    ].join('\n');

    return { text: textParts.join('\n'), html };
}

function pruneMap(map, now, ttlMs) {
    if (map.size <= MAX_TRACKED_KEYS) return;
    for (const [key, at] of map) {
        if (now - at >= ttlMs) {
            map.delete(key);
        }
    }
}

/**
 * Cria um handler HTTP isolado (útil para testes determinísticos com mock de fetch).
 */
export function createAdvertisingProposalHandler({
    fetchImpl = (...args) => globalThis.fetch(...args),
    nowImpl = () => Date.now(),
    cooldownMs = COOLDOWN_MS,
    rateLimitWindowMs = RATE_LIMIT_WINDOW_MS,
    rateLimitMax = RATE_LIMIT_MAX,
    dedupeWindowMs = DEDUPE_WINDOW_MS
} = {}) {
    // Estado em memória (best-effort por instância/worker).
    const checkRateLimit = createRateLimiter({
        windowMs: rateLimitWindowMs,
        max: rateLimitMax
    });
    /** @type {Map<string, number>} */
    const lastSuccessByIp = new Map();
    /** @type {Map<string, number>} */
    const recentProposalHashes = new Map();

    return async function handleAdvertisingProposalApi(url, method, opts = {}) {
        const normalizedMethod = String(method || 'GET').toUpperCase();
        if (normalizedMethod !== 'POST') {
            return {
                status: 405,
                headers: {
                    'Content-Type': 'application/json; charset=utf-8',
                    Allow: 'POST',
                    ...RESPONSE_HEADERS
                },
                body: JSON.stringify({
                    ok: false,
                    code: 'METHOD_NOT_ALLOWED',
                    error: 'Método não permitido.'
                })
            };
        }

        const path = url && typeof url.pathname === 'string'
            ? url.pathname.replace(/\/+$/, '')
            : '';
        if (path !== ROUTE_PATH && !path.endsWith('/advertising-proposal')) {
            return jsonBody(
                { ok: false, code: 'NOT_FOUND', error: 'Rota não encontrada.' },
                404
            );
        }

        if (!isSameSiteBrowserRequest(url, opts)) {
            return jsonBody(
                {
                    ok: false,
                    code: 'FORBIDDEN_ORIGIN',
                    error: 'Envio permitido apenas a partir do portal Qualquer Tecla.'
                },
                403
            );
        }

        const contentType = getHeader(opts.headers, 'content-type').toLowerCase();
        if (!contentType.includes('application/json')) {
            return jsonBody(
                {
                    ok: false,
                    code: 'UNSUPPORTED_MEDIA_TYPE',
                    error: 'Formato de requisição inválido. Use application/json.'
                },
                415
            );
        }

        const parsed = await readJsonPayload(opts);
        if (parsed.error) return parsed.error;

        const data = parsed.data || {};
        if (data.channel !== 'advertising') {
            return jsonBody(
                {
                    ok: false,
                    code: 'INVALID_CHANNEL',
                    error: 'Contexto comercial inválido.'
                },
                400
            );
        }

        // Honeypot silencioso: rejeita antes de consumir quota do provedor.
        if (String(data.website || '').trim().length > 0) {
            return jsonBody(
                {
                    ok: false,
                    code: 'SPAM_DETECTED',
                    error: 'Não foi possível validar sua proposta.'
                },
                400
            );
        }

        const now = nowImpl();

        // Heurística complementar contra envios automatizados instantâneos (não é garantia de segurança).
        let elapsedMs = null;
        if (data.elapsedMs !== undefined && data.elapsedMs !== null && data.elapsedMs !== '') {
            const candidate = Number(data.elapsedMs);
            if (!Number.isFinite(candidate) || candidate < 0 || candidate > MAX_HUMAN_ELAPSED_MS) {
                return jsonBody(
                    {
                        ok: false,
                        code: 'TOO_FAST',
                        error: 'Aguarde um instante, revise sua proposta e tente enviar novamente.'
                    },
                    400
                );
            }
            elapsedMs = candidate;
        } else if (data.startedAt !== undefined && data.startedAt !== null && data.startedAt !== '') {
            const startedAt = Number(data.startedAt);
            const candidate = now - startedAt;
            if (!Number.isFinite(startedAt) || candidate < 0 || candidate > MAX_HUMAN_ELAPSED_MS) {
                return jsonBody(
                    {
                        ok: false,
                        code: 'TOO_FAST',
                        error: 'Aguarde um instante, revise sua proposta e tente enviar novamente.'
                    },
                    400
                );
            }
            elapsedMs = candidate;
        }

        if (elapsedMs !== null && elapsedMs < MIN_HUMAN_ELAPSED_MS) {
            return jsonBody(
                {
                    ok: false,
                    code: 'TOO_FAST',
                    error: 'Aguarde um instante, revise sua proposta e tente enviar novamente.'
                },
                400
            );
        }

        const proposal = sanitizeProposalText(data.proposal);
        if (proposal.length < MIN_PROPOSAL_LEN) {
            return jsonBody(
                {
                    ok: false,
                    code: 'PROPOSAL_TOO_SHORT',
                    error: `Descreva sua proposta com pelo menos ${MIN_PROPOSAL_LEN} caracteres.`
                },
                400
            );
        }
        if (proposal.length > MAX_PROPOSAL_LEN) {
            return jsonBody(
                {
                    ok: false,
                    code: 'PROPOSAL_TOO_LONG',
                    error: `Sua proposta ultrapassa o limite de ${MAX_PROPOSAL_LEN} caracteres.`
                },
                400
            );
        }
        if (!hasMeaningfulContent(proposal)) {
            return jsonBody(
                {
                    ok: false,
                    code: 'PROPOSAL_INVALID',
                    error: 'Por favor, escreva uma proposta válida com informações sobre sua marca ou ideia.'
                },
                400
            );
        }

        const ipKey = clientKey(opts.clientIp);
        pruneMap(lastSuccessByIp, now, cooldownMs);
        pruneMap(recentProposalHashes, now, dedupeWindowMs);

        const dedupeHash = createHash('sha256')
            .update(`${ipKey}::${proposal.toLowerCase()}`)
            .digest('hex');

        const lastDuplicateAt = recentProposalHashes.get(dedupeHash);
        if (lastDuplicateAt && now - lastDuplicateAt < dedupeWindowMs) {
            return jsonBody(
                {
                    ok: false,
                    code: 'DUPLICATE_PROPOSAL',
                    error: 'Esta proposta já foi recebida recentemente. Aguarde antes de reenviar o mesmo texto.'
                },
                429
            );
        }

        const lastSuccessAt = lastSuccessByIp.get(ipKey);
        if (lastSuccessAt && now - lastSuccessAt < cooldownMs) {
            return jsonBody(
                {
                    ok: false,
                    code: 'RATE_LIMITED',
                    error: 'Aguarde alguns segundos antes de enviar uma nova proposta.'
                },
                429
            );
        }

        if (!checkRateLimit(opts.clientIp)) {
            return jsonBody(
                {
                    ok: false,
                    code: 'RATE_LIMITED',
                    error: 'Muitas tentativas em pouco tempo. Tente novamente em alguns minutos.'
                },
                429
            );
        }

        const emailConfig = getEmailConfig();
        if (!emailConfig.ready) {
            return jsonBody(
                {
                    ok: false,
                    code: 'EMAIL_SERVICE_UNAVAILABLE',
                    error: 'O envio de propostas está temporariamente indisponível. Tente novamente em instantes.'
                },
                503
            );
        }

        const articleTitle = sanitizeInlineText(data.articleTitle);
        const articleSlug = sanitizeInlineText(data.articleSlug, 160);
        const pageUrl = sanitizePageUrl(data.pageUrl);
        const { iso, brDate } = formatReceivedAt(new Date(now));
        const { text, html } = buildEmailBodies({
            proposal,
            brDate,
            iso,
            articleTitle,
            articleSlug,
            pageUrl
        });

        let upstreamRes;
        try {
            upstreamRes = await fetchImpl(RESEND_URL, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${emailConfig.apiKey}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    from: emailConfig.from,
                    to: [emailConfig.to],
                    subject: EMAIL_SUBJECT,
                    text,
                    html
                }),
                signal: AbortSignal.timeout(15_000)
            });
        } catch (err) {
            const errName = String((err && err.name) || '');
            if (errName === 'TimeoutError' || errName === 'AbortError') {
                return jsonBody(
                    {
                        ok: false,
                        code: 'EMAIL_TIMEOUT',
                        error: 'O serviço de e-mail demorou para responder. Tente novamente.'
                    },
                    504
                );
            }
            return jsonBody(
                {
                    ok: false,
                    code: 'EMAIL_UPSTREAM_ERROR',
                    error: 'Não foi possível encaminhar sua proposta no momento. Tente novamente.'
                },
                502
            );
        }

        if (!upstreamRes || !upstreamRes.ok) {
            return jsonBody(
                {
                    ok: false,
                    code: 'EMAIL_UPSTREAM_ERROR',
                    error: 'Não foi possível encaminhar sua proposta no momento. Tente novamente.'
                },
                502
            );
        }

        // Registra dedupe e cooldown apenas após confirmação 2xx do provedor,
        // para não bloquear reenvio legítimo depois de falhas temporárias.
        recentProposalHashes.set(dedupeHash, now);
        lastSuccessByIp.set(ipKey, now);

        return jsonBody({ ok: true, receivedAt: iso }, 200);
    };
}

export const handleAdvertisingProposalApi = createAdvertisingProposalHandler();

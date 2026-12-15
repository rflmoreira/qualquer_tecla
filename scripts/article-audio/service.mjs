/**
 * service.mjs — Domínio de Serviço e API HTTP do Qualquer Tecla (ALT42).
 * 
 * Consolidação da camada de orquestração de serviço para síntese de artigos,
 * controle de concorrência por slug, entrega pública de áudios e roteamento HTTP
 * compatível com Netlify Functions e o servidor local de desenvolvimento.
 */
import { requireAdminAuth } from '../admin-auth.mjs';
import { createJsonBody, createRateLimiter, isSameSiteBrowserRequest } from '../lib/http-api-utils.mjs';
import {
    EDITORIAL_OUTRO_PAUSE_MS,
    buildFullScript,
    buildMinimalSynthesisPlan,
    buildSummaryScript
} from './speech.mjs';
import { isGeminiTtsConfigured, synthesizeToWav } from './tts.mjs';
import {
    publicationProcessing,
    validateFullWav,
    resolveEffectiveFullProfile
} from './audio.mjs';
import {
    findReusableArticleAudio,
    getArticleAudioWav,
    getArticleAudioMeta,
    publicAudioUrl,
    putArticleAudio,
    safeSlug
} from './storage.mjs';

// ============================================================================
// 1. CONSTANTES E CONTROLE DE CONCORRÊNCIA
// ============================================================================

const MAX_BODY_BYTES = 200_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 12;
const MAX_SLUG_LEN = 200;

export const CORS_HEADERS = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, Authorization'
};

/** @type {Map<string, Promise<unknown>>} lock chain por slug (mesmo processo). */
const slugGenerateLocks = new Map();

/**
 * Serializa gerações do mesmo slug neste isolate (publish + gerar, cliques duplos).
 * Sem infraestrutura externa — adequado a Node local e um isolate Netlify.
 *
 * @template T
 * @param {string} slug
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withArticleAudioSlugLock(slug, fn) {
    const key = safeSlug(slug);
    const previous = slugGenerateLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const chained = previous.catch(() => {}).then(() => gate);
    slugGenerateLocks.set(key, chained);
    await previous.catch(() => {});
    try {
        return await fn();
    } finally {
        release();
        if (slugGenerateLocks.get(key) === chained) {
            slugGenerateLocks.delete(key);
        }
    }
}

/** Limpa locks (apenas testes). */
export function resetArticleAudioSlugLocksForTesting() {
    slugGenerateLocks.clear();
}

/**
 * Normaliza e valida o tipo de áudio ('summary' ou 'full').
 * @param {string} [raw]
 * @returns {'summary'|'full'|''}
 */
export function parseAudioKind(raw) {
    const k = String(raw || '').trim().toLowerCase();
    if (k === 'summary' || k === 'full') return k;
    return '';
}

// ============================================================================
// 2. ORQUESTRAÇÃO DE GERAÇÃO E RECUPERAÇÃO DE DOMÍNIO
// ============================================================================

/**
 * Orquestra a geração de áudio de uma matéria com validação, reuso idempotente e processamento acústico.
 *
 * @param {{
 *   slug: string,
 *   kind: 'summary'|'full',
 *   text?: string,
 *   summary?: string,
 *   title?: string,
 *   subtitle?: string,
 *   content?: string
 * }} input
 * @param {{ allowFullSynthesis?: boolean, profile?: string }} [options]
 * @returns {Promise<{
 *   ok: true,
 *   reused: boolean,
 *   kind: 'summary'|'full',
 *   slug: string,
 *   hash: string,
 *   url: string,
 *   generated_at: string|null,
 *   bytes: number
 * }>}
 */
export async function generateArticleAudio(input, options = {}) {
    const rawSlug = String(input?.slug || '').trim().slice(0, MAX_SLUG_LEN);
    const slug = safeSlug(rawSlug);
    const kind = parseAudioKind(input?.kind);

    if (!rawSlug || !slug || !kind) {
        const err = new Error('INVALID_PARAMS');
        err.code = 'INVALID_PARAMS';
        throw err;
    }

    let script;
    if (kind === 'summary') {
        script = buildSummaryScript(input.text || input.summary || '');
    } else if (input.text) {
        script = buildFullScript({ content: input.text }, { cap: false });
    } else {
        script = buildFullScript({
            title: input.title,
            subtitle: input.subtitle,
            content: input.content
        });
    }

    if (!script.text || script.text.length < 8) {
        const err = new Error('INSUFFICIENT_TEXT');
        err.code = 'INSUFFICIENT_TEXT';
        throw err;
    }

    return withArticleAudioSlugLock(slug, async () => {
        // Idempotência: mesmo hash + WAV íntegro -> não sintetiza novamente
        const reusable = await findReusableArticleAudio(slug, kind, script.hash);
        if (reusable) {
            console.info(
                `[article-audio] reuso de áudio (mesmo hash ${script.hash.slice(0, 10)}) slug=${slug} kind=${kind}`
            );
            const audioUrl = publicAudioUrl(slug, kind, script.hash);
            return {
                ok: true,
                reused: true,
                kind,
                slug,
                hash: script.hash,
                url: audioUrl,
                generated_at: reusable.meta?.generatedAt || reusable.generated_at,
                bytes: reusable.wav ? reusable.wav.length : reusable.bytes || 0
            };
        }

        // Blindagem contra sobrescrita indevida de ativos oficiais validados
        const existingMeta = await getArticleAudioMeta(slug, kind);
        if (existingMeta && existingMeta.hash !== script.hash) {
            const isProtectedArticle = Boolean(existingMeta.wavSha256 || existingMeta.processingProfile);
            if (isProtectedArticle && !options.allowOverwrite) {
                const err = new Error(
                    `Sobrescrita não autorizada para slug canônico '${slug}' (${kind}). O áudio publicado permanece ativo.`
                );
                err.code = 'TTS_OVERWRITE_DISALLOWED';
                throw err;
            }
        }

        // Proteção contra timeout serverless em leitura completa
        if (kind === 'full' && !options.allowFullSynthesis) {
            const err = new Error('TTS_FULL_REQUIRES_CLI_PREGEN');
            err.code = 'TTS_FULL_REQUIRES_CLI_PREGEN';
            throw err;
        }

        const effectiveProfile = resolveEffectiveFullProfile(options, input);
        const processCalls = publicationProcessing(kind, { profile: effectiveProfile });
        console.info(
            `[article-audio] processamento ${processCalls ? processCalls.profile : 'cru'} slug=${slug} kind=${kind}`
        );
        const reports = [];
        const minimalCalls = buildMinimalSynthesisPlan(script.segments);
        const pausesAfterMs = Array.isArray(script.sections)
            ? script.sections.map((s) => s.pauseAfterMs || 0)
            : undefined;
        const wav = await synthesizeToWav(
            script.text,
            processCalls
                ? { segments: minimalCalls, pausesAfterMs, outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS, processCalls, reportSink: reports }
                : { segments: minimalCalls, pausesAfterMs, outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS }
        );
        const generatedAt = new Date().toISOString();
        const processing = kind === 'full' ? validateFullWav(wav, reports, { profile: effectiveProfile }) : null;
        const meta = await putArticleAudio(
            slug,
            kind,
            {
                hash: script.hash,
                wav,
                generatedAt,
                processing
            },
            { profile: effectiveProfile }
        );
        const audioUrl = publicAudioUrl(slug, kind, meta.hash);
        return {
            ok: true,
            reused: false,
            kind,
            slug: meta.slug,
            hash: meta.hash,
            url: audioUrl,
            generated_at: meta.generatedAt,
            bytes: wav.length
        };
    });
}

/**
 * Busca o áudio da matéria para entrega pública.
 * @param {{ slug: string, kind: 'summary'|'full', hash?: string }} params
 */
export async function getArticleAudio(params) {
    const rawSlug = String(params?.slug || '').trim().slice(0, MAX_SLUG_LEN);
    const slug = safeSlug(rawSlug);
    const kind = parseAudioKind(params?.kind);
    const hash = String(params?.hash || '').trim();

    if (!rawSlug || !slug || !kind) {
        return null;
    }

    const item = await getArticleAudioWav(slug, kind, hash || undefined);
    if (!item || !item.wav) return null;

    const cacheControl = hash
        ? 'public, max-age=31536000, immutable'
        : 'public, max-age=300, stale-while-revalidate=86400';

    return {
        wav: item.wav,
        contentType: item.contentType || 'audio/wav',
        cacheControl,
        contentLength: String(item.wav.length),
        meta: item.meta
    };
}

// ============================================================================
// 3. CAMADA DE TRANSPORTE HTTP (NETLIFY / SERVE)
// ============================================================================

const checkRateLimit = createRateLimiter({
    windowMs: RATE_LIMIT_WINDOW_MS,
    max: RATE_LIMIT_MAX
});

export const jsonBody = createJsonBody(CORS_HEADERS);

function binaryBody(buf, contentType, status = 200, extraHeaders = {}) {
    return {
        status,
        headers: {
            'Content-Type': contentType,
            ...CORS_HEADERS,
            ...extraHeaders
        },
        body: buf,
        isBinary: true
    };
}

async function readJsonBody(opts) {
    let text = '';
    if (typeof opts.body === 'string') {
        text = opts.body;
    } else if (opts.body && typeof opts.body === 'object') {
        return { data: opts.body };
    } else if (opts.rawRequest && typeof opts.rawRequest.text === 'function') {
        text = await opts.rawRequest.text();
    }
    if (!text || !text.trim()) {
        return { error: 'Corpo da requisição vazio.' };
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
        return { error: 'Payload excede o limite permitido (200 KB).' };
    }
    try {
        return { data: JSON.parse(text) };
    } catch (_) {
        return { error: 'JSON inválido no corpo da requisição.' };
    }
}

function normalizePath(pathname) {
    return String(pathname || '')
        .replace(/\/+/g, '/')
        .replace(/\/$/, '') || '/';
}

function parseKind(raw) {
    return parseAudioKind(raw);
}

async function handleGenerate(url, opts) {
    const clientIp = opts.clientIp || opts.headers?.['x-forwarded-for'] || 'unknown';
    if (!checkRateLimit(clientIp)) {
        return jsonBody({ error: 'Muitas requisições. Aguarde um minuto.' }, 429);
    }

    const auth = requireAdminAuth(opts);
    if (!auth.ok) {
        const isLocalDev = Boolean(
            process.env.NETLIFY_DEV === 'true' ||
            process.env.NODE_ENV === 'development' ||
            url.hostname === 'localhost' ||
            url.hostname === '127.0.0.1'
        );
        const sameSite = isSameSiteBrowserRequest(url, opts);
        if (!isLocalDev || !sameSite) {
            return jsonBody({ error: 'Não autorizado. Faça login no admin.' }, 401);
        }
    }

    if (!isGeminiTtsConfigured()) {
        return jsonBody({ error: 'TTS não configurado. Defina GEMINI_API_KEY no ambiente.' }, 503);
    }

    const { data: parsed, error: parseErr } = await readJsonBody(opts);
    if (parseErr) {
        return jsonBody({ error: parseErr }, 400);
    }

    try {
        const result = await generateArticleAudio(parsed);
        return jsonBody(result);
    } catch (err) {
        const code = String(err && err.code ? err.code : err && err.message ? err.message : '');
        if (code === 'INVALID_PARAMS') {
            return jsonBody({ error: 'Parâmetros inválidos. Informe slug e kind (summary ou full).' }, 400);
        }
        if (code === 'INSUFFICIENT_TEXT') {
            return jsonBody({ error: 'Texto insuficiente para gerar áudio.' }, 400);
        }
        if (code === 'TTS_SCHEMA_ERROR') {
            return jsonBody(
                {
                    error: 'Erro interno na formatação da requisição de áudio.',
                    code: 'TTS_SCHEMA_ERROR',
                    detail: err.detail || undefined
                },
                500
            );
        }
        if (code === 'QUOTA' || code === 'RATE_LIMIT' || /quota|exhausted/i.test(code)) {
            return jsonBody(
                {
                    error: 'Cota de áudio temporariamente esgotada. Tente novamente mais tarde.',
                    code: 'QUOTA'
                },
                503
            );
        }
        if (code === 'TTS_BILLING_REQUIRED') {
            return jsonBody(
                {
                    error: 'Serviço de áudio indisponível por pendência de faturamento no provedor.',
                    code: 'TTS_BILLING_REQUIRED'
                },
                503
            );
        }
        if (code === 'TTS_PROJECT_PERMISSION_DENIED' || code === 'TTS_FORBIDDEN') {
            return jsonBody(
                {
                    error: 'Acesso ao serviço de áudio não autorizado no provedor.',
                    code: 'TTS_PERMISSION_DENIED'
                },
                503
            );
        }
        if (code === 'TTS_MODEL_NOT_FOUND') {
            return jsonBody(
                {
                    error: 'Modelo de áudio configurado não está disponível no provedor.',
                    code: 'TTS_MODEL_NOT_FOUND'
                },
                503
            );
        }
        if (code === 'TTS_FULL_REQUIRES_CLI_PREGEN') {
            return jsonBody(
                {
                    error: 'A leitura completa de matérias deve ser pré-gerada via CLI antes da publicação para evitar timeout serverless.',
                    code: 'TTS_FULL_REQUIRES_CLI_PREGEN'
                },
                409
            );
        }
        if (code === 'TTS_OVERWRITE_DISALLOWED') {
            return jsonBody(
                {
                    error:
                        err.message ||
                        'Já existe um áudio verificado para este artigo. A substituição de ativos oficiais exige autorização explícita.',
                    code: 'TTS_OVERWRITE_DISALLOWED'
                },
                409
            );
        }
        if (
            code === 'TTS_FULL_UNVERIFIED' ||
            code === 'TTS_FULL_INVALID' ||
            code === 'TTS_PROCESSING_INCOMPLETE' ||
            code === 'TTS_LOUDNESS_UNRELIABLE' ||
            code === 'TTS_LOUDNESS_OUT_OF_RANGE' ||
            code === 'TTS_TRUE_PEAK_EXCEEDED' ||
            code === 'TTS_LIMITER_EXCESSIVE' ||
            code === 'TTS_CLIPPED'
        ) {
            return jsonBody(
                {
                    error: 'A leitura completa não foi publicada. O áudio existente, se houver, foi preservado.',
                    code
                },
                409
            );
        }
        if (code === 'TTS_TOKEN_COUNT_FAILED') {
            return jsonBody(
                {
                    error: 'Não foi possível validar o tamanho do texto antes da síntese. O áudio não foi gerado.',
                    code: 'TTS_TOKEN_COUNT_FAILED'
                },
                502
            );
        }
        return jsonBody({ error: 'Não foi possível sintetizar este texto.' }, 502);
    }
}

async function handleGetAudio(url) {
    const slug = String(url.searchParams.get('slug') || '')
        .trim()
        .slice(0, MAX_SLUG_LEN);
    const kind = parseKind(url.searchParams.get('kind'));
    const hash = String(url.searchParams.get('v') || url.searchParams.get('hash') || '').trim();

    if (!slug || !kind) {
        return jsonBody({ error: 'Parâmetros inválidos.' }, 400);
    }

    try {
        const found = await getArticleAudio({ slug, kind, hash });
        if (!found) {
            return jsonBody({ error: 'Áudio não encontrado.' }, 404);
        }

        return binaryBody(found.wav, found.contentType, 200, {
            'Cache-Control': found.cacheControl,
            'Content-Length': found.contentLength
        });
    } catch (_) {
        return jsonBody({ error: 'Parâmetros inválidos.' }, 400);
    }
}

/**
 * Ponto de entrada unificado para a API HTTP de áudio de artigos.
 * @param {URL} url
 * @param {string} method
 * @param {{ clientIp?: string, origin?: string, referer?: string, headers?: object, body?: string|object, rawRequest?: Request }} [opts]
 */
export async function handleArticleAudioApi(url, method, opts = {}) {
    if (method === 'OPTIONS') {
        return { status: 204, headers: CORS_HEADERS, body: null };
    }

    const path = normalizePath(url.pathname);

    if (method === 'POST' && (path.endsWith('/article-audio/generate') || path === '/api/article-audio/generate')) {
        return handleGenerate(url, opts);
    }

    if (method === 'GET' && (path.endsWith('/article-audio') || path === '/api/article-audio')) {
        return handleGetAudio(url);
    }

    if (method === 'POST' && (path.endsWith('/article-audio') || path === '/api/article-audio')) {
        return jsonBody({ error: 'Use POST /api/article-audio/generate' }, 404);
    }

    return jsonBody({ error: 'Rota não encontrada' }, 404);
}

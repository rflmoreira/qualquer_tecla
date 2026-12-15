/**
 * tts.mjs — Domínio da Síntese Gemini TTS do Qualquer Tecla (ALT42).
 * 
 * Consolidação coesa da diretiva vocal canônica única (STYLE_DIRECTIVE),
 * do gerenciador de pool de chaves API (cooldowns, rotação, classificação de erros)
 * e do gateway REST com a Gemini API (generateContent e countTokens).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    buildChunkSynthesisPlan,
    GEMINI_TTS_MODEL_TOKEN_LIMIT,
    GEMINI_TTS_INPUT_TOKEN_LIMIT,
    TTS_PROJECT_TOKEN_BUDGET
} from './speech.mjs';
import {
    explicitCallProcessing,
    extractInlineAudio,
    finalizeCalls,
    validateFullWav,
    processPodcastStudioBuffer,
    FULL_LOUDNESS_TARGET_LUFS,
    CANONICAL_AUDIO_PROFILE,
    pcmToWav
} from './audio.mjs';

// ============================================================================
// 1. CONFIGURAÇÃO CANÔNICA DE PRODUÇÃO
// ============================================================================

export const GEMINI_MODEL = 'gemini-3.1-flash-tts-preview';
export const GEMINI_VOICE = 'Leda';
export const DEFAULT_SAMPLE_RATE = 24000;

/** Diretiva vocal canônica global única do Qualquer Tecla. */
export const STYLE_DIRECTIVE =
    'Natural Brazilian Portuguese narration by a woman in her mid-to-late twenties, with a warm, confident, engaging, and conversational voice and a natural podcast-style delivery. Maintain a fluid and consistent pace with expressive, controlled intonation and no sharp vocal peaks. Use authentic standard English phonetics for English and technical terms. For direct, rhetorical, and complex questions, use a natural rising interrogative inflection. Avoid commercial delivery, theatrical drama, and artificial rush.';

/**
 * Teto oficial do modelo: 8.192 tokens de entrada (documentação da Gemini API).
 * https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-tts-preview
 * Orçamento efetivo de tokens por chamada do Qualquer Tecla: 4.096 tokens úteis.
 * A margem de segurança estrutural de 50% (4.096 tokens) em relação ao teto do modelo (8.192)
 * já está incorporada no orçamento do projeto e NÃO é subtraída duas vezes.
 */
export const TTS_INPUT_TOKEN_BUDGET = TTS_PROJECT_TOKEN_BUDGET;
export const TTS_TOKEN_SAFETY_MARGIN = GEMINI_TTS_MODEL_TOKEN_LIMIT - TTS_INPUT_TOKEN_BUDGET;

const MAX_NETWORK_ATTEMPTS = 4;
const MAX_SOFT_429_ATTEMPTS = 3;
const MAX_UPSTREAM_ATTEMPTS = 3;
const MAX_EMPTY_AUDIO_ATTEMPTS = 2;
const MAX_WAIT_MS = 180_000;

// ============================================================================
// 2. GERENCIADOR DE CHAVES GEMINI API (KEY MANAGER)
// ============================================================================

/** @enum {string} */
export const FailReason = /** @type {const} */ ({
    QUOTA: 'quota',
    RATE_LIMIT: 'rate_limit',
    INVALID: 'invalid',
    UPSTREAM: 'upstream',
    NETWORK: 'network'
});

export const COOLDOWN_MS = {
    [FailReason.QUOTA]: 60 * 60_000, // 60 minutos — cota esgotada no dia
    [FailReason.RATE_LIMIT]: 90_000, // 90 segundos — burst temporário
    [FailReason.INVALID]: Infinity, // Permanente até restart — chave revogada
    [FailReason.UPSTREAM]: 30_000, // 30 segundos — problema do servidor
    [FailReason.NETWORK]: 15_000 // 15 segundos — rede transitória
};

export const MAX_KEYS = 16;

export class GeminiKeyManager {
    /** @type {Array<{ key: string, index: number, active: boolean, reason: string|null, cooldownUntil: number, successes: number, failures: number, lastUsedAt: number }>} */
    #keys = [];

    /** Índice 0-based no array #keys do último key retornado (round-robin estável). */
    #cursor = -1;

    constructor(keyValues) {
        const values = keyValues || GeminiKeyManager.readKeysFromEnv();
        this.#keys = values.slice(0, MAX_KEYS).map((key, i) => ({
            key,
            index: i + 1,
            active: true,
            reason: null,
            cooldownUntil: 0,
            successes: 0,
            failures: 0,
            lastUsedAt: 0
        }));
    }

    static readKeysFromEnv() {
        const keys = [];
        for (let i = 1; i <= MAX_KEYS; i++) {
            const v = String(process.env[`GEMINI_API_KEY_${i}`] || '').trim();
            if (v) keys.push(v);
        }
        if (keys.length > 0) return keys.slice(0, MAX_KEYS);

        const csv = String(process.env.GEMINI_API_KEYS || '').trim();
        if (csv) {
            const parsed = csv
                .split(',')
                .map((k) => k.trim())
                .filter(Boolean)
                .slice(0, MAX_KEYS);
            if (parsed.length > 0) return parsed;
        }

        const single = String(process.env.GEMINI_API_KEY || '').trim();
        if (single) return [single];

        // Fallback determinístico: carrega chaves de .env caso process.env ainda não tenha sido populado
        try {
            const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
            const envFile = path.join(rootDir, '.env');
            if (fs.existsSync(envFile)) {
                const text = fs.readFileSync(envFile, 'utf8');
                for (const line of text.split(/\r?\n/)) {
                    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
                    if (!m) continue;
                    const k = m[1];
                    const val = m[2].replace(/^['"]|['"]$/g, '').trim();
                    if (val && !process.env[k]) {
                        process.env[k] = val;
                    }
                }
            }
            for (let i = 1; i <= MAX_KEYS; i++) {
                const v = String(process.env[`GEMINI_API_KEY_${i}`] || '').trim();
                if (v) keys.push(v);
            }
            if (keys.length > 0) return keys.slice(0, MAX_KEYS);
            const singleFallback = String(process.env.GEMINI_API_KEY || '').trim();
            if (singleFallback) return [singleFallback];
        } catch (_) {}

        return [];
    }

    isConfigured() {
        return this.#keys.length > 0;
    }

    acquire(options = {}) {
        this.#refreshCooldowns();

        const { stickyIndex, excludeIndex } = options;

        if (stickyIndex != null) {
            const candidate = this.#findByIndex(stickyIndex);
            if (candidate && candidate.active) {
                candidate.lastUsedAt = Date.now();
                return { key: candidate.key, index: candidate.index };
            }
        }

        const available = this.#keys.filter(
            (k) => k.active && (excludeIndex == null || k.index !== excludeIndex)
        );

        if (available.length === 0) {
            const allQuotaOrInvalid = this.#keys.length > 0 && this.#keys.every(
                (k) => !k.active && (k.reason === FailReason.QUOTA || k.cooldownUntil === Infinity)
            );
            if (allQuotaOrInvalid) {
                throw new Error('QUOTA');
            }
            const minCooldown = this.#keys.length > 0
                ? Math.min(...this.#keys.map((k) => k.cooldownUntil))
                : 0;
            const retryAfterMs = Math.max(0, minCooldown - Date.now());
            const err = new Error('ALL_COOLING');
            err.retryAfterMs = retryAfterMs;
            throw err;
        }

        this.#cursor = (this.#cursor + 1) % available.length;
        const chosen = available[this.#cursor];
        chosen.lastUsedAt = Date.now();
        return { key: chosen.key, index: chosen.index };
    }

    getNextKey(options = {}) {
        return this.acquire(options);
    }

    markSuccess(index) {
        const k = this.#findByIndex(index);
        if (k) {
            k.successes += 1;
            k.failures = 0;
            k.reason = null;
        }
    }

    markFailed(index, reason, options = {}) {
        const k = this.#findByIndex(index);
        if (!k) return;

        k.failures += 1;
        k.reason = reason;

        const cooldown =
            options.cooldownMs != null
                ? options.cooldownMs
                : COOLDOWN_MS[reason] || COOLDOWN_MS[FailReason.RATE_LIMIT];

        if (cooldown === Infinity) {
            k.active = false;
            k.cooldownUntil = Infinity;
            console.warn(`[key-manager] key-${index} desativada permanentemente (${reason})`);
        } else {
            k.active = false;
            k.cooldownUntil = Date.now() + cooldown;
            console.warn(
                `[key-manager] key-${index} → cooldown ${Math.round(cooldown / 1000)}s (${reason})`
            );
        }
    }

    hasOtherAvailableKey(currentIndex) {
        this.#refreshCooldowns();
        return this.#keys.some((k) => k.active && k.index !== currentIndex);
    }

    hasAvailableKey() {
        this.#refreshCooldowns();
        return this.#keys.some((k) => k.active);
    }

    getStats() {
        this.#refreshCooldowns();
        const keys = this.#keys.map((k) => ({
            id: `key-${k.index}`,
            index: k.index,
            active: k.active,
            reason: k.reason,
            successes: k.successes,
            failures: k.failures,
            cooldownRemaining: k.active
                ? 0
                : k.cooldownUntil === Infinity
                  ? 'permanente'
                  : Math.max(0, Math.round((k.cooldownUntil - Date.now()) / 1000))
        }));

        return {
            total: this.#keys.length,
            active: this.#keys.filter((k) => k.active).length,
            cooldown: this.#keys.filter((k) => !k.active && k.cooldownUntil !== Infinity).length,
            invalid: this.#keys.filter((k) => k.cooldownUntil === Infinity).length,
            keys
        };
    }

    resetAll() {
        for (const k of this.#keys) {
            k.active = true;
            k.cooldownUntil = 0;
            k.reason = null;
        }
        this.#cursor = -1;
        console.info(`[key-manager] Todos os cooldowns resetados (${this.#keys.length} chave(s))`);
    }

    get size() {
        return this.#keys.length;
    }

    #refreshCooldowns() {
        const now = Date.now();
        for (const k of this.#keys) {
            if (!k.active && k.cooldownUntil !== Infinity && now >= k.cooldownUntil) {
                k.active = true;
                k.cooldownUntil = 0;
                k.reason = null;
                console.info(`[key-manager] key-${k.index} reativada (cooldown expirado)`);
            }
        }
    }

    #findByIndex(index) {
        return this.#keys.find((k) => k.index === index);
    }
}

let _instance = null;

export function getKeyManager() {
    if (!_instance) {
        _instance = new GeminiKeyManager();
        const stats = _instance.getStats();
        if (stats.total > 0) {
            console.info(
                `[key-manager] ${stats.total} chave(s) Gemini configurada(s), ${stats.active} ativa(s)`
            );
        }
    }
    return _instance;
}

export function setKeyManagerForTesting(manager) {
    _instance = manager;
}

export function isGeminiTtsConfigured() {
    return getKeyManager().isConfigured();
}

export { pcmToWav };

// ============================================================================
// 3. AUXILIARES DE REDE E TRATAMENTO DE ERROS
// ============================================================================

function parseSampleRate(mimeType) {
    const m = /rate=(\d+)/i.exec(String(mimeType || ''));
    const rate = m ? Number(m[1]) : DEFAULT_SAMPLE_RATE;
    return Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_SAMPLE_RATE;
}

function scaledWaitMs(ms) {
    const n = Math.max(0, Number(ms) || 0);
    if (process.env.QT_TTS_TEST_FAST === '1') {
        return Math.min(n, 15);
    }
    return n;
}

async function sleep(ms) {
    await new Promise((r) => setTimeout(r, scaledWaitMs(ms)));
}

export function sanitizeDetail(raw) {
    return String(raw || '')
        .replace(/key=[^&\s"'}\]]+/gi, 'key=***')
        .replace(/https?:\/\/[^\s"'}\]]+/gi, '[url-removida]')
        .replace(/[A-Za-z0-9_-]{30,}/g, '***')
        .slice(0, 200)
        .replace(/\s+/g, ' ')
        .trim();
}

async function classify429(res) {
    let body = '';
    try {
        body = await res.text();
    } catch (_) {
        body = '';
    }
    const retryAfter = Number(res.headers.get('retry-after') || 0);
    const exceeded = /exceeded your current quota|quota metric|RESOURCE_EXHAUSTED/i.test(body);
    return {
        hard: exceeded,
        retryAfterSec: retryAfter > 0 ? retryAfter : null,
        snippet: sanitizeDetail(body)
    };
}

async function acquireKey(opts = {}) {
    const km = getKeyManager();
    try {
        return km.acquire(opts);
    } catch (err) {
        if (err && err.message === 'ALL_COOLING') {
            console.info('[tts] todas as chaves em cooldown — aguardando 15s…');
            await sleep(15_000);
            try {
                return km.acquire(opts);
            } catch (err2) {
                if (err2 && err2.message === 'ALL_COOLING') {
                    throw new Error('QUOTA');
                }
                throw err2;
            }
        }
        throw err;
    }
}

async function handleHttpError(res, keyIndex, text, state) {
    const { attempt = 1, keyRotations = 0, soft429Attempt = 0, networkAttempt = 0, upstreamAttempt = 0, emptyAudioAttempt = 0 } = state;
    const km = getKeyManager();
    let body = '';
    try {
        body = await res.text();
    } catch (_) {
        body = '';
    }
    const snippet = sanitizeDetail(body);

    if (res.status === 400) {
        console.warn(`[tts] key-${keyIndex} requisição inválida / schema (HTTP 400): ${snippet}`);
        const err = new Error('TTS_SCHEMA_ERROR');
        err.status = 400;
        err.detail = snippet;
        throw err;
    }

    if (res.status === 401) {
        km.markFailed(keyIndex, FailReason.INVALID);
        console.warn(`[tts] key-${keyIndex} não autorizada (HTTP 401) — desativada permanentemente`);
        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            console.info(`[tts] tentando próxima chave após invalidação de key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }
        const err = new Error('TTS_UNAUTHORIZED');
        err.status = 401;
        err.detail = snippet;
        throw err;
    }

    if (res.status === 403) {
        const isBilling = /billing|payment/i.test(body);
        const isServiceDisabled = /has not been used in project|SERVICE_DISABLED/i.test(body);
        const isInvalidKey = /API_KEY_INVALID|bad API key|API key revoked|revoked|not valid/i.test(body);

        if (isBilling) {
            console.warn(`[tts] key-${keyIndex} bloqueada por faturamento/billing (HTTP 403): ${snippet}`);
            const err = new Error('TTS_BILLING_REQUIRED');
            err.status = 403;
            err.detail = snippet;
            throw err;
        }

        if (isServiceDisabled) {
            console.warn(`[tts] key-${keyIndex} bloqueada por serviço desabilitado no projeto (HTTP 403): ${snippet}`);
            const err = new Error('TTS_PROJECT_PERMISSION_DENIED');
            err.status = 403;
            err.detail = snippet;
            throw err;
        }

        if (isInvalidKey) {
            km.markFailed(keyIndex, FailReason.INVALID);
            console.warn(`[tts] key-${keyIndex} credencial inválida/revogada (HTTP 403) — desativada permanentemente`);
            if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
                console.info(`[tts] tentando próxima chave após invalidação de key-${keyIndex}`);
                return continueChunk(text, state, {
                    attempt: 1,
                    keyRotations: keyRotations + 1,
                    stickyIndex: null,
                    soft429Attempt: 0,
                    networkAttempt: 0,
                    upstreamAttempt: 0,
                    emptyAudioAttempt: 0
                });
            }
            const err = new Error('TTS_UNAUTHORIZED');
            err.status = 403;
            err.detail = snippet;
            throw err;
        }

        console.warn(`[tts] key-${keyIndex} acesso negado / proibido genérico (HTTP 403 ambíguo): ${snippet}`);
        const err = new Error('TTS_FORBIDDEN');
        err.status = 403;
        err.detail = snippet;
        throw err;
    }

    if (res.status === 404) {
        console.warn(`[tts] key-${keyIndex} modelo/endpoint não encontrado (HTTP 404): ${snippet}`);
        const err = new Error('TTS_MODEL_NOT_FOUND');
        err.status = 404;
        err.detail = snippet;
        throw err;
    }

    if (res.status >= 500) {
        if (upstreamAttempt + 1 < MAX_UPSTREAM_ATTEMPTS) {
            const wait = Math.min(30_000, 3_000 * 2 ** upstreamAttempt);
            console.info(
                `[tts] key-${keyIndex} upstream HTTP ${res.status} — retry mesma chave ${upstreamAttempt + 2}/${MAX_UPSTREAM_ATTEMPTS} em ${wait / 1000}s`
            );
            await sleep(wait);
            return continueChunk(text, state, {
                attempt: attempt + 1,
                keyRotations,
                stickyIndex: keyIndex,
                soft429Attempt,
                networkAttempt,
                upstreamAttempt: upstreamAttempt + 1,
                emptyAudioAttempt
            });
        }
        km.markFailed(keyIndex, FailReason.UPSTREAM);
        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            console.info(`[tts] tentando próxima chave após upstream em key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }
    }

    const err = new Error(`TTS_HTTP_${res.status}`);
    err.status = res.status;
    err.detail = snippet;
    throw err;
}

// ============================================================================
// 4. RESOLUÇÃO DE DIRETIVA E VERBATIM REQUEST TEXT
// ============================================================================

/**
 * Resolve a diretiva de estilo editorial.
 * Regra arquitetural estrita: retorna invariavelmente a STYLE_DIRECTIVE canônica,
 * neutralizando qualquer argumento externo ou tentativa de override.
 * @param {string} [_styleDirective]
 * @returns {string}
 */
export function resolveTtsStyle(_styleDirective) {
    return STYLE_DIRECTIVE;
}

/**
 * Indica se o modelo Gemini suporta o envio de speechMetadata.
 * Modelos da família Gemini 3.1 retornam HTTP 400 se speechMetadata for enviado.
 * Modelos Gemini 3.8+ suportam nativamente speechMetadata.
 * @param {string} [model]
 * @returns {boolean}
 */
export function supportsSpeechMetadata(model = GEMINI_MODEL) {
    return !String(model || '').includes('3.1');
}

/**
 * Texto falado verbatim que entra em contents[].parts[].text na síntese.
 * A STYLE_DIRECTIVE é transmitida exclusivamente via speechMetadata (quando suportado pelo modelo),
 * mantendo contents[].parts[].text estritamente limpo e verbatim.
 * @param {string} text
 * @param {string} [_styleDirective]
 * @returns {string}
 */
export function buildTtsRequestText(text, _styleDirective) {
    return String(text || '').trim();
}

/**
 * Corpo de countTokens para o mesmo contents enviado ao generateContent.
 * Espelha a estrutura simétrica com text e speechMetadata (quando suportado pelo modelo).
 * @param {string} text
 * @param {string} [styleDirective]
 * @param {string} [model]
 */
export function buildTtsCountBody(text, styleDirective, model = GEMINI_MODEL) {
    const spokenText = buildTtsRequestText(text, styleDirective);
    const style = resolveTtsStyle(styleDirective);
    const part = { text: spokenText };
    if (style && supportsSpeechMetadata(model)) {
        part.speechMetadata = { style };
    }
    const body = {
        contents: [{
            role: 'user',
            parts: [part]
        }]
    };
    return body;
}

/**
 * Conta os tokens do payload de uma seção. Não chama generateContent.
 * @param {string} text
 * @param {string} key
 * @param {string} [styleDirective]
 * @param {string} [model]
 * @returns {Promise<number>}
 */
export async function countTtsInputTokens(text, key, styleDirective, model = GEMINI_MODEL) {
    const activeModel = model || GEMINI_MODEL;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:countTokens?key=${encodeURIComponent(key)}`;
    let res;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'aistudio-build'
            },
            body: JSON.stringify(buildTtsCountBody(text, styleDirective, activeModel)),
            signal: AbortSignal.timeout(60_000)
        });
    } catch (_) {
        throw new Error('TTS_TOKEN_COUNT_FAILED');
    }
    if (!res.ok) {
        throw new Error('TTS_TOKEN_COUNT_FAILED');
    }
    let data;
    try {
        data = await res.json();
    } catch (_) {
        throw new Error('TTS_TOKEN_COUNT_FAILED');
    }
    const total = Number(data && data.totalTokens);
    if (!Number.isInteger(total) || total < 0) {
        throw new Error('TTS_TOKEN_COUNT_FAILED');
    }
    return total;
}

// ============================================================================
// 5. SÍNTESE DE CHUNK E ORQUESTRAÇÃO DE CHAVES
// ============================================================================

function continueChunk(text, state, patch) {
    return synthesizeChunk(text, { styleDirective: state.styleDirective, ...patch });
}

export async function synthesizeChunk(text, state = {}) {
    const attempt = state.attempt || 1;
    const keyRotations = state.keyRotations || 0;
    const soft429Attempt = state.soft429Attempt || 0;
    const networkAttempt = state.networkAttempt || 0;
    const upstreamAttempt = state.upstreamAttempt || 0;
    const emptyAudioAttempt = state.emptyAudioAttempt || 0;
    const stickyIndex = state.stickyIndex != null ? state.stickyIndex : null;
    const excludeIndex = state.excludeIndex != null ? state.excludeIndex : undefined;

    const km = getKeyManager();
    if (keyRotations > km.size) {
        throw new Error('QUOTA');
    }

    let key;
    let keyIndex;
    try {
        ({ key, index: keyIndex } = await acquireKey({ stickyIndex, excludeIndex }));
    } catch (err) {
        const code = String(err && err.message ? err.message : '');
        if (code === 'ALL_COOLING' || code === 'QUOTA') {
            throw new Error('QUOTA');
        }
        throw err;
    }

    const model = state.model || GEMINI_MODEL;
    const spokenText = buildTtsRequestText(text, state.styleDirective);
    const style = resolveTtsStyle(state.styleDirective);
    const requestPart = { text: spokenText };
    if (style && supportsSpeechMetadata(model)) {
        requestPart.speechMetadata = { style };
    }
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`;
    let res;
    try {
        const requestBody = {
            contents: [{
                role: 'user',
                parts: [requestPart]
            }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                    voiceConfig: {
                        prebuiltVoiceConfig: {
                            voiceName: GEMINI_VOICE
                        }
                    }
                }
            }
        };
        res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'aistudio-build'
            },
            body: JSON.stringify(requestBody),
            signal: AbortSignal.timeout(180_000)
        });
    } catch (err) {
        const msg = String(err && err.message ? err.message : err);
        const isTransient = /aborted|timeout|fetch failed|ECONNRESET|ETIMEDOUT/i.test(msg);
        if (isTransient && networkAttempt + 1 < MAX_NETWORK_ATTEMPTS) {
            const wait = Math.min(60_000, 5_000 * 2 ** networkAttempt);
            console.info(
                `[tts] key-${keyIndex} timeout/rede — retry mesma chave ${networkAttempt + 2}/${MAX_NETWORK_ATTEMPTS} em ${wait / 1000}s`
            );
            await sleep(wait);
            return continueChunk(text, state, {
                attempt: attempt + 1,
                keyRotations,
                stickyIndex: keyIndex,
                soft429Attempt,
                networkAttempt: networkAttempt + 1,
                upstreamAttempt,
                emptyAudioAttempt
            });
        }
        km.markFailed(keyIndex, FailReason.NETWORK);
        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            console.info(`[tts] tentando próxima chave após rede em key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }
        throw err;
    }

    if (res.status === 429) {
        const info = await classify429(res);

        if (info.hard) {
            km.markFailed(keyIndex, FailReason.QUOTA);
            console.warn(`[tts] key-${keyIndex} cota esgotada (QUOTA)`);

            if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
                console.info(`[tts] tentando próxima chave após QUOTA de key-${keyIndex}`);
                return continueChunk(text, state, {
                    attempt: 1,
                    keyRotations: keyRotations + 1,
                    stickyIndex: null,
                    soft429Attempt: 0,
                    networkAttempt: 0,
                    upstreamAttempt: 0,
                    emptyAudioAttempt: 0
                });
            }

            const err = new Error('QUOTA');
            err.detail = info.snippet;
            throw err;
        }

        console.warn(`[tts] key-${keyIndex} rate-limit temporário`);

        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            km.markFailed(keyIndex, FailReason.RATE_LIMIT);
            console.info(`[tts] tentando próxima chave após rate-limit de key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }

        if (soft429Attempt + 1 >= MAX_SOFT_429_ATTEMPTS) {
            km.markFailed(keyIndex, FailReason.RATE_LIMIT);
            const err = new Error('QUOTA');
            err.detail = info.snippet || 'rate limit persistente';
            throw err;
        }

        const wait = Math.max(
            (info.retryAfterSec || 0) * 1000,
            Math.min(MAX_WAIT_MS, 30_000 * (soft429Attempt + 1))
        );
        const effectiveWait = scaledWaitMs(wait);
        km.markFailed(keyIndex, FailReason.RATE_LIMIT, { cooldownMs: effectiveWait });
        console.info(
            `[tts] sem chaves alternativas — aguardando ${Math.round(effectiveWait / 1000)}s e reutilizando key-${keyIndex}`
        );
        await sleep(wait);
        return continueChunk(text, state, {
            attempt: attempt + 1,
            keyRotations,
            stickyIndex: keyIndex,
            soft429Attempt: soft429Attempt + 1,
            networkAttempt,
            upstreamAttempt,
            emptyAudioAttempt
        });
    }

    if (!res.ok) {
        return handleHttpError(res, keyIndex, text, {
            attempt,
            keyRotations,
            soft429Attempt,
            networkAttempt,
            upstreamAttempt,
            emptyAudioAttempt,
            styleDirective: state.styleDirective,
            model
        });
    }

    let data;
    try {
        data = await res.json();
    } catch (_) {
        if (emptyAudioAttempt + 1 < MAX_EMPTY_AUDIO_ATTEMPTS) {
            console.info(
                `[tts] key-${keyIndex} resposta sem áudio (EMPTY_AUDIO) — retry mesma chave ${emptyAudioAttempt + 2}/${MAX_EMPTY_AUDIO_ATTEMPTS}`
            );
            await sleep(1500);
            return continueChunk(text, state, {
                attempt: attempt + 1,
                keyRotations,
                stickyIndex: keyIndex,
                soft429Attempt,
                networkAttempt,
                upstreamAttempt,
                emptyAudioAttempt: emptyAudioAttempt + 1
            });
        }
        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            km.markFailed(keyIndex, FailReason.UPSTREAM);
            console.info(`[tts] tentando próxima chave após EMPTY_AUDIO em key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }
        const err = new Error('EMPTY_AUDIO');
        err.detail = 'Resposta JSON malformada da API Gemini';
        throw err;
    }

    const candidate = data.candidates?.[0];
    const part = candidate?.content?.parts?.[0];
    const inlineData = part?.inlineData;

    let base64Corrupt = false;
    let rawBuffer = null;
    if (inlineData && typeof inlineData.data === 'string' && inlineData.data.length > 0) {
        if (!/^[A-Za-z0-9+/=]+$/.test(inlineData.data.trim())) {
            base64Corrupt = true;
        } else {
            rawBuffer = Buffer.from(inlineData.data, 'base64');
        }
    }

    if (!inlineData?.data || base64Corrupt || !rawBuffer || rawBuffer.length === 0) {
        if (emptyAudioAttempt + 1 < MAX_EMPTY_AUDIO_ATTEMPTS) {
            console.info(
                `[tts] key-${keyIndex} resposta sem áudio (EMPTY_AUDIO) — retry mesma chave ${emptyAudioAttempt + 2}/${MAX_EMPTY_AUDIO_ATTEMPTS}`
            );
            await sleep(1500);
            return continueChunk(text, state, {
                attempt: attempt + 1,
                keyRotations,
                stickyIndex: keyIndex,
                soft429Attempt,
                networkAttempt,
                upstreamAttempt,
                emptyAudioAttempt: emptyAudioAttempt + 1
            });
        }
        if (km.hasOtherAvailableKey(keyIndex) && keyRotations < km.size) {
            km.markFailed(keyIndex, FailReason.UPSTREAM);
            console.info(`[tts] tentando próxima chave após EMPTY_AUDIO em key-${keyIndex}`);
            return continueChunk(text, state, {
                attempt: 1,
                keyRotations: keyRotations + 1,
                stickyIndex: null,
                soft429Attempt: 0,
                networkAttempt: 0,
                upstreamAttempt: 0,
                emptyAudioAttempt: 0
            });
        }
        const err = new Error('EMPTY_AUDIO');
        if (base64Corrupt) {
            err.detail = 'Payload de áudio base64 corrompido ou inválido retornado pela API Gemini';
        } else {
            err.detail = 'Buffer de áudio decodificado veio vazio (0 bytes)';
        }
        throw err;
    }

    const parsed = extractInlineAudio(rawBuffer);

    km.markSuccess(keyIndex);

    return {
        pcm: parsed.pcm,
        sampleRate: parsed.sampleRate || parseSampleRate(inlineData.mimeType),
        channels: parsed.channels || 1,
        bitsPerSample: parsed.bitsPerSample || 16,
        pcmFormat: parsed.pcmFormat || 'pcm-s16le',
        mimeType: inlineData.mimeType,
        keyIndex,
        requestText: spokenText
    };
}

async function preflightChunks(chunks, styleDirective, model = GEMINI_MODEL) {
    const ready = [];
    for (const chunk of chunks) {
        const { key, index } = await acquireKey({});
        const totalTokens = await countTtsInputTokens(chunk, key, styleDirective, model);
        if (totalTokens > TTS_INPUT_TOKEN_BUDGET) {
            const err = new Error('TTS_INPUT_TOO_LONG');
            err.totalTokens = totalTokens;
            err.budget = TTS_INPUT_TOKEN_BUDGET;
            err.chunkLength = chunk.length;
            err.limit = GEMINI_TTS_INPUT_TOKEN_LIMIT;
            throw err;
        }
        ready.push({ chunk, index, totalTokens });
    }
    return ready;
}

export function resolveSynthesisCalls(cleaned, segments) {
    const provided = Array.isArray(segments)
        ? segments.map((s) => String(s || '').trim()).filter(Boolean)
        : [];
    return buildChunkSynthesisPlan(provided.length ? provided : [cleaned]);
}

/**
 * Sintetiza texto completo e devolve Buffer WAV.
 * @param {string} text
 * @param {{ segments?: string[], labels?: string[], segmentIds?: string[], captureSink?: object[], requestSink?: object[], stageSink?: object[], processCalls?: object|boolean, reportSink?: object[], styleDirective?: string, model?: string, pausesAfterMs?: number[], sections?: object[] }} [options]
 * @returns {Promise<Buffer>}
 */
export async function synthesizeToWav(text, options = {}) {
    const cleaned = String(text || '').trim();
    const chunks = resolveSynthesisCalls(cleaned, options.segments);
    if (!chunks.length) {
        throw new Error('EMPTY_TEXT');
    }

    const model = options.model || GEMINI_MODEL;
    const styleDirective = resolveTtsStyle(options.styleDirective);
    const ready = await preflightChunks(chunks, styleDirective, model);

    const pcmParts = [];
    const calls = [];
    let sampleRate = DEFAULT_SAMPLE_RATE;

    for (let i = 0; i < ready.length; i += 1) {
        const result = await synthesizeChunk(ready[i].chunk, {
            stickyIndex: ready[i].index,
            styleDirective,
            model
        });
        if (result.requestText !== buildTtsRequestText(ready[i].chunk, styleDirective)) {
            throw new Error('TTS_STYLE_MISMATCH');
        }
        const rate = result.sampleRate || DEFAULT_SAMPLE_RATE;
        if ((result.channels || 1) !== 1 || (result.pcmFormat && result.pcmFormat !== 'pcm-s16le')) {
            throw new Error('TTS_CALL_PCM_INVALID');
        }
        if (pcmParts.length && rate !== sampleRate) throw new Error('TTS_SAMPLE_RATE_MISMATCH');
        sampleRate = rate;
        pcmParts.push(result.pcm);
        calls.push({
            pcm: result.pcm,
            sampleRate: rate,
            label: options.labels?.[i] || '',
            segmentId: options.segmentIds?.[i] || '',
            pauseAfterMs: options.pausesAfterMs?.[i] ?? (options.sections?.[i]?.pauseAfterMs ?? 0)
        });
        if (Array.isArray(options.requestSink)) {
            options.requestSink.push({
                index: i,
                label: options.labels?.[i] || '',
                segmentId: options.segmentIds?.[i] || '',
                requestText: result.requestText
            });
        }
        if (Array.isArray(options.captureSink)) {
            options.captureSink.push({
                index: i,
                label: options.labels?.[i] || '',
                segmentId: options.segmentIds?.[i] || '',
                pcm: Buffer.from(result.pcm),
                sampleRate: rate,
                channels: result.channels || 1,
                pcmFormat: result.pcmFormat || 'pcm-s16le'
            });
        }
        if (i < ready.length - 1) {
            await sleep(500);
        }
    }

    let processing = options.processCalls;
    if (processing === true) processing = explicitCallProcessing(true);
    if (processing) {
        console.info(`[tts] montagem limpa e canônica: ${CANONICAL_AUDIO_PROFILE}`);
        const finalized = finalizeCalls(calls, {
            ...processing,
            keepStages: true,
            labels: options.labels,
            segmentIds: options.segmentIds,
            pausesAfterMs: options.pausesAfterMs,
            outroPauseMs: options.outroPauseMs
        });
        let wav = pcmToWav(finalized.pcm, finalized.sampleRate);
        console.info('[tts] aplicando cadeia acústica canônica podcast-studio via FFmpeg…');
        const studioResult = processPodcastStudioBuffer(wav, {
            targetLufs: processing.targetLufs || FULL_LOUDNESS_TARGET_LUFS
        });
        wav = studioResult.wav;
        validateFullWav(wav, finalized.reports, { profile: CANONICAL_AUDIO_PROFILE });
        if (Array.isArray(options.reportSink)) options.reportSink.push(...finalized.reports);
        if (Array.isArray(options.stageSink)) options.stageSink.push(...finalized.stages);
        return wav;
    }

    console.info('[tts] processamento por chamada: cru');
    const pcm = Buffer.concat(pcmParts);
    return pcmToWav(pcm, sampleRate);
}

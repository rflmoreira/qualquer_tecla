/**
 * Armazenamento de áudios de matéria.
 * Produção Netlify: @netlify/blobs. Local: .cache/article-audio/
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideFullReuse, verifyFullPublication, measureWavBuffer } from './audio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LOCAL_DIR = path.join(os.tmpdir(), 'qt-article-audio-storage');
const STORE_NAME = 'article-audio';
let localDirOverride = null;

/** Só para testes. Produção continua em `.cache/article-audio`. */
export function setLocalAudioDirForTesting(dir) {
    localDirOverride = dir ? path.resolve(dir) : null;
}

export function getLocalAudioDir() {
    return localDirOverride || LOCAL_DIR;
}

function metaKey(slug, kind) {
    return `${safeSlug(slug)}/${kind}.json`;
}

function versionedMetaKey(slug, kind, hash) {
    const h = String(hash || 'x').slice(0, 16);
    return `${safeSlug(slug)}/${kind}-${h}.json`;
}

function audioKey(slug, kind, hash) {
    const h = String(hash || 'x').slice(0, 16);
    return `${safeSlug(slug)}/${kind}-${h}.wav`;
}

function safeSlug(slug) {
    return (
        String(slug || 'draft')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 120) || 'draft'
    );
}

function isNetlifyRuntime() {
    return process.env.NETLIFY === 'true' || Boolean(process.env.SITE_ID);
}

async function getBlobStore() {
    if (!isNetlifyRuntime()) return null;
    try {
        const { getStore } = await import('@netlify/blobs');
        return getStore(STORE_NAME);
    } catch (_) {
        return null;
    }
}

async function ensureLocalDir(filePath) {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
}

async function localPut(key, data, contentType) {
    const filePath = path.join(getLocalAudioDir(), key);
    await ensureLocalDir(filePath);
    if (Buffer.isBuffer(data) || data instanceof Uint8Array) {
        await fs.writeFile(filePath, data);
    } else {
        await fs.writeFile(filePath, String(data), 'utf8');
    }
    if (contentType) {
        await fs.writeFile(`${filePath}.ctype`, contentType, 'utf8');
    }
}

async function localGet(key) {
    const filePath = path.join(getLocalAudioDir(), key);
    try {
        const data = await fs.readFile(filePath);
        let contentType = 'application/octet-stream';
        try {
            contentType = (await fs.readFile(`${filePath}.ctype`, 'utf8')).trim() || contentType;
        } catch (_) {
            if (key.endsWith('.json')) contentType = 'application/json';
            if (key.endsWith('.wav')) contentType = 'audio/wav';
        }
        return { data, contentType };
    } catch (_) {
        return null;
    }
}

/**
 * Estágio 1 da Persistência: Grava binário e metadados versionados imutáveis.
 * Não altera o ponteiro principal mKey.
 *
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {{ hash: string, wav: Buffer, generatedAt?: string, processing?: object }} payload
 * @param {object} [options]
 */
export async function stageArticleAudio(slug, kind, payload, options = {}) {
    const hash = String(payload.hash || '');
    const wav = payload.wav;
    const generatedAt = payload.generatedAt || new Date().toISOString();
    if (!hash || !Buffer.isBuffer(wav) || !wav.length) {
        throw new Error('INVALID_AUDIO_PAYLOAD');
    }

    const aKey = audioKey(slug, kind, hash);
    const vmKey = versionedMetaKey(slug, kind, hash);
    const meta = {
        slug: safeSlug(slug),
        kind,
        hash,
        audioKey: aKey,
        generatedAt,
        bytes: wav.length
    };
    if (kind === 'full' || (kind === 'summary' && payload.processing)) {
        const processing = payload.processing || {};
        meta.processingProfile = processing.profile;
        meta.processingPipeline = processing.pipeline;
        meta.integratedLufs = processing.integratedLufs;
        meta.truePeakDbtp = processing.truePeakDbtp;
        meta.wavSha256 = processing.wavSha256;
        if (Number.isFinite(processing.targetLufs) || Number.isFinite(options.targetLufs)) {
            meta.targetLufs = Number.isFinite(options.targetLufs) ? options.targetLufs : processing.targetLufs;
        }
        if (Number.isFinite(processing.lufsTolerance) || Number.isFinite(options.lufsTolerance)) {
            meta.lufsTolerance = Number.isFinite(options.lufsTolerance) ? options.lufsTolerance : processing.lufsTolerance;
        }
        if (kind === 'full') {
            const verifyOptions = {
                ...options,
                targetLufs: meta.targetLufs,
                lufsTolerance: meta.lufsTolerance
            };
            const verdict = verifyFullPublication(meta, wav, hash, verifyOptions);
            if (!verdict.ok) {
                const err = new Error('TTS_FULL_UNVERIFIED');
                err.reason = verdict.reason;
                throw err;
            }
        }
    }

    const store = await getBlobStore();
    if (store) {
        await store.set(aKey, wav, { metadata: { contentType: 'audio/wav' } });
        await store.setJSON(vmKey, meta);
    } else {
        await localPut(aKey, wav, 'audio/wav');
        await localPut(vmKey, JSON.stringify(meta), 'application/json');
    }

    return meta;
}

/**
 * Estágio 2 da Persistência: Promove metadados versionados para o ponteiro principal mKey.
 * Valida rigorosamente conformidade acústica e SHA-256 antes da promoção.
 *
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {string} hash
 * @param {{ meta?: object, wav?: Buffer, profile?: string }} [options]
 */
export async function promoteArticleAudio(slug, kind, hash, options = {}) {
    const cleanSlug = safeSlug(slug);
    const mKey = metaKey(cleanSlug, kind);
    let meta = options.meta || await getArticleAudioMeta(cleanSlug, kind, hash);
    if (!meta || meta.hash !== hash) {
        throw new Error('VERSIONED_META_NOT_FOUND');
    }

    // Se for full, validação obrigatória antes de promover (Condição 1)
    if (kind === 'full') {
        let wav = options.wav;
        if (!wav) {
            const found = await getArticleAudioWav(cleanSlug, kind, hash);
            wav = found?.wav;
        }
        if (!wav || !isIntactWavBuffer(wav)) {
            const err = new Error('TTS_FULL_UNVERIFIED');
            err.reason = 'wav';
            throw err;
        }
        const verifyOptions = {
            expectedProfile: options.profile || meta.processingProfile,
            targetLufs: meta.targetLufs,
            lufsTolerance: meta.lufsTolerance
        };
        const verdict = verifyFullPublication(meta, wav, hash, verifyOptions);
        if (!verdict.ok) {
            const err = new Error('TTS_FULL_UNVERIFIED');
            err.reason = verdict.reason;
            throw err;
        }
    }

    const store = await getBlobStore();
    if (store) {
        await store.setJSON(mKey, meta);
    } else {
        await localPut(mKey, JSON.stringify(meta), 'application/json');
    }

    return meta;
}

/**
 * Persistência completa (Stage + Promote).
 *
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {{ hash: string, wav: Buffer, generatedAt?: string, processing?: object }} payload
 * @param {object} [options]
 */
export async function putArticleAudio(slug, kind, payload, options = {}) {
    const stagedMeta = await stageArticleAudio(slug, kind, payload, options);
    const meta = await promoteArticleAudio(slug, kind, stagedMeta.hash, {
        ...options,
        meta: stagedMeta,
        wav: payload.wav
    });
    return meta;
}

async function getAssetAudioMetaFallback(slug, kind, hash) {
    if (localDirOverride) return null;
    const cleanSlug = safeSlug(slug);
    const assetPath = path.join(ROOT, 'assets', 'audio', 'articles', cleanSlug, `${kind}.wav`);
    try {
        const stat = await fs.stat(assetPath);
        if (!stat.isFile() || stat.size <= 44) return null;
        const wav = await fs.readFile(assetPath);
        if (!isIntactWavBuffer(wav)) return null;
        const wavSha256 = createHash('sha256').update(wav).digest('hex');
        if (hash) {
            const want = String(hash).trim().toLowerCase();
            if (!wavSha256.toLowerCase().startsWith(want) && want !== wavSha256.toLowerCase()) {
                return null;
            }
        }
        const meta = {
            slug: cleanSlug,
            kind,
            hash: wavSha256.slice(0, 16),
            wavSha256,
            audioKey: `assets/audio/articles/${cleanSlug}/${kind}.wav`,
            generatedAt: stat.mtime.toISOString(),
            bytes: stat.size,
            isAssetFallback: true
        };
        if (kind === 'full') {
            try {
                const measured = measureWavBuffer(wav);
                meta.processingProfile = 'dinamico-forte';
                meta.processingPipeline = 'dinamico-forte';
                meta.integratedLufs = measured.integratedLufs;
                meta.truePeakDbtp = measured.truePeakDbtp;
                meta.targetLufs = measured.integratedLufs;
                meta.lufsTolerance = 3.0;
            } catch (_) {
                /* fallback sem métricas acústicas */
            }
        }
        return meta;
    } catch (_) {
        return null;
    }
}

/**
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {string} [hash]
 */
export async function getArticleAudioMeta(slug, kind, hash) {
    const store = await getBlobStore();
    if (hash) {
        const vmKey = versionedMetaKey(slug, kind, hash);
        if (store) {
            try {
                const vdata = await store.get(vmKey, { type: 'json' });
                if (vdata) return vdata;
            } catch (_) {
                /* fallback to mKey */
            }
        } else {
            const local = await localGet(vmKey);
            if (local) {
                try {
                    return JSON.parse(local.data.toString('utf8'));
                } catch (_) {
                    /* fallback to mKey */
                }
            }
        }
    }

    const mKey = metaKey(slug, kind);
    if (store) {
        try {
            return (await store.get(mKey, { type: 'json' })) || null;
        } catch (_) {
            return null;
        }
    }
    const local = await localGet(mKey);
    if (local) {
        try {
            return JSON.parse(local.data.toString('utf8'));
        } catch (_) {
            return null;
        }
    }

    return getAssetAudioMetaFallback(slug, kind, hash);
}

/**
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {string} [hash]
 */
export async function getArticleAudioWav(slug, kind, hash) {
    const meta = await getArticleAudioMeta(slug, kind, hash);
    if (!meta) return null;
    if (hash && meta.hash && String(hash) !== String(meta.hash)) {
        return null;
    }
    const aKey = meta.audioKey || audioKey(slug, kind, meta.hash);
    const store = await getBlobStore();
    let rawData = null;
    if (store) {
        try {
            const data = await store.get(aKey, { type: 'arrayBuffer' });
            if (data) rawData = Buffer.from(data);
        } catch (_) {
            return null;
        }
    } else {
        const local = await localGet(aKey);
        if (local) {
            rawData = local.data;
        } else if (meta.isAssetFallback) {
            try {
                const assetPath = path.join(ROOT, 'assets', 'audio', 'articles', safeSlug(slug), `${kind}.wav`);
                rawData = await fs.readFile(assetPath);
            } catch (_) {
                return null;
            }
        } else {
            return null;
        }
    }

    if (!rawData || !isIntactWavBuffer(rawData)) return null;

    // Validação estrita de correspondência entre WAV e Metadados
    if (meta.bytes && meta.bytes !== rawData.length) {
        return null;
    }
    if (kind === 'full' && meta.wavSha256) {
        const actualSha256 = createHash('sha256').update(rawData).digest('hex');
        if (actualSha256 !== meta.wavSha256) {
            return null;
        }
    }

    return { wav: rawData, meta, contentType: 'audio/wav' };
}

/**
 * WAV mínimo íntegro (header RIFF + tamanho > 44 bytes).
 * @param {Buffer|Uint8Array|null|undefined} buf
 */
export function isIntactWavBuffer(buf) {
    if (!buf || !Buffer.isBuffer(buf)) return false;
    if (buf.length <= 44) return false;
    return buf.toString('utf8', 0, 4) === 'RIFF';
}

/**
 * Reutiliza áudio já armazenado quando o hash do texto atual coincide.
 * Evita nova chamada Gemini/TTS.
 *
 * @param {string} slug
 * @param {'summary'|'full'} kind
 * @param {string} hash
 * @returns {Promise<{ wav: Buffer, meta: object, contentType: string }|null>}
 */
export async function findReusableArticleAudio(slug, kind, hash) {
    const want = String(hash || '').trim();
    if (!want) return null;
    const found = await getArticleAudioWav(slug, kind, want);
    if (!found || !found.meta) return null;
    if (String(found.meta.hash || '') !== want) return null;
    if (kind === 'full') {
        decideFullReuse({ meta: found.meta, wav: found.wav, scriptHash: want });
        return found;
    }
    if (!isIntactWavBuffer(found.wav)) return null;
    return found;
}

export function publicAudioUrl(slug, kind, hash) {
    const s = encodeURIComponent(safeSlug(slug));
    const k = encodeURIComponent(kind);
    const v = encodeURIComponent(String(hash || '').slice(0, 64));
    return `/api/article-audio?slug=${s}&kind=${k}&v=${v}`;
}

export { safeSlug, LOCAL_DIR };

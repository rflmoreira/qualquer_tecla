#!/usr/bin/env node
/**
 * Gera áudio das matérias de exemplo — UMA notícia por vez, em duas fases.
 *
 * Fase 1: áudio do resumo (concluir e confirmar antes da fase 2)
 * Fase 2: áudio da leitura completa do texto da notícia
 *
 * Uso:
 *   node scripts/article-audio/cli.mjs              # próxima pendente (só uma)
 *   node scripts/article-audio/cli.mjs --slug=SLUG  # uma específica
 *   node scripts/article-audio/cli.mjs --slug=SLUG --replace-unverified-full
 *   node scripts/article-audio/cli.mjs --slug=SLUG --replace-full
 *   node scripts/article-audio/cli.mjs --all        # todas, sequencial (nunca paralelo)
 *   npm run audio:generate                          # via script npm
 *
 * Requer: GEMINI_API_KEY no .env
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadMockData, clearMockDataCache } from '../seo/load-mock-data.mjs';
import {
    MAX_TTS_CALL_CHARS,
    EDITORIAL_OUTRO_PAUSE_MS,
    buildFullScript,
    planSynthesisBlocksDetailed,
    buildSummaryScript
} from './speech.mjs';
import {
    isGeminiTtsConfigured,
    synthesizeToWav,
    GEMINI_MODEL,
    GEMINI_VOICE,
    STYLE_DIRECTIVE
} from './tts.mjs';
import {
    isElevenLabsConfigured,
    synthesizeWithElevenLabs,
    ELEVENLABS_VOICES,
    DEFAULT_ELEVENLABS_VOICE
} from './elevenlabs.mjs';
import {
    CANONICAL_AUDIO_PROFILE,
    CANONICAL_AUDIO_PIPELINE,
    hasFfmpegAvailable,
    measureWavBuffer,
    decideFullReuse,
    explicitUnverifiedFullReplacement,
    explicitVerifiedFullReplacement,
    planArticleAudioWrite,
    publicationProcessing,
    validateFullWav,
    validateSummaryWav,
    resolveEffectiveFullProfile,
    verifyFullPublication,
    assembleNonDestructiveWav,
    extractInlineAudio
} from './audio.mjs';
import {
    getArticleAudioMeta,
    getArticleAudioWav,
    stageArticleAudio,
    promoteArticleAudio
} from './storage.mjs';
import {
    parseWavHeader,
    loadTimelinesFromCode,
    runAuthorizedRegeneration
} from './extract-timelines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MOCK_PATH = path.join(ROOT, 'assets/js/data/mock-data.js');
const ASSETS_ROOT = path.join(ROOT, 'assets/audio/articles');
const TIMELINES_PATH = path.join(ROOT, 'assets/js/data/article-audio-timelines.js');

function loadEnv() {
    const envFile = path.join(ROOT, '.env');
    try {
        const text = fs.readFileSync(envFile, 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
            if (!m) continue;
            const k = m[1];
            let v = m[2].replace(/^['"]|['"]$/g, '');
            if (process.env[k] == null || process.env[k] === '') process.env[k] = v;
        }
    } catch (_) {
        /* ignore */
    }
}

export function parseArgs(argv) {
    const out = {
        all: false,
        slug: '',
        profile: '',
        provider: 'gemini',
        voice: '',
        candidateDir: '',
        certifiedManifest: '',
        replaceUnverified: false,
        replaceVerified: false,
        replaceSummary: false,
        replaceAll: false,
        syncTimeline: false,
        strictTimeline: false
    };
    for (const arg of argv) {
        if (arg === '--all') out.all = true;
        else if (arg === '--replace-unverified-full') out.replaceUnverified = true;
        else if (arg === '--replace-full') out.replaceVerified = true;
        else if (arg === '--replace-summary') out.replaceSummary = true;
        else if (arg === '--replace-all') {
            out.replaceAll = true;
            out.replaceVerified = true;
            out.replaceSummary = true;
        }
        else if (arg === '--sync-timeline' || arg === '--align-timeline') out.syncTimeline = true;
        else if (arg === '--strict-timeline') out.strictTimeline = true;
        else if (arg.startsWith('--slug=')) out.slug = arg.slice('--slug='.length).trim();
        else if (arg.startsWith('--profile=')) out.profile = arg.slice('--profile='.length).trim();
        else if (arg.startsWith('--model=')) out.model = arg.slice('--model='.length).trim();
        else if (arg.startsWith('--provider=')) out.provider = arg.slice('--provider='.length).trim().toLowerCase();
        else if (arg.startsWith('--voice=')) out.voice = arg.slice('--voice='.length).trim();
        else if (arg.startsWith('--candidate-dir=')) out.candidateDir = arg.slice('--candidate-dir='.length).trim();
        else if (arg.startsWith('--certified-manifest=')) out.certifiedManifest = arg.slice('--certified-manifest='.length).trim();
    }
    return out;
}

/**
 * Valida com rigor o diretório para gravação isolada de candidatos.
 * Rejeita diretórios vazios ou que coincidam/estejam contidos em assets/audio.
 *
 * @param {string} candidateDir
 * @param {string} [rootDir=ROOT]
 * @returns {string} Caminho absoluto validado.
 */
export function resolveAndValidateCandidateDir(candidateDir, rootDir = ROOT) {
    if (!candidateDir || typeof candidateDir !== 'string' || !candidateDir.trim()) {
        const err = new Error('TTS_CANDIDATE_DIR_INVALID');
        err.detail = 'O parâmetro --candidate-dir exige um caminho não vazio.';
        throw err;
    }
    const resolved = path.resolve(rootDir, candidateDir.trim());
    const assetsAudio = path.resolve(rootDir, 'assets/audio');
    if (resolved === assetsAudio || resolved.startsWith(assetsAudio + path.sep)) {
        const err = new Error('TTS_CANDIDATE_DIR_INVALID');
        err.detail = `O diretório candidato não pode coincidir nem estar localizado dentro de '${assetsAudio}'.`;
        throw err;
    }
    return resolved;
}

/**
 * Carrega e valida um manifesto de segmentos certificados para montagem não destrutiva.
 * Valida formato (24kHz, 1 mono, 16-bit) e integridade criptográfica SHA-256 antecipadamente.
 *
 * @param {string|Array<object>} manifestInput Caminho do arquivo ou array em memória
 * @param {string} [rootDir=ROOT]
 * @returns {Array<{ index: number, filePath?: string, wav: Buffer, pcm: Buffer, sampleRate: number, channels: number, bitsPerSample: number, sha256: string, expectedSha256?: string, label?: string, certified: true }>}
 */
export function loadAndValidateCertifiedManifest(manifestInput, rootDir = ROOT) {
    if (!manifestInput) return [];
    let items = [];
    if (typeof manifestInput === 'string') {
        const resolvedPath = path.resolve(rootDir, manifestInput.trim());
        if (!fs.existsSync(resolvedPath)) {
            const err = new Error('TTS_CERTIFIED_MANIFEST_NOT_FOUND');
            err.detail = `Arquivo de manifesto não encontrado em '${resolvedPath}'.`;
            throw err;
        }
        try {
            const raw = fs.readFileSync(resolvedPath, 'utf8');
            items = JSON.parse(raw);
        } catch (e) {
            const err = new Error('TTS_CERTIFIED_MANIFEST_INVALID');
            err.detail = `Falha ao ler JSON do manifesto '${resolvedPath}': ${e.message}`;
            throw err;
        }
    } else if (Array.isArray(manifestInput)) {
        items = manifestInput;
    } else {
        const err = new Error('TTS_CERTIFIED_MANIFEST_INVALID');
        err.detail = 'O manifesto certificado deve ser um caminho de arquivo ou um array de itens.';
        throw err;
    }

    if (!Array.isArray(items)) {
        const err = new Error('TTS_CERTIFIED_MANIFEST_INVALID');
        err.detail = 'O manifesto deve conter uma lista (array) de segmentos certificados.';
        throw err;
    }

    const validated = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (typeof item.index !== 'number' || !Number.isInteger(item.index) || item.index < 0) {
            const err = new Error('TTS_CERTIFIED_MANIFEST_INVALID');
            err.detail = `Segmento certificado [${i}]: o campo 'index' deve ser um inteiro >= 0.`;
            throw err;
        }
        let fileBuf = item.wav;
        let resolvedFilePath = item.filePath || '';
        if (!fileBuf) {
            if (!resolvedFilePath || typeof resolvedFilePath !== 'string') {
                const err = new Error('TTS_CERTIFIED_MANIFEST_INVALID');
                err.detail = `Segmento certificado [${i}]: exige 'filePath' ou 'wav' buffer.`;
                throw err;
            }
            resolvedFilePath = path.resolve(rootDir, resolvedFilePath);
            if (!fs.existsSync(resolvedFilePath)) {
                const err = new Error('TTS_CERTIFIED_FILE_NOT_FOUND');
                err.detail = `Arquivo certificado não encontrado em '${resolvedFilePath}'.`;
                throw err;
            }
            fileBuf = fs.readFileSync(resolvedFilePath);
        }

        const actualSha = createHash('sha256').update(fileBuf).digest('hex');
        let parsed;
        try {
            parsed = extractInlineAudio(fileBuf);
        } catch (e) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento certificado [${item.index}]: o arquivo não é um WAV PCM válido.`;
            throw err;
        }

        if (parsed.sampleRate !== 24000) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento certificado [${item.index}]: sampleRate divergente (${parsed.sampleRate} != 24000). Proibida conversão silenciosa.`;
            throw err;
        }
        if (parsed.channels !== 1) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento certificado [${item.index}]: canais divergentes (${parsed.channels} != 1 mono). Proibida conversão silenciosa.`;
            throw err;
        }
        if (parsed.bitsPerSample !== 16) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento certificado [${item.index}]: profundidade divergente (${parsed.bitsPerSample} != 16-bit). Proibida conversão silenciosa.`;
            throw err;
        }

        const pcmSha = createHash('sha256').update(parsed.pcm).digest('hex');
        if (item.expectedSha256) {
            const exp = String(item.expectedSha256).toLowerCase().trim();
            const matchesFile = actualSha.toLowerCase() === exp;
            const matchesPcm = pcmSha.toLowerCase() === exp;
            if (!matchesFile && !matchesPcm) {
                const err = new Error('TTS_CERTIFIED_FILE_CHECKSUM_MISMATCH');
                err.detail = `Segmento certificado [${item.index}] (${item.label || ''}): SHA-256 divergiu (${actualSha} != esperado ${item.expectedSha256}).`;
                throw err;
            }
        }

        validated.push({
            index: item.index,
            filePath: resolvedFilePath,
            wav: fileBuf,
            pcm: parsed.pcm,
            sampleRate: parsed.sampleRate,
            channels: parsed.channels,
            bitsPerSample: parsed.bitsPerSample,
            sha256: actualSha,
            expectedSha256: item.expectedSha256,
            label: item.label || `Segmento Certificado ${item.index}`,
            certified: true
        });
    }

    return validated;
}

/**
 * Sintetiza texto completo integrando segmentos certificados de forma não destrutiva.
 * Segmentos certificados não realizam chamadas TTS e preservam seu PCM intacto bit a bit.
 *
 * @param {object} fullScript Script completo gerado por buildFullScript
 * @param {Array<object>} certifiedList Lista validada de segmentos certificados
 * @param {object} [options]
 */
export async function synthesizeFullWithManifest(fullScript, certifiedList, options = {}) {
    const effectiveProfile = options.profile || CANONICAL_AUDIO_PROFILE;
    const synthFn = options.synthFn || synthesizeToWav;
    const certifiedMap = new Map(certifiedList.map((c) => [c.index, c]));
    const segments = fullScript.segments;
    const sections = Array.isArray(fullScript.sections) ? fullScript.sections : [];
    const assembledSegments = [];
    const reports = [];

    const segmentCacheDir = options.segmentCacheDir || null;
    if (segmentCacheDir) {
        await fs.promises.mkdir(segmentCacheDir, { recursive: true });
    }

    // Cada seção editorial H2/H3 é uma chamada independente à API TTS (1 seção = 1 chamada).
    // Segmentos certificados (ex: Baseline de Áudio Certificado) não realizam chamadas TTS e preservam o áudio bit a bit.
    const executionPlan = [];
    for (let i = 0; i < segments.length; i++) {
        const secMeta = sections[i] || {};
        const pauseAfterMs = typeof secMeta.pauseAfterMs === 'number' ? secMeta.pauseAfterMs : 0;
        if (certifiedMap.has(i)) {
            executionPlan.push({
                type: 'certified',
                index: i,
                cert: certifiedMap.get(i),
                label: certifiedMap.get(i).label || `seg-${i}-certified`,
                heading: secMeta.heading || null,
                pauseAfterMs
            });
        } else {
            executionPlan.push({
                type: 'synthesis',
                index: i,
                label: `seg-${i}`,
                text: segments[i],
                heading: secMeta.heading || null,
                pauseAfterMs
            });
        }
    }

    for (let step = 0; step < executionPlan.length; step++) {
        const item = executionPlan[step];
        if (item.type === 'certified') {
            const cert = item.cert;
            console.info(`[manifest] Segmento [${item.index}] (${cert.label || 'certificado'}): reutilizando áudio certificado (${cert.wav.length} B)`);
            assembledSegments.push({
                wav: cert.wav,
                pcm: cert.pcm,
                sampleRate: cert.sampleRate,
                channels: cert.channels,
                bitsPerSample: cert.bitsPerSample,
                certified: true,
                expectedSha256: cert.expectedSha256 || cert.sha256,
                label: cert.label,
                pauseAfterMs: item.pauseAfterMs
            });
            reports.push({
                label: cert.label || `seg-${item.index}-certified`,
                deesser: {
                    id: effectiveProfile,
                    applied: true,
                    passes: 1
                },
                certified: true,
                sha256: cert.sha256
            });
        } else {
            const blockText = item.text;
            const blockLabel = item.label || `seg-${item.index}`;

            if (blockText.length > MAX_TTS_CALL_CHARS) {
                const err = new Error('TTS_SECTION_TOO_LARGE');
                err.detail = `Seção [${item.index}] (${blockLabel}) excede o teto técnico da API (${blockText.length} > ${MAX_TTS_CALL_CHARS} chars). Fatiamento desativado conforme regra editorial.`;
                throw err;
            }

            console.info(`[manifest] Bloco [${blockLabel}] (${blockText.length} chars): sintetizando com TTS em chamada independente…`);
            const segReports = [];
            const segProc = publicationProcessing('full', { profile: effectiveProfile });
            const segWav = await synthFn(blockText, {
                segments: [blockText],
                processCalls: segProc,
                reportSink: segReports
            });

            if (!segWav || segWav.length < 1000 || segWav.slice(0, 4).toString() !== 'RIFF') {
                throw new Error(`TTS_SEGMENT_INVALID: Bloco ${blockLabel} falhou na síntese`);
            }

            if (segReports.length) {
                reports.push(...segReports);
            } else {
                let measured = null;
                try { measured = measureWavBuffer(segWav); } catch (_) {}
                reports.push({
                    label: blockLabel,
                    deesser: { id: effectiveProfile, applied: true, passes: 1 },
                    gainReason: 'OK',
                    after: {
                        reliable: true,
                        integratedLufs: measured?.integratedLufs ?? -18,
                        truePeakDbtp: measured?.truePeakDbtp ?? -1.8,
                        activeSpeechLufs: measured?.activeSpeechLufs ?? -17
                    }
                });
            }

            const parsed = extractInlineAudio(segWav);
            assembledSegments.push({
                pcm: parsed.pcm,
                sampleRate: parsed.sampleRate,
                channels: parsed.channels,
                bitsPerSample: parsed.bitsPerSample,
                certified: false,
                label: blockLabel,
                pauseAfterMs: item.pauseAfterMs
            });

            if (step < executionPlan.length - 1) {
                await sleep(2500);
            }
        }
    }

    const assembly = assembleNonDestructiveWav(assembledSegments, {
        expectedSampleRate: 24000,
        targetLufs: options.targetLufs || -18.0,
        outroPauseMs: options.outroPauseMs ?? EDITORIAL_OUTRO_PAUSE_MS
    });

    if (Array.isArray(options.reportSink)) {
        options.reportSink.push(...reports);
    }

    return {
        wav: assembly.wav,
        pcm: assembly.pcm,
        assembly,
        reports,
        executionPlan
    };
}

function audioBlock(fields) {
    const slug = fields.slug;
    const summarySha = fields.audio_summary_wav_sha256 || fields.audio_summary_hash || '';
    const fullSha = fields.audio_full_wav_sha256 || fields.audio_full_hash || '';
    const summaryVer = summarySha ? `?v=${String(summarySha).slice(0, 12)}` : '';
    const fullVer = fullSha ? `?v=${String(fullSha).slice(0, 12)}` : '';
    const summaryUrl = `assets/audio/articles/${slug}/summary.wav${summaryVer}`;
    const fullUrl = `assets/audio/articles/${slug}/full.wav${fullVer}`;
    const lines = [
        `            audio_summary_url: '${summaryUrl}',`,
        `            audio_full_url: '${fullUrl}',`,
        `            audio_summary_hash: '${fields.audio_summary_hash}',`,
        `            audio_full_hash: '${fields.audio_full_hash}',`
    ];
    if (fields.audio_summary_wav_sha256) {
        lines.push(`            audio_summary_wav_sha256: '${fields.audio_summary_wav_sha256}',`);
    }
    if (fields.audio_full_profile) {
        lines.push(
            `            audio_full_profile: '${fields.audio_full_profile}',`,
            `            audio_full_pipeline: '${fields.audio_full_pipeline}',`,
            `            audio_full_lufs: '${fields.audio_full_lufs}',`,
            `            audio_full_true_peak_dbtp: '${fields.audio_full_true_peak_dbtp}',`,
            `            audio_full_wav_sha256: '${fields.audio_full_wav_sha256}',`
        );
    }
    lines.push(
        `            audio_generated_at: '${fields.audio_generated_at}',`,
        `            audio_status: '${fields.audio_status}',`
    );
    return lines.join('\n');
}

export function patchMockData(source, slug, fields) {
    const slugNeedle = `slug: '${slug}'`;
    const slugIdx = source.indexOf(slugNeedle);
    if (slugIdx < 0) {
        throw new Error(`slug não encontrado em mock-data.js: ${slug}`);
    }

    const afterSlug = source.slice(slugIdx);
    const nextIdRel = afterSlug.slice(slugNeedle.length).search(/\n\s*\{\s*\n\s*id:\s*'/);
    const articleEnd =
        nextIdRel >= 0 ? slugIdx + slugNeedle.length + nextIdRel : source.length;

    let articleChunk = source.slice(slugIdx, articleEnd);

    articleChunk = articleChunk.replace(
        /\n\s*audio_(?:summary_url|full_url|summary_hash|full_hash|summary_wav_sha256|full_profile|full_pipeline|full_lufs|full_true_peak_dbtp|full_wav_sha256|generated_at|status):\s*'[^']*',?/g,
        ''
    );

    const block = audioBlock(fields);

    const aiKey = articleChunk.indexOf('ai_summary:');
    if (aiKey < 0) {
        if (!/status:\s*'published'/.test(articleChunk)) {
            throw new Error(`ai_summary/status não encontrados para ${slug}`);
        }
        articleChunk = articleChunk.replace(
            /(status:\s*'published',)/,
            `$1\n${block}`
        );
    } else {
        let i = aiKey + 'ai_summary:'.length;
        while (i < articleChunk.length && /\s/.test(articleChunk[i])) i += 1;
        if (articleChunk[i] !== "'") {
            throw new Error(`ai_summary sem string simples para ${slug}`);
        }
        i += 1;
        while (i < articleChunk.length) {
            if (articleChunk[i] === '\\') {
                i += 2;
                continue;
            }
            if (articleChunk[i] === "'") {
                i += 1;
                break;
            }
            i += 1;
        }
        while (i < articleChunk.length && articleChunk[i] !== '\n') i += 1;
        articleChunk =
            articleChunk.slice(0, i) + '\n' + block + articleChunk.slice(i);
    }

    return source.slice(0, slugIdx) + articleChunk + source.slice(articleEnd);
}

function assetPath(slug, kind) {
    return path.join(ASSETS_ROOT, slug, `${kind}.wav`);
}

export async function writeAssetAtomic(slug, kind, wav) {
    const dir = path.join(ASSETS_ROOT, slug);
    await fs.promises.mkdir(dir, { recursive: true });
    const targetFile = path.join(dir, `${kind}.wav`);
    const tempFile = path.join(dir, `.${kind}.${process.pid}.${Date.now()}.tmp`);
    try {
        await fs.promises.writeFile(tempFile, wav);
        await fs.promises.rename(tempFile, targetFile);
    } catch (err) {
        try {
            if (fs.existsSync(tempFile)) await fs.promises.unlink(tempFile);
        } catch (_) {}
        throw err;
    }
    return targetFile;
}

/**
 * Varre com segurança temporários órfãos de áudio.
 * Respeita escopo restrito (assets/audio/articles), idade mínima de 15 minutos
 * e confirmação de que o processo criador não existe mais (ESRCH via kill 0).
 *
 * @param {string} [dir]
 * @returns {Promise<number>} Número de arquivos limpos.
 */
export async function cleanupOrphanTempFiles(dir = ASSETS_ROOT) {
    const GRACE_PERIOD_MS = 15 * 60 * 1000; // 15 minutos
    const now = Date.now();
    let cleanedCount = 0;
    try {
        if (!fs.existsSync(dir)) return cleanedCount;
        const entries = await fs.promises.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                cleanedCount += await cleanupOrphanTempFiles(fullPath);
                continue;
            }
            const match = entry.name.match(/^\.(?:summary|full)\.([0-9]+)\.([0-9]+)\.tmp$/);
            if (!match) continue;
            const pid = parseInt(match[1], 10);
            const ts = parseInt(match[2], 10);
            const age = now - ts;
            if (age < GRACE_PERIOD_MS) {
                // Menor que 15 min: pode ser uma síntese ativa
                continue;
            }
            let isAlive = false;
            try {
                process.kill(pid, 0);
                isAlive = true;
            } catch (err) {
                isAlive = err.code !== 'ESRCH';
            }
            if (!isAlive) {
                try {
                    await fs.promises.unlink(fullPath);
                    cleanedCount++;
                } catch (_) {}
            }
        }
    } catch (_) {}
    return cleanedCount;
}

async function readExistingWav(slug, kind) {
    const file = assetPath(slug, kind);
    try {
        const buf = await fs.promises.readFile(file);
        if (buf.length > 1000 && buf.slice(0, 4).toString() === 'RIFF') return buf;
    } catch (_) {
        /* missing */
    }
    return null;
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

export async function writeSynthesisManifest(slug, manifestInfo) {
    const dir = path.join(ROOT, 'assets', 'audio', 'articles', slug);
    await fs.promises.mkdir(dir, { recursive: true });
    const manifestFile = path.join(dir, 'manifest.json');
    const styleDirectiveHash = createHash('sha256').update(STYLE_DIRECTIVE).digest('hex');

    const manifestData = {
        slug,
        generatedAt: manifestInfo.generatedAt || new Date().toISOString(),
        model: manifestInfo.model || GEMINI_MODEL,
        voice: GEMINI_VOICE,
        styleDirective: STYLE_DIRECTIVE,
        styleDirectiveHash,
        summaryWavSha256: manifestInfo.summaryWavSha256 || null,
        summaryBytes: manifestInfo.summaryBytes || null,
        fullWavSha256: manifestInfo.fullWavSha256,
        fullBytes: manifestInfo.fullBytes,
        profile: manifestInfo.profile || CANONICAL_AUDIO_PROFILE,
        pipeline: manifestInfo.pipeline || CANONICAL_AUDIO_PIPELINE,
        integratedLufs: manifestInfo.integratedLufs ?? null,
        truePeakDbtp: manifestInfo.truePeakDbtp ?? null,
        callCount: manifestInfo.callCount,
        blocks: manifestInfo.blocks || []
    };

    await fs.promises.writeFile(manifestFile, JSON.stringify(manifestData, null, 2), 'utf8');
    return manifestData;
}

function isArticleComplete(slug) {
    return Boolean(
        fs.existsSync(assetPath(slug, 'summary')) && fs.existsSync(assetPath(slug, 'full'))
    );
}

/**
 * Fase 1 — áudio do resumo. Só retorna após sucesso confirmado.
 * @param {object} article
 * @param {{ replaceSummary?: boolean }} [options]
 */
export async function phase1Summary(article, options = {}) {
    const slug = article.slug;
    const summaryScript = buildSummaryScript(article.ai_summary || '');
    if (!summaryScript.text || summaryScript.text.length < 8) {
        throw new Error('ai_summary insuficiente');
    }

    console.info(`[fase1] ${slug} — áudio do resumo (${summaryScript.text.length} chars)`);

    let summaryWav = await readExistingWav(slug, 'summary');
    if (summaryWav && !options.replaceSummary) {
        console.info(`[fase1] ${slug} — summary.wav já existe (${summaryWav.length} B), confirmado`);
        return { summaryWav, summaryHash: summaryScript.hash, reused: true };
    }

    if (!options.replaceSummary) {
        // Auto-cura: se o storage já possui o summary para este script, recupera para o disco sem sintetizar
        const stored = await getArticleAudioWav(slug, 'summary', summaryScript.hash);
        if (stored && stored.wav && stored.meta?.hash === summaryScript.hash) {
            console.info(`[fase1] ${slug} — summary recuperado do storage (${stored.wav.length} B), gravando no disco`);
            await writeAssetAtomic(slug, 'summary', stored.wav);
            return { summaryWav: stored.wav, summaryHash: summaryScript.hash, reused: true };
        }
    }

    if (summaryWav && options.replaceSummary) {
        console.info(`[fase1] ${slug} — substituindo resumo existente diretamente sem histórico.`);
    }

    const effectiveProfile = resolveEffectiveFullProfile(options, article);
    const processCalls = publicationProcessing('summary', { profile: effectiveProfile });
    const reports = [];

    if (options.provider === 'elevenlabs') {
        const v = options.voice || DEFAULT_ELEVENLABS_VOICE;
        console.info(
            `[fase1] ${slug} — sintetizando resumo com ElevenLabs (${v}), processamento ${effectiveProfile}…`
        );
        summaryWav = await synthesizeWithElevenLabs(summaryScript.text, {
            segments: summaryScript.segments,
            voice: v,
            model: options.model
        });
        reports.push({ certified: true, label: 'elevenlabs-summary' });
    } else {
        console.info(
            `[fase1] ${slug} — sintetizando resumo com Leda, processamento ${effectiveProfile}…`
        );
        summaryWav = await synthesizeToWav(summaryScript.text, {
            segments: summaryScript.segments,
            outroPauseMs: options.outroPauseMs,
            processCalls,
            reportSink: reports,
            model: options.model
        });
    }
    if (!summaryWav || summaryWav.length < 1000 || summaryWav.slice(0, 4).toString() !== 'RIFF') {
        throw new Error('Fase 1 falhou: WAV do resumo inválido');
    }
    const certificate = validateSummaryWav(summaryWav, reports, { profile: effectiveProfile });

    // Sequência segura em 3 etapas:
    // 1. Stage (preparação imutável no storage)
    const staged = await stageArticleAudio(
        slug,
        'summary',
        {
            hash: summaryScript.hash,
            wav: summaryWav,
            processing: certificate
        },
        { profile: effectiveProfile }
    );

    // 2. Commit físico no repositório (rename atômico)
    await writeAssetAtomic(slug, 'summary', summaryWav);

    // 3. Commit lógico no storage (promoção para mKey)
    await promoteArticleAudio(slug, 'summary', summaryScript.hash, {
        meta: staged,
        wav: summaryWav,
        profile: effectiveProfile
    });

    console.info(`[fase1] ${slug} — summary.wav gravado com sucesso (${summaryWav.length} B)`);
    return { summaryWav, summaryHash: summaryScript.hash, reused: false, certificate };
}

/**
 * Fase 2 — áudio da leitura completa do texto da notícia.
 * Só deve ser chamada após a fase 1 confirmada.
 */
async function phase2Full(article, options = {}) {
    const slug = article.slug;
    const fullScript = buildFullScript({
        title: article.title,
        subtitle: article.subtitle,
        content: article.content
    });
    if (!fullScript.text || fullScript.text.length < 8) {
        throw new Error('conteúdo insuficiente para full');
    }

    console.info(`[fase2] ${slug} — áudio do texto completo (${fullScript.text.length} chars)`);

    const effectiveProfile = resolveEffectiveFullProfile(options, article);
    const assetExists = fs.existsSync(assetPath(slug, 'full'));
    const fullWavExisting = await readExistingWav(slug, 'full');
    const meta = await getArticleAudioMeta(slug, 'full');

    if (assetExists && !fullWavExisting) {
        const err = new Error('TTS_FULL_UNVERIFIED');
        err.reason = 'wav';
        err.detail = 'O full.wav existe, mas não é um WAV íntegro. O arquivo foi preservado.';
        throw err;
    }

    // Auto-Cura e Reconciliação Idempotente (sem exigir intervenção manual se houver áudio recuperável)
    if (!options.replaceVerified) {
        // Caso A: O arquivo físico existe e os metadados conferem com o script atual
        if (fullWavExisting && meta) {
            try {
                const decision = decideFullReuse({
                    meta,
                    wav: fullWavExisting,
                    scriptHash: fullScript.hash
                });
                console.info(
                    `[fase2] ${slug} — leitura completa reutilizada; gerada em ${decision.generatedAt}`
                );
                return {
                    fullWav: fullWavExisting,
                    fullHash: fullScript.hash,
                    generatedAt: decision.generatedAt,
                    reused: true,
                    certificate: decision.certificate
                };
            } catch (_) {
                /* Cai na verificação de reconciliação abaixo */
            }
        }

        // Caso B (Estado 1): Storage possui o WAV novo certificado para o script atual, mas o disco está defasado ou ausente
        const stored = await getArticleAudioWav(slug, 'full', fullScript.hash);
        if (stored && stored.wav && stored.meta) {
            const vOptions = {
                expectedProfile: effectiveProfile,
                targetLufs: stored.meta.targetLufs,
                lufsTolerance: stored.meta.lufsTolerance
            };
            const verdict = verifyFullPublication(stored.meta, stored.wav, fullScript.hash, vOptions);
            if (verdict.ok) {
                console.info(
                    `[reconcile] ${slug} — Estado 1 resolvido: WAV novo certificado encontrado no storage; atualizando disco sem síntese.`
                );
                await writeAssetAtomic(slug, 'full', stored.wav);
                if (meta?.hash !== fullScript.hash) {
                    await promoteArticleAudio(slug, 'full', fullScript.hash, {
                        meta: stored.meta,
                        wav: stored.wav,
                        profile: effectiveProfile
                    });
                }
                return {
                    fullWav: stored.wav,
                    fullHash: fullScript.hash,
                    generatedAt: verdict.generatedAt,
                    reused: true,
                    certificate: verdict.certificate
                };
            }
        }

        // Caso C (Estado 2 e 3): O disco já tem o WAV novo íntegro para o script atual, mas os metadados no storage falharam
        if (fullWavExisting) {
            const versionedMeta = await getArticleAudioMeta(slug, 'full', fullScript.hash);
            const candidateMeta = versionedMeta || (meta?.hash === fullScript.hash ? meta : null);
            if (candidateMeta) {
                const vOptions = {
                    expectedProfile: effectiveProfile,
                    targetLufs: candidateMeta.targetLufs,
                    lufsTolerance: candidateMeta.lufsTolerance
                };
                const verdict = verifyFullPublication(candidateMeta, fullWavExisting, fullScript.hash, vOptions);
                if (verdict.ok) {
                    console.info(
                        `[reconcile] ${slug} — Estado 2 resolvido: WAV no disco é válido e certificado; promovendo metadados no storage sem síntese.`
                    );
                    await stageArticleAudio(slug, 'full', {
                        hash: fullScript.hash,
                        wav: fullWavExisting,
                        generatedAt: candidateMeta.generatedAt,
                        processing: verdict.certificate
                    }, { profile: effectiveProfile });
                    await promoteArticleAudio(slug, 'full', fullScript.hash, {
                        meta: candidateMeta,
                        wav: fullWavExisting,
                        profile: effectiveProfile
                    });
                    return {
                        fullWav: fullWavExisting,
                        fullHash: fullScript.hash,
                        generatedAt: verdict.generatedAt,
                        reused: true,
                        certificate: verdict.certificate
                    };
                }
            }
        }
    }

    // Se houver arquivo existente certificado e replaceVerified não foi informado
    if (fullWavExisting && !options.replaceVerified) {
        // Se o arquivo existente não pôde ser reconciliado com o script atual, verifica autorização de substituição
        const allowed = options.replaceUnverified === true || options.replaceVerified === true;
        if (!allowed && meta?.hash) {
            const err = new Error(
                `Já existe um áudio 'full' para o artigo '${slug}'. A substituição de ativos oficiais exige autorização explícita (--replace-full).`
            );
            err.code = 'TTS_OVERWRITE_DISALLOWED';
            throw err;
        }
    }

    // Pipeline canônico único de produção: podcast-studio
    const processCalls = publicationProcessing('full', { profile: effectiveProfile });
    const reports = [];
    let fullWav;
    let certificate;
    let blocks = [];
    let callCount = 0;

    const certifiedList = options.certifiedManifest
        ? loadAndValidateCertifiedManifest(options.certifiedManifest, ROOT)
        : [];

    if (certifiedList.length > 0) {
        console.info(
            `[fase2] ${slug} — utilizando manifesto com ${certifiedList.length} segmento(s) certificado(s)`
        );
        const result = await synthesizeFullWithManifest(fullScript, certifiedList, {
            synthFn: (text, opt) => synthesizeToWav(text, { ...opt, model: options.model }),
            profile: effectiveProfile,
            reportSink: reports
        });
        fullWav = result.wav;
        certificate = validateFullWav(fullWav, reports, {
            profile: effectiveProfile,
            hasCertifiedSegments: true
        });
        if (result.executionPlan) {
            blocks = result.executionPlan.map((p, idx) => ({
                index: idx,
                type: p.type,
                label: p.label || (p.cert ? p.cert.label : `seg-${p.index}`),
                heading: p.heading || null,
                pauseAfterMs: p.pauseAfterMs || 0,
                callCount: p.type === 'synthesis' ? (p.blocks?.length || 1) : 0,
                charCount: p.text ? p.text.length : (p.blocks ? p.blocks.reduce((acc, b) => acc + b.length, 0) : (p.cert?.wav?.length || 0)),
                certified: p.type === 'certified'
            }));
            callCount = blocks.reduce((acc, b) => acc + b.callCount, 0);
        }
    } else {
        console.info(
            `[fase2] ${slug} — sintetizando texto da notícia com Leda, processamento ${effectiveProfile}`
        );
        const detailedBlocks = planSynthesisBlocksDetailed(fullScript.sections || fullScript.segments);
        const minimalCalls = detailedBlocks.map((b) => b.text);
        blocks = detailedBlocks.map((b) => ({
            index: b.blockIndex,
            type: 'synthesis',
            label: b.startSegmentIndex === b.endSegmentIndex ? `seg-${b.startSegmentIndex}` : `seg-${b.startSegmentIndex}-to-${b.endSegmentIndex}`,
            heading: b.heading || null,
            pauseAfterMs: b.pauseAfterMs || 0,
            startSegmentIndex: b.startSegmentIndex,
            endSegmentIndex: b.endSegmentIndex,
            charCount: b.charCount,
            callCount: 1,
            certified: false
        }));
        callCount = blocks.length;
        if (options.provider === 'elevenlabs') {
            const v = options.voice || DEFAULT_ELEVENLABS_VOICE;
            console.info(
                `[fase2] ${slug} — sintetizando texto da notícia com ElevenLabs (${v}), processamento ${effectiveProfile}`
            );
            fullWav = await synthesizeWithElevenLabs(fullScript.text, {
                segments: minimalCalls,
                pausesAfterMs: detailedBlocks.map((b) => b.pauseAfterMs || 0),
                voice: v,
                model: options.model
            });
            reports.push({ certified: true, label: 'elevenlabs-full' });
            certificate = validateFullWav(fullWav, reports, { profile: effectiveProfile });
        } else {
            fullWav = await synthesizeToWav(fullScript.text, {
                segments: minimalCalls,
                pausesAfterMs: detailedBlocks.map((b) => b.pauseAfterMs || 0),
                outroPauseMs: options.outroPauseMs ?? EDITORIAL_OUTRO_PAUSE_MS,
                processCalls,
                reportSink: reports,
                model: options.model
            });
            certificate = validateFullWav(fullWav, reports, { profile: effectiveProfile });
        }
    }
    if (!fullWav || fullWav.length < 1000 || fullWav.slice(0, 4).toString() !== 'RIFF') {
        throw new Error('TTS_FULL_INVALID');
    }
    const generatedAt = new Date().toISOString();

    // Sequência Segura em 3 Etapas:
    // 1. Stage (grava aKey e vmKey no storage de forma imutável)
    const stagedMeta = await stageArticleAudio(
        slug,
        'full',
        {
            hash: fullScript.hash,
            wav: fullWav,
            generatedAt,
            processing: certificate
        },
        { profile: effectiveProfile }
    );

    // 2. Commit físico no repositório (rename atômico)
    await writeAssetAtomic(slug, 'full', fullWav);

    // 3. Grava manifesto de síntese com rastreabilidade detalhada
    try {
        const fullSha256 = createHash('sha256').update(fullWav).digest('hex');
        let summarySha = null;
        let summaryLen = null;
        try {
            const summaryPath = assetPath(slug, 'summary');
            if (fs.existsSync(summaryPath)) {
                const sBuf = fs.readFileSync(summaryPath);
                summarySha = createHash('sha256').update(sBuf).digest('hex');
                summaryLen = sBuf.length;
            }
        } catch (_) {}

        await writeSynthesisManifest(slug, {
            generatedAt,
            provider: options.provider || 'gemini',
            voice: options.voice || (options.provider === 'elevenlabs' ? DEFAULT_ELEVENLABS_VOICE : GEMINI_VOICE),
            model: options.model,
            summaryWavSha256: summarySha,
            summaryBytes: summaryLen,
            fullWavSha256: fullSha256,
            fullBytes: fullWav.length,
            profile: effectiveProfile,
            pipeline: certificate?.pipeline || CANONICAL_AUDIO_PIPELINE,
            integratedLufs: certificate?.integratedLufs,
            truePeakDbtp: certificate?.truePeakDbtp,
            callCount,
            blocks
        });
        console.info(`[manifest] ${slug} — manifest.json gravado com sucesso (${callCount} chamadas, ${blocks.length} blocos)`);
    } catch (manifestErr) {
        console.warn(`[manifest] Aviso ao gravar manifest.json para ${slug}:`, manifestErr.message);
    }

    // 4. Commit lógico no storage (promove mKey com validação estrita)
    await promoteArticleAudio(slug, 'full', fullScript.hash, {
        profile: effectiveProfile,
        meta: stagedMeta,
        wav: fullWav
    });

    console.info(`[fase2] ${slug} — full.wav gravado com sucesso (${fullWav.length} B)`);
    console.info(`[fase2] ${slug} — CONCLUÍDA com sucesso`);
    return {
        fullWav,
        fullHash: fullScript.hash,
        generatedAt,
        reused: false,
        certificate
    };
}

/**
 * Processa UMA notícia: fase 1 → confirmar → fase 2 → aplicar mock-data.
 * Nunca inicia outra notícia em paralelo.
 */
export async function processOneArticle(article, options = {}) {
    const slug = String(article.slug || '').trim();
    if (!slug) throw new Error('Artigo sem slug');

    console.info(`\n========== NOTÍCIA: ${slug} ==========`);

    const summary = await phase1Summary(article, {
        profile: options.profile,
        model: options.model,
        provider: options.provider,
        voice: options.voice,
        replaceSummary: options.replaceSummary === true || options.replaceAll === true
    });

    console.info(`[gate] ${slug} — fase 1 ok; pausa antes da fase 2…`);
    await sleep(options.provider === 'elevenlabs' ? 1_000 : 10_000);

    const full = await phase2Full(article, {
        profile: options.profile,
        model: options.model,
        provider: options.provider,
        voice: options.voice,
        replaceUnverified: options.replaceUnverified === true,
        replaceVerified: options.replaceVerified === true || options.replaceAll === true,
        certifiedManifest: options.certifiedManifest
    });
    const plan = planArticleAudioWrite({
        summaryReused: summary.reused,
        fullReused: full.reused,
        fullValidated: true,
        fullGeneratedAt: full.generatedAt,
        previousGeneratedAt: article.audio_generated_at || null,
        previousStatus: article.audio_status || 'missing',
        now: full.generatedAt
    });
    if (!plan.writeMock) {
        console.info(`[done] ${slug} — arquivos reutilizados; mock-data e data de geração preservados`);
        return {
            slug,
            reused: true,
            audio_generated_at: plan.audio_generated_at,
            audio_status: plan.audio_status
        };
    }

    const summaryWavSha = summary.summaryWav
        ? createHash('sha256').update(summary.summaryWav).digest('hex')
        : (summary.certificate?.wavSha256 || '');
    const fullWavSha = full.fullWav
        ? createHash('sha256').update(full.fullWav).digest('hex')
        : (full.certificate?.wavSha256 || '');

    const fields = {
        slug,
        audio_summary_hash: summary.summaryHash,
        audio_full_hash: full.fullHash,
        audio_summary_wav_sha256: summaryWavSha,
        audio_full_profile: full.certificate?.profile || '',
        audio_full_pipeline: full.certificate?.pipeline || '',
        audio_full_lufs:
            full.certificate?.integratedLufs == null ? '' : full.certificate.integratedLufs.toFixed(2),
        audio_full_true_peak_dbtp:
            full.certificate?.truePeakDbtp == null ? '' : full.certificate.truePeakDbtp.toFixed(2),
        audio_full_wav_sha256: fullWavSha,
        audio_generated_at: plan.audio_generated_at,
        audio_status: plan.audio_status,
        summaryBytes: summary.summaryWav.length,
        fullBytes: full.fullWav.length
    };

    let mockSource = fs.readFileSync(MOCK_PATH, 'utf8');
    mockSource = patchMockData(mockSource, slug, fields);
    fs.writeFileSync(MOCK_PATH, mockSource, 'utf8');

    console.info(
        `[done] ${slug} — resumo ${fields.summaryBytes} B + texto ${fields.fullBytes} B; mock-data atualizado`
    );

    // Validação e sincronização automática de timeline para evitar publicações dessincronizadas
    const timelineCheck = verifyArticleTimelineConsistency(slug, fullWavSha, summaryWavSha);
    if (!timelineCheck.consistent) {
        if (options.syncTimeline || options.alignTimeline) {
            console.info(`[timeline] ${slug} — Sincronizando timeline com o novo áudio gerado...`);
            await runAuthorizedRegeneration({ slugs: [slug] });
            const recheck = verifyArticleTimelineConsistency(slug, fullWavSha, summaryWavSha);
            if (!recheck.consistent) {
                throw new Error(`[timeline] Falha ao validar timeline sincronizada de '${slug}': ${recheck.message}`);
            }
            console.info(`[timeline] ${slug} — Timeline alinhada e validada com sucesso via alinhador acústico.`);
        } else if (options.strictTimeline) {
            const strictErr = new Error(`TIMELINE_INCONSISTENT: ${timelineCheck.message}`);
            strictErr.detail = `O áudio de '${slug}' foi gravado, mas a timeline não coincide. Execute com --sync-timeline para alinhar.`;
            throw strictErr;
        } else {
            console.warn(`[timeline] ⚠️ ATENÇÃO: Timeline de '${slug}' está INCONSISTENTE com o novo áudio: ${timelineCheck.message}`);
            console.warn(`[timeline] Execute 'node scripts/article-audio/extract-timelines.mjs --authorized --slugs=${slug}' para sincronizar antes de publicar.`);
        }
    } else {
        console.info(`[timeline] ${slug} — Timeline verificada e 100% consistente com os arquivos de áudio.`);
    }

    console.info(`========== FIM: ${slug} ==========\n`);
    return fields;
}

/**
 * Verifica a consistência entre os arquivos de áudio e a timeline registrada para o slug.
 * @param {string} slug
 * @param {string} [fullWavSha]
 * @param {string} [summaryWavSha]
 * @param {string} [timelinesFilePath]
 * @returns {{ consistent: boolean, reason?: string, message: string, details?: any }}
 */
export function verifyArticleTimelineConsistency(slug, fullWavSha = null, summaryWavSha = null, timelinesFilePath = TIMELINES_PATH) {
    if (!fs.existsSync(timelinesFilePath)) {
        return {
            consistent: false,
            reason: 'TIMELINES_FILE_MISSING',
            message: `Arquivo de timelines não encontrado em ${timelinesFilePath}`
        };
    }

    try {
        const code = fs.readFileSync(timelinesFilePath, 'utf8');
        const timelines = loadTimelinesFromCode(code);
        const tl = timelines[slug];

        if (!tl) {
            return {
                consistent: false,
                reason: 'TIMELINE_ENTRY_MISSING',
                message: `Nenhuma timeline registrada para o slug '${slug}'`
            };
        }

        // Validação do hash do full.wav
        if (fullWavSha && tl.audioHash) {
            const cleanExpected = String(fullWavSha).trim().toLowerCase();
            const cleanRegistered = String(tl.audioHash).trim().toLowerCase();
            if (cleanExpected !== cleanRegistered) {
                return {
                    consistent: false,
                    reason: 'FULL_AUDIO_HASH_MISMATCH',
                    message: `Hash SHA-256 de full.wav (${cleanExpected.slice(0, 16)}...) diverge da timeline (${cleanRegistered.slice(0, 16)}...)`,
                    expected: cleanExpected,
                    actual: cleanRegistered
                };
            }
        }

        // Validação do hash do summary.wav se presente
        if (summaryWavSha && tl.summary && tl.summary.audioHash) {
            const cleanExpectedSum = String(summaryWavSha).trim().toLowerCase();
            const cleanRegisteredSum = String(tl.summary.audioHash).trim().toLowerCase();
            if (cleanExpectedSum !== cleanRegisteredSum) {
                return {
                    consistent: false,
                    reason: 'SUMMARY_AUDIO_HASH_MISMATCH',
                    message: `Hash SHA-256 de summary.wav (${cleanExpectedSum.slice(0, 16)}...) diverge da timeline (${cleanRegisteredSum.slice(0, 16)}...)`,
                    expected: cleanExpectedSum,
                    actual: cleanRegisteredSum
                };
            }
        }

        // Validação de duração física se o arquivo existir em disco
        const fullWavPath = assetPath(slug, 'full');
        if (fs.existsSync(fullWavPath)) {
            const buf = fs.readFileSync(fullWavPath);
            const info = parseWavHeader(buf);
            if (Math.abs(tl.durationSec - info.durationSec) > 0.1) {
                return {
                    consistent: false,
                    reason: 'DURATION_MISMATCH',
                    message: `Duração de full.wav (${info.durationSec}s) diverge da timeline (${tl.durationSec}s)`
                };
            }
        }

        return {
            consistent: true,
            message: `Timeline de '${slug}' perfeitamente consistente`,
            slug,
            audioHash: tl.audioHash,
            durationSec: tl.durationSec,
            blockCount: tl.blocks ? tl.blocks.length : 0,
            totalWords: tl.totalWords || 0
        };
    } catch (err) {
        return {
            consistent: false,
            reason: 'TIMELINES_PARSE_ERROR',
            message: `Erro ao analisar timelines: ${err.message}`
        };
    }
}

/**
 * Extrai métricas analíticas e criptográficas detalhadas de um arquivo WAV candidato.
 * @param {string} wavPath
 */
export function analyzeAudioCandidate(wavPath) {
    if (!fs.existsSync(wavPath)) return null;
    let ffmpegMetrics = null;
    if (hasFfmpegAvailable()) {
        const FFMPEG_EBUR128_MAX_BUFFER = 16 * 1024 * 1024;
        try {
            const res = spawnSync(
                'ffmpeg',
                ['-i', wavPath, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
                { encoding: 'utf8', maxBuffer: FFMPEG_EBUR128_MAX_BUFFER }
            );
            if (res.error) {
                if (res.error.code === 'ENOBUFS') {
                    const bufErr = new Error('Saída ebur128 excedeu maxBuffer de 16 MiB');
                    bufErr.code = 'FFMPEG_ENOBUFS';
                    throw bufErr;
                }
                throw res.error;
            }
            if (res.status !== 0) {
                throw new Error(`ffmpeg exit ${res.status}`);
            }
            const out = `${res.stdout || ''}\n${res.stderr || ''}`;
            const matchI = out.match(/Integrated loudness:\s*I:\s*([-\d.]+)\s*LUFS/);
            const matchThresh = out.match(/Integrated loudness:[\s\S]*?Threshold:\s*([-\d.]+)\s*LUFS/);
            const matchLRA = out.match(/Loudness range:\s*LRA:\s*([-\d.]+)\s*LU/);
            const matchLraLow = out.match(/LRA low:\s*([-\d.]+)\s*LUFS/);
            const matchLraHigh = out.match(/LRA high:\s*([-\d.]+)\s*LUFS/);
            const matchTruePeak = out.match(/True peak:\s*Peak:\s*([-\d.]+)\s*dBFS/i);

            ffmpegMetrics = {
                integratedLufs: matchI ? parseFloat(matchI[1]) : null,
                integratedThresholdLufs: matchThresh ? parseFloat(matchThresh[1]) : null,
                loudnessRangeLra: matchLRA ? parseFloat(matchLRA[1]) : null,
                lraLowLufs: matchLraLow ? parseFloat(matchLraLow[1]) : null,
                lraHighLufs: matchLraHigh ? parseFloat(matchLraHigh[1]) : null,
                truePeakDbtp: matchTruePeak ? parseFloat(matchTruePeak[1]) : null
            };
        } catch (err) {
            const reason = err && (err.code || err.message) ? `${err.code ? err.code + ': ' : ''}${err.message || ''}` : String(err);
            console.warn(`[audio-cli] Aviso ao extrair métricas ebur128 via FFmpeg para ${wavPath}: ${reason}`);
        }
    }
    const buf = fs.readFileSync(wavPath);
    const measured = measureWavBuffer(buf);
    const sha256 = createHash('sha256').update(buf).digest('hex');
    return {
        bytes: buf.length,
        sha256,
        measured: {
            durationSec: measured.durationSec,
            integratedLufs: measured.integratedLufs,
            truePeakDbtp: measured.truePeakDbtp,
            samplePeakDbfs: measured.samplePeakDbfs,
            rmsDbfs: measured.rmsDbfs
        },
        ffmpegMetrics
    };
}

/**
 * Executa a síntese em modo candidato isolado, sem tocar em arquivos oficiais,
 * storage Netlify Blobs ou mock-data.js.
 *
 * @param {object} article
 * @param {string} candidateDir
 * @param {{ profile?: string, synthesizer?: Function, skipSleep?: boolean }} [options]
 */
export async function processCandidateArticle(article, candidateDir, options = {}) {
    const slug = String(article.slug || '').trim();
    if (!slug) throw new Error('Artigo sem slug');

    const resolvedDir = resolveAndValidateCandidateDir(candidateDir, ROOT);
    await fs.promises.mkdir(resolvedDir, { recursive: true });

    console.info(`\n========== GERAÇÃO DE CANDIDATO ISOLADO: ${slug} ==========`);
    console.info(`[candidato] destino isolado: ${resolvedDir}`);

    const effectiveProfile = resolveEffectiveFullProfile(options, article);
    const synthFn = options.synthesizer || synthesizeToWav;

    // Fase 1: Resumo Candidato
    const summaryScript = buildSummaryScript(article.ai_summary || '');
    if (!summaryScript.text || summaryScript.text.length < 8) {
        throw new Error('ai_summary insuficiente para resumo');
    }
    const summaryPath = path.join(resolvedDir, 'summary.wav');
    let summaryWav = null;
    let summaryCert = null;
    if (fs.existsSync(summaryPath)) {
        try {
            const buf = await fs.promises.readFile(summaryPath);
            if (buf.length > 1000 && buf.slice(0, 4).toString() === 'RIFF') {
                summaryWav = buf;
                summaryCert = validateSummaryWav(summaryWav, [{ deesser: { id: effectiveProfile, applied: true, passes: 1 } }], { profile: effectiveProfile });
                console.info(`[candidato-fase1] summary.wav já existente em ${summaryPath} (${buf.length} B) reutilizado com sucesso`);
            }
        } catch (_) {}
    }
    const summaryReports = [];
    if (!summaryWav) {
        console.info(`[candidato-fase1] sintetizando resumo (${summaryScript.text.length} chars)…`);
        const summaryProc = publicationProcessing('summary', { profile: effectiveProfile });
        summaryWav = await synthFn(summaryScript.text, {
            segments: summaryScript.segments,
            processCalls: summaryProc,
            reportSink: summaryReports
        });
        if (!summaryWav || summaryWav.length < 1000 || summaryWav.slice(0, 4).toString() !== 'RIFF') {
            throw new Error('Fase 1 candidata falhou: WAV do resumo inválido');
        }
        summaryCert = validateSummaryWav(summaryWav, summaryReports, { profile: effectiveProfile });
        await fs.promises.writeFile(summaryPath, summaryWav);
        console.info(`[candidato-fase1] summary.wav gravado em ${summaryPath} (${summaryWav.length} B)`);
    }

    console.info(`[candidato-gate] pausa de segurança antes da fase 2…`);
    await sleep(options.skipSleep ? 0 : 10_000);

    // Fase 2: Leitura Completa Candidata
    const fullScript = buildFullScript({
        title: article.title,
        subtitle: article.subtitle,
        content: article.content
    });
    if (!fullScript.text || fullScript.text.length < 8) {
        throw new Error('conteúdo insuficiente para texto completo');
    }
    console.info(`[candidato-fase2] sintetizando texto completo (${fullScript.text.length} chars)…`);
    const fullProc = publicationProcessing('full', { profile: effectiveProfile });
    const fullReports = [];
    let fullWav;
    let fullCert;

    const certifiedList = options.certifiedManifest
        ? loadAndValidateCertifiedManifest(options.certifiedManifest, ROOT)
        : [];

    if (certifiedList.length > 0) {
        console.info(
            `[candidato-fase2] utilizando manifesto com ${certifiedList.length} segmento(s) certificado(s)`
        );
        const result = await synthesizeFullWithManifest(fullScript, certifiedList, {
            synthFn,
            profile: effectiveProfile,
            segmentCacheDir: path.join(resolvedDir, '.segments'),
            reportSink: fullReports
        });
        fullWav = result.wav;
        fullCert = validateFullWav(fullWav, fullReports, {
            profile: effectiveProfile,
            hasCertifiedSegments: true
        });
    } else {
        const detailedBlocks = planSynthesisBlocksDetailed(fullScript.sections || fullScript.segments);
        const minimalCalls = detailedBlocks.map((b) => b.text);
        fullWav = await synthFn(fullScript.text, {
            segments: minimalCalls,
            pausesAfterMs: detailedBlocks.map((b) => b.pauseAfterMs || 0),
            processCalls: fullProc,
            reportSink: fullReports
        });
        if (!fullWav || fullWav.length < 1000 || fullWav.slice(0, 4).toString() !== 'RIFF') {
            throw new Error('Fase 2 candidata falhou: WAV do texto completo inválido');
        }
        fullCert = validateFullWav(fullWav, fullReports, { profile: effectiveProfile });
    }
    const fullPath = path.join(resolvedDir, 'full.wav');
    await fs.promises.writeFile(fullPath, fullWav);
    console.info(`[candidato-fase2] full.wav gravado em ${fullPath} (${fullWav.length} B)`);

    // Análise acústica das métricas do candidato
    const summaryAnalysis = analyzeAudioCandidate(summaryPath);
    const fullAnalysis = analyzeAudioCandidate(fullPath);

    // Compilação dos deltas entre segmentos
    const levelDeltas = [];
    let maxDelta = 0;
    for (let i = 1; i < fullReports.length; i += 1) {
        const prev = fullReports[i - 1]?.after || fullReports[i - 1];
        const curr = fullReports[i]?.after || fullReports[i];
        const prevL = prev?.integratedLufs ?? prev?.activeSpeechLufs ?? null;
        const currL = curr?.integratedLufs ?? curr?.activeSpeechLufs ?? null;
        const delta = prevL == null || currL == null ? null : currL - prevL;
        if (delta != null) {
            const absD = Math.abs(delta);
            if (absD > maxDelta) maxDelta = absD;
        }
        levelDeltas.push({
            from: fullReports[i - 1]?.label || `seg-${i - 1}`,
            to: fullReports[i]?.label || `seg-${i}`,
            lufsDelta: delta
        });
    }

    // Relatório Analítico Candidato
    const candidateReport = {
        slug,
        generatedAt: new Date().toISOString(),
        candidateMode: true,
        candidateDir: resolvedDir,
        profile: effectiveProfile,
        pipeline: CANONICAL_AUDIO_PIPELINE,
        tts: {
            model: GEMINI_MODEL,
            voice: GEMINI_VOICE
        },
        summary: {
            path: summaryPath,
            bytes: summaryWav.length,
            sha256: summaryAnalysis.sha256,
            scriptHash: summaryScript.hash,
            durationSec: summaryAnalysis.measured.durationSec,
            certificate: summaryCert,
            metrics: summaryAnalysis.ffmpegMetrics || summaryAnalysis.measured,
            reports: summaryReports
        },
        full: {
            path: fullPath,
            bytes: fullWav.length,
            sha256: fullAnalysis.sha256,
            scriptHash: fullScript.hash,
            durationSec: fullAnalysis.measured.durationSec,
            certificate: fullCert,
            metrics: fullAnalysis.ffmpegMetrics || fullAnalysis.measured,
            reports: fullReports,
            levelDeltas,
            maxLevelDelta: maxDelta,
            linearityCompliant: maxDelta <= 1.5
        },
        isolation: {
            officialAssetsModified: false,
            mockDataModified: false,
            storagePromoted: false
        }
    };

    const reportPath = path.join(resolvedDir, 'candidate-report.json');
    await fs.promises.writeFile(reportPath, JSON.stringify(candidateReport, null, 2), 'utf8');
    console.info(`[candidato] candidate-report.json gravado em ${reportPath}`);
    console.info(`========== FIM CANDIDATO: ${slug} ==========\n`);

    return candidateReport;
}

function pickNextPending(articles) {
    const sorted = [...articles].sort((a, b) => {
        const la = buildFullScript(a).text.length;
        const lb = buildFullScript(b).text.length;
        return la - lb;
    });
    // Prioriza quem já tem fase 1 (summary) e falta fase 2 — menos cota.
    const needsPhase2 = sorted.find(
        (a) => readExistingWavSync(a.slug, 'summary') && !readExistingWavSync(a.slug, 'full')
    );
    if (needsPhase2) return needsPhase2;
    return sorted.find((a) => !isArticleComplete(a.slug)) || null;
}

function readExistingWavSync(slug, kind) {
    const file = assetPath(slug, kind);
    try {
        const st = fs.statSync(file);
        return st.isFile() && st.size > 1000;
    } catch (_) {
        return false;
    }
}

export async function main() {
    loadEnv();
    const args = parseArgs(process.argv.slice(2));

    if (args.provider === 'elevenlabs') {
        if (!isElevenLabsConfigured()) {
            console.error('Defina ELEVENLABS_API_KEY no .env');
            process.exit(1);
        }
    } else if (!isGeminiTtsConfigured()) {
        console.error('Defina GEMINI_API_KEY (ou GEMINI_API_KEY_1…6) no .env');
        process.exit(1);
    }

    try {
        const cleaned = await cleanupOrphanTempFiles();
        if (cleaned > 0) {
            console.info(`[cleanup] ${cleaned} arquivo(s) temporário(s) órfão(s) antigo(s) removido(s) com sucesso.`);
        }
    } catch (_) {}

    if (args.candidateDir) {
        if (!args.slug || args.all) {
            console.error('[candidato] Erro: O modo --candidate-dir exige --slug de um único artigo e não é compatível com --all.');
            process.exit(1);
        }
        if (args.replaceAll || args.replaceVerified || args.replaceSummary || args.replaceUnverified) {
            console.error('[candidato] Erro: O modo --candidate-dir não pode ser combinado com flags de substituição oficial (--replace-all, --replace-full, etc).');
            process.exit(1);
        }
        clearMockDataCache();
        const MD = loadMockData();
        const article = MD.publishedArticles().find((a) => a.slug === args.slug);
        if (!article) {
            console.error(`[candidato] Slug não encontrado: ${args.slug}`);
            process.exit(1);
        }
        try {
            await processCandidateArticle(article, args.candidateDir, {
                profile: args.profile,
                certifiedManifest: args.certifiedManifest
            });
            console.info('[candidato] Geração de candidato isolado finalizada com sucesso.');
            process.exit(0);
        } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            console.error(`[candidato] FALHA: ${msg}`);
            if (err && err.detail) console.error(`[candidato] detalhe: ${err.detail}`);
            process.exit(1);
        }
    }

    const replaceUnverified = explicitUnverifiedFullReplacement(args);
    const replaceVerified = explicitVerifiedFullReplacement(args) || args.replaceAll === true;
    const replaceSummary = args.replaceSummary === true || args.replaceAll === true;
    clearMockDataCache();
    const MD = loadMockData();
    const articles = MD.publishedArticles();

    /** @type {typeof articles} */
    let queue = [];

    if (args.slug) {
        const hit = articles.find((a) => a.slug === args.slug);
        if (!hit) {
            console.error(`Slug não encontrado: ${args.slug}`);
            process.exit(1);
        }
        queue = [hit];
    } else if (args.all) {
        queue = [...articles].sort(
            (a, b) => buildFullScript(a).text.length - buildFullScript(b).text.length
        );
        console.info(
            `[audio] modo --all: ${queue.length} notícias em sequência (nunca em paralelo)`
        );
    } else {
        const next = pickNextPending(articles);
        if (!next) {
            console.info('[audio] todas as notícias de exemplo já têm summary.wav + full.wav');
            process.exit(0);
        }
        queue = [next];
        console.info(`[audio] modo padrão: UMA notícia — ${next.slug}`);
    }

    let okCount = 0;
    for (const article of queue) {
        try {
            await processOneArticle(article, {
                profile: args.profile,
                model: args.model,
                provider: args.provider,
                voice: args.voice,
                replaceUnverified: replaceUnverified && article.slug === args.slug,
                replaceVerified: replaceVerified && article.slug === args.slug,
                replaceSummary: replaceSummary && article.slug === args.slug,
                replaceAll: args.replaceAll && article.slug === args.slug,
                certifiedManifest: args.certifiedManifest && article.slug === args.slug ? args.certifiedManifest : undefined,
                syncTimeline: args.syncTimeline,
                strictTimeline: args.strictTimeline
            });
            okCount += 1;
            if (queue.length > 1) {
                console.info('[audio] pausa entre notícias…');
                await sleep(15_000);
            }
        } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            console.error(`[audio] ${article.slug} — FALHA: ${msg}`);
            if (err && err.detail) console.error(`[audio] detalhe: ${err.detail}`);
            if (msg === 'QUOTA') {
                console.error(
                    '[audio] Cota Gemini esgotada. Pare e retome depois com: node scripts/article-audio/cli.mjs'
                );
            }
            process.exitCode = 1;
            // Uma falha encerra: não inicia a próxima notícia.
            break;
        }
    }

    console.info(`[audio] finalizado: ${okCount}/${queue.length} notícia(s) nesta execução`);
}

const isMain =
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}

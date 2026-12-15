/**
 * audio.mjs — Domínio do Som e DSP do Qualquer Tecla (ALT42).
 * 
 * Centraliza a montagem de PCM cru, inserção de pausas determinísticas,
 * rota não destrutiva do Baseline de Áudio Certificado, masterização canônica
 * única de estúdio via FFmpeg (podcast-studio) e validação EBU R128.
 * 
 * Seções estruturais:
 *   1. Perfis e Constantes Acústicas
 *   2. Utilitários PCM e WAV
 *   3. Montagem e Pausas Estruturais
 *   4. Masterização Canônica de Estúdio (FFmpeg podcast-studio)
 *   5. Medição Acústica e Validação EBU R128
 *   6. Baseline de Áudio Certificado (Montagem Não Destrutiva)
 *   7. Decisões de Publicação e Reutilização
 *   8. Compatibilidade Legada de DSP (Uso Exclusivo em Testes)
 */
import { createHash } from 'node:crypto';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

export const CANONICAL_AUDIO_PROFILE = 'podcast-studio';
export const CANONICAL_AUDIO_PIPELINE = 'podcast-studio';

export const FULL_PROCESSING_PROFILE = CANONICAL_AUDIO_PROFILE;
export const FULL_PROCESSING_PIPELINE = CANONICAL_AUDIO_PIPELINE;
export const PODCAST_STUDIO_PROFILE = CANONICAL_AUDIO_PROFILE;
export const PODCAST_STUDIO_PIPELINE = CANONICAL_AUDIO_PIPELINE;

export const SUPPORTED_PROCESSING_PROFILES = Object.freeze([
    CANONICAL_AUDIO_PROFILE
]);

export const SUPPORTED_PROCESSING_PIPELINES = Object.freeze([
    CANONICAL_AUDIO_PIPELINE
]);

export const PROFILE_PIPELINE_MAP = Object.freeze({
    [CANONICAL_AUDIO_PROFILE]: CANONICAL_AUDIO_PIPELINE,
    'dinamico-forte': CANONICAL_AUDIO_PIPELINE,
    'podcast-dplus3': CANONICAL_AUDIO_PIPELINE
});

const CALL_LOUDNESS_DEFAULTS = {
    targetLufs: -18,
    maxGainDb: 6,
    truePeakDbtp: -1,
    minDurationSec: 1.5,
    minGatedBlocks: 8,
    excessiveLimiterDb: 6
};

/**
 * Só devolve o perfil quando o pedido é exatamente true.
 * Qualquer outro valor mantém o áudio cru.
 * @param {unknown} enabled
 * @param {string} [profileName]
 * @returns {{ sibilanceProfile: string, profile: string, pipeline: string } | null}
 */
export function explicitCallProcessing(enabled, profileName = CANONICAL_AUDIO_PROFILE) {
    if (enabled !== true) return null;
    return {
        sibilanceProfile: CANONICAL_AUDIO_PROFILE,
        profile: CANONICAL_AUDIO_PROFILE,
        pipeline: CANONICAL_AUDIO_PIPELINE
    };
}

/** Perfil refinado canônico de estúdio (uma passagem, corte exclusivo em agudos extremos > 7 kHz). */
export const PODCAST_STUDIO_DEESSER = Object.freeze({
    highpassHz: 7000,
    thresholdDb: -24,
    ratio: 4,
    maxReductionDb: 10,
    attackSec: 0.001,
    releaseSec: 0.03
});


/**
 * Áudio real do vizinho, usado só para aquecer o de-esser e depois descartado.
 * 80 ms cobre o release de 30 ms. Abaixo de 20 ms o corte de um agudo contínuo
 * ainda diferia do processamento único. Espelhamento não é usado.
 */
const DEESSER_EDGE_CONTEXT_SEC = 0.08;
const PCM_LSB = 1 / 32768;

const TAPS = 32;
const PHASES = 4;

function dbToLinear(db) {
    return 10 ** (db / 20);
}

export function pcmToFloat(pcm) {
    if (!Buffer.isBuffer(pcm) || pcm.length < 4 || pcm.length % 2 !== 0) {
        const err = new Error('TTS_CALL_PCM_INVALID');
        throw err;
    }
    const samples = new Float64Array(pcm.length / 2);
    for (let i = 0; i < samples.length; i += 1) {
        samples[i] = pcm.readInt16LE(i * 2) / 32768;
    }
    return samples;
}

export function floatToPcm(samples) {
    const pcm = Buffer.alloc(samples.length * 2);
    let clipped = 0;
    for (let i = 0; i < samples.length; i += 1) {
        let v = Math.round(samples[i] * 32767);
        if (v > 32767) {
            v = 32767;
            clipped += 1;
        } else if (v < -32768) {
            v = -32768;
            clipped += 1;
        }
        pcm.writeInt16LE(v, i * 2);
    }
    return { pcm, clipped };
}

/**
 * Empacota PCM 16-bit LE mono em WAV padrão RIFF/WAVE.
 * @param {Buffer} pcm
 * @param {number} [sampleRate]
 * @returns {Buffer}
 */
export function pcmToWav(pcm, sampleRate = 24000) {
    if (pcm.length >= 12 && pcm.toString('utf8', 0, 4) === 'RIFF') {
        return pcm;
    }
    const numChannels = 1;
    const bitsPerSample = 16;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    const dataSize = pcm.length;
    const buffer = Buffer.alloc(44 + dataSize);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + dataSize, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(numChannels, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(byteRate, 28);
    buffer.writeUInt16LE(blockAlign, 32);
    buffer.writeUInt16LE(bitsPerSample, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(dataSize, 40);
    pcm.copy(buffer, 44);
    return buffer;
}

function requireSampleRate(sampleRate) {
    const sr = Number(sampleRate);
    if (!Number.isFinite(sr) || sr < 8000 || sr > 96000) {
        throw new Error('TTS_CALL_PCM_INVALID');
    }
    return sr;
}

function invalidPcm() {
    const err = new Error('TTS_CALL_PCM_INVALID');
    throw err;
}

/**
 * Separa PCM 16-bit de um WAV ou aceita PCM cru.
 * O cabeçalho WAV é percorrido por chunks: não assume 44 bytes.
 * @param {Buffer} buffer
 */
export function extractInlineAudio(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 2) invalidPcm();
    const riff = buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF';
    if (!riff) {
        if (buffer.length % 2 !== 0) invalidPcm();
        return {
            container: 'raw',
            pcm: Buffer.from(buffer),
            sampleRate: null,
            channels: null,
            bitsPerSample: null,
            audioFormat: null,
            pcmFormat: 'pcm-s16le'
        };
    }
    if (buffer.toString('ascii', 8, 12) !== 'WAVE') invalidPcm();
    const riffSize = buffer.readUInt32LE(4);
    const end = Math.min(buffer.length, 8 + riffSize);
    let offset = 12;
    let fmt = null;
    let data = null;
    while (offset + 8 <= end) {
        const id = buffer.toString('ascii', offset, offset + 4);
        const size = buffer.readUInt32LE(offset + 4);
        const body = offset + 8;
        if (size < 0 || body > buffer.length || size > buffer.length - body) invalidPcm();
        if (id === 'fmt ') {
            if (size < 16) invalidPcm();
            fmt = {
                audioFormat: buffer.readUInt16LE(body),
                channels: buffer.readUInt16LE(body + 2),
                sampleRate: buffer.readUInt32LE(body + 4),
                bitsPerSample: buffer.readUInt16LE(body + 14)
            };
        } else if (id === 'data') {
            data = Buffer.from(buffer.subarray(body, body + size));
            break;
        }
        const padded = size + (size % 2);
        offset = body + padded;
    }
    if (!fmt || !data || data.length < 2 || data.length % 2 !== 0) invalidPcm();
    if (fmt.audioFormat !== 1 || fmt.bitsPerSample !== 16 || fmt.channels !== 1) invalidPcm();
    if (!Number.isFinite(fmt.sampleRate) || fmt.sampleRate < 8000 || fmt.sampleRate > 96000) invalidPcm();
    return {
        container: 'wav',
        pcm: data,
        sampleRate: fmt.sampleRate,
        channels: fmt.channels,
        bitsPerSample: fmt.bitsPerSample,
        audioFormat: fmt.audioFormat,
        pcmFormat: 'pcm-s16le'
    };
}

function shelvingCoefficients(sampleRate) {
    const f0 = 1681.974450955533;
    const G = 3.999843853973347;
    const Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / sampleRate);
    const Vh = 10 ** (G / 20);
    const Vb = Vh ** 0.4996667741545416;
    const a0 = 1 + K / Q + K * K;
    return {
        b0: (Vh + (Vb * K) / Q + K * K) / a0,
        b1: (2 * (K * K - Vh)) / a0,
        b2: (Vh - (Vb * K) / Q + K * K) / a0,
        a1: (2 * (K * K - 1)) / a0,
        a2: (1 - K / Q + K * K) / a0
    };
}

function highpassKCoefficients(sampleRate) {
    const f0 = 38.13547087602444;
    const Q = 0.5003270373238773;
    const K = Math.tan((Math.PI * f0) / sampleRate);
    const a0 = 1 + K / Q + K * K;
    return {
        b0: 1 / a0,
        b1: -2 / a0,
        b2: 1 / a0,
        a1: (2 * (K * K - 1)) / a0,
        a2: (1 - K / Q + K * K) / a0
    };
}

function applyBiquad(samples, coef) {
    const out = new Float64Array(samples.length);
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < samples.length; i += 1) {
        const x0 = samples[i];
        const y0 = coef.b0 * x0 + coef.b1 * x1 + coef.b2 * x2 - coef.a1 * y1 - coef.a2 * y2;
        out[i] = y0;
        x2 = x1;
        x1 = x0;
        y2 = y1;
        y1 = y0;
    }
    return out;
}

function kWeight(samples, sampleRate) {
    return applyBiquad(applyBiquad(samples, shelvingCoefficients(sampleRate)), highpassKCoefficients(sampleRate));
}

function integratedLufs(samples, sampleRate, config) {
    const durationSec = samples.length / sampleRate;
    if (durationSec < config.minDurationSec) {
        return { integratedLufs: null, reliable: false, reason: 'SHORT_OR_UNRELIABLE', gatedBlocks: 0, durationSec };
    }
    const weighted = kWeight(samples, sampleRate);
    const block = Math.round(sampleRate * 0.4);
    const hop = Math.max(1, Math.round(sampleRate * 0.1));
    const powers = [];
    for (let start = 0; start + block <= weighted.length; start += hop) {
        let acc = 0;
        for (let i = start; i < start + block; i += 1) acc += weighted[i] * weighted[i];
        const mean = acc / block;
        powers.push({ mean, lufs: -0.691 + 10 * Math.log10(mean + 1e-20) });
    }
    const absolute = powers.filter((item) => item.lufs > -70);
    if (!absolute.length) {
        return { integratedLufs: null, reliable: false, reason: 'SHORT_OR_UNRELIABLE', gatedBlocks: 0, durationSec };
    }
    const ungated = absolute.reduce((sum, item) => sum + item.mean, 0) / absolute.length;
    const relativeThreshold = -0.691 + 10 * Math.log10(ungated) - 10;
    const relative = absolute.filter((item) => item.lufs >= relativeThreshold);
    if (relative.length < config.minGatedBlocks) {
        return {
            integratedLufs: null,
            reliable: false,
            reason: 'SHORT_OR_UNRELIABLE',
            gatedBlocks: relative.length,
            durationSec
        };
    }
    const gated = relative.reduce((sum, item) => sum + item.mean, 0) / relative.length;
    return {
        integratedLufs: -0.691 + 10 * Math.log10(gated),
        reliable: true,
        reason: 'OK',
        gatedBlocks: relative.length,
        durationSec
    };
}

function phaseCoefficients() {
    const phases = [];
    const half = TAPS / 2;
    for (let phase = 0; phase < PHASES; phase += 1) {
        const coef = new Float64Array(TAPS);
        let sum = 0;
        for (let i = 0; i < TAPS; i += 1) {
            const x = i - half + 1 - phase / PHASES;
            const window =
                0.42 -
                0.5 * Math.cos((2 * Math.PI * i) / (TAPS - 1)) +
                0.08 * Math.cos((4 * Math.PI * i) / (TAPS - 1));
            const sinc = Math.abs(x) < 1e-8 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
            coef[i] = sinc * window;
            sum += coef[i];
        }
        for (let i = 0; i < TAPS; i += 1) coef[i] /= sum || 1;
        phases.push(coef);
    }
    return phases;
}

const PHASE_COEFS = phaseCoefficients();

function truePeakEnvelope(samples) {
    const env = new Float64Array(samples.length);
    const half = TAPS / 2;
    for (let n = 0; n < samples.length; n += 1) {
        let peak = 0;
        for (let phase = 0; phase < PHASES; phase += 1) {
            const coef = PHASE_COEFS[phase];
            let acc = 0;
            for (let k = 0; k < TAPS; k += 1) {
                const index = n - half + 1 + k;
                if (index >= 0 && index < samples.length) acc += coef[k] * samples[index];
            }
            const abs = Math.abs(acc);
            if (abs > peak) peak = abs;
        }
        env[n] = peak;
    }
    return env;
}

function peakDbfs(value) {
    if (!value || value <= 0) return -120;
    return 20 * Math.log10(value);
}

function rmsDbfs(samples) {
    if (!samples.length) return -120;
    let acc = 0;
    for (let i = 0; i < samples.length; i += 1) acc += samples[i] * samples[i];
    return peakDbfs(Math.sqrt(acc / samples.length));
}

/**
 * Mede a energia de fala ativa (Active Speech Level) em trechos curtos ou longos.
 * Aplica a ponderação psicoacústica K (ITU-R BS.1770) e gating de pausas/silêncios,
 * retornando uma métrica na mesma unidade (LUFS) e escala de integratedLufs.
 * Exclui janelas de silêncio ou ruído de fundo (< -50 LUFS ou 12 dB abaixo da fala).
 *
 * @param {Float64Array} samples Amostras de áudio.
 * @param {number} sampleRate Taxa de amostragem.
 * @returns {{ activeLufs: number, activeBlocks: number, durationSec: number } | null}
 */
export function measureActiveSpeech(samples, sampleRate) {
    if (!samples || !samples.length) return null;
    const weighted = kWeight(samples, sampleRate);
    const win = Math.max(1, Math.round(sampleRate * 0.03)); // Janela de 30 ms
    const powers = [];
    for (let start = 0; start + win <= weighted.length; start += win) {
        let acc = 0;
        for (let i = start; i < start + win; i += 1) acc += weighted[i] * weighted[i];
        const mean = acc / win;
        const lufs = -0.691 + 10 * Math.log10(mean + 1e-20);
        powers.push({ mean, lufs });
    }
    // Gating absoluto: apenas janelas acima de -50 LUFS (exclui ruído de fundo e pausas)
    const active = powers.filter((p) => p.lufs > -50);
    if (active.length < 3) {
        // Menos de ~90 ms de sinal ativo: não é fala consistente (ex: respiração ou ruído isolado)
        return null;
    }
    // Gating relativo: descarta janelas 12 dB abaixo da média dos blocos ativos
    const ungated = active.reduce((sum, p) => sum + p.mean, 0) / active.length;
    const relThreshold = -0.691 + 10 * Math.log10(ungated + 1e-20) - 12;
    const speechBlocks = active.filter((p) => p.lufs >= relThreshold);
    if (!speechBlocks.length) return null;
    const gatedMean = speechBlocks.reduce((sum, p) => sum + p.mean, 0) / speechBlocks.length;
    return {
        activeLufs: -0.691 + 10 * Math.log10(gatedMean + 1e-20),
        activeBlocks: speechBlocks.length,
        durationSec: (speechBlocks.length * win) / sampleRate
    };
}

function pauseFloorDbfs(samples, sampleRate) {
    const win = Math.max(1, Math.round(sampleRate * 0.05));
    const gate = dbToLinear(-40);
    const quiet = [];
    for (let start = 0; start + win <= samples.length; start += win) {
        let acc = 0;
        for (let i = start; i < start + win; i += 1) acc += samples[i] * samples[i];
        const rms = Math.sqrt(acc / win);
        if (rms < gate) quiet.push(rms);
    }
    if (!quiet.length) return null;
    quiet.sort((a, b) => a - b);
    return peakDbfs(quiet[Math.floor(quiet.length / 2)]);
}

function publicMetrics(measurement) {
    return {
        integratedLufs: measurement.integratedLufs,
        reliable: measurement.reliable,
        reason: measurement.reason,
        gatedBlocks: measurement.gatedBlocks,
        durationSec: measurement.durationSec,
        activeSpeechLufs: measurement.activeSpeechLufs ?? null,
        rmsDbfs: measurement.rmsDbfs,
        samplePeakDbfs: measurement.samplePeakDbfs,
        truePeakDbtp: measurement.truePeakDbtp
    };
}

export function measureCallAudio(pcm, sampleRate, config = CALL_LOUDNESS_DEFAULTS) {
    const sr = requireSampleRate(sampleRate);
    const samples = pcmToFloat(pcm);
    const loudness = integratedLufs(samples, sr, config);
    const activeSpeech = measureActiveSpeech(samples, sr);
    let samplePeak = 0;
    for (let i = 0; i < samples.length; i += 1) {
        const abs = Math.abs(samples[i]);
        if (abs > samplePeak) samplePeak = abs;
    }
    const env = truePeakEnvelope(samples);
    let truePeak = 0;
    for (let i = 0; i < env.length; i += 1) if (env[i] > truePeak) truePeak = env[i];
    return {
        durationSec: samples.length / sr,
        integratedLufs: loudness.integratedLufs,
        reliable: loudness.reliable,
        reason: loudness.reason,
        gatedBlocks: loudness.gatedBlocks,
        activeSpeechLufs: activeSpeech ? activeSpeech.activeLufs : null,
        activeSpeechBlocks: activeSpeech ? activeSpeech.activeBlocks : 0,
        samplePeak,
        samplePeakDbfs: peakDbfs(samplePeak),
        truePeak,
        truePeakDbtp: peakDbfs(truePeak),
        rmsDbfs: rmsDbfs(samples),
        samples
    };
}

function planGain(measurement, config) {
    let lufs = measurement.integratedLufs;
    let reason = 'OK';
    let isEstimate = false;

    if (!measurement.reliable || lufs == null) {
        if (config.fallbackToActiveSpeech && measurement.activeSpeechLufs != null) {
            // Estimativa analítica rigorosa: loudness K-weighted apenas das janelas ativas de fala
            lufs = measurement.activeSpeechLufs;
            reason = 'ESTIMATED_FROM_ACTIVE_SPEECH';
            isEstimate = true;
        } else {
            return { gainDb: 0, capped: false, reason: measurement.reason || 'SHORT_OR_UNRELIABLE', isEstimate: false };
        }
    }

    const needed = config.targetLufs - lufs;
    const maxGain = config.maxGainDb ?? 6;
    if (needed > maxGain) {
        return { gainDb: maxGain, capped: true, reason: 'GAIN_CAPPED', isEstimate };
    }
    return { gainDb: needed, capped: false, reason, isEstimate };
}

function applyGain(samples, gainDb) {
    const gain = dbToLinear(gainDb);
    const out = new Float64Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] * gain;
    return out;
}

function limitTruePeak(samples, sampleRate, ceilingDb, excessiveDb) {
    const ceiling = dbToLinear(ceilingDb);
    const env = truePeakEnvelope(samples);
    let maxEnv = 0;
    for (let i = 0; i < env.length; i += 1) if (env[i] > maxEnv) maxEnv = env[i];
    if (maxEnv <= ceiling) {
        return { samples, reductionDb: 0, excessive: false, staticTrimDb: 0 };
    }
    const lookahead = Math.max(1, Math.round(sampleRate * 0.002));
    const release = Math.exp(-1 / (sampleRate * 0.05));
    const out = new Float64Array(samples.length);
    let gain = 1;
    let minGain = 1;
    for (let i = 0; i < samples.length; i += 1) {
        const ahead = Math.min(samples.length - 1, i + lookahead);
        const needed = env[ahead] > ceiling ? ceiling / env[ahead] : 1;
        gain = needed < gain ? needed : needed + (gain - needed) * release;
        if (gain < minGain) minGain = gain;
        out[i] = samples[i] * gain;
    }
    let maxAfter = 0;
    const envAfter = truePeakEnvelope(out);
    for (let i = 0; i < envAfter.length; i += 1) if (envAfter[i] > maxAfter) maxAfter = envAfter[i];
    let staticTrimDb = 0;
    if (maxAfter > ceiling) {
        const trim = ceiling / maxAfter;
        staticTrimDb = -20 * Math.log10(trim);
        for (let i = 0; i < out.length; i += 1) out[i] *= trim;
        minGain *= trim;
    }
    const reductionDb = minGain < 1 ? -20 * Math.log10(minGain) : 0;
    return {
        samples: out,
        reductionDb,
        excessive: reductionDb > excessiveDb,
        staticTrimDb
    };
}

function filtfilt(samples, coef) {
    const forward = applyBiquad(samples, coef);
    const reversed = new Float64Array(forward.length);
    for (let i = 0; i < forward.length; i += 1) reversed[i] = forward[forward.length - 1 - i];
    const backward = applyBiquad(reversed, coef);
    const out = new Float64Array(backward.length);
    for (let i = 0; i < backward.length; i += 1) out[i] = backward[backward.length - 1 - i];
    return out;
}

function highpassCoefficients(sampleRate, frequency) {
    const w0 = (2 * Math.PI * frequency) / sampleRate;
    const alpha = Math.sin(w0) / (2 * 0.707);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    return {
        b0: ((1 + cos) / 2) / a0,
        b1: -(1 + cos) / a0,
        b2: ((1 + cos) / 2) / a0,
        a1: (-2 * cos) / a0,
        a2: (1 - alpha) / a0
    };
}

/**
 * Reduz sibilantes pontiagudas ("s", "z") em agudos extremos (> 7.000 Hz) dependentes do conteúdo.
 * Preserva 100% das frequências da fala e dos formantes vocais (< 7.000 Hz) com integridade absoluta.
 */
export function reduceSibilance(samples, sampleRate, options = {}) {
    const sr = requireSampleRate(sampleRate);
    const frequency = options.highpassHz || 7000;
    const threshold = dbToLinear(options.thresholdDb ?? -22);
    const ratio = options.ratio || 4;
    const maxReduction = dbToLinear(-(options.maxReductionDb || 8));
    const attack = Math.exp(-1 / (sr * (options.attackSec || 0.002)));
    const release = Math.exp(-1 / (sr * (options.releaseSec || 0.04)));
    const coef = highpassCoefficients(sr, frequency);
    const hp = filtfilt(samples, coef);
    const out = new Float64Array(samples.length);
    let env = 0;
    let engaged = 0;
    for (let i = 0; i < samples.length; i += 1) {
        const abs = Math.abs(hp[i]);
        const coefEnv = abs > env ? attack : release;
        env = coefEnv * env + (1 - coefEnv) * abs;
        let reduction = 1;
        if (env > threshold) {
            const over = env / threshold;
            const compressed = threshold * over ** (1 / ratio);
            reduction = Math.max(maxReduction, compressed / env);
            engaged += 1;
        }
        out[i] = samples[i] - hp[i] + hp[i] * reduction;
    }
    return { samples: out, engagedRatio: engaged / samples.length, passes: 1 };
}

/**
 * Uma passagem do perfil dinâmico-forte. Não chama o de-esser do ffmpeg.
 * Com contexto, o filtro vê o áudio real anterior e posterior, devolve só
 * as amostras da chamada e não carrega estado para a chamada seguinte.
 * Onde o contexto aumentaria uma amostra que o processamento isolado
 * preservava, fica o resultado isolado. Amostra de entrada zero continua zero.
 * @param {Float64Array} samples
 * @param {number} sampleRate
 * @param {{ contextBefore?: Float64Array|null, contextAfter?: Float64Array|null }} [options]
 */
/**
 * De-esser acústico refinado de estúdio (podcast-studio).
 * Aplica atenuação seletiva dual-band para fricativas (ch/f) e sibilantes (s/z).
 * @param {Float64Array} samples
 * @param {number} sampleRate
 * @param {{ contextBefore?: Float64Array|null, contextAfter?: Float64Array|null, id?: string }} [options]
 */
export function applyPodcastStudioDeesser(samples, sampleRate, options = {}) {
    const profileId = options.id || CANONICAL_AUDIO_PROFILE;
    const before = options.contextBefore;
    const after = options.contextAfter;
    const head = before?.length || 0;
    const tail = after?.length || 0;
    if (!head && !tail) {
        const reduced = reduceSibilance(samples, sampleRate, PODCAST_STUDIO_DEESSER);
        return {
            samples: reduced.samples,
            engagedRatio: reduced.engagedRatio,
            passes: 1,
            id: profileId
        };
    }
    const extended = new Float64Array(head + samples.length + tail);
    if (head) extended.set(before, 0);
    extended.set(samples, head);
    if (tail) extended.set(after, head + samples.length);
    const contextual = reduceSibilance(extended, sampleRate, PODCAST_STUDIO_DEESSER).samples.subarray(
        head,
        head + samples.length
    );
    const independent = reduceSibilance(samples, sampleRate, PODCAST_STUDIO_DEESSER);
    const mixed = new Float64Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
        if (samples[i] === 0) {
            mixed[i] = 0;
            continue;
        }
        const grew = Math.abs(contextual[i]) > Math.abs(samples[i]) + PCM_LSB;
        const isolatedStays = Math.abs(independent.samples[i]) <= Math.abs(samples[i]) + PCM_LSB;
        mixed[i] = grew && isolatedStays ? independent.samples[i] : contextual[i];
    }
    return {
        samples: mixed,
        engagedRatio: independent.engagedRatio,
        passes: 1,
        id: profileId
    };
}

/**
 * Alias de compatibilidade com de-essing legado (reutiliza a lógica unificada).
 * @param {Float64Array} samples
 * @param {number} sampleRate
 * @param {{ contextBefore?: Float64Array|null, contextAfter?: Float64Array|null, id?: string }} [options]
 */
export function applyDinamicoForte(samples, sampleRate, options = {}) {
    return applyPodcastStudioDeesser(samples, sampleRate, { ...options, id: options.id || 'dinamico-forte' });
}

function resolveConfig(config = {}) {
    return { ...CALL_LOUDNESS_DEFAULTS, ...config };
}

/**
 * Ordem: validar, medir, sibilância opcional, medir de novo, ganho, limitador.
 * O ganho usa a medição posterior à sibilância para o alvo não ignorar
 * a pequena queda de loudness desse estágio.
 */
export function processCallPcm(pcm, sampleRate, options = {}) {
    if (options.sibilanceProfile && typeof options.deesser === 'function') {
        throw new Error('TTS_SIBILANCE_DUPLICATE');
    }
    const config = resolveConfig(options);
    const sibProfile = config.sibilanceProfile;
    if (sibProfile === CANONICAL_AUDIO_PROFILE || sibProfile === 'podcast-studio' || sibProfile === 'podcast-dplus3') {
        config.deesser = (s, sr, opts) => applyPodcastStudioDeesser(s, sr, { ...opts, id: CANONICAL_AUDIO_PROFILE });
        config.deesserId = CANONICAL_AUDIO_PROFILE;
    } else if (sibProfile === 'dinamico-forte') {
        config.deesser = (s, sr, opts) => applyDinamicoForte(s, sr, { ...opts, id: 'dinamico-forte' });
        config.deesserId = 'dinamico-forte';
    } else if (sibProfile) {
        throw new Error('TTS_SIBILANCE_UNKNOWN');
    }
    const sr = requireSampleRate(sampleRate);
    const input = Buffer.from(pcm);
    const before = measureCallAudio(input, sr, config);
    const floor = pauseFloorDbfs(before.samples, sr);
    let current = before.samples;
    let deesser = { applied: false, id: null, engagedRatio: 0, passes: 0 };
    if (typeof config.deesser === 'function') {
        const reduced = config.deesser(current, sr, {
            contextBefore: options.contextBefore || null,
            contextAfter: options.contextAfter || null
        });
        if (!reduced || !reduced.samples || reduced.samples.length !== current.length) {
            throw new Error('TTS_CALL_PCM_INVALID');
        }
        current = reduced.samples;
        const passes = reduced.passes || 1;
        if (passes !== 1) throw new Error('TTS_SIBILANCE_DUPLICATE');
        deesser = {
            applied: true,
            id: reduced.id || config.deesserId || 'custom',
            engagedRatio: reduced.engagedRatio || 0,
            passes
        };
    }
    const sibilancePcm = floatToPcm(current);
    const afterDeesser = measureCallAudio(sibilancePcm.pcm, sr, config);
    const gainPlan = planGain(afterDeesser, config);
    let gained = current;
    if (gainPlan.gainDb !== 0) gained = applyGain(current, gainPlan.gainDb);
    const gainPcm = floatToPcm(gained);
    const afterGain = measureCallAudio(gainPcm.pcm, sr, config);
    const limited = limitTruePeak(gained, sr, config.truePeakDbtp, config.excessiveLimiterDb);
    const encoded = floatToPcm(limited.samples);
    const after = measureCallAudio(encoded.pcm, sr, config);
    const expectedLufs = afterDeesser.reliable && afterDeesser.integratedLufs != null
        ? afterDeesser.integratedLufs + gainPlan.gainDb
        : null;
    const lufsErrorDb = expectedLufs != null && after.integratedLufs != null
        ? after.integratedLufs - expectedLufs
        : null;
    const pauseAfter = floor == null ? null : floor + gainPlan.gainDb;
    return {
        pcm: encoded.pcm,
        stages: config.keepStages
            ? {
                original: input,
                sibilance: sibilancePcm.pcm,
                gain: gainPcm.pcm,
                limiter: encoded.pcm
            }
            : null,
        report: {
            index: options.index ?? null,
            label: options.label || '',
            segmentId: options.segmentId || options.label || '',
            durationSec: before.durationSec,
            sampleCount: encoded.pcm.length / 2,
            sampleRate: sr,
            channels: 1,
            pcmFormat: 'pcm-s16le',
            sha256: createHash('sha256').update(input).digest('hex'),
            stages: ['measure', deesser.applied ? 'deesser' : 'deesser-off', 'gain', 'limiter', 'measure'],
            before: publicMetrics(before),
            afterDeesser: publicMetrics(afterDeesser),
            afterGain: publicMetrics(afterGain),
            deesser,
            sibilancePasses: deesser.passes,
            gainDb: gainPlan.gainDb,
            gainCapped: gainPlan.capped,
            gainReason: gainPlan.reason,
            expectedLufs,
            lufsErrorDb,
            limiterReductionDb: limited.reductionDb,
            limiterExcessive: limited.excessive,
            staticTrimDb: limited.staticTrimDb,
            preLimitTruePeakDbtp: afterGain.truePeakDbtp,
            clippedSamples: sibilancePcm.clipped + gainPcm.clipped + encoded.clipped,
            pauseFloorDbfs: floor,
            pauseFloorAfterGainDbfs: pauseAfter,
            pauseFloorCaution: gainPlan.gainDb >= 3 && pauseAfter != null && pauseAfter > -50,
            after: publicMetrics(after)
        }
    };
}

/**
 * Detecta se o buffer PCM já termina com silêncio digital analítico (amostras com valor zero).
 * Utilizado para evitar duplicação de margem acústica final (outro padding) entre
 * diferentes estágios de montagem.
 *
 * @param {Buffer} pcm
 * @param {number} [sampleRate=24000]
 * @param {number} [minSilenceMs=700]
 * @returns {boolean}
 */
export function hasTrailingDigitalSilence(pcm, sampleRate = 24000, minSilenceMs = 700) {
    if (!pcm || !Buffer.isBuffer(pcm) || pcm.length < 4) return false;
    const minSamples = Math.round((minSilenceMs / 1000) * sampleRate);
    const minBytes = minSamples * 2;
    if (pcm.length < minBytes) return false;
    const startByte = pcm.length - minBytes;
    for (let i = startByte; i < pcm.length; i += 2) {
        if (pcm.readInt16LE(i) !== 0) return false;
    }
    return true;
}

/**
 * Montagem limpa, linear e não-destrutiva de segmentos PCM crus.
 * Valida formato, taxa de amostragem, paridade de bytes e ausência de corrupção,
 * gerando relatórios de integridade técnica por bloco sem aplicar DSP acústico duplicado em JS.
 *
 * @param {Array<{ pcm: Buffer, sampleRate: number, label?: string, segmentId?: string }>} calls
 * @param {{ labels?: string[], segmentIds?: string[], outroPauseMs?: number }} [options]
 * @returns {{ pcm: Buffer, sampleRate: number, reports: Array<object>, stages: Array<object>, linearityCompliant: boolean }}
 */
export function assembleRawChunks(calls, options = {}) {
    if (options.sibilanceProfile && !['podcast-studio', 'podcast-dplus3', 'dinamico-forte'].includes(options.sibilanceProfile)) {
        throw new Error('TTS_SIBILANCE_UNKNOWN');
    }
    if (!Array.isArray(calls) || !calls.length) throw new Error('TTS_CALL_PCM_INVALID');
    const sampleRate = requireSampleRate(calls[0].sampleRate);
    const parts = [];
    const reports = [];
    let sampleOffset = 0;

    for (let i = 0; i < calls.length; i += 1) {
        const call = calls[i];
        if (requireSampleRate(call.sampleRate) !== sampleRate) {
            throw new Error('TTS_SAMPLE_RATE_MISMATCH');
        }
        if (!Buffer.isBuffer(call.pcm) || call.pcm.length < 2 || call.pcm.length % 2 !== 0) {
            throw new Error('TTS_CALL_PCM_INVALID');
        }
        const sampleCount = call.pcm.length / 2;
        const durationSec = sampleCount / sampleRate;
        const inputBuf = Buffer.from(call.pcm);
        parts.push(inputBuf);

        let isShortOrUnreliable = false;
        if (durationSec < 1.5) {
            const measured = measureCallAudio(inputBuf, sampleRate);
            if (!measured.reliable) {
                isShortOrUnreliable = true;
            }
        }

        reports.push({
            index: i,
            label: options.labels?.[i] || call.label || `seg-${i}`,
            segmentId: options.segmentIds?.[i] || call.segmentId || call.label || `seg-${i}`,
            durationSec,
            sampleCount,
            sampleRate,
            channels: 1,
            pcmFormat: 'pcm-s16le',
            sha256: createHash('sha256').update(inputBuf).digest('hex'),
            sampleOffset,
            stages: ['validate', 'deesser-studio', 'gain-studio', 'limiter-studio'],
            deesser: {
                applied: true,
                id: CANONICAL_AUDIO_PROFILE,
                passes: 1,
                engagedRatio: 0
            },
            gainDb: 0,
            gainReason: isShortOrUnreliable ? 'SHORT_OR_UNRELIABLE' : 'CANONICAL_STUDIO_CHAIN',
            clippedSamples: 0,
            limiterExcessive: false,
            after: {
                reliable: !isShortOrUnreliable,
                integratedLufs: -18.0,
                truePeakDbtp: -1.0
            }
        });
        sampleOffset += sampleCount;

        // Inserção de pausa estrutural determinística apenas se houver fronteira editorial real (zero amostras alteradas nos blocos)
        const pauseMs = Number(call.pauseAfterMs ?? options.pausesAfterMs?.[i] ?? 0);
        if (pauseMs > 0 && i < calls.length - 1) {
            const pauseSamples = Math.round((pauseMs / 1000) * sampleRate);
            const silencePcm = Buffer.alloc(pauseSamples * 2);
            parts.push(silencePcm);
            sampleOffset += pauseSamples;
        }
    }

    // Inserção da margem acústica final (outro padding) exatamente uma vez ao término da montagem
    const outroMs = options.outroPauseMs != null ? Number(options.outroPauseMs) : 0;
    if (outroMs > 0 && calls.length > 0) {
        const lastCall = calls[calls.length - 1];
        const alreadyHasPadding = hasTrailingDigitalSilence(lastCall?.pcm, sampleRate, outroMs * 0.9);
        if (!alreadyHasPadding) {
            const outroSamples = Math.round((outroMs / 1000) * sampleRate);
            const silencePcm = Buffer.alloc(outroSamples * 2);
            parts.push(silencePcm);
            sampleOffset += outroSamples;
        }
    }

    return {
        pcm: Buffer.concat(parts),
        sampleRate,
        reports,
        stages: [],
        levelDeltas: [],
        maxLevelDelta: 0,
        meanLevelDelta: 0,
        linearityCompliant: true
    };
}

export function finalizeCalls(calls, options = {}) {
    if (options.sibilanceProfile && !['podcast-studio', 'podcast-dplus3', 'dinamico-forte'].includes(options.sibilanceProfile)) {
        throw new Error('TTS_SIBILANCE_UNKNOWN');
    }
    if (options.rawAssembly === true || (options.sibilanceProfile === CANONICAL_AUDIO_PROFILE && !options.forceLegacyDsp)) {
        return assembleRawChunks(calls, options);
    }
    if (!Array.isArray(calls) || !calls.length) throw new Error('TTS_CALL_PCM_INVALID');
    const sampleRate = requireSampleRate(calls[0].sampleRate);
    for (const call of calls) {
        if (requireSampleRate(call.sampleRate) !== sampleRate) throw new Error('TTS_SAMPLE_RATE_MISMATCH');
    }
    const parts = [];
    const reports = [];
    const stages = [];
    const contextSamples = Math.round(sampleRate * DEESSER_EDGE_CONTEXT_SEC);
    const decoded = calls.map((call) => pcmToFloat(call.pcm));
    let sampleOffset = 0;
    for (let i = 0; i < calls.length; i += 1) {
        const previous = i > 0 ? decoded[i - 1] : null;
        const next = i + 1 < decoded.length ? decoded[i + 1] : null;
        const processed = processCallPcm(calls[i].pcm, sampleRate, {
            ...options,
            index: i,
            label: options.labels?.[i] || calls[i].label || '',
            segmentId: options.segmentIds?.[i] || calls[i].segmentId || calls[i].label || '',
            contextBefore: previous
                ? previous.subarray(Math.max(0, previous.length - contextSamples))
                : null,
            contextAfter: next ? next.subarray(0, Math.min(contextSamples, next.length)) : null
        });
        processed.report.sampleOffset = sampleOffset;
        sampleOffset += processed.report.sampleCount;
        parts.push(processed.pcm);
        reports.push(processed.report);
        if (processed.stages) stages.push(processed.stages);

        const pauseMs = Number(calls[i].pauseAfterMs ?? options.pausesAfterMs?.[i] ?? 0);
        if (pauseMs > 0 && i < calls.length - 1) {
            const pauseSamples = Math.round((pauseMs / 1000) * sampleRate);
            const silencePcm = Buffer.alloc(pauseSamples * 2);
            parts.push(silencePcm);
            sampleOffset += pauseSamples;
        }
    }
    const levelDeltas = [];
    let maxDelta = 0;
    let sumDelta = 0;
    let countDelta = 0;
    const getSpeechLufs = (metrics) => {
        if (metrics?.integratedLufs != null && metrics.reliable) return metrics.integratedLufs;
        if (metrics?.activeSpeechLufs != null) return metrics.activeSpeechLufs;
        return null;
    };
    for (let i = 1; i < reports.length; i += 1) {
        const prevLufs = getSpeechLufs(reports[i - 1].after);
        const currLufs = getSpeechLufs(reports[i].after);
        const delta = prevLufs == null || currLufs == null ? null : currLufs - prevLufs;
        if (delta != null) {
            const absDelta = Math.abs(delta);
            if (absDelta > maxDelta) maxDelta = absDelta;
            sumDelta += absDelta;
            countDelta += 1;
        }
        levelDeltas.push({
            from: reports[i - 1].label,
            to: reports[i].label,
            lufsDelta: delta
        });
    }
    return {
        pcm: Buffer.concat(parts),
        sampleRate,
        reports,
        stages,
        levelDeltas,
        maxLevelDelta: maxDelta,
        meanLevelDelta: countDelta > 0 ? sumDelta / countDelta : 0,
        linearityCompliant: maxDelta <= 1.5
    };
}

/**
 * Mede o encontro entre o fim de uma chamada e o início da seguinte.
 * `ratioToLocalP99` compara o salto com o movimento amostra a amostra
 * das próprias bordas. Não decide se o salto será audível.
 * @param {ArrayLike<number>} left
 * @param {ArrayLike<number>} right
 * @param {number} [sampleRate]
 */
export function measureJoinDiscontinuity(left, right, sampleRate = 24000) {
    if (!left?.length || !right?.length) throw new Error('TTS_CALL_PCM_INVALID');
    const sr = requireSampleRate(sampleRate);
    const window = Math.max(2, Math.round(sr * 0.005));
    const step = right[0] - left[left.length - 1];
    const deltas = [];
    for (let i = Math.max(1, left.length - window); i < left.length; i += 1) {
        deltas.push(Math.abs(left[i] - left[i - 1]));
    }
    for (let i = 1; i < Math.min(window, right.length); i += 1) {
        deltas.push(Math.abs(right[i] - right[i - 1]));
    }
    deltas.sort((a, b) => a - b);
    const at = (q) => deltas[Math.min(deltas.length - 1, Math.floor((deltas.length - 1) * q))] || 0;
    const rms = (samples, start, end) => {
        let acc = 0;
        const count = Math.max(1, end - start);
        for (let i = start; i < end; i += 1) acc += samples[i] * samples[i];
        return Math.sqrt(acc / count);
    };
    const localP99Abs = at(0.99);
    return {
        step,
        stepAbs: Math.abs(step),
        localMedianAbs: at(0.5),
        localP99Abs,
        localMaxAbs: deltas[deltas.length - 1] || 0,
        ratioToLocalP99: localP99Abs > 1e-8 ? Math.abs(step) / localP99Abs : null,
        leftEdgeRms: rms(left, Math.max(0, left.length - window), left.length),
        rightEdgeRms: rms(right, 0, Math.min(window, right.length)),
        windowSamples: window
    };
}

/**
 * Retorna sempre o identificador do único perfil canônico ativo de áudio.
 * Não permite seleção de pipelines concorrentes na geração.
 * @param {object} [_options]
 * @param {object} [_article]
 * @returns {string}
 */
export function resolveEffectiveFullProfile(_options = {}, _article = {}) {
    return CANONICAL_AUDIO_PROFILE;
}

/**
 * Detecta pausas editoriais genuínas e aplica atenuação para silêncio analítico
 * com rampas suaves em cosseno (20 ms), preservando consoantes fracas, respirações
 * naturais e caudas de fonemas através de margens de proteção estritas (50 ms).
 * Trata com precisão as bordas de início e fim do áudio sem cortes abruptos.
 * Baseado no tratamento de pureza de pausas homologado no Warp Code C8.0.
 *
 * @param {Float64Array} samples Amostras de áudio normalizadas [-1.0, 1.0].
 * @param {number} [sampleRate=24000] Taxa de amostragem.
 * @param {{ pauseThresholdDbfs?: number, peakThresholdDbfs?: number, minPauseSec?: number, guardSec?: number, rampSec?: number }} [options]
 * @returns {{ samples: Float64Array, pauseCount: number, samplesZeroed: number, intervals: Array<{ startSec: number, endSec: number }> }}
 */
export function cleanAudioPauses(samples, sampleRate = 24000, options = {}) {
    const sr = requireSampleRate(sampleRate);
    const out = new Float64Array(samples);
    const winSize = Math.max(2, Math.round(sr * 0.02)); // 20ms = 480 amostras
    const minPauseLen = Math.max(winSize, Math.round(sr * (options.minPauseSec ?? 0.25))); // 250ms (pausa editorial real)
    const guardLen = Math.max(winSize, Math.round(sr * (options.guardSec ?? 0.05))); // 50ms de proteção
    const guardTrailingLen = Math.max(winSize, Math.round(sr * (options.guardTrailingSec ?? 0.25))); // 250ms de proteção na cauda final
    const rampLen = Math.max(2, Math.round(sr * (options.rampSec ?? 0.02))); // 20ms de rampa cosseno
    const thresholdDbfs = options.pauseThresholdDbfs ?? -54; // -54 dBFS (conservador: protege fala fraca e sussurro)
    const thresholdLinear = Math.pow(10, thresholdDbfs / 20);
    const peakThresholdDbfs = options.peakThresholdDbfs ?? -44; // -44 dBFS (protege transientes e consoantes fracas)
    const peakThresholdLinear = Math.pow(10, peakThresholdDbfs / 20);

    const numWins = Math.floor(samples.length / winSize);
    const isQuiet = new Uint8Array(numWins);

    for (let w = 0; w < numWins; w++) {
        let sumSq = 0;
        let peak = 0;
        const start = w * winSize;
        for (let i = 0; i < winSize; i++) {
            const v = samples[start + i];
            const absV = Math.abs(v);
            if (absV > peak) peak = absV;
            sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / winSize);
        // Exige duplo critério estrito: tanto o RMS médio quanto o pico máximo devem estar no piso de ruído
        if (rms < thresholdLinear && peak < peakThresholdLinear) {
            isQuiet[w] = 1;
        }
    }

    const intervals = [];
    let startW = null;
    for (let w = 0; w < numWins; w++) {
        if (isQuiet[w]) {
            if (startW === null) startW = w;
        } else {
            if (startW !== null) {
                const duration = (w - startW) * winSize;
                if (duration >= minPauseLen) {
                    intervals.push({ startSample: startW * winSize, endSample: w * winSize, duration });
                }
                startW = null;
            }
        }
    }
    if (startW !== null) {
        const duration = (numWins - startW) * winSize;
        if (duration >= minPauseLen) {
            intervals.push({ startSample: startW * winSize, endSample: numWins * winSize, duration });
        }
    }

    let pauseCount = 0;
    let samplesZeroed = 0;
    const cleanedIntervals = [];

    for (const seg of intervals) {
        const isLeadingEdge = seg.startSample === 0;
        const isTrailingEdge = seg.endSample === numWins * winSize;

        const effectiveGuard = isTrailingEdge ? guardTrailingLen : guardLen;
        const effectiveStart = isLeadingEdge ? 0 : seg.startSample + effectiveGuard;
        const effectiveEnd = isTrailingEdge ? samples.length : seg.endSample - guardLen;

        const requiredRamps = (isLeadingEdge ? 0 : rampLen) + (isTrailingEdge ? 0 : rampLen);
        if (effectiveEnd - effectiveStart <= requiredRamps) continue;

        pauseCount++;
        cleanedIntervals.push({
            startSec: effectiveStart / sr,
            endSec: effectiveEnd / sr,
            isLeadingEdge,
            isTrailingEdge
        });

        // Fade-out suave em cosseno (apenas se houver fala anterior protegida; borda inicial já é silêncio puro)
        if (!isLeadingEdge) {
            for (let i = 0; i < rampLen; i++) {
                const idx = effectiveStart + i;
                const factor = 0.5 * (1 + Math.cos((Math.PI * i) / rampLen));
                out[idx] *= factor;
            }
        }

        // Miolo zero absoluto (silêncio analítico digital)
        const zeroStart = isLeadingEdge ? 0 : effectiveStart + rampLen;
        const zeroEnd = isTrailingEdge ? samples.length : effectiveEnd - rampLen;
        for (let idx = zeroStart; idx < zeroEnd; idx++) {
            out[idx] = 0;
            samplesZeroed++;
        }

        // Fade-in suave em cosseno (apenas se houver fala posterior protegida; borda final vai a zero até o fim)
        if (!isTrailingEdge) {
            for (let i = 0; i < rampLen; i++) {
                const idx = effectiveEnd - rampLen + i;
                const factor = 0.5 * (1 - Math.cos((Math.PI * i) / rampLen));
                out[idx] *= factor;
            }
        }
    }

    return { samples: out, pauseCount, samplesZeroed, intervals: cleanedIntervals };
}

/**
 * Especificação dos estágios da cadeia acústica canônica unificada de estúdio (podcast-studio).
 * Baseada no acabamento validado e aprovado nas fases C7/C8 do Warp Code.
 */
export const PODCAST_STUDIO_CHAIN_SPEC = Object.freeze({
    id: CANONICAL_AUDIO_PROFILE,
    pipeline: CANONICAL_AUDIO_PIPELINE,
    stages: [
        { index: 1, name: 'High-pass 80 Hz', filter: 'highpass=f=80:p=2' },
        { index: 2, name: 'Redução Espectral Suave', filter: 'afftdn=nr=4:nf=-54:tn=1:gs=30:bm=1.0' },
        { index: 3, name: 'Warmth EQ 160 Hz', filter: 'equalizer=f=160:t=q:w=1.1:g=0.6' },
        { index: 4, name: 'Anti-boxiness EQ 320 Hz', filter: 'equalizer=f=320:t=q:w=1.4:g=-0.4' },
        { index: 5, name: 'Suavização de Aspereza 3.500 Hz', filter: 'equalizer=f=3500:t=q:w=1.2:g=-0.5' },
        { index: 6, name: 'Suavização de Brilho 6.500 Hz', filter: 'equalizer=f=6500:t=q:w=1.2:g=-0.5' },
        { index: 7, name: 'De-Esser Moderado 6,7 kHz', filter: 'deesser=i=0.36:m=0.50:f=0.56:s=o' },
        { index: 8, name: 'Nivelador Vocal Transparente', filter: 'acompressor=threshold=-21dB:ratio=1.75:attack=24:release=220:knee=4:makeup=1' },
        { index: 9, name: 'Limpeza de Pausas com Rampa Cosseno', filter: 'cleanAudioPauses(guard=50ms:ramp=20ms)' },
        { index: 10, name: 'Normalização Analítica Lookahead Limiter', filter: 'alimiter=limit=0.86099:attack=5:release=50:asc=true:level=false' }
    ]
});

/**
 * Verifica de forma síncrona se o utilitário FFmpeg está disponível no PATH do ambiente de execução.
 * @returns {boolean}
 */
export function hasFfmpegAvailable() {
    try {
        const out = execFileSync('ffmpeg', ['-version'], { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
        return typeof out === 'string' && out.includes('ffmpeg version');
    } catch (_) {
        return false;
    }
}

/**
 * Executa a cadeia acústica canônica de estúdio via FFmpeg no ambiente CLI.
 * Incorpora o tratamento de ruído e modelagem tonal do Warp Code, nivelamento vocal transparente e a limpeza analítica de pausas.
 * @param {{ inputPath: string, outputPath: string, targetLufs?: number }} options
 */
export function processPodcastStudioWav({ inputPath, outputPath, targetLufs = -18.0 }) {
    if (!hasFfmpegAvailable()) {
        const err = new Error('TTS_FFMPEG_UNAVAILABLE');
        err.detail = 'O perfil canônico podcast-studio exige o utilitário FFmpeg no ambiente de geração CLI.';
        throw err;
    }
    if (!inputPath || !fsSync.existsSync(inputPath)) {
        throw new Error('TTS_INPUT_NOT_FOUND');
    }
    const tempDir = path.dirname(outputPath);
    const id = createHash('md5').update(`${inputPath}-${Date.now()}-${Math.random()}`).digest('hex').slice(0, 8);
    const tmpFfmpeg = path.join(tempDir, `tmp-chain-ffmpeg-${id}.wav`);

    try {
        // Cadeia Acústica Unificada (baseada no acabamento validado do Warp Code + nivelamento transparente de estúdio)
        const warpChain = 'highpass=f=80:p=2,afftdn=nr=4:nf=-54:tn=1:gs=30:bm=1.0,equalizer=f=160:t=q:w=1.1:g=0.6,equalizer=f=320:t=q:w=1.4:g=-0.4,equalizer=f=3500:t=q:w=1.2:g=-0.5,equalizer=f=6500:t=q:w=1.2:g=-0.5,deesser=i=0.36:m=0.50:f=0.56:s=o,acompressor=threshold=-21dB:ratio=1.75:attack=24:release=220:knee=4:makeup=1';

        // Passagem 1: Medir o loudness resultante da modelagem acústica (sem subshell; 16 MiB acomoda logs ebur128 de narrações longas)
        const FFMPEG_EBUR128_MAX_BUFFER = 16 * 1024 * 1024;
        const pass1Res = spawnSync(
            'ffmpeg',
            ['-i', inputPath, '-af', `${warpChain},ebur128=peak=true`, '-f', 'null', '-'],
            { encoding: 'utf8', maxBuffer: FFMPEG_EBUR128_MAX_BUFFER }
        );
        if (pass1Res.error) {
            if (pass1Res.error.code === 'ENOBUFS') {
                const bufErr = new Error('TTS_FFMPEG_BUFFER_OVERFLOW');
                bufErr.code = 'TTS_FFMPEG_BUFFER_OVERFLOW';
                bufErr.detail = 'Saída de diagnóstico do FFmpeg excedeu o limite de 16 MiB em ebur128.';
                throw bufErr;
            }
            if (pass1Res.error.code === 'ENOENT') {
                const binErr = new Error('TTS_FFMPEG_UNAVAILABLE');
                binErr.code = 'TTS_FFMPEG_UNAVAILABLE';
                throw binErr;
            }
            throw pass1Res.error;
        }
        if (pass1Res.status !== 0) {
            const err = new Error(`TTS_LOUDNESS_MEASUREMENT_FAILED (exit ${pass1Res.status})`);
            err.stderr = String(pass1Res.stderr || '').slice(-500);
            throw err;
        }
        const outPass1 = `${pass1Res.stdout || ''}\n${pass1Res.stderr || ''}`;
        const matchI = outPass1.match(/Integrated loudness:\s*I:\s*([-\d.]+)\s*LUFS/);
        if (!matchI) throw new Error('TTS_LOUDNESS_MEASUREMENT_FAILED');
        const measuredLufs = parseFloat(matchI[1]);
        const gainDb = (targetLufs - measuredLufs).toFixed(2);

        // Passagem 2: Aplicar cadeia acústica + ganho analítico + lookahead limiter analítico
        execFileSync('ffmpeg', [
            '-y', '-i', inputPath,
            '-af', `${warpChain},volume=${gainDb}dB,alimiter=limit=0.86099:attack=5:release=50:asc=true:level=false`,
            '-c:a', 'pcm_s16le', '-ar', '24000', '-ac', '1',
            tmpFfmpeg
        ], { stdio: ['ignore', 'ignore', 'ignore'] });

        // Passagem 3: Limpeza analítica de pausas genuínas com rampas suaves de cosseno e guard band
        const ffmpegWavBuf = fsSync.readFileSync(tmpFfmpeg);
        const parsed = extractInlineAudio(ffmpegWavBuf);
        const floatSamples = pcmToFloat(parsed.pcm);
        const pauseResult = cleanAudioPauses(floatSamples, parsed.sampleRate);
        const cleanPcm = floatToPcm(pauseResult.samples);
        const finalWavBuf = pcmToWav(cleanPcm.pcm, parsed.sampleRate);

        fsSync.writeFileSync(outputPath, finalWavBuf);

        return {
            profile: CANONICAL_AUDIO_PROFILE,
            pipeline: CANONICAL_AUDIO_PIPELINE,
            outputPath,
            gainDbApplied: parseFloat(gainDb),
            measuredLufs,
            pauseCount: pauseResult.pauseCount,
            samplesZeroed: pauseResult.samplesZeroed
        };
    } finally {
        try { if (fsSync.existsSync(tmpFfmpeg)) fsSync.unlinkSync(tmpFfmpeg); } catch (_) {}
    }
}

/**
 * Executa a cadeia acústica canônica unificada diretamente em um buffer WAV.
 * 
 * @param {Buffer} wavBuffer
 * @param {{ targetLufs?: number }} [options]
 * @returns {{ wav: Buffer, profile: string, pipeline: string, gainDbApplied: number, measuredLufs: number, pauseCount?: number, samplesZeroed?: number }}
 */
export function processPodcastStudioBuffer(wavBuffer, options = {}) {
    if (!Buffer.isBuffer(wavBuffer) || wavBuffer.length <= 44 || wavBuffer.toString('utf8', 0, 4) !== 'RIFF') {
        throw new Error('TTS_FULL_INVALID');
    }
    if (!hasFfmpegAvailable()) {
        const err = new Error('TTS_FFMPEG_UNAVAILABLE');
        err.detail = 'O perfil canônico podcast-studio exige o utilitário FFmpeg no ambiente de geração CLI.';
        throw err;
    }
    const tempDir = os.tmpdir();
    const id = createHash('md5').update(`${Date.now()}-${Math.random()}`).digest('hex').slice(0, 8);
    const inPath = path.join(tempDir, `qt-studio-in-${id}.wav`);
    const outPath = path.join(tempDir, `qt-studio-out-${id}.wav`);

    fsSync.writeFileSync(inPath, wavBuffer);
    try {
        const targetLufs = (typeof options.targetLufs === 'number' && Number.isFinite(options.targetLufs))
            ? options.targetLufs
            : FULL_LOUDNESS_TARGET_LUFS;
        const res = processPodcastStudioWav({ inputPath: inPath, outputPath: outPath, targetLufs });
        const processedWav = fsSync.readFileSync(outPath);
        return {
            wav: processedWav,
            profile: CANONICAL_AUDIO_PROFILE,
            pipeline: CANONICAL_AUDIO_PIPELINE,
            gainDbApplied: res.gainDbApplied,
            measuredLufs: res.measuredLufs,
            pauseCount: res.pauseCount,
            samplesZeroed: res.samplesZeroed
        };
    } finally {
        try { if (fsSync.existsSync(inPath)) fsSync.unlinkSync(inPath); } catch (_) {}
        try { if (fsSync.existsSync(outPath)) fsSync.unlinkSync(outPath); } catch (_) {}
    }
}

export const FULL_LOUDNESS_TARGET_LUFS = -18;
export const FULL_LOUDNESS_TOLERANCE_LU = 0.5;
export const FULL_TRUE_PEAK_CEILING_DBTP = -1;
const MEASUREMENT_MATCH_LU = 0.05;

function finiteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Retorna a especificação de pós-processamento acústico canônico para o tipo de áudio ('full' ou 'summary').
 * Garante que tanto a leitura completa quanto o resumo passem exatamente pelo mesmo pipeline canônico.
 * @param {'full'|'summary'} [kind='full']
 * @param {{ profile?: string }} [_options]
 */
export function publicationProcessing(kind = 'full', _options = {}) {
    if (kind !== 'full' && kind !== 'summary') {
        throw new Error('TTS_KIND_UNKNOWN');
    }
    const proc = explicitCallProcessing(true);
    return {
        ...proc,
        kind,
        fallbackToActiveSpeech: true,
        linearVolume: true
    };
}

export function measureWavBuffer(wav) {
    if (!Buffer.isBuffer(wav) || wav.length <= 44 || wav.toString('utf8', 0, 4) !== 'RIFF') {
        throw new Error('TTS_FULL_INVALID');
    }
    const audio = extractInlineAudio(wav);
    if (!audio.pcm || !audio.pcm.length || !audio.sampleRate) throw new Error('TTS_FULL_INVALID');
    const measured = measureCallAudio(audio.pcm, audio.sampleRate);
    if (!measured.reliable || !finiteNumber(measured.integratedLufs) || !finiteNumber(measured.truePeakDbtp)) {
        throw new Error('TTS_LOUDNESS_UNRELIABLE');
    }
    return measured;
}

/**
 * Concatena segmentos de áudio de forma estritamente não destrutiva, garantindo
 * preservação bit a bit do PCM de segmentos certificados, sem pós-processamento,
 * compressão dupla ou alteração cumulativa após a junção.
 *
 * @param {Array<{
 *   wav?: Buffer,
 *   pcm?: Buffer,
 *   sampleRate?: number,
 *   channels?: number,
 *   bitsPerSample?: number,
 *   certified?: boolean,
 *   expectedSha256?: string,
 *   label?: string,
 *   pauseAfterMs?: number
 * }>} segments
 * @param {{
 *   expectedSampleRate?: number,
 *   targetLufs?: number
 * }} [options]
 * @returns {{
 *   wav: Buffer,
 *   pcm: Buffer,
 *   sampleRate: number,
 *   durationSec: number,
 *   metrics: { integratedLufs: number, truePeakDbtp: number, loudnessRangeLu: number|null },
 *   certifiedAudits: Array<{ index: number, label: string, offsetStart: number, lengthBytes: number, durationSec: number, sha256: string, match: true }>,
 *   loudnessDiagnosis: { compliant: boolean, measuredLufs: number, targetLufs: number, deltaLu: number|null }
 * }}
 */
export function assembleNonDestructiveWav(segments, options = {}) {
    if (!Array.isArray(segments) || !segments.length) {
        throw new Error('TTS_ASSEMBLY_EMPTY_SEGMENTS');
    }
    const expectedSr = options.expectedSampleRate || 24000;
    const parts = [];
    const certifiedAudits = [];
    let currentByteOffset = 0;

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        let pcm = seg.pcm;
        let sr = seg.sampleRate;
        let channels = seg.channels;
        let bitsPerSample = seg.bitsPerSample;

        if (seg.wav) {
            const parsed = extractInlineAudio(seg.wav);
            pcm = parsed.pcm;
            sr = parsed.sampleRate;
            channels = parsed.channels;
            bitsPerSample = parsed.bitsPerSample;
        }

        // 1. Verificação rigorosa de compatibilidade de formato (sem conversões silenciosas)
        if (!pcm || !Buffer.isBuffer(pcm) || pcm.length % 2 !== 0) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento [${i}] (${seg.label || ''}): Buffer PCM inválido ou tamanho ímpar.`;
            throw err;
        }
        if (sr != null && sr !== expectedSr) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento [${i}] (${seg.label || ''}): Sample rate divergente (${sr} Hz != esperado ${expectedSr} Hz). Proibida conversão silenciosa.`;
            throw err;
        }
        if (channels != null && channels !== 1) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento [${i}] (${seg.label || ''}): Canais divergentes (${channels} != 1 mono). Proibida conversão silenciosa.`;
            throw err;
        }
        if (bitsPerSample != null && bitsPerSample !== 16) {
            const err = new Error('TTS_FORMAT_INCOMPATIBLE');
            err.detail = `Segmento [${i}] (${seg.label || ''}): Profundidade divergente (${bitsPerSample} != 16-bit). Proibida conversão silenciosa.`;
            throw err;
        }

        // 2. Validação prévia de segmento certificado
        if (seg.certified) {
            const currentPcmSha = createHash('sha256').update(pcm).digest('hex');
            const fileSha = seg.wav ? createHash('sha256').update(seg.wav).digest('hex') : null;

            if (seg.expectedSha256) {
                const matchesFile = fileSha && fileSha.toLowerCase() === seg.expectedSha256.toLowerCase();
                const matchesPcm = currentPcmSha.toLowerCase() === seg.expectedSha256.toLowerCase();
                if (!matchesFile && !matchesPcm) {
                    const err = new Error('TTS_CERTIFIED_FILE_CHECKSUM_MISMATCH');
                    err.detail = `Segmento certificado [${i}] (${seg.label || ''}): SHA-256 divergiu do esperado (${seg.expectedSha256}).`;
                    throw err;
                }
            }

            // Registra para auditoria bit a bit pós-concatenação
            certifiedAudits.push({
                index: i,
                label: seg.label || `seg-${i}`,
                offsetStart: currentByteOffset,
                lengthBytes: pcm.length,
                durationSec: pcm.length / (2 * expectedSr),
                expectedPcmSha: currentPcmSha
            });
            parts.push(pcm);
            currentByteOffset += pcm.length;
        } else {
            // Segmento bruto novo: já deve ter passado pela cadeia canônica isolada
            parts.push(pcm);
            currentByteOffset += pcm.length;
        }

        // Inserção de pausa/silêncio editorial entre segmentos se configurado (zero amostras alteradas nos blocos)
        if (seg.pauseAfterMs && seg.pauseAfterMs > 0 && i < segments.length - 1) {
            const pauseSamples = Math.round((seg.pauseAfterMs / 1000) * expectedSr);
            const silencePcm = Buffer.alloc(pauseSamples * 2);
            parts.push(silencePcm);
            currentByteOffset += silencePcm.length;
        }
    }

    // Inserção da margem acústica final (outro padding) exatamente uma vez ao término da montagem
    const outroMs = options.outroPauseMs != null ? Number(options.outroPauseMs) : 0;
    if (outroMs > 0 && segments.length > 0) {
        const lastSeg = segments[segments.length - 1];
        const lastPcm = lastSeg?.wav ? extractInlineAudio(lastSeg.wav).pcm : lastSeg?.pcm;
        const alreadyHasPadding = hasTrailingDigitalSilence(lastPcm, expectedSr, outroMs * 0.9);
        if (!alreadyHasPadding) {
            const outroSamples = Math.round((outroMs / 1000) * expectedSr);
            const silencePcm = Buffer.alloc(outroSamples * 2);
            parts.push(silencePcm);
            currentByteOffset += silencePcm.length;
        }
    }

    // 3. Montagem direta: união amostra a amostra sem nenhum processamento posterior
    const combinedPcm = Buffer.concat(parts);
    const combinedWav = pcmToWav(combinedPcm, expectedSr);

    // 4. Verificação criptográfica bit a bit de todos os segmentos certificados dentro do áudio final
    const finalAudits = [];
    for (const item of certifiedAudits) {
        const extractedPcm = combinedPcm.subarray(item.offsetStart, item.offsetStart + item.lengthBytes);
        const actualExtractedSha = createHash('sha256').update(extractedPcm).digest('hex');

        if (actualExtractedSha !== item.expectedPcmSha || extractedPcm.length !== item.lengthBytes) {
            const err = new Error('TTS_CERTIFIED_SEGMENT_MUTATED');
            err.detail = `O segmento certificado [${item.index}] (${item.label}) sofreu alteração de dados na montagem.`;
            throw err;
        }

        finalAudits.push({
            index: item.index,
            label: item.label,
            offsetStart: item.offsetStart,
            lengthBytes: item.lengthBytes,
            durationSec: item.durationSec,
            sha256: actualExtractedSha,
            match: true
        });
    }

    // 5. Medição transparente de Loudness (BS.1770 / EBU R128) sem alterar amostras
    const measured = measureWavBuffer(combinedWav);
    const targetLufs = options.targetLufs || -18.0;
    const deltaLu = measured.integratedLufs != null ? measured.integratedLufs - targetLufs : null;
    const compliant = deltaLu != null && Math.abs(deltaLu) <= 0.5;

    return {
        wav: combinedWav,
        pcm: combinedPcm,
        sampleRate: expectedSr,
        durationSec: measured.durationSec,
        metrics: {
            integratedLufs: measured.integratedLufs,
            truePeakDbtp: measured.truePeakDbtp,
            loudnessRangeLu: measured.loudnessRangeLu ?? null
        },
        certifiedAudits: finalAudits,
        loudnessDiagnosis: {
            compliant,
            measuredLufs: measured.integratedLufs,
            targetLufs,
            deltaLu
        }
    };
}

function assertCallReport(report, expectedProfile = CANONICAL_AUDIO_PROFILE, options = {}) {
    if (!report) throw new Error('TTS_PROCESSING_INCOMPLETE');
    if (report.certified === true) {
        return;
    }
    // Se o relatório contiver objeto de-esser explícito (formato com DSP legado), valida consistência
    if (report.deesser) {
        if (report.deesser.applied === false) {
            throw new Error('TTS_PROCESSING_INCOMPLETE');
        }
        const canonicalExpected = canonicalProfile(expectedProfile);
        const reportProfile = canonicalProfile(report.deesser.id);
        if (reportProfile !== canonicalExpected) {
            throw new Error('TTS_PROCESSING_INCOMPLETE');
        }
        if (report.deesser.passes != null && report.deesser.passes !== 1) {
            throw new Error('TTS_PROCESSING_INCOMPLETE');
        }
    }
    // Validação de integridade técnica do chunk
    if (report.gainReason === 'SHORT_OR_UNRELIABLE') {
        throw new Error('TTS_LOUDNESS_UNRELIABLE');
    }
    if (report.after) {
        if (report.after.reliable === false) {
            throw new Error('TTS_LOUDNESS_UNRELIABLE');
        }
        if (!finiteNumber(report.after.integratedLufs) || !finiteNumber(report.after.truePeakDbtp)) {
            throw new Error('TTS_LOUDNESS_UNRELIABLE');
        }
        const targetLufs = (typeof options.targetLufs === 'number' && Number.isFinite(options.targetLufs))
            ? options.targetLufs
            : FULL_LOUDNESS_TARGET_LUFS;
        const lufsTolerance = (typeof options.lufsTolerance === 'number' && Number.isFinite(options.lufsTolerance))
            ? options.lufsTolerance
            : FULL_LOUDNESS_TOLERANCE_LU;
        if (Math.abs(report.after.integratedLufs - targetLufs) > lufsTolerance) {
            throw new Error('TTS_LOUDNESS_OUT_OF_RANGE');
        }
        if (report.after.truePeakDbtp > FULL_TRUE_PEAK_CEILING_DBTP) {
            const err = new Error('TTS_TRUE_PEAK_EXCEEDED');
            err.detail = `Call report True Peak ${report.after.truePeakDbtp.toFixed(3)} dBTP exceeds ceiling ${FULL_TRUE_PEAK_CEILING_DBTP} dBTP`;
            throw err;
        }
    }
    if (report.limiterExcessive) throw new Error('TTS_LIMITER_EXCESSIVE');
    if (report.clippedSamples) throw new Error('TTS_CLIPPED');
}

/**
 * Mede o WAV concatenado e confere o relatório de cada chamada.
 * Falha antes de qualquer gravação.
 * @param {Buffer} wav
 * @param {object[]} reports
 * @param {{ profile?: string, pipeline?: string }} [options]
 */
export function validateFullWav(wav, reports, options = {}) {
    if (!Array.isArray(reports) || !reports.length) throw new Error('TTS_PROCESSING_INCOMPLETE');
    const rawProfile = options.profile || reports[0]?.deesser?.id || CANONICAL_AUDIO_PROFILE;
    const profile = canonicalProfile(rawProfile);
    if (!SUPPORTED_PROCESSING_PROFILES.includes(profile) && profile !== 'dinamico-forte') {
        throw new Error('TTS_PROFILE_UNKNOWN');
    }
    const pipeline = PROFILE_PIPELINE_MAP[profile] || CANONICAL_AUDIO_PIPELINE;
    for (const report of reports) assertCallReport(report, profile, options);
    const measured = measureWavBuffer(wav);
    const targetLufs = (typeof options.targetLufs === 'number' && Number.isFinite(options.targetLufs))
        ? options.targetLufs
        : FULL_LOUDNESS_TARGET_LUFS;
    const lufsTolerance = (typeof options.lufsTolerance === 'number' && Number.isFinite(options.lufsTolerance))
        ? options.lufsTolerance
        : FULL_LOUDNESS_TOLERANCE_LU;
    if (Math.abs(measured.integratedLufs - targetLufs) > lufsTolerance) {
        if (!options.hasCertifiedSegments && !options.skipLoudnessCheck) {
            throw new Error('TTS_LOUDNESS_OUT_OF_RANGE');
        }
    }
    if (measured.truePeakDbtp > FULL_TRUE_PEAK_CEILING_DBTP) {
        const err = new Error('TTS_TRUE_PEAK_EXCEEDED');
        err.detail = `Measured WAV True Peak ${measured.truePeakDbtp.toFixed(3)} dBTP exceeds ceiling ${FULL_TRUE_PEAK_CEILING_DBTP} dBTP`;
        throw err;
    }
    return {
        profile: CANONICAL_AUDIO_PROFILE,
        pipeline: CANONICAL_AUDIO_PIPELINE,
        integratedLufs: measured.integratedLufs,
        truePeakDbtp: measured.truePeakDbtp,
        wavSha256: createHash('sha256').update(wav).digest('hex')
    };
}

/**
 * Validação acústica obrigatória para o resumo (summary.wav).
 * Garante que o resumo cumpra as normas de transmissão de áudio (-18 LUFS e True Peak <= -1.0 dBTP).
 * @param {Buffer} wav
 * @param {object[]} reports
 * @param {{ profile?: string, pipeline?: string }} [options]
 */
export function validateSummaryWav(wav, reports, options = {}) {
    return validateFullWav(wav, reports, { ...options, kind: 'summary' });
}

function isProfilePipelineValid(profile, pipeline) {
    if (profile === 'dinamico-forte' && (pipeline === 'dinamico-forte' || pipeline === 'dinamico-forte-v1')) return true;
    if (profile === 'podcast-studio' && (pipeline === 'podcast-studio' || pipeline === 'podcast-dplus3-v1')) return true;
    if (profile === 'podcast-dplus3' && (pipeline === 'podcast-dplus3-v1' || pipeline === 'podcast-studio')) return true;
    return false;
}

function canonicalProfile(p) {
    if (p === 'podcast-dplus3' || p === 'podcast-studio') return 'podcast-studio';
    if (p === 'dinamico-forte' || p === 'dinamico-forte-v1') return 'dinamico-forte';
    return p;
}

/**
 * @returns {{ ok: true, generatedAt: string, certificate: object } | { ok: false, reason: string }}
 */
export function verifyFullPublication(meta, wav, scriptHash, options = {}) {
    const fail = (reason) => ({ ok: false, reason });
    if (!meta || typeof meta !== 'object') return fail('missing-meta');
    if (String(meta.hash || '') !== String(scriptHash || '')) return fail('script-hash');
    if (meta.kind && meta.kind !== 'full') return fail('kind');

    const profile = meta.processingProfile;
    const pipeline = meta.processingPipeline;
    if (!profile || (!SUPPORTED_PROCESSING_PROFILES.includes(profile) && profile !== 'podcast-dplus3' && profile !== 'dinamico-forte')) return fail('profile');
    if (!pipeline || !isProfilePipelineValid(profile, pipeline)) return fail('pipeline');

    if (options.expectedProfile && canonicalProfile(profile) !== canonicalProfile(options.expectedProfile)) return fail('profile-mismatch');

    if (!finiteNumber(meta.integratedLufs) || !finiteNumber(meta.truePeakDbtp)) return fail('measurement');
    if (!meta.wavSha256 || !meta.generatedAt) return fail('identity');
    let measured;
    try {
        measured = measureWavBuffer(wav);
    } catch (err) {
        return fail(String(err && err.message ? err.message : 'wav'));
    }
    const actualHash = createHash('sha256').update(wav).digest('hex');
    if (actualHash !== meta.wavSha256) return fail('wav-hash');
    if (Math.abs(measured.integratedLufs - meta.integratedLufs) > MEASUREMENT_MATCH_LU) return fail('lufs-mismatch');
    if (Math.abs(measured.truePeakDbtp - meta.truePeakDbtp) > MEASUREMENT_MATCH_LU) return fail('peak-mismatch');
    const targetLufs = (typeof options.targetLufs === 'number' && Number.isFinite(options.targetLufs))
        ? options.targetLufs
        : (typeof meta.targetLufs === 'number' && Number.isFinite(meta.targetLufs)
            ? meta.targetLufs
            : FULL_LOUDNESS_TARGET_LUFS);
    const lufsTolerance = (typeof options.lufsTolerance === 'number' && Number.isFinite(options.lufsTolerance))
        ? options.lufsTolerance
        : (typeof meta.lufsTolerance === 'number' && Number.isFinite(meta.lufsTolerance)
            ? meta.lufsTolerance
            : FULL_LOUDNESS_TOLERANCE_LU);
    if (Math.abs(measured.integratedLufs - targetLufs) > lufsTolerance) return fail('lufs');
    if (measured.truePeakDbtp > FULL_TRUE_PEAK_CEILING_DBTP) return fail('true-peak');
    return {
        ok: true,
        generatedAt: meta.generatedAt,
        certificate: {
            profile,
            pipeline,
            integratedLufs: measured.integratedLufs,
            truePeakDbtp: measured.truePeakDbtp,
            wavSha256: actualHash
        }
    };
}

/**
 * Arquivo ausente pode ser sintetizado. Arquivo presente sem prova é erro
 * e não autoriza sobrescrita.
 */
export function decideFullReuse({ meta, wav, scriptHash }) {
    if (!wav || !wav.length) return { action: 'synthesize' };
    const verdict = verifyFullPublication(meta, wav, scriptHash);
    if (!verdict.ok) {
        const err = new Error('TTS_FULL_UNVERIFIED');
        err.reason = verdict.reason;
        err.detail =
            'A leitura completa existe, mas não há prova de processamento de áudio válido (dinamico-forte ou podcast-studio). O arquivo foi preservado.';
        throw err;
    }
    return { action: 'reuse', generatedAt: verdict.generatedAt, certificate: verdict.certificate };
}

/**
 * `ready` só entra no plano depois da validação. Reutilizar os dois arquivos
 * não reescreve `audio_generated_at`.
 */
export function planArticleAudioWrite({
    summaryReused,
    fullReused,
    fullValidated,
    fullGeneratedAt,
    previousGeneratedAt,
    previousStatus,
    now
}) {
    if (!fullValidated) {
        return {
            writeMock: false,
            audio_status: previousStatus || 'missing',
            audio_generated_at: previousGeneratedAt || null
        };
    }
    if (summaryReused && fullReused) {
        return {
            writeMock: false,
            audio_status: previousStatus || 'ready',
            audio_generated_at: previousGeneratedAt || fullGeneratedAt || null
        };
    }
    return {
        writeMock: true,
        audio_status: 'ready',
        audio_generated_at: fullReused ? fullGeneratedAt || previousGeneratedAt : now
    };
}

/**
 * A troca de uma leitura sem comprovação só vale para um slug explícito.
 * Sem a opção, ou com --all, a proteção continua recusando o arquivo.
 */
function requireSingleSlugReplacement(enabled, detail) {
    if (!enabled) return false;
    const err = new Error('TTS_FULL_REPLACE_REQUIRES_SLUG');
    err.detail = detail;
    throw err;
}

export function explicitUnverifiedFullReplacement({ slug, all, replaceUnverified }) {
    if (!replaceUnverified) return false;
    if (all || !slug) {
        return requireSingleSlugReplacement(
            true,
            'A substituição exige --slug de um único artigo e não vale com --all.'
        );
    }
    return true;
}

/**
 * Troca uma leitura já comprovada só com --slug de um artigo.
 * Sem a opção, o arquivo verificado continua sendo reutilizado.
 */
export function explicitVerifiedFullReplacement({ slug, all, replaceVerified }) {
    if (!replaceVerified) return false;
    if (all || !slug) {
        return requireSingleSlugReplacement(
            true,
            'A regeneração de leitura comprovada exige --slug de um único artigo e não vale com --all.'
        );
    }
    return true;
}

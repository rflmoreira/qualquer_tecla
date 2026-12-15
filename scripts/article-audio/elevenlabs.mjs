/**
 * elevenlabs.mjs — Provedor de Síntese Vocal ElevenLabs para o Qualquer Tecla.
 *
 * Integração com @elevenlabs/elevenlabs-js para narração de artigos com vozes naturais
 * de alta fidelidade (como Matilda), compatível com o pipeline acústico podcast-studio.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import {
    pcmToWav,
    processPodcastStudioBuffer,
    FULL_LOUDNESS_TARGET_LUFS,
    FULL_TRUE_PEAK_CEILING_DBTP,
    measureWavBuffer,
    CANONICAL_AUDIO_PROFILE
} from './audio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Carrega .env sob demanda quando variáveis locais ainda não estão em process.env
export function loadLocalEnv() {
    const envFile = path.join(ROOT, '.env');
    if (!fs.existsSync(envFile)) return;
    if (typeof process.loadEnvFile === 'function') {
        try {
            process.loadEnvFile(envFile);
            return;
        } catch (_) {}
    }
    try {
        const text = fs.readFileSync(envFile, 'utf8');
        for (const line of text.split(/\r?\n/)) {
            const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
            if (!m) continue;
            const k = m[1];
            const v = m[2].replace(/^['"]|['"]$/g, '').trim();
            if (process.env[k] == null || process.env[k] === '') process.env[k] = v;
        }
    } catch (_) {}
}

/** Vozes mapeadas da ElevenLabs */
export const ELEVENLABS_VOICES = {
    matilda: 'XrExE9yKIg1WjnnlVkGX', // Matilda - Knowledgeable, Professional (premade)
    george: 'JBFqnCBsd6RMkjVDRZzb',  // George - Warm, Narrative (premade)
    sarah: 'EXAVITQu4vr4xnSDxMaL'    // Sarah - Soft, News (premade)
};

export const DEFAULT_ELEVENLABS_VOICE = 'matilda';
export const DEFAULT_ELEVENLABS_MODEL = 'eleven_multilingual_v2';

let clientInstance = null;

/**
 * Retorna uma instância do ElevenLabsClient inicializada a partir das variáveis de ambiente.
 * O SDK lê automaticamente ELEVENLABS_API_KEY do ambiente.
 *
 * @returns {ElevenLabsClient}
 */
export function getElevenLabsClient() {
    if (!process.env.ELEVENLABS_API_KEY || !process.env.ELEVENLABS_API_KEY.trim()) {
        loadLocalEnv();
    }
    if (!clientInstance) {
        clientInstance = new ElevenLabsClient();
    }
    return clientInstance;
}

/**
 * Verifica se a chave da ElevenLabs está configurada no ambiente.
 *
 * @returns {boolean}
 */
export function isElevenLabsConfigured() {
    if (!process.env.ELEVENLABS_API_KEY || !process.env.ELEVENLABS_API_KEY.trim()) {
        loadLocalEnv();
    }
    return Boolean(process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_API_KEY.trim());
}

/**
 * Converte um ReadableStream da Web em Buffer do Node.js.
 *
 * @param {ReadableStream} webStream
 * @returns {Promise<Buffer>}
 */
async function streamToBuffer(webStream) {
    const chunks = [];
    for await (const chunk of webStream) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
}

/**
 * Sintetiza texto usando ElevenLabs e retorna o Buffer WAV pronto com acabamento de estúdio.
 *
 * @param {string} text Texto a narrar
 * @param {object} [options]
 * @param {string} [options.voice='matilda'] Nome ou ID da voz
 * @param {string} [options.model] ID do modelo ElevenLabs
 * @param {string[]} [options.segments] Segmentos opcionais para narração por seções
 * @param {number[]} [options.pausesAfterMs] Pausas após cada seção em milissegundos
 * @param {boolean} [options.processCalls=true] Se deve aplicar cadeia podcast-studio
 * @returns {Promise<Buffer>} Buffer do arquivo WAV resultante
 */
export async function synthesizeWithElevenLabs(text, options = {}) {
    if (!process.env.ELEVENLABS_API_KEY || !process.env.ELEVENLABS_API_KEY.trim()) {
        loadLocalEnv();
    }
    const client = getElevenLabsClient();

    const voiceInput = options.voice || DEFAULT_ELEVENLABS_VOICE;
    const voiceId = ELEVENLABS_VOICES[voiceInput.toLowerCase()] || voiceInput;
    const modelId = options.model || DEFAULT_ELEVENLABS_MODEL;

    const segments = Array.isArray(options.segments) && options.segments.length > 0
        ? options.segments
        : [text];

    const pcmChunks = [];
    const sampleRate = 24000;

    for (let i = 0; i < segments.length; i++) {
        const segText = String(segments[i] || '').trim();
        if (!segText) continue;

        const audioStream = await client.textToSpeech.convert(voiceId, {
            text: segText,
            modelId,
            outputFormat: 'pcm_24000'
        });

        const pcmBuffer = await streamToBuffer(audioStream);
        pcmChunks.push(pcmBuffer);

        const pauseMs = options.pausesAfterMs?.[i] || 0;
        if (pauseMs > 0 && i < segments.length - 1) {
            // Gera silêncio em PCM 16-bit mono 24kHz (2 bytes por amostra)
            const pauseSamples = Math.floor((sampleRate * pauseMs) / 1000);
            const silenceBuffer = Buffer.alloc(pauseSamples * 2);
            pcmChunks.push(silenceBuffer);
        }
    }

    const combinedPcm = Buffer.concat(pcmChunks);
    let wav = pcmToWav(combinedPcm, sampleRate);

    if (options.processCalls !== false) {
        console.info(`[elevenlabs] aplicando cadeia acústica ${CANONICAL_AUDIO_PROFILE} via FFmpeg…`);
        const studioResult = processPodcastStudioBuffer(wav, {
            targetLufs: FULL_LOUDNESS_TARGET_LUFS
        });
        wav = studioResult.wav;

        // Validação e conformidade estrita de True Peak (<= -1.0 dBTP)
        const measured = measureWavBuffer(wav);
        if (measured.truePeakDbtp > FULL_TRUE_PEAK_CEILING_DBTP) {
            const safePeak = -1.15;
            const excessDb = Number((measured.truePeakDbtp - safePeak).toFixed(2));
            console.info(`[elevenlabs] ajustando True Peak (${measured.truePeakDbtp.toFixed(2)} dBTP -> ${safePeak} dBTP, -${excessDb} dB)…`);
            const tempDir = os.tmpdir();
            const id = Date.now().toString(36);
            const inTmp = path.join(tempDir, `qt-el-tp-in-${id}.wav`);
            const outTmp = path.join(tempDir, `qt-el-tp-out-${id}.wav`);
            fs.writeFileSync(inTmp, wav);
            try {
                execFileSync('ffmpeg', [
                    '-y', '-i', inTmp,
                    '-af', `volume=-${excessDb}dB`,
                    '-c:a', 'pcm_s16le', '-ar', '24000', '-ac', '1',
                    outTmp
                ], {
                    stdio: ['ignore', 'ignore', 'ignore']
                });
                wav = fs.readFileSync(outTmp);
            } finally {
                try { if (fs.existsSync(inTmp)) fs.unlinkSync(inTmp); } catch (_) {}
                try { if (fs.existsSync(outTmp)) fs.unlinkSync(outTmp); } catch (_) {}
            }
        }
    }

    return wav;
}

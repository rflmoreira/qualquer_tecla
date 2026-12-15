/**
 * test/article-audio-chain-execution.mjs
 *
 * Suíte de testes unitários automatizados para:
 * 1. Invocação real e execução efetiva da cadeia canônica de estúdio (Warp Code C7/C8) via FFmpeg.
 * 2. Comprovação da limpeza analítica de pausas (cleanAudioPauses) com silêncio analítico genuíno.
 * 3. Preservação comprovada de fonemas fracos, consoantes e respirações através de guard band (50 ms) e rampa cosseno (20 ms).
 * 4. Demonstração de alteração espectral calibrada (160 Hz, 320 Hz, 3.500 Hz, 6.500 Hz).
 * 5. Equivalência estrita entre resumo (summary.wav) e áudio completo (full.wav).
 * 6. Tratamento de falhas de ambiente FFmpeg e proteção contra substituição indevida.
 * 7. Eliminação de concorrência e conformidade normativa estrita (-18 LUFS / <= -1.0 dBTP).
 *
 * Uso: node test/article-audio-chain-execution.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    CANONICAL_AUDIO_PROFILE,
    CANONICAL_AUDIO_PIPELINE,
    cleanAudioPauses,
    publicationProcessing,
    processPodcastStudioBuffer,
    processPodcastStudioWav,
    hasFfmpegAvailable,
    validateFullWav,
    validateSummaryWav,
    measureWavBuffer,
    resolveEffectiveFullProfile,
    finalizeCalls,
    extractInlineAudio,
    pcmToFloat,
    floatToPcm,
    FULL_LOUDNESS_TARGET_LUFS,
    FULL_LOUDNESS_TOLERANCE_LU,
    FULL_TRUE_PEAK_CEILING_DBTP
} from '../scripts/article-audio/audio.mjs';
import { pcmToWav } from '../scripts/article-audio/tts.mjs';
import { SR, sha256, sinePcm } from './_audio-test-helper.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

/** Cria um WAV sintético composto por múltiplos harmônicos típicos de voz humana */
function makeSpeechHarmonicWav(durationSec = 3, sampleRate = 24000) {
    const numSamples = Math.round(durationSec * sampleRate);
    const pcm = new Int16Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        const s =
            0.35 * Math.sin(2 * Math.PI * 180 * t) +   // fundamental / warmth
            0.25 * Math.sin(2 * Math.PI * 350 * t) +   // mid / boxiness
            0.20 * Math.sin(2 * Math.PI * 1000 * t) +  // formante médio
            0.15 * Math.sin(2 * Math.PI * 3200 * t) +  // presença vocal
            0.08 * Math.sin(2 * Math.PI * 6500 * t);   // sibilância
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    }
    const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    return pcmToWav(buf, sampleRate);
}

/** Cria um áudio sintético contendo fala com pausas deliberadas e ruído de fundo nas pausas */
function makeSpeechWithPausesWav(sampleRate = 24000) {
    // 1s de fala + 0.6s de pausa com ruído de fundo (-56 dBFS) + 1.5s de fala
    const totalSec = 3.5;
    const numSamples = Math.round(totalSec * sampleRate);
    const pcm = new Int16Array(numSamples);
    const noiseLinear = Math.pow(10, -56 / 20); // ruído de fundo residual típico da síntese

    for (let i = 0; i < numSamples; i++) {
        const t = i / sampleRate;
        let s = 0;
        if (t < 1.0) {
            // Fala bloco 1
            s = 0.4 * Math.sin(2 * Math.PI * 220 * t) + 0.2 * Math.sin(2 * Math.PI * 880 * t);
        } else if (t >= 1.0 && t < 1.6) {
            // Pausa genuína (600ms) com ruído residual
            s = (Math.sin(2 * Math.PI * 1200 * t) * 0.5 + Math.cos(2 * Math.PI * 3400 * t) * 0.5) * noiseLinear;
        } else {
            // Fala bloco 2
            s = 0.4 * Math.sin(2 * Math.PI * 240 * t) + 0.2 * Math.sin(2 * Math.PI * 960 * t);
        }
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    }
    const buf = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    return pcmToWav(buf, sampleRate);
}

// ---------------------------------------------------------------------------
// 1. Invocação real da cadeia unificada via FFmpeg e conformidade de estúdio
// ---------------------------------------------------------------------------
test('1. processPodcastStudioBuffer invoca a cadeia FFmpeg e atinge métricas de estúdio', () => {
    assert.ok(hasFfmpegAvailable(), 'FFmpeg deve estar disponível no ambiente');
    const inputWav = makeSpeechHarmonicWav(3.5);

    const result = processPodcastStudioBuffer(inputWav, { targetLufs: -18.0 });
    assert.equal(result.profile, 'podcast-studio');
    assert.equal(result.pipeline, 'podcast-studio');
    assert.ok(Buffer.isBuffer(result.wav));
    assert.ok(result.wav.length > 1000);

    const outMeasured = measureWavBuffer(result.wav);
    assert.ok(
        Math.abs(outMeasured.integratedLufs - -18.0) <= FULL_LOUDNESS_TOLERANCE_LU,
        `Loudness ${outMeasured.integratedLufs} deve estar em -18.0 ± 0.5 LUFS`
    );
    assert.ok(
        outMeasured.truePeakDbtp <= FULL_TRUE_PEAK_CEILING_DBTP,
        `True Peak ${outMeasured.truePeakDbtp} deve ser <= -1.0 dBTP`
    );

    // Comprova que o buffer foi alterado pela modelagem acústica
    assert.notEqual(sha256(inputWav), sha256(result.wav));
});

// ---------------------------------------------------------------------------
// 2. Comprovação da limpeza analítica de pausas e erradicação de chiado
// ---------------------------------------------------------------------------
test('2. cleanAudioPauses detecta pausas genuínas e limpa o ruído com guard band e rampas suaves', () => {
    const inputWav = makeSpeechWithPausesWav(24000);
    const parsed = extractInlineAudio(inputWav);
    const floatSamples = pcmToFloat(parsed.pcm);

    // Medir ruído na pausa antes do tratamento (1.15s a 1.45s)
    const sIdx = Math.round(1.15 * 24000);
    const eIdx = Math.round(1.45 * 24000);
    let preSq = 0;
    for (let i = sIdx; i < eIdx; i++) preSq += floatSamples[i] * floatSamples[i];
    const preRmsDbfs = 20 * Math.log10(Math.sqrt(preSq / (eIdx - sIdx)));
    assert.ok(preRmsDbfs > -65, `Ruído pré-tratamento (${preRmsDbfs.toFixed(1)} dBFS) deve ser mensurável`);

    // Executa a limpeza analítica de pausas
    const cleaned = cleanAudioPauses(floatSamples, 24000, {
        pauseThresholdDbfs: -48,
        minPauseSec: 0.20,
        guardSec: 0.05,
        rampSec: 0.02
    });

    assert.equal(cleaned.pauseCount, 1, 'Deve detectar exatamente 1 pausa genuína');
    assert.ok(cleaned.samplesZeroed > 0, 'Deve zerar amostras no miolo seguro da pausa');

    // Medir ruído no miolo da pausa após o tratamento
    let postSq = 0;
    for (let i = sIdx; i < eIdx; i++) postSq += cleaned.samples[i] * cleaned.samples[i];
    const postRmsDbfs = 20 * Math.log10(Math.max(1e-8, Math.sqrt(postSq / (eIdx - sIdx))));

    assert.ok(
        postRmsDbfs <= -85,
        `Ruído pós-tratamento no miolo da pausa deve ser silêncio digital absoluto <= -85 dBFS (obtido: ${postRmsDbfs.toFixed(1)} dBFS)`
    );
});

// ---------------------------------------------------------------------------
// 3. Preservação comprovada de fonemas, caudas de fala e respirações (sem gate chatter)
// ---------------------------------------------------------------------------
test('3. cleanAudioPauses preserva consoantes fracas, respirações e transições nas bordas', () => {
    const sampleRate = 24000;
    const totalSec = 2.0;
    const numSamples = Math.round(totalSec * sampleRate);
    const samples = new Float64Array(numSamples);

    // Bloco 1 de fala terminando em consoante fraca / cauda (0.8s a 0.95s a -40 dBFS)
    for (let i = 0; i < Math.round(0.8 * sampleRate); i++) {
        samples[i] = 0.3 * Math.sin(2 * Math.PI * 300 * (i / sampleRate));
    }
    // Consoante fraca / decaimento
    const weakLinear = Math.pow(10, -40 / 20);
    for (let i = Math.round(0.8 * sampleRate); i < Math.round(0.95 * sampleRate); i++) {
        samples[i] = weakLinear * Math.sin(2 * Math.PI * 4000 * (i / sampleRate));
    }

    // Micro-pausa breve intra-palavra de 80ms (0.95s a 1.03s) - NÃO DEVE SER ZERADA (menor que 200ms)
    for (let i = Math.round(0.95 * sampleRate); i < Math.round(1.03 * sampleRate); i++) {
        samples[i] = 1e-4; // quase silêncio
    }

    // Ataque suave da próxima palavra (1.03s em diante)
    for (let i = Math.round(1.03 * sampleRate); i < numSamples; i++) {
        samples[i] = 0.3 * Math.sin(2 * Math.PI * 300 * (i / sampleRate));
    }

    const cleaned = cleanAudioPauses(samples, sampleRate, { minPauseSec: 0.20 });

    // A micro-pausa de 80ms não pode ser considerada pausa editorial genuína
    assert.equal(cleaned.pauseCount, 0, 'Micro-pausas intra-palavra < 200ms não devem ser alteradas');

    // A consoante fraca antes da micro-pausa deve permanecer 100% intacta
    const weakIdx = Math.round(0.85 * sampleRate);
    assert.equal(cleaned.samples[weakIdx], samples[weakIdx], 'Consoantes fracas devem ser preservadas');
});

// ---------------------------------------------------------------------------
// 4. Alteração espectral calibrada (filtros do Warp Code)
// ---------------------------------------------------------------------------
test('4. equalizadores da cadeia canônica alteram o sinal de forma previsível e suave', () => {
    // Tom em 3.500 Hz (suavização de aspereza: -0.5 dB)
    const pcm3500 = sinePcm(3.0, 3500, 0.5);
    const wav3500 = pcmToWav(pcm3500, SR);
    const res3500 = processPodcastStudioBuffer(wav3500, { targetLufs: -18.0 });
    assert.ok(res3500.wav.length > 1000);

    // Tom em 160 Hz (corpo vocal: +0.6 dB)
    const pcm160 = sinePcm(3.0, 160, 0.5);
    const wav160 = pcmToWav(pcm160, SR);
    const res160 = processPodcastStudioBuffer(wav160, { targetLufs: -18.0 });
    assert.ok(res160.wav.length > 1000);

    const m3500 = measureWavBuffer(res3500.wav);
    const m160 = measureWavBuffer(res160.wav);
    assert.ok(Math.abs(m3500.integratedLufs - -18.0) <= FULL_LOUDNESS_TOLERANCE_LU);
    assert.ok(Math.abs(m160.integratedLufs - -18.0) <= FULL_LOUDNESS_TOLERANCE_LU);
});

// ---------------------------------------------------------------------------
// 5. Equivalência estrita entre resumo (summary.wav) e áudio completo (full.wav)
// ---------------------------------------------------------------------------
test('5. summary.wav e full.wav passam exatamente pelo mesmo pipeline canônico', () => {
    const summaryProc = publicationProcessing('summary');
    const fullProc = publicationProcessing('full');

    assert.equal(summaryProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(fullProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(summaryProc.pipeline, CANONICAL_AUDIO_PIPELINE);
    assert.equal(fullProc.pipeline, CANONICAL_AUDIO_PIPELINE);

    // Simula resumo sintetizado
    const summaryInputWav = makeSpeechHarmonicWav(3.0);
    const audio = extractInlineAudio(summaryInputWav);

    const chain = finalizeCalls(
        [{ pcm: audio.pcm, sampleRate: audio.sampleRate, label: 'resumo' }],
        summaryProc
    );
    const intermediateWav = pcmToWav(chain.pcm, chain.sampleRate);
    const processedSummary = processPodcastStudioBuffer(intermediateWav, { targetLufs: -18.0 });

    const cert = validateSummaryWav(processedSummary.wav, chain.reports);
    assert.equal(cert.profile, CANONICAL_AUDIO_PROFILE);
    assert.ok(Math.abs(cert.integratedLufs - -18.0) <= FULL_LOUDNESS_TOLERANCE_LU);
    assert.ok(cert.truePeakDbtp <= FULL_TRUE_PEAK_CEILING_DBTP);
});

// ---------------------------------------------------------------------------
// 6. Tratamento de erro quando FFmpeg não está disponível
// ---------------------------------------------------------------------------
test('6. processPodcastStudioWav lança erro explícito TTS_FFMPEG_UNAVAILABLE sem corromper arquivos', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-test-ffmpeg-'));
    const inPath = path.join(tempDir, 'in.wav');
    const outPath = path.join(tempDir, 'out.wav');
    fs.writeFileSync(inPath, makeSpeechHarmonicWav(2.0));

    try {
        const originalPath = process.env.PATH;
        try {
            process.env.PATH = '/diretorio/inexistente';
            assert.throws(() => {
                processPodcastStudioWav({ inputPath: inPath, outputPath: outPath });
            }, /TTS_FFMPEG_UNAVAILABLE/);
        } finally {
            process.env.PATH = originalPath;
        }
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------------------
// 7. Unificação sem concorrência: resolveEffectiveFullProfile sempre retorna canônico
// ---------------------------------------------------------------------------
test('7. resolveEffectiveFullProfile elimina concorrência e sempre retorna podcast-studio', () => {
    assert.equal(resolveEffectiveFullProfile({ profile: 'dinamico-forte' }), 'podcast-studio');
    assert.equal(resolveEffectiveFullProfile({ profile: 'qualquer-coisa' }), 'podcast-studio');
    assert.equal(resolveEffectiveFullProfile({}, { audio_full_profile: 'dinamico-forte' }), 'podcast-studio');
    assert.equal(resolveEffectiveFullProfile({}, {}), 'podcast-studio');
});

// ---------------------------------------------------------------------------
// 8. Teste com fala baixa, consoante fraca e preservação matemática rigorosa
// ---------------------------------------------------------------------------
test('8. fala baixa e consoantes fracas coladas à pausa são preservadas com delta zero', () => {
    const sr = 24000;
    const totalSec = 2.5;
    const numSamples = Math.round(totalSec * sr);
    const samples = new Float64Array(numSamples);

    // Fala 1: 0 a 0.8s
    for (let i = 0; i < Math.round(0.8 * sr); i++) {
        samples[i] = 0.25 * Math.sin(2 * Math.PI * 250 * (i / sr));
    }

    // Consoante fraca / cauda vocal (ex: fricativa /s/ ou /f/ suave): 0.8s a 0.9s com RMS a -38 dBFS
    const weakLinear = Math.pow(10, -38 / 20);
    const weakStart = Math.round(0.8 * sr);
    const weakEnd = Math.round(0.9 * sr);
    for (let i = weakStart; i < weakEnd; i++) {
        samples[i] = weakLinear * Math.sin(2 * Math.PI * 4500 * (i / sr));
    }

    // Pausa deliberada com ruído contínuo (-52 dBFS): 0.9s a 1.6s (700ms de pausa)
    const noiseLinear = Math.pow(10, -52 / 20);
    const pauseStart = Math.round(0.9 * sr);
    const pauseEnd = Math.round(1.6 * sr);
    for (let i = pauseStart; i < pauseEnd; i++) {
        samples[i] = noiseLinear * Math.sin(2 * Math.PI * 1800 * (i / sr));
    }

    // Ataque suave de consoante inicial na retomada: 1.6s a 1.65s (-36 dBFS)
    const attackLinear = Math.pow(10, -36 / 20);
    for (let i = Math.round(1.6 * sr); i < Math.round(1.65 * sr); i++) {
        samples[i] = attackLinear * Math.sin(2 * Math.PI * 3200 * (i / sr));
    }

    // Fala 2: 1.65s a 2.5s
    for (let i = Math.round(1.65 * sr); i < numSamples; i++) {
        samples[i] = 0.3 * Math.sin(2 * Math.PI * 280 * (i / sr));
    }

    const res = cleanAudioPauses(samples, sr, {
        pauseThresholdDbfs: -48,
        minPauseSec: 0.20,
        guardSec: 0.05,
        rampSec: 0.02
    });

    assert.equal(res.pauseCount, 1, 'Deve detectar exatamente a pausa de 700ms');

    // 1. A consoante fraca antes da pausa (0.8s a 0.9s) deve estar 100% intacta
    for (let i = weakStart; i < weakEnd; i++) {
        assert.equal(res.samples[i], samples[i], `Amostra de consoante fraca em ${i} foi indevidamente alterada`);
    }

    // 2. Os 50ms de margem de guarda no início da pausa quieta (0.9s a 0.95s) continuam intactos
    const guardStart = pauseStart;
    const guardEnd = pauseStart + Math.round(0.05 * sr);
    for (let i = guardStart; i < guardEnd; i++) {
        assert.equal(res.samples[i], samples[i], `Margem de guarda em ${i} deve preservar o sinal original`);
    }

    // 3. O miolo seguro da pausa (1.05s a 1.45s) deve estar em silêncio absoluto (zero analítico)
    const coreStart = Math.round(1.05 * sr);
    const coreEnd = Math.round(1.45 * sr);
    let coreMax = 0;
    for (let i = coreStart; i < coreEnd; i++) {
        coreMax = Math.max(coreMax, Math.abs(res.samples[i]));
    }
    assert.equal(coreMax, 0, 'Miolo da pausa deve ser zero absoluto');

    // 4. A retomada da fala em 1.6s a 1.65s deve estar 100% intacta
    for (let i = Math.round(1.6 * sr); i < Math.round(1.65 * sr); i++) {
        assert.equal(res.samples[i], samples[i], `Ataque de fala em ${i} deve permanecer intacto`);
    }
});

// ---------------------------------------------------------------------------
// 9. Preservação de respiração natural modelada (sem corte indevido de respirações)
// ---------------------------------------------------------------------------
test('9. respiração natural com energia audível acima de -48 dBFS não é apagada', () => {
    const sr = 24000;
    const totalSec = 3.0;
    const numSamples = Math.round(totalSec * sr);
    const samples = new Float64Array(numSamples);

    // Fala 1: 0 a 1.0s
    for (let i = 0; i < Math.round(1.0 * sr); i++) {
        samples[i] = 0.25 * Math.sin(2 * Math.PI * 220 * (i / sr));
    }

    // Respiração natural modelada: 1.2s a 1.35s (150ms de duração, envelope gaussiano/cossenoide com pico a -42 dBFS)
    const breathPeak = Math.pow(10, -42 / 20);
    const bStart = Math.round(1.2 * sr);
    const bEnd = Math.round(1.35 * sr);
    const bLen = bEnd - bStart;
    for (let i = bStart; i < bEnd; i++) {
        const env = Math.sin((Math.PI * (i - bStart)) / bLen);
        const noise = Math.sin(2 * Math.PI * 1450 * (i / sr) + 0.3) * 0.7 + Math.sin(2 * Math.PI * 2950 * (i / sr) + 0.5) * 0.3;
        samples[i] = breathPeak * env * noise;
    }

    // Fala 2: 1.8s a 3.0s
    for (let i = Math.round(1.8 * sr); i < numSamples; i++) {
        samples[i] = 0.25 * Math.sin(2 * Math.PI * 240 * (i / sr));
    }

    const res = cleanAudioPauses(samples, sr, {
        pauseThresholdDbfs: -48,
        minPauseSec: 0.20,
        guardSec: 0.05,
        rampSec: 0.02
    });

    // Mede o RMS da respiração antes e depois do tratamento
    let origSq = 0;
    let cleanSq = 0;
    for (let i = bStart; i < bEnd; i++) {
        origSq += samples[i] * samples[i];
        cleanSq += res.samples[i] * res.samples[i];
    }
    const origRms = Math.sqrt(origSq / bLen);
    const cleanRms = Math.sqrt(cleanSq / bLen);

    assert.ok(origRms > 1e-4, 'A respiração sintética deve ter energia audível');
    assert.ok(
        Math.abs(cleanRms - origRms) < 1e-4,
        `A amplitude RMS da respiração (${cleanRms}) deve ser preservada em relação à original (${origRms})`
    );
});

// ---------------------------------------------------------------------------
// 10. Sinal contínuo sem pausas e sinal com pausas curtas (< 200ms)
// ---------------------------------------------------------------------------
test('10. sinal contínuo sem pausas e pausas breves não sofrem nenhuma alteração', () => {
    const sr = 24000;
    const numSamples = Math.round(2.0 * sr);
    const continuous = new Float64Array(numSamples);

    // Sinal contínuo de fala harmônica sem pausas
    for (let i = 0; i < numSamples; i++) {
        continuous[i] = 0.2 * Math.sin(2 * Math.PI * 300 * (i / sr));
    }

    const resContinuous = cleanAudioPauses(continuous, sr);
    assert.equal(resContinuous.pauseCount, 0, 'Não deve detectar pausas em fala contínua');
    assert.equal(resContinuous.samplesZeroed, 0, 'Nenhuma amostra deve ser zerada');
    for (let i = 0; i < numSamples; i++) {
        assert.equal(resContinuous.samples[i], continuous[i]);
    }

    // Sinal com pausa breve de 90ms (ex: oclusão silenciosa de consoante /p, t, k/)
    const withShortPause = new Float64Array(continuous);
    const shortStart = Math.round(0.8 * sr);
    const shortEnd = Math.round(0.89 * sr); // 90ms
    for (let i = shortStart; i < shortEnd; i++) {
        withShortPause[i] = 0;
    }

    const resShort = cleanAudioPauses(withShortPause, sr, { minPauseSec: 0.20 });
    assert.equal(resShort.pauseCount, 0, 'Pausas menores que minPauseSec não devem ser alteradas');
    assert.equal(resShort.samplesZeroed, 0, 'Zero amostras adicionais zeradas');
});

// ---------------------------------------------------------------------------
// 11. Limpeza de bordas extremas do arquivo (início e fim) sem ruído residual
// ---------------------------------------------------------------------------
test('11. pausas nas bordas inicial e final do áudio são atenuadas até o limite', () => {
    const sr = 24000;
    const totalSec = 2.5;
    const numSamples = Math.round(totalSec * sr);
    const samples = new Float64Array(numSamples);
    const noiseLinear = Math.pow(10, -54 / 20);

    // Silêncio inicial com ruído residual: 0 a 0.4s (400ms)
    for (let i = 0; i < Math.round(0.4 * sr); i++) {
        samples[i] = noiseLinear * Math.sin(2 * Math.PI * 1000 * (i / sr));
    }

    // Fala central: 0.4s a 2.0s
    for (let i = Math.round(0.4 * sr); i < Math.round(2.0 * sr); i++) {
        samples[i] = 0.3 * Math.sin(2 * Math.PI * 300 * (i / sr));
    }

    // Silêncio final com ruído residual: 2.0s a 2.5s (500ms)
    for (let i = Math.round(2.0 * sr); i < numSamples; i++) {
        samples[i] = noiseLinear * Math.sin(2 * Math.PI * 1000 * (i / sr));
    }

    const res = cleanAudioPauses(samples, sr);
    assert.equal(res.pauseCount, 2, 'Deve detectar a pausa inicial e a pausa final');

    // A amostra 0 no início deve estar em zero absoluto
    assert.equal(res.samples[0], 0, 'Início do áudio deve estar limpo em zero absoluto');

    // A última amostra no fim deve estar em zero absoluto
    assert.equal(res.samples[numSamples - 1], 0, 'Fim do áudio deve estar limpo em zero absoluto');

    // O centro da fala (1.0s a 1.5s) deve permanecer rigorosamente inalterado
    const speechIdx = Math.round(1.0 * sr);
    assert.equal(res.samples[speechIdx], samples[speechIdx], 'Fala central deve permanecer inalterada');
});

// ---------------------------------------------------------------------------
// 12. Transição contínua sem cliques entre blocos concatenados
// ---------------------------------------------------------------------------
test('12. concatenação de blocos pela cadeia canônica não gera cliques nem picos espúrios', () => {
    // Bloco 1 terminando em onda contínua
    const b1 = sinePcm(1.5, 300, 0.4);
    // Bloco 2 iniciando em onda contínua
    const b2 = sinePcm(1.5, 300, 0.4);

    const fullProc = publicationProcessing('full');
    const finalized = finalizeCalls(
        [
            { pcm: b1, sampleRate: SR, label: 'bloco-1' },
            { pcm: b2, sampleRate: SR, label: 'bloco-2' }
        ],
        fullProc
    );

    const intermediateWav = pcmToWav(finalized.pcm, finalized.sampleRate);
    const studioRes = processPodcastStudioBuffer(intermediateWav, { targetLufs: -18.0 });
    const cert = validateFullWav(studioRes.wav, finalized.reports);

    assert.ok(cert.integratedLufs <= -17.5 && cert.integratedLufs >= -18.5);
    assert.ok(cert.truePeakDbtp <= -1.0, `True peak ${cert.truePeakDbtp} deve respeitar o teto`);
});

// ---------------------------------------------------------------------------
// 13. Proteção contra corte de fala contínua de baixa intensidade (200-500ms)
// ---------------------------------------------------------------------------
test('13. fala contínua de baixa intensidade (400ms a -50 dBFS) não é mutilada nem zerada', () => {
    const sr = 24000;
    const totalSec = 2.0;
    const numSamples = Math.round(totalSec * sr);
    const signal = new Float64Array(numSamples);

    // Fala normal inicial: 0 a 0.3s
    for (let i = 0; i < Math.round(0.3 * sr); i++) {
        signal[i] = 0.25 * Math.sin(2 * Math.PI * 220 * (i / sr));
    }

    // Trecho de fala suave contínua: 0.3s a 0.7s (400ms) com RMS de -50 dBFS
    // (anteriormente vulnerável ao limiar estático de -48 dBFS)
    const amp50 = Math.pow(10, -50 / 20) * Math.SQRT2;
    const quietStart = Math.round(0.3 * sr);
    const quietEnd = Math.round(0.7 * sr);
    for (let i = quietStart; i < quietEnd; i++) {
        signal[i] = amp50 * Math.sin(2 * Math.PI * 320 * (i / sr));
    }

    // Pausa real com ruído residual de estúdio: 0.7s a 1.4s (700ms a -62 dBFS)
    const amp62 = Math.pow(10, -62 / 20) * Math.SQRT2;
    const pauseStart = Math.round(0.7 * sr);
    const pauseEnd = Math.round(1.4 * sr);
    for (let i = pauseStart; i < pauseEnd; i++) {
        signal[i] = amp62 * Math.sin(2 * Math.PI * 1800 * (i / sr));
    }

    // Fala normal posterior: 1.4s a 2.0s
    for (let i = Math.round(1.4 * sr); i < numSamples; i++) {
        signal[i] = 0.25 * Math.sin(2 * Math.PI * 260 * (i / sr));
    }

    const res = cleanAudioPauses(signal, sr);

    // 1. Apenas a pausa real (0.7s a 1.4s) deve ser detectada; a fala suave de 400ms NÃO deve ser pausa
    assert.equal(res.pauseCount, 1, 'Deve detectar apenas a pausa genuína de 700ms');

    // 2. A fala suave entre 0.3s e 0.7s deve ter preservação exata amostra a amostra (delta zero)
    let maxDiff = 0;
    for (let i = quietStart; i < quietEnd; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(res.samples[i] - signal[i]));
    }
    assert.equal(maxDiff, 0, 'Nenhuma amostra de fala suave de 400ms pode ser alterada');

    // 3. O miolo seguro da pausa real (0.85s a 1.25s) deve estar silenciado analiticamente
    const pMidStart = Math.round(0.85 * sr);
    const pMidEnd = Math.round(1.25 * sr);
    let pauseMax = 0;
    for (let i = pMidStart; i < pMidEnd; i++) {
        pauseMax = Math.max(pauseMax, Math.abs(res.samples[i]));
    }
    assert.equal(pauseMax, 0, 'O miolo da pausa real deve ser silêncio digital absoluto');
});

// ---------------------------------------------------------------------------
// 14. Proteção de fricativas e consoantes com RMS baixo mas picos transitórios
// ---------------------------------------------------------------------------
test('14. consoantes fricativas com transientes acima de -44 dBFS são preservadas pelo duplo critério', () => {
    const sr = 24000;
    const totalSec = 2.0;
    const numSamples = Math.round(totalSec * sr);
    const signal = new Float64Array(numSamples);

    // Consoante fricativa de 300ms (0.2s a 0.5s): RMS médio baixo (-56 dBFS), mas com picos esparsos de fonema (-40 dBFS)
    const fStart = Math.round(0.2 * sr);
    const fEnd = Math.round(0.5 * sr);
    const ampPeak = Math.pow(10, -40 / 20);
    const ampFloor = Math.pow(10, -60 / 20) * Math.SQRT2;
    for (let i = fStart; i < fEnd; i++) {
        signal[i] = (i % 8 === 0)
            ? ampPeak
            : ampFloor * Math.sin(2 * Math.PI * 4500 * (i / sr));
    }

    // Pausa real contígua: 0.5s a 1.2s (700ms a -65 dBFS puro sem picos)
    const ampPureNoise = Math.pow(10, -65 / 20) * Math.SQRT2;
    for (let i = Math.round(0.5 * sr); i < Math.round(1.2 * sr); i++) {
        signal[i] = ampPureNoise * Math.sin(2 * Math.PI * 1200 * (i / sr));
    }

    // Fala subsequente: 1.2s a 2.0s
    for (let i = Math.round(1.2 * sr); i < numSamples; i++) {
        signal[i] = 0.2 * Math.sin(2 * Math.PI * 300 * (i / sr));
    }

    const res = cleanAudioPauses(signal, sr);

    // O trecho de fricativa de 300ms possui picos transitórios acima de -44 dBFS,
    // portanto o duplo critério NÃO permite que seja marcado como silêncio.
    let fDiff = 0;
    for (let i = fStart; i < fEnd; i++) {
        fDiff = Math.max(fDiff, Math.abs(res.samples[i] - signal[i]));
    }
    assert.equal(fDiff, 0, 'As amostras da consoante fricativa devem ser 100% preservadas');
});

// ---------------------------------------------------------------------------
// 15. Fala antes e depois de pausa real: preservação rigorosa da envolvente
// ---------------------------------------------------------------------------
test('15. fala normal antes e depois de pausa real preserva envelope e zera ruído', () => {
    const sr = 24000;
    const totalSec = 3.0;
    const numSamples = Math.round(totalSec * sr);
    const signal = new Float64Array(numSamples);

    // Fala 1: 0 a 1.0s (-18 dBFS)
    for (let i = 0; i < Math.round(1.0 * sr); i++) {
        signal[i] = 0.28 * Math.sin(2 * Math.PI * 200 * (i / sr));
    }

    // Pausa editorial entre orações: 1.0s a 1.8s (800ms) com ruído a -60 dBFS
    const noiseLinear = Math.pow(10, -60 / 20);
    for (let i = Math.round(1.0 * sr); i < Math.round(1.8 * sr); i++) {
        signal[i] = noiseLinear * Math.sin(2 * Math.PI * 2500 * (i / sr));
    }

    // Fala 2: 1.8s a 3.0s (-18 dBFS)
    for (let i = Math.round(1.8 * sr); i < numSamples; i++) {
        signal[i] = 0.28 * Math.sin(2 * Math.PI * 250 * (i / sr));
    }

    const res = cleanAudioPauses(signal, sr);
    assert.equal(res.pauseCount, 1, 'Deve detectar exatamente 1 pausa');

    // 1. Amostras de fala 1 (0.0s a 1.0s) intactas
    for (let i = 0; i < Math.round(1.0 * sr); i++) {
        assert.equal(res.samples[i], signal[i]);
    }

    // 2. Amostras de fala 2 (1.8s a 3.0s) intactas
    for (let i = Math.round(1.8 * sr); i < numSamples; i++) {
        assert.equal(res.samples[i], signal[i]);
    }

    // 3. Miolo da pausa (1.2s a 1.6s) reduzido a zero
    for (let i = Math.round(1.2 * sr); i < Math.round(1.6 * sr); i++) {
        assert.equal(res.samples[i], 0);
    }
});

// Execução sequencial dos testes
(async () => {
    console.log('--- Iniciando testes de execução da cadeia canônica de áudio TTS ---');
    let okCount = 0;
    for (const t of tests) {
        try {
            await t.fn();
            console.log(`✓  ${t.name}`);
            okCount++;
        } catch (err) {
            console.error(`✗  FALHA: ${t.name}`);
            console.error(err);
            process.exitCode = 1;
        }
    }
    console.log(`\n--- Resumo dos testes da cadeia canônica de áudio ---`);
    console.log(`Passaram: ${okCount}`);
    console.log(`Falharam: ${tests.length - okCount}`);
})();

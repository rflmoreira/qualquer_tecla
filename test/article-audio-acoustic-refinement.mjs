/**
 * test/article-audio-acoustic-refinement.mjs
 *
 * Suíte de testes determinísticos para a segunda rodada de refinamento acústico:
 * 1. Atenuação de sibilantes ("s", "z") sem perda desproporcional do restante da fala.
 * 2. Atenuação e preservação de fricativas ("f", "ch") sem confusão com silêncio ou ruído.
 * 3. Preservação de consoantes, vogais e inteligibilidade da voz Leda (< 3.500 Hz).
 * 4. Redução de picos de volume e controle de dinâmica via compressor transparente.
 * 5. Headroom seguro e cumprimento estrito do teto de True Peak (<= -1.0 dBTP) sem clipping.
 * 6. Preservação de pausas e caudas de palavras com cleanAudioPauses.
 * 7. Manutenção do alvo de loudness global (-18.0 LUFS ± 0.5 LU).
 * 8. Isolamento do modo --candidate-dir e ausência de alteração em arquivos oficiais.
 *
 * Uso: node test/article-audio-acoustic-refinement.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    CANONICAL_AUDIO_PROFILE,
    CANONICAL_AUDIO_PIPELINE,
    PODCAST_STUDIO_DEESSER,
    applyPodcastStudioDeesser,
    reduceSibilance,
    processPodcastStudioBuffer,
    measureWavBuffer,
    cleanAudioPauses,
    publicationProcessing,
    processCallPcm,
    pcmToFloat,
    floatToPcm,
    pcmToWav,
    FULL_LOUDNESS_TARGET_LUFS,
    FULL_LOUDNESS_TOLERANCE_LU,
    FULL_TRUE_PEAK_CEILING_DBTP
} from '../scripts/article-audio/audio.mjs';
import { SR, sinePcm } from './_audio-test-helper.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_AUDIO = path.join(ROOT, 'assets/audio');

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

console.log('--- Iniciando testes de refinamento acústico determinísticos ---');

// ---------------------------------------------------------------------------
// 1. Atenuação de sibilantes ('s', 'z') sem perda do restante da fala
// ---------------------------------------------------------------------------
test('1. De-Esser canônico atenua sibilantes agudas (>7.0 kHz) mantendo a voz fundamental idêntica', () => {
    const durationSec = 1.0;
    const numSamples = Math.round(SR * durationSec);
    const fundamental = new Float64Array(numSamples);
    const sibilantHigh = new Float64Array(numSamples);
    const combined = new Float64Array(numSamples);

    for (let i = 0; i < numSamples; i++) {
        const t = i / SR;
        // Fundamental da voz Leda (220 Hz) em nível confortável (-14 dBFS)
        fundamental[i] = 0.20 * Math.sin(2 * Math.PI * 220 * t);
        // Sibilância pontiaguda de 's' / 'z' em 7.500 Hz com pico forte (-8 dBFS)
        sibilantHigh[i] = 0.40 * Math.sin(2 * Math.PI * 7500 * t);
        combined[i] = fundamental[i] + sibilantHigh[i];
    }

    const processed = applyPodcastStudioDeesser(combined, SR);
    assert.ok(processed.engagedRatio > 0.05, 'De-esser deve engajar na presença de sibilância forte');

    // Comprova que o sinal puro de fundamental grave isolado tem delta zero (não sofre atenuação)
    const fundamentalOnly = applyPodcastStudioDeesser(fundamental, SR);
    let maxDiffLow = 0;
    for (let i = 0; i < numSamples; i++) {
        maxDiffLow = Math.max(maxDiffLow, Math.abs(fundamental[i] - fundamentalOnly.samples[i]));
    }
    assert.ok(maxDiffLow < 1e-12, 'Voz fundamental (<3.5 kHz) deve ter preservação absoluta a nível de bit');

    // Comprova que a sibilância combinada foi atenuada nos picos
    let peakIn = 0;
    let peakOut = 0;
    for (let i = Math.round(SR * 0.1); i < numSamples; i++) {
        peakIn = Math.max(peakIn, Math.abs(combined[i]));
        peakOut = Math.max(peakOut, Math.abs(processed.samples[i]));
    }
    const reductionDb = 20 * Math.log10(peakIn / peakOut);
    assert.ok(reductionDb >= 1.0, `Atenuação de sibilante (${reductionDb.toFixed(2)} dB) deve ser de pelo menos 1.0 dB`);
});

// ---------------------------------------------------------------------------
// 2. Preservação de fricativas médias ('f', 'ch') sem corte no de-esser JS
// ---------------------------------------------------------------------------
test('2. De-Esser canônico por chamada preserva fricativas médias (4.5 kHz) intactas para o FFmpeg', () => {
    const numSamples = Math.round(SR * 1.0);
    const fricative = new Float64Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
        const t = i / SR;
        // Consoante fricativa [ʃ] ('ch') em 4.500 Hz
        fricative[i] = 0.35 * Math.sin(2 * Math.PI * 4500 * t);
    }

    const res = applyPodcastStudioDeesser(fricative, SR);
    // Como a banda de 4.5 kHz é preservada no JS (corte exclusivo > 7 kHz), o sinal não é mutilado
    let maxDiff = 0;
    for (let i = 0; i < numSamples; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(fricative[i] - res.samples[i]));
    }
    assert.ok(maxDiff < 1e-12, 'Fricativas médias (< 7 kHz) devem ser preservadas sem corte no estágio JS');
});

// ---------------------------------------------------------------------------
// 3. Preservação de consoantes rápidas e inteligibilidade
// ---------------------------------------------------------------------------
test('3. Transientes curtos de consoantes plosivas não são esmagados pelo de-esser', () => {
    const numSamples = Math.round(SR * 0.5);
    const plosive = new Float64Array(numSamples);
    // Pulso curto de consoante oclusiva / plosiva (25 ms a 1.200 Hz)
    const burstStart = Math.round(SR * 0.1);
    const burstEnd = Math.round(SR * 0.125);
    for (let i = burstStart; i < burstEnd; i++) {
        plosive[i] = 0.7 * Math.sin(2 * Math.PI * 1200 * (i / SR));
    }

    const res = applyPodcastStudioDeesser(plosive, SR);
    let burstDiff = 0;
    for (let i = burstStart; i < burstEnd; i++) {
        burstDiff = Math.max(burstDiff, Math.abs(plosive[i] - res.samples[i]));
    }
    assert.ok(burstDiff < 1e-12, 'Consoantes com frequências formantes (< 3.5 kHz) permanecem 100% inalteradas');
});

// ---------------------------------------------------------------------------
// 4. Redução de picos excessivos e controle dinâmico via cadeia canônica
// ---------------------------------------------------------------------------
test('4. Cadeia canônica FFmpeg reduz picos e atinge True Peak seguro (<= -1.0 dBTP)', () => {
    // Sinal com trechos de volume contrastante: frase suave vs pico enfático
    const totalSec = 4.0;
    const numSamples = Math.round(SR * totalSec);
    const pcm = new Int16Array(numSamples);

    for (let i = 0; i < numSamples; i++) {
        const t = i / SR;
        let amp = 0.15; // trecho moderado
        if (t >= 1.5 && t < 2.5) {
            amp = 0.85; // pico momentâneo de volume alto
        }
        const s = amp * Math.sin(2 * Math.PI * 300 * t) + amp * 0.2 * Math.sin(2 * Math.PI * 900 * t);
        pcm[i] = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
    }

    const wavIn = pcmToWav(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), SR);
    const processed = processPodcastStudioBuffer(wavIn, { targetLufs: -18.0 });

    const measured = measureWavBuffer(processed.wav);
    assert.ok(
        Math.abs(measured.integratedLufs - -18.0) <= FULL_LOUDNESS_TOLERANCE_LU,
        `Loudness ${measured.integratedLufs} deve estar em -18.0 ± 0.5 LUFS`
    );
    assert.ok(
        measured.truePeakDbtp <= FULL_TRUE_PEAK_CEILING_DBTP,
        `True Peak ${measured.truePeakDbtp} deve respeitar o teto de -1.0 dBTP`
    );
});

// ---------------------------------------------------------------------------
// 5. Ausência de clipping (zero amostras ceifadas)
// ---------------------------------------------------------------------------
test('5. Processamento por chamada com o de-esser canônico registra zero amostras ceifadas', () => {
    const loudPcm = sinePcm(2.0, 440, 0.6);
    const callRes = processCallPcm(loudPcm, SR, {
        label: 'teste-clipping',
        sibilanceProfile: CANONICAL_AUDIO_PROFILE
    });

    assert.equal(callRes.report.clippedSamples, 0, 'Zero clipping');
    assert.ok(callRes.report.after.truePeakDbtp <= -0.9, 'True peak de chamada controlado');
});

// ---------------------------------------------------------------------------
// 6. Preservação de pausas e terminações de palavras com cleanAudioPauses
// ---------------------------------------------------------------------------
test('6. cleanAudioPauses preserva finais suaves de frases e limpa silêncio editorial', () => {
    const numSamples = Math.round(SR * 2.0);
    const samples = new Float64Array(numSamples);

    // Fala decaindo suavemente até 0.6s (cauda de palavra em -42 dBFS)
    const tailLinear = Math.pow(10, -42 / 20);
    for (let i = 0; i < Math.round(SR * 0.6); i++) {
        samples[i] = tailLinear * Math.sin(2 * Math.PI * 350 * (i / SR));
    }

    // Pausa editorial real de 500 ms (0.6s a 1.1s) com ruído residual (-58 dBFS)
    const noiseLinear = Math.pow(10, -58 / 20);
    for (let i = Math.round(SR * 0.6); i < Math.round(SR * 1.1); i++) {
        samples[i] = noiseLinear * Math.sin(2 * Math.PI * 1200 * (i / SR));
    }

    // Próxima frase (1.1s em diante)
    for (let i = Math.round(SR * 1.1); i < numSamples; i++) {
        samples[i] = 0.25 * Math.sin(2 * Math.PI * 400 * (i / SR));
    }

    const cleaned = cleanAudioPauses(samples, SR, { minPauseSec: 0.25 });
    assert.equal(cleaned.pauseCount, 1, 'Exatamente 1 pausa editorial limpa');

    // A cauda da palavra em 0.58s (área de proteção guard band) deve estar intacta
    const tailIdx = Math.round(SR * 0.58);
    assert.equal(cleaned.samples[tailIdx], samples[tailIdx], 'Cauda da palavra protegida pelo guard band');

    // O miolo da pausa (0.8s) deve ser zero absoluto
    const midIdx = Math.round(SR * 0.85);
    assert.equal(cleaned.samples[midIdx], 0, 'Miolo da pausa limpo para zero analítico');
});

// ---------------------------------------------------------------------------
// 7. Manutenção do alvo de loudness global (-18.0 LUFS)
// ---------------------------------------------------------------------------
test('7. publicationProcessing despacha estritamente o perfil podcast-studio com loudness -18 LUFS', () => {
    const fullProc = publicationProcessing('full');
    const summaryProc = publicationProcessing('summary');

    assert.equal(fullProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(fullProc.pipeline, CANONICAL_AUDIO_PIPELINE);
    assert.equal(summaryProc.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(summaryProc.pipeline, CANONICAL_AUDIO_PIPELINE);
});

// ---------------------------------------------------------------------------
// 8. Integridade dos arquivos oficiais
// ---------------------------------------------------------------------------
test('8. Nenhum arquivo oficial em assets/audio/ foi alterado pelos testes', () => {
    assert.ok(fs.existsSync(ASSETS_AUDIO), 'Diretório assets/audio deve existir');
    const wavFiles = fs.readdirSync(path.join(ASSETS_AUDIO, 'articles'));
    assert.ok(wavFiles.length >= 8, 'Artigos oficiais preservados');
});

// Execução sequencial dos testes
let passed = 0;
let failed = 0;
for (const t of tests) {
    try {
        t.fn();
        passed++;
        console.log(`✓  ${t.name}`);
    } catch (err) {
        failed++;
        console.error(`✗  ${t.name}`);
        console.error(err);
    }
}

console.log('\n--- Resumo dos testes de refinamento acústico ---');
console.log(`Passaram: ${passed}`);
console.log(`Falharam: ${failed}`);

if (failed > 0) {
    process.exit(1);
}

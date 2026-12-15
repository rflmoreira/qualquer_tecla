/**
 * Testes analíticos de uniformidade de volume, linearidade percebida e
 * proteção da fala suave do pipeline canônico podcast-studio.
 *
 * Valida especificamente os 7 casos de risco de detecção de fala ativa,
 * o comportamento de gating de pausas/silêncios e a conformidade acústica final.
 *
 * Uso: node test/article-audio-loudness-linearity.mjs
 */
import assert from 'node:assert/strict';
import {
    CANONICAL_AUDIO_PROFILE,
    CANONICAL_AUDIO_PIPELINE,
    finalizeCalls,
    processCallPcm,
    processPodcastStudioBuffer,
    publicationProcessing,
    measureActiveSpeech,
    measureCallAudio,
    measureWavBuffer,
    extractInlineAudio,
    pcmToFloat,
    floatToPcm,
    pcmToWav
} from '../scripts/article-audio/audio.mjs';

const SR = 24000;

function makeSpeechHarmonic(seconds, f0 = 180, rms = 0.1) {
    const len = Math.round(seconds * SR);
    const s = new Float64Array(len);
    for (let i = 0; i < len; i++) {
        const t = i / SR;
        const envelope = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t);
        const tone = Math.sin(2 * Math.PI * f0 * t)
                   + 0.5 * Math.sin(2 * Math.PI * f0 * 2 * t)
                   + 0.25 * Math.sin(2 * Math.PI * f0 * 3 * t);
        s[i] = tone * envelope;
    }
    let sum = 0;
    for (let i = 0; i < len; i++) sum += s[i] * s[i];
    const curRms = Math.sqrt(sum / len) || 1;
    const factor = rms / curRms;
    for (let i = 0; i < len; i++) s[i] *= factor;
    return s;
}

let passed = 0;
let total = 0;
function test(name, fn) {
    total++;
    try {
        fn();
        console.log(`✓  ${name}`);
        passed++;
    } catch (err) {
        console.error(`✗  FALHA: ${name}`);
        console.error(err);
        process.exitCode = 1;
    }
}

console.log('--- Iniciando testes de auditoria de fala ativa e linearidade TTS ---');

// ---------------------------------------------------------------------------
// Caso 1: Fala contínua suave entre -21 e -24 LUFS
// ---------------------------------------------------------------------------
test('Caso 1: fala contínua suave entre -21 e -24 LUFS é detectada e harmonizada', () => {
    // 1.2s de fala suave harmônica (RMS 0.075 -> ~ -22.5 LUFS)
    const sSuave = makeSpeechHarmonic(1.2, 185, 0.075);
    const m = measureActiveSpeech(sSuave, SR);

    assert.ok(m != null, 'measureActiveSpeech deve detectar fala suave');
    assert.ok(m.activeLufs >= -24.5 && m.activeLufs <= -20.5, `activeLufs deve estar em -21 a -24 LUFS (atual: ${m.activeLufs.toFixed(2)})`);
    assert.ok(m.activeBlocks >= 25, `deve ter capturado pelo menos 25 blocos de fala (atual: ${m.activeBlocks})`);

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sSuave).pcm, sampleRate: SR, label: 'suave-1.2s' }
    ], proc);

    const report = finalized.reports[0];
    assert.equal(report.gainDb, 0, 'montagem limpa não aplica ganho destrutivo por chunk');
    assert.equal(report.clippedSamples, 0);
});

// ---------------------------------------------------------------------------
// Caso 2: Fala muito suave próxima vs abaixo do limiar de -50 LUFS
// ---------------------------------------------------------------------------
test('Caso 2: fala muito suave próxima ao limiar é protegida; abaixo do piso é rejeitada com ganho zero', () => {
    // 2a. Fala muito suave acima do piso (RMS 0.005 -> ~ -45 LUFS)
    const sProxima = makeSpeechHarmonic(1.2, 180, 0.005);
    const mProxima = measureActiveSpeech(sProxima, SR);
    assert.ok(mProxima != null, 'fala a -45 LUFS deve ser detectada');
    assert.ok(mProxima.activeLufs < -40 && mProxima.activeLufs > -50, `deve medir nível suave entre -40 e -50 LUFS (atual: ${mProxima.activeLufs.toFixed(2)})`);

    const proc = publicationProcessing('full');
    const fProxima = finalizeCalls([
        { pcm: floatToPcm(sProxima).pcm, sampleRate: SR, label: 'muito-suave' }
    ], proc);
    assert.equal(fProxima.reports[0].gainDb, 0, 'montagem limpa não altera amostras na entrada');

    // 2b. Sinal abaixo do piso absoluto de inteligibilidade (RMS 0.0015 -> ~ -58 LUFS)
    const sAbaixoPiso = makeSpeechHarmonic(1.2, 180, 0.0015);
    const mAbaixo = measureActiveSpeech(sAbaixoPiso, SR);
    assert.equal(mAbaixo, null, 'sinal abaixo de -50 LUFS deve retornar null');

    const fAbaixo = finalizeCalls([
        { pcm: floatToPcm(sAbaixoPiso).pcm, sampleRate: SR, label: 'abaixo-piso' }
    ], proc);
    assert.equal(fAbaixo.reports[0].gainDb, 0, 'sinal abaixo do piso não pode sofrer ganho');
    assert.equal(fAbaixo.reports[0].gainReason, 'SHORT_OR_UNRELIABLE');
});

// ---------------------------------------------------------------------------
// Caso 3: Consoantes fricativas e caudas de palavras com energia baixa
// ---------------------------------------------------------------------------
test('Caso 3: gating relativo descarta cauda fraca sem distorcer o corpo da palavra', () => {
    // Vogal tônica de 300ms em nível correto (-17 LUFS / RMS 0.12)
    const sVowel = makeSpeechHarmonic(0.3, 180, 0.12);
    // Cauda de fonema/fricativa atenuada de 200ms em -42 dBFS (RMS 0.008)
    const sTail = new Float64Array(Math.round(0.2 * SR));
    for (let i = 0; i < sTail.length; i++) sTail[i] = (Math.random() * 2 - 1) * 0.008;

    const sWord = new Float64Array(sVowel.length + sTail.length);
    sWord.set(sVowel, 0);
    sWord.set(sTail, sVowel.length);

    const m = measureActiveSpeech(sWord, SR);
    assert.ok(m != null, 'palavra deve ser detectada');

    // O gating relativo deve ter descartado a cauda (-42 dBFS) e mantido a medição na vogal (~ -19 LUFS)
    assert.ok(Math.abs(m.activeLufs - -18.5) <= 1.5, `activeLufs deve refletir a vogal tônica (atual: ${m.activeLufs.toFixed(2)})`);

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sWord).pcm, sampleRate: SR, label: 'vogal-com-cauda' }
    ], proc);

    // O ganho aplicado deve ser sutil (|gain| <= 1.5 dB), impedindo que a vogal fique estridente
    assert.ok(Math.abs(finalized.reports[0].gainDb) <= 1.5, `ganho deve ser sutil (|gain| <= 1.5 dB, atual: ${finalized.reports[0].gainDb})`);
});

// ---------------------------------------------------------------------------
// Caso 4: Título falado de 400 ms cercado por 800 ms de silêncio
// ---------------------------------------------------------------------------
test('Caso 4: título de 400 ms cercado por 800 ms de silêncio não sofre hiper-amplificação', () => {
    const sTitleVoice = makeSpeechHarmonic(0.4, 180, 0.14); // ~ -17.5 LUFS
    const sTitlePadded = new Float64Array(Math.round(1.2 * SR));
    sTitlePadded.set(sTitleVoice, Math.round(0.4 * SR)); // 400ms de silêncio antes e depois

    const m = measureActiveSpeech(sTitlePadded, SR);
    assert.ok(m != null);
    // 400ms a 30ms por bloco = aprox 13 blocos
    assert.ok(m.activeBlocks >= 10 && m.activeBlocks <= 14, `deve capturar apenas as janelas de fala ativa (atual: ${m.activeBlocks})`);
    assert.ok(Math.abs(m.activeLufs - -18.0) <= 1.0, `activeLufs deve medir a voz do título (atual: ${m.activeLufs.toFixed(2)})`);

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sTitlePadded).pcm, sampleRate: SR, label: 'titulo-400ms' }
    ], proc);

    // O ganho deve ser quase nulo (|gainDb| <= 0.8 dB), provando que o silêncio não dominou a medição
    assert.ok(Math.abs(finalized.reports[0].gainDb) <= 0.8, `ganho no título deve ser transparente (atual: ${finalized.reports[0].gainDb})`);
});

// ---------------------------------------------------------------------------
// Caso 5: Fala suave seguida de fala normal e suave novamente
// ---------------------------------------------------------------------------
test('Caso 5: transição suave-normal-suave mantém consistência e respeita o alvo canônico', () => {
    const sSuave1 = makeSpeechHarmonic(2.5, 175, 0.065); // ~ -23 LUFS
    const sNormal = makeSpeechHarmonic(3.0, 185, 0.12);  // ~ -18 LUFS
    const sSuave2 = makeSpeechHarmonic(2.5, 175, 0.065); // ~ -23 LUFS

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sSuave1).pcm, sampleRate: SR, label: 'suave-1' },
        { pcm: floatToPcm(sNormal).pcm, sampleRate: SR, label: 'normal' },
        { pcm: floatToPcm(sSuave2).pcm, sampleRate: SR, label: 'suave-2' }
    ], proc);

    assert.equal(finalized.reports.length, 3);
    assert.equal(finalized.reports[0].gainDb, 0, 'montagem limpa mantém amostras originais');
    assert.equal(finalized.reports[1].gainDb, 0, 'montagem limpa mantém amostras originais');
    assert.equal(finalized.reports[2].gainDb, 0, 'montagem limpa mantém amostras originais');

    const wav = processPodcastStudioBuffer(pcmToWav(finalized.pcm, SR), { targetLufs: -18.0 }).wav;
    const meas = measureWavBuffer(wav);

    assert.ok(Math.abs(meas.integratedLufs - -18.0) <= 0.5, `loudness global deve estar em -18 LUFS (atual: ${meas.integratedLufs})`);
    assert.ok(meas.truePeakDbtp <= -1.0, `true peak deve respeitar o teto de -1.0 dBTP (atual: ${meas.truePeakDbtp})`);
});

// ---------------------------------------------------------------------------
// Caso 6: Respiração isolada, ruído de fundo e silêncio real
// ---------------------------------------------------------------------------
test('Caso 6: respiração isolada, ruído de fundo e silêncio puro recebem ganho zero', () => {
    // 6a. Respiração isolada de 300ms a -54 dBFS
    const sResp = new Float64Array(Math.round(0.8 * SR));
    for (let i = 0; i < Math.round(0.3 * SR); i++) {
        sResp[Math.round(0.2 * SR) + i] = (Math.random() * 2 - 1) * 0.002;
    }
    assert.equal(measureActiveSpeech(sResp, SR), null, 'respiração isolada não pode ser classificada como fala ativa');

    // 6b. Ruído de fundo contínuo a -60 dBFS
    const sNoise = new Float64Array(Math.round(0.8 * SR));
    for (let i = 0; i < sNoise.length; i++) sNoise[i] = (Math.random() * 2 - 1) * 0.001;
    assert.equal(measureActiveSpeech(sNoise, SR), null, 'ruído contínuo não pode ser classificado como fala ativa');

    // 6c. Silêncio absoluto
    const sSilence = new Float64Array(Math.round(0.8 * SR));
    assert.equal(measureActiveSpeech(sSilence, SR), null, 'silêncio puro deve retornar null');

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sResp).pcm, sampleRate: SR, label: 'respiracao' },
        { pcm: floatToPcm(sNoise).pcm, sampleRate: SR, label: 'ruido' },
        { pcm: floatToPcm(sSilence).pcm, sampleRate: SR, label: 'silencio' }
    ], proc);

    for (const report of finalized.reports) {
        assert.equal(report.gainDb, 0, `bloco ${report.label} deve ter ganho estritamente 0 dB`);
        assert.equal(report.gainReason, 'SHORT_OR_UNRELIABLE');
    }
});

// ---------------------------------------------------------------------------
// Caso 7: Segmentos curtos com níveis diferentes na montagem limpa
// ---------------------------------------------------------------------------
test('Caso 7: segmentos curtos com níveis distintos são montados com integridade e preservação de amostras', () => {
    const sCurtoModerado = makeSpeechHarmonic(1.2, 190, 0.09); // ~ -21 LUFS
    const sCurtoExtremo = makeSpeechHarmonic(1.2, 190, 0.025); // ~ -32 LUFS

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sCurtoModerado).pcm, sampleRate: SR, label: 'curto-moderado' },
        { pcm: floatToPcm(sCurtoExtremo).pcm, sampleRate: SR, label: 'curto-extremo' }
    ], proc);

    const rModerado = finalized.reports[0];
    assert.equal(rModerado.gainDb, 0, 'montagem limpa não aplica ganho por chunk');
    assert.equal(rModerado.clippedSamples, 0, 'zero clipping');

    const rExtremo = finalized.reports[1];
    assert.equal(rExtremo.gainDb, 0, 'montagem limpa não aplica ganho por chunk');
    assert.equal(rExtremo.clippedSamples, 0, 'zero clipping');
});

// ---------------------------------------------------------------------------
// Caso 8: Preservação de teto de True Peak e ausência de clipping
// ---------------------------------------------------------------------------
test('Caso 8: inteligibilidade vocal e picos transitórios respeitam teto rígido de -1.0 dBTP', () => {
    const sTransient = makeSpeechHarmonic(3.0, 180, 0.15);
    sTransient[Math.round(0.5 * SR)] = 0.95;
    sTransient[Math.round(1.5 * SR)] = -0.98;

    const proc = publicationProcessing('full');
    const finalized = finalizeCalls([
        { pcm: floatToPcm(sTransient).pcm, sampleRate: SR, label: 'transientes' }
    ], proc);

    const studioWav = processPodcastStudioBuffer(pcmToWav(finalized.pcm, SR), { targetLufs: -18.0 }).wav;
    const cert = measureWavBuffer(studioWav);

    assert.ok(cert.samplePeakDbfs < 0, 'Zero clipping de sample peak');
    assert.ok(cert.truePeakDbtp <= -1.0, `True peak ${cert.truePeakDbtp} deve ser <= -1.0 dBTP`);
});

console.log(`\n--- Resumo dos testes de fala ativa e linearidade ---`);
console.log(`Passaram: ${passed}`);
console.log(`Falharam: ${total - passed}`);

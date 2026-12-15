/**
 * test/article-audio-pronunciation-and-outro.mjs
 * 
 * Suíte de testes determinísticos para validação cirúrgica de:
 * 1. Preparação fonética contextual de "progressão" / "progressões" (sem pausas de hífen).
 * 2. Preservação de palavras correlatas do português com 'ss' (necessário, acesso, sessenta, assista).
 * 3. Preparação fonética contextual de "Rock in Rio" (preservação do português brasileiro).
 * 4. Inclusão exata de 750 ms de padding (EDITORIAL_OUTRO_PAUSE_MS) em assembleRawChunks e assembleNonDestructiveWav.
 * 5. Prevenção estrita de padding duplicado (hasTrailingDigitalSilence).
 * 6. Proteção ampliada da cauda acústica final (guardTrailing = 250 ms) em cleanAudioPauses.
 * 7. Compatibilidade simétrica entre os caminhos de montagem de áudio.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    EDITORIAL_OUTRO_PAUSE_MS,
    normalizeForSpeech,
    applySpeechLexicon,
    GLOBAL_SPEECH_LEXICON
} from '../scripts/article-audio/speech.mjs';
import {
    assembleRawChunks,
    assembleNonDestructiveWav,
    cleanAudioPauses,
    hasTrailingDigitalSilence,
    extractInlineAudio,
    pcmToWav
} from '../scripts/article-audio/audio.mjs';

const SR = 24000;

function sinePcm(durationSec, freq = 440, amp = 0.3, sampleRate = SR) {
    const totalSamples = Math.round(durationSec * sampleRate);
    const buf = Buffer.alloc(totalSamples * 2);
    for (let i = 0; i < totalSamples; i++) {
        const val = Math.round(amp * 32767 * Math.sin((2 * Math.PI * freq * i) / sampleRate));
        buf.writeInt16LE(val, i * 2);
    }
    return buf;
}

// -----------------------------------------------------------------------------
// 1. Pronúncia homologada de "progressão" e "progressões"
// -----------------------------------------------------------------------------
test('1. Pronúncia homologada: "progressão" e "progressões" recebem ortoépia sem hífens e com capitalização preservada no fluxo normal', () => {
    // Confirmação de que a regra está homologada
    const rule = GLOBAL_SPEECH_LEXICON.find((r) => r.id === 'progressao-fonetica');
    assert.ok(rule, 'Regra progressao-fonetica deve existir no léxico');
    assert.equal(rule.homologated, true, 'Regra progressao-fonetica deve estar homologada (true)');

    // Singular minúsculo no fluxo normal de produção (sem includeExperimental)
    const s1 = normalizeForSpeech('O modo traz sistemas de progressão próprios.');
    assert.equal(s1, 'O modo traz sistemas de progreção próprios.');

    // Singular maiúsculo
    const s2 = normalizeForSpeech('Progressão, itens e poderes antigos.');
    assert.equal(s2, 'Progreção, itens e poderes antigos.');

    // Plural minúsculo
    const s3 = normalizeForSpeech('As novas progressões de nível e temporada.');
    assert.equal(s3, 'As novas progreções de nível e temporada.');

    // Plural maiúsculo
    const s4 = normalizeForSpeech('Progressões de temporada do Classic.');
    assert.equal(s4, 'Progreções de temporada do Classic.');

    // Não deve conter hífens adicionados artificialmente
    assert.ok(!s1.includes('pro-gres-são'), 'Não deve conter quebras artificiais de hífen');
    assert.ok(!s2.includes('Pro-gres-são'), 'Não deve conter quebras artificiais de hífen');
});

// -----------------------------------------------------------------------------
// 2. Preservação estrita de palavras correlatas do português com 'ss'
// -----------------------------------------------------------------------------
test('2. Preservação de palavras correlatas: "necessário", "acesso", "sessenta", "assista" permanecem 100% inalteradas', () => {
    const words = [
        'necessário',
        'acesso',
        'sessenta',
        'assista',
        'excesso',
        'profissionais',
        'possível',
        'dezesseis',
        'passo',
        'ultrapassou',
        'transmissão',
        'discussões',
        'impressão',
        'repercussão'
    ];

    for (const w of words) {
        assert.equal(
            normalizeForSpeech(w, { includeExperimental: true }),
            w,
            `Palavra correlata com 'ss' "${w}" foi corrompida`
        );
    }

    const sentence = 'Para ter acesso às minimissões e assistir à transmissão, é necessário dar mais um passo.';
    assert.equal(
        normalizeForSpeech(sentence, { includeExperimental: true }),
        sentence,
        'Frase com múltiplos termos com "ss" deve permanecer intacta'
    );
});

// -----------------------------------------------------------------------------
// 3. Pronúncia homologada contextual de "Rock in Rio"
// -----------------------------------------------------------------------------
test('3. Pronúncia homologada: "Rock in Rio" recebe adaptação para voz PT-BR no fluxo normal e preserva "Rio" isolado', () => {
    // Confirmação de que a regra está homologada
    const rule = GLOBAL_SPEECH_LEXICON.find((r) => r.id === 'rock-in-rio');
    assert.ok(rule, 'Regra rock-in-rio deve existir no léxico');
    assert.equal(rule.homologated, true, 'Regra rock-in-rio deve estar homologada (true)');

    // Em título no fluxo normal de produção (sem includeExperimental)
    const t1 = normalizeForSpeech('Rock in Rio 2026: programação e ingressos');
    assert.ok(t1.includes('Róque in Rio'), 'Deve ancorar início fonético em português para evitar pronúncia americana de Rio');

    // Em parágrafo corrido
    const t2 = normalizeForSpeech('O Rock in Rio abre seus portões às 14h na Barra da Tijuca.');
    assert.ok(t2.includes('Róque in Rio'), 'Deve aplicar a preparação contextual dentro de frases');
    assert.ok(t2.includes('quatorze horas'), 'Deve preservar demais etapas de normalização');

    // Topônimo "Rio" isolado ou composto independente permanece intacto
    const t3 = normalizeForSpeech('A Cidade Maravilhosa no Rio de Janeiro e o Grande Rio.');
    assert.equal(t3, 'A Cidade Maravilhosa no Rio de Janeiro e o Grande Rio.');
});

// -----------------------------------------------------------------------------
// 3.1. Pronúncia homologada de "perigosa": ortoépia peri-gosa sem distorção
// -----------------------------------------------------------------------------
test('3.1. Pronúncia homologada: "perigosa" recebe ortoépia peri-gosa sem corromper palavras correlatas', () => {
    // Confirmação de que a regra está homologada
    const rule = GLOBAL_SPEECH_LEXICON.find((r) => r.id === 'perigosa-ortoepia');
    assert.ok(rule, 'Regra perigosa-ortoepia deve existir no léxico');
    assert.equal(rule.homologated, true, 'Regra perigosa-ortoepia deve estar homologada (true)');

    // Minúsculo em frase editorial de Chernobyl
    const s1 = normalizeForSpeech('características do projeto tornaram a situação ainda mais perigosa.');
    assert.equal(s1, 'características do projeto tornaram a situação ainda mais peri-gosa.');

    // Maiúsculo no início de sentença
    const s2 = normalizeForSpeech('Perigosa operação foi conduzida em Chernobyl.');
    assert.equal(s2, 'Peri-gosa operação foi conduzida em Chernobyl.');

    // Preservação estrita de radicais e palavras correlatas da língua portuguesa
    const correlatas = [
        'perigo',
        'perigos',
        'perigoso',
        'perigosos',
        'perigosamente',
        'imperioso',
        'preguiça'
    ];
    for (const w of correlatas) {
        assert.equal(
            normalizeForSpeech(w, { includeExperimental: true }),
            w,
            `Palavra correlata "${w}" não deve ser alterada pela regra de perigosa`
        );
    }

    // Idempotência da normalização
    const input = 'Uma situação perigosa no reator.';
    const once = normalizeForSpeech(input);
    const twice = normalizeForSpeech(once);
    assert.equal(twice, once, 'A normalização fonética deve ser idempotente');
});

// -----------------------------------------------------------------------------
// 4. Inclusão exata de 750 ms de padding (EDITORIAL_OUTRO_PAUSE_MS)
// -----------------------------------------------------------------------------
test('4. Inclusão exata de 750 ms de padding na montagem de áudio', () => {
    assert.equal(EDITORIAL_OUTRO_PAUSE_MS, 750);
    const expectedOutroSamples = Math.round((750 / 1000) * SR); // 18000 amostras
    const expectedOutroBytes = expectedOutroSamples * 2; // 36000 bytes

    const tone = sinePcm(1.0, 440, 0.4, SR); // 24000 amostras = 48000 bytes

    // 4.1 Teste em assembleRawChunks
    const rawResult = assembleRawChunks(
        [{ pcm: tone, sampleRate: SR, label: 'bloco-unico' }],
        { outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS }
    );
    assert.equal(rawResult.pcm.length, tone.length + expectedOutroBytes);

    // Amostras de fala nos primeiros tone.length bytes permanecem idênticas bit a bit
    assert.equal(rawResult.pcm.subarray(0, tone.length).equals(tone), true);

    // Amostras da cauda (últimos 36000 bytes) são estritamente silêncio digital analítico (zero)
    const tailRaw = rawResult.pcm.subarray(tone.length);
    for (let i = 0; i < tailRaw.length; i += 2) {
        assert.equal(tailRaw.readInt16LE(i), 0);
    }

    // 4.2 Teste em assembleNonDestructiveWav
    const nonDestResult = assembleNonDestructiveWav(
        [{ pcm: tone, sampleRate: SR, channels: 1, bitsPerSample: 16, label: 'bloco-unico' }],
        { expectedSampleRate: SR, outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS }
    );
    assert.equal(nonDestResult.pcm.length, tone.length + expectedOutroBytes);
    assert.equal(nonDestResult.pcm.subarray(0, tone.length).equals(tone), true);

    const tailNonDest = nonDestResult.pcm.subarray(tone.length);
    for (let i = 0; i < tailNonDest.length; i += 2) {
        assert.equal(tailNonDest.readInt16LE(i), 0);
    }
});

// -----------------------------------------------------------------------------
// 5. Prevenção de padding duplicado entre assembleRawChunks e assembleNonDestructiveWav
// -----------------------------------------------------------------------------
test('5. Prevenção estrita de padding duplicado: hasTrailingDigitalSilence detecta cauda e impede adição repetida', () => {
    const tone = sinePcm(1.0, 440, 0.4, SR);
    const expectedOutroSamples = Math.round((750 / 1000) * SR);
    const silenceBuf = Buffer.alloc(expectedOutroSamples * 2);

    // Buffer que já contém o padding de 750 ms
    const alreadyPadded = Buffer.concat([tone, silenceBuf]);
    assert.equal(hasTrailingDigitalSilence(alreadyPadded, SR, 700), true);
    assert.equal(hasTrailingDigitalSilence(tone, SR, 700), false);

    // assembleRawChunks com buffer já acolchoado não duplica
    const rawRes = assembleRawChunks(
        [{ pcm: alreadyPadded, sampleRate: SR }],
        { outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS }
    );
    assert.equal(rawRes.pcm.length, alreadyPadded.length, 'assembleRawChunks não deve duplicar o padding');

    // assembleNonDestructiveWav com buffer já acolchoado não duplica
    const nonDestRes = assembleNonDestructiveWav(
        [{ pcm: alreadyPadded, sampleRate: SR, channels: 1, bitsPerSample: 16 }],
        { expectedSampleRate: SR, outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS }
    );
    assert.equal(nonDestRes.pcm.length, alreadyPadded.length, 'assembleNonDestructiveWav não deve duplicar o padding');
});

// -----------------------------------------------------------------------------
// 6. Proteção da cauda acústica final em cleanAudioPauses (250 ms)
// -----------------------------------------------------------------------------
test('6. cleanAudioPauses protege 250 ms de cauda final antes de aplicar rampa e silêncio analítico', () => {
    const totalSec = 2.0;
    const numSamples = Math.round(totalSec * SR);
    const samples = new Float64Array(numSamples);

    // Fala ativa até 1.0s (-20 dBFS)
    const speechEndSample = Math.round(1.0 * SR);
    for (let i = 0; i < speechEndSample; i++) {
        samples[i] = 0.1 * Math.sin((2 * Math.PI * 400 * i) / SR);
    }

    // Decaimento de reverberação / sala entre 1.0s e 1.20s (-48 dBFS)
    const decayEndSample = Math.round(1.20 * SR);
    const decayAmp = Math.pow(10, -48 / 20);
    for (let i = speechEndSample; i < decayEndSample; i++) {
        samples[i] = decayAmp * Math.sin((2 * Math.PI * 300 * i) / SR);
    }

    // Ruído residual de fundo abaixo do piso (-60 dBFS) até o fim (1.20s a 2.0s)
    const floorAmp = Math.pow(10, -60 / 20);
    for (let i = decayEndSample; i < numSamples; i++) {
        samples[i] = floorAmp * Math.sin((2 * Math.PI * 800 * i) / SR);
    }

    const cleaned = cleanAudioPauses(samples, SR);

    // Ponto a 100 ms após o fim da fala ativa (1.10s) — deve estar 100% INTACTO pela margem de 250 ms
    const check1 = Math.round(1.10 * SR);
    assert.equal(
        cleaned.samples[check1],
        samples[check1],
        'A reverberação / cauda vocal a 100ms pós-fala deve permanecer intocada'
    );

    // Ponto a 200 ms após o início do piso silencioso (1.40s) — deve estar limpo para silêncio analítico (0)
    const check2 = Math.round(1.55 * SR);
    assert.equal(
        cleaned.samples[check2],
        0,
        'O ruído residual posterior à margem de proteção e rampa deve ser silêncio digital absoluto'
    );

    // O comprimento total de amostras não é reduzido (sem cortes físicos de buffer)
    assert.equal(cleaned.samples.length, samples.length);
});

// -----------------------------------------------------------------------------
// 7. Não alteração de pausas entre blocos intermediários
// -----------------------------------------------------------------------------
test('7. Pausas intermediárias entre blocos editoriais permanecem estritamente controladas por pauseAfterMs', () => {
    const tone1 = sinePcm(0.5, 440, 0.3, SR);
    const tone2 = sinePcm(0.5, 880, 0.3, SR);

    const segs = [
        { pcm: tone1, sampleRate: SR, channels: 1, bitsPerSample: 16, pauseAfterMs: 150 },
        { pcm: tone2, sampleRate: SR, channels: 1, bitsPerSample: 16, pauseAfterMs: 0 }
    ];

    const result = assembleNonDestructiveWav(segs, {
        expectedSampleRate: SR,
        outroPauseMs: EDITORIAL_OUTRO_PAUSE_MS
    });

    const expectedInterPauseSamples = Math.round((150 / 1000) * SR); // 3600 amostras
    const expectedOutroSamples = Math.round((750 / 1000) * SR); // 18000 amostras
    const expectedTotal = tone1.length + (expectedInterPauseSamples * 2) + tone2.length + (expectedOutroSamples * 2);

    assert.equal(result.pcm.length, expectedTotal);
});

// -----------------------------------------------------------------------------
// 8. Pronúncia homologada de Jota Quest (homologated: true) e isolamento
// -----------------------------------------------------------------------------
test('8. Pronúncia homologada jota-quest: aplica Jota Cuésti no fluxo normal e preserva isolamento de palavras', () => {
    const rule = GLOBAL_SPEECH_LEXICON.find((r) => r.id === 'jota-quest');
    assert.ok(rule, 'Regra jota-quest deve existir no léxico');
    assert.equal(rule.homologated, true, 'Regra jota-quest deve estar homologada (true)');

    // No fluxo normal de produção (sem includeExperimental), aplica Jota Cuésti preservando capitalização
    assert.equal(
        normalizeForSpeech('A banda Jota Quest fará um show.'),
        'A banda Jota Cuésti fará um show.'
    );
    assert.equal(
        normalizeForSpeech('Jota Quest.'),
        'Jota Cuésti.'
    );
    assert.equal(
        normalizeForSpeech('jota quest em minúsculo'),
        'jota cuésti em minúsculo'
    );
    assert.equal(
        normalizeForSpeech('JOTA QUEST EM MAIÚSCULO'),
        'JOTA CUÉSTI EM MAIÚSCULO'
    );

    // Isolamento estrito: não afeta Quest ou Jota isolados nem outros títulos
    assert.equal(
        normalizeForSpeech('A quest principal do jogo.'),
        'A quest principal do jogo.'
    );
    assert.equal(
        normalizeForSpeech('A letra jota no alfabeto.'),
        'A letra jota no alfabeto.'
    );
    assert.equal(
        normalizeForSpeech('O desenho Jonny Quest marcou época.'),
        'O desenho Jonny Quest marcou época.'
    );
    assert.equal(
        normalizeForSpeech('O RPG Dragon Quest continua clássico.'),
        'O RPG Dragon Quest continua clássico.'
    );
});

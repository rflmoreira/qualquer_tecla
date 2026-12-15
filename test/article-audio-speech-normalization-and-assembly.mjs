/**
 * Suíte de testes: Normalização Fonética Contextual e Montagem Não Destrutiva de Áudio.
 *
 * Cobre:
 * 1. Normalização Fonética Contextual (ptbr-speech-normalize.mjs):
 *    - Acrônimo IA: positivo (IA -> I.A.) vs. negativo (ele ia, aliança, baiano).
 *    - Plurais de siglas (UIs -> U-Is, APIs -> A. P. I. s, CPUs, GPUs, LLMs, AGIs).
 *    - Siglas singulares (UI -> U.I., BRT -> B.R.T., API -> A.P.I., GPU -> G.P.U.).
 *    - Hipóteses fonéticas contextuais (Pantheon, Logorhythms, Ken Liu, Cixin Liu, hard sci-fi).
 *    - Proteção contra falsos positivos (pantanal, logaritmo, keniano).
 *    - Espaçamento de parênteses e pontuações editoriais.
 *    - Simetria Resumo vs. Matéria Completa.
 *    - Generalização multi-artigo (Rock in Rio, Warp Code, Exoplaneta).
 * 2. Montagem Não Destrutiva (call-audio.mjs):
 *    - Preservação bit a bit do PCM de segmentos certificados (Baseline de Áudio Certificado real).
 *    - Rejeição de incompatibilidade de formato (sample rate, canais, bit depth).
 *    - Rejeição de divergência de SHA-256 prévia e detecção pós-montagem.
 *    - Medição de Loudness transparente sem alteração destrutiva de amostras.
 *    - Validação de Full WAV com segmentos certificados.
 * 3. Integração com Manifesto e CLI (cli.mjs):
 *    - Validação prévia de manifesto (loadAndValidateCertifiedManifest).
 *    - Síntese seletiva poupando cotas (synthesizeFullWithManifest).
 *
 * Execução: node test/article-audio-speech-normalization-and-assembly.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
    normalizeForSpeech,
    replaceAcronyms,
    normalizePunctuationSpacing
} from '../scripts/article-audio/speech.mjs';
import {
    buildFullScript,
    buildSummaryScript
} from '../scripts/article-audio/speech.mjs';
import {
    assembleNonDestructiveWav,
    extractInlineAudio,
    pcmToWav,
    validateFullWav,
    CANONICAL_AUDIO_PROFILE
} from '../scripts/article-audio/audio.mjs';
import {
    loadAndValidateCertifiedManifest,
    synthesizeFullWithManifest
} from '../scripts/article-audio/cli.mjs';
import { sinePcm, sha256 } from './_audio-test-helper.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CERTIFIED_BASELINE_BRAIN_PATH = path.join(ROOT, 'assets/audio/articles/pantheon-serie-netflix-consciencia-digital-ia/summary.wav');
const CERTIFIED_BASELINE_EXPECTED_SHA = '35308d77ab83a460523045df7c0cad24e32c2f1a0783b337df74654ee0d20275';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// ============================================================================
// BLOCO 1: Normalização Fonética Contextual (ptbr-speech-normalize.mjs)
// ============================================================================

test('Acrônimo IA (positivo): converte IA isolado em maiúsculas para I.A.', () => {
    assert.equal(
        normalizeForSpeech('A série cruza temas de IA e robótica.'),
        'A série cruza temas de I.A. e robótica.'
    );
    assert.equal(
        normalizeForSpeech('Modelos de IA generativa avançaram.'),
        'Modelos de I.A. generativa avançaram.'
    );
    assert.equal(
        normalizeForSpeech('O futuro da IA no Brasil.'),
        'O futuro da I.A. no Brasil.'
    );
});

test('Acrônimo IA (negativo): preserva o verbo ir e subpalavras sem alteração', () => {
    // Verbo ir no passado imperfeito
    assert.equal(
        normalizeForSpeech('Ele não sabia se ia ou se ficava.'),
        'Ele não sabia se ia ou se ficava.'
    );
    assert.equal(
        normalizeForSpeech('Quem ia até lá não voltava mais.'),
        'Quem ia até lá não voltava mais.'
    );
    // Subpalavras contendo a sequência 'ia'
    assert.equal(
        normalizeForSpeech('A aliança foi firmada pelo povo baiano.'),
        'A aliança foi firmada pelo povo baiano.'
    );
    assert.equal(
        normalizeForSpeech('A sessão inicia diariamente às 14h.'),
        'A sessão inicia diariamente às quatorze horas.'
    );
});

test('Plurais de siglas com s minúsculo: UIs, APIs, CPUs, GPUs, LLMs, AGIs', () => {
    assert.equal(
        normalizeForSpeech('Uploaded Intelligences, ou UIs.'),
        'Uploaded Intelligences, ou U-Is.'
    );
    assert.equal(
        normalizeForSpeech('Integração com APIs RESTful.'),
        'Integração com A. P. I. s RESTful.'
    );
    assert.equal(
        normalizeForSpeech('Servidores equipados com CPUs e GPUs de ponta.'),
        'Servidores equipados com C. P. U. s e G. P. U. s de ponta.'
    );
    assert.equal(
        normalizeForSpeech('Treinamento avançado de LLMs e AGIs.'),
        'Treinamento avançado de L. L. M. s e A. G. I. s.'
    );
});

test('Siglas técnicas no singular: UI, BRT, API, GPU', () => {
    assert.equal(
        normalizeForSpeech('O design da UI foi aprimorado.'),
        'O design da U.I. foi aprimorado.'
    );
    assert.equal(
        normalizeForSpeech('O transporte via BRT estará disponível.'),
        'O transporte via B.R.T. estará disponível.'
    );
    assert.equal(
        normalizeForSpeech('Acesso público via API oficial.'),
        'Acesso público via A.P.I. oficial.'
    );
    assert.equal(
        normalizeForSpeech('Renderização acelerada por GPU.'),
        'Renderização acelerada por G.P.U..'
    );
});

test('Hipóteses fonéticas de respelling e correspondência case-insensitive (GLOBAL_SPEECH_LEXICON)', () => {
    // 1. Capitalizações variadas de Pantheon
    assert.equal(
        normalizeForSpeech('Pantheon é uma animação aclamada.'),
        'Pânteon é uma animação aclamada.'
    );
    assert.equal(
        normalizeForSpeech('A série pantheon estreou na Netflix.'),
        'A série Pânteon estreou na Netflix.'
    );
    assert.equal(
        normalizeForSpeech('O universo ficcional de PANTHEON.'),
        'O universo ficcional de Pânteon.'
    );
    assert.equal(
        normalizeForSpeech('Por que Pantheon merece atenção?'),
        'Por que Pânteon merece atenção?'
    );

    // 2. Preservação verbatim de termos estrangeiros sob a STYLE_DIRECTIVE (ex: Logorhythms)
    assert.equal(
        normalizeForSpeech('A misteriosa empresa Logorhythms.'),
        'A misteriosa empresa Logorhythms.'
    );
    assert.equal(
        normalizeForSpeech('A conspiração da empresa logorhythms.'),
        'A conspiração da empresa logorhythms.'
    );
    assert.equal(
        normalizeForSpeech('Baseado nos contos premiados de Ken Liu.'),
        'Baseado nos contos premiados de Ken Liú.'
    );
    assert.equal(
        normalizeForSpeech('Ele traduziu a obra de Cixin Liu no ocidente.'),
        'Ele traduziu a obra de Tsi-xín Liú no ocidente.'
    );
    assert.equal(
        normalizeForSpeech('Uma narrativa densa de hard sci-fi contemporânea.'),
        'Uma narrativa densa de hard sai-fai contemporânea.'
    );
});

test('Preservação estrita de perguntas interrogativas com ?', () => {
    const q1 = 'O que resta de alma, identidade ou dignidade quando o corpo deixa de ser o contêiner obrigatório da experiência humana?';
    assert.equal(normalizeForSpeech(q1), q1);

    const q2 = '• Se uma cópia digital pensa e sente, ela é “a mesma pessoa” — ou apenas um arquivo sofisticado?';
    assert.equal(normalizeForSpeech(q2), q2);

    const q3 = '• Quem detém a propriedade de uma consciência carregada: a família, a empresa, o Estado?';
    assert.ok(normalizeForSpeech(q3).endsWith('o Estado?'));
});

test('Proteção contra falsos positivos fonéticos em palavras do português', () => {
    assert.equal(
        normalizeForSpeech('A preservação da fauna no pantanal mato-grossense.'),
        'A preservação da fauna no pantanal mato-grossense.'
    );
    assert.equal(
        normalizeForSpeech('O cálculo do logaritmo natural na computação.'),
        'O cálculo do logaritmo natural na computação.'
    );
    assert.equal(
        normalizeForSpeech('O corredor keniano venceu a maratona.'),
        'O corredor keniano venceu a maratona.'
    );
});

test('Espaçamento de parênteses e pontuações (normalizePunctuationSpacing)', () => {
    assert.equal(
        normalizeForSpeech('inteligências transferidas ( Uploaded Intelligences, ou UIs ) para a nuvem.'),
        'inteligências transferidas (Uploaded Intelligences, ou U-Is) para a nuvem.'
    );
    assert.equal(
        normalizeForSpeech('plataforma de IA ( modelo generativo ) em teste.'),
        'plataforma de I.A. (modelo generativo) em teste.'
    );
});

test('Simetria Resumo vs. Matéria Completa: consistência de termos normalizados', () => {
    const rawContent = 'Pantheon acompanha UIs criadas pela Logorhythms com IA avançada. Obra de Ken Liu e Cixin Liu em hard sci-fi.';
    const summaryScript = buildSummaryScript(rawContent);
    const fullScript = buildFullScript({
        title: 'Pantheon',
        subtitle: 'Série de hard sci-fi',
        content: `<p>${rawContent}</p>`
    });

    // Ambas as rotinas devem aplicar idêntica substituição fonética e contextual
    assert.ok(summaryScript.text.includes('Pânteon'));
    assert.ok(summaryScript.text.includes('U-Is'));
    assert.ok(summaryScript.text.includes('Logorhythms'));
    assert.ok(summaryScript.text.includes('I.A.'));
    assert.ok(summaryScript.text.includes('Ken Liú'));
    assert.ok(summaryScript.text.includes('Tsi-xín Liú'));
    assert.ok(summaryScript.text.includes('hard sai-fai'));

    assert.ok(fullScript.text.includes('Pânteon'));
    assert.ok(fullScript.text.includes('U-Is'));
    assert.ok(fullScript.text.includes('Logorhythms'));
    assert.ok(fullScript.text.includes('I.A.'));
    assert.ok(fullScript.text.includes('Ken Liú'));
    assert.ok(fullScript.text.includes('Tsi-xín Liú'));
    assert.ok(fullScript.text.includes('hard sai-fai'));
});

test('Generalização multi-artigo: Rock in Rio, Warp Code e Exoplaneta', () => {
    // 1. Rock in Rio
    const rirText = 'Os portões do Rock in Rio abrem às 14h. O transporte expresso via BRT funcionará até as 4h.';
    const rirNorm = normalizeForSpeech(rirText);
    assert.ok(rirNorm.includes('quatorze horas'));
    assert.ok(rirNorm.includes('B.R.T.'));
    assert.ok(rirNorm.includes('quatro horas'));

    // 2. Warp Code
    const warpText = 'O Warp Code expõe APIs para orquestrar agentes autônomos de IA em clusters de GPUs.';
    const warpNorm = normalizeForSpeech(warpText);
    assert.ok(warpNorm.includes('A. P. I. s'));
    assert.ok(warpNorm.includes('I.A.'));
    assert.ok(warpNorm.includes('G. P. U. s'));

    // 3. Exoplaneta
    const exoText = 'Observações conduzidas pelo telescópio espacial James Webb revelaram a atmosfera do exoplaneta em 15/04/2026.';
    const exoNorm = normalizeForSpeech(exoText);
    assert.ok(exoNorm.includes('quinze de abril de dois mil e vinte e seis'));
    assert.ok(exoNorm.includes('James Webb'));
});

// ============================================================================
// BLOCO 2: Montagem Não Destrutiva de Áudio (call-audio.mjs)
// ============================================================================

test('Preservação bit a bit do PCM do Baseline de Áudio Certificado real na montagem não destrutiva', () => {
    assert.ok(fs.existsSync(CERTIFIED_BASELINE_BRAIN_PATH), 'Arquivo do Baseline de Áudio Certificado deve existir no repositório');
    const baselineWav = fs.readFileSync(CERTIFIED_BASELINE_BRAIN_PATH);
    const baselineSha = createHash('sha256').update(baselineWav).digest('hex');
    assert.equal(baselineSha, CERTIFIED_BASELINE_EXPECTED_SHA, 'SHA-256 do arquivo Baseline Certificado deve coincidir exatamente');

    const parsedC = extractInlineAudio(baselineWav);
    assert.equal(parsedC.sampleRate, 24000);
    assert.equal(parsedC.channels, 1);
    assert.equal(parsedC.bitsPerSample, 16);
    const originalPcmSha = createHash('sha256').update(parsedC.pcm).digest('hex');

    // Segmentos sintéticos adjacentes (24kHz mono 16-bit)
    const seg1Pcm = sinePcm(1.5, 300, 0.5, 24000);
    const seg3Pcm = sinePcm(2.0, 500, 0.4, 24000);

    const segments = [
        { pcm: seg1Pcm, sampleRate: 24000, channels: 1, bitsPerSample: 16, label: 'Introdução' },
        {
            wav: baselineWav,
            certified: true,
            expectedSha256: CERTIFIED_BASELINE_EXPECTED_SHA,
            label: 'Trailer Baseline de Áudio Certificado'
        },
        { pcm: seg3Pcm, sampleRate: 24000, channels: 1, bitsPerSample: 16, label: 'Encerramento' }
    ];

    const result = assembleNonDestructiveWav(segments, { expectedSampleRate: 24000 });
    assert.ok(result.wav && result.wav.length > baselineWav.length);
    assert.equal(result.sampleRate, 24000);
    assert.equal(result.certifiedAudits.length, 1);

    const audit = result.certifiedAudits[0];
    assert.equal(audit.match, true);
    assert.equal(audit.offsetStart, seg1Pcm.length);
    assert.equal(audit.lengthBytes, parsedC.pcm.length);

    // Extração direta da fatia do WAV final montado
    const extractedPcm = result.pcm.subarray(audit.offsetStart, audit.offsetStart + audit.lengthBytes);
    const extractedSha = createHash('sha256').update(extractedPcm).digest('hex');
    assert.equal(extractedSha, originalPcmSha, 'PCM do Baseline de Áudio Certificado extraído deve ter hash idêntico');

    // Comparação de zero bytes alterados (amostra por amostra)
    let diffCount = 0;
    for (let i = 0; i < parsedC.pcm.length; i++) {
        if (extractedPcm[i] !== parsedC.pcm[i]) diffCount++;
    }
    assert.equal(diffCount, 0, 'Zero bytes alterados no PCM do Baseline de Áudio Certificado');
});

test('Rejeição estrita de incompatibilidade de formato (TTS_FORMAT_INCOMPATIBLE)', () => {
    // 1. Sample rate divergente (44100 != 24000)
    assert.throws(
        () => {
            assembleNonDestructiveWav([
                { pcm: Buffer.alloc(48000), sampleRate: 44100, channels: 1, bitsPerSample: 16 }
            ], { expectedSampleRate: 24000 });
        },
        (err) => err.message === 'TTS_FORMAT_INCOMPATIBLE' && err.detail.includes('Sample rate divergente')
    );

    // 2. Canais estéreo (2 != 1)
    assert.throws(
        () => {
            assembleNonDestructiveWav([
                { pcm: Buffer.alloc(48000), sampleRate: 24000, channels: 2, bitsPerSample: 16 }
            ], { expectedSampleRate: 24000 });
        },
        (err) => err.message === 'TTS_FORMAT_INCOMPATIBLE' && err.detail.includes('Canais divergentes')
    );

    // 3. Profundidade de bits divergente (24-bit != 16-bit)
    assert.throws(
        () => {
            assembleNonDestructiveWav([
                { pcm: Buffer.alloc(48000), sampleRate: 24000, channels: 1, bitsPerSample: 24 }
            ], { expectedSampleRate: 24000 });
        },
        (err) => err.message === 'TTS_FORMAT_INCOMPATIBLE' && err.detail.includes('Profundidade divergente')
    );

    // 4. Buffer com tamanho ímpar (amostra de 16-bit incompleta)
    assert.throws(
        () => {
            assembleNonDestructiveWav([
                { pcm: Buffer.alloc(1001), sampleRate: 24000, channels: 1, bitsPerSample: 16 }
            ], { expectedSampleRate: 24000 });
        },
        (err) => err.message === 'TTS_FORMAT_INCOMPATIBLE' && err.detail.includes('tamanho ímpar')
    );
});

test('Rejeição prévia de divergência de SHA-256 (TTS_CERTIFIED_FILE_CHECKSUM_MISMATCH)', () => {
    const fakePcm = sinePcm(1.0, 440, 0.5, 24000);
    assert.throws(
        () => {
            assembleNonDestructiveWav([
                {
                    pcm: fakePcm,
                    sampleRate: 24000,
                    channels: 1,
                    bitsPerSample: 16,
                    certified: true,
                    expectedSha256: 'deadbeef00000000000000000000000000000000000000000000000000000000'
                }
            ], { expectedSampleRate: 24000 });
        },
        (err) => err.message === 'TTS_CERTIFIED_FILE_CHECKSUM_MISMATCH'
    );
});

test('Diagnóstico transparente de Loudness sem alteração destrutiva de amostras', () => {
    const seg1 = sinePcm(2.0, 440, 0.2, 24000); // nível mais baixo
    const result = assembleNonDestructiveWav([
        { pcm: seg1, sampleRate: 24000, channels: 1, bitsPerSample: 16 }
    ], { expectedSampleRate: 24000, targetLufs: -18.0 });

    assert.ok(result.loudnessDiagnosis);
    assert.equal(typeof result.loudnessDiagnosis.measuredLufs, 'number');
    assert.equal(result.loudnessDiagnosis.targetLufs, -18.0);
    // As amostras de result.pcm devem ser rigorosamente idênticas a seg1 (zero ganho aplicado)
    assert.equal(result.pcm.equals(seg1), true);
});

test('validateFullWav aceita montagem com segmentos certificados (hasCertifiedSegments)', () => {
    const pcm = sinePcm(3.0, 440, 0.5, 24000);
    const wav = pcmToWav(pcm, 24000);
    const reports = [
        {
            label: 'seg-0',
            deesser: { id: CANONICAL_AUDIO_PROFILE, applied: true, passes: 1 },
            certified: true
        }
    ];

    // Com hasCertifiedSegments: true, a medição é informativa e não lança TTS_LOUDNESS_OUT_OF_RANGE
    const cert = validateFullWav(wav, reports, {
        profile: CANONICAL_AUDIO_PROFILE,
        hasCertifiedSegments: true
    });
    assert.ok(cert);
    assert.equal(cert.profile, CANONICAL_AUDIO_PROFILE);
    assert.equal(typeof cert.integratedLufs, 'number');
});

// ============================================================================
// BLOCO 3: Integração com Manifesto e CLI (cli.mjs)
// ============================================================================

test('loadAndValidateCertifiedManifest: valida manifesto e rejeita divergências antes de qualquer chamada TTS', () => {
    // 1. Manifesto válido apontando para o Baseline de Áudio Certificado
    const validManifest = [
        {
            index: 1,
            filePath: CERTIFIED_BASELINE_BRAIN_PATH,
            expectedSha256: CERTIFIED_BASELINE_EXPECTED_SHA,
            label: 'Baseline Certificado'
        }
    ];
    const loaded = loadAndValidateCertifiedManifest(validManifest, ROOT);
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].index, 1);
    assert.equal(loaded[0].sampleRate, 24000);
    assert.equal(loaded[0].channels, 1);
    assert.equal(loaded[0].bitsPerSample, 16);
    assert.equal(loaded[0].certified, true);

    // 2. Arquivo referenciado inexistente
    assert.throws(
        () => {
            loadAndValidateCertifiedManifest([
                { index: 0, filePath: '/tmp/nao-existe-12345.wav' }
            ], ROOT);
        },
        (err) => err.message === 'TTS_CERTIFIED_FILE_NOT_FOUND'
    );

    // 3. Checksum incorreto
    assert.throws(
        () => {
            loadAndValidateCertifiedManifest([
                {
                    index: 0,
                    filePath: CERTIFIED_BASELINE_BRAIN_PATH,
                    expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000'
                }
            ], ROOT);
        },
        (err) => err.message === 'TTS_CERTIFIED_FILE_CHECKSUM_MISMATCH'
    );

    // 4. Arquivo de manifesto JSON inexistente
    assert.throws(
        () => {
            loadAndValidateCertifiedManifest('/caminho/inexistente/manifest.json', ROOT);
        },
        (err) => err.message === 'TTS_CERTIFIED_MANIFEST_NOT_FOUND'
    );
});

test('synthesizeFullWithManifest: sintetiza apenas segmentos não certificados e preserva o certificado bit a bit', async () => {
    const fullScript = {
        segments: [
            'Primeiro bloco introdutório.',
            'Segundo bloco que é exatamente o trailer oficial.',
            'Terceiro bloco conclusivo.'
        ],
        hash: 'hash-teste-123'
    };

    const baselineWav = fs.readFileSync(CERTIFIED_BASELINE_BRAIN_PATH);
    const parsedC = extractInlineAudio(baselineWav);

    const certifiedList = [
        {
            index: 1, // Segmento 1 é o certificado
            wav: baselineWav,
            pcm: parsedC.pcm,
            sampleRate: parsedC.sampleRate,
            channels: parsedC.channels,
            bitsPerSample: parsedC.bitsPerSample,
            sha256: CERTIFIED_BASELINE_EXPECTED_SHA,
            expectedSha256: CERTIFIED_BASELINE_EXPECTED_SHA,
            label: 'Trailer Baseline Certificado',
            certified: true
        }
    ];

    const synthCalls = [];
    const mockSynthFn = async (text, options) => {
        synthCalls.push({ text, options });
        // Retorna um WAV PCM válido sintético de 24kHz mono
        const pcm = sinePcm(1.0, 440, 0.5, 24000);
        return pcmToWav(pcm, 24000);
    };

    const reportsSink = [];
    const result = await synthesizeFullWithManifest(fullScript, certifiedList, {
        synthFn: mockSynthFn,
        profile: CANONICAL_AUDIO_PROFILE,
        reportSink: reportsSink
    });

    // Prova de economia de cotas: mockSynthFn deve ser chamada EXATAMENTE 2 vezes (segmentos 0 e 2)
    assert.equal(synthCalls.length, 2, 'Deve sintetizar apenas os 2 blocos não certificados');
    assert.equal(synthCalls[0].text, fullScript.segments[0]);
    assert.equal(synthCalls[1].text, fullScript.segments[2]);

    // Prova de preservação bit a bit do segmento 1
    assert.equal(result.assembly.certifiedAudits.length, 1);
    const audit = result.assembly.certifiedAudits[0];
    assert.equal(audit.match, true);
    assert.equal(audit.index, 1);

    const extractedPcm = result.pcm.subarray(audit.offsetStart, audit.offsetStart + audit.lengthBytes);
    const extractedSha = createHash('sha256').update(extractedPcm).digest('hex');
    const originalPcmSha = createHash('sha256').update(parsedC.pcm).digest('hex');
    assert.equal(extractedSha, originalPcmSha, 'O PCM do Baseline de Áudio Certificado no WAV montado deve ser idêntico bit a bit');
});

// ============================================================================
// EXECUÇÃO DA SUÍTE DE TESTES
// ============================================================================

let failed = 0;
console.log(`\nIniciando suíte: test/article-audio-speech-normalization-and-assembly.mjs (${tests.length} testes)\n`);

for (const item of tests) {
    try {
        await item.fn();
        console.log(`ok - ${item.name}`);
    } catch (err) {
        failed += 1;
        console.error(`FALHA - ${item.name}`);
        console.error(err);
    }
}

if (failed > 0) {
    console.error(`\n${failed} teste(s) falharam!`);
    process.exitCode = 1;
} else {
    console.log(`\nTodos os ${tests.length} testes passaram com sucesso! Zero chamadas à API Gemini.\n`);
}

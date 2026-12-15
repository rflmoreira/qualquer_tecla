/**
 * Processamento acústico (DSP) por chamada e junções de borda no áudio de matérias.
 * Consolidação: unifica article-audio-call-joins.mjs e article-audio-call-level.mjs.
 *
 * Utiliza PCM sintético local: não chama Gemini real, não altera áudios oficiais
 * e garante integridade do diretório assets/audio/.
 *
 * Uso: node test/article-audio-call-dsp.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GeminiKeyManager, setKeyManagerForTesting } from '../scripts/article-audio/tts.mjs';
import { synthesizeToWav } from '../scripts/article-audio/tts.mjs';
import { buildSummaryScript, hashScript } from '../scripts/article-audio/speech.mjs';
import {
    applyDinamicoForte,
    explicitCallProcessing,
    extractInlineAudio,
    finalizeCalls,
    measureCallAudio,
    measureJoinDiscontinuity,
    pcmToFloat,
    processCallPcm,
    reduceSibilance
} from '../scripts/article-audio/audio.mjs';
import {
    SR,
    floatToPcmBuffer as floatToPcm,
    sinePcm,
    sineSamples as sine
} from './_audio-test-helper.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_AUDIO = path.join(ROOT, 'assets/audio');
const FAKE_KEY = 'fake-gemini-key-dsp-000000000001';

const CONTEXT = Math.round(SR * 0.08);

function maxDiff(actual, expected, start, end) {
    let max = 0;
    for (let i = start; i < end; i += 1) max = Math.max(max, Math.abs(actual[i] - expected[i]));
    return max;
}

function energy(samples, start, end) {
    let total = 0;
    for (let i = start; i < end; i += 1) total += samples[i] * samples[i];
    return total;
}

function snapshotAudio() {
    if (!fs.existsSync(ASSETS_AUDIO)) return '';
    const rows = [];
    const walk = (dir) => {
        for (const name of fs.readdirSync(dir)) {
            const full = path.join(dir, name);
            const stat = fs.statSync(full);
            if (stat.isDirectory()) walk(full);
            else rows.push(`${path.relative(ROOT, full)}:${stat.size}:${stat.mtimeMs}`);
        }
    };
    walk(ASSETS_AUDIO);
    return rows.sort().join('\n');
}

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// ---------------------------------------------------------------------------
// Parte 1: Processamento DSP individual por chamada (LUFS, limitador, de-esser)
// ---------------------------------------------------------------------------

test('segmento curto não recebe ganho extremo', () => {
    const pcm = sinePcm(0.4, 440, 0.2);
    const result = processCallPcm(pcm, SR, { index: 3, label: 'curto' });
    assert.equal(result.report.gainDb, 0);
    assert.equal(result.report.gainReason, 'SHORT_OR_UNRELIABLE');
    assert.equal(result.report.before.reliable, false);
    assert.equal(result.pcm.length, pcm.length);
});

test('ganho positivo para no máximo de +6 dB', () => {
    const pcm = sinePcm(3, 997, 0.01);
    const before = measureCallAudio(pcm, SR);
    assert.ok(before.reliable);
    assert.ok(before.integratedLufs < -30);
    const result = processCallPcm(pcm, SR, { label: 'baixa' });
    assert.equal(result.report.gainDb, 6);
    assert.equal(result.report.gainCapped, true);
    assert.equal(result.report.gainReason, 'GAIN_CAPPED');
    assert.ok(result.report.after.integratedLufs < -18);
    assert.ok(result.report.after.truePeakDbtp <= -0.9);
});

test('chamada alta desce em direção a -18 LUFS sem ganho positivo', () => {
    const pcm = sinePcm(3, 997, 0.5);
    const before = measureCallAudio(pcm, SR);
    assert.ok(before.integratedLufs > -12);
    const result = processCallPcm(pcm, SR, { label: 'alta' });
    assert.ok(result.report.gainDb < 0);
    assert.equal(result.report.gainCapped, false);
    assert.ok(Math.abs(result.report.after.integratedLufs - -18) < 0.6);
    assert.ok(result.report.after.truePeakDbtp <= -0.9);
    assert.equal(result.report.clippedSamples, 0);
});

test('limitador segura pico e registra redução excessiva sem devolver ganho', () => {
    const pcm = sinePcm(3, 6000, 0.98);
    const before = measureCallAudio(pcm, SR);
    const result = processCallPcm(pcm, SR, {
        label: 'picos',
        targetLufs: before.integratedLufs,
        excessiveLimiterDb: 0.2
    });
    assert.ok(Math.abs(result.report.gainDb) < 0.05);
    assert.ok(result.report.limiterReductionDb > 0.2);
    assert.equal(result.report.limiterExcessive, true);
    assert.ok(result.report.after.truePeakDbtp <= -0.9);
    assert.ok(result.report.after.integratedLufs <= before.integratedLufs + 0.15);
});

test('sibilância opcional acontece antes do ganho', () => {
    const pcm = sinePcm(3, 997, 0.2);
    const before = measureCallAudio(pcm, SR);
    const result = processCallPcm(pcm, SR, {
        label: 'ordem',
        deesserId: 'teste',
        deesser(samples) {
            const out = new Float64Array(samples.length);
            for (let i = 0; i < samples.length; i += 1) out[i] = samples[i] * 0.5;
            return { samples: out, engagedRatio: 1 };
        }
    });
    assert.deepEqual(result.report.stages, ['measure', 'deesser', 'gain', 'limiter', 'measure']);
    assert.equal(result.report.deesser.id, 'teste');
    assert.ok(result.report.gainDb > 4);
    assert.ok(result.report.gainDb <= 6);
    assert.ok(Math.abs(result.report.after.integratedLufs - before.integratedLufs) < 1.5);
});

test('redução dinâmica de sibilância não altera um seno grave', () => {
    const pcm = sinePcm(1, 200, 0.4);
    const measured = measureCallAudio(pcm, SR);
    const reduced = reduceSibilance(measured.samples, SR, { maxReductionDb: 12, thresholdDb: -30 });
    let diff = 0;
    for (let i = 0; i < measured.samples.length; i += 1) {
        diff = Math.max(diff, Math.abs(measured.samples[i] - reduced.samples[i]));
    }
    assert.ok(diff < 0.01);
    assert.ok(reduced.engagedRatio < 0.05);
});

test('o buffer de outra chamada permanece intacto', () => {
    const pantheon = sinePcm(2, 440, 0.2);
    const other = sinePcm(2, 550, 0.3);
    const copy = Buffer.from(other);
    processCallPcm(pantheon, SR, { label: 'pantheon' });
    assert.deepEqual(other, copy);
});

test('leitura completa e resumo passam por processamento pelo perfil apropriado', () => {
    const summary = buildSummaryScript('Resumo de controle que não deve mudar de hash.');
    assert.equal(summary.hash, hashScript(`summary-gemini31|${summary.text}`));
    assert.equal(explicitCallProcessing(true).sibilanceProfile, 'podcast-studio');
    assert.equal(explicitCallProcessing(false), null);
    assert.equal(explicitCallProcessing(undefined), null);
    assert.equal(explicitCallProcessing('true'), null);
    const service = fs.readFileSync(path.join(ROOT, 'scripts/article-audio/service.mjs'), 'utf8');
    const batch = fs.readFileSync(path.join(ROOT, 'scripts/article-audio/cli.mjs'), 'utf8');
    assert.match(service, /publicationProcessing\(kind/);
    assert.match(batch, /publicationProcessing\('full'/);
    assert.equal(service.includes('data.processCalls'), false);
    assert.equal(batch.includes('processCallsEnabled'), false);
    assert.equal(service.includes('captureSink'), false);
    assert.equal(batch.includes('captureSink'), false);
    assert.ok(service.indexOf('validateFullWav(wav, reports') < service.indexOf('await putArticleAudio'));
    assert.ok(batch.lastIndexOf('validateFullWav(fullWav, reports') < batch.lastIndexOf("await writeAssetAtomic(slug, 'full'"));
    assert.match(batch, /publicationProcessing\('summary'/);
    assert.match(batch, /synthesizeToWav\(summaryScript\.text,\s*\{/);
    assert.match(batch, /decideFullReuse\(/);
});

// ---------------------------------------------------------------------------
// Parte 2: Junção e continuidade entre chamadas consecutivas (Bordas / Joins)
// ---------------------------------------------------------------------------

test('junção compatível não altera amostras nem cria pausa', () => {
    const left = sine(SR, 440, 0.2, 0.4);
    const right = sine(SR, 440, 0.2, 1.2);
    const leftPcm = floatToPcm(left);
    const rightPcm = floatToPcm(right);
    const joined = Buffer.concat([leftPcm, rightPcm]);
    assert.equal(joined.length, leftPcm.length + rightPcm.length);
    assert.deepEqual(joined.subarray(0, leftPcm.length), leftPcm);
    assert.deepEqual(joined.subarray(leftPcm.length), rightPcm);
    const measured = measureJoinDiscontinuity(left, right, SR);
    assert.equal(measured.windowSamples, Math.round(SR * 0.005));
    assert.equal(Number.isFinite(measured.stepAbs), true);
});

test('seno contínuo cortado no meio permanece dentro da própria inclinação', () => {
    const whole = sine(SR * 2, 200, 0.25);
    const mid = whole.length / 2;
    const measured = measureJoinDiscontinuity(whole.subarray(0, mid), whole.subarray(mid), SR);
    assert.ok(measured.ratioToLocalP99 <= 1.05);
    assert.ok(measured.stepAbs <= measured.localMaxAbs + 1e-12);
});

test('salto entre bordas paradas fica no step e não vira um veredito de clique', () => {
    const left = new Float64Array(SR);
    const right = new Float64Array(SR);
    left.fill(0.2);
    right.fill(-0.2);
    const measured = measureJoinDiscontinuity(left, right, SR);
    assert.equal(measured.stepAbs, 0.4);
    assert.equal(measured.localMaxAbs, 0);
    assert.equal(measured.ratioToLocalP99, null);
    assert.equal(Object.hasOwn(measured, 'audible'), false);
});

test('silêncio editorial nas bordas atravessa o processamento sem amostras novas', () => {
    const tone = sine(SR * 2, 220, 0.2);
    const silence = new Float64Array(Math.round(SR * 0.08));
    const callA = new Float64Array(tone.length + silence.length);
    const callB = new Float64Array(silence.length + tone.length);
    callA.set(tone, 0);
    callB.set(tone, silence.length);
    const chain = finalizeCalls(
        [
            { pcm: floatToPcm(callA), sampleRate: SR },
            { pcm: floatToPcm(callB), sampleRate: SR }
        ],
        { sibilanceProfile: 'dinamico-forte' }
    );
    const processed = pcmToFloat(chain.pcm);
    const silenceRegion = processed.subarray(tone.length, tone.length + silence.length * 2);
    assert.ok(energy(silenceRegion, 0, silenceRegion.length) < 1e-6);
});

test('sibilância contínua deixa de abrir a chamada seguinte sem redução', () => {
    const tone = sine(SR, 220, 0.1);
    const sibilant = sine(Math.round(SR * 0.25), 6500, 0.8);
    const callA = new Float64Array(tone.length + sibilant.length);
    const callB = new Float64Array(sibilant.length + tone.length);
    callA.set(tone, 0);
    callA.set(sibilant, tone.length);
    callB.set(sibilant, 0);
    callB.set(tone, sibilant.length);

    const soloB = applyDinamicoForte(callB, SR);
    const chain = finalizeCalls(
        [
            { pcm: floatToPcm(callA), sampleRate: SR },
            { pcm: floatToPcm(callB), sampleRate: SR }
        ],
        { sibilanceProfile: 'dinamico-forte' }
    );
    const processed = pcmToFloat(chain.pcm);
    const startB = processed.subarray(callA.length, callA.length + sibilant.length);
    assert.ok(energy(startB, 0, CONTEXT) <= energy(soloB.samples, 0, CONTEXT) + 1e-4);
});

test('chamada que começa em silêncio conserva a pausa e a consoante', () => {
    const leadSilence = new Float64Array(Math.round(SR * 0.12));
    const consonant = sine(Math.round(SR * 0.04), 4500, 0.7);
    const vowel = sine(SR, 300, 0.3);
    const callB = new Float64Array(leadSilence.length + consonant.length + vowel.length);
    callB.set(consonant, leadSilence.length);
    callB.set(vowel, leadSilence.length + consonant.length);

    const callA = sine(SR, 250, 0.25);
    const chain = finalizeCalls(
        [
            { pcm: floatToPcm(callA), sampleRate: SR },
            { pcm: floatToPcm(callB), sampleRate: SR }
        ],
        { sibilanceProfile: 'dinamico-forte' }
    );
    const processed = pcmToFloat(chain.pcm);
    const secondCall = processed.subarray(callA.length);
    assert.ok(energy(secondCall, 0, leadSilence.length) < 1e-6);
});

test('ataque rápido depois de uma vogal acompanha o processamento contínuo', () => {
    const vowel = sine(SR, 350, 0.3);
    const plosive = sine(Math.round(SR * 0.03), 1200, 0.9);
    const tail = sine(SR, 350, 0.3);
    const callB = new Float64Array(plosive.length + tail.length);
    callB.set(plosive, 0);
    callB.set(tail, plosive.length);

    const whole = new Float64Array(vowel.length + callB.length);
    whole.set(vowel, 0);
    whole.set(callB, vowel.length);
    const direct = applyDinamicoForte(whole, SR);

    const chain = finalizeCalls(
        [
            { pcm: floatToPcm(vowel), sampleRate: SR },
            { pcm: floatToPcm(callB), sampleRate: SR }
        ],
        { sibilanceProfile: 'dinamico-forte' }
    );
    const stitched = pcmToFloat(chain.pcm);
    const diff = maxDiff(stitched, direct.samples, vowel.length, vowel.length + CONTEXT);
    assert.ok(diff < 0.05);
});

test('amplitudes diferentes seguem o sinal contínuo e o volume permanece no alvo', () => {
    const loud = new Float64Array(Math.round(SR * 2.4));
    const quiet = new Float64Array(loud.length);
    for (let i = 0; i < loud.length; i += 1) {
        loud[i] =
            Math.sin((2 * Math.PI * 6500 * i) / SR) * 0.35 +
            Math.sin((2 * Math.PI * 220 * i) / SR) * 0.12;
        const t = loud.length + i;
        quiet[i] =
            Math.sin((2 * Math.PI * 6500 * t) / SR) * 0.08 +
            Math.sin((2 * Math.PI * 220 * t) / SR) * 0.12;
    }
    const combined = new Float64Array(loud.length + quiet.length);
    combined.set(loud, 0);
    combined.set(quiet, loud.length);
    const expected = applyDinamicoForte(combined, SR).samples;
    const left = applyDinamicoForte(loud, SR, { contextAfter: quiet.subarray(0, CONTEXT) }).samples;
    const right = applyDinamicoForte(quiet, SR, {
        contextBefore: loud.subarray(loud.length - CONTEXT)
    }).samples;
    const edge = Math.round(SR * 0.02);
    assert.ok(maxDiff(left, expected.subarray(0, loud.length), loud.length - edge, loud.length) < 1e-6);
    for (let i = 0; i < edge; i += 1) {
        assert.ok(Math.abs(right[i]) <= Math.abs(quiet[i]) + 1 / 32768);
    }
    assert.ok(maxDiff(right, expected.subarray(loud.length), Math.round(SR * 0.05), SR) < 1e-9);
    const finalized = finalizeCalls(
        [
            { pcm: floatToPcm(loud), sampleRate: SR, label: 'forte' },
            { pcm: floatToPcm(quiet), sampleRate: SR, label: 'fraco' }
        ],
        { sibilanceProfile: 'dinamico-forte' }
    );
    assert.equal(finalized.pcm.length, (loud.length + quiet.length) * 2);
    const alone = [
        processCallPcm(floatToPcm(loud), SR, { sibilanceProfile: 'dinamico-forte' }),
        processCallPcm(floatToPcm(quiet), SR, { sibilanceProfile: 'dinamico-forte' })
    ];
    finalized.reports.forEach((report, index) => {
        assert.equal(report.after.reliable, true);
        assert.ok(Math.abs(report.after.integratedLufs - -18) <= 0.5);
        assert.ok(report.after.truePeakDbtp <= -1);
        assert.ok(Math.abs(report.after.integratedLufs - alone[index].report.after.integratedLufs) < 0.05);
        assert.ok(report.after.truePeakDbtp <= alone[index].report.after.truePeakDbtp + 0.05);
    });
    const measured = measureCallAudio(finalized.pcm, SR);
    assert.equal(measured.reliable, true);
    assert.ok(Math.abs(measured.integratedLufs - -18) <= 0.5);
    assert.ok(measured.truePeakDbtp <= -1);
});

test('grave contínuo não ganha descontinuidade ao ser processado em duas chamadas', () => {
    const tone = sine(SR * 4, 200, 0.25);
    const mid = tone.length / 2;
    const whole = applyDinamicoForte(tone, SR).samples;
    const left = applyDinamicoForte(tone.subarray(0, mid), SR).samples;
    const right = applyDinamicoForte(tone.subarray(mid), SR).samples;
    const before = measureJoinDiscontinuity(tone.subarray(0, mid), tone.subarray(mid), SR);
    const after = measureJoinDiscontinuity(left, right, SR);
    assert.ok(Math.abs(after.stepAbs - before.stepAbs) < 1e-9);
    for (let i = mid - 50; i < mid + 50; i += 1) {
        const split = i < mid ? left[i] : right[i - mid];
        assert.ok(Math.abs(split - whole[i]) < 1e-9);
    }
});

test('concatenação preserva ordem, duração e não insere pausa', () => {
    const first = sinePcm(2, 440, 0.2);
    const second = sinePcm(2, 880, 0.05);
    const third = sinePcm(0.3, 660, 0.9);
    const finalized = finalizeCalls(
        [
            { pcm: first, sampleRate: SR, label: 'abertura' },
            { pcm: second, sampleRate: SR, label: 'h2' },
            { pcm: third, sampleRate: SR, label: 'curto' }
        ],
        { labels: ['abertura', 'h2', 'curto'] }
    );
    assert.equal(finalized.pcm.length, first.length + second.length + third.length);
    assert.deepEqual(
        finalized.reports.map((item) => item.label),
        ['abertura', 'h2', 'curto']
    );
    assert.deepEqual(
        finalized.reports.map((item) => item.index),
        [0, 1, 2]
    );
    assert.ok(finalized.reports[0].gainDb !== 0);
    assert.equal(finalized.reports[2].gainDb, 0);
    assert.ok(finalized.reports[0].durationSec > finalized.reports[2].durationSec);
});

test('formatos incompatíveis não são concatenados', () => {
    assert.throws(
        () =>
            finalizeCalls([
                { pcm: floatToPcm(sine(SR, 440, 0.2)), sampleRate: SR },
                { pcm: floatToPcm(sine(SR, 440, 0.2)), sampleRate: 22050 }
            ]),
        /TTS_SAMPLE_RATE_MISMATCH/
    );
    const stereo = Buffer.alloc(44 + 8);
    stereo.write('RIFF', 0);
    stereo.writeUInt32LE(36 + 8, 4);
    stereo.write('WAVE', 8);
    stereo.write('fmt ', 12);
    stereo.writeUInt32LE(16, 16);
    stereo.writeUInt16LE(1, 20);
    stereo.writeUInt16LE(2, 22);
    stereo.writeUInt32LE(SR, 24);
    stereo.writeUInt32LE(SR * 4, 28);
    stereo.writeUInt16LE(4, 32);
    stereo.writeUInt16LE(16, 34);
    stereo.write('data', 36);
    stereo.writeUInt32LE(8, 40);
    assert.throws(() => extractInlineAudio(stereo), /TTS_CALL_PCM_INVALID/);
    assert.throws(() => extractInlineAudio(Buffer.from([0, 1, 2])), /TTS_CALL_PCM_INVALID/);
});

test('caminho cru recusa taxas diferentes antes de juntar os buffers', async () => {
    const pcm = floatToPcm(sine(Math.round(SR * 0.2), 440, 0.2));
    const payload = pcm.toString('base64');
    let calls = 0;
    const previous = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (String(url).includes(':countTokens')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ totalTokens: 4 }),
                text: async () => '',
                headers: new Headers()
            };
        }
        calls += 1;
        const rate = calls === 1 ? 24000 : 22050;
        return {
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [{
                    content: {
                        parts: [{
                            inlineData: {
                                mimeType: `audio/L16;rate=${rate}`,
                                data: payload
                            }
                        }]
                    }
                }]
            }),
            text: async () => '',
            headers: new Headers()
        };
    };
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    const previousFast = process.env.QT_TTS_TEST_FAST;
    process.env.QT_TTS_TEST_FAST = '1';
    try {
        await assert.rejects(
            () => synthesizeToWav('Um trecho. Outro trecho.', { segments: ['Um trecho.', 'Outro trecho.'] }),
            /TTS_SAMPLE_RATE_MISMATCH/
        );
        assert.equal(calls, 2);
    } finally {
        globalThis.fetch = previous;
        setKeyManagerForTesting(null);
        if (previousFast == null) delete process.env.QT_TTS_TEST_FAST;
        else process.env.QT_TTS_TEST_FAST = previousFast;
    }
});

const assetsBefore = snapshotAudio();
let failed = 0;
for (const item of tests) {
    try {
        await item.fn();
        console.log(`ok ${item.name}`);
    } catch (err) {
        failed += 1;
        console.error(`falhou ${item.name}`);
        console.error(err);
    }
}
const assetsAfter = snapshotAudio();
if (assetsBefore !== assetsAfter) {
    failed += 1;
    console.error('falhou assets de áudio foram modificados');
} else {
    console.log('ok nenhum áudio real foi modificado');
}
if (failed) process.exitCode = 1;
else console.log(`\n${tests.length} testes de DSP e junção passaram. Zero chamadas externas.`);

/**
 * Publicação da leitura completa: validação, metadados, reutilização e pipeline guard.
 * PCM sintético, diretório temporário, sem Gemini e sem áudio real.
 *
 * Consolidação: unifica article-audio-pipeline-guard.mjs e article-audio-publication.mjs.
 * Uso: node test/article-audio-publication.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GeminiKeyManager, setKeyManagerForTesting } from '../scripts/article-audio/tts.mjs';
import { pcmToWav, synthesizeToWav } from '../scripts/article-audio/tts.mjs';
import {
    decideFullReuse,
    explicitCallProcessing,
    explicitUnverifiedFullReplacement,
    explicitVerifiedFullReplacement,
    extractInlineAudio,
    finalizeCalls,
    measureCallAudio,
    planArticleAudioWrite,
    processPodcastStudioBuffer,
    publicationProcessing,
    validateFullWav
} from '../scripts/article-audio/audio.mjs';
import {
    findReusableArticleAudio,
    getArticleAudioMeta,
    putArticleAudio,
    setLocalAudioDirForTesting
} from '../scripts/article-audio/storage.mjs';
import { parseArgs, phase1Summary } from '../scripts/article-audio/cli.mjs';
import { SR, sha256, sinePcm } from './_audio-test-helper.mjs';

const FAKE_KEY = 'fake-gemini-key-0001-aaaaaaaaaaaaaaaa';
const SCRIPT_HASH = 'a'.repeat(64);

function processedWav(seconds = 2.2, amplitude = 0.95) {
    const chain = finalizeCalls(
        [{ pcm: sinePcm(seconds, 440, amplitude), sampleRate: SR, label: 'trecho' }],
        { sibilanceProfile: 'podcast-studio' }
    );
    const intermediateWav = pcmToWav(chain.pcm, chain.sampleRate);
    const studio = processPodcastStudioBuffer(intermediateWav, { targetLufs: -18.0 });
    return { wav: studio.wav, reports: chain.reports };
}

async function withMockFetch(payloadBuffer, fn) {
    const prev = globalThis.fetch;
    const payload = payloadBuffer.toString('base64');
    globalThis.fetch = async (url) => {
        if (String(url).includes(':countTokens')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ totalTokens: 8 }),
                text: async () => '',
                headers: new Headers()
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                candidates: [{
                    content: {
                        parts: [{
                            inlineData: {
                                mimeType: 'audio/L16;rate=24000',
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
    try {
        return await fn();
    } finally {
        globalThis.fetch = prev;
    }
}

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// 1. Validação de saída processada
test('leitura completa nova só publica o WAV validado', () => {
    const { wav, reports } = processedWav();
    let published = null;
    const certificate = validateFullWav(wav, reports);
    published = wav;
    assert.equal(certificate.wavSha256, sha256(published));
    assert.equal(certificate.profile, 'podcast-studio');
    assert.equal(certificate.pipeline, 'podcast-studio');
    assert.ok(Math.abs(certificate.integratedLufs - -18) <= 0.5);
    assert.ok(certificate.truePeakDbtp <= -1);
    assert.equal(published, wav);
});

// 2. Rejeição de áudio cru
test('WAV cru ou fora dos limites não é publicado', () => {
    const raw = pcmToWav(sinePcm(2.2, 440, 0.95), SR);
    const { reports } = processedWav();
    let published = null;
    assert.throws(() => {
        published = validateFullWav(raw, reports);
    }, /TTS_LOUDNESS_OUT_OF_RANGE|TTS_TRUE_PEAK_EXCEEDED/);
    assert.equal(published, null);
});

// 3. Critérios de falha de processamento
test('falha de processamento, medição ou limiter impede a publicação', () => {
    const { wav, reports } = processedWav();
    const broken = structuredClone(reports);
    broken[0].deesser.applied = false;
    assert.throws(() => validateFullWav(wav, broken), /TTS_PROCESSING_INCOMPLETE/);

    const unreliable = structuredClone(reports);
    unreliable[0].after.reliable = false;
    unreliable[0].gainReason = 'SHORT_OR_UNRELIABLE';
    assert.throws(() => validateFullWav(wav, unreliable), /TTS_LOUDNESS_UNRELIABLE/);

    const limited = structuredClone(reports);
    limited[0].limiterExcessive = true;
    assert.throws(() => validateFullWav(wav, limited), /TTS_LIMITER_EXCESSIVE/);

    const clipped = structuredClone(reports);
    clipped[0].clippedSamples = 2;
    assert.throws(() => validateFullWav(wav, clipped), /TTS_CLIPPED/);

    const short = finalizeCalls(
        [{ pcm: sinePcm(0.4, 440, 0.5), sampleRate: SR, label: 'curto' }],
        { sibilanceProfile: 'podcast-studio' }
    );
    assert.throws(
        () => validateFullWav(pcmToWav(short.pcm, SR), short.reports),
        /TTS_LOUDNESS_UNRELIABLE/
    );
});

// 4. Reutilização de áudio comprovado vs recusa de áudio cru
test('WAV cru existente não é reutilizado e o processado com prova é', async () => {
    const { wav, reports } = processedWav();
    const certificate = validateFullWav(wav, reports);
    const generatedAt = '2026-10-21T08:23:03.843Z';
    const meta = {
        slug: 'artigo-sintetico',
        kind: 'full',
        hash: SCRIPT_HASH,
        processingProfile: certificate.profile,
        processingPipeline: certificate.pipeline,
        integratedLufs: certificate.integratedLufs,
        truePeakDbtp: certificate.truePeakDbtp,
        wavSha256: certificate.wavSha256,
        generatedAt
    };
    const reused = decideFullReuse({ meta, wav, scriptHash: SCRIPT_HASH });
    assert.equal(reused.action, 'reuse');
    assert.equal(reused.generatedAt, generatedAt);

    const raw = pcmToWav(sinePcm(2.2, 440, 0.95), SR);
    assert.throws(
        () => decideFullReuse({ meta: null, wav: raw, scriptHash: SCRIPT_HASH }),
        /TTS_FULL_UNVERIFIED/
    );
    assert.throws(
        () => decideFullReuse({ meta: { ...meta, processingProfile: undefined }, wav, scriptHash: SCRIPT_HASH }),
        /TTS_FULL_UNVERIFIED/
    );
    assert.throws(
        () => decideFullReuse({ meta, wav, scriptHash: 'b'.repeat(64) }),
        /TTS_FULL_UNVERIFIED/
    );
    assert.throws(
        () => decideFullReuse({ meta: { ...meta, wavSha256: 'c'.repeat(64) }, wav, scriptHash: SCRIPT_HASH }),
        /TTS_FULL_UNVERIFIED/
    );
    assert.deepEqual(decideFullReuse({ meta: null, wav: Buffer.alloc(0), scriptHash: SCRIPT_HASH }), {
        action: 'synthesize'
    });
});

// 5. Integração com storage e persistência
test('cache temporário recusa cru, reutiliza prova e preserva a data', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-audio-publish-'));
    setLocalAudioDirForTesting(dir);
    const slug = 'artigo-sintetico';
    try {
        const { wav, reports } = processedWav();
        const certificate = validateFullWav(wav, reports);
        const generatedAt = '2026-10-21T08:23:03.843Z';
        await putArticleAudio(slug, 'full', {
            hash: SCRIPT_HASH,
            wav,
            generatedAt,
            processing: certificate
        });
        const found = await findReusableArticleAudio(slug, 'full', SCRIPT_HASH);
        assert.ok(found);
        assert.equal(sha256(found.wav), certificate.wavSha256);
        assert.equal(found.meta.generatedAt, generatedAt);
        assert.equal(found.meta.processingProfile, 'podcast-studio');
        const again = await getArticleAudioMeta(slug, 'full');
        assert.equal(again.generatedAt, generatedAt);
        assert.equal(await findReusableArticleAudio(slug, 'full', 'd'.repeat(64)), null);

        const raw = pcmToWav(sinePcm(2.2, 220, 0.9), SR);
        await assert.rejects(
            () =>
                putArticleAudio(slug, 'full', {
                    hash: SCRIPT_HASH,
                    wav: raw,
                    generatedAt: '2026-11-01T00:00:00.000Z',
                    processing: certificate
                }),
            /TTS_FULL_UNVERIFIED/
        );
        const kept = await getArticleAudioMeta(slug, 'full');
        assert.equal(kept.generatedAt, generatedAt);
        assert.equal(kept.wavSha256, certificate.wavSha256);
    } finally {
        setLocalAudioDirForTesting(null);
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// 6. Substituição de não verificados
test('substituir leitura não verificada exige um único slug', () => {
    assert.equal(
        explicitUnverifiedFullReplacement({ slug: 'artigo', all: false, replaceUnverified: false }),
        false
    );
    assert.equal(
        explicitUnverifiedFullReplacement({
            slug: 'artigo-exemplo-qualquer',
            all: false,
            replaceUnverified: true
        }),
        true
    );
    assert.throws(
        () => explicitUnverifiedFullReplacement({ slug: '', all: false, replaceUnverified: true }),
        /TTS_FULL_REPLACE_REQUIRES_SLUG/
    );
    assert.throws(
        () =>
            explicitUnverifiedFullReplacement({
                slug: 'artigo',
                all: true,
                replaceUnverified: true
            }),
        /TTS_FULL_REPLACE_REQUIRES_SLUG/
    );
});

// 7. Regeneração explícita
test('regenerar leitura comprovada exige um único slug', () => {
    assert.equal(
        explicitVerifiedFullReplacement({ slug: 'artigo', all: false, replaceVerified: false }),
        false
    );
    assert.equal(
        explicitVerifiedFullReplacement({
            slug: 'artigo-exemplo-qualquer',
            all: false,
            replaceVerified: true
        }),
        true
    );
    assert.throws(
        () => explicitVerifiedFullReplacement({ slug: '', all: false, replaceVerified: true }),
        /TTS_FULL_REPLACE_REQUIRES_SLUG/
    );
    assert.throws(
        () =>
            explicitVerifiedFullReplacement({
                slug: 'artigo',
                all: true,
                replaceVerified: true
            }),
        /TTS_FULL_REPLACE_REQUIRES_SLUG/
    );
});

// 8. Regras consistentes entre CLI e API
test('CLI e API usam a mesma regra de leitura completa e de resumo', () => {
    assert.equal(publicationProcessing('full').sibilanceProfile, 'podcast-studio');
    assert.equal(publicationProcessing('summary').sibilanceProfile, 'podcast-studio');
    assert.equal(publicationProcessing('summary').kind, 'summary');
    const blocked = planArticleAudioWrite({
        summaryReused: false,
        fullReused: false,
        fullValidated: false,
        previousStatus: 'missing',
        previousGeneratedAt: '2026-01-01T00:00:00.000Z',
        now: '2026-10-21T00:00:00.000Z'
    });
    assert.equal(blocked.writeMock, false);
    assert.equal(blocked.audio_status, 'missing');
    assert.notEqual(blocked.audio_status, 'ready');

    const fresh = planArticleAudioWrite({
        summaryReused: false,
        fullReused: false,
        fullValidated: true,
        fullGeneratedAt: '2026-10-21T08:23:03.843Z',
        previousGeneratedAt: '2026-01-01T00:00:00.000Z',
        now: '2026-10-21T08:23:03.843Z'
    });
    assert.equal(fresh.writeMock, true);
    assert.equal(fresh.audio_status, 'ready');
    assert.equal(fresh.audio_generated_at, '2026-10-21T08:23:03.843Z');

    const reused = planArticleAudioWrite({
        summaryReused: true,
        fullReused: true,
        fullValidated: true,
        fullGeneratedAt: '2026-10-21T08:23:03.843Z',
        previousGeneratedAt: '2026-10-21T08:23:03.843Z',
        previousStatus: 'ready',
        now: '2026-12-01T00:00:00.000Z'
    });
    assert.equal(reused.writeMock, false);
    assert.equal(reused.audio_generated_at, '2026-10-21T08:23:03.843Z');
    assert.notEqual(reused.audio_generated_at, '2026-12-01T00:00:00.000Z');
});

// 9. Pipeline guard: leitura completa devolve PCM processado
test('leitura completa devolve o PCM processado, não a concatenação crua', async () => {
    const source = sinePcm(2.2, 440, 0.95);
    const rawBefore = measureCallAudio(source, SR);
    assert.ok(rawBefore.integratedLufs > -14);
    assert.ok(rawBefore.truePeakDbtp > -1);
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    await withMockFetch(source, async () => {
        const reports = [];
        const wav = await synthesizeToWav('Trecho alto da leitura.', {
            segments: ['Trecho alto da leitura.'],
            processCalls: explicitCallProcessing(true),
            reportSink: reports
        });
        const published = extractInlineAudio(wav);
        const chain = finalizeCalls(
            [{ pcm: source, sampleRate: SR }],
            explicitCallProcessing(true)
        );
        const expectedWav = processPodcastStudioBuffer(pcmToWav(chain.pcm, chain.sampleRate)).wav;
        const expectedPcm = extractInlineAudio(expectedWav).pcm;
        assert.equal(reports.length, 1);
        assert.equal(reports[0].deesser.applied, true);
        assert.equal(reports[0].deesser.id, 'podcast-studio');
        assert.equal(reports[0].stages.includes('deesser-off'), false);
        assert.equal(reports[0].gainDb, 0);
        assert.ok(published.pcm.equals(expectedPcm));
        assert.ok(!published.pcm.equals(source));
        const measured = measureCallAudio(published.pcm, published.sampleRate);
        assert.ok(Math.abs(measured.integratedLufs - -18) < 0.6);
        assert.ok(measured.truePeakDbtp <= -0.9);
        assert.equal(measured.reliable, true);
    });
});

// 10. Pipeline guard: sem processCalls o WAV é o PCM cru
test('sem processCalls o WAV é o PCM cru e fica fora do alvo', async () => {
    const source = sinePcm(2.2, 440, 0.95);
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    await withMockFetch(source, async () => {
        const wav = await synthesizeToWav('Resumo ou chamada sem perfil.', {
            segments: ['Resumo ou chamada sem perfil.']
        });
        const published = extractInlineAudio(wav);
        assert.ok(published.pcm.equals(source));
        const measured = measureCallAudio(published.pcm, published.sampleRate);
        assert.ok(measured.integratedLufs > -14);
        assert.ok(measured.truePeakDbtp > -1);
    });
});

// 11. Pipeline guard: falha do processamento não devolve WAV para publicar
test('falha do processamento não devolve WAV para publicar', async () => {
    const source = sinePcm(2.2, 330, 0.4);
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    let published = null;
    await withMockFetch(source, async () => {
        try {
            published = await synthesizeToWav('Trecho que não pode sair cru.', {
                segments: ['Trecho que não pode sair cru.'],
                processCalls: { sibilanceProfile: 'perfil-inexistente' }
            });
            assert.fail('perfil inválido devolveu áudio');
        } catch (err) {
            assert.equal(err.message, 'TTS_SIBILANCE_UNKNOWN');
        }
    });
    assert.equal(published, null);
});

// 12. Pipeline guard: síntese curta não atinge confiabilidade e recusa WAV
test('síntese curta com perfil não devolve WAV', async () => {
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    const shortPayload = sinePcm(0.4, 440, 0.5);
    let published = null;
    await withMockFetch(shortPayload, async () => {
        await assert.rejects(
            () =>
                synthesizeToWav('Trecho curto demais.', {
                    segments: ['Trecho curto demais.'],
                    processCalls: publicationProcessing('full')
                }),
            /TTS_LOUDNESS_UNRELIABLE/
        );
        assert.equal(published, null);
    });
});

// 13. Opção geral --replace-all ativa substituição explícita de resumo e completo
test('parseArgs mapeia opções de regeneração --replace-all e --replace-summary', () => {
    const defaultArgs = parseArgs(['--slug=artigo-qualquer']);
    assert.equal(defaultArgs.replaceAll, false);
    assert.equal(defaultArgs.replaceSummary, false);
    assert.equal(defaultArgs.replaceVerified, false);

    const replaceAllArgs = parseArgs(['--slug=artigo-qualquer', '--replace-all']);
    assert.equal(replaceAllArgs.replaceAll, true);
    assert.equal(replaceAllArgs.replaceSummary, true);
    assert.equal(replaceAllArgs.replaceVerified, true);

    const replaceSummaryArgs = parseArgs(['--slug=artigo-qualquer', '--replace-summary']);
    assert.equal(replaceSummaryArgs.replaceAll, false);
    assert.equal(replaceSummaryArgs.replaceSummary, true);
    assert.equal(replaceSummaryArgs.replaceVerified, false);
});

// 14. Sem opção de substituição, resumo existente é reutilizado conforme comportamento padrão
test('phase1Summary reutiliza resumo existente quando replaceSummary não é informado', async () => {
    const slug = 'artigo-teste-reuso-resumo';
    const testDir = path.join(process.cwd(), 'assets/audio/articles', slug);
    fs.mkdirSync(testDir, { recursive: true });
    const dummyWav = Buffer.alloc(1200);
    dummyWav.write('RIFF', 0);
    fs.writeFileSync(path.join(testDir, 'summary.wav'), dummyWav);
    try {
        const article = {
            slug,
            ai_summary: 'Este é o resumo existente para validação de reutilização padrão.'
        };
        const res = await phase1Summary(article);
        assert.equal(res.reused, true);
        assert.equal(res.summaryWav.length, 1200);
    } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
    }
});

// 15. Com replaceSummary ativo, phase1Summary solicita nova síntese e substitui
test('phase1Summary solicita nova síntese quando replaceSummary é informado', async () => {
    const slug = 'artigo-teste-replace-summary';
    const testDir = path.join(process.cwd(), 'assets/audio/articles', slug);
    try {
        const article = {
            slug,
            ai_summary: 'Este é o resumo que deve ser sintetizado com replaceSummary ativado.'
        };
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
        const fakePcm = sinePcm(2.2, 440, 0.5);
        await withMockFetch(fakePcm, async () => {
            const res = await phase1Summary(article, { replaceSummary: true });
            assert.equal(res.reused, false);
            assert.ok(res.summaryWav.length > 1000);
        });
    } finally {
        fs.rmSync(testDir, { recursive: true, force: true });
    }
});

// 16. Falha na síntese do resumo interrompe o fluxo sem corromper arquivo
test('falha na síntese do resumo interrompe a execução com erro e não conclui falso sucesso', async () => {
    const article = {
        slug: 'artigo-teste-falha-summary',
        ai_summary: 'Resumo para testar falha controlada na síntese.'
    };
    setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
    const truncatedPayload = Buffer.from('RIFF'); // buffer corrompido/muito curto
    await withMockFetch(truncatedPayload, async () => {
        await assert.rejects(
            () => phase1Summary(article, { replaceSummary: true }),
            /(?:WAV do resumo inválido|TTS_LOUDNESS_UNRELIABLE|TTS_CALL_PCM_INVALID)/
        );
    });
});

const prevFast = process.env.QT_TTS_TEST_FAST;
process.env.QT_TTS_TEST_FAST = '1';
let failed = 0;
try {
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
} finally {
    setKeyManagerForTesting(null);
    if (prevFast == null) delete process.env.QT_TTS_TEST_FAST;
    else process.env.QT_TTS_TEST_FAST = prevFast;
}
if (failed) process.exitCode = 1;
else console.log(`\n${tests.length} testes de publicação e guarda passaram. Nenhuma chamada Gemini.`);

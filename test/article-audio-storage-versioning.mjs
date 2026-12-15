/**
 * Suíte de testes unitários mockados para:
 * 1. Armazenamento versionado de metadados e preservação histórica (storage.mjs).
 * 2. Validação rigorosa de correspondência entre WAV e Metadados (storage.mjs).
 * 3. Proteção contra sobrescrita de slugs canônicos (storage.mjs).
 * 4. Proteção contra timeout serverless na síntese síncrona de matéria completa (http.mjs).
 *
 * Zero chamadas à rede, zero créditos consumidos, zero arquivos gravados em diretórios canônicos.
 * Uso: node test/article-audio-storage-versioning.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
    putArticleAudio,
    stageArticleAudio,
    promoteArticleAudio,
    getArticleAudioMeta,
    getArticleAudioWav,
    findReusableArticleAudio,
    setLocalAudioDirForTesting
} from '../scripts/article-audio/storage.mjs';
import { cleanupOrphanTempFiles } from '../scripts/article-audio/cli.mjs';
import { handleArticleAudioApi } from '../scripts/article-audio/service.mjs';
import { GeminiKeyManager, setKeyManagerForTesting } from '../scripts/article-audio/tts.mjs';
import { finalizeCalls, processPodcastStudioBuffer, validateFullWav, verifyFullPublication } from '../scripts/article-audio/audio.mjs';
import { pcmToWav } from '../scripts/article-audio/tts.mjs';
import { buildFullScript } from '../scripts/article-audio/speech.mjs';
import { SR, sha256, sinePcm } from './_audio-test-helper.mjs';

// Habilita autorização para testes locais da Admin API e modo rápido
process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
process.env.QT_TTS_TEST_FAST = '1';
let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`✓  ${name}`);
    } catch (err) {
        failed += 1;
        console.error(`✗  ${name}`);
        console.error(err);
    }
}

function makeProcessedWav(seconds = 2.2) {
    const chain = finalizeCalls(
        [{ pcm: sinePcm(seconds, 440, 0.95), sampleRate: SR, label: 'bloco-1' }],
        { sibilanceProfile: 'podcast-studio' }
    );
    const intermediateWav = pcmToWav(chain.pcm, chain.sampleRate);
    const studio = processPodcastStudioBuffer(intermediateWav, { targetLufs: -18.0 });
    const validation = validateFullWav(studio.wav, chain.reports);
    return { wav: studio.wav, validation };
}

function makeSyntheticWav(sampleRate = 24000, pcmBytes = 200, fillByte = 4) {
    const buffer = Buffer.alloc(44 + pcmBytes);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + pcmBytes, 4);
    buffer.write('WAVE', 8);
    buffer.write('fmt ', 12);
    buffer.writeUInt32LE(16, 16);
    buffer.writeUInt16LE(1, 20);
    buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(sampleRate, 24);
    buffer.writeUInt32LE(sampleRate * 2, 28);
    buffer.writeUInt16LE(2, 32);
    buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36);
    buffer.writeUInt32LE(pcmBytes, 40);
    buffer.fill(fillByte, 44);
    return buffer;
}

async function runTests() {
    console.log('--- Iniciando testes de versionamento de storage, integridade e timeout serverless ---');

    // 1. Armazenamento versionado preserva metadados históricos
    await test('1. putArticleAudio grava metadados versionados por hash sem destruir o histórico', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-versioning-test-'));
        setLocalAudioDirForTesting(tempDir);

        try {
            const slug = 'materia-teste-versionamento';
            const wavV1 = makeSyntheticWav(24000, 200, 1);
            const hashV1 = 'hash-legado-31-aaaaaaaaaaaaaaaaaaaaaaaa';

            // Simula geração histórica V1
            await putArticleAudio(slug, 'summary', {
                hash: hashV1,
                wav: wavV1,
                generatedAt: '2026-09-01T10:00:00.000Z'
            });

            const slugDir = path.join(tempDir, slug);
            const v1MetaFile = path.join(slugDir, `summary-${hashV1.slice(0, 16)}.json`);
            const v1WavFile = path.join(slugDir, `summary-${hashV1.slice(0, 16)}.wav`);
            const pointerFile = path.join(slugDir, 'summary.json');

            assert.ok(fs.existsSync(v1MetaFile), 'Deveria existir summary-<hash1>.json');
            assert.ok(fs.existsSync(v1WavFile), 'Deveria existir summary-<hash1>.wav');
            assert.ok(fs.existsSync(pointerFile), 'Deveria existir summary.json');

            // Simula nova geração V2 (Gemini 3.8)
            const wavV2 = makeSyntheticWav(24000, 400, 2);
            const hashV2 = 'hash-novo-38-bbbbbbbbbbbbbbbbbbbbbbbb';

            await putArticleAudio(slug, 'summary', {
                hash: hashV2,
                wav: wavV2,
                generatedAt: '2026-10-22T03:00:00.000Z'
            });

            const v2MetaFile = path.join(slugDir, `summary-${hashV2.slice(0, 16)}.json`);
            const v2WavFile = path.join(slugDir, `summary-${hashV2.slice(0, 16)}.wav`);

            // Ambos os arquivos versionados coexistem intactos
            assert.ok(fs.existsSync(v1MetaFile), 'Metadado histórico V1 NÃO pode ser excluído');
            assert.ok(fs.existsSync(v1WavFile), 'Binário histórico V1 NÃO pode ser excluído');
            assert.ok(fs.existsSync(v2MetaFile), 'Metadado V2 deve existir');
            assert.ok(fs.existsSync(v2WavFile), 'Binário V2 deve existir');

            // O conteúdo de V1 permanece idêntico ao original
            const v1MetaSaved = JSON.parse(fs.readFileSync(v1MetaFile, 'utf8'));
            assert.equal(v1MetaSaved.hash, hashV1);
            assert.equal(v1MetaSaved.bytes, wavV1.length);
            assert.equal(v1MetaSaved.generatedAt, '2026-09-01T10:00:00.000Z');

            // O ponteiro latest aponta para a geração mais recente (V2)
            const latestMeta = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
            assert.equal(latestMeta.hash, hashV2);
            assert.equal(latestMeta.bytes, wavV2.length);
            assert.equal(latestMeta.generatedAt, '2026-10-22T03:00:00.000Z');
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 2. Recuperação com validação cruzada entre hash, metadados e WAV
    await test('2. getArticleAudioWav recupera versão específica por hash e valida correspondência', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-retrieval-test-'));
        setLocalAudioDirForTesting(tempDir);

        try {
            const slug = 'materia-retrieval-test';
            const wavV1 = makeSyntheticWav(24000, 200, 1);
            const hashV1 = 'hash-legado-v1-11111111111111111111111';

            const wavV2 = makeSyntheticWav(24000, 300, 2);
            const hashV2 = 'hash-novo-v2-222222222222222222222222';

            await putArticleAudio(slug, 'summary', { hash: hashV1, wav: wavV1 });
            await putArticleAudio(slug, 'summary', { hash: hashV2, wav: wavV2 });

            // Busca explicitamente pela versão V1
            const resV1 = await getArticleAudioWav(slug, 'summary', hashV1);
            assert.ok(resV1);
            assert.equal(resV1.meta.hash, hashV1);
            assert.equal(resV1.wav.length, wavV1.length);

            // Busca explicitamente pela versão V2
            const resV2 = await getArticleAudioWav(slug, 'summary', hashV2);
            assert.ok(resV2);
            assert.equal(resV2.meta.hash, hashV2);
            assert.equal(resV2.wav.length, wavV2.length);

            // Busca por hash inexistente retorna null sem erro
            const resInvalido = await getArticleAudioWav(slug, 'summary', 'hash-inexistente-999');
            assert.equal(resInvalido, null);
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 3. Rejeição estrita de arquivos corrompidos ou sem metadados correspondentes
    await test('3. getArticleAudioWav recusa servir WAV fisicamente presente se metadados divergirem ou faltarem', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-corruption-test-'));
        setLocalAudioDirForTesting(tempDir);

        try {
            const slug = 'materia-corrompida';
            const validWav = makeSyntheticWav(24000, 200, 5);
            const validHash = 'hash-valido-1234567890123456789012';

            await putArticleAudio(slug, 'summary', { hash: validHash, wav: validWav });

            // Caso A: Arquivo WAV existe fisicamente, mas NÃO há metadados para ele
            const rogueHash = 'hash-sem-metadado-999999999999999';
            const rogueWavPath = path.join(tempDir, slug, `summary-${rogueHash.slice(0, 16)}.wav`);
            fs.writeFileSync(rogueWavPath, validWav);

            // Não pode servir apenas por existir fisicamente
            const resRogue = await getArticleAudioWav(slug, 'summary', rogueHash);
            assert.equal(resRogue, null, 'WAV sem metadados válidos não pode ser servido');

            // Caso B: Metadado diverge de bytes (arquivo corrompido / truncado)
            const metaPath = path.join(tempDir, slug, `summary-${validHash.slice(0, 16)}.json`);
            const metaContent = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
            metaContent.bytes = validWav.length + 500; // Simula adulteração de tamanho
            fs.writeFileSync(metaPath, JSON.stringify(metaContent));

            const resTamDivergente = await getArticleAudioWav(slug, 'summary', validHash);
            assert.equal(resTamDivergente, null, 'Metadado com divergência de bytes deve ser rejeitado');
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 4. Contratos gerais de certificação obrigatória e autorização de substituição
    await test('4. Validação acústica obrigatória e autorização explícita de substituição para qualquer artigo', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-contract-test-'));
        setLocalAudioDirForTesting(tempDir);
        try {
            const genericSlug = 'artigo-geral-qualquer-slug';
            const rawWav = makeSyntheticWav(24000, 200, 2);

            // A. putArticleAudio rejeita leitura completa sem certificação acústica válida
            await assert.rejects(
                async () => {
                    await putArticleAudio(genericSlug, 'full', {
                        hash: 'hash-sem-certificacao-12345',
                        wav: rawWav
                    });
                },
                /TTS_FULL_UNVERIFIED/
            );

            // B. Com certificação válida, putArticleAudio persiste normalmente
            const { wav: validWav, validation } = makeProcessedWav(2.0);
            const validHash = 'hash-verificado-inicial-111111111111111';
            await putArticleAudio(genericSlug, 'full', {
                hash: validHash,
                wav: validWav,
                processing: validation
            });

            // C. Tentativa de sobrescrever via rota de geração sem autorização explícita falha com TTS_OVERWRITE_DISALLOWED
            const fakeKey = 'AIzaFakeKeyForContractTest1234567890';
            setKeyManagerForTesting(new GeminiKeyManager([fakeKey]));

            const overwriteAttemptRes = await handleArticleAudioApi(
                new URL('http://localhost:8765/api/article-audio/generate'),
                'POST',
                {
                    origin: 'http://localhost:8765',
                    headers: new Headers({
                        host: 'localhost:8765',
                        'sec-fetch-site': 'same-origin',
                        'content-type': 'application/json',
                        cookie: 'qt_admin_auth=1'
                    }),
                    body: {
                        slug: genericSlug,
                        kind: 'full',
                        content: 'Novo texto editorial modificado gerando um hash diferente de roteiro.'
                    }
                }
            );

            assert.equal(overwriteAttemptRes.status, 409, 'Substituição sem autorização explícita deve retornar HTTP 409');
            const resJson = JSON.parse(overwriteAttemptRes.body);
            assert.equal(resJson.code, 'TTS_OVERWRITE_DISALLOWED');
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 5. Reuso imediato de leitura completa (kind: 'full') sem acionar síntese
    await test('5. Rota /api/article-audio/generate reutiliza áudio full existente com HTTP 200 (reused: true)', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-full-reuse-test-'));
        setLocalAudioDirForTesting(tempDir);

        const fakeKey = 'AIzaFakeKeyForApiTesting1234567890';
        setKeyManagerForTesting(new GeminiKeyManager([fakeKey]));

        try {
            const slug = 'artigo-com-full-ja-pronto';
            const { wav: validatedWav, validation } = makeProcessedWav(2.2);

            const articleContent = 'Texto de matéria teste para reuso com acústica perfeita.';
            const script = buildFullScript({ content: articleContent });

            // Grava áudio validado no storage
            await putArticleAudio(slug, 'full', {
                hash: script.hash,
                wav: validatedWav,
                processing: validation
            });

            // Chama a API HTTP requisitando o mesmo artigo via rota síncrona
            const res = await handleArticleAudioApi(
                new URL('http://localhost:8765/api/article-audio/generate'),
                'POST',
                {
                    origin: 'http://localhost:8765',
                    headers: new Headers({
                        'content-type': 'application/json'
                    }),
                    body: JSON.stringify({
                        slug,
                        kind: 'full',
                        text: articleContent
                    })
                }
            );

            assert.equal(res.status, 200, 'Reuso de full deve retornar HTTP 200');
            const data = JSON.parse(res.body);
            assert.equal(data.ok, true);
            assert.equal(data.reused, true);
            assert.equal(data.hash, script.hash);
            assert.ok(data.url);
        } finally {
            setKeyManagerForTesting(null);
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 6. Proteção contra timeout serverless: recusa síntese síncrona de matéria completa ausente
    await test('6. Rota serverless síncrona recusa gerar full ausente com HTTP 409 e TTS_FULL_REQUIRES_CLI_PREGEN', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-timeout-guard-test-'));
        setLocalAudioDirForTesting(tempDir);

        const fakeKey = 'AIzaFakeKeyForTimeoutTest1234567890';
        setKeyManagerForTesting(new GeminiKeyManager([fakeKey]));

        try {
            const slug = 'artigo-sem-audio-full-previo';

            // Requisição Web síncrona (sem opts.allowFullSynthesis)
            const res = await handleArticleAudioApi(
                new URL('http://localhost:8765/api/article-audio/generate'),
                'POST',
                {
                    origin: 'http://localhost:8765',
                    headers: new Headers({
                        'content-type': 'application/json'
                    }),
                    body: JSON.stringify({
                        slug,
                        kind: 'full',
                        title: 'Matéria Nova Que Causaria Timeout',
                        content: '<p>Primeiro parágrafo.</p><h2>Seção</h2><p>Segundo parágrafo.</p>'
                    })
                }
            );

            assert.equal(res.status, 409, 'Deveria retornar HTTP 409 Conflict');
            const data = JSON.parse(res.body);
            assert.equal(data.code, 'TTS_FULL_REQUIRES_CLI_PREGEN');
            assert.ok(data.error.includes('pré-gerada via CLI'));
        } finally {
            setKeyManagerForTesting(null);
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 7. Resumo (summary) continua permitido na rota síncrona
    await test('7. Rota síncrona permite gerar summary quando sintetizador responde normalmente', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-summary-allowed-test-'));
        setLocalAudioDirForTesting(tempDir);

        const fakeKey = 'AIzaFakeKeyForSummaryTest1234567890';
        setKeyManagerForTesting(new GeminiKeyManager([fakeKey]));

        // Mock global de fetch para simular countTokens + generateContent do resumo
        const originalFetch = globalThis.fetch;
        globalThis.fetch = async (url) => {
            const u = String(url);
            if (u.includes(':countTokens')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({ totalTokens: 35 })
                };
            }
            if (u.includes(':generateContent')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        candidates: [{
                            content: {
                                parts: [{
                                    inlineData: {
                                        mimeType: 'audio/wav',
                                        data: pcmToWav(sinePcm(2.2, 440, 0.7), 24000).toString('base64')
                                    }
                                }]
                            }
                        }]
                    })
                };
            }
            throw new Error(`URL inesperada: ${u}`);
        };

        try {
            const slug = 'artigo-resumo-rapido';
            const res = await handleArticleAudioApi(
                new URL('http://localhost:8765/api/article-audio/generate'),
                'POST',
                {
                    origin: 'http://localhost:8765',
                    headers: new Headers({
                        'content-type': 'application/json'
                    }),
                    body: JSON.stringify({
                        slug,
                        kind: 'summary',
                        text: 'Este é o resumo curto que cabe com folga nos 10 segundos da função.'
                    })
                }
            );

            assert.equal(res.status, 200, 'Resumo deve ser gerado com HTTP 200');
            const data = JSON.parse(res.body);
            assert.equal(data.ok, true);
            assert.equal(data.kind, 'summary');
            assert.ok(data.url.includes('/api/article-audio?slug='));
            assert.ok(data.hash);
        } finally {
            globalThis.fetch = originalFetch;
            setKeyManagerForTesting(null);
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 8. Falhas parciais em putArticleAudio: stageArticleAudio separa arquivos versionados da promoção de mKey
    await test('8. stageArticleAudio grava versionados imutáveis e promoteArticleAudio promove mKey com validação estrita', async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-stage-promote-test-'));
        setLocalAudioDirForTesting(tempDir);
        try {
            const slug = 'artigo-stage-promote';
            const { wav, validation } = makeProcessedWav(2.2);
            const script = buildFullScript({ content: 'Texto completo para teste de stage e promoção atômica.' });

            // Executa apenas o Estágio 1 (Stage)
            const staged = await stageArticleAudio(slug, 'full', {
                hash: script.hash,
                wav,
                processing: validation
            });

            assert.equal(staged.hash, script.hash);
            assert.equal(staged.wavSha256, validation.wavSha256);

            // Verifica que o versionado existe no storage
            const versionedMeta = await getArticleAudioMeta(slug, 'full', script.hash);
            assert.ok(versionedMeta, 'Metadado versionado vmKey deve existir após o stage');
            assert.equal(versionedMeta.hash, script.hash);

            // Verifica que o ponteiro principal mKey ainda NÃO foi promovido (simula falha antes da promoção)
            const mainMeta = await getArticleAudioMeta(slug, 'full');
            assert.equal(mainMeta, null, 'mKey não deve existir antes de promoteArticleAudio');

            // Agora executa a promoção com validação acústica (Estágio 2)
            const promoted = await promoteArticleAudio(slug, 'full', script.hash, {
                meta: staged,
                wav
            });
            assert.equal(promoted.hash, script.hash);

            // Agora o ponteiro principal mKey deve existir e apontar para a versão promovida
            const activeMeta = await getArticleAudioMeta(slug, 'full');
            assert.ok(activeMeta, 'mKey deve existir após promoteArticleAudio');
            assert.equal(activeMeta.hash, script.hash);
            assert.equal(activeMeta.wavSha256, validation.wavSha256);

            // Idempotência: re-execução da promoção não altera nem corrompe o estado
            const repromoted = await promoteArticleAudio(slug, 'full', script.hash, {
                meta: staged,
                wav
            });
            assert.equal(repromoted.hash, script.hash);
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    // 9. Reconciliação do Estado 1: storage possui WAV novo certificado, mas disco está ausente/defasado
    await test('9. Reconciliação recupera disco físico a partir do storage sem acionar sintetizador Gemini', async () => {
        const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-recon-1-'));
        const tempAssets = fs.mkdtempSync(path.join(os.tmpdir(), 'assets-recon-1-'));
        setLocalAudioDirForTesting(tempStorage);

        try {
            const slug = 'artigo-reconcilia-estado-1';
            const { wav, validation } = makeProcessedWav(2.2);
            const script = buildFullScript({ content: 'Texto da matéria para reconciliação do estado 1.' });

            // Persiste no storage (simulando que putArticleAudio concluiu com sucesso)
            await putArticleAudio(slug, 'full', {
                hash: script.hash,
                wav,
                processing: validation
            });

            // Simula que o arquivo físico no disco está ausente ou defasado (não gravado)
            const articleDir = path.join(tempAssets, slug);
            fs.mkdirSync(articleDir, { recursive: true });
            const diskFile = path.join(articleDir, 'full.wav');
            assert.equal(fs.existsSync(diskFile), false, 'Disco deve iniciar sem o arquivo');

            // Reconciliação lê do storage e atualiza o disco sem síntese
            const stored = await getArticleAudioWav(slug, 'full', script.hash);
            assert.ok(stored && stored.wav, 'WAV deve existir no storage');

            // Validação estrita antes de gravar no disco
            const verdict = verifyFullPublication(stored.meta, stored.wav, script.hash);
            assert.equal(verdict.ok, true, 'Certificado deve ser válido');

            // Gravação no disco físico recuperada
            fs.writeFileSync(diskFile, stored.wav);

            assert.ok(fs.existsSync(diskFile), 'Arquivo físico deve ter sido recuperado no disco');
            const recoveredBuf = fs.readFileSync(diskFile);
            assert.equal(sha256(recoveredBuf), validation.wavSha256, 'Hash SHA-256 do arquivo recuperado deve ser idêntico');
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempStorage, { recursive: true, force: true });
            fs.rmSync(tempAssets, { recursive: true, force: true });
        }
    });

    // 10. Reconciliação do Estado 2: WAV novo existe no disco, mas storage está defasado
    await test('10. Reconciliação recupera metadados no storage a partir de WAV físico íntegro sem acionar Gemini', async () => {
        const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-recon-2-'));
        setLocalAudioDirForTesting(tempStorage);

        try {
            const slug = 'artigo-reconcilia-estado-2';
            const { wav, validation } = makeProcessedWav(2.2);
            const script = buildFullScript({ content: 'Texto da matéria para reconciliação do estado 2.' });

            // Simula que o WAV foi gravado no repositório (comprovadamente certificado)
            // mas o storage ainda não tem o mKey para este hash
            const metaPrevia = {
                slug,
                kind: 'full',
                hash: script.hash,
                generatedAt: new Date().toISOString(),
                processingProfile: validation.profile,
                processingPipeline: validation.pipeline,
                integratedLufs: validation.integratedLufs,
                truePeakDbtp: validation.truePeakDbtp,
                wavSha256: validation.wavSha256
            };

            // Valida que o WAV físico em disco é compatível
            const verdict = verifyFullPublication(metaPrevia, wav, script.hash);
            assert.equal(verdict.ok, true, 'WAV físico em disco deve ter certificação válida');

            // Executa a auto-cura no storage (stage + promote) sem síntese
            await stageArticleAudio(slug, 'full', {
                hash: script.hash,
                wav,
                generatedAt: metaPrevia.generatedAt,
                processing: verdict.certificate
            });
            await promoteArticleAudio(slug, 'full', script.hash, {
                meta: metaPrevia,
                wav
            });

            // Confirma que o storage foi 100% restaurado
            const activeMeta = await getArticleAudioMeta(slug, 'full');
            assert.ok(activeMeta, 'mKey deve estar ativo no storage');
            assert.equal(activeMeta.hash, script.hash);
            assert.equal(activeMeta.wavSha256, validation.wavSha256);
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempStorage, { recursive: true, force: true });
        }
    });

    // 11. Limpeza segura de arquivos temporários órfãos com PID e grace period
    await test('11. cleanupOrphanTempFiles preserva temporários ativos e remove apenas órfãos com PID morto e > 15min', async () => {
        const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-test-'));

        try {
            const now = Date.now();
            const currentPid = process.pid;
            const deadPid = 99999999; // PID comprovadamente inexistente

            // 1. Temporário recente (< 15 min) com processo atual -> DEVE SER PRESERVADO
            const recentActive = path.join(testDir, `.full.${currentPid}.${now - 60_000}.tmp`);
            fs.writeFileSync(recentActive, 'recente ativo');

            // 2. Temporário antigo (> 15 min) mas com processo AINDA VIVO -> DEVE SER PRESERVADO
            const oldActive = path.join(testDir, `.full.${currentPid}.${now - (20 * 60 * 1000)}.tmp`);
            fs.writeFileSync(oldActive, 'antigo ativo');

            // 3. Temporário recente (< 15 min) com PID morto -> DEVE SER PRESERVADO (janela de segurança)
            const recentDead = path.join(testDir, `.full.${deadPid}.${now - 60_000}.tmp`);
            fs.writeFileSync(recentDead, 'recente morto');

            // 4. Temporário antigo (> 15 min) com PID MORTO -> DEVE SER REMOVIDO COM SEGURANÇA
            const oldDead = path.join(testDir, `.full.${deadPid}.${now - (20 * 60 * 1000)}.tmp`);
            fs.writeFileSync(oldDead, 'antigo morto');

            // 5. Arquivo oficial normal -> NUNCA REMOVIDO
            const normalFile = path.join(testDir, 'full.wav');
            fs.writeFileSync(normalFile, 'arquivo oficial');

            const cleaned = await cleanupOrphanTempFiles(testDir);
            assert.equal(cleaned, 1, 'Apenas o arquivo antigo com PID morto deve ser removido');

            assert.ok(fs.existsSync(recentActive), 'Temporário recente de processo ativo deve permanecer');
            assert.ok(fs.existsSync(oldActive), 'Temporário antigo de processo vivo deve ser preservado');
            assert.ok(fs.existsSync(recentDead), 'Temporário recente mesmo com PID morto deve ser preservado dentro do grace period');
            assert.equal(fs.existsSync(oldDead), false, 'Temporário antigo com PID morto deve ser limpo');
            assert.ok(fs.existsSync(normalFile), 'Arquivo oficial não deve ser tocado');
        } finally {
            fs.rmSync(testDir, { recursive: true, force: true });
        }
    });

    console.log(`\n--- Resumo dos testes de versionamento e timeout ---`);
    console.log(`Passaram: ${passed}`);
    console.log(`Falharam: ${failed}`);

    if (failed > 0) {
        process.exit(1);
    }
}

runTests().catch((err) => {
    console.error('Falha crítica nos testes:', err);
    process.exit(1);
});

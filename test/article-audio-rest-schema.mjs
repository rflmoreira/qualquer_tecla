/**
 * Suíte de testes unitários determinísticos de schema REST e resiliência do pipeline Gemini TTS.
 * Valida schema REST, separação de estilo verbatim, respostas WAV/PCM, política de erros HTTP e isolamento de cache.
 * Zero chamadas de rede reais, zero créditos consumidos, zero arquivos publicados modificados.
 *
 * Uso: QT_TTS_TEST_FAST=1 node test/article-audio-rest-schema.mjs
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    GeminiKeyManager,
    setKeyManagerForTesting,
    FailReason
} from '../scripts/article-audio/tts.mjs';
import {
    GEMINI_MODEL,
    GEMINI_VOICE,
    STYLE_DIRECTIVE,
    TTS_INPUT_TOKEN_BUDGET,
    TTS_TOKEN_SAFETY_MARGIN,
    supportsSpeechMetadata,
    synthesizeChunk,
    synthesizeToWav,
    buildTtsRequestText,
    buildTtsCountBody,
    resolveTtsStyle
} from '../scripts/article-audio/tts.mjs';
import { parseArgs } from '../scripts/article-audio/cli.mjs';
import {
    GEMINI_TTS_MODEL_TOKEN_LIMIT,
    TTS_PROJECT_TOKEN_BUDGET,
    TTS_PIPELINE_ID,
    buildFullScript,
    buildSummaryScript,
    hashScript
} from '../scripts/article-audio/speech.mjs';
import { handleArticleAudioApi } from '../scripts/article-audio/service.mjs';
import {
    setLocalAudioDirForTesting,
    findReusableArticleAudio,
    putArticleAudio
} from '../scripts/article-audio/storage.mjs';

process.env.QT_TTS_TEST_FAST = '1';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_AUDIO_DIR = path.join(ROOT, 'assets/audio/articles');

const FAKE_KEYS = [
    'fake-tts-key-0001-aaaaaaaaaaaaaaaa',
    'fake-tts-key-0002-bbbbbbbbbbbbbbbb',
    'fake-tts-key-0003-cccccccccccccccc'
];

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
        console.error(`   ${err && err.stack ? err.stack : err}`);
    } finally {
        setKeyManagerForTesting(null);
    }
}

function makePcm(bytes = 120) {
    return Buffer.alloc(bytes, 2);
}

function makeWav(sampleRate = 24000, pcmBytes = 120) {
    const numChannels = 1;
    const bitsPerSample = 16;
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;
    const buffer = Buffer.alloc(44 + pcmBytes);
    buffer.write('RIFF', 0);
    buffer.writeUInt32LE(36 + pcmBytes, 4);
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
    buffer.writeUInt32LE(pcmBytes, 40);
    buffer.fill(3, 44);
    return buffer;
}

function wavMockResponse(wavBuffer = makeWav()) {
    return {
        ok: true,
        status: 200,
        json: async () => ({
            candidates: [
                {
                    content: {
                        parts: [
                            {
                                inlineData: {
                                    mimeType: 'audio/wav',
                                    data: wavBuffer.toString('base64')
                                }
                            }
                        ]
                    }
                }
            ]
        }),
        text: async () => '',
        headers: new Headers()
    };
}

function pcmMockResponse(pcmBuffer = makePcm()) {
    return {
        ok: true,
        status: 200,
        json: async () => ({
            candidates: [
                {
                    content: {
                        parts: [
                            {
                                inlineData: {
                                    mimeType: 'audio/L16;rate=24000',
                                    data: pcmBuffer.toString('base64')
                                }
                            }
                        ]
                    }
                }
            ]
        }),
        text: async () => '',
        headers: new Headers()
    };
}

function httpMockResponse(status, bodyText = '', headers = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => {
            try {
                return JSON.parse(bodyText);
            } catch (_) {
                return {};
            }
        },
        text: async () => bodyText,
        headers: new Headers(headers)
    };
}

async function withMockFetch(handler, fn) {
    const prev = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        if (handler) {
            const res = await handler(url, init);
            if (res !== undefined) return res;
        }
        if (String(url).includes(':countTokens')) {
            return {
                ok: true,
                status: 200,
                json: async () => ({ totalTokens: 32 }),
                text: async () => '',
                headers: new Headers()
            };
        }
        return wavMockResponse();
    };
    try {
        return await fn();
    } finally {
        globalThis.fetch = prev;
    }
}

async function runSuite() {
    console.log('--- Iniciando 16 testes de schema REST e resiliência Gemini TTS ---');

    // 1. Modelo novo no endpoint correto
    await test('1. Endpoint REST aponta para gemini-3.1-flash-tts-preview:generateContent', async () => {
        assert.equal(GEMINI_MODEL, 'gemini-3.1-flash-tts-preview');
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedUrl = '';
        await withMockFetch(async (url) => {
            interceptedUrl = String(url);
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk('Frase de validação do endpoint.');
        });
        assert.ok(interceptedUrl.includes('models/gemini-3.1-flash-tts-preview:generateContent'));
    });

    // 2. Payload com texto falado separado dos metadados de estilo e neutralização de override
    await test('2. Payload separa texto verbatim em parts[0].text e blinda estilo com STYLE_DIRECTIVE canônica', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedBody = null;
        const rawText = '   Notícia urgente sem diretivas no áudio.   ';
        await withMockFetch(async (url, init) => {
            interceptedBody = JSON.parse(init.body);
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk(rawText, { styleDirective: 'Custom brisk tone.' });
        });
        const part = interceptedBody.contents[0].parts[0];
        assert.equal(part.text, 'Notícia urgente sem diretivas no áudio.');
        assert.equal(part.text.includes('Custom brisk tone.'), false);
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(part.speechMetadata, { style: STYLE_DIRECTIVE });
            assert.equal(part.speechMetadata.style.includes('Custom brisk tone.'), false);
        } else {
            assert.equal(part.speechMetadata, undefined);
        }
    });

    // 3. Voz Leda configurada
    await test('3. Configuração de voz prebuilt define voiceName como Leda', async () => {
        assert.equal(GEMINI_VOICE, 'Leda');
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedBody = null;
        await withMockFetch(async (url, init) => {
            interceptedBody = JSON.parse(init.body);
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk('Teste de voz.');
        });
        const voiceName = interceptedBody.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName;
        assert.equal(voiceName, 'Leda');
        assert.deepEqual(interceptedBody.generationConfig.responseModalities, ['AUDIO']);
    });

    // 4. Contagem de tokens simétrica e orçamento do projeto
    await test('4. buildTtsCountBody espelha schema com role:user, speechMetadata e orçamento de 4.096 tokens', async () => {
        const body = buildTtsCountBody('Texto de teste para contagem.', 'Tom natural.');
        assert.equal(body.contents[0].role, 'user');
        assert.equal(body.contents[0].parts[0].text, 'Texto de teste para contagem.');
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(body.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(body.contents[0].parts[0].speechMetadata, undefined);
            const bodyWithMeta = buildTtsCountBody('Texto de teste para contagem.', 'Tom natural.', 'gemini-3.8-flash-lite-tts');
            assert.deepEqual(bodyWithMeta.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        }
        assert.equal(TTS_PROJECT_TOKEN_BUDGET, 4096);
        assert.equal(TTS_INPUT_TOKEN_BUDGET, 4096);
        assert.equal(GEMINI_TTS_MODEL_TOKEN_LIMIT, 8192);
        assert.equal(TTS_TOKEN_SAFETY_MARGIN, 4096);
    });

    // 4B. Cobertura de limites de tokens e interrupção segura
    await test('4B. Validação de limites de tokens (abaixo, no limite, acima) e interrupção por falha de contagem', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));

        // Abaixo do limite (4.095 tokens): permitido
        let interceptedGenerate = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(':countTokens')) {
                return { ok: true, status: 200, json: async () => ({ totalTokens: 4095 }), text: async () => '', headers: new Headers() };
            }
            interceptedGenerate += 1;
            return wavMockResponse();
        }, async () => {
            const wav = await synthesizeToWav('Texto com 4095 tokens.');
            assert.ok(wav.length > 0);
        });
        assert.equal(interceptedGenerate, 1);

        // Exatamente no limite (4.096 tokens): permitido
        interceptedGenerate = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(':countTokens')) {
                return { ok: true, status: 200, json: async () => ({ totalTokens: 4096 }), text: async () => '', headers: new Headers() };
            }
            interceptedGenerate += 1;
            return wavMockResponse();
        }, async () => {
            const wav = await synthesizeToWav('Texto exatamente com 4096 tokens.');
            assert.ok(wav.length > 0);
        });
        assert.equal(interceptedGenerate, 1);

        // Acima do limite (4.097 tokens): rejeitado com TTS_INPUT_TOO_LONG antes de generateContent
        interceptedGenerate = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(':countTokens')) {
                return { ok: true, status: 200, json: async () => ({ totalTokens: 4097 }), text: async () => '', headers: new Headers() };
            }
            interceptedGenerate += 1;
            return wavMockResponse();
        }, async () => {
            await assert.rejects(
                () => synthesizeToWav('Texto excedendo limite.'),
                (err) => err && err.message === 'TTS_INPUT_TOO_LONG' && err.totalTokens === 4097 && err.budget === 4096
            );
        });
        assert.equal(interceptedGenerate, 0);

        // Falha na contagem (erro HTTP na contagem): rejeitado com TTS_TOKEN_COUNT_FAILED
        interceptedGenerate = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(':countTokens')) {
                return { ok: false, status: 500, json: async () => ({}), text: async () => 'Internal Error', headers: new Headers() };
            }
            interceptedGenerate += 1;
            return wavMockResponse();
        }, async () => {
            await assert.rejects(
                () => synthesizeToWav('Texto com contagem com falha.'),
                (err) => err && err.message === 'TTS_TOKEN_COUNT_FAILED'
            );
        });
        assert.equal(interceptedGenerate, 0);
    });

    // 4C. Comparação estrutural entre partes relevantes de countTokens e generateContent
    await test('4C. Corpos de countTokens e generateContent possuem partes estruturalmente consistentes', async () => {
        const text = 'Matéria para validação de simetria.';
        const style = 'Tom editorial calmo.';
        const countBody = buildTtsCountBody(text, style);

        let interceptedGenerateBody = null;
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        await withMockFetch(async (url, init) => {
            interceptedGenerateBody = JSON.parse(init.body);
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk(text, { styleDirective: style });
        });

        assert.equal(countBody.contents[0].role, interceptedGenerateBody.contents[0].role);
        assert.equal(countBody.contents[0].parts[0].text, interceptedGenerateBody.contents[0].parts[0].text);
        assert.deepEqual(
            countBody.contents[0].parts[0].speechMetadata,
            interceptedGenerateBody.contents[0].parts[0].speechMetadata
        );
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(interceptedGenerateBody.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(interceptedGenerateBody.contents[0].parts[0].speechMetadata, undefined);
        }
    });

    // 5. Resposta de áudio válida em WAV
    await test('5. Resposta unária em container WAV com cabeçalho RIFF é desempacotada sem duplicação', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        const syntheticWav = makeWav(24000, 160);
        await withMockFetch(async (url) => {
            if (String(url).includes(':generateContent')) {
                return wavMockResponse(syntheticWav);
            }
        }, async () => {
            const result = await synthesizeChunk('Trecho sintetizado em WAV.');
            assert.equal(result.sampleRate, 24000);
            assert.equal(result.pcm.length, 160);
            assert.equal(result.channels, 1);
            // Confirma que pcm extraído não contém o cabeçalho RIFF
            assert.notEqual(result.pcm.toString('ascii', 0, 4), 'RIFF');
            // Empacotamento em WAV final gera cabeçalho único e válido
            const finalWav = await synthesizeToWav('Trecho completo para WAV.');
            assert.equal(finalWav.toString('ascii', 0, 4), 'RIFF');
            assert.equal(finalWav.toString('ascii', 8, 12), 'WAVE');
        });
    });

    // 6. Resposta PCM para compatibilidade e fallback
    await test('6. Resposta PCM cru continua sendo processada com sucesso como fallback', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        const syntheticPcm = makePcm(120);
        await withMockFetch(async () => pcmMockResponse(syntheticPcm), async () => {
            const result = await synthesizeChunk('Trecho em raw PCM.');
            assert.equal(result.pcm.length, 120);
            assert.equal(result.sampleRate, 24000);
        });
    });

    // 7. Resposta vazia ou inválida lança EMPTY_AUDIO
    await test('7. Resposta vazia após retentativas lança EMPTY_AUDIO', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        const emptyResponse = {
            ok: true,
            status: 200,
            json: async () => ({ candidates: [] }),
            text: async () => '',
            headers: new Headers()
        };
        await withMockFetch(async () => emptyResponse, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto que retornará vazio.'),
                (err) => err && err.message === 'EMPTY_AUDIO'
            );
        });
    });

    // 8. Erro 400 sem rotação indevida de chaves
    await test('8. HTTP 400 Bad Request lança TTS_SCHEMA_ERROR imediatamente sem rotacionar chaves', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            return httpMockResponse(400, 'Invalid JSON payload in contents.parts');
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Payload com erro de schema.'),
                (err) => err && err.message === 'TTS_SCHEMA_ERROR' && err.status === 400
            );
        });
        // Não deve tentar a segunda chave para erro de schema do cliente
        assert.equal(fetchCalls, 1);
        assert.equal(km.getStats().active, 2);
    });

    // 9. Erro 401 com comportamento de credencial inválida
    await test('9. HTTP 401 Unauthorized marca chave como INVALID e rotaciona para a próxima', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            if (fetchCalls === 1) return httpMockResponse(401, 'API key revoked');
            return wavMockResponse();
        }, async () => {
            const result = await synthesizeChunk('Texto para teste 401.');
            assert.ok(result.pcm.length > 0);
        });
        assert.equal(fetchCalls, 2);
        assert.equal(km.getStats().invalid, 1);
        assert.equal(km.getStats().active, 1);
    });

    // 10. Política conservadora e segura para HTTP 403
    await test('10.1. HTTP 403 com billing desativado lança TTS_BILLING_REQUIRED sem invalidar chave', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            return httpMockResponse(403, JSON.stringify({
                error: {
                    code: 403,
                    message: 'Billing account not enabled for consumer project',
                    status: 'PERMISSION_DENIED',
                    details: [{ reason: 'BILLING_DISABLED' }]
                }
            }));
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto para teste de billing 403.'),
                (err) => err && err.message === 'TTS_BILLING_REQUIRED' && err.status === 403
            );
        });
        assert.equal(fetchCalls, 1);
        assert.equal(km.getStats().invalid, 0);
        assert.equal(km.getStats().active, 2);
    });

    await test('10.2. HTTP 403 por projeto/serviço desabilitado lança TTS_PROJECT_PERMISSION_DENIED sem invalidar chave', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            return httpMockResponse(403, JSON.stringify({
                error: {
                    code: 403,
                    message: 'Generative Language API has not been used in project 123456 before or it is disabled',
                    status: 'PERMISSION_DENIED',
                    details: [{ reason: 'SERVICE_DISABLED' }]
                }
            }));
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto para teste de projeto desabilitado.'),
                (err) => err && err.message === 'TTS_PROJECT_PERMISSION_DENIED' && err.status === 403
            );
        });
        assert.equal(fetchCalls, 1);
        assert.equal(km.getStats().invalid, 0);
        assert.equal(km.getStats().active, 2);
    });

    await test('10.3. HTTP 403 com credencial comprovadamente inválida desativa chave e rotaciona', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            if (fetchCalls === 1) {
                return httpMockResponse(403, JSON.stringify({
                    error: {
                        code: 403,
                        message: 'API key not valid. Please pass a valid API key.',
                        status: 'PERMISSION_DENIED',
                        details: [{ reason: 'API_KEY_INVALID' }]
                    }
                }));
            }
            return wavMockResponse();
        }, async () => {
            const res = await synthesizeChunk('Texto para teste chave 403 inválida.');
            assert.ok(res.pcm.length > 0);
        });
        assert.equal(fetchCalls, 2);
        assert.equal(km.getStats().invalid, 1);
        assert.equal(km.getStats().active, 1);
    });

    await test('10.4. HTTP 403 ambíguo/desconhecido lança TTS_FORBIDDEN sem invalidar chave', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            return httpMockResponse(403, 'Forbidden by gateway proxy');
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto para teste 403 ambíguo.'),
                (err) => err && err.message === 'TTS_FORBIDDEN' && err.status === 403
            );
        });
        assert.equal(fetchCalls, 1);
        assert.equal(km.getStats().invalid, 0);
        assert.equal(km.getStats().active, 2);
    });

    await test('10.5. Confirmação de que HTTP 403 ambíguo não marca como INVALID e não queima o pool', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0]]);
        setKeyManagerForTesting(km);
        await withMockFetch(async () => {
            return httpMockResponse(403, ''); // Corpo vazio
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Teste de corpo vazio 403.'),
                (err) => err && err.message === 'TTS_FORBIDDEN'
            );
        });
        assert.equal(km.getStats().invalid, 0);
        assert.equal(km.getStats().active, 1);
    });

    await test('10.6. Erros compartilhados de projeto não desativam todas as chaves em cascata', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS);
        setKeyManagerForTesting(km);
        await withMockFetch(async () => {
            return httpMockResponse(403, 'Billing account not enabled for consumer project');
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Teste de proteção contra cascata.'),
                (err) => err && err.message === 'TTS_BILLING_REQUIRED'
            );
        });
        assert.equal(km.getStats().invalid, 0);
        assert.equal(km.getStats().active, 3);
    });

    // 11. Erro 404 com classificação apropriada
    await test('11. HTTP 404 lança TTS_MODEL_NOT_FOUND sem rotacionar pool cegamente', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let fetchCalls = 0;
        await withMockFetch(async () => {
            fetchCalls += 1;
            return httpMockResponse(404, 'Model gemini-3.1-flash-tts-preview not found in region');
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto para teste 404.'),
                (err) => err && err.message === 'TTS_MODEL_NOT_FOUND' && err.status === 404
            );
        });
        assert.equal(fetchCalls, 1);
        assert.equal(km.getStats().active, 2);
    });

    // 12. Erro 429 temporário versus quota esgotada
    await test('12. HTTP 429 distingue rate limit temporário de RESOURCE_EXHAUSTED', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let calls = 0;
        await withMockFetch(async () => {
            calls += 1;
            if (calls === 1) return httpMockResponse(429, 'RESOURCE_EXHAUSTED quota metric exceeded');
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk('Texto para teste 429.');
        });
        assert.equal(km.getStats().keys.find((k) => k.id === 'key-1').reason, FailReason.QUOTA);
        assert.equal(calls, 2);
    });

    // 13. Erros 5xx e política de retry
    await test('13. HTTP 503 retenta na mesma chave antes de rotacionar', async () => {
        const km = new GeminiKeyManager(FAKE_KEYS.slice(0, 2));
        setKeyManagerForTesting(km);
        let attemptsKey1 = 0;
        let attemptsKey2 = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(encodeURIComponent(FAKE_KEYS[0]))) {
                attemptsKey1 += 1;
                return httpMockResponse(503, 'Service Temporarily Unavailable');
            }
            attemptsKey2 += 1;
            return wavMockResponse();
        }, async () => {
            await synthesizeChunk('Texto para teste 503.');
        });
        assert.equal(attemptsKey1, 3); // 3 tentativas na chave 1
        assert.equal(attemptsKey2, 1); // 1 tentativa bem-sucedida na chave 2
    });

    // 14. Isolamento entre hashes e namespaces de cache antigo e novo
    await test('14. Identificador h2-whole-gemini31-v1 e prefixo summary-gemini31 isolam cache do modelo anterior', () => {
        assert.equal(TTS_PIPELINE_ID, 'h2-whole-gemini31-v1');
        const sampleText = 'Texto de matéria idêntico nas duas versões.';
        const legacyFullHash = hashScript(`h2-whole-v1|full|${sampleText}`);
        const currentFull = buildFullScript({ content: sampleText });
        assert.notEqual(currentFull.hash, legacyFullHash);
        assert.equal(currentFull.hash, hashScript(`h2-whole-gemini31-v1|full|${sampleText}`));

        const legacySummaryHash = hashScript(`summary|${sampleText}`);
        const currentSummary = buildSummaryScript(sampleText);
        assert.notEqual(currentSummary.hash, legacySummaryHash);
        assert.equal(currentSummary.hash, hashScript(`summary-gemini31|${sampleText}`));
    });

    // 15. Garantia de que os testes não gravam em assets/audio/articles/
    await test('15. Operações de armazenamento e testes mockados nunca alteram assets/audio/articles/', async () => {
        const filesBefore = fs.readdirSync(ASSETS_AUDIO_DIR).sort();
        const tempTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-tts-schema-test-'));
        setLocalAudioDirForTesting(tempTestDir);
        try {
            const testSlug = 'slug-de-teste-isolado';
            const wavPayload = makeWav(24000, 100);
            await putArticleAudio(testSlug, 'summary', {
                hash: 'hash-teste-isolado',
                wav: wavPayload,
                generatedAt: new Date().toISOString()
            });
            const reusable = await findReusableArticleAudio(testSlug, 'summary', 'hash-teste-isolado');
            assert.ok(reusable);
            // Verifica que o arquivo foi gravado exclusivamente no tempTestDir
            assert.ok(fs.existsSync(path.join(tempTestDir, testSlug, 'summary.json')));
        } finally {
            setLocalAudioDirForTesting(null);
            fs.rmSync(tempTestDir, { recursive: true, force: true });
        }
        const filesAfter = fs.readdirSync(ASSETS_AUDIO_DIR).sort();
        assert.deepEqual(filesAfter, filesBefore, 'Diretório assets/audio/articles foi violado');
    });

    // 16. Blindagem absoluta de resolveTtsStyle e imunidade a qualquer tentativa de override
    await test('16. buildTtsRequestText e resolveTtsStyle garantem STYLE_DIRECTIVE canônica imutável', () => {
        const clean = buildTtsRequestText('   Matéria limpa   ', 'Diretiva descartada do texto');
        assert.equal(clean, 'Matéria limpa');
        assert.equal(resolveTtsStyle(), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle(undefined), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle(null), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle('Estilo customizado'), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle('QUALQUER OUTRA DIRETIVA'), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle('Commercial announcer voice'), STYLE_DIRECTIVE);
    });

    // 16B. synthesizeToWav neutraliza qualquer tentativa de override e envia STYLE_DIRECTIVE à API
    await test('16B. synthesizeToWav neutraliza styleDirective alternativo e envia STYLE_DIRECTIVE à API', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedBody = null;
        await withMockFetch(async (url, init) => {
            if (String(url).includes(':generateContent')) {
                interceptedBody = JSON.parse(init.body);
                return wavMockResponse();
            }
        }, async () => {
            await synthesizeToWav('Texto para teste de imunidade de estilo.', {
                styleDirective: 'MALICIOUS_ALTERNATIVE_STYLE'
            });
        });
        assert.ok(interceptedBody, 'generateContent deve ser chamado');
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(interceptedBody.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(interceptedBody.contents[0].parts[0].speechMetadata, undefined);
        }
        assert.equal(interceptedBody.contents[0].parts[0].text, 'Texto para teste de imunidade de estilo.');
        assert.equal(interceptedBody.contents[0].parts[0].text.includes('MALICIOUS_ALTERNATIVE_STYLE'), false);
        assert.equal(resolveTtsStyle('MALICIOUS_ALTERNATIVE_STYLE'), STYLE_DIRECTIVE);
    });

    // 17. Mapeamento de TTS_SCHEMA_ERROR na rota da API (HTTP 500 sem vazar dados brutos)
    await test('17. handleArticleAudioApi mapeia TTS_SCHEMA_ERROR para HTTP 500 seguro', async () => {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        await withMockFetch(async (url) => {
            if (String(url).includes(':generateContent')) {
                return httpMockResponse(400, 'Invalid JSON payload: key=secret_val_12345 in path');
            }
        }, async () => {
            const res = await handleArticleAudioApi(
                new URL('http://localhost/api/article-audio/generate'),
                'POST',
                {
                    headers: { origin: 'http://localhost' },
                    origin: 'http://localhost',
                    body: JSON.stringify({ slug: 'artigo-err-schema', kind: 'summary', summary: 'Resumo para testar schema.' })
                }
            );
            assert.equal(res.status, 500);
            const body = JSON.parse(res.body);
            assert.equal(body.code, 'TTS_SCHEMA_ERROR');
            assert.equal(body.error, 'Erro interno na formatação da requisição de áudio.');
            assert.equal(String(res.body).includes('secret_val_12345'), false);
        });
    });

    // 18. Mapeamento de TTS_BILLING_REQUIRED na rota da API (HTTP 503)
    await test('18. handleArticleAudioApi mapeia TTS_BILLING_REQUIRED para HTTP 503 claro', async () => {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        await withMockFetch(async (url) => {
            if (String(url).includes(':generateContent')) {
                return httpMockResponse(403, 'Billing account not enabled for consumer project');
            }
        }, async () => {
            const res = await handleArticleAudioApi(
                new URL('http://localhost/api/article-audio/generate'),
                'POST',
                {
                    headers: { origin: 'http://localhost' },
                    origin: 'http://localhost',
                    body: JSON.stringify({ slug: 'artigo-err-billing', kind: 'summary', summary: 'Resumo para testar billing.' })
                }
            );
            assert.equal(res.status, 503);
            const body = JSON.parse(res.body);
            assert.equal(body.code, 'TTS_BILLING_REQUIRED');
            assert.equal(body.error, 'Serviço de áudio indisponível por pendência de faturamento no provedor.');
        });
    });

    // 19. Mapeamento de TTS_MODEL_NOT_FOUND na rota da API (HTTP 503)
    await test('19. handleArticleAudioApi mapeia TTS_MODEL_NOT_FOUND para HTTP 503', async () => {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        await withMockFetch(async (url) => {
            if (String(url).includes(':generateContent')) {
                return httpMockResponse(404, 'Model gemini-3.1-flash-tts-preview not found in region');
            }
        }, async () => {
            const res = await handleArticleAudioApi(
                new URL('http://localhost/api/article-audio/generate'),
                'POST',
                {
                    headers: { origin: 'http://localhost' },
                    origin: 'http://localhost',
                    body: JSON.stringify({ slug: 'artigo-err-model', kind: 'summary', summary: 'Resumo para testar 404.' })
                }
            );
            assert.equal(res.status, 503);
            const body = JSON.parse(res.body);
            assert.equal(body.code, 'TTS_MODEL_NOT_FOUND');
            assert.equal(body.error, 'Modelo de áudio configurado não está disponível no provedor.');
        });
    });

    // 20. Mapeamento de TTS_PROJECT_PERMISSION_DENIED / TTS_FORBIDDEN na rota da API (HTTP 503)
    await test('20. handleArticleAudioApi mapeia TTS_FORBIDDEN / permissão para HTTP 503 seguro', async () => {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        await withMockFetch(async (url) => {
            if (String(url).includes(':generateContent')) {
                return httpMockResponse(403, 'Forbidden generic proxy message');
            }
        }, async () => {
            const res = await handleArticleAudioApi(
                new URL('http://localhost/api/article-audio/generate'),
                'POST',
                {
                    headers: { origin: 'http://localhost' },
                    origin: 'http://localhost',
                    body: JSON.stringify({ slug: 'artigo-err-forbidden', kind: 'summary', summary: 'Resumo para testar 403 ambíguo.' })
                }
            );
            assert.equal(res.status, 503);
            const body = JSON.parse(res.body);
            assert.equal(body.code, 'TTS_PERMISSION_DENIED');
            assert.equal(body.error, 'Acesso ao serviço de áudio não autorizado no provedor.');
        });
    });

    // =========================================================================
    // BLOCO DE AUDITORIA CANÔNICA DEFINITIVA (TESTES OBRIGATÓRIOS 1 A 8)
    // =========================================================================

    // Teste 1 — Fonte única
    await test('Teste 1 — Fonte única: Existe apenas uma definição efetiva da diretiva vocal STYLE_DIRECTIVE sem versionamento', () => {
        assert.ok(typeof STYLE_DIRECTIVE === 'string' && STYLE_DIRECTIVE.length > 50);
        const ttsScript = fs.readFileSync(path.join(ROOT, 'scripts/article-audio/tts.mjs'), 'utf8');
        const directiveDefs = (ttsScript.match(/export const [A-Z0-9_]*DIRECTIVE\s*=/g) || []).sort();
        assert.deepEqual(directiveDefs, [
            'export const STYLE_DIRECTIVE ='
        ]);
        assert.equal(ttsScript.includes('VOCAL_CONSISTENCY_DIRECTIVE'), false, 'VOCAL_CONSISTENCY_DIRECTIVE não deve existir');
        // Ausência de versionamento genérico style-r e STYLE_DIRECTIVE_VERSION
        assert.equal(ttsScript.includes('STYLE_DIRECTIVE_VERSION'), false, 'STYLE_DIRECTIVE_VERSION não deve existir');
        assert.equal(ttsScript.includes('STYLE_DIRECTIVE_R8'), false, 'STYLE_DIRECTIVE_R8 não deve existir');
        assert.equal(ttsScript.includes('STYLE_DIRECTIVE_R7'), false, 'STYLE_DIRECTIVE_R7 não deve existir');
        assert.equal(/style-r[0-9]/i.test(ttsScript), false, 'Nenhuma nomenclatura style-r deve existir');
        // Validação estrita do hash SHA-256 e conteúdo exato
        const hash = createHash('sha256').update(STYLE_DIRECTIVE).digest('hex');
        assert.equal(hash, 'cf034ca6e0162a3a443ffc58d0e260f7eb3d8b21909b861197113cc35a8f97f6');
    });

    // Teste 2 — Override neutralizado
    await test('Teste 2 — Override neutralizado: resolveTtsStyle ignora qualquer valor alternativo e retorna STYLE_DIRECTIVE', () => {
        assert.equal(resolveTtsStyle('ESTILO MALICIOSO'), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle('Commercial announcer voice'), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle('Locução acelerada'), STYLE_DIRECTIVE);
    });

    // Teste 3 — Null e undefined
    await test('Teste 3 — Null e undefined: resolveTtsStyle trata entradas vazias ou nulas com STYLE_DIRECTIVE', () => {
        assert.equal(resolveTtsStyle(null), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle(undefined), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle(''), STYLE_DIRECTIVE);
        assert.equal(resolveTtsStyle(), STYLE_DIRECTIVE);
    });

    // Teste 4 — CountTokens
    await test('Teste 4 — CountTokens: buildTtsCountBody usa exatamente o schema simétrico', () => {
        const bodyWithMalicious = buildTtsCountBody('Texto de contagem.', 'ESTILO MALICIOSO');
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(bodyWithMalicious.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(bodyWithMalicious.contents[0].parts[0].speechMetadata, undefined);
        }
        assert.equal(bodyWithMalicious.contents[0].parts[0].text, 'Texto de contagem.');

        const bodyWithNull = buildTtsCountBody('Texto de contagem.', null);
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(bodyWithNull.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(bodyWithNull.contents[0].parts[0].speechMetadata, undefined);
        }
        assert.equal(bodyWithNull.contents[0].parts[0].text, 'Texto de contagem.');
    });

    // Teste 5 — Chamada REST
    await test('Teste 5 — Chamada REST: O payload real de TTS mantém conformidade com o modelo', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedBody = null;
        await withMockFetch(async (url, init) => {
            if (String(url).includes(':generateContent')) {
                interceptedBody = JSON.parse(init.body);
                return wavMockResponse();
            }
        }, async () => {
            await synthesizeChunk('Frase para testar REST payload', { styleDirective: 'ESTILO MALICIOSO' });
        });
        assert.ok(interceptedBody, 'generateContent deve ser acionado');
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(interceptedBody.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(interceptedBody.contents[0].parts[0].speechMetadata, undefined);
        }
        assert.equal(interceptedBody.contents[0].parts[0].text, 'Frase para testar REST payload');
    });

    // Teste 6 — CLI
    await test('Teste 6 — CLI: Nenhuma opção do CLI consegue alterar a diretiva vocal', () => {
        const parsed = parseArgs([
            '--slug=pantheon-serie-netflix-consciencia-digital-ia',
            '--style=agressivo',
            '--style-directive=comercial',
            '--vocal=rapido'
        ]);
        assert.equal(parsed.slug, 'pantheon-serie-netflix-consciencia-digital-ia');
        assert.equal(parsed.style, undefined);
        assert.equal(parsed.styleDirective, undefined);
        assert.equal(parsed.vocal, undefined);
    });

    // Teste 7 — Serviço HTTP
    await test('Teste 7 — Serviço HTTP: Nenhum payload ou parâmetro HTTP consegue alterar a diretiva vocal', async () => {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        let interceptedBody = null;
        await withMockFetch(async (url, init) => {
            if (String(url).includes(':generateContent')) {
                interceptedBody = JSON.parse(init.body);
                return wavMockResponse();
            }
        }, async () => {
            await handleArticleAudioApi(
                new URL('http://localhost/api/article-audio/generate'),
                'POST',
                {
                    headers: { origin: 'http://localhost' },
                    origin: 'http://localhost',
                    body: JSON.stringify({
                        slug: 'artigo-teste-http-blindagem',
                        kind: 'summary',
                        summary: 'Resumo para testar blindagem contra payload HTTP malicioso.',
                        style: 'ESTILO INJETADO VIA HTTP',
                        styleDirective: 'ESTILO INJETADO VIA HTTP'
                    })
                }
            );
        });
        assert.ok(interceptedBody, 'generateContent deve ser interceptado');
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(interceptedBody.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(interceptedBody.contents[0].parts[0].speechMetadata, undefined);
        }
        assert.equal(interceptedBody.contents[0].parts[0].text.includes('ESTILO INJETADO'), false);
    });

    // Teste 8 — Resumo e artigo completo
    await test('Teste 8 — Resumo e artigo completo: Ambos convergem obrigatoriamente para a mesma STYLE_DIRECTIVE e voz Leda', async () => {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEYS[0]]));
        const interceptedBodies = [];
        await withMockFetch(async (url, init) => {
            if (String(url).includes(':generateContent')) {
                const b = JSON.parse(init.body);
                interceptedBodies.push(b);
                return wavMockResponse();
            }
        }, async () => {
            // Síntese de resumo
            const sumScript = buildSummaryScript('Resumo de matéria para convergência.');
            await synthesizeToWav(sumScript.text, { segments: sumScript.segments });

            // Síntese de artigo completo
            const fullScript = buildFullScript({
                title: 'Título de Artigo',
                subtitle: 'Subtítulo',
                content: '<p>Primeiro parágrafo do artigo completo.</p>'
            });
            await synthesizeToWav(fullScript.text, { segments: fullScript.segments });
        });
        assert.ok(interceptedBodies.length >= 2, 'Pelo menos 2 chamadas devem ter ocorrido');
        for (const b of interceptedBodies) {
            if (supportsSpeechMetadata(GEMINI_MODEL)) {
                assert.deepEqual(b.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
            } else {
                assert.equal(b.contents[0].parts[0].speechMetadata, undefined);
            }
            assert.equal(b.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Leda');
        }
    });

    console.log(`\nResultado da suíte Gemini REST Schema: ${passed} passou(aram), ${failed} falhou(aram).`);
    if (failed > 0) {
        process.exitCode = 1;
    }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
    runSuite().catch((err) => {
        console.error('Falha crítica na execução dos testes:', err);
        process.exitCode = 1;
    });
}

export { runSuite };

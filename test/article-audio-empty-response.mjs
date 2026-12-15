/**
 * Testes determinísticos e exaustivos de EMPTY_AUDIO, respostas malformadas e rotação no Gemini TTS.
 * Não realiza chamadas de rede reais e não publica arquivos em produção.
 *
 * Uso: QT_TTS_TEST_FAST=1 node test/article-audio-empty-response.mjs
 */
import assert from 'node:assert/strict';
import { GeminiKeyManager, setKeyManagerForTesting } from '../scripts/article-audio/tts.mjs';
import { synthesizeChunk } from '../scripts/article-audio/tts.mjs';
import { handleArticleAudioApi, resetArticleAudioSlugLocksForTesting } from '../scripts/article-audio/service.mjs';
import { setLocalAudioDirForTesting } from '../scripts/article-audio/storage.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.QT_TTS_TEST_FAST = '1';

const FAKE_KEYS = [
    'fake-key-empty-0001-aaaaaaaaaaaaaaaa',
    'fake-key-empty-0002-bbbbbbbbbbbbbbbb'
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
        resetArticleAudioSlugLocksForTesting();
    }
}

function validAudioResponse() {
    const pcm = Buffer.alloc(120, 2);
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
                                    data: pcm.toString('base64')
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

function missingInlineResponse() {
    return {
        ok: true,
        status: 200,
        json: async () => ({
            candidates: [
                {
                    content: {
                        parts: [
                            {
                                text: 'Desculpe, não posso gerar áudio para este pedido.'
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

function emptyDataResponse() {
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
                                    data: ''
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

function malformedJsonResponse() {
    return {
        ok: true,
        status: 200,
        json: async () => {
            throw new SyntaxError('Unexpected token < in JSON at position 0');
        },
        text: async () => '<html><body>502 Bad Gateway</body></html>',
        headers: new Headers()
    };
}

function corruptBase64Response() {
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
                                    data: '!!!-base64-invalido-e-corrompido-###'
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

async function withMockFetch(mockFn, testFn) {
    const original = globalThis.fetch;
    globalThis.fetch = mockFn;
    try {
        await testFn();
    } finally {
        globalThis.fetch = original;
    }
}

async function main() {
    console.log('--- Iniciando 7 testes de EMPTY_AUDIO e resiliência ---');

    // 1. Duas respostas vazias consecutivas na mesma chave e o limite exato de tentativas
    await test('1. Duas respostas vazias consecutivas na mesma chave respeitam limite exato de 2 tentativas', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0]]);
        setKeyManagerForTesting(km);
        let calls = 0;
        await withMockFetch(async () => {
            calls += 1;
            return emptyDataResponse();
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto teste.'),
                (err) => {
                    assert.equal(err.message, 'EMPTY_AUDIO');
                    assert.ok(err.detail.includes('Buffer de áudio decodificado'));
                    return true;
                }
            );
        });
        assert.equal(calls, 2); // 1 tentativa inicial + 1 retry na mesma chave
    });

    // 2. Recuperação na segunda tentativa, sem rotação desnecessária
    await test('2. Recuperação na 2ª tentativa ocorre na mesma chave sem rotacionar desnecessariamente', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0], FAKE_KEYS[1]]);
        setKeyManagerForTesting(km);
        let callsKey1 = 0;
        let callsKey2 = 0;
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(encodeURIComponent(FAKE_KEYS[0]))) {
                callsKey1 += 1;
                if (callsKey1 === 1) return missingInlineResponse();
                return validAudioResponse();
            }
            if (u.includes(encodeURIComponent(FAKE_KEYS[1]))) {
                callsKey2 += 1;
                return validAudioResponse();
            }
            return missingInlineResponse();
        }, async () => {
            const res = await synthesizeChunk('Texto recuperável.');
            assert.ok(res.pcm.length > 0);
            assert.equal(res.sampleRate, 24000);
        });
        assert.equal(callsKey1, 2); // Recuperou no retry da chave 1
        assert.equal(callsKey2, 0); // Chave 2 não foi acionada
        assert.equal(km.getStats().keys[0].successes, 1);
    });

    // 3. Rotação após esgotar as tentativas da primeira chave
    await test('3. Rotação ocorre somente após esgotar as 2 tentativas da primeira chave', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0], FAKE_KEYS[1]]);
        setKeyManagerForTesting(km);
        const sequence = [];
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(encodeURIComponent(FAKE_KEYS[0]))) {
                sequence.push('key-1');
                return emptyDataResponse();
            }
            if (u.includes(encodeURIComponent(FAKE_KEYS[1]))) {
                sequence.push('key-2');
                return validAudioResponse();
            }
            return emptyDataResponse();
        }, async () => {
            await synthesizeChunk('Texto para rotação.');
        });
        assert.deepEqual(sequence, ['key-1', 'key-1', 'key-2']);
    });

    // 4. Recuperação usando a chave seguinte
    await test('4. Recuperação usando a chave seguinte conclui com sucesso e marca estatística correta', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0], FAKE_KEYS[1]]);
        setKeyManagerForTesting(km);
        await withMockFetch(async (url) => {
            const u = String(url);
            if (u.includes(encodeURIComponent(FAKE_KEYS[0]))) {
                return missingInlineResponse();
            }
            if (u.includes(encodeURIComponent(FAKE_KEYS[1]))) {
                return validAudioResponse();
            }
            return emptyDataResponse();
        }, async () => {
            const res = await synthesizeChunk('Texto chave 2.');
            assert.ok(res.pcm.length > 0);
        });
        assert.equal(km.getStats().keys[0].successes, 0);
        assert.equal(km.getStats().keys[1].successes, 1);
    });

    // 5. Esgotamento de todas as chaves sem loop infinito
    await test('5. Esgotamento de todas as chaves falha com EMPTY_AUDIO sem loop infinito', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0], FAKE_KEYS[1]]);
        setKeyManagerForTesting(km);
        let totalCalls = 0;
        await withMockFetch(async () => {
            totalCalls += 1;
            return emptyDataResponse();
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto falha total.'),
                (err) => err.message === 'EMPTY_AUDIO'
            );
        });
        // 2 chaves * 2 tentativas cada = 4 chamadas no total
        assert.equal(totalCalls, 4);
    });

    // 6. JSON malformado e base64 inválido
    await test('6. JSON malformado e base64 corrompido são tratados e retentados como EMPTY_AUDIO', async () => {
        const km = new GeminiKeyManager([FAKE_KEYS[0]]);
        setKeyManagerForTesting(km);

        // Subteste 6a: JSON quebrado
        let jsonCalls = 0;
        await withMockFetch(async () => {
            jsonCalls += 1;
            return malformedJsonResponse();
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto json malformado.'),
                (err) => {
                    assert.equal(err.message, 'EMPTY_AUDIO');
                    assert.ok(err.detail.includes('Resposta JSON malformada'));
                    return true;
                }
            );
        });
        assert.equal(jsonCalls, 2);

        // Subteste 6b: Base64 corrompido
        let corruptCalls = 0;
        await withMockFetch(async () => {
            corruptCalls += 1;
            return corruptBase64Response();
        }, async () => {
            await assert.rejects(
                () => synthesizeChunk('Texto base64 corrompido.'),
                (err) => {
                    assert.equal(err.message, 'EMPTY_AUDIO');
                    assert.ok(err.detail.includes('Payload de áudio base64 corrompido ou inválido'));
                    return true;
                }
            );
        });
        assert.equal(corruptCalls, 2);
    });

    // 7. Garantia de que uma resposta vazia nunca seja tratada como áudio válido ou publicada
    await test('7. Garantia de que resposta vazia nunca é tratada como sucesso nem publicada pela API', async () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-test-empty-publish-'));
        setLocalAudioDirForTesting(tmpDir);

        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        const km = new GeminiKeyManager([FAKE_KEYS[0]]);
        setKeyManagerForTesting(km);

        try {
            await withMockFetch(async (url) => {
                const u = String(url);
                if (u.includes(':countTokens')) {
                    return {
                        ok: true,
                        status: 200,
                        json: async () => ({ totalTokens: 40 }),
                        text: async () => '',
                        headers: new Headers()
                    };
                }
                return emptyDataResponse();
            }, async () => {
                const response = await handleArticleAudioApi(
                    new URL('http://localhost/api/article-audio/generate'),
                    'POST',
                    {
                        headers: {
                            cookie: 'qt_admin_session=valid-test-session',
                            origin: 'http://localhost'
                        },
                        origin: 'http://localhost',
                        body: JSON.stringify({
                            slug: 'artigo-teste-nao-publicavel',
                            kind: 'summary',
                            summary: 'Resumo para teste de não publicação.'
                        })
                    }
                );
                assert.equal(response.status, 502);
                const body = JSON.parse(response.body);
                assert.equal(body.error, 'Não foi possível sintetizar este texto.');

                // Confirma que nenhum arquivo foi gravado no armazenamento
                const entries = fs.readdirSync(tmpDir);
                assert.equal(entries.length, 0);
            });
        } finally {
            delete process.env.QT_ALLOW_LOCAL_ADMIN_API;
            setLocalAudioDirForTesting(null);
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    console.log(`\n${passed} passou(aram), ${failed} falhou(aram).`);
    if (failed > 0) process.exitCode = 1;
}

main();

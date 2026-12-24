/**
 * Testes unitários e de contrato para scripts/advertising-proposal-api.mjs.
 * Todos os cenários usam mock de fetch — nenhum e-mail real é disparado.
 */
import assert from 'node:assert/strict';
import {
    createAdvertisingProposalHandler,
    DEFAULT_RECIPIENT,
    EMAIL_SUBJECT,
    ORIGIN_LABEL,
    RESEND_URL
} from '../scripts/advertising-proposal-api.mjs';

const TARGET_URL = new URL('https://qualquertecla.com.br/api/advertising-proposal');
const BASE_HEADERS = {
    'content-type': 'application/json; charset=utf-8'
};
const BASE_OPTS = {
    origin: 'https://qualquertecla.com.br',
    headers: BASE_HEADERS,
    clientIp: '203.0.113.20'
};

function withEmailEnv(values, fn) {
    const keys = ['RESEND_API_KEY', 'ADVERTISING_EMAIL_FROM', 'ADVERTISING_EMAIL_TO'];
    const backup = {};
    for (const k of keys) {
        backup[k] = process.env[k];
        if (values && k in values) {
            if (values[k] == null) delete process.env[k];
            else process.env[k] = values[k];
        } else {
            delete process.env[k];
        }
    }
    return Promise.resolve()
        .then(fn)
        .finally(() => {
            for (const k of keys) {
                if (backup[k] == null) delete process.env[k];
                else process.env[k] = backup[k];
            }
        });
}

function validPayload(overrides = {}) {
    return {
        channel: 'advertising',
        proposal:
            'Olá equipe! Gostaria de divulgar o lançamento da nossa plataforma de IA com vocês.',
        elapsedMs: 4_200,
        website: '',
        pageUrl: 'https://qualquertecla.com.br/noticia.html?slug=warp-code-ia-dev',
        articleSlug: 'warp-code-ia-dev',
        articleTitle: 'Warp Code acelera fluxo de IA',
        ...overrides
    };
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`✓  ${name}`);
}

await test('1. Métodos diferentes de POST retornam 405 com Allow: POST', async () => {
    const handler = createAdvertisingProposalHandler({
        fetchImpl: async () => {
            throw new Error('fetch não deve ser chamado');
        }
    });
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS']) {
        const res = await handler(TARGET_URL, method, BASE_OPTS);
        assert.equal(res.status, 405, `${method} deve retornar 405`);
        assert.equal(res.headers.Allow, 'POST');
        assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
    }
});

await test('2. SameSite bloqueia Origin estrangeiro (mesmo com Referer válido) sem CORS aberto', async () => {
    const handler = createAdvertisingProposalHandler({
        fetchImpl: async () => {
            throw new Error('fetch não deve ser chamado');
        }
    });
    const res = await handler(TARGET_URL, 'POST', {
        ...BASE_OPTS,
        origin: 'https://evil.example',
        referer: 'https://qualquertecla.com.br/noticia.html',
        body: JSON.stringify(validPayload())
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers['Access-Control-Allow-Origin'], undefined);
    const data = JSON.parse(res.body);
    assert.equal(data.ok, false);
    assert.equal(data.code, 'FORBIDDEN_ORIGIN');
});

await test('3. Content-Type inválido retorna 415', async () => {
    const handler = createAdvertisingProposalHandler();
    const res = await handler(TARGET_URL, 'POST', {
        ...BASE_OPTS,
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify(validPayload())
    });
    assert.equal(res.status, 415);
    assert.equal(JSON.parse(res.body).code, 'UNSUPPORTED_MEDIA_TYPE');
});

await test('4. Payload > 16KB retorna 413, JSON inválido e canal inválido retornam 400', async () => {
    const handler = createAdvertisingProposalHandler();

    const oversized = await handler(TARGET_URL, 'POST', {
        ...BASE_OPTS,
        body: JSON.stringify(validPayload({ proposal: 'a'.repeat(17_000) }))
    });
    assert.equal(oversized.status, 413);

    const badJson = await handler(TARGET_URL, 'POST', {
        ...BASE_OPTS,
        body: '{nao-e-json'
    });
    assert.equal(badJson.status, 400);
    assert.equal(JSON.parse(badJson.body).code, 'INVALID_JSON');

    const badChannel = await handler(TARGET_URL, 'POST', {
        ...BASE_OPTS,
        body: JSON.stringify(validPayload({ channel: 'chat' }))
    });
    assert.equal(badChannel.status, 400);
    assert.equal(JSON.parse(badChannel.body).code, 'INVALID_CHANNEL');
});

await test('5. Validação de conteúdo rejeita proposta vazia, curta, longa e repetitiva', async () => {
    const handler = createAdvertisingProposalHandler();

    for (const [label, proposal, expectedCode] of [
        ['vazia', '   ', 'PROPOSAL_TOO_SHORT'],
        ['curta', 'Quero anunciar', 'PROPOSAL_TOO_SHORT'],
        ['longa', 'Proposta detalhada '.repeat(250), 'PROPOSAL_TOO_LONG'],
        ['repetitiva', 'aaaaaaaaaaaaaaaaaaaa', 'PROPOSAL_INVALID']
    ]) {
        const res = await handler(TARGET_URL, 'POST', {
            ...BASE_OPTS,
            body: JSON.stringify(validPayload({ proposal }))
        });
        assert.equal(res.status, 400, `Caso ${label} deve retornar 400`);
        assert.equal(JSON.parse(res.body).code, expectedCode, `Código inesperado em ${label}`);
    }
});

await test('6. Honeypot e envio instantâneo bloqueiam antes de chamar o Resend', async () => {
    let fetchCalls = 0;
    const handler = createAdvertisingProposalHandler({
        fetchImpl: async () => {
            fetchCalls += 1;
            return { ok: true, status: 200, json: async () => ({ id: 're_never' }) };
        }
    });

    await withEmailEnv(
        {
            RESEND_API_KEY: 're_test_mock_key',
            ADVERTISING_EMAIL_FROM: 'Iara <noreply@dominio-verificado.test>'
        },
        async () => {
            const hpRes = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ website: 'https://spam.example' }))
            });
            assert.equal(hpRes.status, 400);
            assert.equal(JSON.parse(hpRes.body).code, 'SPAM_DETECTED');

            const fastRes = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ elapsedMs: 250 }))
            });
            assert.equal(fastRes.status, 400);
            assert.equal(JSON.parse(fastRes.body).code, 'TOO_FAST');
        }
    );

    assert.equal(fetchCalls, 0, 'Resend não deve ser acionado em spam/envio instantâneo');
});

await test('7. Sem RESEND_API_KEY ou ADVERTISING_EMAIL_FROM válido retorna 503 (nunca simula envio)', async () => {
    let fetchCalls = 0;
    const mockFetch = async () => {
        fetchCalls += 1;
        return { ok: true, status: 200 };
    };

    for (const [label, env] of [
        ['sem variáveis', {}],
        ['sem remetente', { RESEND_API_KEY: 're_mock_only' }],
        ['sem api key', { ADVERTISING_EMAIL_FROM: 'Iara <noreply@dominio-verificado.test>' }],
        [
            'remetente inválido',
            { RESEND_API_KEY: 're_mock_only', ADVERTISING_EMAIL_FROM: 'invalido\r\nbcc:x@y.com' }
        ]
    ]) {
        const handler = createAdvertisingProposalHandler({ fetchImpl: mockFetch });
        await withEmailEnv(env, async () => {
            const res = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload())
            });
            assert.equal(res.status, 503, `Caso ${label} deve retornar 503`);
            const data = JSON.parse(res.body);
            assert.equal(data.ok, false);
            assert.equal(data.code, 'EMAIL_SERVICE_UNAVAILABLE');
        });
    }

    assert.equal(fetchCalls, 0);
});

await test('8. Encaminhamento mockado no Resend inclui destinatário, assunto, origem, data/hora e escape HTML', async () => {
    const captured = [];
    const fixedNow = Date.parse('2026-12-24T12:30:45.000Z');
    const handler = createAdvertisingProposalHandler({
        nowImpl: () => fixedNow,
        fetchImpl: async (url, init) => {
            captured.push({ url, init, body: JSON.parse(init.body) });
            return {
                ok: true,
                status: 200,
                json: async () => ({ id: 're_mock_123' })
            };
        }
    });

    const proposalWithHtml =
        'Queremos patrocinar uma série mensal.\nContato: comercial@marca.example <script>alert(1)</script>';

    await withEmailEnv(
        {
            RESEND_API_KEY: 're_mock_secret_123',
            ADVERTISING_EMAIL_FROM: 'Iara <contato@dominio-verificado.example>'
        },
        async () => {
            const res = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: proposalWithHtml }))
            });
            assert.equal(res.status, 200);
            const data = JSON.parse(res.body);
            assert.equal(data.ok, true);
            assert.equal(data.receivedAt, '2026-12-24T12:30:45.000Z');
        }
    );

    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, RESEND_URL);
    assert.equal(captured[0].init.method, 'POST');
    assert.equal(captured[0].init.headers.Authorization, 'Bearer re_mock_secret_123');
    assert.deepEqual(captured[0].body.to, [DEFAULT_RECIPIENT]);
    assert.equal(captured[0].body.from, 'Iara <contato@dominio-verificado.example>');
    assert.equal(captured[0].body.subject, EMAIL_SUBJECT);
    assert.ok(captured[0].body.text.includes(ORIGIN_LABEL));
    assert.ok(captured[0].body.text.includes(proposalWithHtml));
    assert.ok(captured[0].body.text.includes('2026-12-24T12:30:45.000Z'));
    assert.ok(captured[0].body.html.includes(ORIGIN_LABEL));
    assert.equal(captured[0].body.html.includes('<script>'), false, 'HTML deve escapar tags');
    assert.ok(captured[0].body.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

await test('9. Deduplicação, cooldown e rate limit bloqueiam envios abusivos por IP', async () => {
    let now = Date.parse('2026-12-24T13:00:00.000Z');
    let fetchCalls = 0;
    const handler = createAdvertisingProposalHandler({
        nowImpl: () => now,
        cooldownMs: 30_000,
        rateLimitWindowMs: 10 * 60_000,
        rateLimitMax: 3,
        fetchImpl: async () => {
            fetchCalls += 1;
            return { ok: true, status: 200, json: async () => ({ id: `re_${fetchCalls}` }) };
        }
    });

    await withEmailEnv(
        {
            RESEND_API_KEY: 're_mock_key',
            ADVERTISING_EMAIL_FROM: 'Iara <noreply@dominio-verificado.example>'
        },
        async () => {
            const first = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Primeira proposta comercial válida para teste.' }))
            });
            assert.equal(first.status, 200);

            // Mesmo texto imediato -> DUPLICATE_PROPOSAL
            const dup = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Primeira proposta comercial válida para teste.' }))
            });
            assert.equal(dup.status, 429);
            assert.equal(JSON.parse(dup.body).code, 'DUPLICATE_PROPOSAL');

            // Texto diferente dentro do cooldown de 30s -> RATE_LIMITED
            const tooSoon = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Segunda proposta comercial distinta para teste.' }))
            });
            assert.equal(tooSoon.status, 429);
            assert.equal(JSON.parse(tooSoon.body).code, 'RATE_LIMITED');

            // Após cooldown, mais duas propostas atingem teto (3 por 10 min)
            now += 31_000;
            const second = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Segunda proposta comercial distinta após espera.' }))
            });
            assert.equal(second.status, 200);

            now += 31_000;
            const third = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Terceira proposta comercial distinta após espera.' }))
            });
            assert.equal(third.status, 200);

            now += 31_000;
            const fourth = await handler(TARGET_URL, 'POST', {
                ...BASE_OPTS,
                body: JSON.stringify(validPayload({ proposal: 'Quarta proposta comercial deve sofrer rate limit.' }))
            });
            assert.equal(fourth.status, 429);
            assert.equal(JSON.parse(fourth.body).code, 'RATE_LIMITED');
        }
    );

    assert.equal(fetchCalls, 3);
});

await test('10. Timeout (504) e erro upstream (502) não vazam detalhes e permitem reenvio', async () => {
    let attempt = 0;
    const handler = createAdvertisingProposalHandler({
        fetchImpl: async () => {
            attempt += 1;
            if (attempt === 1) {
                const err = new Error('The operation timed out');
                err.name = 'TimeoutError';
                throw err;
            }
            if (attempt === 2) {
                return {
                    ok: false,
                    status: 500,
                    text: async () => 'internal-secret-leak-token-xyz'
                };
            }
            return { ok: true, status: 200, json: async () => ({ id: 're_retry_ok' }) };
        }
    });

    await withEmailEnv(
        {
            RESEND_API_KEY: 're_mock_key',
            ADVERTISING_EMAIL_FROM: 'Iara <noreply@dominio-verificado.example>'
        },
        async () => {
            const payload = JSON.stringify(
                validPayload({ proposal: 'Proposta persistente para testar retry após falha.' })
            );

            const r1 = await handler(TARGET_URL, 'POST', { ...BASE_OPTS, body: payload });
            assert.equal(r1.status, 504);
            assert.equal(JSON.parse(r1.body).code, 'EMAIL_TIMEOUT');

            const r2 = await handler(TARGET_URL, 'POST', { ...BASE_OPTS, body: payload });
            assert.equal(r2.status, 502);
            assert.equal(r2.body.includes('internal-secret-leak-token-xyz'), false);

            // Dedupe/cooldown não deve ter sido gravado em falhas -> 3ª tentativa passa
            const r3 = await handler(TARGET_URL, 'POST', { ...BASE_OPTS, body: payload });
            assert.equal(r3.status, 200);
            assert.equal(JSON.parse(r3.body).ok, true);
        }
    );

    assert.equal(attempt, 3);
});

console.log(`\n✓ advertising-proposal-api.mjs: ${passed} testes aprovados (Resend 100% mockado).`);

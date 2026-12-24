import assert from 'node:assert/strict';
import {
    createRateLimiter,
    isSameSiteBrowserRequest
} from '../scripts/lib/http-api-utils.mjs';
import { handleAiSummaryApi } from '../scripts/ai-summary-api.mjs';
import { handleArticleAudioApi } from '../scripts/article-audio/service.mjs';
import { handleGoogleImagesApi } from '../scripts/google-images-api.mjs';
import { handleUnsplashBackgroundApi } from '../scripts/unsplash-background-api.mjs';
import { handleAdvertisingProposalApi } from '../scripts/advertising-proposal-api.mjs';

// 1. Matriz completa SameSite
const targetHttps = new URL('https://qualquertecla.com.br/api/ai-summary');
const targetLocal = new URL('http://127.0.0.1:8765/api/unsplash/background');

const sameSiteCases = [
    ['Origin válido', targetHttps, { origin: 'https://qualquertecla.com.br' }, {}, true],
    ['Origin válido com porta :443 explícita em https', targetHttps, { origin: 'https://qualquertecla.com.br:443' }, {}, true],
    ['Origin estrangeiro', targetHttps, { origin: 'https://evil.example' }, {}, false],
    ['Origin ausente com Referer válido', targetHttps, { referer: 'https://qualquertecla.com.br/admin/autores.html' }, {}, true],
    ['Origin ausente com Referer inválido', targetHttps, { referer: 'https://evil.example/admin' }, {}, false],
    ['Origin estrangeiro com Referer válido (DEVE BLOQUEAR)', targetHttps, { origin: 'https://evil.example', referer: 'https://qualquertecla.com.br/admin/autores.html' }, {}, false],
    ['Origin válido com Referer estrangeiro (Origin autoritativo)', targetHttps, { origin: 'https://qualquertecla.com.br', referer: 'https://evil.example/link' }, {}, true],
    ['Ambos ausentes (externo, allowLocalWithoutOrigin=false)', targetHttps, {}, { allowLocalWithoutOrigin: false }, false],
    ['Ambos ausentes (externo, allowLocalWithoutOrigin=true — não libera host externo!)', targetHttps, {}, { allowLocalWithoutOrigin: true }, false],
    ['Requisição local sem cabeçalhos (allowLocalWithoutOrigin=false)', targetLocal, {}, { allowLocalWithoutOrigin: false }, false],
    ['Requisição local sem cabeçalhos (allowLocalWithoutOrigin=true)', targetLocal, {}, { allowLocalWithoutOrigin: true }, true],
    ['Cabeçalho Origin malformado ("null") com Referer válido (DEVE BLOQUEAR)', targetHttps, { origin: 'null', referer: 'https://qualquertecla.com.br/' }, {}, false],
    ['Cabeçalho Origin javascript: malformado', targetHttps, { origin: 'javascript:alert(1)' }, {}, false],
    ['Porta diferente em local (:8766 vs :8765)', targetLocal, { origin: 'http://127.0.0.1:8766' }, {}, false],
    ['Protocolo diferente (http vs https)', targetHttps, { origin: 'http://qualquertecla.com.br' }, {}, false],
    ['Subdomínio diferente', targetHttps, { origin: 'https://sub.qualquertecla.com.br' }, {}, false],
    ['Sufixo malicioso (qualquertecla.com.br.evil.com)', targetHttps, { origin: 'https://qualquertecla.com.br.evil.com' }, {}, false],
    ['URL alvo não-HTTP (file:)', new URL('file:///tmp/x'), { origin: 'https://qualquertecla.com.br' }, { allowLocalWithoutOrigin: true }, false]
];

for (const [label, u, opts, cfg, expected] of sameSiteCases) {
    assert.equal(isSameSiteBrowserRequest(u, opts, cfg), expected, `Falha SameSite case: ${label}`);
}

// 2. Poda de buckets no rate limiter mesmo durante flood acima de max
{
    const limiter = createRateLimiter({ windowMs: 15, max: 1, maxBuckets: 3 });
    assert.equal(limiter('10.0.0.1'), true);
    assert.equal(limiter('10.0.0.2'), true);
    assert.equal(limiter('10.0.0.3'), true);
    assert.equal(limiter('10.0.0.4'), true);
    await new Promise((r) => setTimeout(r, 30));
    // Flood de IPs novos ou repetidos deve disparar poda antes do early return
    assert.equal(limiter('10.0.0.5'), true);
    assert.equal(limiter('10.0.0.5'), false); // bloqueado — garante que o caminho de poda antes de return false também não quebra o bloqueio
}

// 3. Regressão dos 4 endpoints HTTP (Origin estrangeiro + Referer válido -> 403 / 401; isolamento de buckets)
const prevLocal = process.env.QT_ALLOW_LOCAL_ADMIN_API;
try {
    process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';

    // 3a. ai-summary: Origin estrangeiro + Referer válido deve retornar 403
    const aiRes = await handleAiSummaryApi(new URL('http://127.0.0.1:8765/api/ai-summary'), 'POST', {
        clientIp: '198.51.100.10',
        origin: 'https://evil.example',
        referer: 'http://127.0.0.1:8765/admin/nova-noticia.html',
        headers: {},
        body: JSON.stringify({ title: 'Teste', content: 'Texto' })
    });
    assert.equal(aiRes.status, 403, 'ai-summary deve bloquear Origin estrangeiro mesmo com Referer local');

    // 3b. google-images: Origin estrangeiro + Referer válido deve retornar 403
    const giRes = await handleGoogleImagesApi(new URL('http://127.0.0.1:8765/api/google-images/search?query=tech'), 'GET', {
        clientIp: '198.51.100.10',
        origin: 'https://evil.example',
        referer: 'http://127.0.0.1:8765/admin/nova-noticia.html',
        headers: {}
    });
    assert.equal(giRes.status, 403, 'google-images deve bloquear Origin estrangeiro mesmo com Referer local');

    // 3c. unsplash-background: Origin estrangeiro + Referer válido deve retornar 403
    const unRes = await handleUnsplashBackgroundApi(new URL('http://127.0.0.1:8765/api/unsplash/background'), 'GET', {
        clientIp: '198.51.100.10',
        origin: 'https://evil.example',
        referer: 'http://127.0.0.1:8765/admin/index.html'
    });
    assert.equal(unRes.status, 403, 'unsplash-background deve bloquear Origin estrangeiro mesmo com Referer local');

    // 3d. article-audio/generate: Origin estrangeiro + Referer válido sem Bearer token válido deve ser 401
    const prevEnv = process.env.NODE_ENV;
    process.env.QT_ALLOW_LOCAL_ADMIN_API = '0';
    process.env.NODE_ENV = 'production';
    const aaRes = await handleArticleAudioApi(new URL('http://127.0.0.1:8765/api/article-audio/generate'), 'POST', {
        clientIp: '198.51.100.10',
        origin: 'https://evil.example',
        referer: 'http://127.0.0.1:8765/admin/nova-noticia.html',
        headers: {},
        body: JSON.stringify({ slug: 'x', kind: 'summary' })
    });
    assert.equal(aaRes.status, 401, 'article-audio deve negar mesmo-site bypass quando Origin é estrangeiro');
    process.env.NODE_ENV = prevEnv;
    process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';

    // 3e. Isolamento de buckets entre endpoints (esgotar google-images para IP não bloqueia ai-summary/unsplash)
    const testIp = '203.0.113.77';
    for (let i = 0; i < 15; i++) {
        await handleGoogleImagesApi(new URL('http://127.0.0.1:8765/api/google-images/search'), 'GET', {
            clientIp: testIp,
            origin: 'http://127.0.0.1:8765',
            headers: {}
        });
    }
    const giBlocked = await handleGoogleImagesApi(new URL('http://127.0.0.1:8765/api/google-images/search'), 'GET', {
        clientIp: testIp,
        origin: 'http://127.0.0.1:8765',
        headers: {}
    });
    assert.equal(giBlocked.status, 429, '16a requisição no mesmo endpoint deve retornar 429');

    const aiStillAllowed = await handleAiSummaryApi(new URL('http://127.0.0.1:8765/api/ai-summary'), 'POST', {
        clientIp: testIp,
        origin: 'http://127.0.0.1:8765',
        headers: {},
        body: '{}'
    });
    assert.notEqual(aiStillAllowed.status, 429, 'Bucket de ai-summary deve permanecer isolado de google-images');

    // 3f. advertising-proposal: Origin estrangeiro + Referer válido -> 403 sem CORS aberto; bucket isolado
    const advBlocked = await handleAdvertisingProposalApi(
        new URL('http://127.0.0.1:8765/api/advertising-proposal'),
        'POST',
        {
            clientIp: testIp,
            origin: 'https://evil.example',
            referer: 'http://127.0.0.1:8765/noticia.html',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                channel: 'advertising',
                proposal: 'Proposta de teste para validar bloqueio same-origin.',
                elapsedMs: 3000
            })
        }
    );
    assert.equal(advBlocked.status, 403, 'advertising-proposal deve bloquear Origin estrangeiro mesmo com Referer local');
    assert.equal(advBlocked.headers['Access-Control-Allow-Origin'], undefined, 'advertising-proposal não deve ampliar CORS');

    const advSameSite = await handleAdvertisingProposalApi(
        new URL('http://127.0.0.1:8765/api/advertising-proposal'),
        'POST',
        {
            clientIp: testIp,
            origin: 'http://127.0.0.1:8765',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                channel: 'advertising',
                proposal: 'Proposta de teste para validar isolamento do rate limit.',
                elapsedMs: 3000
            })
        }
    );
    assert.notEqual(advSameSite.status, 429, 'Bucket de advertising-proposal deve permanecer isolado de google-images');
} finally {
    if (prevLocal == null) delete process.env.QT_ALLOW_LOCAL_ADMIN_API;
    else process.env.QT_ALLOW_LOCAL_ADMIN_API = prevLocal;
}


// 4. F-09.2 Unsplash: TimeoutError -> 504 + mascaramento de erros inesperados
{
    const prevKey = process.env.UNSPLASH_ACCESS_KEY;
    const prevFetch = globalThis.fetch;
    try {
        process.env.UNSPLASH_ACCESS_KEY = 'fake-unsplash-key';
        globalThis.fetch = async () => {
            const err = new Error('The operation timed out');
            err.name = 'TimeoutError';
            throw err;
        };
        const toRes = await handleUnsplashBackgroundApi(new URL('http://127.0.0.1:8765/api/unsplash/background?collection=123'), 'GET', {
            clientIp: '198.51.100.55',
            origin: 'http://127.0.0.1:8765'
        });
        assert.equal(toRes.status, 504, 'TimeoutError no Unsplash deve retornar 504');
        const toBody = JSON.parse(toRes.body);
        assert.equal(toBody.code, 'UNSPLASH_TIMEOUT');

        globalThis.fetch = async () => {
            throw new TypeError('raw internal socket path leak /etc/secret');
        };
        const rawRes = await handleUnsplashBackgroundApi(new URL('http://127.0.0.1:8765/api/unsplash/background?collection=123'), 'GET', {
            clientIp: '198.51.100.56',
            origin: 'http://127.0.0.1:8765'
        });
        assert.equal(rawRes.status, 502);
        assert.equal(rawRes.body.includes('/etc/secret'), false, 'Erros inesperados não devem vazar detalhes internos');
    } finally {
        globalThis.fetch = prevFetch;
        if (prevKey == null) delete process.env.UNSPLASH_ACCESS_KEY;
        else process.env.UNSPLASH_ACCESS_KEY = prevKey;
    }
}

console.log(`✓ F-08 + F-09.1 HTTP Security & Rate Limiter (${sameSiteCases.length} casos SameSite + 4 endpoints + isolamento): APROVADO`);

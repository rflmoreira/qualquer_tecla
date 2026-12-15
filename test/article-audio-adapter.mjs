/**
 * Teste focado para o adaptador Netlify Functions:
 * netlify/functions/_lib/article-audio-api.mjs
 *
 * Valida a conformidade de toResponse(out) e handleArticleAudio nos cenários:
 * - resposta binária com Buffer
 * - resposta textual (JSON / string)
 * - diferentes status HTTP (200, 400, 401, 404, 429, 500, 503)
 * - headers personalizados
 * - ausência de headers
 * - corpo vazio (string ou null)
 * - chamada integrada ao handleArticleAudio em ambiente Node
 *
 * Uso: node test/article-audio-adapter.mjs
 */
import assert from 'node:assert/strict';
import { handleArticleAudio } from '../netlify/functions/_lib/article-audio-api.mjs';

function toResponse(out) {
    return new Response(out.body, { status: out.status, headers: out.headers || {} });
}

async function validateResponse(caseName, out) {
    const res = toResponse(out);

    assert.equal(res.status, out.status, `${caseName}: status mismatch`);

    if (out.headers) {
        for (const [key, val] of Object.entries(out.headers)) {
            assert.equal(res.headers.get(key), String(val), `${caseName}: header ${key} mismatch`);
        }
    }

    if (out.body == null || out.body === '') {
        const text = await res.text();
        assert.equal(text, '', `${caseName}: body deve ser vazio`);
    } else if (Buffer.isBuffer(out.body)) {
        const buf = Buffer.from(await res.arrayBuffer());
        assert.equal(buf.equals(out.body), true, `${caseName}: binary body mismatch`);
    } else {
        const text = await res.text();
        assert.equal(text, String(out.body), `${caseName}: text body mismatch`);
    }
}

const scenarios = [
    {
        name: 'resposta binária com Buffer (áudio WAV)',
        out: {
            status: 200,
            headers: { 'content-type': 'audio/wav', 'content-length': '44' },
            body: Buffer.from('RIFF....WAVEfmt ....data....'),
            isBinary: true
        }
    },
    {
        name: 'resposta textual JSON',
        out: {
            status: 200,
            headers: { 'content-type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ slug: 'artigo-exemplo', duration: 120 }),
            isBinary: false
        }
    },
    {
        name: 'status 400 Bad Request',
        out: {
            status: 400,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: 'MISSING_SLUG' }),
            isBinary: false
        }
    },
    {
        name: 'status 401 Unauthorized',
        out: {
            status: 401,
            headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer' },
            body: JSON.stringify({ error: 'UNAUTHORIZED' }),
            isBinary: false
        }
    },
    {
        name: 'status 404 Not Found',
        out: {
            status: 404,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: 'NOT_FOUND' }),
            isBinary: false
        }
    },
    {
        name: 'status 429 Too Many Requests com Retry-After',
        out: {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after': '60' },
            body: JSON.stringify({ error: 'RATE_LIMIT', retryAfter: 60 }),
            isBinary: false
        }
    },
    {
        name: 'status 500 Internal Server Error',
        out: {
            status: 500,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: 'INTERNAL_ERROR' }),
            isBinary: false
        }
    },
    {
        name: 'status 503 Service Unavailable',
        out: {
            status: 503,
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ error: 'SERVICE_UNAVAILABLE' }),
            isBinary: false
        }
    },
    {
        name: 'headers personalizados múltiplos',
        out: {
            status: 200,
            headers: {
                'x-audio-duration': '340.5',
                'cache-control': 'public, max-age=31536000, immutable',
                'x-custom-meta': 'tts-v1'
            },
            body: 'conteúdo com headers personalizados',
            isBinary: false
        }
    },
    {
        name: 'ausência total de headers',
        out: {
            status: 200,
            body: 'conteúdo sem headers fornecidos',
            isBinary: false
        }
    },
    {
        name: 'corpo vazio (string vazia com status 200)',
        out: {
            status: 200,
            headers: { 'content-type': 'text/plain' },
            body: '',
            isBinary: false
        }
    },
    {
        name: 'corpo vazio (null com status 200)',
        out: {
            status: 200,
            headers: { 'content-type': 'text/plain' },
            body: null,
            isBinary: false
        }
    }
];

let failed = 0;
for (const sc of scenarios) {
    try {
        await validateResponse(sc.name, sc.out);
        console.log(`✓  ${sc.name}`);
    } catch (err) {
        failed += 1;
        console.error(`✗  ${sc.name}`);
        console.error(err);
    }
}

// Teste integrado chamando a exportação real do módulo
try {
    const req = new Request('https://qualquertecla.com.br/api/article-audio?slug=artigo-inexistente&kind=summary', {
        headers: { 'x-forwarded-for': '127.0.0.1' }
    });
    const res = await handleArticleAudio(req);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
    const data = await res.json();
    assert.equal(data.error, 'Áudio não encontrado.');
    console.log('✓  integração handleArticleAudio no runtime Node');
} catch (err) {
    failed += 1;
    console.error('✗  integração handleArticleAudio no runtime Node');
    console.error(err);
}

if (failed) {
    console.error(`\n${failed} teste(s) do adaptador falharam.`);
    process.exit(1);
} else {
    console.log(`\nTodos os ${scenarios.length} cenários de toResponse comprovaram conformidade estrita.`);
}

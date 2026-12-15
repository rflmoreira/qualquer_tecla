import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mainJsCode = fs.readFileSync(path.join(ROOT, 'assets/js/main.js'), 'utf8');

// Executar main.js em sandbox mínimo
const sandbox = {
    window: {
        addEventListener: () => {},
        removeEventListener: () => {}
    },
    document: {
        querySelectorAll: () => [],
        getElementById: () => null,
        addEventListener: () => {},
        removeEventListener: () => {}
    },
    console
};
sandbox.window.window = sandbox.window;
sandbox.window.document = sandbox.document;
sandbox.globalThis = sandbox.window;

vm.runInNewContext(mainJsCode, sandbox);

const resolveArticleAudioUrl = sandbox.window.resolveArticleAudioUrl;
assert.equal(typeof resolveArticleAudioUrl, 'function', 'resolveArticleAudioUrl deve estar disponível globalmente no window');

let passed = 0;
function test(name, fn) {
    try {
        fn();
        console.log(`✓  ${name}`);
        passed++;
    } catch (e) {
        console.error(`✗  ${name}`);
        console.error(e);
        process.exit(1);
    }
}

console.log('--- Iniciando testes de regressão de resolveArticleAudioUrl ---');

test('1. Retorna vazio para URL nula, indefinida ou vazia', () => {
    assert.equal(resolveArticleAudioUrl(''), '');
    assert.equal(resolveArticleAudioUrl(null), '');
    assert.equal(resolveArticleAudioUrl(undefined), '');
    assert.equal(resolveArticleAudioUrl('   '), '');
});

test('2. Preserva URLs relativas simples sem hash', () => {
    assert.equal(resolveArticleAudioUrl('assets/audio/articles/slug/full.wav'), 'assets/audio/articles/slug/full.wav');
});

test('3. Aplica ?v= com os 12 primeiros caracteres do hash quando não há query string', () => {
    const hash = 'a8dd1d226bbe3a38ab2f68b49d60071dd0337227899d8e28bcc3db4bf91768f7';
    const expected = 'assets/audio/articles/slug/full.wav?v=a8dd1d226bbe';
    assert.equal(resolveArticleAudioUrl('assets/audio/articles/slug/full.wav', hash), expected);
});

test('4. Aplica &v= quando já existem outros parâmetros de query string na URL', () => {
    const hash = 'a8dd1d226bbe3a38ab2f68b49d60071dd0337227899d8e28bcc3db4bf91768f7';
    const url = 'assets/audio/articles/slug/full.wav?source=cdn';
    const expected = 'assets/audio/articles/slug/full.wav?source=cdn&v=a8dd1d226bbe';
    assert.equal(resolveArticleAudioUrl(url, hash), expected);
});

test('5. Não sobrescreve versão já presente na URL (?v= existente)', () => {
    const url = 'assets/audio/articles/slug/full.wav?v=existing1234';
    const hash = 'a8dd1d226bbe3a38ab2f68b49d60071dd0337227899d8e28bcc3db4bf91768f7';
    assert.equal(resolveArticleAudioUrl(url, hash), url);
});

test('6. Não sobrescreve versão já presente na URL (&v= existente)', () => {
    const url = 'assets/audio/articles/slug/full.wav?foo=bar&v=existing1234';
    const hash = 'a8dd1d226bbe3a38ab2f68b49d60071dd0337227899d8e28bcc3db4bf91768f7';
    assert.equal(resolveArticleAudioUrl(url, hash), url);
});

test('7. Resolução de caminhos com MockData.assetPath ativo', () => {
    sandbox.window.MockData = {
        assetPath: (p) => `/cdn-prefix/${p}`
    };
    try {
        const hash = '2077ac4241f2517465205613ed37942972e483ae8ad039a00e73c96bb16d652a';
        const res = resolveArticleAudioUrl('assets/audio/summary.wav', hash);
        assert.equal(res, '/cdn-prefix/assets/audio/summary.wav?v=2077ac4241f2');
    } finally {
        delete sandbox.window.MockData;
    }
});

test('8. Compatibilidade simétrica Iara Player e Leitura Completa', () => {
    const article = {
        audio_full_url: 'assets/audio/articles/pantheon/full.wav',
        audio_full_wav_sha256: 'a8dd1d226bbe3a38ab2f68b49d60071dd0337227899d8e28bcc3db4bf91768f7',
        audio_summary_url: 'assets/audio/articles/pantheon/summary.wav',
        audio_summary_wav_sha256: '2077ac4241f2517465205613ed37942972e483ae8ad039a00e73c96bb16d652a'
    };

    // Fluxo Iara (audio_summary_url + hash)
    const iaraUrl = resolveArticleAudioUrl(article.audio_summary_url, article.audio_summary_wav_sha256);
    assert.equal(iaraUrl, 'assets/audio/articles/pantheon/summary.wav?v=2077ac4241f2');

    // Fluxo Leitura Completa (audio_full_url + hash)
    const fullUrl = resolveArticleAudioUrl(article.audio_full_url, article.audio_full_wav_sha256);
    assert.equal(fullUrl, 'assets/audio/articles/pantheon/full.wav?v=a8dd1d226bbe');
});

console.log(`\nTodos os ${passed} testes de regressão de resolveArticleAudioUrl passaram com sucesso!`);

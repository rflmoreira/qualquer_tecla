/**
 * Teste focado de extração e equivalência para script-builder.mjs.
 * Cobre stripToPlainText com strings, arrays, objetos (html, content), nulos,
 * tipos inesperados e blocos mistos.
 *
 * Uso: node test/article-audio-builder.mjs
 */
import assert from 'node:assert/strict';
import {
    stripToPlainText,
    buildFullScript
} from '../scripts/article-audio/speech.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// 1. String simples com HTML e entidades
test('string simples com tags HTML e entidades', () => {
    const input = '<p>Texto simples com <strong>tags</strong>, &amp; comercial e <a href="https://example.com">links</a>.</p>';
    const result = stripToPlainText(input);
    assert.equal(result, 'Texto simples com tags, & comercial e links.');
});

// 1B. Limpeza de espaços indevidos antes de sinais de pontuação
test('remoção correta de espaços antes da pontuação preservando espaços legítimos', () => {
    const input = '<p>Maddie Kim , estudante . O pai , que trabalhava na Logorhythms ; por quê ? Ele vive !</p>';
    const result = stripToPlainText(input);
    assert.equal(result, 'Maddie Kim, estudante. O pai, que trabalhava na Logorhythms; por quê? Ele vive!');
    // Preservação de espaços legítimos entre palavras e após pontuações
    assert.equal(stripToPlainText('palavra1 palavra2, palavra3: palavra4; palavra5? palavra6!'), 'palavra1 palavra2, palavra3: palavra4; palavra5? palavra6!');
});

// 2. Array de strings
test('array de strings com quebras de parágrafo', () => {
    const input = ['Primeiro parágrafo de texto.', 'Segundo parágrafo de texto.'];
    const result = stripToPlainText(input);
    assert.equal(result, 'Primeiro parágrafo de texto.\n\nSegundo parágrafo de texto.');
});

// 3. Array com objetos contendo html
test('array com objetos contendo propriedade html', () => {
    const input = [
        { html: '<p>Primeiro bloco html</p>' },
        { html: '<div>Segundo bloco html</div>' }
    ];
    const result = stripToPlainText(input);
    assert.equal(result, 'Primeiro bloco html\n\n Segundo bloco html');
});

// 4. Array com objetos contendo content
test('array com objetos contendo propriedade content', () => {
    const input = [
        { content: 'Primeiro bloco de conteúdo' },
        { content: 'Segundo bloco de conteúdo' }
    ];
    const result = stripToPlainText(input);
    assert.equal(result, 'Primeiro bloco de conteúdo\n\nSegundo bloco de conteúdo');
});

// 5. Valores nulos, ausentes ou de tipos inesperados
test('valores nulos, vazios ou de tipos inesperados', () => {
    assert.equal(stripToPlainText(null), '');
    assert.equal(stripToPlainText(undefined), '');
    assert.equal(stripToPlainText(''), '');
    assert.equal(stripToPlainText(12345), '12345');
    assert.equal(stripToPlainText(true), 'true');
    assert.equal(stripToPlainText(false), '');
    assert.equal(stripToPlainText(NaN), '');
    assert.equal(stripToPlainText({}), '[object Object]');
});

// 6. Arrays vazios e blocos mistos
test('arrays vazios e blocos mistos com tipos variados', () => {
    assert.equal(stripToPlainText([]), '');

    const mixed = [
        'Parágrafo 1 puro.',
        { html: '<p>Bloco <em>HTML</em></p>' },
        { content: 'Bloco de conteúdo de texto' },
        null,
        undefined,
        { irrelevante: 123 },
        'Último parágrafo.'
    ];
    const result = stripToPlainText(mixed);
    assert.equal(
        result,
        'Parágrafo 1 puro.\n\n Bloco HTML\n\nBloco de conteúdo de texto\n\nÚltimo parágrafo.'
    );
});

// 7. Funções de roteiro e integridade de pipeline
test('buildFullScript continua íntegro', () => {
    const article = {
        title: 'Título de Teste',
        subtitle: 'Subtítulo explicativo',
        content: '<p>Abertura do artigo.</p><h2>Primeira Seção</h2><p>Conteúdo da primeira seção com dados 14h30.</p>'
    };
    const full = buildFullScript(article);
    assert.ok(full.text.includes('Título de Teste'));
    assert.ok(full.text.includes('Subtítulo explicativo'));
    assert.ok(full.text.includes('Primeira Seção'));
    assert.equal(full.segments.length, 2);
    assert.ok(full.hash.length === 64);
});

let failed = 0;
for (const item of tests) {
    try {
        item.fn();
        console.log(`✓  ${item.name}`);
    } catch (err) {
        failed += 1;
        console.error(`✗  ${item.name}`);
        console.error(err);
    }
}

if (failed) {
    console.error(`\n${failed} teste(s) falharam.`);
    process.exit(1);
} else {
    console.log(`\nTodos os ${tests.length} testes de script-builder passaram com sucesso.`);
}

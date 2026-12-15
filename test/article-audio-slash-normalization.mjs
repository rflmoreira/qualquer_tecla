/**
 * Suíte de testes: Normalização Cirúrgica de Barras no Pipeline TTS.
 *
 * Valida a transformação de barras conjuntivas/associativas editoriais (Sony/Marvel -> Sony e Marvel),
 * garantindo a preservação absoluta de datas, proporções, URLs, caminhos de arquivos (com e sem extensão),
 * siglas técnicas, unidades de medida e a integridade de divisão dos blocos TTS.
 *
 * Execução: node test/article-audio-slash-normalization.mjs
 */
import assert from 'node:assert/strict';
import {
    normalizeSlashConjunctions,
    normalizeForSpeech,
    buildFullScript,
    buildSummaryScript,
    planSynthesisBlocksDetailed,
    splitForTtsDetailed
} from '../scripts/article-audio/speech.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// ============================================================================
// 1. MARCAS E NOMES PRÓPRIOS
// ============================================================================
test('1. Marcas e nomes próprios: normaliza barra associativa para conjunção "e"', () => {
    assert.equal(normalizeSlashConjunctions('Sony/Marvel'), 'Sony e Marvel');
    assert.equal(normalizeSlashConjunctions('Disney/Marvel'), 'Disney e Marvel');
    assert.equal(normalizeSlashConjunctions('HBO/Warner'), 'HBO e Warner');
});

// ============================================================================
// 2. PALAVRAS COMUNS
// ============================================================================
test('2. Palavras comuns: normaliza barra coordenativa para "e"', () => {
    assert.equal(normalizeSlashConjunctions('ação/aventura'), 'ação e aventura');
    assert.equal(normalizeSlashConjunctions('comédia/drama'), 'comédia e drama');
    assert.equal(normalizeSlashConjunctions('dublagem/legendas'), 'dublagem e legendas');
    assert.equal(normalizeSlashConjunctions('leitor/ouvinte'), 'leitor e ouvinte');
});

// ============================================================================
// 3. EXPRESSÕES COMPOSTAS COM HÍFEN
// ============================================================================
test('3. Expressões compostas com hífen: preserva hífen interno e substitui barra', () => {
    assert.equal(normalizeSlashConjunctions('Homem-Aranha/Sony'), 'Homem-Aranha e Sony');
    assert.equal(normalizeSlashConjunctions('pop-rock/eletrônica'), 'pop-rock e eletrônica');
    assert.equal(normalizeSlashConjunctions('vice-presidente/diretor'), 'vice-presidente e diretor');
});

// ============================================================================
// 4. EXPRESSÕES MISTAS COM MAIS DE UMA PALAVRA
// ============================================================================
test('4. Expressões mistas com mais de uma palavra: normalização contextual fluida', () => {
    assert.equal(normalizeSlashConjunctions('Sony/Marvel Studios'), 'Sony e Marvel Studios');
    assert.equal(normalizeSlashConjunctions('Marvel/DC Comics'), 'Marvel e DC Comics');
    assert.equal(normalizeSlashConjunctions('filmes/séries de TV'), 'filmes e séries de TV');
    assert.equal(normalizeSlashConjunctions('Homem-Aranha/Sony Pictures'), 'Homem-Aranha e Sony Pictures');
});

// ============================================================================
// 5. PRESERVAÇÃO DE DATAS
// ============================================================================
test('5. Preservação de datas: nova função não altera datas, delegando a replaceDates', () => {
    // A função isolada normalizeSlashConjunctions não altera datas com números
    assert.equal(normalizeSlashConjunctions('21/11/2026'), '21/11/2026');
    assert.equal(normalizeSlashConjunctions('05/03/2024'), '05/03/2024');
    assert.equal(normalizeSlashConjunctions('4/9'), '4/9');
    assert.equal(normalizeSlashConjunctions('15/10'), '15/10');

    // Integrado ao normalizeForSpeech, datas completas são expandidas e parciais preservadas
    assert.equal(
        normalizeForSpeech('Estreia em 21/11/2026.'),
        'Estreia em vinte e um de novembro de dois mil e vinte e seis.'
    );
    assert.equal(
        normalizeForSpeech('Sessão no dia 4/9.'),
        'Sessão no dia 4/9.'
    );
});

// ============================================================================
// 6. PROPORÇÕES NUMÉRICAS E FRAÇÕES
// ============================================================================
test('6. Proporções numéricas e frações: preservação estrita de números com barra', () => {
    assert.equal(normalizeSlashConjunctions('16/9'), '16/9');
    assert.equal(normalizeSlashConjunctions('4/3'), '4/3');
    assert.equal(normalizeSlashConjunctions('24/7'), '24/7');
    assert.equal(normalizeSlashConjunctions('1/2'), '1/2');
    assert.equal(normalizeSlashConjunctions('3/4'), '3/4');
    assert.equal(normalizeForSpeech('Tela no formato 16/9 e suporte 24/7.'), 'Tela no formato 16/9 e suporte 24/7.');
});

// ============================================================================
// 7. PRESERVAÇÃO DE URLS
// ============================================================================
test('7. Preservação de URLs: protocolos e caminhos de internet intactos', () => {
    assert.equal(normalizeSlashConjunctions('https://example.com/noticia'), 'https://example.com/noticia');
    assert.equal(normalizeSlashConjunctions('http://site.com/foo/bar'), 'http://site.com/foo/bar');
});

// ============================================================================
// 8. PRESERVAÇÃO DE CAMINHOS DE ARQUIVOS (COM E SEM EXTENSÃO)
// ============================================================================
test('8. Caminhos de arquivos: preserva caminhos relativos, absolutos, com e sem extensão', () => {
    assert.equal(normalizeSlashConjunctions('assets/js/article-listen.js'), 'assets/js/article-listen.js');
    assert.equal(normalizeSlashConjunctions('scripts/article-audio/speech.mjs'), 'scripts/article-audio/speech.mjs');
    assert.equal(normalizeSlashConjunctions('assets/js/modules/player'), 'assets/js/modules/player');
    assert.equal(normalizeSlashConjunctions('/usr/local/bin'), '/usr/local/bin');
    assert.equal(normalizeSlashConjunctions('./config/disqus'), './config/disqus');
    assert.equal(normalizeSlashConjunctions('../scripts/cli'), '../scripts/cli');
    assert.equal(normalizeSlashConjunctions('config/disqus.js'), 'config/disqus.js');
});

// ============================================================================
// 9. ESPAÇAMENTO FLEXÍVEL E ASSIMÉTRICO
// ============================================================================
test('9. Espaçamento flexível e assimétrico: normaliza com ou sem espaços ao redor da barra', () => {
    assert.equal(normalizeSlashConjunctions('Sony / Marvel'), 'Sony e Marvel');
    assert.equal(normalizeSlashConjunctions('Sony/ Marvel'), 'Sony e Marvel');
    assert.equal(normalizeSlashConjunctions('Sony /Marvel'), 'Sony e Marvel');
    assert.equal(normalizeSlashConjunctions('ação / aventura'), 'ação e aventura');
});

// ============================================================================
// 10. EXPRESSÕES PRÓXIMAS DE PONTUAÇÃO E SÍMBOLOS
// ============================================================================
test('10. Expressões próximas de pontuação: preserva parênteses, aspas e sinais adjacentes', () => {
    assert.equal(normalizeSlashConjunctions('(Sony/Marvel)'), '(Sony e Marvel)');
    assert.equal(normalizeSlashConjunctions('[Sony/Marvel]'), '[Sony e Marvel]');
    assert.equal(normalizeSlashConjunctions('{Sony/Marvel}'), '{Sony e Marvel}');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel.'), 'Sony e Marvel.');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel,'), 'Sony e Marvel,');
    assert.equal(normalizeSlashConjunctions('“Sony/Marvel”'), '“Sony e Marvel”');
    assert.equal(normalizeSlashConjunctions('"Sony/Marvel"'), '"Sony e Marvel"');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel:'), 'Sony e Marvel:');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel;'), 'Sony e Marvel;');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel?'), 'Sony e Marvel?');
    assert.equal(normalizeSlashConjunctions('Sony/Marvel!'), 'Sony e Marvel!');
});

// ============================================================================
// 11. SIGLAS TÉCNICAS E UNIDADES DE MEDIDA
// ============================================================================
test('11. Siglas técnicas e unidades de medida: preservação estrita e tratamento de e/ou', () => {
    assert.equal(normalizeSlashConjunctions('TCP/IP'), 'TCP/IP');
    assert.equal(normalizeSlashConjunctions('CI/CD'), 'CI/CD');
    assert.equal(normalizeSlashConjunctions('I/O'), 'I/O');
    assert.equal(normalizeSlashConjunctions('AC/DC'), 'AC/DC');
    assert.equal(normalizeSlashConjunctions('OS/2'), 'OS/2');
    assert.equal(normalizeSlashConjunctions('UI/UX'), 'UI/UX');
    assert.equal(normalizeSlashConjunctions('km/h'), 'km/h');
    assert.equal(normalizeSlashConjunctions('m/s'), 'm/s');
    assert.equal(normalizeSlashConjunctions('e/ou'), 'e ou');
    assert.equal(normalizeSlashConjunctions('e / ou'), 'e ou');
});

// ============================================================================
// 12. IDEMPOTÊNCIA
// ============================================================================
test('12. Idempotência: aplicar a normalização duas vezes produz resultado idêntico', () => {
    const samples = [
        'Produção Sony/Marvel Studios com formato 16/9 em 21/11/2026.',
        'assets/js/article-listen.js em /usr/local/bin com suporte 24/7.',
        'Velocidade de 100 km/h na rede TCP/IP com e/ou opções.',
        'Homem-Aranha/Sony e ação/aventura.'
    ];
    for (const text of samples) {
        const once = normalizeSlashConjunctions(text);
        const twice = normalizeSlashConjunctions(once);
        assert.equal(once, twice, `Idempotência violada para: ${text}`);

        const onceFull = normalizeForSpeech(text);
        const twiceFull = normalizeForSpeech(onceFull);
        assert.equal(onceFull, twiceFull, `Idempotência em normalizeForSpeech violada para: ${text}`);
    }
});

// ============================================================================
// 13. INTEGRAÇÃO NO PIPELINE ANTES DE SPLITFORBTS E CHUNKS
// ============================================================================
test('13. Integração no pipeline: blocos e chunks de síntese recebem texto sem barra conjuntiva', () => {
    const article = {
        title: '‘Homem-Aranha: um novo dia’ bate recordes',
        subtitle: 'Parceria Sony/Marvel Studios atinge marco histórico',
        content: [
            '<p>O novo longa da <strong>Sony/Marvel</strong> surpreendeu as bilheterias.</p>',
            '<h2>Dominância global</h2>',
            '<p>A franquia distribuída por Homem-Aranha/Sony Pictures segue forte no mercado de filmes/séries de TV.</p>'
        ].join('')
    };

    const fullScript = buildFullScript(article);
    const summaryScript = buildSummaryScript('Resumo da produção Sony/Marvel Studios com Tom Holland.');

    // Roteiro completo não deve conter barras conjuntivas
    assert.ok(fullScript.text.includes('Sony e Marvel Studios'));
    assert.ok(fullScript.text.includes('Sony e Marvel'));
    assert.ok(fullScript.text.includes('Homem-Aranha e Sony Pictures'));
    assert.ok(fullScript.text.includes('filmes e séries de TV'));
    assert.equal(fullScript.text.includes('Sony/Marvel'), false);
    assert.equal(fullScript.text.includes('filmes/séries'), false);

    // Resumo não deve conter barras conjuntivas
    assert.ok(summaryScript.text.includes('Sony e Marvel Studios'));
    assert.equal(summaryScript.text.includes('Sony/Marvel'), false);

    // Todos os segmentos e blocos planejados devem estar limpos
    for (const seg of fullScript.segments) {
        assert.equal(seg.includes('Sony/Marvel'), false);
        assert.equal(seg.includes('filmes/séries'), false);
    }

    const blocks = planSynthesisBlocksDetailed(fullScript.segments);
    for (const block of blocks) {
        assert.equal(block.text.includes('Sony/Marvel'), false);
    }

    const splitResult = splitForTtsDetailed(fullScript.text);
    for (const chunk of splitResult.chunks) {
        assert.equal(chunk.includes('Sony/Marvel'), false);
    }
});

// ============================================================================
// 14. PRESERVAÇÃO E NÃO MUTAÇÃO DOS DADOS ORIGINAIS
// ============================================================================
test('14. Preservação de dados originais: objeto de entrada do artigo não é mutado', () => {
    const originalArticle = {
        title: 'Título com Sony/Marvel',
        subtitle: 'Subtítulo com Disney/Marvel',
        content: '<p>Texto com HBO/Warner.</p>'
    };
    const clone = JSON.parse(JSON.stringify(originalArticle));

    buildFullScript(originalArticle);

    assert.deepEqual(originalArticle, clone, 'O objeto original do artigo foi mutado!');
});

// ============================================================================
// EXECUÇÃO DOS TESTES
// ============================================================================
let failed = 0;
for (const item of tests) {
    try {
        await item.fn();
        console.log(`✓  ${item.name}`);
    } catch (err) {
        failed += 1;
        console.error(`✗  ${item.name}`);
        console.error(err);
    }
}

if (failed) {
    console.error(`\n${failed} teste(s) falharam.`);
    process.exitCode = 1;
} else {
    console.log(`\nTodos os ${tests.length} testes de normalização de barras passaram com sucesso! (Zero chamadas Gemini)\n`);
}

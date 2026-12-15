/**
 * Testes automatizados de generalização da melhoria global de qualidade vocal.
 * Valida o comportamento compartilhado em múltiplos artigos reais do repositório.
 */
import assert from 'node:assert/strict';
import { loadMockData } from '../scripts/seo/load-mock-data.mjs';
import {
    buildFullScript,
    buildSummaryScript,
    editorialSegments,
    stripToPlainText
} from '../scripts/article-audio/speech.mjs';
import { normalizeForSpeech } from '../scripts/article-audio/speech.mjs';
import {
    GEMINI_MODEL,
    STYLE_DIRECTIVE,
    resolveTtsStyle,
    supportsSpeechMetadata,
    buildTtsCountBody,
    buildTtsRequestText
} from '../scripts/article-audio/tts.mjs';
import { CANONICAL_AUDIO_PROFILE } from '../scripts/article-audio/audio.mjs';

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// 1. Aberturas de artigos diferentes
test('1. Aberturas de múltiplos artigos mantêm separação estrutural e integridade', () => {
    const data = loadMockData();
    const slugs = [
        'rock-in-rio-2026-guia-completo',
        'warp-code-fluxo-prompt-producao-agentes-ia',
        'gta-vi-olhar-estendido-netflix-gameplay',
        'pantheon-serie-netflix-consciencia-digital-ia'
    ];

    for (const slug of slugs) {
        const article = data.articles.find((a) => a.slug === slug);
        assert.ok(article, `Artigo ${slug} não encontrado`);
        const script = buildFullScript(article);
        assert.ok(script.segments.length >= 2, `Segmentos insuficientes em ${slug}`);
        // O primeiro segmento contém título, subtítulo e lead
        const opening = script.segments[0];
        assert.ok(opening.includes(normalizeForSpeech(article.title)), `Título ausente na abertura de ${slug}`);
        assert.equal(opening.includes('<'), false, `Tags HTML remanescentes na abertura de ${slug}`);
        assert.equal(/\s+[,.:;?!]/.test(opening), false, `Espaços pré-pontuação na abertura de ${slug}`);
    }
});

// 2. Frases iniciadas por chamadas ou imperativos
test('2. Frases imperativas e chamadas são sanitizadas sem pontuação suspensa', () => {
    const imperativos = [
        'Assista ao trailer\nO material abaixo resume o tom da série:',
        'Como chegar, o que levar e como assistir ao festival:',
        'Confira a programação completa dos palcos:',
        'Veja a gameplay oficial divulgada pela Rockstar:'
    ];

    for (const frase of imperativos) {
        const normalizado = normalizeForSpeech(frase);
        assert.equal(normalizado.endsWith(':'), false, `Pontuação suspensa mantida em: "${frase}"`);
        assert.ok(normalizado.endsWith('.'), `Pontuação conclusiva ausente em: "${frase}"`);
    }
});

// 3. Sequências com sons sibilantes
test('3. Sibilantes em sequência mantêm espaçamento e caracteres naturais', () => {
    const sibilantes = [
        'Assista aos shows da Cidade do Rock com acessibilidade.',
        'Assinaturas atmosféricas sucessivas sugerem a presença de gases.',
        'Processamento de software e suspense cibernético consistente.'
    ];

    for (const texto of sibilantes) {
        const normalizado = normalizeForSpeech(texto);
        assert.equal(/\s+[,.]/.test(normalizado), false, 'Espaço espúrio antes de pontuação');
        assert.equal(normalizado, texto, 'Alteração indevida de texto legítimo com sibilantes');
    }
});

// 4. Nomes próprios brasileiros e estrangeiros
test('4. Nomes próprios nacionais e internacionais preservam grafia e integridade', () => {
    const nomes = [
        {
            input: 'Ken Liu, Katie Chang, Paul Dano e Aaron Eckhart',
            expected: 'Ken Liú, Katie Chang, Paul Dano e Aaron Eckhart'
        },
        {
            input: 'Cidade do Rock, Metrô Rio e Terminal Alvorada',
            expected: 'Cidade do Rock, Metrô Rio e Terminal Alvorada'
        },
        {
            input: 'Warp Code, GitHub, Cursor e Claude',
            expected: 'Warp Code, GitHub, Cursor e Claude'
        },
        {
            input: 'Cixin Liu e O Problema dos Três Corpos',
            expected: 'Tsi-xín Liú e O Problema dos Três Corpos'
        }
    ];

    for (const item of nomes) {
        const limpo = stripToPlainText(item.input);
        const normalizado = normalizeForSpeech(limpo);
        assert.equal(/\s+,/.test(normalizado), false, 'Vírgula com espaço residual');
        assert.equal(normalizado, item.expected, 'Deturpação de nomes próprios');
    }
});

// 5. Frases longas com travessões, aspas e pontuação
test('5. Frases longas com travessões e aspas mantêm integridade sem quebras anômalas', () => {
    const frase =
        'GTA VI: “Um Olhar Estendido” chega à Netflix com 27 minutos de gameplay inédito — veja a gameplay com código, corporações e debates éticos.';
    const normalizado = normalizeForSpeech(frase);
    assert.ok(normalizado.includes('—'), 'Travessão deve ser preservado');
    assert.ok(normalizado.includes('“Um Olhar Estendido”') || normalizado.includes('"Um Olhar Estendido"'), 'Aspas preservadas');
    assert.equal(normalizado.endsWith('.'), true);
});

// 6. Transições entre segmentos e decaimento melódico
test('6. Transições editoriais garantem fechamento de período entre seções', () => {
    const data = loadMockData();
    const gta = data.articles.find((a) => a.slug === 'gta-vi-olhar-estendido-netflix-gameplay');
    assert.ok(gta);
    const script = buildFullScript(gta);

    script.segments.forEach((seg, idx) => {
        assert.ok(seg.length > 0, `Segmento ${idx} vazio`);
        // Nenhum segmento deve terminar em dois pontos suspensos
        assert.equal(seg.endsWith(':'), false, `Segmento ${idx} termina em dois pontos suspensos`);
    });
});

// 7. Textos de resumo e narrações completas de artigos diferentes
test('7. Resumos e roteiros completos recebem simetricamente a nova diretiva central', () => {
    const data = loadMockData();
    const articles = data.articles.slice(0, 5);

    // Garantia de simetria canônica
    assert.ok(STYLE_DIRECTIVE.includes('Natural Brazilian Portuguese narration'));
    assert.ok(STYLE_DIRECTIVE.includes('by a woman in her mid-to-late twenties'));
    assert.ok(STYLE_DIRECTIVE.includes('warm, confident, engaging, and conversational voice and a natural podcast-style delivery'));
    assert.ok(STYLE_DIRECTIVE.includes('Maintain a fluid and consistent pace'));
    assert.ok(STYLE_DIRECTIVE.includes('expressive, controlled intonation and no sharp vocal peaks'));
    assert.ok(STYLE_DIRECTIVE.includes('Use authentic standard English phonetics for English and technical terms'));
    assert.ok(STYLE_DIRECTIVE.includes('For direct, rhetorical, and complex questions, use a natural rising interrogative inflection'));
    assert.ok(STYLE_DIRECTIVE.includes('Avoid commercial delivery, theatrical drama, and artificial rush'));
    assert.equal(CANONICAL_AUDIO_PROFILE, 'podcast-studio');

    for (const art of articles) {
        const sumScript = buildSummaryScript(art.ai_summary);
        assert.ok(sumScript.text.length > 50, `Resumo curto em ${art.slug}`);
        assert.ok(sumScript.hash, `Hash ausente no resumo de ${art.slug}`);

        const fullScript = buildFullScript(art);
        assert.ok(fullScript.segments.length >= 1, `Full sem segmentos em ${art.slug}`);
        assert.ok(fullScript.hash, `Hash ausente no full de ${art.slug}`);

        // O payload de countTokens espelha o texto limpo com schema simétrico
        const body = buildTtsCountBody(sumScript.text, STYLE_DIRECTIVE);
        assert.equal(body.contents[0].parts[0].text, sumScript.text);
        if (supportsSpeechMetadata(GEMINI_MODEL)) {
            assert.deepEqual(body.contents[0].parts[0].speechMetadata, { style: STYLE_DIRECTIVE });
        } else {
            assert.equal(body.contents[0].parts[0].speechMetadata, undefined);
        }
    }
});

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
    process.exitCode = 1;
} else {
    console.log(`\nTodos os ${tests.length} testes de generalização passaram com sucesso.`);
}

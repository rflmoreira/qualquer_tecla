/**
 * Validação abrangente de segmentação H2 e síntese de roteiro TTS.
 * Consolidação: unifica article-audio-h2-calls.mjs e article-audio-h2-validation.mjs.
 *
 * Não chama o Gemini real, não publica e não escreve em assets/audio/.
 * Uso: node test/article-audio-h2.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMockData } from '../scripts/seo/load-mock-data.mjs';
import {
    GeminiKeyManager,
    setKeyManagerForTesting
} from '../scripts/article-audio/tts.mjs';
import {
    GEMINI_MODEL,
    supportsSpeechMetadata,
    TTS_INPUT_TOKEN_BUDGET,
    STYLE_DIRECTIVE,
    buildTtsRequestText,
    pcmToWav,
    resolveSynthesisCalls,
    synthesizeToWav
} from '../scripts/article-audio/tts.mjs';
import {
    MAX_TTS_CALL_CHARS,
    TTS_PIPELINE_ID,
    buildFullScript,
    buildSummaryScript,
    hashScript,
    splitForTtsDetailed,
    stripToPlainText
} from '../scripts/article-audio/speech.mjs';
import { normalizeForSpeech } from '../scripts/article-audio/speech.mjs';
import {
    findReusableArticleAudio,
    putArticleAudio,
    getLocalAudioDir,
    setLocalAudioDirForTesting
} from '../scripts/article-audio/storage.mjs';

const STYLE = STYLE_DIRECTIVE;
const EXPECTED_SPEECH_METADATA = supportsSpeechMetadata(GEMINI_MODEL) ? { style: STYLE_DIRECTIVE } : undefined;
const FAKE_KEY = 'fake-gemini-key-h2-000000000001';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS_AUDIO = path.join(ROOT, 'assets/audio');

process.env.QT_TTS_TEST_FAST = '1';

function collapse(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
}

function wordsOf(calls) {
    return collapse(calls.join(' '));
}

function spoken(payload) {
    return String(payload || '').trim();
}

function sectionHtml(filler) {
    return [
        '<h2>Secao longa</h2>',
        `<p>${filler}</p>`,
        '<h4>H4_MARCA_UNICA</h4>',
        '<p>Trecho depois do nível quatro.</p>',
        '<h5>H5_MARCA_UNICA</h5>',
        '<h6>H6_MARCA_UNICA</h6>',
        '<p>FIM_SECAO_UNICO</p>'
    ].join('');
}

function measure(filler, lead) {
    return buildFullScript({
        title: 'Manchete da validação',
        subtitle: 'Linha fina da validação',
        content: `<p>${lead}</p>${sectionHtml(filler)}`
    });
}

/**
 * Artigo com abertura acima de 1.400 caracteres e uma seção H2 de 1.700,
 * contendo H3, H4, H5 e H6.
 */
export function buildLongH2Article() {
    const sentence = 'A seção mantém acentos, pontuação e a ordem original do parágrafo. ';
    const leadSentence = 'A abertura permanece antes do primeiro título de seção. ';
    let filler = sentence;
    let lead = leadSentence;
    let script = measure(filler, lead);
    let section = script.segments.find((part) => part.startsWith('Secao longa'));
    let opening = script.segments[0];
    filler += 'x'.repeat(Math.max(0, 1700 - section.length));
    lead += 'y'.repeat(Math.max(0, 1500 - opening.length));
    for (let i = 0; i < 8; i += 1) {
        script = measure(filler, lead);
        section = script.segments.find((part) => part.startsWith('Secao longa'));
        opening = script.segments[0];
        if (section.length === 1700 && opening.length >= 1500) break;
        if (section.length > 1700) filler = filler.slice(0, filler.length - (section.length - 1700));
        else if (section.length < 1700) filler += 'x'.repeat(1700 - section.length);
        if (opening.length < 1500) lead += 'y'.repeat(1500 - opening.length);
    }
    return { script, section, opening, filler, lead };
}

function pcmResponse() {
    const pcm = Buffer.alloc(80, 1);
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

function jsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
        headers: new Headers()
    };
}

async function intercept(fn, options = {}) {
    const calls = [];
    const prev = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
        const endpoint = String(url).split('?')[0];
        const body = JSON.parse(init.body);
        const text = body.contents[0].parts[0].text;
        const kind = endpoint.endsWith(':countTokens') ? 'count' : 'generate';
        const record = {
            kind,
            url: endpoint,
            model: endpoint.includes(GEMINI_MODEL),
            text,
            body
        };
        if (kind === 'generate') {
            record.voice =
                body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName;
            record.modalities = body.generationConfig.responseModalities;
        }
        calls.push(record);
        if (kind === 'count') {
            if (options.countResponse) return options.countResponse(text, body);
            return jsonResponse({ totalTokens: 40 });
        }
        return pcmResponse();
    };
    try {
        setKeyManagerForTesting(new GeminiKeyManager([FAKE_KEY]));
        try {
            const wav = await fn();
            return { calls, wav };
        } catch (err) {
            err.calls = calls;
            throw err;
        }
    } finally {
        globalThis.fetch = prev;
        setKeyManagerForTesting(null);
    }
}

function assetSnapshot() {
    if (!fs.existsSync(ASSETS_AUDIO)) return null;
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push(`${full}:${fs.statSync(full).mtimeMs}:${fs.statSync(full).size}`);
        }
    };
    walk(ASSETS_AUDIO);
    return out.sort().join('\n');
}

const tests = [];
function test(name, fn) {
    tests.push({ name, fn });
}

// -------------------------------------------------------------
// Parte 1: Segmentação de roteiro e resolução de chamadas por H2
// -------------------------------------------------------------

test('H2 curto permanece uma chamada', () => {
    const body = `<p>Antes do título.</p><h2>Seção curta</h2><p>Um parágrafo pequeno.</p>`;
    const script = buildFullScript({
        title: 'Manchete',
        subtitle: 'Linha fina',
        content: body
    });
    assert.equal(script.segments.length, 2);
    assert.ok(script.segments[0].startsWith('Manchete'));
    assert.ok(script.segments[0].includes('Antes do título.'));
    assert.ok(!script.segments[0].includes('Seção curta'));
    assert.ok(script.segments[1].startsWith('Seção curta'));
    assert.ok(script.segments[1].includes('Um parágrafo pequeno.'));
    assert.ok(script.segments[1].length < 1400);
    assert.equal(resolveSynthesisCalls(script.text, script.segments).length, 2);
});

test('H2 acima de 1400 sai inteiro numa chamada', () => {
    const paragraph = `${'Frase estável da seção longa. '.repeat(80)}`;
    assert.ok(paragraph.length > 1400);
    assert.ok(paragraph.length < MAX_TTS_CALL_CHARS);
    const script = buildFullScript({
        title: 'Manchete',
        subtitle: '',
        content: `<p>Abertura curta.</p><h2>Seção longa</h2><p>${paragraph}</p><h2>Depois</h2><p>Fim.</p>`
    });
    const longCall = script.segments.find((part) => part.startsWith('Seção longa'));
    assert.ok(longCall);
    assert.ok(longCall.length > 1400);
    assert.ok(longCall.length <= MAX_TTS_CALL_CHARS);
    assert.equal(script.segments.filter((part) => part.includes('Seção longa')).length, 1);
    assert.equal(splitForTtsDetailed(longCall).split, false);
    assert.equal(splitForTtsDetailed(longCall).chunks.length, 1);
    const calls = resolveSynthesisCalls(script.text, script.segments);
    assert.equal(calls.filter((part) => part.startsWith('Seção longa')).length, 1);
    assert.ok(calls.some((part) => part.startsWith('Depois')));
});

test('H2 e H3 iniciam seções editoriais independentes e a ordem do texto se preserva', () => {
    const content = [
        '<p>Lead inicial.</p>',
        '<h2>Primeira</h2>',
        '<p>Texto da primeira.</p>',
        '<h3>Subtítulo interno</h3>',
        '<p>Detalhe do subtítulo.</p>',
        '<h4>Nível quatro</h4>',
        '<p>Ainda na primeira.</p>',
        '<h2>Segunda</h2>',
        '<p>Texto da segunda.</p>'
    ].join('');
    const script = buildFullScript({
        title: 'Título',
        subtitle: 'Sub',
        content
    });
    assert.equal(script.segments.length, 4);
    assert.match(script.segments[1], /^Primeira\b/);
    assert.ok(script.segments[1].includes('Texto da primeira.'));
    assert.ok(!script.segments[1].includes('Subtítulo interno'));
    assert.match(script.segments[2], /^Subtítulo interno\b/);
    assert.ok(script.segments[2].includes('Detalhe do subtítulo.'));
    assert.ok(script.segments[2].includes('Nível quatro'));
    assert.ok(script.segments[2].includes('Ainda na primeira.'));
    assert.ok(!script.segments[2].includes('Segunda'));
    assert.match(script.segments[3], /^Segunda\b/);
    const flat = collapse(
        normalizeForSpeech(['Título', 'Sub', stripToPlainText(content)].filter(Boolean).join(' '))
    );
    assert.equal(wordsOf(script.segments), flat);
});

test('texto sem H2 e resumo continuam um bloco', () => {
    const plain = `Parágrafo sem seção. ${'Mais texto corrido. '.repeat(90)}`;
    assert.ok(plain.length > 1400);
    const full = buildFullScript({
        title: 'Só manchete',
        subtitle: 'Apoio',
        content: `<p>${plain}</p>`
    });
    assert.equal(full.segments.length, 1);
    assert.ok(full.segments[0].includes('Só manchete'));
    assert.ok(full.segments[0].includes('Parágrafo sem seção.'));
    assert.equal(resolveSynthesisCalls(full.text).length, 1);

    const summary = buildSummaryScript(`Resumo estável. ${'Frase de resumo. '.repeat(100)}`);
    assert.ok(summary.text.length > 1400);
    assert.equal(summary.segments.length, 1);
    assert.equal(summary.hash, hashScript(`summary-gemini31|${summary.text}`));
    assert.equal(resolveSynthesisCalls(summary.text, summary.segments).length, 1);
});

test('seção maior que o teto da API é dividida sem interromper', () => {
    const huge = `${'Palavra '.repeat(1200)}fim.`;
    assert.ok(huge.length > MAX_TTS_CALL_CHARS);
    const detailed = splitForTtsDetailed(`Secao enorme ${huge}`);
    assert.equal(detailed.split, true);
    assert.ok(detailed.chunks.length > 1);
    assert.ok(detailed.chunks.every((chunk) => chunk.length <= MAX_TTS_CALL_CHARS));
    assert.ok(wordsOf(detailed.chunks).includes('fim.'));
});

test('horários reais do corpus viram fala e os H2 permanecem', () => {
    const articles = loadMockData().articles;
    const rio = articles.find((article) => stripToPlainText(article.content).includes('15h15'));
    const gta = articles.find((article) => /(?<!\d)16h(?!\d)/i.test(stripToPlainText(article.content)));
    assert.ok(rio);
    assert.ok(gta);
    const rioScript = buildFullScript(rio);
    const gtaScript = buildFullScript(gta);
    assert.ok(rioScript.text.includes('quinze horas e quinze'));
    assert.equal(rioScript.text.includes('15h15'), false);
    assert.ok(gtaScript.text.includes('dezesseis horas'));
    assert.equal(/(?<!\d)16h(?!\d)/i.test(gtaScript.text), false);
    assert.notEqual(rioScript.text, stripToPlainText(rio.content));
    for (const article of [rio, gta]) {
        const script = article === rio ? rioScript : gtaScript;
        const headings = [...String(article.content).matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map(
            (match) => match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
        );
        for (const heading of headings) {
            const hits = script.segments.filter((part) => {
                const text = collapse(part);
                return text === heading || text.startsWith(`${heading} `);
            });
            assert.equal(hits.length, 1, heading);
        }
    }
});

test('hash do completo muda com a pipeline e o corpus real não corta H2', () => {
    const articles = loadMockData().articles;
    assert.ok(articles.length >= 8);
    for (const article of articles) {
        const script = buildFullScript({
            title: article.title,
            subtitle: article.subtitle,
            content: article.content
        });
        const flat = collapse(
            normalizeForSpeech(
                [article.title, article.subtitle, stripToPlainText(article.content)]
                    .filter(Boolean)
                    .join(' ')
            )
        );
        assert.equal(wordsOf(script.segments), flat, article.slug);
        assert.equal(script.hash, hashScript(`${TTS_PIPELINE_ID}|full|${script.text}`));
        assert.notEqual(script.hash, hashScript(`full|${script.text}`));
        const headings = [...String(article.content).matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].map(
            (match) =>
                normalizeForSpeech(
                    match[1]
                        .replace(/<[^>]+>/g, ' ')
                        .replace(/&amp;/g, '&')
                        .replace(/\s+/g, ' ')
                        .trim()
                )
        );
        assert.ok(headings.length > 0, article.slug);
        for (const heading of headings) {
            const hits = script.segments.filter((part) => {
                const text = collapse(part);
                return text === heading || text.startsWith(`${heading} `);
            });
            assert.equal(hits.length, 1, `${article.slug}: ${heading}`);
            assert.ok(hits[0].length <= MAX_TTS_CALL_CHARS, heading);
            const calls = resolveSynthesisCalls(script.text, script.segments);
            assert.equal(
                calls.filter((part) => {
                    const text = collapse(part);
                    return text === heading || text.startsWith(`${heading} `);
                }).length,
                1,
                `${article.slug}: ${heading}`
            );
        }
        const over = script.segments.filter((part) => part.length > 1400);
        for (const part of over) {
            assert.equal(splitForTtsDetailed(part).chunks.length, 1);
        }
    }
});

// -------------------------------------------------------------
// Parte 2: Validação com fetch interceptado, contagem e cache
// -------------------------------------------------------------

test('cada chamada recebe a instrução vocal experimental por inteiro', async () => {
    const headings = [
        'Assista ao trailer',
        'Do que se trata',
        'Personagens e elenco de voz',
        'IA, consciência digital e o que resta de humano',
        'Por que a 2ª temporada muda o jogo',
        'Por que Pantheon merece atenção agora'
    ];
    const content = headings
        .map((heading) => `<h2>${heading}</h2><p>Texto corrido da seção ${heading}.</p>`)
        .join('');
    const script = buildFullScript({
        title: 'Pantheon experimental',
        subtitle: 'Abertura da narração',
        content
    });
    assert.equal(script.segments.length, 7);
    assert.ok(STYLE_DIRECTIVE.includes('Natural Brazilian Portuguese narration'));
    assert.ok(STYLE_DIRECTIVE.includes('by a woman in her mid-to-late twenties'));
    assert.ok(STYLE_DIRECTIVE.includes('For direct, rhetorical, and complex questions, use a natural rising interrogative inflection'));
    const { calls } = await intercept(() =>
        synthesizeToWav(script.text, {
            segments: script.segments,
            styleDirective: STYLE_DIRECTIVE
        })
    );
    const counts = calls.filter((call) => call.kind === 'count');
    const generated = calls.filter((call) => call.kind === 'generate');
    assert.equal(counts.length, 7);
    assert.equal(generated.length, 7);
    calls.forEach((call, index) => {
        assert.equal(call.text, script.segments[index % 7]);
        assert.deepEqual(call.body.contents[0].parts[0].speechMetadata, EXPECTED_SPEECH_METADATA);
        assert.equal(call.text.includes(STYLE_DIRECTIVE), false);
    });
    assert.ok(generated[0].text.includes(normalizeForSpeech('Pantheon experimental')));
    headings.forEach((heading, index) => {
        assert.ok(generated[index + 1].text.startsWith(normalizeForSpeech(heading)));
    });
});

test('H2 de 1700 caracteres vira exatamente uma chamada com H3–H6', async () => {
    const { script, section, opening } = buildLongH2Article();
    assert.equal(section.length, 1700);
    assert.ok(opening.length > 1400);
    assert.equal(script.segments.length, 2);

    const detailed = splitForTtsDetailed(section);
    assert.equal(detailed.split, false);
    assert.equal(detailed.maxChars, MAX_TTS_CALL_CHARS);
    assert.ok(detailed.maxChars > 1400);
    assert.deepEqual(detailed.chunks, [section]);

    const openingDetail = splitForTtsDetailed(opening);
    assert.equal(openingDetail.split, false);
    assert.deepEqual(openingDetail.chunks, [opening]);

    const { calls, wav } = await intercept(() =>
        synthesizeToWav(script.text, { segments: script.segments })
    );
    const counts = calls.filter((call) => call.kind === 'count');
    const generated = calls.filter((call) => call.kind === 'generate');
    assert.equal(wav.toString('utf8', 0, 4), 'RIFF');
    assert.equal(counts.length, 2);
    assert.equal(generated.length, 2);
    assert.ok(calls.findIndex((call) => call.kind === 'generate') > calls.findIndex((call) => call.kind === 'count'));
    assert.ok(generated.every((call) => call.url.endsWith(':generateContent')));
    assert.ok(counts.every((call) => call.url.endsWith(':countTokens')));
    assert.ok(generated.every((call) => call.model));
    assert.ok(generated.every((call) => call.voice === 'Leda'));
    assert.deepEqual(generated[0].modalities, ['AUDIO']);

    assert.equal(counts[1].text, buildTtsRequestText(section));
    assert.equal(counts[1].text, section);
    assert.deepEqual(counts[1].body.contents[0].parts[0].speechMetadata, EXPECTED_SPEECH_METADATA);
    assert.equal(counts[1].body.systemInstruction, undefined);
    assert.equal(spoken(generated[0].text), opening);
    assert.equal(spoken(generated[1].text), section);
    assert.ok(!spoken(generated[0].text).includes('Secao longa'));
    assert.ok(!spoken(generated[0].text).includes('FIM_SECAO_UNICO'));

    const sent = spoken(generated[1].text);
    const marks = ['Secao longa', 'H4_MARCA_UNICA', 'H5_MARCA_UNICA', 'H6_MARCA_UNICA', 'FIM_SECAO_UNICO'];
    let cursor = -1;
    for (const mark of marks) {
        const at = sent.indexOf(mark);
        assert.ok(at > cursor, mark);
        assert.equal(sent.indexOf(mark, at + 1), -1, `duplicado: ${mark}`);
        cursor = at;
    }
    assert.equal(sent, section);
});

test('corpo sem H2 e resumo não são fatiados por limite interno', async () => {
    const sentence = 'Texto corrido sem título de seção, com acentos e pontuação. ';
    let body = sentence.repeat(40);
    let full = buildFullScript({
        title: 'Manchete única',
        subtitle: 'Sem H2',
        content: `<p>${body}</p>`
    });
    const need = 1800 - full.segments[0].length;
    if (need > 0) body += 'z'.repeat(need);
    full = buildFullScript({
        title: 'Manchete única',
        subtitle: 'Sem H2',
        content: `<p>${body}</p>`
    });
    assert.equal(full.segments.length, 1);
    assert.ok(full.segments[0].length > 1400);
    assert.equal(splitForTtsDetailed(full.segments[0]).split, false);

    const fullHit = await intercept(() =>
        synthesizeToWav(full.text, { segments: full.segments })
    );
    const fullGenerated = fullHit.calls.filter((call) => call.kind === 'generate');
    const fullCounts = fullHit.calls.filter((call) => call.kind === 'count');
    assert.equal(fullGenerated.length, 1);
    assert.equal(fullCounts.length, 1);
    assert.equal(fullCounts[0].text, buildTtsRequestText(full.segments[0]));
    assert.equal(fullCounts[0].text, full.segments[0]);
    assert.deepEqual(fullCounts[0].body.contents[0].parts[0].speechMetadata, EXPECTED_SPEECH_METADATA);
    assert.equal(fullCounts[0].body.systemInstruction, undefined);
    assert.equal(spoken(fullGenerated[0].text), full.segments[0]);

    let summarySource = 'Resumo com acentos. '.repeat(80);
    let summary = buildSummaryScript(summarySource);
    const summaryNeed = 1600 - summary.text.length;
    if (summaryNeed > 0) summarySource += 'r'.repeat(summaryNeed);
    summary = buildSummaryScript(summarySource);
    assert.ok(summary.text.length > 1400);
    assert.ok(summary.text.length <= MAX_TTS_CALL_CHARS);
    assert.equal(summary.segments.length, 1);
    assert.equal(splitForTtsDetailed(summary.text).split, false);
    const summaryHit = await intercept(() =>
        synthesizeToWav(summary.text, { segments: summary.segments })
    );
    const summaryGenerated = summaryHit.calls.filter((call) => call.kind === 'generate');
    const summaryCounts = summaryHit.calls.filter((call) => call.kind === 'count');
    assert.equal(summaryGenerated.length, 1);
    assert.equal(summaryCounts.length, 1);
    assert.equal(summaryCounts[0].text, summary.text);
    assert.deepEqual(summaryCounts[0].body.contents[0].parts[0].speechMetadata, EXPECTED_SPEECH_METADATA);
    assert.equal(summaryCounts[0].body.systemInstruction, undefined);
    assert.equal(spoken(summaryGenerated[0].text), summary.text);
});

test('payload acima do limite não chama generateContent', async () => {
    const { script, section } = buildLongH2Article();
    try {
        await intercept(() => synthesizeToWav(script.text, { segments: script.segments }), {
            countResponse: (text) =>
                jsonResponse({
                    totalTokens: text.includes('Secao longa') ? TTS_INPUT_TOKEN_BUDGET + 1 : 40
                })
        });
        assert.fail('a síntese deveria ter sido recusada');
    } catch (err) {
        assert.equal(err.message, 'TTS_INPUT_TOO_LONG');
        const calls = err.calls || [];
        assert.equal(calls.filter((call) => call.kind === 'generate').length, 0);
        const counted = calls.find(
            (call) => call.kind === 'count' && call.text === section
        );
        assert.ok(counted);
        assert.deepEqual(counted.body.contents[0].parts[0].speechMetadata, EXPECTED_SPEECH_METADATA);
        assert.equal(counted.body.systemInstruction, undefined);
        assert.ok(counted.text.includes('H4_MARCA_UNICA'));
        assert.ok(counted.text.endsWith('FIM_SECAO_UNICO'));
    }
});

test('falha na contagem não libera a síntese', async () => {
    const { script } = buildLongH2Article();
    const scenarios = [
        () => jsonResponse({}),
        () => ({
            ok: false,
            status: 503,
            json: async () => ({ totalTokens: 1 }),
            text: async () => 'falha',
            headers: new Headers()
        }),
        () => {
            throw new Error('rede');
        }
    ];
    for (const countResponse of scenarios) {
        try {
            await intercept(() => synthesizeToWav(script.text, { segments: script.segments }), {
                countResponse
            });
            assert.fail('contagem inválida não pode seguir para a síntese');
        } catch (err) {
            assert.equal(err.message, 'TTS_TOKEN_COUNT_FAILED');
            const calls = err.calls || [];
            assert.equal(calls.filter((call) => call.kind === 'generate').length, 0);
        }
    }
});

test('cache do completo antigo não reutiliza e o resumo continua', async () => {
    const { script } = buildLongH2Article();
    const oldHash = hashScript(`full|${script.text}`);
    assert.notEqual(script.hash, oldHash);
    assert.equal(script.hash, hashScript(`${TTS_PIPELINE_ID}|full|${script.text}`));

    const wav = pcmToWav(Buffer.alloc(120, 3));
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-h2-audio-'));
    setLocalAudioDirForTesting(tempDir);
    const slug = `qa-h2-full-${Date.now()}`;
    try {
        await assert.rejects(
            () =>
                putArticleAudio(slug, 'full', {
                    hash: oldHash,
                    wav,
                    generatedAt: '2026-01-01T00:00:00.000Z'
                }),
            /TTS_FULL_UNVERIFIED/
        );
        assert.equal(await findReusableArticleAudio(slug, 'full', script.hash), null);
        assert.equal(await findReusableArticleAudio(slug, 'full', oldHash), null);
    } finally {
        setLocalAudioDirForTesting(null);
        fs.rmSync(tempDir, { recursive: true, force: true });
    }

    const summary = buildSummaryScript('Resumo estável para o cache.');
    assert.equal(summary.hash, hashScript(`summary-gemini31|${summary.text}`));
    const summaryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-h2-summary-'));
    setLocalAudioDirForTesting(summaryDir);
    const summarySlug = `qa-h2-summary-${Date.now()}`;
    try {
        await putArticleAudio(summarySlug, 'summary', {
            hash: summary.hash,
            wav,
            generatedAt: '2026-01-01T00:00:00.000Z'
        });
        const reused = await findReusableArticleAudio(summarySlug, 'summary', summary.hash);
        assert.ok(reused);
        assert.equal(reused.meta.hash, summary.hash);
        assert.equal(reused.meta.generatedAt, '2026-01-01T00:00:00.000Z');
        assert.equal(
            await findReusableArticleAudio(
                summarySlug,
                'summary',
                hashScript(`${TTS_PIPELINE_ID}|summary|${summary.text}`)
            ),
            null
        );
        assert.equal(getLocalAudioDir(), summaryDir);
    } finally {
        setLocalAudioDirForTesting(null);
        fs.rmSync(summaryDir, { recursive: true, force: true });
    }
});

const isDirectRun =
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
    const beforeAssets = assetSnapshot();
    let failed = 0;
    for (const item of tests) {
        try {
            await item.fn();
            console.log(`ok ${item.name}`);
        } catch (err) {
            failed += 1;
            console.error(`falhou ${item.name}`);
            console.error(err);
        }
    }
    const afterAssets = assetSnapshot();
    if (beforeAssets !== afterAssets) {
        failed += 1;
        console.error('falhou assets/audio foi modificado');
    } else {
        console.log('ok assets/audio intacto');
    }
    if (failed) process.exitCode = 1;
    else console.log(`\n${tests.length} testes H2 passaram com sucesso. Zero chamadas externas.`);
}

#!/usr/bin/env node

/**
 * test/article-audio-timeline-integrity.mjs
 *
 * Suíte de testes dedicada à integridade das timelines do Iara Highlighter:
 * - Validação de integridade estrutural e temporal (Stable-Whisper v2.19).
 * - Verificação de compatibilidade criptográfica (audioHash vs WAV sha256).
 * - Detecção de WAV alterado com timeline antiga e rejeição no runtime.
 * - Detecção de timeline com duração divergente.
 * - Detecção de regressão temporal e palavras fora de ordem.
 * - Testes específicos de regressão para Pantheon e Rock in Rio (full e summary).
 * - Garantia de preservação dos outros 6 artigos homologados.
 * - Integração do validador do CLI de síntese (verifyArticleTimelineConsistency).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { loadMockData } from '../scripts/seo/load-mock-data.mjs';
import {
    loadTimelinesFromCode,
    validateTimelinesIntegrity,
    parseWavHeader
} from '../scripts/article-audio/extract-timelines.mjs';
import { verifyArticleTimelineConsistency } from '../scripts/article-audio/cli.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const timelinesCode = fs.readFileSync(path.join(ROOT, 'assets/js/data/article-audio-timelines.js'), 'utf8');
const baselineFixturePath = path.join(ROOT, 'test/fixtures/baseline-timelines-homologated.json');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');

console.log('====================================================');
console.log('SUÍTE: Integridade e Proteção de Timelines Iara');
console.log('====================================================\n');

let totalTests = 0;
let passedTests = 0;

function runTest(name, fn) {
    totalTests++;
    try {
        fn();
        console.log(`  ✓ ${name}`);
        passedTests++;
    } catch (err) {
        console.error(`  ❌ FALHA em '${name}':`, err);
        throw err;
    }
}

// Carrega as timelines atuais
const timelines = loadTimelinesFromCode(timelinesCode);
const MD = loadMockData();
const articles = MD.publishedArticles();

// ----------------------------------------------------------------------------
// GRUPO 1: API ArticleAudioTimelines e Consulta Estruturada
// ----------------------------------------------------------------------------
console.log('--- GRUPO 1: API ArticleAudioTimelines e Estrutura Geral ---');

runTest('G1.1: TIMELINES deve conter exatamente os 9 artigos publicados', () => {
    const slugs = Object.keys(timelines);
    assert.equal(slugs.length, 9, 'Deve conter 9 artigos');
    articles.forEach(art => {
        assert.ok(timelines[art.slug], `Slug '${art.slug}' deve estar presente nas timelines`);
    });
});

runTest('G1.2: Métodos de registro em ArticleAudioTimelines devem responder corretamente', () => {
    const sandbox = { module: { exports: {} }, window: {}, globalThis: {} };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(timelinesCode, sandbox);

    const registry = sandbox.ArticleAudioTimelines;
    assert.ok(registry, 'ArticleAudioTimelines deve estar exportado');
    assert.equal(typeof registry.get, 'function', 'Deve possuir método get()');
    assert.equal(typeof registry.getAll, 'function', 'Deve possuir método getAll()');
    assert.equal(typeof registry.has, 'function', 'Deve possuir método has()');
    assert.equal(typeof registry.verifyCompatibility, 'function', 'Deve possuir verifyCompatibility()');

    assert.ok(registry.has('pantheon-serie-netflix-consciencia-digital-ia'));
    assert.ok(registry.has('rock-in-rio-2026-guia-completo'));
    assert.equal(registry.has('slug-inexistente'), false);

    const pantheonFull = registry.get('pantheon-serie-netflix-consciencia-digital-ia');
    assert.ok(pantheonFull && pantheonFull.blocks.length === 28);

    const rirSummary = registry.get('rock-in-rio-2026-guia-completo', 'summary');
    assert.ok(rirSummary && rirSummary.durationSec > 0);
    assert.equal(rirSummary.blocks.length, 1);
});

// ----------------------------------------------------------------------------
// GRUPO 2: Compatibilidade Criptográfica (verifyCompatibility)
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 2: Compatibilidade Criptográfica (verifyCompatibility) ---');

runTest('G2.1: verifyCompatibility com hash correto deve retornar compatível', () => {
    const sandbox = { module: { exports: {} } };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(timelinesCode, sandbox);
    const registry = sandbox.ArticleAudioTimelines;

    const pantheonHash = timelines['pantheon-serie-netflix-consciencia-digital-ia'].audioHash;
    const res = registry.verifyCompatibility('pantheon-serie-netflix-consciencia-digital-ia', pantheonHash);
    assert.equal(res.compatible, true);
    assert.ok(res.timeline);
});

runTest('G2.2: verifyCompatibility com hash divergente deve detectar HASH_MISMATCH', () => {
    const sandbox = { module: { exports: {} } };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(timelinesCode, sandbox);
    const registry = sandbox.ArticleAudioTimelines;

    const fakeHash = '0000000000000000000000000000000000000000000000000000000000000000';
    const res = registry.verifyCompatibility('pantheon-serie-netflix-consciencia-digital-ia', fakeHash);
    assert.equal(res.compatible, false);
    assert.equal(res.reason, 'HASH_MISMATCH');
    assert.equal(res.actualHash, fakeHash);
});

runTest('G2.3: verifyCompatibility para resumo com kind="summary"', () => {
    const sandbox = { module: { exports: {} } };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(timelinesCode, sandbox);
    const registry = sandbox.ArticleAudioTimelines;

    const rirSummaryHash = timelines['rock-in-rio-2026-guia-completo'].summary.audioHash;
    const res = registry.verifyCompatibility('rock-in-rio-2026-guia-completo', rirSummaryHash, 'summary');
    assert.equal(res.compatible, true);
    assert.ok(res.timeline);
    assert.equal(res.timeline.audioHash, rirSummaryHash);
});

runTest('G2.4: verifyCompatibility com slug inexistente deve retornar TIMELINE_NOT_FOUND', () => {
    const sandbox = { module: { exports: {} } };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(timelinesCode, sandbox);
    const registry = sandbox.ArticleAudioTimelines;

    const res = registry.verifyCompatibility('artigo-inexistente-xyz', 'abc');
    assert.equal(res.compatible, false);
    assert.equal(res.reason, 'TIMELINE_NOT_FOUND');
});

// ----------------------------------------------------------------------------
// GRUPO 3: Detecção e Rejeição no Runtime (article-listen.js)
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 3: Detecção de Timeline Obsoleta no Runtime ---');

runTest('G3.1: Runtime deve rejeitar timeline com hash divergente e acionar fallback incompatível', () => {
    // Monta ambiente mock para o article-listen.js
    class MockElement {
        constructor(tagName, className = '', textContent = '') {
            this.tagName = tagName.toUpperCase();
            this.className = className;
            this.textContent = textContent;
            this.innerText = textContent;
            this.children = [];
            this.parentElement = null;
            this.attributes = new Map();
            this.classList = {
                add: () => {},
                remove: () => {},
                contains: () => false
            };
        }
        getAttribute(k) { return this.attributes.get(k) || null; }
        setAttribute(k, v) { this.attributes.set(k, String(v)); }
        querySelectorAll(sel) {
            return this.children.filter(c => {
                if (sel === 'p') return c.tagName === 'P';
                if (sel === 'h2') return c.tagName === 'H2';
                return false;
            });
        }
    }

    const titleEl = new MockElement('h1', 'article-title', 'Pantheon: a série de ficção científica');
    const p1El = new MockElement('p', '', 'Lançada originalmente sem alarde...');
    const container = new MockElement('div', 'article-body');
    container.children = [p1El];

    const sandbox = {
        window: null,
        document: null,
        navigator: null,
        console: null,
        location: null,
        Audio: class {
            constructor() {
                this.src = '';
                this.currentTime = 0;
                this.duration = 100;
                this.paused = true;
            }
            play() { this.paused = false; return Promise.resolve(); }
            pause() { this.paused = true; }
            addEventListener() {}
            removeEventListener() {}
        },
        MediaMetadata: class { constructor(d) { Object.assign(this, d); } }
    };

    const nav = {
        mediaSession: {
            metadata: null,
            playbackState: 'none',
            setActionHandler: () => {},
            setPositionState: () => {}
        }
    };

    const doc = {
        querySelector: (sel) => {
            if (sel === '.article-title') return titleEl;
            if (sel === '.article-body') return container;
            return null;
        },
        querySelectorAll: () => [titleEl, p1El],
        body: { classList: { add: () => {}, remove: () => {} } },
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    const win = {
        addEventListener: () => {},
        removeEventListener: () => {},
        document: doc,
        navigator: nav,
        location: { pathname: '/noticias/pantheon-serie-netflix-consciencia-digital-ia/' },
        ArticleAudioTimelines: null,
        MockData: {
            articles: [
                {
                    slug: 'pantheon-serie-netflix-consciencia-digital-ia',
                    // Simulando novo WAV com hash divergente da timeline!
                    audio_full_wav_sha256: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
                }
            ]
        },
        console: {
            warnLogs: [],
            warn(...args) { this.warnLogs.push(args.join(' ')); },
            info: () => {},
            error: () => {}
        },
        matchMedia: () => ({ matches: false }),
        scrollTo: () => {},
        innerHeight: 800,
        scrollY: 0
    };
    win.window = win;
    win.globalThis = win;

    sandbox.window = win;
    sandbox.document = doc;
    sandbox.navigator = nav;
    sandbox.console = win.console;
    sandbox.location = win.location;
    sandbox.globalThis = win;
    vm.createContext(sandbox);

    // Carrega timelines
    vm.runInContext(timelinesCode, sandbox);
    // Carrega article-listen
    vm.runInContext(articleListenCode, sandbox);

    // Invoca ArticleListen.createHighlighter
    const ArticleListen = sandbox.window.ArticleListen;
    assert.ok(ArticleListen && typeof ArticleListen.createHighlighter === 'function', 'ArticleListen.createHighlighter deve estar exposto');

    const highlighter = ArticleListen.createHighlighter('pantheon-serie-netflix-consciencia-digital-ia');
    assert.ok(highlighter, 'Highlighter deve ser instanciado');
    highlighter.start();

    const blocks = highlighter.getBlocks();
    assert.ok(blocks.length > 0, 'Deve conter blocos');

    // Confirma que a timeline foi marcada como incompatível e o fallback ativado!
    assert.equal(blocks[0].alignmentMethod, 'incompatible-hash-fallback',
        'Bloco deve ter recebido alignmentMethod incompatible-hash-fallback');

    const warningLogged = sandbox.window.console.warnLogs.some(l => l.includes('Incompatibilidade detectada') && l.includes('Rejeitando timeline desatualizada'));
    assert.ok(warningLogged, 'Deve ter registrado aviso explícito no console sobre timeline desatualizada');
});

// ----------------------------------------------------------------------------
// GRUPO 4: Detecção de Duração Divergente
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 4: Detecção de Duração Divergente ---');

runTest('G4.1: validateTimelinesIntegrity deve rejeitar timeline com duração adulterada', () => {
    const mutated = JSON.parse(JSON.stringify(timelines));
    mutated['pantheon-serie-netflix-consciencia-digital-ia'].durationSec += 25.0; // Adulteração intencional

    const res = validateTimelinesIntegrity(mutated, articles);
    assert.equal(res.valid, false, 'Deve rejeitar integridade');
    const hasDurIssue = res.issues.some(iss => iss.includes('Duração divergente para \'pantheon-serie-netflix-consciencia-digital-ia\''));
    assert.ok(hasDurIssue, `Deve reportar problema de duração divergente: ${res.issues.join(' | ')}`);
});

// ----------------------------------------------------------------------------
// GRUPO 5: Detecção de Regressão Temporal e Ordem das Palavras
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 5: Detecção de Regressão Temporal em Palavras ---');

runTest('G5.1: validateTimelinesIntegrity deve rejeitar palavra com regressão temporal', () => {
    const mutated = JSON.parse(JSON.stringify(timelines));
    const targetBlock = mutated['pantheon-serie-netflix-consciencia-digital-ia'].blocks[1];
    assert.ok(targetBlock && targetBlock.words.length > 2);

    // Inversão: palavra 2 inicia antes da palavra 1
    targetBlock.words[2].startSec = targetBlock.words[0].startSec - 0.5;

    const res = validateTimelinesIntegrity(mutated, articles);
    assert.equal(res.valid, false, 'Deve rejeitar regressão temporal');
    const hasRegIssue = res.issues.some(iss => iss.includes('regressão temporal'));
    assert.ok(hasRegIssue, 'Deve reportar regressão temporal');
});

runTest('G5.2: validateTimelinesIntegrity deve rejeitar palavra com startSec > endSec', () => {
    const mutated = JSON.parse(JSON.stringify(timelines));
    const targetBlock = mutated['pantheon-serie-netflix-consciencia-digital-ia'].blocks[1];
    targetBlock.words[1].startSec = targetBlock.words[1].endSec + 1.0;

    const res = validateTimelinesIntegrity(mutated, articles);
    assert.equal(res.valid, false);
    const hasWordInv = res.issues.some(iss => iss.includes('startSec') && iss.includes('endSec'));
    assert.ok(hasWordInv, 'Deve reportar startSec > endSec');
});

// ----------------------------------------------------------------------------
// GRUPO 6: Detecção de Lacunas e Inversões entre Blocos
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 6: Detecção de Lacunas e Inversões entre Blocos ---');

runTest('G6.1: validateTimelinesIntegrity deve rejeitar lacuna entre blocos consecutivos', () => {
    const mutated = JSON.parse(JSON.stringify(timelines));
    const blocks = mutated['pantheon-serie-netflix-consciencia-digital-ia'].blocks;
    blocks[2].displayStartSec += 2.0; // Introduz lacuna de 2s

    const res = validateTimelinesIntegrity(mutated, articles);
    assert.equal(res.valid, false);
    const hasGapIssue = res.issues.some(iss => iss.includes('lacuna de display'));
    assert.ok(hasGapIssue, 'Deve reportar lacuna de display');
});

// ----------------------------------------------------------------------------
// GRUPO 7: Verificação Específica de Regressão para Pantheon
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 7: Regressão Específica de Pantheon (Full) ---');

runTest('G7.1: Pantheon full.wav deve ter metadados e integridade perfeitos', () => {
    const tl = timelines['pantheon-serie-netflix-consciencia-digital-ia'];
    assert.ok(tl, 'Timeline de Pantheon deve existir');
    assert.equal(tl.durationSec, 381.48);
    assert.equal(tl.audioHash, '724183e16b137f2e87d5dee977bf9f20003388f70e3b7f85b462e74b8a9d85be');
    assert.equal(tl.blocks.length, 28, 'Pantheon deve ter exatamente 28 blocos editoriais');
    assert.equal(tl.totalWords, 887, 'Pantheon deve ter exatamente 887 palavras alinhadas');

    // Verifica contiguidade absoluta
    assert.equal(tl.blocks[0].displayStartSec, 0.0);
    assert.equal(tl.blocks[27].displayEndSec, 381.48);
    for (let i = 1; i < tl.blocks.length; i++) {
        assert.equal(tl.blocks[i].displayStartSec, tl.blocks[i - 1].displayEndSec, `Blocos ${i - 1}->${i} devem ser contíguos`);
    }
});

// ----------------------------------------------------------------------------
// GRUPO 8: Verificação Específica de Regressão para Rock in Rio
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 8: Regressão Específica de Rock in Rio (Full e Summary) ---');

runTest('G8.1: Rock in Rio full.wav deve ter metadados e integridade perfeitos', () => {
    const tl = timelines['rock-in-rio-2026-guia-completo'];
    assert.ok(tl, 'Timeline de Rock in Rio deve existir');
    assert.equal(tl.durationSec, 450.41);
    assert.equal(tl.audioHash, 'aacb6e6874c21442ee5d91f80d2093e90e0a06ee5a6e356127f3715221bc268c');
    assert.equal(tl.alignerVersion, 'stable-whisper-v2.19');
    assert.equal(tl.blocks.length, 33, 'Rock in Rio deve ter exatamente 33 blocos editoriais');
    assert.equal(tl.totalWords, 1075, 'Rock in Rio deve ter exatamente 1.075 palavras alinhadas');

    assert.equal(tl.blocks[0].displayStartSec, 0.0);
    assert.equal(tl.blocks[32].displayEndSec, 450.41);
    for (let i = 1; i < tl.blocks.length; i++) {
        assert.equal(tl.blocks[i].displayStartSec, tl.blocks[i - 1].displayEndSec, `Blocos ${i - 1}->${i} devem ser contíguos`);
    }

    // Bloco 28 (que continha horário e deu divergência léxica inicial)
    const block28 = tl.blocks[28];
    assert.ok(block28.words.length > 0, 'Bloco 28 deve possuir palavras alinhadas');
    assert.ok(block28.displayDurSec > 0, 'Duração do bloco 28 deve ser positiva');
});

runTest('G8.2: Rock in Rio summary.wav deve ter alinhamento verificado', () => {
    const tl = timelines['rock-in-rio-2026-guia-completo'];
    assert.ok(tl.summary, 'Summary de Rock in Rio deve existir');
    assert.equal(tl.summary.durationSec, 32.40);
    assert.equal(tl.summary.audioHash, 'c0a4625b3aeda58df2371a86167830b952fa198e8989e4350e4aeb70d2f3e665');
    assert.equal(tl.summary.blocks.length, 1);
    assert.equal(tl.summary.blocks[0].displayStartSec, 0.0);
    assert.equal(tl.summary.blocks[0].displayEndSec, 32.40);
    assert.equal(tl.summary.totalWords, 21);
});

// ----------------------------------------------------------------------------
// GRUPO 9: Preservação Integral dos 7 Artigos Homologados Restantes
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 9: Preservação dos 7 Artigos Homologados ---');

runTest('G9.1: Todos os 7 artigos homologados devem ser idênticos bit a bit à baseline', () => {
    const baselineRaw = fs.readFileSync(baselineFixturePath, 'utf8');
    const baseline = JSON.parse(baselineRaw);
    const baselineTimelines = baseline.timelines || baseline;

    const excludedSlugs = new Set([
        'pantheon-serie-netflix-consciencia-digital-ia',
        'rock-in-rio-2026-guia-completo'
    ]);

    const otherSlugs = Object.keys(timelines).filter(s => !excludedSlugs.has(s));
    assert.equal(otherSlugs.length, 7, 'Devem restar exatamente 7 outros artigos homologados');

    for (const slug of otherSlugs) {
        const actual = timelines[slug];
        const base = baselineTimelines[slug];
        assert.ok(base, `Slug '${slug}' deve existir na fixture homologada`);

        // Compara JSON serializado para igualdade exata e estrita
        assert.equal(JSON.stringify(actual), JSON.stringify(base),
            `Artigo '${slug}' deve ser 100% idêntico à baseline homologada`);
    }
});

// ----------------------------------------------------------------------------
// GRUPO 10: Integração do CLI de Síntese (verifyArticleTimelineConsistency)
// ----------------------------------------------------------------------------
console.log('\n--- GRUPO 10: Integração do Validador do CLI de Síntese ---');

runTest('G10.1: verifyArticleTimelineConsistency para Pantheon e Rock in Rio deve ser consistente', () => {
    const pantheonCheck = verifyArticleTimelineConsistency(
        'pantheon-serie-netflix-consciencia-digital-ia',
        timelines['pantheon-serie-netflix-consciencia-digital-ia'].audioHash
    );
    assert.equal(pantheonCheck.consistent, true, 'Pantheon deve ser consistente');

    const rirCheck = verifyArticleTimelineConsistency(
        'rock-in-rio-2026-guia-completo',
        timelines['rock-in-rio-2026-guia-completo'].audioHash,
        timelines['rock-in-rio-2026-guia-completo'].summary.audioHash
    );
    assert.equal(rirCheck.consistent, true, 'Rock in Rio deve ser consistente');
});

runTest('G10.2: verifyArticleTimelineConsistency com hash alterado deve acusar FULL_AUDIO_HASH_MISMATCH', () => {
    const fakeHash = '1111111111111111111111111111111111111111111111111111111111111111';
    const check = verifyArticleTimelineConsistency('pantheon-serie-netflix-consciencia-digital-ia', fakeHash);
    assert.equal(check.consistent, false);
    assert.equal(check.reason, 'FULL_AUDIO_HASH_MISMATCH');
    assert.ok(check.message.includes('diverge da timeline'));
});

runTest('G10.3: verifyArticleTimelineConsistency para slug inexistente deve acusar TIMELINE_ENTRY_MISSING', () => {
    const check = verifyArticleTimelineConsistency('artigo-inexistente-12345');
    assert.equal(check.consistent, false);
    assert.equal(check.reason, 'TIMELINE_ENTRY_MISSING');
});

console.log('\n====================================================');
console.log(`SUCESSO: ${passedTests}/${totalTests} testes de integridade passaram!`);
console.log('====================================================\n');

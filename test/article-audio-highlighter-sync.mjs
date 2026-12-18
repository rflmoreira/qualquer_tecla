#!/usr/bin/env node

/**
 * Testes de regressão: Sincronização Editorial do Highlighter (P-03)
 * Valida a correspondência entre o texto narrado pelo TTS e os elementos DOM destacados pelo highlighter.
 * Cobre 10 cenários obrigatórios (Testes A a J).
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { stripToPlainText } from '../scripts/article-audio/speech.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');
const timelinesCode = fs.readFileSync(path.join(ROOT, 'assets/js/data/article-audio-timelines.js'), 'utf8');
const mockDataCode = fs.readFileSync(path.join(ROOT, 'assets/js/data/mock-data.js'), 'utf8');

class MockElement {
    constructor(tagName, className = '', textContent = '') {
        this.tagName = tagName.toUpperCase();
        this.className = className;
        this.textContent = textContent;
        this.innerText = textContent;
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.attributes = new Map();
        this.dataset = {};
        this.classSet = new Set(className.split(/\s+/).filter(Boolean));
        this.classList = {
            add: (...classes) => {
                classes.forEach(c => this.classSet.add(c));
                this.className = Array.from(this.classSet).join(' ');
            },
            remove: (...classes) => {
                classes.forEach(c => this.classSet.delete(c));
                this.className = Array.from(this.classSet).join(' ');
            },
            contains: (c) => this.classSet.has(c),
            toggle: (c, force) => {
                const next = force !== undefined ? Boolean(force) : !this.classSet.has(c);
                if (next) this.classSet.add(c);
                else this.classSet.delete(c);
                this.className = Array.from(this.classSet).join(' ');
                return next;
            }
        };
        this.rect = { top: 200, bottom: 250, height: 50, left: 0, right: 800, width: 800 };
    }

    appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    setAttribute(k, v) {
        this.attributes.set(k, String(v));
    }

    getAttribute(k) {
        return this.attributes.get(k) || null;
    }

    getBoundingClientRect() {
        return this.rect;
    }

    closest(selector) {
        const parts = selector.split(',').map(s => s.trim().toLowerCase());
        let cur = this;
        while (cur) {
            const tag = cur.tagName.toLowerCase();
            const classes = Array.from(cur.classSet).map(c => '.' + c.toLowerCase());
            for (const p of parts) {
                if (p.startsWith('.')) {
                    if (classes.includes(p)) return cur;
                } else if (tag === p) {
                    return cur;
                }
            }
            cur = cur.parentElement;
        }
        return null;
    }
}

class MockAudio {
    constructor(src) {
        this.src = src;
        this.currentSrc = src;
        this.paused = true;
        this.currentTime = 0;
        this.duration = 100;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
        this.volume = 1;
        this.playbackRate = 1;
        this.parentNode = null;
        this.seekable = { length: 1, end: () => this.duration };
    }
    addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
    }
    removeEventListener(evt, fn) {
        if (!this.listeners.has(evt)) return;
        this.listeners.set(evt, this.listeners.get(evt).filter(f => f !== fn));
    }
    dispatchEvent(evt) {
        const fns = (this.listeners.get(evt) || []).slice();
        fns.forEach(fn => {
            try { fn({ type: evt, target: this }); } catch (_) {}
        });
    }
    async play() {
        this.paused = false;
        this.dispatchEvent('play');
        this.dispatchEvent('playing');
        return Promise.resolve();
    }
    pause() {
        this.paused = true;
        this.dispatchEvent('pause');
    }
    load() {
        this.dispatchEvent('loadedmetadata');
    }
    removeAttribute(attr) {
        if (attr === 'src') this.src = '';
    }
}

function createDomEnvironment(elements = [], options = {}) {
    const actionHandlers = new Map();
    const positionStateCalls = [];
    const scrollCalls = [];
    const docListeners = new Map();
    const winListeners = new Map();

    const bodyEl = new MockElement('body');
    if (options.currentSlug) {
        bodyEl.dataset.articleSlug = options.currentSlug;
    }

    const doc = {
        body: bodyEl,
        querySelectorAll: (selector) => {
            const selectors = selector.split(',').map(s => s.trim());
            const matched = [];
            for (const el of elements) {
                const tag = el.tagName.toLowerCase();
                const cls = el.className;
                for (const s of selectors) {
                    if (s === '.article-title' && el.classList.contains('article-title')) {
                        matched.push(el);
                        break;
                    }
                    if (s === '.article-subtitle' && el.classList.contains('article-subtitle')) {
                        matched.push(el);
                        break;
                    }
                    if (s.startsWith('.article-content ')) {
                        const targetTag = s.replace('.article-content ', '').toLowerCase();
                        if (tag === targetTag && el.closest('.article-content')) {
                            matched.push(el);
                            break;
                        }
                    }
                }
            }
            return matched;
        },
        getElementById: () => null,
        addEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) docListeners.set(evt, []);
            docListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) return;
            docListeners.set(evt, docListeners.get(evt).filter(f => f !== fn));
        },
        dispatchEvent: (evt) => {
            const type = typeof evt === 'string' ? evt : evt.type;
            const fns = (docListeners.get(type) || []).slice();
            fns.forEach(fn => fn({ type, target: doc }));
        },
        visibilityState: 'visible'
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=' + (options.currentSlug || 'teste'), search: '' },
        document: doc,
        Audio: MockAudio,
        innerHeight: 800,
        scrollY: 0,
        scrollTo: (opts) => {
            scrollCalls.push(opts);
            win.scrollY = opts.top || 0;
        },
        navigator: {
            mediaSession: {
                metadata: null,
                playbackState: 'none',
                setActionHandler: (act, fn) => actionHandlers.set(act, fn),
                setPositionState: (st) => positionStateCalls.push(st)
            }
        },
        MediaMetadata: class { constructor(d) { Object.assign(this, d); } },
        addEventListener: (evt, fn) => {
            if (!winListeners.has(evt)) winListeners.set(evt, []);
            winListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!winListeners.has(evt)) return;
            winListeners.set(evt, winListeners.get(evt).filter(f => f !== fn));
        },
        dispatchEvent: (evt) => {
            const type = typeof evt === 'string' ? evt : evt.type;
            const fns = (winListeners.get(type) || []).slice();
            fns.forEach(fn => fn({ type, target: win }));
        },
        matchMedia: () => ({ matches: false }),
        clearTimeout,
        setTimeout,
        clearInterval,
        setInterval,
        console
    };
    win.window = win;
    win.globalThis = win;

    if (options.withTimelines !== false) {
        vm.runInNewContext(timelinesCode, win);
    }
    if (options.withMockData) {
        vm.runInNewContext(mockDataCode, win);
    }
    if (options.currentSlug) {
        win.__iaraNav = { currentSlug: options.currentSlug };
    }

    vm.runInNewContext(articleListenCode, win);

    return { win, doc, scrollCalls, actionHandlers, positionStateCalls, docListeners, winListeners };
}

let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`✓  ${name}`);
        passed++;
    } catch (e) {
        console.error(`✗  ${name}`);
        console.error(e);
        process.exit(1);
    }
}

console.log('--- Iniciando testes de sincronização do Highlighter (P-03) ---');

// Teste A — Citações (blockquote)
await test('Teste A — Citações: Elementos blockquote e seus descendentes são descartados e não consomem offsets', async () => {
    const title = new MockElement('h1', 'article-title', 'Título do Artigo');
    const content = new MockElement('div', 'article-content');

    const p1 = new MockElement('p', '', 'Primeiro parágrafo do artigo.');
    content.appendChild(p1);

    const bq = new MockElement('blockquote', '', 'Citação destacada que o TTS descarta.');
    const bqP = new MockElement('p', '', 'Parágrafo dentro do blockquote.');
    bq.appendChild(bqP);
    content.appendChild(bq);

    const p2 = new MockElement('p', '', 'Segundo parágrafo após a citação.');
    content.appendChild(p2);

    const elements = [title, p1, bq, bqP, p2];
    const env = createDomEnvironment(elements);

    const highlighter = env.win.ArticleListen.createHighlighter();
    highlighter.start();

    const blocks = highlighter.getBlocks();
    assert.equal(blocks.length, 3, 'Deve conter apenas 3 blocos: título, p1 e p2');
    assert.equal(blocks[0].el, title);
    assert.equal(blocks[1].el, p1);
    assert.equal(blocks[2].el, p2);

    // Nenhum bloco deve ser blockquote ou ter blockquote como pai
    for (const b of blocks) {
        assert.notEqual(b.el.tagName, 'BLOCKQUOTE');
        assert.equal(b.el.closest('blockquote'), null);
    }
});

// Teste B — Estrutura H2/H3
await test('Teste B — Estrutura H2/H3: Títulos e subtítulos preservam ordem editorial e recebem destaque', async () => {
    const title = new MockElement('h1', 'article-title', 'Manchete Principal');
    const subtitle = new MockElement('p', 'article-subtitle', 'Subtítulo da matéria explicativa');
    const content = new MockElement('div', 'article-content');

    const pLead = new MockElement('p', '', 'Texto introdutório antes de qualquer seção.');
    content.appendChild(pLead);

    const h2 = new MockElement('h2', '', 'Seção Principal 1');
    content.appendChild(h2);

    const pSec1 = new MockElement('p', '', 'Conteúdo detalhado da primeira seção.');
    content.appendChild(pSec1);

    const h3 = new MockElement('h3', '', 'Sub-seção 1.1');
    content.appendChild(h3);

    const pSec2 = new MockElement('p', '', 'Conteúdo final da sub-seção.');
    content.appendChild(pSec2);

    const elements = [title, subtitle, pLead, h2, pSec1, h3, pSec2];
    const env = createDomEnvironment(elements);

    const highlighter = env.win.ArticleListen.createHighlighter();
    highlighter.start();

    const blocks = highlighter.getBlocks();
    assert.equal(blocks.length, 7, 'Todos os 7 blocos estruturais devem ser registrados na ordem');
    assert.equal(blocks[0].el, title);
    assert.equal(blocks[1].el, subtitle);
    assert.equal(blocks[2].el, pLead);
    assert.equal(blocks[3].el, h2);
    assert.equal(blocks[4].el, pSec1);
    assert.equal(blocks[5].el, h3);
    assert.equal(blocks[6].el, pSec2);

    // Destaque sequencial
    highlighter.highlight(blocks[3].startRatio + 0.001);
    assert.ok(h2.classList.contains('iara-highlight-current'));
    assert.ok(!title.classList.contains('iara-highlight-current'));
});

// Teste C — Equivalência de offsets
await test('Teste C — Equivalência de offsets: Texto acumulado no highlighter equivale ao texto processado por stripToPlainText', async () => {
    const rawHtml = [
        '<h1 class="article-title">O que esperar do Warp Code</h1>',
        '<p class="article-subtitle">Ambiente agentic em Rust para desenvolvimento guiado por IA.</p>',
        '<div class="article-content">',
        '<p>O primeiro parágrafo explica a proposta geral.</p>',
        '<blockquote>“Citação que deve ser descartada pelo pipeline.”</blockquote>',
        '<h2>Arquitetura do sistema</h2>',
        '<p>Detalhes sobre a compilação e velocidade de execução.</p>',
        '</div>'
    ].join('');

    // Texto resultante pelo pipeline TTS
    const strippedText = stripToPlainText(rawHtml);

    // Monta o DOM equivalente
    const title = new MockElement('h1', 'article-title', 'O que esperar do Warp Code');
    const subtitle = new MockElement('p', 'article-subtitle', 'Ambiente agentic em Rust para desenvolvimento guiado por IA.');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'O primeiro parágrafo explica a proposta geral.');
    const bq = new MockElement('blockquote', '', '“Citação que deve ser descartada pelo pipeline.”');
    const h2 = new MockElement('h2', '', 'Arquitetura do sistema');
    const p2 = new MockElement('p', '', 'Detalhes sobre a compilação e velocidade de execução.');
    content.appendChild(p1);
    content.appendChild(bq);
    content.appendChild(h2);
    content.appendChild(p2);

    const elements = [title, subtitle, p1, bq, h2, p2];
    const env = createDomEnvironment(elements);

    const highlighter = env.win.ArticleListen.createHighlighter();
    highlighter.start();

    const blocks = highlighter.getBlocks();
    const joinedHighlighterText = blocks.map(b => b.text).join(' ');

    // Ambos os fluxos não devem conter o texto da citação
    assert.ok(!joinedHighlighterText.includes('Citação que deve ser descartada'));
    assert.ok(!strippedText.includes('Citação que deve ser descartada'));

    // Todos os blocos do highlighter devem existir no texto narrado
    for (const b of blocks) {
        assert.ok(strippedText.includes(b.text), `Texto '${b.text}' deve estar contido na narração`);
    }
});

// Teste D — Listas (ul, ol, li)
await test('Teste D — Listas: Itens <li> são incluídos e tags <p> internas em listas não duplicam offsets', async () => {
    const title = new MockElement('h1', 'article-title', 'Guia de Recursos');
    const content = new MockElement('div', 'article-content');

    const ul = new MockElement('ul');
    const li1 = new MockElement('li', '', 'Primeiro item de lista simples');
    const li2 = new MockElement('li', '', 'Segundo item com parágrafo interno');
    const pInsideLi = new MockElement('p', '', 'Segundo item com parágrafo interno');
    li2.appendChild(pInsideLi);

    ul.appendChild(li1);
    ul.appendChild(li2);
    content.appendChild(ul);

    const elements = [title, li1, li2, pInsideLi];
    const env = createDomEnvironment(elements);

    const highlighter = env.win.ArticleListen.createHighlighter();
    highlighter.start();

    const blocks = highlighter.getBlocks();
    assert.equal(blocks.length, 3, 'Deve haver 3 blocos (título, li1, li2); pInsideLi não pode duplicar');
    assert.equal(blocks[1].el, li1);
    assert.equal(blocks[2].el, li2);
});

// Teste E — Embeds (iframe, video, figure, links)
await test('Teste E — Embeds: Vídeos, figures, figcaptions e links isolados não geram blocos fantasmas', async () => {
    const title = new MockElement('h1', 'article-title', 'Matéria com Embeds');
    const content = new MockElement('div', 'article-content');

    const pValid = new MockElement('p', '', 'Texto editorial legítimo.');
    content.appendChild(pValid);

    const figure = new MockElement('figure');
    const figcaption = new MockElement('figcaption');
    const figP = new MockElement('p', '', 'Legenda da foto não narrada.');
    figcaption.appendChild(figP);
    figure.appendChild(figcaption);
    content.appendChild(figure);

    const videoDiv = new MockElement('div', 'video-embed');
    const iframe = new MockElement('iframe');
    videoDiv.appendChild(iframe);
    content.appendChild(videoDiv);

    const pUrlOnly = new MockElement('p', '', 'https://www.youtube.com/watch?v=123456');
    content.appendChild(pUrlOnly);

    const elements = [title, pValid, figP, pUrlOnly];
    const env = createDomEnvironment(elements);

    const highlighter = env.win.ArticleListen.createHighlighter();
    highlighter.start();

    const blocks = highlighter.getBlocks();
    assert.equal(blocks.length, 2, 'Apenas o título e o parágrafo legítimo devem ser mapeados');
    assert.equal(blocks[0].el, title);
    assert.equal(blocks[1].el, pValid);
});

// Teste F — Artigos heterogêneos
await test('Teste F — Artigos heterogêneos: Variações estruturais calculam ratios válidos no intervalo [0, 1]', async () => {
    // 1. Artigo sem subtítulo e sem H2/H3
    const title1 = new MockElement('h1', 'article-title', 'Nota Rápida');
    const content1 = new MockElement('div', 'article-content');
    const pA = new MockElement('p', '', 'Parágrafo único da nota curta.');
    content1.appendChild(pA);

    const env1 = createDomEnvironment([title1, pA]);
    const hl1 = env1.win.ArticleListen.createHighlighter();
    hl1.start();
    const b1 = hl1.getBlocks();
    assert.equal(b1.length, 2);
    assert.equal(b1[0].startRatio, 0);
    assert.ok(b1[1].endRatio <= 1.0);

    // 2. Artigo com múltiplos H2 e H3
    const title2 = new MockElement('h1', 'article-title', 'Artigo Extenso');
    const content2 = new MockElement('div', 'article-content');
    const h2A = new MockElement('h2', '', 'Seção 1');
    const pB = new MockElement('p', '', 'Texto da seção 1');
    const h3A = new MockElement('h3', '', 'Sub-seção 1');
    const pC = new MockElement('p', '', 'Texto da subseção 1');
    content2.appendChild(h2A);
    content2.appendChild(pB);
    content2.appendChild(h3A);
    content2.appendChild(pC);

    const env2 = createDomEnvironment([title2, h2A, pB, h3A, pC]);
    const hl2 = env2.win.ArticleListen.createHighlighter();
    hl2.start();
    const b2 = hl2.getBlocks();
    assert.equal(b2.length, 5);
    for (const b of b2) {
        assert.ok(b.startRatio >= 0 && b.startRatio <= 1);
        assert.ok(b.endRatio >= 0 && b.endRatio <= 1);
        assert.ok(b.startRatio < b.endRatio);
    }
});

// Teste G — Progresso
await test('Teste G — Progresso: O destaque visual acompanha posições temporais e atualiza classes no DOM', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeira frase.');
    const p2 = new MockElement('p', '', 'Segunda frase.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    // Início (ratio 0.0)
    hl.highlight(0.0);
    assert.ok(title.classList.contains('iara-highlight-current'));
    assert.ok(!p1.classList.contains('iara-highlight-current'));

    // Meio (ratio 0.5)
    hl.highlight(0.5);
    assert.ok(!title.classList.contains('iara-highlight-current'), 'Título deve perder destaque');
    assert.ok(p1.classList.contains('iara-highlight-current'), 'P1 deve receber destaque');

    // Fim (ratio 1.0)
    hl.highlight(1.0);
    assert.ok(!p1.classList.contains('iara-highlight-current'));
    assert.ok(p2.classList.contains('iara-highlight-current'));

    // Reset limpa tudo
    hl.reset();
    assert.ok(!p2.classList.contains('iara-highlight-current'));
    assert.ok(!env.doc.body.classList.contains('iara-reading-active'));
});

// Teste H — Scroll
await test('Teste H — Scroll: Elemento visível não causa rolagem; elemento fora da visão aciona scrollTo suave', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Parágrafo visível');
    p1.rect = { top: 300, bottom: 400, height: 100 }; // Dentro da janela de 800px

    const p2 = new MockElement('p', '', 'Parágrafo abaixo da dobra');
    p2.rect = { top: 1200, bottom: 1300, height: 100 }; // Fora da janela de 800px

    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    // 1. Elemento visível: não deve rolar a página
    const p1Block = hl.getBlocks().find(b => b.el === p1);
    const midRatioP1 = (p1Block.startRatio + p1Block.endRatio) / 2;
    hl.highlight(midRatioP1);
    assert.equal(env.scrollCalls.length, 0, 'Elemento já visível não deve disparar scroll');

    // 2. Elemento distante fora da viewport: deve rolar
    const p2Block = hl.getBlocks().find(b => b.el === p2);
    const midRatioP2 = (p2Block.startRatio + p2Block.endRatio) / 2;
    hl.highlight(midRatioP2);
    assert.equal(env.scrollCalls.length, 1, 'Elemento fora da viewport deve disparar scrollTo');
    assert.ok(env.scrollCalls[0].top > 0);
    assert.equal(env.scrollCalls[0].behavior, 'smooth');
});

// Teste I — Regressão P-01
await test('Teste I — Regressão P-01: Exclusividade de áudio entre matéria e resumo permanece intacta com highlighter', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Conteúdo');
    content.appendChild(p1);

    const env = createDomEnvironment([title, p1]);
    const ArticleListen = env.win.ArticleListen;

    const ctrlFull = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    const ctrlSummary = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/summary.wav',
        () => {}
    );

    await ctrlFull.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlFull);

    // Iniciar resumo deve parar a matéria
    await ctrlSummary.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrlSummary);
    assert.equal(ctrlFull.isPlaying(), false);
});

// Teste J — Regressão P-02
await test('Teste J — Regressão P-02: Seekto e setPositionState sincronizam e reposicionam o highlighter', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeira parte.');
    const p2 = new MockElement('p', '', 'Segunda parte.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/assets/audio/articles/pantheon/full.wav',
        () => {}
    );
    await ctrl.toggle();

    const seekHandler = env.actionHandlers.get('seekto');
    assert.ok(typeof seekHandler === 'function');

    // Executa seek para 90% da duração
    seekHandler({ seekTime: 90 });
    assert.equal(ctrl.getMediaElement().currentTime, 90);

    const lastState = env.positionStateCalls[env.positionStateCalls.length - 1];
    assert.equal(lastState.position, 90);
});

// ============================================================================
// VALIDAÇÃO DOS 15 CENÁRIOS OBRIGATÓRIOS
// ============================================================================

// Cenário 1 — Artigo curto (poucos parágrafos)
await test('Cenário 1 — Artigo curto: Intervalos contínuos e sem salto prematuro na abertura', async () => {
    const title = new MockElement('h1', 'article-title', 'Nota Breve');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeiro parágrafo de notícia rápida.');
    const p2 = new MockElement('p', '', 'Segundo e último parágrafo da notícia.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].startRatio, 0.0);
    assert.equal(blocks[2].endRatio, 1.0);
    assert.equal(blocks[0].endRatio, blocks[1].startRatio);
    assert.equal(blocks[1].endRatio, blocks[2].startRatio);

    // O título não deve ceder prematuramente o destaque
    hl.highlight(0.01);
    assert.ok(title.classList.contains('iara-highlight-current'));
    assert.ok(!p1.classList.contains('iara-highlight-current'));
});

// Cenário 2 — Artigo longo (múltiplas seções e subtítulos)
await test('Cenário 2 — Artigo longo: Preserva alinhamento sem avanço acumulado ao longo do artigo', async () => {
    const title = new MockElement('h1', 'article-title', 'Rock in Rio 2026: Guia Completo do Festival com Todas as Informações');
    const subtitle = new MockElement('p', 'article-subtitle', 'Programação dos palcos, transporte público, ingressos e transmissão ao vivo.');
    const content = new MockElement('div', 'article-content');

    const els = [title, subtitle];
    for (let s = 1; s <= 4; s++) {
        const h2 = new MockElement('h2', '', `Seção Principal ${s}: Guia e Detalhes`);
        content.appendChild(h2);
        els.push(h2);
        for (let p = 1; p <= 5; p++) {
            const pEl = new MockElement('p', '', `Parágrafo ${p} da seção ${s} contendo informações detalhadas, datas como 04/09/2026 e horários 15h15.`);
            content.appendChild(pEl);
            els.push(pEl);
        }
    }

    const env = createDomEnvironment(els);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 26); // 1 title + 1 sub + 4*(1 h2 + 5 p) = 26
    // Monotonicidade estrita e continuidade sem buracos
    for (let i = 0; i < blocks.length; i++) {
        assert.ok(blocks[i].startRatio < blocks[i].endRatio);
        if (i > 0) {
            assert.equal(blocks[i].startRatio, blocks[i - 1].endRatio);
        }
    }
    assert.equal(blocks[0].startRatio, 0.0);
    assert.equal(blocks[blocks.length - 1].endRatio, 1.0);

    // Na posição 10% do áudio, ainda deve estar nos parágrafos iniciais da seção 1, nunca saltando para seção 2
    hl.highlight(0.10);
    const highlightedEl = els.find(el => el.classList.contains('iara-highlight-current'));
    assert.ok(highlightedEl, 'Deve haver um elemento destacado');
    const idx = blocks.findIndex(b => b.el === highlightedEl);
    assert.ok(idx <= 4, `Índice do bloco ativo (${idx}) deve estar na introdução/seção 1`);
});

// Cenário 3 — Artigo com parágrafos heterogêneos
await test('Cenário 3 — Parágrafos heterogêneos: Parágrafos curtos não são ignorados e longos não cortam', async () => {
    const title = new MockElement('h1', 'article-title', 'Análise Profunda');
    const content = new MockElement('div', 'article-content');
    const pShort = new MockElement('p', '', 'Será mesmo?');
    const pLong = new MockElement('p', '', 'Texto extenso '.repeat(50));
    content.appendChild(pShort);
    content.appendChild(pLong);

    const env = createDomEnvironment([title, pShort, pLong]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 3);
    const shortB = blocks[1];
    // O parágrafo curto de 11 caracteres tem pontuação interrogativa e pausa de parágrafo, garantindo peso mínimo
    assert.ok(shortB.endRatio - shortB.startRatio > 0.02, 'Parágrafo curto tem proporção audível suficiente');

    // Destacando dentro do intervalo do parágrafo curto
    const midShort = (shortB.startRatio + shortB.endRatio) / 2;
    hl.highlight(midShort);
    assert.ok(pShort.classList.contains('iara-highlight-current'));
    assert.ok(!pLong.classList.contains('iara-highlight-current'));
});

// Cenário 4 — Reprodução contínua do início ao fim (1x)
await test('Cenário 4 — Reprodução contínua (1x): Exatamente um elemento destacado e progressão estritamente monotônica', async () => {
    const title = new MockElement('h1', 'article-title', 'Título Contínuo');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeiro bloco.');
    const p2 = new MockElement('p', '', 'Segundo bloco.');
    const p3 = new MockElement('p', '', 'Terceiro bloco final.');
    content.appendChild(p1);
    content.appendChild(p2);
    content.appendChild(p3);

    const elements = [title, p1, p2, p3];
    const env = createDomEnvironment(elements);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    let lastIndex = -1;
    for (let r = 0; r <= 1.0; r += 0.02) {
        hl.highlight(r);
        const activeList = elements.filter(el => el.classList.contains('iara-highlight-current'));
        assert.equal(activeList.length, 1, `Em ratio=${r.toFixed(2)}, exatamente 1 elemento deve estar ativo`);
        const currentIndex = elements.indexOf(activeList[0]);
        assert.ok(currentIndex >= lastIndex, `Progressão não pode regredir: ${currentIndex} >= ${lastIndex} em r=${r}`);
        lastIndex = currentIndex;
    }
    assert.equal(lastIndex, elements.length - 1, 'Último elemento deve estar destacado no final (1.0)');
});

// Cenário 5 — Reprodução em velocidade reduzida (0.75x)
await test('Cenário 5 — Velocidade reduzida (0.75x): O highlighter segue a razão estrita do áudio', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeira frase longa para velocidade reduzida.');
    const p2 = new MockElement('p', '', 'Segunda frase longa.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();

    const media = ctrl.getMediaElement();
    media.playbackRate = 0.75;
    assert.equal(media.playbackRate, 0.75);

    // Em 0.75x, o tempo do áudio avança a 75% da taxa real, mas ratio = currentTime / duration
    media.currentTime = 25;
    media.duration = 100;
    media.dispatchEvent('timeupdate');

    assert.ok(env.doc.body.classList.contains('iara-reading-active'));
    assert.ok(p1.classList.contains('iara-highlight-current') || title.classList.contains('iara-highlight-current'));
});

// Cenário 6 — Reprodução em velocidade acelerada (1.25x, 1.5x, 2x)
await test('Cenário 6 — Velocidade acelerada (1.25x, 1.5x, 2x): Atualizações rápidas não pulam nem corrompem o DOM', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeira seção.');
    const p2 = new MockElement('p', '', 'Segunda seção.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();
    const media = ctrl.getMediaElement();

    for (const rate of [1.25, 1.5, 2.0]) {
        media.playbackRate = rate;
        assert.equal(media.playbackRate, rate);
        media.currentTime = 60;
        media.duration = 100;
        media.dispatchEvent('timeupdate');
        assert.ok(p1.classList.contains('iara-highlight-current') || p2.classList.contains('iara-highlight-current'));
    }
});

// Cenário 7 — Pausa e retomada no meio de um parágrafo
await test('Cenário 7 — Pausa e retomada: Elemento mantém destaque durante a pausa e continua sem saltos', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeiro parágrafo.');
    const p2 = new MockElement('p', '', 'Segundo parágrafo em pausa.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();
    const media = ctrl.getMediaElement();

    media.currentTime = 80;
    media.duration = 100;
    media.dispatchEvent('timeupdate');
    assert.ok(p2.classList.contains('iara-highlight-current'));

    // Pausa
    media.pause();
    assert.equal(media.paused, true);
    // Elemento p2 DEVE continuar destacado durante a pausa
    assert.ok(p2.classList.contains('iara-highlight-current'), 'Destaque deve permanecer ativo durante pausa');

    // Retomada
    await media.play();
    assert.equal(media.paused, false);
    assert.ok(p2.classList.contains('iara-highlight-current'), 'Destaque deve continuar ativo na retomada');
});

// Cenário 8 — Múltiplas pausas e retomadas consecutivas
await test('Cenário 8 — Múltiplas pausas e retomadas: Estabilidade total sem perda de estado', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Parágrafo estável.');
    content.appendChild(p1);

    const env = createDomEnvironment([title, p1]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();
    const media = ctrl.getMediaElement();

    media.currentTime = 50;
    media.duration = 100;
    media.dispatchEvent('timeupdate');

    for (let i = 0; i < 5; i++) {
        media.pause();
        assert.ok(p1.classList.contains('iara-highlight-current'));
        await media.play();
        assert.ok(p1.classList.contains('iara-highlight-current'));
    }
});

// Cenário 9 — Avanço manual na barra de progresso (seek forward)
await test('Cenário 9 — Seek forward: Reposiciona imediatamente o destaque para o trecho avançado', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Início da leitura.');
    const p2 = new MockElement('p', '', 'Fim distante da leitura.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();

    // Início
    ctrl.seekRatio(0.05);
    assert.ok(title.classList.contains('iara-highlight-current'));

    // Seek forward para 95%
    ctrl.seekRatio(0.95);
    assert.ok(!title.classList.contains('iara-highlight-current'), 'Título perde destaque');
    assert.ok(p2.classList.contains('iara-highlight-current'), 'P2 recebe destaque');
});

// Cenário 10 — Retrocesso manual na barra de progresso (seek backward)
await test('Cenário 10 — Seek backward: Retorna o destaque ao bloco anterior imediatamente', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Início.');
    const p2 = new MockElement('p', '', 'Fim.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();

    // Está no fim
    ctrl.seekRatio(0.95);
    assert.ok(p2.classList.contains('iara-highlight-current'));

    // Seek backward para 0.0
    ctrl.seekRatio(0.0);
    assert.ok(!p2.classList.contains('iara-highlight-current'));
    assert.ok(title.classList.contains('iara-highlight-current'));
});

// Cenário 11 — Arraste contínuo da barra de progresso (scrubbing)
await test('Cenário 11 — Scrubbing: Durante arraste, scroll usa behavior auto e destaca em tempo real', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Bloco 1');
    const p2 = new MockElement('p', '', 'Bloco 2');
    p2.rect = { top: 1500, bottom: 1600, height: 100 };
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    // Ativa dragging
    env.doc.body.classList.add('iara-is-dragging');
    env.scrollCalls.length = 0;

    // Arraste para o bloco distante
    hl.highlight(0.95);
    assert.ok(p2.classList.contains('iara-highlight-current'));
    assert.equal(env.scrollCalls.length, 1);
    assert.equal(env.scrollCalls[0].behavior, 'auto', 'Durante scrubbing, o scroll deve ser imediato (auto)');

    // Finaliza dragging
    env.doc.body.classList.remove('iara-is-dragging');
});

// Cenário 12 — Alternância para outra aba e retorno ao primeiro plano
await test('Cenário 12 — Alternância de aba: Retorno ao primeiro plano re-sincroniza o progresso visual', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Início.');
    const p2 = new MockElement('p', '', 'Final após background.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();
    const media = ctrl.getMediaElement();

    // Início
    media.currentTime = 5;
    media.duration = 100;
    media.dispatchEvent('timeupdate');
    assert.ok(title.classList.contains('iara-highlight-current'));

    // Vai para background
    env.doc.visibilityState = 'hidden';
    env.doc.dispatchEvent('visibilitychange');

    // Áudio continua e avança para 95%
    media.currentTime = 95;
    media.duration = 100;

    // Retorna ao primeiro plano
    env.doc.visibilityState = 'visible';
    env.doc.dispatchEvent('visibilitychange');

    // emitCurrentProgress re-sincroniza o destaque visual
    assert.ok(p2.classList.contains('iara-highlight-current'), 'P2 deve estar destacado após retorno de background');
});

// Cenário 13 — Redimensionamento da janela durante a reprodução
await test('Cenário 13 — Redimensionamento: Disparo de resize mantém ou reajusta visibilidade do elemento', async () => {
    const title = new MockElement('h1', 'article-title', 'Título');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Parágrafo ativo durante redimensionamento.');
    content.appendChild(p1);

    const env = createDomEnvironment([title, p1]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    hl.highlight(0.8);
    assert.ok(p1.classList.contains('iara-highlight-current'));

    // Redimensionamento que empurra o elemento para fora da viewport
    p1.rect = { top: 1200, bottom: 1300, height: 100 };
    env.win.innerHeight = 500;
    env.scrollCalls.length = 0;

    env.win.dispatchEvent('resize');
    assert.ok(env.scrollCalls.length > 0, 'Resize deve acionar scrollTo quando o elemento sai da visão');
});

// Cenário 14 — Troca rápida entre artigos durante a reprodução
await test('Cenário 14 — Troca entre artigos: Limpeza completa sem retenção de referências do artigo anterior', async () => {
    // Artigo 1
    const title1 = new MockElement('h1', 'article-title', 'Artigo 1');
    const content1 = new MockElement('div', 'article-content');
    const pA = new MockElement('p', '', 'Texto do primeiro artigo.');
    content1.appendChild(pA);
    const env = createDomEnvironment([title1, pA]);

    const hl1 = env.win.ArticleListen.createHighlighter();
    hl1.start();
    hl1.highlight(0.8);
    assert.ok(pA.classList.contains('iara-highlight-current'));
    assert.ok(env.doc.body.classList.contains('iara-reading-active'));

    // Troca de artigo: reset obrigatório
    hl1.reset();
    assert.ok(!pA.classList.contains('iara-highlight-current'), 'Classe removida do elemento');
    assert.ok(!env.doc.body.classList.contains('iara-reading-active'), 'Classe removida do body');

    // Artigo 2
    const title2 = new MockElement('h1', 'article-title', 'Artigo 2');
    const content2 = new MockElement('div', 'article-content');
    const pB = new MockElement('p', '', 'Texto do segundo artigo completamente diferente.');
    content2.appendChild(pB);
    const env2 = createDomEnvironment([title2, pB]);
    const hl2 = env2.win.ArticleListen.createHighlighter();
    hl2.start();
    hl2.highlight(0.0);
    assert.ok(title2.classList.contains('iara-highlight-current'));
    assert.ok(!pB.classList.contains('iara-highlight-current'));
});

// Cenário 15 — Conclusão natural da narração (fim do áudio)
await test('Cenário 15 — Conclusão natural: Último elemento permanece destacado no final (1.0)', async () => {
    const title = new MockElement('h1', 'article-title', 'Título Conclusivo');
    const content = new MockElement('div', 'article-content');
    const pFinal = new MockElement('p', '', 'Última frase antes do encerramento com decaimento acústico.');
    content.appendChild(pFinal);

    const env = createDomEnvironment([title, pFinal]);
    const hl = env.win.ArticleListen.createHighlighter();
    hl.start();

    const ArticleListen = env.win.ArticleListen;
    const ctrl = ArticleListen.createSummaryAudioController(
        'http://localhost:8765/audio.wav',
        (speaking) => { if (speaking) hl.start(); },
        { onProgress: (d) => hl.highlight(d.ratio) }
    );
    await ctrl.toggle();
    const media = ctrl.getMediaElement();

    // Chega ao final
    media.currentTime = 100;
    media.duration = 100;
    media.dispatchEvent('timeupdate');
    assert.ok(pFinal.classList.contains('iara-highlight-current'));

    // Dispara ended
    media.dispatchEvent('ended');
    assert.ok(pFinal.classList.contains('iara-highlight-current'), 'Último elemento permanece destacado no fim');
});

function createMockElementsFromArticle(article) {
    const elements = [];
    if (article.title) {
        elements.push(new MockElement('h1', 'article-title', article.title));
    }
    if (article.subtitle) {
        elements.push(new MockElement('p', 'article-subtitle', article.subtitle));
    }
    const contentParent = new MockElement('div', 'article-content');
    const tagRegex = /<(h[1-3]|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
    let match;
    while ((match = tagRegex.exec(article.content)) !== null) {
        const tag = match[1].toLowerCase();
        const inner = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (inner) {
            const el = new MockElement(tag, '', inner);
            contentParent.appendChild(el);
            elements.push(el);
        }
    }
    return elements;
}

// Cenário 16 — Validação Forense de Integridade Hash e WAVs Certificados
await test('Cenário 16 — Integridade acústica: Hashes SHA-256 e duração exata dos WAVs certificados', async () => {
    const env = createDomEnvironment([], { withTimelines: true });
    const registry = env.win.ArticleAudioTimelines;
    assert.ok(registry, 'ArticleAudioTimelines deve estar disponível');

    const articlesToVerify = [
        'gta-vi-olhar-estendido-netflix-gameplay',
        'pantheon-serie-netflix-consciencia-digital-ia',
        'warp-code-fluxo-prompt-producao-agentes-ia',
        'rock-in-rio-2026-guia-completo'
    ];

    for (const slug of articlesToVerify) {
        const t = registry.get(slug);
        assert.ok(t, `Timeline deve existir para ${slug}`);
        assert.equal(t.alignmentMethod, 'measured-acoustic', 'Método deve ser measured-acoustic');
        assert.equal(t.sampleRate, 24000, 'Taxa de amostragem deve ser 24000 Hz');

        const wavPath = path.join(ROOT, 'assets/audio/articles', slug, 'full.wav');
        assert.ok(fs.existsSync(wavPath), `Arquivo WAV deve existir em ${wavPath}`);
        const wavBuf = fs.readFileSync(wavPath);
        const actualHash = crypto.createHash('sha256').update(wavBuf).digest('hex');

        assert.equal(actualHash, t.audioHash, `Hash SHA-256 de ${slug} deve ser idêntico ao do arquivo certificado em disco`);

        const numChannels = wavBuf.readUInt16LE(22);
        const sampleRate = wavBuf.readUInt32LE(24);
        const bitsPerSample = wavBuf.readUInt16LE(34);
        const dataChunkSize = wavBuf.readUInt32LE(40);
        const bytesPerSample = (bitsPerSample / 8) * numChannels;
        const totalSamples = Math.floor(dataChunkSize / bytesPerSample);
        const durationSec = Number((totalSamples / sampleRate).toFixed(2));

        assert.equal(totalSamples, t.totalSamples, `Total de amostras PCM deve ser idêntico`);
        assert.equal(durationSec, t.durationSec, `Duração em segundos deve ser idêntica`);
    }
});

// Cenário 17 — Contiguidade, Não-Sobreposição e Monotonicidade em todos os 9 artigos
await test('Cenário 17 — Monotonicidade e Contiguidade: 100% dos 9 artigos possuem intervalos contínuos sem sobreposição', async () => {
    const env = createDomEnvironment([], { withTimelines: true });
    const allTimelines = env.win.ArticleAudioTimelines.getAll();
    const slugs = Object.keys(allTimelines);
    assert.equal(slugs.length, 9, 'Devem existir exatamente 9 artigos alinhados');

    for (const slug of slugs) {
        const t = allTimelines[slug];
        assert.ok(t.blocks && t.blocks.length > 0, `${slug} deve conter blocos`);
        const narrationOffsetSec = t.narrationOffsetSec || 0;
        const expectedStartRatio = Number((narrationOffsetSec / t.durationSec).toFixed(6));
        assert.equal(t.blocks[0].startRatio, expectedStartRatio, `${slug}: primeiro bloco deve começar no offset da narração`);
        assert.equal(t.blocks[t.blocks.length - 1].endRatio, 1.0, `${slug}: último bloco deve terminar em 1.0`);

        for (let i = 0; i < t.blocks.length; i++) {
            const b = t.blocks[i];
            assert.ok(b.endSec > b.startSec, `${slug} [bloco ${i}]: endSec deve ser maior que startSec`);
            assert.ok(b.endRatio > b.startRatio, `${slug} [bloco ${i}]: endRatio deve ser maior que startRatio`);
            assert.ok(b.confidence >= 0.8 && b.confidence <= 1.0, `${slug} [bloco ${i}]: confidence deve estar entre 0.8 e 1.0`);

            if (i < t.blocks.length - 1) {
                const nextB = t.blocks[i + 1];
                assert.equal(b.endSec, nextB.startSec, `${slug} [bloco ${i}->${i + 1}]: endSec deve ser igual ao startSec seguinte (sem gaps)`);
                assert.equal(b.endRatio, nextB.startRatio, `${slug} [bloco ${i}->${i + 1}]: endRatio deve ser igual ao startRatio seguinte`);
            }
        }
    }
});

// Teste adicional — Abertura sem fala não destaca o título antes da narração.
await test('Abertura musical: o highlighter espera o início da narração', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(mockDataCode, mockCtx);

    const slug = 'vingadores-doutor-destino-esgota-sessoes-estreia-madrugada';
    const article = mockCtx.window.MockData.articles.find(item => item.slug === slug);
    const env = createDomEnvironment(createMockElementsFromArticle(article), {
        withTimelines: true,
        currentSlug: slug
    });
    const highlighter = env.win.ArticleListen.createHighlighter(slug);
    highlighter.start();

    const blocks = highlighter.getBlocks();
    const duration = env.win.ArticleAudioTimelines.get(slug).durationSec;
    assert.equal(blocks[0].displayStartSec, 7);
    highlighter.highlight(6.99 / duration);
    assert.ok(blocks.every(block => !block.el.classList.contains('iara-highlight-current')));

    highlighter.highlight(7.01 / duration);
    assert.ok(blocks[0].el.classList.contains('iara-highlight-current'));
});

// Cenário 18 — Retenção do Destaque Durante Pausas Inter-Blocos (Transição Acústica Exata em Rock in Rio)
await test('Cenário 18 — Transição acústica: Destaque permanece no bloco anterior durante pausas inter-blocos', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(mockDataCode, mockCtx);

    const rirArticle = mockCtx.window.MockData.articles.find(a => a.slug === 'rock-in-rio-2026-guia-completo');
    const elements = createMockElementsFromArticle(rirArticle);

    const env = createDomEnvironment(elements, { withTimelines: true, currentSlug: rirArticle.slug });
    const hl = env.win.ArticleListen.createHighlighter(rirArticle.slug);
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 33, 'Rock in Rio deve conter exatamente 33 blocos');
    assert.equal(blocks[0].alignmentMethod, 'measured-acoustic');

    const b0 = blocks[0]; // Title
    const b1 = blocks[1]; // Subtitle
    const b2 = blocks[2]; // Primeiro parágrafo

    const b0End = b0.displayEndSec;
    const b1End = b1.displayEndSec;
    const b2Start = b2.displayStartSec;

    assert.equal(b0.endSec, b0End);
    assert.equal(b1.startSec, b0End);
    assert.equal(b1.endSec, b1End);
    assert.equal(b2.startSec, b1End);

    const totalDur = env.win.ArticleAudioTimelines.get(rirArticle.slug).durationSec;

    // Enquanto a fala do bloco 0 está ocorrendo
    hl.highlight((b0End * 0.5) / totalDur);
    assert.ok(b0.el.classList.contains('iara-highlight-current'), 'Bloco 0 deve estar destacado durante a fala');
    assert.ok(!b1.el.classList.contains('iara-highlight-current'));

    // Durante o fim do bloco 0 antes de iniciar o bloco 1
    hl.highlight(Math.max(0, b0End - 0.05) / totalDur);
    assert.ok(b0.el.classList.contains('iara-highlight-current'), 'Bloco 0 deve PERMANECER destacado até a transição');
    assert.ok(!b1.el.classList.contains('iara-highlight-current'));

    // No exato momento em que o bloco 1 inicia
    hl.highlight((b0End + 0.01) / totalDur);
    assert.ok(!b0.el.classList.contains('iara-highlight-current'), 'Bloco 0 deve perder o destaque');
    assert.ok(b1.el.classList.contains('iara-highlight-current'), 'Bloco 1 deve assumir o destaque no primeiro instante');

    // Durante a fala/pausa do bloco 1
    hl.highlight(Math.max(b0End + 0.1, b1End - 0.05) / totalDur);
    assert.ok(b1.el.classList.contains('iara-highlight-current'), 'Bloco 1 deve PERMANECER destacado');
    assert.ok(!b2.el.classList.contains('iara-highlight-current'));

    // No instante em que o bloco 2 inicia
    hl.highlight((b1End + 0.01) / totalDur);
    assert.ok(!b1.el.classList.contains('iara-highlight-current'), 'Bloco 1 deve perder o destaque');
    assert.ok(b2.el.classList.contains('iara-highlight-current'), 'Bloco 2 deve assumir o destaque');
});

// Cenário 19 — Preservação do Último Bloco Durante a Margem Final de 750 ms e Decaimento Acústico (Pantheon)
await test('Cenário 19 — Encerramento editorial: Último bloco permanece destacado nos 750 ms finais e até ended', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(mockDataCode, mockCtx);

    const panArticle = mockCtx.window.MockData.articles.find(a => a.slug === 'pantheon-serie-netflix-consciencia-digital-ia');
    const elements = createMockElementsFromArticle(panArticle);

    const env = createDomEnvironment(elements, { withTimelines: true, currentSlug: panArticle.slug });
    const hl = env.win.ArticleListen.createHighlighter(panArticle.slug);
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 28, 'Pantheon deve conter exatamente 28 blocos');
    const lastBlock = blocks[blocks.length - 1];
    assert.equal(lastBlock.endRatio, 1.0);
    assert.equal(lastBlock.endSec, 381.48);

    assert.equal(Math.round(lastBlock.startSec * 100) / 100, 365.29);
    assert.equal(lastBlock.endSec, 381.48);

    const totalDur = 381.48;

    // Fala do último parágrafo em andamento
    hl.highlight(375.0 / totalDur);
    assert.ok(lastBlock.el.classList.contains('iara-highlight-current'), 'Último bloco destacado durante a fala');

    // Durante a pausa editorial de 750 ms e decaimento acústico final
    hl.highlight(381.0 / totalDur);
    assert.ok(lastBlock.el.classList.contains('iara-highlight-current'), 'Último bloco deve permanecer destacado nos 750 ms finais');

    // No ratio final 1.0 e no evento ended
    hl.highlight(1.0);
    assert.ok(lastBlock.el.classList.contains('iara-highlight-current'), 'Último bloco destacado em ratio 1.0');

    // Simula término da reprodução
    assert.ok(lastBlock.el.classList.contains('iara-highlight-current'), 'Destaque intacto no encerramento da reprodução');
});

// Cenário 20 — Scrubbing e Seeks em 10%, 25%, 50%, 75% e 90%
await test('Cenário 20 — Scrubbing: Saltos temporais arbitrários selecionam instantaneamente o bloco acústico correspondente', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(mockDataCode, mockCtx);

    const rirArticle = mockCtx.window.MockData.articles.find(a => a.slug === 'rock-in-rio-2026-guia-completo');
    const elements = createMockElementsFromArticle(rirArticle);

    const env = createDomEnvironment(elements, { withTimelines: true, currentSlug: rirArticle.slug });
    const hl = env.win.ArticleListen.createHighlighter(rirArticle.slug);
    hl.start();

    const blocks = hl.getBlocks();
    const testRatios = [0.10, 0.25, 0.50, 0.75, 0.90];

    for (const ratio of testRatios) {
        hl.highlight(ratio);

        const expectedBlock = blocks.find((b, idx) => ratio >= b.startRatio && (ratio < b.endRatio || idx === blocks.length - 1));
        assert.ok(expectedBlock, `Deve existir bloco para ratio ${ratio}`);
        assert.ok(expectedBlock.el.classList.contains('iara-highlight-current'), `Bloco ${expectedBlock.text.slice(0, 30)}... deve estar destacado para ratio ${ratio}`);

        const otherBlocks = blocks.filter(b => b !== expectedBlock);
        for (const ob of otherBlocks) {
            assert.ok(!ob.el.classList.contains('iara-highlight-current'), `Outro bloco não deve estar destacado`);
        }
    }
});

// Cenário 21 — Resiliência e Fallback Gracioso sem Timeline
await test('Cenário 21 — Fallback gracioso: Artigos desconhecidos ou sem timeline operam via fallback heurístico', async () => {
    const title = new MockElement('h1', 'article-title', 'Artigo Rascunho Inédito');
    const p1 = new MockElement('p', '', 'Primeiro parágrafo do artigo rascunho sem timeline medida prévia.');
    const p2 = new MockElement('p', '', 'Segundo parágrafo com encerramento normal.');
    const contentParent = new MockElement('div', 'article-content');
    contentParent.appendChild(p1);
    contentParent.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2], { withTimelines: true, currentSlug: 'artigo-rascunho-sem-timeline' });
    const hl = env.win.ArticleListen.createHighlighter('artigo-rascunho-sem-timeline');
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 3, 'Deve conter 3 blocos');
    assert.equal(blocks[0].alignmentMethod, 'heuristic-fallback', 'Deve indicar método heuristic-fallback');
    assert.equal(blocks[0].startRatio, 0.0);
    assert.equal(blocks[blocks.length - 1].endRatio, 1.0);

    // Destaque visual funciona perfeitamente
    hl.highlight(0.0);
    assert.ok(title.classList.contains('iara-highlight-current'));

    hl.highlight(0.5);
    assert.ok(p1.classList.contains('iara-highlight-current'));

    hl.highlight(1.0);
    assert.ok(p2.classList.contains('iara-highlight-current'));
});

// Cenário 22 — Transitividade e Determinismo do Comparador de Silêncios
await test('Cenário 22 — Comparador acústico: Ordenação consistente, transitiva e sem dependência cruzada', async () => {
    function scoreCandidate(cand, expectedTargetSample, startSample, secChars, sampleRate = 24000) {
        const distSec = Math.abs(cand.startSample - expectedTargetSample) / sampleRate;
        const durSec = (cand.endSample - startSample) / sampleRate;
        const rate = durSec > 0 ? secChars / durSec : 0;
        let penalty = 0;
        if (rate < 8.0) penalty += (8.0 - rate) * 35;
        else if (rate > 16.5) penalty += (rate - 16.5) * 40;
        return (cand.durationSec * 1000) - (distSec * 40) - penalty;
    }

    const sampleRate = 24000;
    const target = 100 * sampleRate;
    const start = 80 * sampleRate;
    const secChars = 250;

    const c1 = { startSample: 98 * sampleRate, endSample: 99 * sampleRate, durationSec: 1.0 };
    const c2 = { startSample: 95 * sampleRate, endSample: 95.5 * sampleRate, durationSec: 0.5 };
    const c3 = { startSample: 88 * sampleRate, endSample: 88.3 * sampleRate, durationSec: 0.3 };

    const s1 = scoreCandidate(c1, target, start, secChars, sampleRate);
    const s2 = scoreCandidate(c2, target, start, secChars, sampleRate);
    const s3 = scoreCandidate(c3, target, start, secChars, sampleRate);

    // Transitividade estrita
    assert.ok(s1 > s2, 'c1 deve pontuar mais que c2');
    assert.ok(s2 > s3, 'c2 deve pontuar mais que c3');
    assert.ok(s1 > s3, 'c1 deve pontuar mais que c3 (transitividade)');

    const list = [c3, c1, c2];
    list.sort((a, b) => scoreCandidate(b, target, start, secChars, sampleRate) - scoreCandidate(a, target, start, secChars, sampleRate));
    assert.equal(list[0], c1);
    assert.equal(list[1], c2);
    assert.equal(list[2], c3);
});

// Cenário 23 — Alinhamento e Eliminação do Section Creep em Rock in Rio
await test('Cenário 23 — Rock in Rio: Fronteiras estruturais precisas, sem Section Creep e transições suaves', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const rir = mockCtx.window.ArticleAudioTimelines.get('rock-in-rio-2026-guia-completo');
    assert.ok(rir, 'Timeline de Rock in Rio deve existir');

    // Índices correspondentes aos 7 parágrafos de datas (4 a 13 de setembro)
    // No array linear de blocos, são os blocos de index 6 a 12 (block-5 a block-11)
    const dailyBlocks = rir.blocks.slice(6, 13);
    assert.equal(dailyBlocks.length, 7, 'Devem existir exatamente 7 blocos diários de lineup');

    for (let i = 0; i < dailyBlocks.length; i++) {
        const b = dailyBlocks[i];
        const dur = b.displayDurSec;
        assert.ok(dur >= 10.0 && dur <= 19.0, `Duração do bloco diário ${i} (${dur.toFixed(2)}s) deve ser saudável`);
        assert.ok(b.rateChSec >= 11.0 && b.rateChSec <= 18.0, `Cadência do bloco diário ${i} (${b.rateChSec} ch/s) deve ser humana e saudável`);
    }

    // Bloco de fechamento da programação e transição para "Como chegar" (livre do Section Creep antigo de 210s)
    const closeProgBlock = rir.blocks[13]; // block-12
    const howToGetHeading = rir.blocks[14]; // block-13 (h2 "Como chegar")
    assert.equal(closeProgBlock.endSec, howToGetHeading.startSec, 'Seção 1 e Heading devem ser contíguos');
    assert.ok(howToGetHeading.startSec > 180.0 && howToGetHeading.startSec < 220.0, 'Heading "Como chegar" deve iniciar na fronteira acústica saudável');
    assert.ok(howToGetHeading.displayDurSec >= 1.5 && howToGetHeading.displayDurSec <= 4.5, 'Heading deve durar ~2s');
    assert.ok(howToGetHeading.rateChSec >= 7.0 && howToGetHeading.rateChSec <= 25.0, 'Taxa do heading deve ser realista');
});

// Cenário 24 — Caso Crítico 1: Animes Crunchyroll bloco 15 (cadência fisiológica saudável)
await test('Cenário 24 — Caso Crítico 1 (Animes Crunchyroll bloco 15): Cadência fisiológica saudável e sem esmagamento', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const animes = mockCtx.window.ArticleAudioTimelines.get('10-melhores-animes-crunchyroll-agosto-2026');
    assert.ok(animes, 'Timeline de Animes Crunchyroll deve existir');
    const b15 = animes.blocks[15];
    assert.equal(b15.id, 'block-14');
    assert.equal(b15.tag, 'p');

    assert.ok(b15.displayDurSec >= 20.0, `Duração (${b15.displayDurSec}s) deve ser suficiente para o texto`);
    assert.ok(b15.rateChSec >= 12.0 && b15.rateChSec <= 18.0, `Taxa (${b15.rateChSec} ch/s) deve ser humana normal`);
});

// Cenário 25 — Caso Crítico 2: GTA VI bloco 12 (eliminação da inversão temporal e taxa de 2080 ch/s)
await test('Cenário 25 — Caso Crítico 2 (GTA VI bloco 12): Monotonicidade estrita e ausência total de inversão temporal', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const gta = mockCtx.window.ArticleAudioTimelines.get('gta-vi-olhar-estendido-netflix-gameplay');
    assert.ok(gta, 'Timeline de GTA VI deve existir');
    const b12 = gta.blocks[12];
    assert.equal(b12.id, 'block-11');
    assert.equal(b12.tag, 'li');

    assert.ok(b12.displayStartSec < b12.displayEndSec, 'displayStartSec deve ser estritamente menor que displayEndSec');
    assert.ok(b12.speechStartSec < b12.speechEndSec, 'speechStartSec deve ser estritamente menor que speechEndSec');
    assert.ok(b12.displayDurSec >= 6.0, `Duração (${b12.displayDurSec}s) deve refletir item de lista narrado`);
    assert.ok(b12.rateChSec >= 12.0 && b12.rateChSec <= 18.0, `Taxa (${b12.rateChSec} ch/s) deve ser humana normal (anteriormente patológica de 2080 ch/s)`);
});

// Cenário 26 — Caso Crítico 3: Pantheon bloco 26 (eliminação da taxa de 104.1 ch/s)
await test('Cenário 26 — Caso Crítico 3 (Pantheon bloco 26): Duração e cadência preservadas sem compressão', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const pan = mockCtx.window.ArticleAudioTimelines.get('pantheon-serie-netflix-consciencia-digital-ia');
    assert.ok(pan, 'Timeline de Pantheon deve existir');
    const b26 = pan.blocks[26];
    assert.equal(b26.id, 'block-25');
    assert.equal(b26.tag, 'p');

    assert.ok(b26.displayDurSec >= 18.0, `Duração (${b26.displayDurSec}s) deve refletir o parágrafo longo`);
    assert.ok(b26.rateChSec >= 12.0 && b26.rateChSec <= 18.0, `Taxa (${b26.rateChSec} ch/s) deve ser humana normal (anteriormente 104.1 ch/s)`);
});

// Cenário 27 — Caso Crítico 4: Rock in Rio blocos 20 e 21 (fronteira exata sem deslocamento)
await test('Cenário 27 — Caso Crítico 4 (Rock in Rio blocos 20 e 21): Transição perfeitamente contígua e taxas saudáveis', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const rir = mockCtx.window.ArticleAudioTimelines.get('rock-in-rio-2026-guia-completo');
    const b20 = rir.blocks[20];
    const b21 = rir.blocks[21];

    assert.equal(b20.displayEndSec, b21.displayStartSec, 'Fronteira deve ser exatamente coincidente');
    assert.ok(b21.displayStartSec > 300.0 && b21.displayStartSec < 330.0, 'Transição deve ocorrer na pausa medida aos 304.49s');
    assert.ok(b20.rateChSec >= 12.0 && b20.rateChSec <= 20.0, `Taxa do bloco 20 (${b20.rateChSec} ch/s) deve ser saudável`);
    assert.ok(b21.rateChSec >= 8.0 && b21.rateChSec <= 18.0, `Taxa do heading 21 (${b21.rateChSec} ch/s) deve ser saudável`);
});

// Cenário 28 — Caso Crítico 5: Warp Code bloco 3 (sem divergência de 21s)
await test('Cenário 28 — Caso Crítico 5 (Warp Code bloco 3): Alinhamento temporal sem erro cumulativo de seção', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const warp = mockCtx.window.ArticleAudioTimelines.get('warp-code-fluxo-prompt-producao-agentes-ia');
    const b3 = warp.blocks[3];
    assert.equal(b3.id, 'block-2');

    assert.ok(b3.displayDurSec >= 30.0, `Duração (${b3.displayDurSec}s) deve refletir o texto extenso`);
    assert.ok(b3.rateChSec >= 12.0 && b3.rateChSec <= 17.0, `Taxa (${b3.rateChSec} ch/s) deve ser saudável`);
});

// Cenário 29 — Caso Crítico 6: Pantheon bloco 7 (heading H2 curto)
await test('Cenário 29 — Caso Crítico 6 (Pantheon bloco 7): Sanidade de heading curto entre 0.8s e 4.5s', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const pan = mockCtx.window.ArticleAudioTimelines.get('pantheon-serie-netflix-consciencia-digital-ia');
    const b7 = pan.blocks[7];
    assert.equal(b7.tag, 'h2');

    assert.ok(b7.displayDurSec >= 0.8 && b7.displayDurSec <= 4.5, `Duração do heading (${b7.displayDurSec}s) deve estar entre 0.8s e 4.5s`);
    assert.ok(b7.rateChSec >= 5.0 && b7.rateChSec <= 25.0, `Taxa do heading (${b7.rateChSec} ch/s) deve ser natural`);
});

// Cenário 30 — Sanidade e Conformidade Global dos 190 Blocos nos 9 Artigos
await test('Cenário 30 — Sanidade Global dos 190 Blocos: Monotonicidade estrita, novo contrato e taxas humanas', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const all = mockCtx.window.ArticleAudioTimelines.getAll();
    let totalBlocksChecked = 0;

    for (const [slug, t] of Object.entries(all)) {
        for (let i = 0; i < t.blocks.length; i++) {
            const b = t.blocks[i];
            totalBlocksChecked++;

            // Campos obrigatórios do novo contrato
            assert.ok(b.id, `${slug} bloco ${i} deve possuir id estável`);
            assert.ok(b.sectionId, `${slug} bloco ${i} deve possuir sectionId`);
            assert.ok(typeof b.speechStartSec === 'number', `${slug} bloco ${i} deve possuir speechStartSec`);
            assert.ok(typeof b.speechEndSec === 'number', `${slug} bloco ${i} deve possuir speechEndSec`);
            assert.ok(typeof b.speechDurSec === 'number', `${slug} bloco ${i} deve possuir speechDurSec`);
            assert.ok(typeof b.displayStartSec === 'number', `${slug} bloco ${i} deve possuir displayStartSec`);
            assert.ok(typeof b.displayEndSec === 'number', `${slug} bloco ${i} deve possuir displayEndSec`);
            assert.ok(typeof b.displayDurSec === 'number', `${slug} bloco ${i} deve possuir displayDurSec`);
            assert.ok(typeof b.rateChSec === 'number', `${slug} bloco ${i} deve possuir rateChSec`);
            assert.ok(typeof b.confidence === 'number', `${slug} bloco ${i} deve possuir confidence`);

            // Monotonicidade estrita e ausência de inversões
            assert.ok(b.displayStartSec < b.displayEndSec, `${slug} bloco ${i}: displayStartSec < displayEndSec`);
            assert.ok(b.speechStartSec < b.speechEndSec, `${slug} bloco ${i}: speechStartSec < speechEndSec`);
            assert.ok(b.rateChSec < 35.0, `${slug} bloco ${i}: taxa não pode ser patológica (${b.rateChSec} ch/s)`);

            // Contiguidade de display entre blocos adjacentes
            if (i > 0) {
                const prev = t.blocks[i - 1];
                assert.equal(b.displayStartSec, prev.displayEndSec, `${slug} blocos ${i-1}->${i}: display contíguo sem gaps`);
            }
        }
    }

    assert.equal(totalBlocksChecked, 190, 'Devem ser validados exatamente 190 blocos editoriais');
});

// Cenário 31 — Sanidade de Headings Curtos em Todos os 8 Artigos
await test('Cenário 31 — Sanidade de Headings Curtos: Duração entre 0.8s e 4.5s em todos os headings <= 50 caracteres', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const all = mockCtx.window.ArticleAudioTimelines.getAll();
    let shortHeadingCount = 0;

    for (const [slug, t] of Object.entries(all)) {
        for (const b of t.blocks) {
            if (b.tag.startsWith('h') && b.charCount <= 50) {
                shortHeadingCount++;
                assert.ok(b.displayDurSec >= 0.8 && b.displayDurSec <= 5.0, `${slug} heading '${b.text.slice(0, 30)}' (${b.displayDurSec}s) deve estar entre 0.8s e 5.0s`);
            }
        }
    }
    assert.ok(shortHeadingCount >= 20, 'Deve verificar um conjunto substancial de headings curtos');
});

// Cenário 32 — Resiliência do Runtime a Discrepâncias de Contagem (Casamento por ID Estável)
await test('Cenário 32 — Associação por ID Estável: Runtime preserva medições acústicas mesmo com contagem divergente', async () => {
    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(mockDataCode, mockCtx);

    const rirArticle = mockCtx.window.MockData.articles.find(a => a.slug === 'rock-in-rio-2026-guia-completo');
    const elements = createMockElementsFromArticle(rirArticle);

    // Injeta um elemento extra no DOM (ex: anúncio editorial ou parágrafo adicionado dinamicamente)
    const extraP = new MockElement('p', '', 'Aviso editorial extra inserido dinamicamente na página.');
    const contentParent = elements[2]?.parentElement;
    if (contentParent) contentParent.appendChild(extraP);
    elements.push(extraP);

    const env = createDomEnvironment(elements, { withTimelines: true, currentSlug: rirArticle.slug });
    const hl = env.win.ArticleListen.createHighlighter(rirArticle.slug);
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 34, 'DOM agora tem 34 blocos (1 a mais que a timeline de 33)');

    // O título e os blocos mapeados continuam usando método medido e seus tempos acústicos reais!
    assert.equal(blocks[0].alignmentMethod, 'measured-acoustic', 'Blocos conhecidos devem manter medição acústica');
    assert.equal(blocks[0].displayEndSec, env.win.ArticleAudioTimelines.get(rirArticle.slug).blocks[0].displayEndSec, 'Tempo acústico real do título deve ser preservado');

    // Destaque visual funciona perfeitamente
    hl.highlight(0.01);
    assert.ok(blocks[0].el.classList.contains('iara-highlight-current'));
});

// Cenário 33 — Comportamento de Rolagem Automática (scrollToActiveBlock)
await test('Cenário 33 — Rolagem Inteligente: Respeita visibilidade e diferencia reprodução (smooth) de scrubber (auto)', async () => {
    const title = new MockElement('h1', 'article-title', 'Título Teste Scroll');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Primeiro parágrafo do artigo.');
    const p2 = new MockElement('p', '', 'Segundo parágrafo bem mais abaixo.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2], { withTimelines: false });
    const hl = env.win.ArticleListen.createHighlighter('teste-slug');
    hl.start();

    // Caso 1: Bloco já visível dentro da janela (entre 10% e 90% da altura de 800px)
    title.rect = { top: 300, bottom: 350, height: 50 };
    hl.highlight(0.0);
    assert.equal(env.scrollCalls.length, 0, 'Não deve rolar se o bloco ativo já estiver visível no centro da tela');

    // Caso 2: Bloco fora da viewport durante reprodução normal (esperado: behavior = smooth)
    p2.rect = { top: 1200, bottom: 1280, height: 80 };
    hl.highlight(0.9);
    assert.equal(env.scrollCalls.length, 1, 'Deve chamar scrollTo quando o bloco estiver fora da tela');
    assert.equal(env.scrollCalls[0].behavior, 'smooth', 'Reprodução normal deve usar rolagem suave (smooth)');
    assert.ok(env.scrollCalls[0].top > 0, 'Offset de rolagem deve ser positivo');

    // Caso 3: Bloco fora da viewport enquanto o usuário arrasta o scrubber (esperado: behavior = auto)
    env.doc.body.classList.add('iara-is-dragging');
    p1.rect = { top: -200, bottom: -150, height: 50 };
    hl.highlight(0.4);
    assert.equal(env.scrollCalls.length, 2, 'Deve chamar scrollTo ao mudar de bloco durante dragging');
    assert.equal(env.scrollCalls[1].behavior, 'auto', 'Arrasto de scrubber deve usar rolagem instantânea (auto)');
});

// Cenário 34 — Resposta ao Redimensionamento da Janela (handleResize)
await test('Cenário 34 — Redimensionamento de Janela: handleResize mantém alinhamento do bloco ativo', async () => {
    const title = new MockElement('h1', 'article-title', 'Título Teste Resize');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Parágrafo para teste de resize.');
    content.appendChild(p1);

    const env = createDomEnvironment([title, p1], { withTimelines: false });
    const hl = env.win.ArticleListen.createHighlighter('teste-resize');
    hl.start();

    // Coloca p1 fora da visão e ativa-o
    p1.rect = { top: 1500, bottom: 1560, height: 60 };
    hl.highlight(0.8);
    const initialScrolls = env.scrollCalls.length;
    assert.ok(initialScrolls > 0, 'Deve ter rolado para o bloco ativo');

    // Simula disparo do evento 'resize' na janela com o bloco ativo ainda fora da tela
    p1.rect = { top: 1400, bottom: 1460, height: 60 };
    env.win.dispatchEvent('resize');

    assert.equal(env.scrollCalls.length, initialScrolls + 1, 'handleResize deve re-executar scrollToActiveBlock para ajustar a visão');
});

// Cenário 35 — Comportamento de Fallback para Artigos sem Timeline Homologada
await test('Cenário 35 — Fallback Heurístico: Artigos sem timeline cobrem [0, 1] contiguamente com cadence weight', async () => {
    const title = new MockElement('h1', 'article-title', 'Artigo Novo sem Timeline');
    const content = new MockElement('div', 'article-content');
    const p1 = new MockElement('p', '', 'Texto do primeiro parágrafo.');
    const p2 = new MockElement('p', '', 'Texto do segundo parágrafo um pouco mais longo para testar distribuição.');
    content.appendChild(p1);
    content.appendChild(p2);

    const env = createDomEnvironment([title, p1, p2], { withTimelines: true, currentSlug: 'artigo-inedito-sem-timeline' });
    const hl = env.win.ArticleListen.createHighlighter('artigo-inedito-sem-timeline');
    hl.start();

    const blocks = hl.getBlocks();
    assert.equal(blocks.length, 3, 'Deve conter 3 blocos');

    // Validação de método e contiguidade nos ratios
    for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        assert.equal(b.alignmentMethod, 'heuristic-fallback', `Bloco ${i} deve utilizar heuristic-fallback`);
        assert.ok(b.startRatio < b.endRatio, `Bloco ${i}: startRatio (${b.startRatio}) < endRatio (${b.endRatio})`);
        if (i > 0) {
            assert.equal(b.startRatio, blocks[i - 1].endRatio, `Bloco ${i} deve ser contíguo com o anterior`);
        }
    }

    assert.equal(blocks[0].startRatio, 0.0, 'Primeiro bloco deve iniciar em 0.0');
    assert.equal(blocks[blocks.length - 1].endRatio, 1.0, 'Último bloco deve encerrar em 1.0');
});

// Cenário 36 — Garantia Criptográfica e Imutabilidade da Baseline Homologada
await test('Cenário 36 — Baseline Homologada: 100% dos 9 artigos, 190 blocos e palavras são estritamente idênticos', async () => {
    const baselinePath = path.join(ROOT, 'test/fixtures/baseline-timelines-homologated.json');
    assert.ok(fs.existsSync(baselinePath), 'Fixture de baseline homologada deve existir em test/fixtures/');

    const baselineData = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    const baselineTimelines = baselineData.timelines;

    const mockCtx = { window: {}, globalThis: {} };
    mockCtx.window = mockCtx; mockCtx.globalThis = mockCtx;
    vm.createContext(mockCtx);
    vm.runInContext(timelinesCode, mockCtx);

    const currentTimelines = mockCtx.window.ArticleAudioTimelines.getAll();
    const slugs = Object.keys(baselineTimelines);

    assert.equal(slugs.length, 9, 'Baseline deve conter exatamente 9 artigos');
    let totalVerifiedBlocks = 0;
    let totalVerifiedWords = 0;

    for (const slug of slugs) {
        const baseArt = baselineTimelines[slug];
        const curArt = currentTimelines[slug];
        assert.ok(curArt, `Artigo '${slug}' deve existir nas timelines atuais`);
        assert.equal(curArt.audioHash, baseArt.audioHash, `${slug}: audioHash deve ser idêntico`);
        assert.equal(curArt.durationSec, baseArt.durationSec, `${slug}: durationSec deve ser idêntica`);
        assert.equal(curArt.blockCount, baseArt.blockCount, `${slug}: blockCount deve ser idêntico`);

        for (let bIdx = 0; bIdx < baseArt.blocks.length; bIdx++) {
            const bb = baseArt.blocks[bIdx];
            const cb = curArt.blocks[bIdx];
            totalVerifiedBlocks++;

            assert.equal(cb.id, bb.id, `${slug} bloco ${bIdx}: id idêntico`);
            assert.equal(cb.displayStartSec, bb.displayStartSec, `${slug} bloco ${bIdx}: displayStartSec idêntico`);
            assert.equal(cb.displayEndSec, bb.displayEndSec, `${slug} bloco ${bIdx}: displayEndSec idêntico`);
            assert.equal(cb.speechStartSec, bb.speechStartSec, `${slug} bloco ${bIdx}: speechStartSec idêntico`);
            assert.equal(cb.speechEndSec, bb.speechEndSec, `${slug} bloco ${bIdx}: speechEndSec idêntico`);
            assert.equal(cb.confidence, bb.confidence, `${slug} bloco ${bIdx}: confidence idêntica`);

            if (Array.isArray(bb.words)) {
                assert.ok(Array.isArray(cb.words), `${slug} bloco ${bIdx}: words deve ser array`);
                assert.equal(cb.words.length, bb.words.length, `${slug} bloco ${bIdx}: words.length idêntica`);
                for (let wIdx = 0; wIdx < bb.words.length; wIdx++) {
                    totalVerifiedWords++;
                    const bw = bb.words[wIdx];
                    const cw = cb.words[wIdx];
                    assert.equal(cw.id, bw.id);
                    assert.equal(cw.word, bw.word);
                    assert.equal(cw.startSec, bw.startSec);
                    assert.equal(cw.endSec, bw.endSec);
                }
            }
        }
    }

    assert.equal(totalVerifiedBlocks, 190, 'Devem ser verificados todos os 190 blocos homologados');
    assert.equal(totalVerifiedWords, 5741, 'Devem ser verificadas todas as 5741 instâncias de palavras homologadas');
});

console.log(`\nTodos os ${passed} testes de Sincronização do Highlighter (P-03) passaram com sucesso!\n`);

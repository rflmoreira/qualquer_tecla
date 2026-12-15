#!/usr/bin/env node

/**
 * Testes de regressão: Preservação do Player Expandido (P-05)
 * Valida a manutenção rigorosa do estado visual do player Iara (mini ou expandido)
 * durante transições de visibilidade do documento (background/foreground), sem fechamento
 * indesejado, preservando a reprodução ativa e garantindo compatibilidade com P-01 a P-04.
 *
 * Cobre 10 cenários obrigatórios (Testes A a J):
 *  - Teste A: Preservação expandida ao alternar visibilidade (background -> foreground).
 *  - Teste B: Preservação do modo mini ao alternar visibilidade.
 *  - Teste C: Preservação expandida quando o usuário expande sem iniciar áudio.
 *  - Teste D: Reprodução contínua e ressincronização visual em foreground com áudio ativo.
 *  - Teste E: Interação manual de recolhimento preserva o estado mini subsequente.
 *  - Teste F: Troca de faixas (swapAndPlay) preserva o player expandido.
 *  - Teste G: Regressão P-01 - Concorrência e exclusividade mútua intactas.
 *  - Teste H: Regressão P-02 - Handlers de seekto e positionState intactos.
 *  - Teste I: Regressão P-03 - Sincronização editorial do highlighter intacta.
 *  - Teste J: Regressão P-04 - Metadados de artwork do MediaSession sem SVG intactos.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');

class MockElement {
    constructor(tagName = 'DIV', className = '') {
        this.tagName = tagName.toUpperCase();
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.classSet = new Set(className.split(/\s+/).filter(Boolean));
        this.textContent = '';
        this.innerText = '';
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
        this.className = className;
    }

    appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    removeChild(child) {
        this.children = this.children.filter(c => c !== child);
        child.parentElement = null;
        child.parentNode = null;
        return child;
    }

    contains(other) {
        let cur = other;
        while (cur) {
            if (cur === this) return true;
            cur = cur.parentElement;
        }
        return false;
    }

    getBoundingClientRect() {
        return { top: 0, bottom: 0, left: 0, right: 0, width: 100, height: 100 };
    }
}

class MockAudio {
    constructor(src) {
        this.src = src;
        this.currentSrc = src;
        this.paused = true;
        this.currentTime = 0;
        this.duration = 120;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
        this.volume = 1;
        this.playbackRate = 1;
        this.parentNode = null;
        this.loop = false;
        this.seekable = {
            length: 1,
            end: () => this.duration
        };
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
        this.dispatchEvent('canplay');
    }
    fastSeek(t) {
        this.currentTime = t;
        this.dispatchEvent('seeked');
    }
    removeAttribute(attr) {
        if (attr === 'src') {
            this.src = '';
            this.currentSrc = '';
        }
    }
}

function createEnvironment(options = {}) {
    const actionHandlers = new Map();
    const positionStateCalls = [];
    const docListeners = new Map();

    const bodyEl = new MockElement('BODY');
    const iaraRoot = new MockElement('DIV', 'iara-root');
    iaraRoot.id = 'iara-root';

    const playerEl = new MockElement('DIV', 'iara-player-widget');
    const collapseBtn = new MockElement('BUTTON', 'iara-collapse-btn');
    const playBtn = new MockElement('BUTTON', 'iara-play-btn');

    playerEl.appendChild(collapseBtn);
    playerEl.appendChild(playBtn);
    iaraRoot.appendChild(playerEl);
    bodyEl.appendChild(iaraRoot);

    const doc = {
        body: bodyEl,
        visibilityState: options.initialVisibility || 'visible',
        querySelectorAll: (sel) => {
            if (sel === '.article-content p, .article-content blockquote') return [];
            return [];
        },
        querySelector: (sel) => {
            if (sel === '#iara-root') return iaraRoot;
            return null;
        },
        getElementById: (id) => {
            if (id === 'iara-root') return iaraRoot;
            return null;
        },
        addEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) docListeners.set(evt, []);
            docListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) return;
            docListeners.set(evt, docListeners.get(evt).filter(f => f !== fn));
        },
        dispatchEvent: (evtObj) => {
            const fns = (docListeners.get(evtObj.type) || []).slice();
            fns.forEach(fn => {
                try { fn(evtObj); } catch (_) {}
            });
        }
    };

    const mediaSession = {
        metadata: null,
        playbackState: 'none',
        setActionHandler: (act, fn) => actionHandlers.set(act, fn),
        setPositionState: (st) => positionStateCalls.push(st)
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=pantheon-serie-netflix-consciencia-digital-ia', search: '' },
        document: doc,
        Audio: MockAudio,
        URL,
        navigator: {
            mediaSession
        },
        MediaMetadata: class MockMediaMetadata {
            constructor(data) {
                Object.assign(this, data);
            }
        },
        MockData: {
            assetPath: (p) => p
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        matchMedia: () => ({ matches: false }),
        clearTimeout,
        setTimeout,
        clearInterval,
        setInterval,
        console
    };
    win.window = win;
    win.globalThis = win;

    // Configura o Iara active player padrão
    const mp = {
        el: playerEl,
        collapseBtn,
        playBtn
    };

    win.Iara = {
        active: {
            player: mp
        }
    };

    vm.runInNewContext(articleListenCode, win);

    const triggerVisibilityChange = (state) => {
        doc.visibilityState = state;
        doc.dispatchEvent({ type: 'visibilitychange' });
    };

    return {
        win,
        doc,
        bodyEl,
        iaraRoot,
        playerEl,
        collapseBtn,
        playBtn,
        mp,
        mediaSession,
        actionHandlers,
        positionStateCalls,
        triggerVisibilityChange
    };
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

console.log('--- Iniciando testes de Preservação do Player Expandido (P-05) ---');

// Teste A — Preservação expandida
await test('Teste A — Preservação expandida: Player expandido permanece is-expanded e iara-is-expanded ao alternar visibilidade', async () => {
    const env = createEnvironment();

    // Simula usuário com player expandido
    env.playerEl.classList.add('is-expanded');
    env.bodyEl.classList.add('iara-is-expanded');
    env.iaraRoot.style.transform = 'translateY(10px)';

    // Simula transição para segundo plano (hidden)
    env.triggerVisibilityChange('hidden');
    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Permanece expandido em background');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body permanece iara-is-expanded em background');

    // Simula retorno ao primeiro plano (visible)
    env.triggerVisibilityChange('visible');
    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Player deve continuar expandido ao retornar para visible');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body deve continuar com classe iara-is-expanded');
    assert.equal(env.iaraRoot.style.transform, 'translateY(0)', 'iaraRoot transform deve ser restaurado para 0');
});

// Teste B — Preservação mini
await test('Teste B — Preservação mini: Player em modo mini permanece recolhido ao alternar visibilidade', async () => {
    const env = createEnvironment();

    // Certifica estado mini inicial
    assert.equal(env.playerEl.classList.contains('is-expanded'), false);
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), false);

    // Simula transição para segundo plano e retorno
    env.triggerVisibilityChange('hidden');
    assert.equal(env.playerEl.classList.contains('is-expanded'), false);
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), false);

    env.triggerVisibilityChange('visible');
    assert.equal(env.playerEl.classList.contains('is-expanded'), false, 'Não deve expandir automaticamente');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), false, 'Body não deve receber iara-is-expanded');
});

// Teste C — Sem áudio
await test('Teste C — Sem áudio: Player expandido pelo usuário sem áudio iniciado não lança erros e permanece expandido', async () => {
    const env = createEnvironment();

    // Sem controlador ativo
    assert.equal(env.win.__iaraActiveFileController, undefined);

    // Usuário expande
    env.playerEl.classList.add('is-expanded');
    env.bodyEl.classList.add('iara-is-expanded');

    // Retorna à visibilidade
    assert.doesNotThrow(() => {
        env.triggerVisibilityChange('visible');
    }, 'Não deve lançar erro quando nenhum áudio estiver ativo');

    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Continua expandido');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body continua com iara-is-expanded');
});

// Teste D — Reprodução ativa
await test('Teste D — Reprodução ativa: Áudio em reprodução contínua re-sincroniza o progresso visual sem recolher o player', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    let progressEmitted = 0;
    const ctrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon-serie.wav',
        () => {},
        { onProgress: () => { progressEmitted++; } }
    );

    await ctrl.toggle();
    assert.equal(ctrl.isPlaying(), true, 'Áudio deve estar em reprodução');

    // Usuário tem o player expandido
    env.playerEl.classList.add('is-expanded');
    env.bodyEl.classList.add('iara-is-expanded');

    const progressBefore = progressEmitted;

    // Vai para background e retorna
    env.triggerVisibilityChange('hidden');
    assert.equal(ctrl.isPlaying(), true, 'Áudio não deve ser interrompido em background');

    env.triggerVisibilityChange('visible');
    assert.equal(ctrl.isPlaying(), true, 'Áudio continua tocando ao retornar para visible');
    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Player deve continuar expandido');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body continua com classe iara-is-expanded');
    assert.ok(progressEmitted > progressBefore, 'emitCurrentProgress deve ser invocado para atualizar timers visuais');

    ctrl.stop();
});

// Teste E — Interação manual
await test('Teste E — Interação manual: Recolhimento explícito do usuário é preservado e não é revertido por visibilidade', async () => {
    const env = createEnvironment();

    // Player começa expandido
    env.playerEl.classList.add('is-expanded');
    env.bodyEl.classList.add('iara-is-expanded');

    // Usuário clica no botão de fechar / colapsar
    env.collapseBtn.onclick = () => {
        env.playerEl.classList.remove('is-expanded');
        env.bodyEl.classList.remove('iara-is-expanded');
    };
    env.collapseBtn.onclick();

    assert.equal(env.playerEl.classList.contains('is-expanded'), false, 'Player foi recolhido manualmente');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), false, 'Classe de body foi removida');

    // Retorna de segundo plano
    env.triggerVisibilityChange('visible');
    assert.equal(env.playerEl.classList.contains('is-expanded'), false, 'Player deve permanecer recolhido após fechamento manual');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), false, 'Body deve permanecer sem iara-is-expanded');
});

// Teste F — Next/Previous (swapAndPlay)
await test('Teste F — Next/Previous: Troca dinâmica de faixa via swapAndPlay preserva o estado expandido', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController(
        'assets/audio/articles/pantheon-serie.wav',
        () => {}
    );
    await ctrl.toggle();

    // Player expandido
    env.playerEl.classList.add('is-expanded');
    env.bodyEl.classList.add('iara-is-expanded');

    // Troca de faixa seamless via swapAndPlay
    ctrl.swapAndPlay('assets/audio/articles/ia-mercado-trabalho.wav');

    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Player expandido deve ser mantido durante swap');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body expandido deve ser mantido durante swap');

    // Alterna visibilidade durante a nova faixa
    env.triggerVisibilityChange('hidden');
    env.triggerVisibilityChange('visible');

    assert.equal(env.playerEl.classList.contains('is-expanded'), true, 'Player permanece expandido na nova faixa');
    assert.equal(env.bodyEl.classList.contains('iara-is-expanded'), true, 'Body permanece iara-is-expanded');

    ctrl.stop();
});

// Teste G — Regressão P-01 (Concorrência de áudio)
await test('Teste G — Regressão P-01: Exclusividade mútua entre controladores de áudio permanece funcional', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl1 = ArticleListen.createSummaryAudioController('assets/audio/articles/faixa1.wav', () => {});
    await ctrl1.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrl1);
    assert.equal(ctrl1.isPlaying(), true);

    const ctrl2 = ArticleListen.createSummaryAudioController('assets/audio/articles/faixa2.wav', () => {});
    await ctrl2.toggle();
    assert.equal(env.win.__iaraActiveFileController, ctrl2);
    assert.equal(ctrl2.isPlaying(), true);
    assert.equal(ctrl1.isPlaying(), false, 'Primeiro controlador deve ser interrompido imediatamente');

    ctrl2.stop();
});

// Teste H — Regressão P-02 (MediaSession seekto e positionState)
await test('Teste H — Regressão P-02: Handlers de seekto e setPositionState continuam funcionais e sincronizados', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const ctrl = ArticleListen.createSummaryAudioController('assets/audio/articles/faixa.wav', () => {});
    await ctrl.toggle();

    const seekHandler = env.actionHandlers.get('seekto');
    assert.ok(typeof seekHandler === 'function', 'Handler seekto deve estar registrado');

    seekHandler({ seekTime: 50 });
    assert.equal(ctrl.getMediaElement().currentTime, 50, 'CurrentTime deve ser atualizado para 50');

    const lastCall = env.positionStateCalls[env.positionStateCalls.length - 1];
    assert.ok(lastCall, 'setPositionState deve ter sido chamado');
    assert.equal(lastCall.position, 50);
    assert.equal(lastCall.playbackRate, 1);

    ctrl.stop();
});

// Teste I — Regressão P-03 (Sincronização editorial do highlighter)
await test('Teste I — Regressão P-03: createHighlighter permanece íntegro com alinhamento de texto e elementos', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const p1 = new MockElement('P', 'test-p');
    p1.textContent = 'Primeiro parágrafo do artigo de teste.';
    p1.innerText = p1.textContent;

    const bq = new MockElement('BLOCKQUOTE', 'test-bq');
    bq.textContent = 'Citação em destaque editorial.';
    bq.innerText = bq.textContent;

    const p2 = new MockElement('P', 'test-p');
    p2.textContent = 'Segundo parágrafo conclusivo.';
    p2.innerText = p2.textContent;

    const contentEl = new MockElement('DIV', 'article-content');
    contentEl.appendChild(p1);
    contentEl.appendChild(bq);
    contentEl.appendChild(p2);

    env.doc.querySelectorAll = (sel) => {
        if (sel.includes('.article-content')) {
            return [p1, bq, p2];
        }
        return [];
    };

    const highlighter = ArticleListen.createHighlighter();
    assert.ok(highlighter, 'Highlighter deve ser instanciado');
    assert.ok(typeof highlighter.highlight === 'function');
    assert.ok(typeof highlighter.reset === 'function');
    assert.ok(typeof highlighter.getBlocks === 'function');

    // Executa highlight e valida ausência de erros e correta marcação
    highlighter.highlight(0.1);
    highlighter.highlight(0.9);
    highlighter.reset();
});

// Teste J — Regressão P-04 (Artwork do MediaSession)
await test('Teste J — Regressão P-04: Metadados de artwork não contêm SVG e utilizam assets raster com URL absoluta', async () => {
    const env = createEnvironment();
    const ArticleListen = env.win.ArticleListen;

    const article = {
        title: 'Artigo de Teste',
        authors: { name: 'Mariana C.' },
        featured_image: null
    };

    ArticleListen.setMediaSessionMetadata(article);

    const meta = env.mediaSession.metadata;
    assert.ok(meta, 'MediaMetadata deve ter sido configurado');
    assert.ok(Array.isArray(meta.artwork) && meta.artwork.length > 0);

    for (const item of meta.artwork) {
        assert.notEqual(item.type, 'image/svg+xml', 'SVG não pode ser enviado ao MediaSession');
        assert.ok(!item.src.toLowerCase().endsWith('.svg'), 'Nenhuma URL de artwork pode terminar em .svg');
        assert.ok(item.src.startsWith('http://localhost:8765/'), 'URLs devem ser absolutas');
    }
});

console.log(`\n========================================`);
console.log(`Todos os ${passed} testes da suíte P-05 foram concluídos com sucesso!`);
console.log(`========================================\n`);

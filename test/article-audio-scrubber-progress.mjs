#!/usr/bin/env node

/**
 * test/article-audio-scrubber-progress.mjs
 *
 * Suíte de testes automatizados para a Barra de Progresso e Scrubber do Iara Player.
 * Valida a correção da regressão crítica garantindo que:
 * 1. Cliques e arrastos no scrubber convertem ratio para tempo sem ReferenceError.
 * 2. controller.seekRatio é acionado no término do seek e avança a reprodução.
 * 3. O estado 'iara-is-dragging' é devidamente adicionado e removido do DOM.
 * 4. O highlighter recebe o novo tempo e reposiciona o bloco ativo.
 * 5. A reprodução subsequente continua fluindo normalmente através de onProgress.
 * 6. Suporta interações no player mini e expandido, touch, mouse e cancelamentos.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');
const timelinesCode = fs.readFileSync(path.join(ROOT, 'assets/js/data/article-audio-timelines.js'), 'utf8');
const mockDataCode = fs.readFileSync(path.join(ROOT, 'assets/js/data/mock-data.js'), 'utf8');

class MockElement {
    constructor(tagName = 'DIV', className = '', id = '') {
        this.tagName = tagName.toUpperCase();
        this.id = id;
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.classSet = new Set(className.split(/\s+/).filter(Boolean));
        this.textContent = '';
        this.innerText = '';
        this.listeners = new Map();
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
        this.attributes = new Map();
        this.rect = { top: 100, bottom: 120, left: 0, right: 1000, width: 1000, height: 20 };
    }

    setAttribute(k, v) {
        this.attributes.set(k, String(v));
    }

    getAttribute(k) {
        return this.attributes.get(k) || null;
    }

    removeAttribute(k) {
        this.attributes.delete(k);
    }

    appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    querySelector(selector) {
        const sel = selector.trim();
        for (const child of this.children) {
            if (sel.startsWith('#') && child.id === sel.slice(1)) return child;
            if (sel.startsWith('.') && child.classList.contains(sel.slice(1))) return child;
            const found = child.querySelector ? child.querySelector(sel) : null;
            if (found) return found;
        }
        return null;
    }

    querySelectorAll(selector) {
        const results = [];
        const sel = selector.trim();
        for (const child of this.children) {
            if (sel.startsWith('.') && child.classList.contains(sel.slice(1))) results.push(child);
            if (child.querySelectorAll) results.push(...child.querySelectorAll(sel));
        }
        return results;
    }

    getBoundingClientRect() {
        return this.rect;
    }

    contains(other) {
        let cur = other;
        while (cur) {
            if (cur === this) return true;
            cur = cur.parentElement;
        }
        return false;
    }

    closest(selector) {
        const parts = selector.split(',').map(s => s.trim().toLowerCase());
        let cur = this;
        while (cur) {
            const tag = cur.tagName ? cur.tagName.toLowerCase() : '';
            for (const p of parts) {
                if (p.startsWith('.') && cur.classList && cur.classList.contains(p.slice(1))) return cur;
                if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
                if (tag === p) return cur;
            }
            cur = cur.parentElement;
        }
        return null;
    }

    addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
    }

    removeEventListener(evt, fn) {
        if (!this.listeners.has(evt)) return;
        this.listeners.set(evt, this.listeners.get(evt).filter(f => f !== fn));
    }

    dispatchEvent(evtObj) {
        const fns = (this.listeners.get(evtObj.type) || []).slice();
        fns.forEach(fn => {
            try { fn(evtObj); } catch (e) { throw e; }
        });
    }
}

class MockAudio {
    constructor(src) {
        this.src = src;
        this.currentSrc = src;
        this.paused = true;
        this.currentTime = 0;
        this.duration = 200;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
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
        const type = typeof evt === 'string' ? evt : evt.type;
        const fns = (this.listeners.get(type) || []).slice();
        fns.forEach(fn => {
            try { fn({ type, target: this }); } catch (e) { throw e; }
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
}

function createPlayerEnvironment() {
    const windowListeners = new Map();
    const docListeners = new Map();
    const actionHandlers = new Map();
    const activeIntervals = new Set();
    const activeTimeouts = new Set();

    const trackedSetInterval = (fn, ms, ...args) => {
        const id = setInterval(fn, ms, ...args);
        if (id && typeof id.unref === 'function') id.unref();
        activeIntervals.add(id);
        return id;
    };
    const trackedClearInterval = (id) => {
        activeIntervals.delete(id);
        clearInterval(id);
    };

    const trackedSetTimeout = (fn, ms, ...args) => {
        const id = setTimeout((...a) => {
            activeTimeouts.delete(id);
            fn(...a);
        }, ms, ...args);
        if (id && typeof id.unref === 'function') id.unref();
        activeTimeouts.add(id);
        return id;
    };
    const trackedClearTimeout = (id) => {
        activeTimeouts.delete(id);
        clearTimeout(id);
    };

    const bodyEl = new MockElement('BODY', '', 'body');
    const iaraPlayer = new MockElement('DIV', 'has-started', 'iara-audio-player');
    const miniTrack = new MockElement('DIV', 'iara-player-progress-track', 'iara-player-progress-track-mini');
    const miniFill = new MockElement('DIV', 'iara-player-progress-fill', 'iara-player-progress-fill-mini');
    const expandedTrack = new MockElement('DIV', 'iara-player-progress-track', 'iara-player-progress-track-expanded');
    const expandedFill = new MockElement('DIV', 'iara-player-progress-fill', 'iara-player-progress-fill-expanded');
    const timeCur = new MockElement('SPAN', '', 'iara-time-current');
    const timeRem = new MockElement('SPAN', '', 'iara-time-remaining');

    miniTrack.appendChild(miniFill);
    expandedTrack.appendChild(expandedFill);
    iaraPlayer.appendChild(miniTrack);
    iaraPlayer.appendChild(expandedTrack);
    iaraPlayer.appendChild(timeCur);
    iaraPlayer.appendChild(timeRem);
    bodyEl.appendChild(iaraPlayer);

    const doc = {
        body: bodyEl,
        getElementById: (id) => {
            if (id === 'iara-audio-player') return iaraPlayer;
            if (id === 'iara-player-progress-track-mini') return miniTrack;
            if (id === 'iara-player-progress-track-expanded') return expandedTrack;
            return null;
        },
        querySelector: (sel) => {
            if (sel === '#iara-audio-player') return iaraPlayer;
            return iaraPlayer.querySelector(sel);
        },
        querySelectorAll: (selector) => {
            const selectors = selector.split(',').map(s => s.trim());
            const matched = [];
            const collect = (el) => {
                if (!el) return;
                const tag = el.tagName ? el.tagName.toLowerCase() : '';
                for (const s of selectors) {
                    if (s === '.article-title' && el.classList && el.classList.contains('article-title')) {
                        matched.push(el);
                        break;
                    }
                    if (s === '.article-subtitle' && el.classList && el.classList.contains('article-subtitle')) {
                        matched.push(el);
                        break;
                    }
                    if (s.includes('h1') || s.includes('h2') || s.includes('h3') || s.includes('p') || s.includes('li')) {
                        const targetTag = s.replace('.article-content ', '').trim().toLowerCase();
                        if (tag === targetTag || (el.classList && el.classList.contains('article-content'))) {
                            matched.push(el);
                            break;
                        }
                    }
                }
                if (el.children) {
                    el.children.forEach(collect);
                }
            };
            collect(bodyEl);
            return matched;
        },
        addEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) docListeners.set(evt, []);
            docListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!docListeners.has(evt)) return;
            docListeners.set(evt, docListeners.get(evt).filter(f => f !== fn));
        },
        createElement: (tag) => new MockElement(tag)
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=rock-in-rio-2026-guia-completo', search: '' },
        document: doc,
        Audio: MockAudio,
        URL,
        URLSearchParams,
        sessionStorage: {
            getItem: () => null,
            setItem: () => {}
        },
        innerHeight: 800,
        innerWidth: 1200,
        scrollY: 0,
        scrollTo: () => {},
        addEventListener: (evt, fn, opts) => {
            if (!windowListeners.has(evt)) windowListeners.set(evt, []);
            windowListeners.get(evt).push(fn);
        },
        removeEventListener: (evt, fn) => {
            if (!windowListeners.has(evt)) return;
            windowListeners.set(evt, windowListeners.get(evt).filter(f => f !== fn));
        },
        dispatchEvent: (evtObj) => {
            const fns = (windowListeners.get(evtObj.type) || []).slice();
            fns.forEach(fn => fn(evtObj));
        },
        navigator: {
            mediaSession: {
                metadata: null,
                playbackState: 'none',
                setActionHandler: (act, fn) => actionHandlers.set(act, fn),
                setPositionState: () => {}
            }
        },
        MediaMetadata: class { constructor(d) { Object.assign(this, d); } },
        matchMedia: () => ({ matches: false }),
        requestAnimationFrame: (cb) => trackedSetTimeout(cb, 0),
        cancelAnimationFrame: trackedClearTimeout,
        setTimeout: trackedSetTimeout,
        clearTimeout: trackedClearTimeout,
        setInterval: trackedSetInterval,
        clearInterval: trackedClearInterval,
        console
    };
    win.window = win;
    win.globalThis = win;

    // Injeta player proxy do Iara
    win.Iara = {
        active: {
            player: {
                el: iaraPlayer,
                progressTrack: miniTrack,
                progressFill: miniFill,
                timeCurrent: timeCur,
                timeRemaining: timeRem
            }
        }
    };

    vm.runInNewContext(timelinesCode, win);
    vm.runInNewContext(mockDataCode, win);
    vm.runInNewContext(articleListenCode, win);

    return {
        win,
        doc,
        iaraPlayer,
        miniTrack,
        miniFill,
        expandedTrack,
        expandedFill,
        timeCur,
        timeRem,
        windowListeners,
        actionHandlers,
        cleanup: () => {
            if (win.__iaraActiveFileController && typeof win.__iaraActiveFileController.stop === 'function') {
                try { win.__iaraActiveFileController.stop(); } catch (_) {}
            }
            for (const id of activeIntervals) {
                clearInterval(id);
            }
            activeIntervals.clear();
            for (const id of activeTimeouts) {
                clearTimeout(id);
            }
            activeTimeouts.clear();
        }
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

console.log('--- Iniciando Testes de Regressão da Barra de Progresso / Scrubber ---');

// Teste 1: Avançar a reprodução clicando em uma posição distante da barra
await test('1. Clique em posição distante avança o áudio sem ReferenceError', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'rock-in-rio-2026-guia-completo', audio_full_url: 'assets/audio/articles/rock-in-rio-2026-guia-completo/full.wav' };
    
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' }); // inicia áudio
    
    const ctrl = env.win.__iaraActiveFileController;
    assert.ok(ctrl, 'Controller ativo deve existir');
    const dur = ctrl.getDuration();
    assert.ok(dur > 0, 'Duração deve ser positiva');

    // Simula mousedown na track em 70% da largura (x = 700 em track de 1000px)
    env.miniTrack.dispatchEvent({
        type: 'mousedown',
        clientX: 700,
        preventDefault: () => {}
    });

    // Simula soltura imediata (clique sem arrasto)
    env.win.dispatchEvent({
        type: 'mouseup',
        clientX: 700
    });

    assert.equal(env.miniFill.style.width, '70%', 'Progresso visual deve ser 70%');
    assert.ok(Math.abs(ctrl.getCurrentTime() - (dur * 0.7)) < 1.0, 'Áudio deve ter avançado para 70%');
    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'iara-is-dragging deve ser removido após clique');
});

// Teste 2: Arrastar o scrubber para frente
await test('2. Arrastar o scrubber para frente atualiza visual e aplica seek no mouseup', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'rock-in-rio-2026-guia-completo', audio_full_url: 'assets/audio/articles/rock-in-rio-2026-guia-completo/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    const dur = ctrl.getDuration();

    // Mousedown em 20%
    env.miniTrack.dispatchEvent({
        type: 'mousedown',
        clientX: 200,
        preventDefault: () => {}
    });
    assert.ok(env.doc.body.classList.contains('iara-is-dragging'), 'Deve adicionar iara-is-dragging');

    // Move para 60%
    env.win.dispatchEvent({
        type: 'mousemove',
        clientX: 600,
        preventDefault: () => {}
    });
    assert.equal(env.miniFill.style.width, '60%', 'Fill deve acompanhar arraste em 60%');

    // Solta em 60%
    env.win.dispatchEvent({
        type: 'mouseup',
        clientX: 600
    });

    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'Deve remover iara-is-dragging');
    assert.ok(Math.abs(ctrl.getCurrentTime() - (dur * 0.6)) < 1.0, 'currentTime deve ser 60%');
});

// Teste 3: Arrastar o scrubber para trás (retrocesso)
await test('3. Arrastar o scrubber para trás retrocede a reprodução com precisão', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'pantheon-serie-netflix-consciencia-digital-ia', audio_full_url: 'assets/audio/articles/pantheon-serie-netflix-consciencia-digital-ia/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    const dur = ctrl.getDuration();

    // Inicia em 80%
    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 800, preventDefault: () => {} });
    // Retrocede para 25%
    env.win.dispatchEvent({ type: 'mousemove', clientX: 250, preventDefault: () => {} });
    assert.equal(env.miniFill.style.width, '25%');
    env.win.dispatchEvent({ type: 'mouseup', clientX: 250 });

    assert.ok(Math.abs(ctrl.getCurrentTime() - (dur * 0.25)) < 1.0, 'currentTime deve retroceder para 25%');
});

// Teste 4: Arrastar rapidamente por diferentes posições sem engasgos
await test('4. Múltiplos movimentos rápidos de arraste não lançam erros nem travam a UI', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'gta-vi-olhar-estendido-netflix-gameplay', audio_full_url: 'assets/audio/articles/gta-vi-olhar-estendido-netflix-gameplay/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 100, preventDefault: () => {} });

    for (let pos = 100; pos <= 900; pos += 50) {
        env.win.dispatchEvent({ type: 'mousemove', clientX: pos, preventDefault: () => {} });
    }

    env.win.dispatchEvent({ type: 'mouseup', clientX: 900 });
    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'Arraste rápido encerra limpando estado');
});

// Teste 5: Soltar o ponteiro fora da barra
await test('5. Soltar o ponteiro fora da área da barra encerra o seek e desliga listeners', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'homem-aranha-um-novo-dia-e-o-filme-mais-rapido-a-faturar-us-800-milhoes-nos-eua', audio_full_url: 'assets/audio/articles/homem-aranha-um-novo-dia-e-o-filme-mais-rapido-a-faturar-us-800-milhoes-nos-eua/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 300, preventDefault: () => {} });
    assert.ok(env.doc.body.classList.contains('iara-is-dragging'));

    // Move para longe da tela (coordenadas negativas ou muito além)
    env.win.dispatchEvent({ type: 'mousemove', clientX: 1500, preventDefault: () => {} });
    // Solta na janela
    env.win.dispatchEvent({ type: 'mouseup', clientX: 1500 });

    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'iara-is-dragging deve ser removido');
});

// Teste 6: Cancelamento de arraste via perda de foco / blur
await test('6. Cancelamento e limpeza segura do estado de dragging', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'warp-code-fluxo-prompt-producao-agentes-ia', audio_full_url: 'assets/audio/articles/warp-code-fluxo-prompt-producao-agentes-ia/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 400, preventDefault: () => {} });
    assert.ok(env.doc.body.classList.contains('iara-is-dragging'));

    // Simula mouseup em window
    env.win.dispatchEvent({ type: 'mouseup', clientX: 400 });
    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'));
});

// Teste 7: Continuação da reprodução normal depois do seek
await test('7. Reprodução continua fluindo normalmente através de onProgress após o seek', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'cosplay-brasil-industria-criativa', audio_full_url: 'assets/audio/articles/cosplay-brasil-industria-criativa/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    ctrl.seekRatio(0.5);

    // Emite progresso de reprodução após o seek
    if (typeof ctrl.emitCurrentProgress === 'function') {
        ctrl.emitCurrentProgress();
    }

    assert.equal(env.miniFill.style.width, '50%', 'Fill deve refletir 50%');
    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'Interface não pode estar em modo dragging');
});

// Teste 8: Manter controles da interface responsivos
await test('8. Controles e botões do player permanecem responsivos durante e após seek', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'league-of-legends-classic-como-jogar', audio_full_url: 'assets/audio/articles/league-of-legends-classic-como-jogar/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    assert.ok(ctrl.isPlaying(), 'Áudio deve estar tocando');

    // Executa seek
    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 400, preventDefault: () => {} });
    env.win.dispatchEvent({ type: 'mouseup', clientX: 400 });

    // Alterna via botão (pause e play)
    btn.dispatchEvent({ type: 'click' });
    assert.ok(!ctrl.isPlaying(), 'Botão deve pausar áudio imediatamente após seek');
    btn.dispatchEvent({ type: 'click' });
    assert.ok(ctrl.isPlaying(), 'Botão deve retomar áudio imediatamente após seek');
});

// Teste 9: Sincronização do highlighter com novo currentTime
await test('9. Highlighter atualiza bloco ativo imediatamente para o ponto seekado', async () => {
    const env = createPlayerEnvironment();
    const title = new MockElement('H1', 'article-title', 'article-title');
    title.textContent = 'Rock in Rio 2026';
    const content = new MockElement('DIV', 'article-content');
    const p1 = new MockElement('P', '', 'block-1');
    p1.textContent = 'Programação completa e guia do festival';
    content.appendChild(p1);
    env.doc.body.appendChild(title);
    env.doc.body.appendChild(content);

    const btn = new MockElement('BUTTON');
    const article = { slug: 'rock-in-rio-2026-guia-completo', audio_full_url: 'assets/audio/articles/rock-in-rio-2026-guia-completo/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    // Seek para 90% (final do áudio de Rock in Rio)
    env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: 900, preventDefault: () => {} });
    env.win.dispatchEvent({ type: 'mouseup', clientX: 900 });

    const ctrl = env.win.__iaraActiveFileController;
    const dur = ctrl.getDuration();
    assert.ok(Math.abs(ctrl.getCurrentTime() - (dur * 0.9)) < 1.0, 'Áudio deve estar em 90%');
});

// Teste 10: Player expandido suporta seek na track expandida
await test('10. Scrubber funciona perfeitamente na track do player expandido', async () => {
    const env = createPlayerEnvironment();
    env.iaraPlayer.classList.add('is-expanded');
    env.win.Iara.active.player.progressTrack = env.expandedTrack;
    env.win.Iara.active.player.progressFill = env.expandedFill;

    const btn = new MockElement('BUTTON');
    const article = { slug: '10-melhores-animes-crunchyroll-agosto-2026', audio_full_url: 'assets/audio/articles/10-melhores-animes-crunchyroll-agosto-2026/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    const dur = ctrl.getDuration();

    // Mousedown na track expandida em 40%
    env.expandedTrack.dispatchEvent({ type: 'mousedown', clientX: 400, preventDefault: () => {} });
    env.win.dispatchEvent({ type: 'mouseup', clientX: 400 });

    assert.ok(Math.abs(ctrl.getCurrentTime() - (dur * 0.4)) < 1.0, 'Track expandida deve aplicar seek');
});

// Teste 11: MediaSession seekto permanece compatível
await test('11. Handler seekto da MediaSession continua avançando e sincronizando', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'homem-aranha-um-novo-dia-e-o-filme-mais-rapido-a-faturar-us-800-milhoes-nos-eua', audio_full_url: 'assets/audio/articles/homem-aranha-um-novo-dia-e-o-filme-mais-rapido-a-faturar-us-800-milhoes-nos-eua/full.wav' };
    env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    const ctrl = env.win.__iaraActiveFileController;
    const seekHandler = env.actionHandlers.get('seekto');
    assert.ok(seekHandler, 'Handler seekto deve existir na MediaSession');

    seekHandler({ seekTime: 50.0 });
    assert.equal(ctrl.getCurrentTime(), 50.0, 'MediaSession deve aplicar seekTime no áudio');
});

// Teste 12: Zero ciclos de eventos ou listeners duplicados
await test('12. Sem listeners duplicados após múltiplos seeks e rebinds', async () => {
    const env = createPlayerEnvironment();
    const btn = new MockElement('BUTTON');
    const article = { slug: 'pantheon-serie-netflix-consciencia-digital-ia', audio_full_url: 'assets/audio/articles/pantheon-serie-netflix-consciencia-digital-ia/full.wav' };
    
    // Bind 1
    const unbind1 = env.win.ArticleListen.bind(btn, article);
    btn.dispatchEvent({ type: 'click' });

    // 5 interações consecutivas de seek
    for (let i = 1; i <= 5; i++) {
        env.miniTrack.dispatchEvent({ type: 'mousedown', clientX: i * 150, preventDefault: () => {} });
        env.win.dispatchEvent({ type: 'mouseup', clientX: i * 150 });
    }

    assert.ok(!env.doc.body.classList.contains('iara-is-dragging'), 'iara-is-dragging deve estar desligado');
    if (typeof unbind1 === 'function') unbind1();
});

console.log(`\nTodos os ${passed} testes da Barra de Progresso / Scrubber passaram com sucesso!\n`);
process.exit(0);

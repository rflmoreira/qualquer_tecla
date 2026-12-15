#!/usr/bin/env node

/**
 * Testes de regressão: Autoplay na Transição entre Artigos (Iara)
 * Valida a cadeia completa de transição e adoção de controlador sem interrupção de áudio:
 * 1. Fluxo completo de 10 passos (Artigo A -> ended -> ad break -> Artigo B -> swapAndPlay -> rebind com ?v=hash -> adoção mantida).
 * 2. Casos adicionais A a H:
 *    - Caso A: URL sem versionamento vs URL com ?v= (equivalência comprovada).
 *    - Caso B: URLs com parâmetros diferentes de v (diferenciação preservada).
 *    - Caso C: URLs com caminhos diferentes (rejeição de adoção indevida).
 *    - Caso D: URLs relativas vs absolutas (normalização robusta).
 *    - Caso E: Controlador realmente incompatível continua sendo encerrado por P-01.
 *    - Caso F: Avanço manual pelo botão Next.
 *    - Caso G: Avanço pelo comando nexttrack da MediaSession.
 *    - Caso H: Regressão de concorrência entre resumo Iara e áudio completo.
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
        this.className = className;
        this.hidden = false;
        this.disabled = false;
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
    querySelectorAll() { return []; }
    querySelector() { return null; }
    setAttribute(k, v) { this[k] = v; }
    removeAttribute(k) { delete this[k]; }
    addEventListener(evt, fn) {
        this['on' + evt] = fn;
    }
    click() {
        if (typeof this.onclick === 'function') this.onclick();
    }
}

class MockAudio {
    constructor(src) {
        MockAudio.instances = MockAudio.instances || [];
        MockAudio.instances.push(this);
        this.src = src || '';
        this.currentSrc = src || '';
        this.paused = true;
        this.currentTime = 0;
        this.duration = 8.44;
        this.readyState = 4;
        this.listeners = new Map();
        this.style = {};
        this.volume = 1;
        this.playbackRate = 1;
        this.parentNode = null;
        this.loop = false;
        this.playCount = 0;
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
        this.playCount++;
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
    MockAudio.instances = [];
    const actionHandlers = new Map();
    const positionStateCalls = [];
    const docListeners = new Map();

    const activeIntervals = new Set();
    const activeTimeouts = new Set();

    const trackedSetInterval = (fn, ms, ...args) => {
        const id = setInterval(fn, ms, ...args);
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
        activeTimeouts.add(id);
        return id;
    };
    const trackedClearTimeout = (id) => {
        activeTimeouts.delete(id);
        clearTimeout(id);
    };

    const bodyEl = new MockElement('BODY');
    const iaraRoot = new MockElement('DIV', 'iara-root');
    iaraRoot.id = 'iara-root';

    const playerEl = new MockElement('DIV', 'iara-player-widget');
    const collapseBtn = new MockElement('BUTTON', 'iara-collapse-btn');
    const playBtn = new MockElement('BUTTON', 'iara-play-btn');
    const nextBtn = new MockElement('BUTTON', 'iara-next-btn');
    const prevBtn = new MockElement('BUTTON', 'iara-prev-btn');

    playerEl.appendChild(collapseBtn);
    playerEl.appendChild(playBtn);
    playerEl.appendChild(nextBtn);
    playerEl.appendChild(prevBtn);
    iaraRoot.appendChild(playerEl);
    bodyEl.appendChild(iaraRoot);

    const doc = {
        body: bodyEl,
        visibilityState: 'visible',
        querySelectorAll: () => [],
        querySelector: (sel) => {
            if (sel === '#iara-root') return iaraRoot;
            return null;
        },
        getElementById: (id) => {
            if (id === 'iara-root') return iaraRoot;
            if (id === 'article-container') return new MockElement('DIV');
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
        location: {
            href: options.initialHref || 'http://localhost:8765/noticia.html?slug=artigo-a',
            search: '?slug=artigo-a'
        },
        history: {
            pushState: () => {},
            replaceState: () => {}
        },
        document: doc,
        Audio: MockAudio,
        URL,
        URLSearchParams,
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
        API: {
            getAllArticles: async () => [
                {
                    slug: 'artigo-a',
                    title: 'Artigo A',
                    audio_full_url: 'assets/audio/articles/artigo-a/full.wav',
                    audio_full_wav_sha256: 'hashAAAA1111'
                },
                {
                    slug: 'artigo-b',
                    title: 'Artigo B',
                    audio_full_url: 'assets/audio/articles/artigo-b/full.wav',
                    audio_full_wav_sha256: 'hashBBBB2222'
                },
                {
                    slug: 'artigo-c',
                    title: 'Artigo C',
                    audio_full_url: 'assets/audio/articles/artigo-c/full.wav',
                    audio_full_wav_sha256: 'hashCCCC3333'
                }
            ],
            getArticleBySlug: async (slug) => {
                if (slug === 'artigo-b') {
                    return {
                        slug: 'artigo-b',
                        title: 'Artigo B',
                        audio_full_url: 'assets/audio/articles/artigo-b/full.wav',
                        audio_full_wav_sha256: 'hashBBBB2222'
                    };
                }
                if (slug === 'artigo-c') {
                    return {
                        slug: 'artigo-c',
                        title: 'Artigo C',
                        audio_full_url: 'assets/audio/articles/artigo-c/full.wav',
                        audio_full_wav_sha256: 'hashCCCC3333'
                    };
                }
                return {
                    slug: 'artigo-a',
                    title: 'Artigo A',
                    audio_full_url: 'assets/audio/articles/artigo-a/full.wav',
                    audio_full_wav_sha256: 'hashAAAA1111'
                };
            }
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        matchMedia: () => ({ matches: false }),
        clearTimeout: trackedClearTimeout,
        setTimeout: trackedSetTimeout,
        clearInterval: trackedClearInterval,
        setInterval: trackedSetInterval,
        requestAnimationFrame: (fn) => trackedSetTimeout(fn, 0),
        cancelAnimationFrame: trackedClearTimeout,
        performance,
        console
    };
    win.window = win;
    win.globalThis = win;

    // Configuração do player Iara
    const mp = {
        el: playerEl,
        collapseBtn,
        playBtn,
        nextBtn,
        prevBtn
    };

    win.Iara = {
        active: {
            player: mp
        }
    };

    // Mock fiel do updateArticleContent (como em main.js)
    win.updateArticleContent = async (slug) => {
        const art = await win.API.getArticleBySlug(slug);
        const listenBtn = new MockElement('BUTTON', 'article-meta-action--listen');
        // Em main.js, a URL é resolvida com o hash de versão
        const versionedFullUrl = art.audio_full_url + '?v=' + (art.audio_full_wav_sha256 || '').slice(0, 12);
        return win.ArticleListen.bind(listenBtn, {
            ...art,
            audio_full_url: versionedFullUrl
        });
    };

    vm.runInNewContext(articleListenCode, win);

    const cleanup = () => {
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
    };

    return {
        win,
        doc,
        mp,
        mediaSession,
        actionHandlers,
        positionStateCalls,
        cleanup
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
        process.exitCode = 1;
        throw e;
    }
}

console.log('--- Iniciando testes de Autoplay na Transição entre Artigos ---');

// 1. FLUXO COMPLETO DE 10 PASSOS
await test('Fluxo Principal: Transição automática de 10 passos mantém áudio do Artigo B ativo após o rebind versionado', async () => {
    const env = createEnvironment();
    try {
        const ArticleListen = env.win.ArticleListen;

        // Passo 1: Artigo A é vinculado
        const btnA = new MockElement('BUTTON');
        ArticleListen.bind(btnA, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
        });

        // Passo 2: A reprodução de A é iniciada
        await btnA.onclick();
        const ctrlA = env.win.__iaraActiveFileController;
        assert.ok(ctrlA, 'Controlador A deve estar ativo');
        assert.equal(ctrlA.isPlaying(), true, 'Controlador A deve estar tocando');

        const audioElA = ctrlA.getMediaElement();
        assert.ok(audioElA, 'Elemento de áudio de A deve existir');
        const initialPlayCountA = audioElA.playCount;

        // Passo 3: O evento 'ended' é disparado em A
        audioElA.dispatchEvent('ended');

        // Aguarda o ciclo de onEnded / applyNavNeighbors resolver
        await new Promise(r => setTimeout(r, 60));

        // Passo 4: O fluxo de ad break é executado (adAudio criado)
        const adAudio = MockAudio.instances.find(a => a.src.includes('qt-ad-break.wav'));
        assert.ok(adAudio, 'adAudio institucional deve ter sido instanciado para o ad break');

        // Passo 5 e 6: O anúncio termina e dispara o avanço para o artigo B
        adAudio.dispatchEvent('ended');

        // Aguarda execução de finishAdBreak -> advanceToArticle -> swapAndPlay
        await new Promise(r => setTimeout(r, 60));

        // Passo 7 e 8: O DOM é atualizado e ArticleListen.bind() roda para B com a URL versionada
        // Aguarda o setTimeout(10) do doDomUpdate e o updateArticleContent resolver
        await new Promise(r => setTimeout(r, 120));

        // Passo 9: O controlador ativo é reconhecido e adotado
        const activeCtrl = env.win.__iaraActiveFileController;
        assert.ok(activeCtrl, 'Deve haver um controlador ativo no ambiente global');
        assert.equal(activeCtrl, ctrlA, 'O controlador deve ter sido adotado (mesma instância preservada)');

        // Passo 10: O áudio de B continua tocando
        assert.equal(activeCtrl.isPlaying(), true, 'Controlador deve permanecer com isPlaying() === true');
        const currentAudio = activeCtrl.getMediaElement();
        assert.ok(currentAudio, 'Elemento de áudio deve estar vivo');
        assert.equal(currentAudio.paused, false, 'Elemento de áudio NÃO pode estar pausado');
        assert.ok(currentAudio.src.includes('artigo-b/full.wav'), 'A URL de áudio ativa deve ser do artigo B');

        // Asserções obrigatórias adicionais:
        // Não houve chamadas a play() desnecessárias após o swap
        assert.ok(currentAudio.playCount >= 2, 'swapAndPlay deve ter acionado play() para a nova faixa');
        // Apenas 1 elemento de áudio de artigo ativo (além do adAudio)
        const articleAudios = MockAudio.instances.filter(a => !a.src.includes('qt-ad-break.wav'));
        assert.equal(articleAudios.length, 1, 'Não deve criar segundo elemento de áudio no rebind');
    } finally {
        env.cleanup();
    }
});

// CASO A — URL sem versionamento vs URL com ?v=
await test('Caso A: isSameAudioResource reconhece equivalência entre URL sem versão e URL com ?v=hash', async () => {
    const env = createEnvironment();
    try {
        const isSame = env.win.ArticleListen.isSameAudioResource;

        assert.equal(
            isSame('assets/audio/test/full.wav', 'assets/audio/test/full.wav?v=11c20c1c1993'),
            true,
            'URL sem versão e URL com ?v=hash devem ser equivalentes'
        );
        assert.equal(
            isSame('assets/audio/test/full.wav?v=aaaa1111', 'assets/audio/test/full.wav?v=bbbb2222'),
            true,
            'URLs com hashes de versão distintos continuam apontando para a mesma faixa canônica'
        );
    } finally {
        env.cleanup();
    }
});

// CASO B — URLs com parâmetros diferentes de v
await test('Caso B: isSameAudioResource preserva diferenciação em parâmetros de consulta que não sejam v', async () => {
    const env = createEnvironment();
    try {
        const isSame = env.win.ArticleListen.isSameAudioResource;

        assert.equal(
            isSame('assets/audio/test/full.wav?quality=high', 'assets/audio/test/full.wav?quality=low'),
            false,
            'URLs com parâmetros funcionais diferentes não podem ser consideradas a mesma faixa'
        );
        assert.equal(
            isSame('assets/audio/test/full.wav?format=mp3&v=123', 'assets/audio/test/full.wav?format=wav&v=123'),
            false,
            'URLs com formato diferente não são o mesmo recurso'
        );
        assert.equal(
            isSame('assets/audio/test/full.wav?channel=left&v=111', 'assets/audio/test/full.wav?channel=left&v=222'),
            true,
            'Parâmetros funcionais idênticos com hashes de versão diferentes continuam equivalentes'
        );
    } finally {
        env.cleanup();
    }
});

// CASO C — URLs com caminhos diferentes
await test('Caso C: isSameAudioResource rejeita URLs com caminhos ou arquivos distintos', async () => {
    const env = createEnvironment();
    try {
        const isSame = env.win.ArticleListen.isSameAudioResource;

        assert.equal(
            isSame('assets/audio/artigo-1/full.wav', 'assets/audio/artigo-2/full.wav'),
            false,
            'Caminhos diferentes não podem ser considerados equivalentes'
        );
        assert.equal(
            isSame('assets/audio/artigo-1/full.wav', 'assets/audio/artigo-1/summary.wav'),
            false,
            'Arquivos full e summary do mesmo artigo são recursos distintos'
        );
        assert.equal(
            isSame('', 'assets/audio/artigo-1/full.wav'),
            false,
            'URL vazia não pode ser considerada equivalente'
        );
        assert.equal(
            isSame('', ''),
            false,
            'Duas URLs vazias não são recursos equivalentes'
        );
    } finally {
        env.cleanup();
    }
});

// CASO D — URLs relativas versus absolutas
await test('Caso D: isSameAudioResource normaliza e compara corretamente URLs relativas e absolutas', async () => {
    const env = createEnvironment();
    try {
        const isSame = env.win.ArticleListen.isSameAudioResource;

        assert.equal(
            isSame('assets/audio/artigo-a/full.wav', 'http://localhost:8765/assets/audio/artigo-a/full.wav?v=hash123'),
            true,
            'URL relativa e absoluta correspondente no mesmo host devem ser equivalentes'
        );
        assert.equal(
            isSame('/assets/audio/artigo-a/full.wav', 'http://localhost:8765/assets/audio/artigo-a/full.wav'),
            true,
            'URL relativa com barra inicial e absoluta devem ser equivalentes'
        );
        assert.equal(
            isSame('http://outro-host.com/assets/audio/artigo-a/full.wav', 'http://localhost:8765/assets/audio/artigo-a/full.wav'),
            false,
            'Hosts diferentes nunca são o mesmo recurso'
        );
    } finally {
        env.cleanup();
    }
});

// CASO E — Controlador realmente incompatível continua sendo encerrado por P-01
await test('Caso E: Controlador de faixa verdadeiramente diferente continua sendo encerrado pelo rebind', async () => {
    const env = createEnvironment();
    try {
        const ArticleListen = env.win.ArticleListen;

        const btnA = new MockElement('BUTTON');
        ArticleListen.bind(btnA, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav'
        });
        await btnA.onclick();

        const ctrlA = env.win.__iaraActiveFileController;
        assert.ok(ctrlA && ctrlA.isPlaying());

        // Rebind para o Artigo C (áudio completamente diferente, sem transição swap ativa)
        const btnC = new MockElement('BUTTON');
        ArticleListen.bind(btnC, {
            slug: 'artigo-c',
            title: 'Artigo C',
            audio_full_url: 'assets/audio/articles/artigo-c/full.wav'
        });

        // O controlador anterior incompatível deve ter recebido stop()
        assert.equal(ctrlA.isPlaying(), false, 'Controlador incompatível A deve ser parado');
        const ctrlC = env.win.__iaraActiveFileController;
        assert.notEqual(ctrlC, ctrlA, 'Novo controlador C deve ser instanciado');
    } finally {
        env.cleanup();
    }
});

// CASO F — Regressão do avanço manual (botão Next)
await test('Caso F: Avanço manual pelo botão Next transiciona com sucesso e mantém o áudio da próxima matéria', async () => {
    const env = createEnvironment();
    try {
        const ArticleListen = env.win.ArticleListen;

        const btnA = new MockElement('BUTTON');
        ArticleListen.bind(btnA, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav'
        });
        await btnA.onclick();

        // Usuário clica no botão Next
        env.mp.nextBtn.onclick();

        // Ad break inicia
        await new Promise(r => setTimeout(r, 60));
        const adAudio = MockAudio.instances.find(a => a.src.includes('qt-ad-break.wav'));
        assert.ok(adAudio, 'adAudio deve iniciar no Next manual');

        // Anúncio termina
        adAudio.dispatchEvent('ended');

        // Aguarda swapAndPlay e rebind do Artigo B
        await new Promise(r => setTimeout(r, 180));

        const activeCtrl = env.win.__iaraActiveFileController;
        assert.ok(activeCtrl, 'Controlador ativo deve existir');
        assert.equal(activeCtrl.isPlaying(), true, 'Próxima faixa deve estar tocando após Next manual');
        assert.ok(activeCtrl.getMediaElement().src.includes('artigo-b/full.wav'));
    } finally {
        env.cleanup();
    }
});

// CASO G — Regressão da MediaSession (nexttrack)
await test('Caso G: Comando nexttrack da MediaSession avança para a próxima matéria e mantém reprodução', async () => {
    const env = createEnvironment();
    try {
        const ArticleListen = env.win.ArticleListen;

        const btnA = new MockElement('BUTTON');
        ArticleListen.bind(btnA, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav'
        });
        await btnA.onclick();

        const nexttrackHandler = env.actionHandlers.get('nexttrack');
        assert.ok(typeof nexttrackHandler === 'function', 'Handler nexttrack deve estar registrado');

        // Dispara comando nexttrack
        nexttrackHandler();

        await new Promise(r => setTimeout(r, 60));
        const adAudio = MockAudio.instances.find(a => a.src.includes('qt-ad-break.wav'));
        assert.ok(adAudio, 'adAudio deve tocar durante avanço por nexttrack');
        adAudio.dispatchEvent('ended');

        await new Promise(r => setTimeout(r, 180));

        const activeCtrl = env.win.__iaraActiveFileController;
        assert.ok(activeCtrl);
        assert.equal(activeCtrl.isPlaying(), true, 'Próxima matéria deve tocar após nexttrack');
        assert.ok(activeCtrl.getMediaElement().src.includes('artigo-b/full.wav'));
    } finally {
        env.cleanup();
    }
});

// CASO H — Regressão de concorrência (Resumo vs Áudio Completo)
await test('Caso H: Exclusividade P-01 é preservada entre resumo Iara e áudio completo', async () => {
    const env = createEnvironment();
    try {
        const ArticleListen = env.win.ArticleListen;

        // Inicia áudio do artigo
        const btnA = new MockElement('BUTTON');
        ArticleListen.bind(btnA, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav'
        });
        await btnA.onclick();

        const fullCtrl = env.win.__iaraActiveFileController;
        assert.equal(fullCtrl.isPlaying(), true);

        // Inicia resumo da Iara
        const summaryCtrl = ArticleListen.createSummaryAudioController(
            'assets/audio/articles/artigo-a/summary.wav',
            () => {}
        );
        await summaryCtrl.toggle();

        assert.equal(env.win.__iaraActiveFileController, summaryCtrl, 'Resumo deve ser o controlador ativo');
        assert.equal(summaryCtrl.isPlaying(), true, 'Resumo deve estar tocando');
        assert.equal(fullCtrl.isPlaying(), false, 'Áudio completo deve ter sido interrompido sem concorrência sonora');

        summaryCtrl.stop();
    } finally {
        env.cleanup();
    }
});

console.log(`\n========================================`);
console.log(`Todos os testes da suíte de autoplay chain passaram com sucesso! (${passed} testes)`);
console.log(`========================================\n`);

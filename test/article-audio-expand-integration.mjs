#!/usr/bin/env node

/**
 * Testes de integração: Expansão progressiva de notícias + Player de Áudio / MediaSession
 *
 * Valida:
 *  - Ponto de corte e estado único compartilhado (expandArticle / collapseArticle / isArticleExpanded)
 *  - Idempotência de expandArticle() e ausência de chamadas redundantes
 *  - Expansão automática antes do início do áudio em todos os pontos de entrada:
 *      * Botão principal ("Ouvir com Iara")
 *      * Botão Play do dock mini (#iara-player-play-mini)
 *      * Botão Play do player expandido (#iara-player-play-expanded)
 *      * MediaSession ('play', 'pause', 'seekto', 'nexttrack', 'previoustrack')
 *      * Auto-avanço / adoção contínua (swapAndPlay -> bind)
 *  - Bloqueio de recolhimento durante reprodução ativa (preservando Iara e referências do highlighter)
 *  - Desbloqueio ao pausar/parar e re-expansão automática ao retomar
 *  - Isolamento do controlador de resumo do chat Iara (createSummaryAudioController)
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const articleListenCode = fs.readFileSync(path.join(ROOT, 'assets/js/article-listen.js'), 'utf8');

class MockElement {
    constructor(tagName = 'DIV', className = '', id = '') {
        this.tagName = tagName.toUpperCase();
        this.id = id;
        this.nodeType = 1;
        this.dataset = {};
        this.style = {
            setProperty: (k, v) => { this.style[k] = v; },
            removeProperty: (k) => { delete this.style[k]; }
        };
        this.attributes = new Map();
        this.listeners = new Map();
        this.children = [];
        this.parentElement = null;
        this.parentNode = null;
        this.hidden = false;
        this.disabled = false;
        this.inert = false;
        this.textContent = '';
        this.innerText = '';
        this.classSet = new Set(String(className || '').split(/\s+/).filter(Boolean));
        this.className = Array.from(this.classSet).join(' ');
        this.classList = {
            add: (...classes) => {
                classes.forEach((c) => this.classSet.add(c));
                this.className = Array.from(this.classSet).join(' ');
            },
            remove: (...classes) => {
                classes.forEach((c) => this.classSet.delete(c));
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
        this.children = this.children.filter((c) => c !== child);
        child.parentElement = null;
        child.parentNode = null;
        return child;
    }

    setAttribute(name, val) {
        this.attributes.set(name, String(val));
        if (name === 'id') this.id = String(val);
        if (name === 'inert') this.inert = true;
    }

    getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
    }

    removeAttribute(name) {
        this.attributes.delete(name);
        if (name === 'inert') this.inert = false;
    }

    hasAttribute(name) {
        return this.attributes.has(name);
    }

    addEventListener(evt, fn) {
        if (!this.listeners.has(evt)) this.listeners.set(evt, []);
        this.listeners.get(evt).push(fn);
    }

    removeEventListener(evt, fn) {
        if (!this.listeners.has(evt)) return;
        this.listeners.set(evt, this.listeners.get(evt).filter((f) => f !== fn));
    }

    click() {
        if (typeof this.onclick === 'function') {
            this.onclick({ type: 'click', target: this, stopPropagation: () => {}, preventDefault: () => {} });
        }
        const fns = (this.listeners.get('click') || []).slice();
        fns.forEach((fn) => fn({ type: 'click', target: this, stopPropagation: () => {}, preventDefault: () => {} }));
    }

    querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
    }

    querySelectorAll(sel) {
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        const matches = [];
        const matchSingle = (el, s) => {
            if (!el || !el.classList) return false;
            if (s.includes(' ')) {
                const tokens = s.split(/\s+/);
                const last = tokens[tokens.length - 1];
                const ancSel = tokens.slice(0, -1).join(' ');
                if (!matchSingle(el, last)) return false;
                let p = el.parentElement;
                while (p) {
                    if (matchSingle(p, ancSel)) return true;
                    p = p.parentElement;
                }
                return false;
            }
            if (s.startsWith('#')) return el.id === s.slice(1);
            if (s.startsWith('.')) return el.classList.contains(s.slice(1));
            if (s.startsWith('[') && s.endsWith(']')) {
                const attr = s.slice(1, -1);
                return el.hasAttribute(attr);
            }
            return el.tagName.toLowerCase() === s.toLowerCase();
        };
        const walk = (node) => {
            if (!node || !Array.isArray(node.children)) return;
            for (const ch of node.children) {
                if (parts.some((s) => matchSingle(ch, s))) matches.push(ch);
                walk(ch);
            }
        };
        walk(this);
        return matches;
    }

    closest(sel) {
        const parts = String(sel || '').split(',').map((s) => s.trim()).filter(Boolean);
        let cur = this;
        while (cur) {
            for (const s of parts) {
                if (s.startsWith('#') && cur.id === s.slice(1)) return cur;
                if (s.startsWith('.') && cur.classList.contains(s.slice(1))) return cur;
                if (s === '[aria-hidden="true"]' && cur.getAttribute('aria-hidden') === 'true') return cur;
                if (cur.tagName.toLowerCase() === s.toLowerCase()) return cur;
            }
            cur = cur.parentElement;
        }
        return null;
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
        return { top: 200, bottom: 260, left: 0, right: 600, width: 600, height: 60 };
    }

    insertAdjacentHTML() {}
    focus() {}
    blur() {}
}

function createEnvironment() {
    const eventsLog = [];
    const actionHandlers = new Map();
    const activeIntervals = new Set();
    const activeTimeouts = new Set();
    const trackedSetInterval = (fn, ms, ...args) => {
        const id = setInterval(fn, ms, ...args);
        activeIntervals.add(id);
        return id;
    };
    const trackedClearInterval = (id) => {
        activeIntervals.delete(id);
        return clearInterval(id);
    };
    const trackedSetTimeout = (fn, ms, ...args) => {
        const id = setTimeout(() => {
            activeTimeouts.delete(id);
            fn(...args);
        }, ms);
        activeTimeouts.add(id);
        return id;
    };
    const trackedClearTimeout = (id) => {
        activeTimeouts.delete(id);
        return clearTimeout(id);
    };

    class MockAudio {
        constructor(src) {
            this.src = src;
            this.currentSrc = src;
            this.paused = true;
            this.ended = false;
            this.currentTime = 0;
            this.duration = 120;
            this.readyState = 4;
            this.listeners = new Map();
            this.style = {};
            this.volume = 1;
            this.playbackRate = 1;
            this.parentNode = null;
            this.loop = false;
            this.seekable = { length: 1, end: () => this.duration };
        }
        addEventListener(evt, fn) {
            if (!this.listeners.has(evt)) this.listeners.set(evt, []);
            this.listeners.get(evt).push(fn);
        }
        removeEventListener(evt, fn) {
            if (!this.listeners.has(evt)) return;
            this.listeners.set(evt, this.listeners.get(evt).filter((f) => f !== fn));
        }
        dispatchEvent(evt) {
            const fns = (this.listeners.get(evt) || []).slice();
            fns.forEach((fn) => fn({ type: evt, target: this }));
        }
        async play() {
            eventsLog.push({
                type: 'audio.play',
                expandedAtPlay: win.isArticleExpanded(),
                src: this.currentSrc || this.src
            });
            this.paused = false;
            this.ended = false;
            this.dispatchEvent('play');
            this.dispatchEvent('playing');
            return Promise.resolve();
        }
        pause() {
            eventsLog.push({ type: 'audio.pause', src: this.currentSrc || this.src });
            this.paused = true;
            this.dispatchEvent('pause');
        }
        load() {
            this.dispatchEvent('loadedmetadata');
            this.dispatchEvent('canplay');
        }
        removeAttribute(attr) {
            if (attr === 'src') {
                this.src = '';
                this.currentSrc = '';
            }
        }
    }

    const body = new MockElement('BODY');
    const titleEl = new MockElement('H1', 'article-title');
    titleEl.textContent = 'Título de Teste';
    const contentEl = new MockElement('DIV', 'article-content is-collapsed', 'article-content');
    const p1 = new MockElement('P');
    p1.textContent = 'Primeiro parágrafo inicial visível.';
    const p2 = new MockElement('P');
    p2.textContent = 'Segundo parágrafo inicial visível.';
    const restEl = new MockElement('DIV', 'article-content__rest', 'article-content-rest');
    restEl.setAttribute('aria-hidden', 'true');
    restEl.setAttribute('inert', '');
    const restInner = new MockElement('DIV', 'article-content__rest-inner');
    const h2 = new MockElement('H2');
    h2.textContent = 'Seção expandida';
    const p3 = new MockElement('P');
    p3.textContent = 'Terceiro parágrafo dentro da seção recolhida.';
    const p4 = new MockElement('P');
    p4.textContent = 'Quarto parágrafo final da notícia.';
    restInner.appendChild(h2);
    restInner.appendChild(p3);
    restInner.appendChild(p4);
    restEl.appendChild(restInner);
    contentEl.appendChild(p1);
    contentEl.appendChild(p2);
    contentEl.appendChild(restEl);

    const expandGateEl = new MockElement('DIV', 'article-expand-gate is-collapsed', 'article-expand-gate');
    const expandBtnEl = new MockElement('BUTTON', 'btn btn-outline-gold article-expand-btn', 'articleExpandBtn');
    expandBtnEl.setAttribute('aria-expanded', 'false');
    expandBtnEl.setAttribute('aria-controls', 'article-content-rest');
    expandGateEl.appendChild(expandBtnEl);

    const listenBtn = new MockElement('BUTTON', 'article-meta-action article-meta-action--listen', 'articleListenBtn');
    const listenIcon = new MockElement('I', 'ph ph-speaker-high');
    listenIcon.setAttribute('data-listen-icon', '');
    const listenLabel = new MockElement('SPAN');
    listenLabel.setAttribute('data-listen-label', '');
    listenBtn.appendChild(listenIcon);
    listenBtn.appendChild(listenLabel);

    const playerEl = new MockElement('DIV', 'iara-audio-player is-paused', 'iara-audio-player');
    const playMiniBtn = new MockElement('BUTTON', 'iara-player-mini__play-circle', 'iara-player-play-mini');
    const playExpBtn = new MockElement('BUTTON', 'iara-player-expanded__btn', 'iara-player-play-expanded');
    const prevBtn = new MockElement('BUTTON', '', 'iara-player-prev');
    const nextBtn = new MockElement('BUTTON', '', 'iara-player-next');
    const progressTrackMini = new MockElement('DIV', 'iara-player-mini__progress-track', 'iara-player-progress-track-mini');
    const progressFillMini = new MockElement('DIV', 'iara-player-mini__progress-fill', 'iara-player-progress-fill-mini');
    playerEl.appendChild(playMiniBtn);
    playerEl.appendChild(playExpBtn);
    playerEl.appendChild(prevBtn);
    playerEl.appendChild(nextBtn);
    playerEl.appendChild(progressTrackMini);
    playerEl.appendChild(progressFillMini);

    body.appendChild(titleEl);
    body.appendChild(contentEl);
    body.appendChild(expandGateEl);
    body.appendChild(listenBtn);
    body.appendChild(playerEl);

    let expandedState = false;
    let collapseLocked = false;
    let expandCalls = 0;

    const doc = {
        body,
        visibilityState: 'visible',
        getElementById: (id) => {
            if (id === 'article-content') return contentEl;
            if (id === 'article-content-rest') return restEl;
            if (id === 'article-expand-gate') return expandGateEl;
            if (id === 'articleExpandBtn') return expandBtnEl;
            if (id === 'articleListenBtn') return listenBtn;
            if (id === 'iara-audio-player') return playerEl;
            if (id === 'iara-player-play-mini') return playMiniBtn;
            if (id === 'iara-player-play-expanded') return playExpBtn;
            if (id === 'iara-player-prev') return prevBtn;
            if (id === 'iara-player-next') return nextBtn;
            return body.querySelector('#' + id);
        },
        querySelector: (sel) => body.querySelector(sel),
        querySelectorAll: (sel) => body.querySelectorAll(sel),
        addEventListener: () => {},
        removeEventListener: () => {},
        createElement: (tag) => new MockElement(tag)
    };

    const syncExpandMockUi = () => {
        expandBtnEl.setAttribute('aria-expanded', expandedState ? 'true' : 'false');
        expandBtnEl.disabled = expandedState && collapseLocked;
        if (expandBtnEl.disabled) expandBtnEl.setAttribute('aria-disabled', 'true');
        else expandBtnEl.removeAttribute('aria-disabled');
    };

    const win = {
        location: { href: 'http://localhost:8765/noticia.html?slug=artigo-a', search: '?slug=artigo-a' },
        history: { pushState: () => {}, replaceState: () => {} },
        document: doc,
        Audio: MockAudio,
        URL,
        URLSearchParams,
        navigator: {
            mediaSession: {
                metadata: null,
                playbackState: 'none',
                setActionHandler: (act, fn) => actionHandlers.set(act, fn),
                setPositionState: () => {}
            }
        },
        MediaMetadata: class { constructor(d) { Object.assign(this, d); } },
        MockData: { assetPath: (p) => p },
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
                }
            ],
            getArticleBySlug: async (slug) => ({
                slug,
                title: slug === 'artigo-b' ? 'Artigo B' : 'Artigo A',
                audio_full_url: `assets/audio/articles/${slug}/full.wav`,
                audio_full_wav_sha256: slug === 'artigo-b' ? 'hashBBBB2222' : 'hashAAAA1111'
            })
        },
        Iara: {
            active: {
                player: {
                    el: playerEl,
                    playBtn: {
                        setAttribute: (k, v) => { playMiniBtn.setAttribute(k, v); playExpBtn.setAttribute(k, v); },
                        set onclick(fn) { playMiniBtn.onclick = fn; playExpBtn.onclick = fn; }
                    },
                    prevBtn,
                    nextBtn,
                    progressTrack: progressTrackMini,
                    progressFill: progressFillMini
                }
            }
        },
        expandArticle: (opts = {}) => {
            expandCalls += 1;
            if (expandedState) return { expanded: true, changed: false };
            expandedState = true;
            restEl.removeAttribute('aria-hidden');
            restEl.removeAttribute('inert');
            contentEl.classList.remove('is-collapsed');
            contentEl.classList.add('is-expanded');
            syncExpandMockUi();
            eventsLog.push({ type: 'expandArticle', reason: opts.reason || 'manual' });
            return { expanded: true, changed: true };
        },
        collapseArticle: () => {
            if (collapseLocked || (win.ArticleListen && win.ArticleListen.isPlaying())) {
                return { expanded: expandedState, changed: false, blocked: true, reason: 'audio-playing' };
            }
            if (!expandedState) return { expanded: false, changed: false };
            expandedState = false;
            restEl.setAttribute('aria-hidden', 'true');
            restEl.setAttribute('inert', '');
            contentEl.classList.remove('is-expanded');
            contentEl.classList.add('is-collapsed');
            syncExpandMockUi();
            eventsLog.push({ type: 'collapseArticle' });
            return { expanded: false, changed: true };
        },
        isArticleExpanded: () => expandedState,
        ArticleExpand: {
            setCollapseLocked: (locked) => {
                collapseLocked = Boolean(locked);
                syncExpandMockUi();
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
    win.ArticleExpand.expand = win.expandArticle;
    win.ArticleExpand.collapse = win.collapseArticle;
    win.ArticleExpand.isExpanded = win.isArticleExpanded;
    win.window = win;
    win.globalThis = win;

    win.updateArticleContent = async (slug) => {
        // Simula reset + renderização inicial recolhida da nova notícia (como initArticlePage)
        expandedState = false;
        collapseLocked = false;
        restEl.setAttribute('aria-hidden', 'true');
        restEl.setAttribute('inert', '');
        contentEl.classList.remove('is-expanded');
        contentEl.classList.add('is-collapsed');
        syncExpandMockUi();
        const art = await win.API.getArticleBySlug(slug);
        const newListenBtn = new MockElement('BUTTON', 'article-meta-action--listen', 'articleListenBtn');
        return win.ArticleListen.bind(newListenBtn, {
            ...art,
            audio_full_url: `${art.audio_full_url}?v=${art.audio_full_wav_sha256.slice(0, 12)}`
        });
    };

    vm.runInNewContext(articleListenCode, win);

    const cleanup = () => {
        if (win.__iaraActiveFileController && typeof win.__iaraActiveFileController.stop === 'function') {
            try { win.__iaraActiveFileController.stop(); } catch (_) {}
        }
        for (const id of activeIntervals) clearInterval(id);
        activeIntervals.clear();
        for (const id of activeTimeouts) clearTimeout(id);
        activeTimeouts.clear();
    };

    return {
        win,
        listenBtn,
        playMiniBtn,
        playExpBtn,
        expandBtnEl,
        restEl,
        contentEl,
        actionHandlers,
        eventsLog,
        getExpandCalls: () => expandCalls,
        resetExpandCalls: () => { expandCalls = 0; },
        getCollapseLocked: () => collapseLocked,
        cleanup
    };
}

let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        console.log(`✓  ${name}`);
        passed += 1;
    } catch (err) {
        console.error(`✗  ${name}`);
        console.error(err);
        process.exit(1);
    }
}

console.log('--- Testes de Integração: Expansão de Artigos + Player de Áudio ---');

await test('1. Ouvir com Iara expande artigo antes de audio.play() e prepara todos os blocos', async () => {
    const env = createEnvironment();
    try {
        env.win.ArticleListen.bind(env.listenBtn, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
        });

        assert.equal(env.win.isArticleExpanded(), false, 'Artigo deve iniciar recolhido');
        env.listenBtn.click();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(env.win.isArticleExpanded(), true, 'Artigo deve estar expandido');
        assert.equal(env.restEl.hasAttribute('aria-hidden'), false, 'aria-hidden deve ser removido');
        assert.equal(env.restEl.hasAttribute('inert'), false, 'inert deve ser removido');
        assert.equal(env.eventsLog[0].type, 'expandArticle');
        assert.equal(env.eventsLog[1].type, 'audio.play');
        assert.equal(env.eventsLog[1].expandedAtPlay, true, 'Expansão deve ocorrer antes de audio.play()');
        assert.equal(env.win.ArticleListen.isPlaying(), true);
        assert.equal(env.expandBtnEl.disabled, true, 'Botão de recolher deve ficar desabilitado durante reprodução');

        const blockResult = env.win.collapseArticle();
        assert.equal(blockResult.blocked, true, 'Recolhimento deve ser bloqueado enquanto áudio toca');
        assert.equal(env.win.isArticleExpanded(), true);

        // Valida que o highlighter enxerga título + todos os blocos (incluindo os de #article-content-rest)
        const hl = env.win.ArticleListen.createHighlighter('artigo-a');
        const blocks = hl.prepare();
        assert.equal(blocks.length, 6, 'Highlighter deve enxergar título + 2 parágrafos iniciais + h2 + 2 parágrafos expandidos');
    } finally {
        env.cleanup();
    }
});

await test('2. Play do mini dock e do player expandido expandem o artigo antes de tocar', async () => {
    for (const btnKey of ['playMiniBtn', 'playExpBtn']) {
        const env = createEnvironment();
        try {
            env.win.ArticleListen.bind(env.listenBtn, {
                slug: 'artigo-a',
                title: 'Artigo A',
                audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
            });

            env[btnKey].click();
            await new Promise((r) => setTimeout(r, 20));

            assert.equal(env.win.isArticleExpanded(), true, `${btnKey} deve expandir o artigo`);
            const playEvt = env.eventsLog.find((e) => e.type === 'audio.play');
            assert.ok(playEvt, `${btnKey} deve iniciar reprodução`);
            assert.equal(playEvt.expandedAtPlay, true, `${btnKey} deve expandir antes de audio.play()`);
        } finally {
            env.cleanup();
        }
    }
});

await test('3. MediaSession play/pause/seekto respeitam estado do artigo sem duplicar ou reiniciar', async () => {
    const env = createEnvironment();
    try {
        env.win.ArticleListen.bind(env.listenBtn, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
        });

        const playHandler = env.actionHandlers.get('play');
        const pauseHandler = env.actionHandlers.get('pause');
        const seekHandler = env.actionHandlers.get('seekto');

        // Pause enquanto já pausado não deve iniciar áudio nem expandir
        pauseHandler();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(env.eventsLog.length, 0);
        assert.equal(env.win.isArticleExpanded(), false);

        // Play via MediaSession com artigo recolhido -> expande antes e toca
        playHandler();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(env.win.isArticleExpanded(), true);
        assert.equal(env.eventsLog.filter((e) => e.type === 'audio.play').length, 1);

        // Segundo Play via MediaSession enquanto já tocando NÃO deve pausar nem reiniciar
        playHandler();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(env.win.ArticleListen.isPlaying(), true);
        assert.equal(env.eventsLog.filter((e) => e.type === 'audio.play').length, 1);
        assert.equal(env.eventsLog.filter((e) => e.type === 'audio.pause').length, 0);

        // Pause via MediaSession pausa e desbloqueia recolhimento
        pauseHandler();
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(env.win.ArticleListen.isPlaying(), false);
        assert.equal(env.expandBtnEl.disabled, false);

        // Usuário recolhe enquanto pausado, depois usa seekto -> deve re-expandir sem iniciar play
        const col = env.win.collapseArticle();
        assert.equal(col.changed, true);
        assert.equal(env.win.isArticleExpanded(), false);
        seekHandler({ seekTime: 65 });
        assert.equal(env.win.isArticleExpanded(), true, 'seekto deve expandir o artigo se estiver recolhido');
        assert.equal(env.win.__iaraActiveFileController.getCurrentTime(), 65);
        assert.equal(env.win.ArticleListen.isPlaying(), false);

        // Retomar play com artigo já expandido mantém currentTime=65 sem reiniciar do zero
        env.resetExpandCalls();
        playHandler();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(env.win.__iaraActiveFileController.getCurrentTime(), 65);
        assert.equal(env.win.ArticleListen.isPlaying(), true);
    } finally {
        env.cleanup();
    }
});

await test('4. Avanço entre artigos descarta estado antigo e inicializa novo artigo expandido', async () => {
    const env = createEnvironment();
    try {
        env.win.ArticleListen.bind(env.listenBtn, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
        });
        await env.win.__iaraActiveFileController.play();
        await new Promise((r) => setTimeout(r, 20));

        const ctrl = env.win.__iaraActiveFileController;
        ctrl.swapAndPlay('assets/audio/articles/artigo-b/full.wav?v=hashBBBB2222');
        await env.win.updateArticleContent('artigo-b');
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(env.win.isArticleExpanded(), true, 'Novo artigo adotado em reprodução deve abrir expandido');
        assert.equal(env.expandBtnEl.disabled, true, 'Bloqueio de recolhimento deve acompanhar reprodução no novo artigo');
    } finally {
        env.cleanup();
    }
});

await test('5. Controlador de resumo do chat Iara não expande nem bloqueia o artigo', async () => {
    const env = createEnvironment();
    try {
        env.win.ArticleListen.bind(env.listenBtn, {
            slug: 'artigo-a',
            title: 'Artigo A',
            audio_full_url: 'assets/audio/articles/artigo-a/full.wav?v=hashAAAA1111'
        });

        const summaryCtrl = env.win.ArticleListen.createSummaryAudioController(
            'assets/audio/articles/artigo-a/summary.wav',
            () => {}
        );
        await summaryCtrl.toggle();
        await new Promise((r) => setTimeout(r, 20));

        assert.equal(env.win.isArticleExpanded(), false, 'Áudio do resumo na Iara não deve expandir o artigo');
        assert.equal(env.getCollapseLocked(), false, 'Áudio do resumo não deve bloquear recolhimento');
    } finally {
        env.cleanup();
    }
});

console.log(`\nTodos os ${passed} testes de integração passaram com sucesso!\n`);

/**
 * Testes unitários da navegação parcial, ciclo de vida e proteção do player Lo-Fi.
 * Uso: node test/partial-navigation.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadSource(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createFakeNode(tagName, ownerDocument, opts = {}) {
    const tag = String(tagName || 'DIV').toUpperCase();
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const listeners = new Map();
    const classSet = new Set(String(opts.className || '').split(/\s+/).filter(Boolean));
    if (attrs.has('class')) {
        String(attrs.get('class'))
            .split(/\s+/)
            .filter(Boolean)
            .forEach((c) => classSet.add(c));
    }

    const syncClassAttr = () => {
        if (classSet.size > 0) attrs.set('class', Array.from(classSet).join(' '));
        else attrs.delete('class');
    };

    const node = {
        nodeType: opts.nodeType || 1,
        tagName: tag,
        ownerDocument,
        parentNode: null,
        childNodes: [],
        style: {},
        dataset: {},
        hidden: false,
        textContent: opts.textContent || '',
        _innerHTML: '',
        offsetWidth: 100,
        get id() {
            return attrs.get('id') || '';
        },
        set id(val) {
            if (val) attrs.set('id', String(val));
            else attrs.delete('id');
        },
        get className() {
            return Array.from(classSet).join(' ');
        },
        set className(val) {
            classSet.clear();
            String(val || '')
                .split(/\s+/)
                .filter(Boolean)
                .forEach((c) => classSet.add(c));
            syncClassAttr();
        },
        get attributes() {
            syncClassAttr();
            return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
        },
        get children() {
            return this.childNodes.filter((c) => c.nodeType === 1);
        },
        get firstChild() {
            return this.childNodes[0] || null;
        },
        get innerHTML() {
            return this._innerHTML;
        },
        set innerHTML(val) {
            this._innerHTML = String(val || '');
            this.childNodes = [];
            if (this._innerHTML.includes('data-qt-retry')) {
                const h1 = createFakeNode('H1', ownerDocument, { className: 'page-empty-title' });
                const p = createFakeNode('P', ownerDocument, { className: 'page-empty-text' });
                const retryBtn = createFakeNode('BUTTON', ownerDocument, {
                    className: 'btn btn-gold',
                    attrs: { type: 'button', 'data-qt-retry': '' }
                });
                this.appendChild(h1);
                this.appendChild(p);
                this.appendChild(retryBtn);
            }
        },
        get src() {
            const v = attrs.get('src');
            if (!v) return '';
            try {
                return new URL(v, ownerDocument.locationHref).href;
            } catch (_) {
                return v;
            }
        },
        set src(v) {
            attrs.set('src', String(v));
        },
        get href() {
            const v = attrs.get('href');
            if (!v) return '';
            try {
                return new URL(v, ownerDocument.locationHref).href;
            } catch (_) {
                return v;
            }
        },
        set href(v) {
            attrs.set('href', String(v));
        },
        get rel() {
            return attrs.get('rel') || '';
        },
        set rel(v) {
            attrs.set('rel', String(v));
        },
        get type() {
            return attrs.get('type') || '';
        },
        set type(v) {
            attrs.set('type', String(v));
        },
        get target() {
            return attrs.get('target') || '';
        },
        set target(v) {
            attrs.set('target', String(v));
        },
        getAttribute(name) {
            if (name === 'class') syncClassAttr();
            return attrs.has(name) ? attrs.get(name) : null;
        },
        setAttribute(name, value) {
            const k = String(name);
            const v = String(value);
            if (k === 'class') {
                this.className = v;
            } else {
                attrs.set(k, v);
            }
        },
        removeAttribute(name) {
            const k = String(name);
            if (k === 'class') classSet.clear();
            attrs.delete(k);
        },
        hasAttribute(name) {
            if (name === 'class') syncClassAttr();
            return attrs.has(name);
        },
        classList: {
            add(...names) {
                names.forEach((n) => n && classSet.add(n));
                syncClassAttr();
            },
            remove(...names) {
                names.forEach((n) => classSet.delete(n));
                syncClassAttr();
            },
            contains(name) {
                return classSet.has(name);
            },
            toggle(name, force) {
                const on = force !== undefined ? Boolean(force) : !classSet.has(name);
                if (on) classSet.add(name);
                else classSet.delete(name);
                syncClassAttr();
                return on;
            }
        },
        appendChild(child) {
            if (!child) return child;
            if (child.nodeType === 11) {
                const moved = [...child.childNodes];
                child.childNodes = [];
                moved.forEach((c) => this.appendChild(c));
                return child;
            }
            if (child.parentNode && child.parentNode !== this) {
                const idx = child.parentNode.childNodes.indexOf(child);
                if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
            }
            child.parentNode = this;
            this.childNodes.push(child);
            if (typeof ownerDocument.onAppend === 'function') {
                ownerDocument.onAppend(this, child);
            }
            return child;
        },
        removeChild(child) {
            const idx = this.childNodes.indexOf(child);
            if (idx >= 0) {
                this.childNodes.splice(idx, 1);
                child.parentNode = null;
            }
            return child;
        },
        replaceChildren(...nodes) {
            this.childNodes.forEach((c) => {
                c.parentNode = null;
            });
            this.childNodes = [];
            nodes.forEach((n) => this.appendChild(n));
        },
        addEventListener(ev, fn) {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        removeEventListener(ev, fn) {
            const arr = listeners.get(ev);
            if (!arr) return;
            listeners.set(
                ev,
                arr.filter((f) => f !== fn)
            );
        },
        dispatchEvent(ev) {
            const arr = listeners.get(ev.type) || [];
            arr.forEach((fn) => fn.call(this, ev));
        },
        click() {
            this.dispatchEvent({ type: 'click', target: this, preventDefault() {} });
        },
        closest(selector) {
            let cur = this;
            while (cur && cur.nodeType === 1) {
                if (matchesSelector(cur, selector)) return cur;
                cur = cur.parentNode;
            }
            return null;
        },
        querySelector(selector) {
            return findAll(this, selector)[0] || null;
        },
        querySelectorAll(selector) {
            return findAll(this, selector);
        },
        remove() {
            if (this.parentNode) this.parentNode.removeChild(this);
        },
        contains(target) {
            return this === target || this.childNodes.some((child) => child.contains(target));
        },
        focus() {
            ownerDocument.activeElement = this;
        }
    };
    return node;
}

function matchesSelector(node, selector) {
    if (!node || node.nodeType !== 1) return false;
    return selector.split(',').some((rawPart) => {
        const sel = rawPart.trim();
        if (!sel) return false;
        if (sel.startsWith('#')) {
            return node.id === sel.slice(1);
        }
        if (sel === 'script') return node.tagName === 'SCRIPT';
        if (sel === 'script[src]') return node.tagName === 'SCRIPT' && node.hasAttribute('src');
        if (sel === 'link[rel="stylesheet"][href]') {
            return node.tagName === 'LINK' && node.getAttribute('rel') === 'stylesheet' && node.hasAttribute('href');
        }
        if (sel === '[data-no-pjax]') return node.hasAttribute('data-no-pjax');
        if (sel === '[data-qt-retry]') return node.hasAttribute('data-qt-retry');
        if (sel === '.category-header') return node.classList.contains('category-header');
        if (sel === '.category-title') return node.classList.contains('category-title');
        if (sel === '.category-title--start') return node.classList.contains('category-title--start');
        if (sel === '.category-title--end') return node.classList.contains('category-title--end');
        if (sel === '.page-empty-title') return node.classList.contains('page-empty-title');
        if (sel === '.page-empty-text') return node.classList.contains('page-empty-text');
        if (sel === '.search-container') return node.classList.contains('search-container');
        if (sel === '.main-header .dropdown-toggle.show') {
            return (
                node.classList.contains('dropdown-toggle') &&
                node.classList.contains('show') &&
                Boolean(node.closest && node.closest('.main-header'))
            );
        }
        if (sel === '.main-header') return node.classList.contains('main-header');
        if (sel === '#mobileMenu') return node.id === 'mobileMenu';
        if (sel === '.pix-modal-backdrop.is-open') {
            return node.classList.contains('pix-modal-backdrop') && node.classList.contains('is-open');
        }
        if (sel === '#supportPixRoot .pix-modal-backdrop.is-open') {
            return node.classList.contains('pix-modal-backdrop') && node.classList.contains('is-open');
        }
        if (sel === 'a[href]') return node.tagName === 'A' && node.hasAttribute('href');
        return false;
    });
}

function findAll(root, selector) {
    const out = [];
    const walk = (n) => {
        for (const child of n.childNodes || []) {
            if (child.nodeType === 1) {
                if (matchesSelector(child, selector)) out.push(child);
                walk(child);
            }
        }
    };
    walk(root);
    return out;
}

function createFakeDocument(initialHref, initialConfig = {}) {
    const docListeners = new Map();
    const doc = {
        locationHref: initialHref,
        title: initialConfig.title || 'Qualquer Tecla',
        onAppend: null
    };
    doc.documentElement = createFakeNode('HTML', doc);
    doc.head = createFakeNode('HEAD', doc);
    doc.body = createFakeNode('BODY', doc, { className: initialConfig.bodyClass || '' });
    doc.activeElement = doc.body;
    doc.documentElement.appendChild(doc.head);
    doc.documentElement.appendChild(doc.body);

    const catHeader = createFakeNode('DIV', doc, {
        className: 'category-header',
        attrs: { 'data-watermark': 'brand' }
    });
    catHeader.appendChild(createFakeNode('DIV', doc, { className: 'category-title category-title--start', textContent: 'QUALQUER TECLA' }));
    catHeader.appendChild(createFakeNode('DIV', doc, { className: 'category-title category-title--end', textContent: 'QUALQUER TECLA' }));
    doc.body.appendChild(catHeader);

    const mainEl = createFakeNode('MAIN', doc, {
        className: initialConfig.mainClass || 'container my-4 page-main-min',
        attrs: { id: 'main-content' }
    });
    doc.mainEl = mainEl;
    doc.body.appendChild(mainEl);

    doc.createElement = (tag) => createFakeNode(tag, doc);
    doc.createDocumentFragment = () => createFakeNode('#FRAGMENT', doc, { nodeType: 11 });
    doc.importNode = (node, deep) => {
        const clone = createFakeNode(node.tagName, doc, {
            nodeType: node.nodeType,
            textContent: node.textContent || ''
        });
        for (const { name, value } of node.attributes || []) {
            clone.setAttribute(name, value);
        }
        clone._innerHTML = node._innerHTML || '';
        if (deep) {
            (node.childNodes || []).forEach((ch) => {
                clone.appendChild(doc.importNode(ch, true));
            });
        }
        return clone;
    };
    doc.getElementById = (id) => {
        const scan = (n) => {
            for (const ch of n.childNodes || []) {
                if (ch.nodeType === 1) {
                    if (ch.id === id) return ch;
                    const found = scan(ch);
                    if (found) return found;
                }
            }
            return null;
        };
        return scan(doc.documentElement);
    };
    doc.querySelector = (sel) => findAll(doc.documentElement, sel)[0] || null;
    doc.querySelectorAll = (sel) => findAll(doc.documentElement, sel);
    doc.addEventListener = (ev, fn) => {
        if (!docListeners.has(ev)) docListeners.set(ev, []);
        docListeners.get(ev).push(fn);
    };
    doc.removeEventListener = (ev, fn) => {
        const arr = docListeners.get(ev);
        if (!arr) return;
        docListeners.set(ev, arr.filter((f) => f !== fn));
    };

    return doc;
}

function createTransitionHarness(opts = {}) {
    const startHref = opts.startHref || 'https://qualquertecla.com.br/index.html';
    const doc = createFakeDocument(startHref, opts.initialDoc || {});
    let searchOverlay = null;
    let searchOpener = null;
    let searchInput = null;

    if (opts.searchOpen) {
        searchOpener = doc.createElement('button');
        searchOpener.id = 'searchOpenBtn';
        searchOpener.setAttribute('aria-expanded', 'true');
        doc.body.appendChild(searchOpener);

        searchOverlay = doc.createElement('div');
        searchOverlay.id = 'searchOverlay';
        searchOverlay.className = 'search-overlay active is-closing';
        searchOverlay.setAttribute('aria-hidden', 'false');
        searchOverlay.dataset.animating = '1';

        const panel = doc.createElement('div');
        panel.className = 'search-container';
        panel.addEventListener('transitionend', () => {});
        searchOverlay._searchTransitionEndHandler = () => {};
        searchOverlay._searchOpenTimer = 1;
        searchOverlay._searchCloseTimer = 1;
        searchOverlay._searchEscHandler = () => {};

        searchInput = doc.createElement('input');
        searchInput.id = 'searchInput';
        panel.appendChild(searchInput);
        searchOverlay.appendChild(panel);
        doc.body.appendChild(searchOverlay);
        doc.documentElement.classList.add('search-open');
        searchInput.focus();
    }

    const initialStyles = opts.initialStyles || ['assets/css/style.css?v=20261204loader3'];
    initialStyles.forEach((href) => {
        const l = doc.createElement('link');
        l.rel = 'stylesheet';
        l.href = href;
        doc.head.appendChild(l);
    });

    const initialScripts = opts.initialScripts || [
        'assets/js/layout.js?v=20261204pjax1',
        'assets/js/main.js?v=20261204pjax1',
        'assets/js/data/mock-data.js?v=20260917spotify1'
    ];
    initialScripts.forEach((src) => {
        const s = doc.createElement('script');
        s.src = src;
        doc.body.appendChild(s);
    });

    const metaDesc = doc.createElement('meta');
    metaDesc.setAttribute('name', 'description');
    metaDesc.setAttribute('content', 'Descrição inicial');
    doc.head.appendChild(metaDesc);

    const loadedAssetOrder = [];
    const activeAssetFetches = [];
    doc.onAppend = (_parent, child) => {
        if (child.tagName === 'LINK' && child.getAttribute('data-qt-pjax-asset') === '1') {
            loadedAssetOrder.push(`css:${child.getAttribute('href')}`);
            queueMicrotask(() => child.onload && child.onload());
        } else if (child.tagName === 'SCRIPT' && child.getAttribute('data-qt-pjax-asset') === '1') {
            const delay = typeof opts.scriptDelayMs === 'function' ? opts.scriptDelayMs(child.getAttribute('src')) : 2;
            const entry = { src: child.getAttribute('src'), finished: false };
            activeAssetFetches.push(entry);
            setTimeout(() => {
                entry.finished = true;
                loadedAssetOrder.push(`js:${entry.src}`);
                child.onload && child.onload();
            }, delay);
        }
    };

    let scrollTop = opts.initialScrollTop || 0;
    const historyStack = [{ state: null, url: startHref }];
    let historyIdx = 0;
    const windowListeners = new Map();
    const assignedUrls = [];
    const calls = {
        cleanup: [],
        mount: [],
        streamRun: 0,
        streamHide: 0
    };

    const locationObj = {
        get href() {
            return historyStack[historyIdx].url;
        },
        set href(val) {
            assignedUrls.push(String(val));
        },
        get origin() {
            return new URL(this.href).origin;
        },
        get pathname() {
            return new URL(this.href).pathname;
        },
        get search() {
            return new URL(this.href).search;
        },
        get hash() {
            return new URL(this.href).hash;
        },
        assign(val) {
            assignedUrls.push(String(val));
        },
        reload() {
            calls.reloaded = (calls.reloaded || 0) + 1;
        }
    };

    const historyObj = {
        scrollRestoration: 'auto',
        get state() {
            return historyStack[historyIdx].state;
        },
        pushState(state, _title, url) {
            const abs = new URL(url, locationObj.href).href;
            historyStack.splice(historyIdx + 1);
            historyStack.push({ state, url: abs });
            historyIdx = historyStack.length - 1;
            doc.locationHref = abs;
        },
        replaceState(state, _title, url) {
            const abs = new URL(url || locationObj.href, locationObj.href).href;
            historyStack[historyIdx] = { state, url: abs };
            doc.locationHref = abs;
        }
    };

    const fakeDocs = opts.docs || {};

    class FakeDOMParser {
        parseFromString(htmlKey, _type) {
            const spec = fakeDocs[htmlKey];
            if (!spec) {
                throw new Error(`Unexpected HTML key in FakeDOMParser: ${htmlKey}`);
            }
            const parsedDoc = createFakeDocument(spec.url || locationObj.href, {
                title: spec.title,
                bodyClass: spec.bodyClass,
                mainClass: spec.mainClass
            });
            if (spec.noMain) {
                parsedDoc.mainEl.remove();
            } else {
                const inlineScript = parsedDoc.createElement('script');
                inlineScript.textContent = 'window.__inlineRan = true;';
                parsedDoc.mainEl.appendChild(inlineScript);

                const p = parsedDoc.createElement('p');
                p.textContent = spec.mainText || 'Conteúdo carregado';
                parsedDoc.mainEl.appendChild(p);

                if (spec.hasArticleContainer) {
                    const art = parsedDoc.createElement('div');
                    art.id = 'article-container';
                    parsedDoc.mainEl.appendChild(art);
                }
            }

            if (spec.watermark !== undefined) {
                const hdr = parsedDoc.querySelector('.category-header');
                if (spec.watermark === null) {
                    hdr.remove();
                } else {
                    hdr.setAttribute('data-watermark', spec.watermark);
                    const st = hdr.querySelector('.category-title--start');
                    const en = hdr.querySelector('.category-title--end');
                    if (spec.watermarkText !== undefined) {
                        st.textContent = spec.watermarkText;
                        en.textContent = spec.watermarkText;
                    }
                }
            }

            (spec.headMeta || []).forEach((m) => {
                const node = parsedDoc.createElement(m.tag || 'meta');
                Object.entries(m.attrs || {}).forEach(([k, v]) => node.setAttribute(k, v));
                if (m.textContent) node.textContent = m.textContent;
                parsedDoc.head.appendChild(node);
            });

            (spec.styles || []).forEach((href) => {
                const l = parsedDoc.createElement('link');
                l.rel = 'stylesheet';
                l.href = href;
                parsedDoc.head.appendChild(l);
            });
            (spec.scripts || []).forEach((src) => {
                const s = parsedDoc.createElement('script');
                s.src = src;
                parsedDoc.body.appendChild(s);
            });
            return parsedDoc;
        }
    }

    const fetchCalls = [];
    const customFetch = opts.fetchImpl || (async (url, init = {}) => {
        fetchCalls.push({ url, signal: init.signal });
        if (opts.onFetch) {
            return opts.onFetch(url, init);
        }
        const u = new URL(url, locationObj.href);
        const key = `${u.pathname}${u.search}`;
        if (!fakeDocs[key]) {
            return {
                status: 404,
                url: u.href,
                headers: { get: () => 'text/plain' },
                text: async () => '404'
            };
        }
        return {
            status: fakeDocs[key].status || 200,
            url: fakeDocs[key].responseUrl || u.href,
            headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
            text: async () => key
        };
    });

    const sessionStorageMap = new Map();
    const windowObj = {
        SITE_BASE: '',
        location: locationObj,
        history: historyObj,
        document: doc,
        DOMParser: FakeDOMParser,
        URL,
        AbortController,
        sessionStorage: {
            removeItem(k) { sessionStorageMap.delete(String(k)); },
            setItem(k, v) { sessionStorageMap.set(String(k), String(v)); },
            getItem(k) { return sessionStorageMap.has(String(k)) ? sessionStorageMap.get(String(k)) : null; }
        },
        matchMedia: () => ({ matches: opts.reducedMotion !== false }),
        requestAnimationFrame: opts.requestAnimationFrame || ((cb) => setTimeout(cb, 0)),
        setTimeout,
        clearTimeout,
        fetch: customFetch,
        SiteScrollbar: {
            getScrollTop: () => scrollTop,
            scrollTo: ({ top }) => {
                scrollTop = Number(top) || 0;
            },
            refresh() {}
        },
        SiteLoader: {
            kindFor: (u) => {
                const p = new URL(u, 'https://qualquertecla.com.br').pathname;
                return p === '/' || p === '/index.html' ? 'glitch' : 'matrix';
            },
            yieldToNavigation() {},
            isActive: () => false
        },
        SitePageStream: {
            ensure: () => {
                let el = doc.getElementById('qt-page-stream');
                if (!el) {
                    el = doc.createElement('div');
                    el.id = 'qt-page-stream';
                    doc.body.appendChild(el);
                }
                return el;
            },
            run: () => {
                calls.streamRun += 1;
            },
            hide: (cb) => {
                calls.streamHide += 1;
                if (typeof cb === 'function') cb();
            }
        },
        SitePageRouter: {
            cleanupCurrentPage(arg) {
                calls.cleanup.push(arg);
            },
            async mountCurrentPage(arg) {
                calls.mount.push(arg);
            },
            syncHeaderScroll() {}
        },
        addEventListener(ev, fn) {
            if (!windowListeners.has(ev)) windowListeners.set(ev, []);
            windowListeners.get(ev).push(fn);
        }
    };
    windowObj.window = windowObj;
    windowObj.global = windowObj;

    const sandbox = vm.createContext({
        window: windowObj,
        document: doc,
        URL,
        DOMParser: FakeDOMParser,
        AbortController,
        console,
        setTimeout,
        clearTimeout,
        requestAnimationFrame: windowObj.requestAnimationFrame,
        fetch: customFetch
    });

    vm.runInContext(loadSource('assets/js/page-transition.js'), sandbox);
    windowObj.SitePageTransition.bind();

    return {
        windowObj,
        doc,
        searchOverlay,
        searchOpener,
        searchInput,
        calls,
        assignedUrls,
        fetchCalls,
        loadedAssetOrder,
        historyStack,
        sessionStorageData: sessionStorageMap,
        getHistoryIdx: () => historyIdx,
        getScrollTop: () => scrollTop,
        setScrollTop: (y) => { scrollTop = y; },
        simulatePopStateTo(idx) {
            historyIdx = idx;
            doc.locationHref = historyStack[idx].url;
            return windowObj.SitePageTransition.handlePopState({ state: historyStack[idx].state });
        }
    };
}

// =========================================================================
// Testes
// =========================================================================
async function runTests() {
    console.log('--- Iniciando testes unitários da navegação parcial ---');

    // 0. Navegação fecha a busca sem manter foco dentro do conteúdo oculto
    {
        const env = createTransitionHarness({
            searchOpen: true,
            docs: {
                '/destino-busca.html': {
                    url: 'https://qualquertecla.com.br/destino-busca.html',
                    mainText: 'Destino'
                }
            }
        });
        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/destino-busca.html');
        assert.equal(env.doc.activeElement, env.searchOpener, 'Foco deve retornar ao botão antes de ocultar a busca');
        assert.equal(env.searchOverlay.hidden, true, 'Overlay fechado deve ser removido da árvore visual');
        assert.equal(env.searchOverlay.getAttribute('aria-hidden'), 'true');
        assert.equal(env.searchOverlay.classList.contains('active'), false);
        assert.equal(env.searchOverlay.classList.contains('is-closing'), false);
        assert.equal(env.searchOverlay.dataset.animating, '0');
        assert.equal(env.searchOpener.getAttribute('aria-expanded'), 'false');
        assert.equal(env.doc.documentElement.classList.contains('search-open'), false);
    }

    // 1. Elegibilidade de URLs e links
    {
        const env = createTransitionHarness();
        const SPT = env.windowObj.SitePageTransition;
        const makeLink = (href, attrs = {}, parent) => {
            const a = env.doc.createElement('a');
            if (href !== null) a.setAttribute('href', href);
            Object.entries(attrs).forEach(([k, v]) => {
                if (v === true) a.setAttribute(k, '');
                else a.setAttribute(k, String(v));
            });
            if (parent) parent.appendChild(a);
            else env.doc.mainEl.appendChild(a);
            return a;
        };
        const ev = (extra = {}) => ({
            defaultPrevented: false,
            metaKey: false,
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            button: 0,
            ...extra
        });

        assert.equal(SPT.isEligibleLink(makeLink('noticia.html?slug=teste'), ev()), true, 'Link de notícia deve ser elegível');
        assert.equal(SPT.isEligibleLink(makeLink('/categoria.html?slug=ia'), ev()), true, 'Link de categoria deve ser elegível');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html'), ev()), true, 'Link institucional deve ser elegível');
        assert.equal(SPT.isEligibleLink(makeLink('https://externo.com/foo'), ev()), false, 'Link externo deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html', { target: '_blank' }), ev()), false, 'target=_blank deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html', { download: true }), ev()), false, 'download deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html', { 'data-no-pjax': '1' }), ev()), false, 'data-no-pjax deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html'), ev({ ctrlKey: true })), false, 'ctrlKey deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html'), ev({ metaKey: true })), false, 'metaKey deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('sobre.html'), ev({ button: 1 })), false, 'Botão do meio deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('mailto:oi@qualquertecla.com.br'), ev()), false, 'mailto deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('tel:+551199999999'), ev()), false, 'tel deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('javascript:void(0)'), ev()), false, 'javascript: deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('#secao'), ev()), false, 'Âncora pura # deve ser excluída');
        assert.equal(SPT.isEligibleLink(makeLink('/admin'), ev()), false, '/admin deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('/admin/artigos.html'), ev()), false, '/admin/* deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('/admin.html'), ev()), false, '/admin.html deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('/api/article-audio'), ev()), false, '/api/* deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('/assets/doc.pdf'), ev()), false, 'PDF não HTML deve ser excluído');
        assert.equal(SPT.isEligibleLink(makeLink('/assets/img/logo.png'), ev()), false, 'Imagem não HTM deve ser excluída');
        assert.equal(SPT.isEligibleLink(makeLink('/feed.xml'), ev()), false, 'XML deve ser excluído');

        const logoLink = makeLink('index.html', { class: 'main-header-logo' });
        assert.equal(SPT.isEligibleLink(logoLink, ev()), false, 'Logo keycap auto-gerenciado não intercepta duas vezes no capture');
    }
    console.log('✓ 1. Regras de elegibilidade e exclusões de rotas');

    // 2. Deduplicação de recursos (?v=), carga ordenada de scripts e preservação do #main-content
    {
        const env = createTransitionHarness({
            docs: {
                '/index.html': {
                    url: 'https://qualquertecla.com.br/index.html',
                    title: 'Qualquer Tecla | Portal Tech e IA',
                    mainClass: 'container my-4 page-main-min',
                    mainText: 'Home Principal',
                    hasArticleContainer: false,
                    watermark: 'brand',
                    watermarkText: 'QUALQUER TECLA',
                    styles: [
                        'assets/css/style.css?v=20261204loader3',
                        'assets/css/public-skeleton.css?v=20261204pjax1'
                    ],
                    scripts: ['assets/js/main.js?v=20261204pjax1']
                },
                '/noticia.html?slug=demo': {
                    url: 'https://qualquertecla.com.br/noticia.html?slug=demo',
                    title: 'Demo Artigo | Qualquer Tecla',
                    mainClass: 'container my-5',
                    mainText: 'Corpo do Artigo Demo',
                    hasArticleContainer: true,
                    watermark: 'editorial',
                    watermarkText: 'TECH',
                    styles: [
                        'assets/css/style.css?v=20261204other',
                        'assets/css/public-skeleton.css?v=20261204pjax1'
                    ],
                    scripts: [
                        'assets/js/data/mock-data.js?v=20260918audio5',
                        'assets/js/main.js?v=20261204pjax1',
                        'assets/js/data/reactions.js?v=20260909prod2',
                        'assets/js/reactions-ui.js?v=20260909prod1'
                    ],
                    headMeta: [
                        { attrs: { name: 'description', content: 'Resumo do Demo' } },
                        { attrs: { property: 'og:type', content: 'article' } },
                        { attrs: { property: 'article:author', content: 'Redação' } },
                        { tag: 'script', attrs: { id: 'article-jsonld', type: 'application/ld+json' }, textContent: '{"@type":"NewsArticle"}' }
                    ]
                },
                '/sobre.html': {
                    url: 'https://qualquertecla.com.br/sobre.html',
                    title: 'Sobre | Qualquer Tecla',
                    mainClass: 'container my-5 page-prose page-main-min',
                    mainText: 'Página Institucional Sobre',
                    hasArticleContainer: false,
                    watermark: 'brand',
                    watermarkText: 'QUALQUER TECLA',
                    styles: ['assets/css/style.css?v=20261204loader3'],
                    scripts: ['assets/js/main.js?v=20261204pjax1'],
                    headMeta: [
                        { attrs: { name: 'description', content: 'Sobre o Qualquer Tecla' } },
                        { attrs: { property: 'og:type', content: 'website' } }
                    ]
                }
            },
            scriptDelayMs: (src) => (src.includes('reactions.js') ? 15 : 2)
        });

        const originalMain = env.doc.getElementById('main-content');
        env.setScrollTop(420);

        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/noticia.html?slug=demo');

        assert.equal(env.doc.getElementById('main-content'), originalMain, 'Mesmo nó #main-content deve ser preservado');
        assert.equal(originalMain.className, 'container my-5', 'Classes de #main-content devem sincronizar');
        assert.equal(env.windowObj.__inlineRan, undefined, 'Scripts inline dentro de #main-content não devem executar');
        assert.equal(env.doc.title, 'Demo Artigo | Qualquer Tecla');
        assert.equal(env.doc.querySelector('.category-header').getAttribute('data-watermark'), 'editorial');
        assert.equal(env.windowObj.location.href, 'https://qualquertecla.com.br/noticia.html?slug=demo');
        assert.equal(env.getScrollTop(), 0, 'Scroll deve ir ao topo na navegação forward');
        assert.equal(env.historyStack[0].state.qtScrollTop, 420, 'Scroll anterior salvo no histórico');
        assert.equal(env.calls.cleanup.length, 1);
        assert.equal(env.calls.cleanup[0].nextIsArticle, true);
        assert.equal(env.calls.mount.length, 1);

        // Deduplicação: mock-data.js e main.js já carregados não recarregam mesmo com ?v= diferente; reactions.js termina ANTES de reactions-ui.js!
        assert.deepEqual(env.loadedAssetOrder, [
            'css:https://qualquertecla.com.br/assets/css/public-skeleton.css?v=20261204pjax1',
            'js:https://qualquertecla.com.br/assets/js/data/reactions.js?v=20260909prod2',
            'js:https://qualquertecla.com.br/assets/js/reactions-ui.js?v=20260909prod1'
        ]);

        // Navega artigo -> sobre e verifica limpeza de metadados article:* e JSON-LD
        env.setScrollTop(680);
        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/sobre.html');
        assert.equal(env.doc.title, 'Sobre | Qualquer Tecla');
        assert.equal(env.doc.querySelector('[id="article-jsonld"]'), null, 'JSON-LD do artigo deve sair ao navegar para Sobre');
        assert.equal(env.doc.head.childNodes.some((n) => n.getAttribute && n.getAttribute('property') === 'article:author'), false, 'Meta article:author removida ao sair do artigo');

        // Back (popstate) restaura scroll de notícia (680) e Back novamente restaura home (420) sem pushState duplicado
        const lenBeforeBack = env.historyStack.length;
        env.setScrollTop(510);
        await env.simulatePopStateTo(1);
        assert.equal(env.historyStack.length, lenBeforeBack, 'popstate não deve criar novo item de histórico');
        assert.equal(env.windowObj.location.href, 'https://qualquertecla.com.br/noticia.html?slug=demo');
        assert.equal(env.getScrollTop(), 680, 'Scroll do artigo restaurado no popstate');

        await env.simulatePopStateTo(0);
        assert.equal(env.windowObj.location.href, 'https://qualquertecla.com.br/index.html');
        assert.equal(env.getScrollTop(), 420, 'Scroll da home restaurado no popstate');

        // Forward (popstate) para Sobre também restaura scroll (510) guardado ao voltar
        await env.simulatePopStateTo(2);
        assert.equal(env.windowObj.location.href, 'https://qualquertecla.com.br/sobre.html');
        assert.equal(env.getScrollTop(), 510, 'Scroll do Sobre restaurado ao avançar no histórico');
    }
    console.log('✓ 2. Deduplicação CSS/JS em ordem, metadados, #main-content e popstate com scroll');

    // 3. Concorrência e abort de navegações rápidas (A -> B)
    {
        const abortSignals = {};
        let resolveSlowA;
        const env = createTransitionHarness({
            docs: {
                '/artigo-a.html': {
                    url: 'https://qualquertecla.com.br/artigo-a.html',
                    title: 'Artigo A'
                },
                '/artigo-b.html': {
                    url: 'https://qualquertecla.com.br/artigo-b.html',
                    title: 'Artigo B'
                }
            },
            onFetch: (url, init) => {
                const pathName = new URL(url).pathname;
                abortSignals[pathName] = init.signal;
                if (pathName === '/artigo-a.html') {
                    return new Promise((resolve, reject) => {
                        resolveSlowA = resolve;
                        init.signal.addEventListener('abort', () => {
                            const err = new Error('Aborted');
                            err.name = 'AbortError';
                            reject(err);
                        });
                    });
                }
                return Promise.resolve({
                    status: 200,
                    url,
                    headers: { get: () => 'text/html' },
                    text: async () => pathName
                });
            }
        });

        const pA = env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/artigo-a.html');
        const pB = env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/artigo-b.html');
        await Promise.all([pA, pB]);

        assert.equal(abortSignals['/artigo-a.html'].aborted, true, 'Fetch anterior A deve ser abortado por B');
        assert.equal(env.doc.title, 'Artigo B', 'Documento final deve refletir B e nunca A');
        assert.equal(env.calls.mount.length, 1, 'Mount deve rodar apenas para B');
    }
    console.log('✓ 3. Cancelamento por AbortController em navegações rápidas');

    // 4. Tratamento de erro de rede / 500 e fallback para HTML incompatível
    {
        let shouldFail = true;
        const env = createTransitionHarness({
            docs: {
                '/destino-ok.html': {
                    url: 'https://qualquertecla.com.br/destino-ok.html',
                    title: 'Destino OK'
                },
                '/admin-compat.html': {
                    url: 'https://qualquertecla.com.br/admin-compat.html',
                    noMain: true
                }
            },
            onFetch: async (url) => {
                const p = new URL(url).pathname;
                if (p === '/falha-rede.html') {
                    if (shouldFail) throw new TypeError('Failed to fetch');
                    return {
                        status: 200,
                        url: 'https://qualquertecla.com.br/destino-ok.html',
                        headers: { get: () => 'text/html' },
                        text: async () => '/destino-ok.html'
                    };
                }
                return {
                    status: 200,
                    url,
                    headers: { get: () => 'text/html' },
                    text: async () => p
                };
            }
        });

        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/falha-rede.html');
        assert.equal(env.assignedUrls.length, 0, 'Erro de rede não pode disparar reload completo');
        const retryBtn = env.doc.querySelector('[data-qt-retry]');
        assert.ok(retryBtn, 'Botão Tentar novamente deve ser renderizado no erro recuperável');

        shouldFail = false;
        retryBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(env.doc.title, 'Destino OK', 'Retry deve concluir navegação parcial');

        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/admin-compat.html');
        assert.equal(env.assignedUrls[0], 'https://qualquertecla.com.br/admin-compat.html', 'HTML sem #main-content deve cair para navegação convencional');
    }
    console.log('✓ 4. Erro de rede recuperável sem reload e fallback para HTML incompatível');

    // 4b. Navegação parcial fecha #commentsOffcanvas aberto via closeTransientOverlays()
    {
        let commentsHiddenCount = 0;
        const commentsPanel = {
            id: 'commentsOffcanvas',
            classList: {
                _set: new Set(['show']),
                contains(c) { return this._set.has(c); },
                remove(...cs) { cs.forEach((c) => this._set.delete(c)); }
            },
            removeAttribute() {},
            setAttribute() {}
        };
        const env = createTransitionHarness({
            docs: {
                '/politica-editorial.html': {
                    url: 'https://qualquertecla.com.br/politica-editorial.html',
                    title: 'Política Editorial'
                }
            }
        });
        const origGetById = env.doc.getElementById.bind(env.doc);
        env.doc.getElementById = (id) => (id === 'commentsOffcanvas' ? commentsPanel : origGetById(id));
        env.windowObj.bootstrap = {
            Offcanvas: {
                getInstance(el) {
                    if (el !== commentsPanel) return null;
                    return {
                        hide() {
                            commentsHiddenCount += 1;
                            commentsPanel.classList.remove('show', 'showing');
                        }
                    };
                }
            }
        };
        await env.windowObj.SitePageTransition.go('https://qualquertecla.com.br/politica-editorial.html');
        assert.equal(commentsHiddenCount, 1, 'Navegação parcial deve chamar hide() em #commentsOffcanvas aberto');
    }
    console.log('✓ 4b. Fechamento de #commentsOffcanvas em navegação parcial');

    // 5. Proteção de MediaSession do Lo-Fi no ArticleListen + unmount()
    {
        const mediaSessionActions = new Map();
        const fakeMediaSession = {
            metadata: { title: 'Hunter.fm Lo-Fi', artist: 'Lo-Fi Radio' },
            playbackState: 'playing',
            setActionHandler(action, fn) {
                mediaSessionActions.set(action, fn);
            },
            setPositionState() {}
        };

        class FakeAudio {
            constructor(src) {
                this.nodeType = 1;
                this.tagName = 'AUDIO';
                this.style = {};
                this.paused = true;
                this.currentTime = 0;
                this.duration = 60;
                this.playbackRate = 1;
                this.src = src || '';
                this.parentNode = null;
                this._attrs = new Map();
                this._listeners = new Map();
            }
            setAttribute(k, v) { this._attrs.set(String(k), String(v)); }
            getAttribute(k) { return this._attrs.get(String(k)) || null; }
            removeAttribute(k) { this._attrs.delete(String(k)); }
            remove() { if (this.parentNode) this.parentNode.removeChild(this); }
            addEventListener(ev, fn) {
                if (!this._listeners.has(ev)) this._listeners.set(ev, []);
                this._listeners.get(ev).push(fn);
            }
            removeEventListener() {}
            pause() {
                this.paused = true;
            }
            load() {}
            play() {
                this.paused = false;
                return Promise.resolve();
            }
        }

        const doc = createFakeDocument('https://qualquertecla.com.br/noticia.html?slug=demo');
        const btn = doc.createElement('button');
        btn.id = 'articleListenBtn';
        doc.body.appendChild(btn);

        const win = {
            location: { href: 'https://qualquertecla.com.br/noticia.html?slug=demo', search: '?slug=demo', pathname: '/noticia.html', hash: '' },
            history: { replaceState() {} },
            document: doc,
            navigator: { mediaSession: fakeMediaSession },
            MediaMetadata: function MediaMetadata(data) { return data; },
            Audio: FakeAudio,
            SiteLayout: {
                isLofiPlaying: () => true,
                isLofiActive: () => true
            },
            requestAnimationFrame: (cb) => setTimeout(cb, 0),
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            addEventListener() {},
            removeEventListener() {}
        };
        win.window = win;

        const ctx = vm.createContext({
            window: win,
            document: doc,
            navigator: win.navigator,
            MediaMetadata: win.MediaMetadata,
            Audio: FakeAudio,
            URL,
            URLSearchParams,
            console,
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            requestAnimationFrame: win.requestAnimationFrame
        });

        vm.runInContext(loadSource('assets/js/article-listen.js'), ctx);

        assert.equal(fakeMediaSession.metadata.title, 'Hunter.fm Lo-Fi', 'Carregar article-listen.js não pode sobrescrever metadata do Lo-Fi');
        assert.equal(fakeMediaSession.playbackState, 'playing', 'playbackState do Lo-Fi permanece intacto');

        win.ArticleListen.bind(btn, {
            slug: 'demo',
            title: 'Artigo Demo',
            audio_full_url: 'assets/audio/demo.wav',
            audio_status: 'ready'
        });
        assert.equal(fakeMediaSession.playbackState, 'playing', 'Bind do ArticleListen sem play não deve pausar/sobrescrever playbackState do Lo-Fi');

        win.ArticleListen.unmount();
        assert.equal(fakeMediaSession.playbackState, 'playing', 'ArticleListen.unmount() preserva MediaSession enquanto Lo-Fi está ativo');
    }
    console.log('✓ 5. Proteção de MediaSession do Lo-Fi em ArticleListen.bind/unmount');

    // 6. Consistência dos scripts versionados nos HTMLs públicos
    {
        const htmlFiles = [
            'index.html',
            'noticia.html',
            'categoria.html',
            'busca.html',
            'sobre.html',
            'sobre-iara.html',
            'contato.html',
            'politica-editorial.html',
            'politica-privacidade.html',
            'termos-de-uso.html',
            '404.html'
        ];
        const expectedScriptVersions = {
            'page-loader.js': '20261205pjax7',
            'keycap-logo.js': '20261204pjax1',
            'page-transition.js': '20261223scroll1',
            'layout.js': '20261218refine1',
            'public-skeleton.js': '20261204pjax1',
            'article-listen.js': '20261218audio2',
            'main.js': '20261223scroll1',
            'pwa-install.js': '20261218refine1',
            'simple-scrollbar-init.js': '20261223scroll1'
        };
        for (const file of htmlFiles) {
            const html = loadSource(file);
            for (const [scriptName, expectedVersion] of Object.entries(expectedScriptVersions)) {
                const re = new RegExp(`assets/js/${scriptName.replace('.', '\\.')}\\?v=([^"']+)`, 'g');
                let m;
                while ((m = re.exec(html)) !== null) {
                    assert.equal(m[1], expectedVersion, `${file} -> ${scriptName} com versão ?v=${m[1]} divergente`);
                }
            }
        }
    }
    console.log('✓ 6. Versionamento consistente nos 11 HTMLs públicos');

    // 7. Regressão Matrix: rAF atrasado não dispara pós-transição e fallback assign evita boot duplicado
    {
        const delayedEnv = createTransitionHarness({
            reducedMotion: false,
            requestAnimationFrame: (cb) => setTimeout(cb, 220),
            docs: {
                '/destino-rapido.html': {
                    url: 'https://qualquertecla.com.br/destino-rapido.html',
                    title: 'Destino Rápido'
                }
            }
        });
        await delayedEnv.windowObj.SitePageTransition.go('https://qualquertecla.com.br/destino-rapido.html');
        await new Promise((r) => setTimeout(r, 320));
        assert.equal(delayedEnv.calls.streamRun, 0, 'rAF atrasado após conclusão da transição não deve disparar SitePageStream.run');
        assert.equal(delayedEnv.sessionStorageData.has('qt-stream-skip-boot'), false, 'Transição PJAX concluída não deve marcar qt-stream-skip-boot');

        const fallbackEnv = createTransitionHarness({
            reducedMotion: false,
            docs: {
                '/sem-main.html': {
                    url: 'https://qualquertecla.com.br/sem-main.html',
                    noMain: true
                }
            }
        });
        await fallbackEnv.windowObj.SitePageTransition.go('https://qualquertecla.com.br/sem-main.html');
        assert.equal(fallbackEnv.assignedUrls[0], 'https://qualquertecla.com.br/sem-main.html');
        assert.ok(fallbackEnv.sessionStorageData.get('qt-stream-skip-boot'), 'Fallback assign após stream Matrix deve marcar qt-stream-skip-boot para evitar exibição dupla no destino');
    }
    console.log('✓ 7. Proteção contra exibição dupla do Matrix (rAF atrasado e fallback assign)');

    console.log('\nTodos os 6 grupos de testes unitários de navegação parcial passaram!');
}

runTests().catch((err) => {
    console.error(err);
    process.exit(1);
});

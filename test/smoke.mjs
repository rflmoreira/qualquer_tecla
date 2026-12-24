/**
 * Smoke + gates de produção (sem browser).
 * Uso: node test/smoke.mjs
 * Gerenciamento autônomo do servidor: inicia serve.mjs se necessário e encerra de forma segura.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { listPublishedSlugs, getPublishedArticleMeta } from '../scripts/seo/articles-meta.mjs';
import { loadMockData } from '../scripts/seo/load-mock-data.mjs';
import { requireAdminAuth } from '../scripts/admin-auth.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = (process.env.SMOKE_BASE || 'http://127.0.0.1:8765').replace(/\/+$/, '');

let spawnedServer = null;

async function ensureServerRunning() {
    try {
        const res = await fetch(`${BASE}/robots.txt`, { signal: AbortSignal.timeout(1000) });
        if (res.status === 200) return;
    } catch (_) {}

    const serverScript = path.join(ROOT, 'scripts/serve.mjs');
    spawnedServer = spawn(process.execPath, [serverScript], {
        stdio: 'pipe',
        env: { ...process.env, PORT: '8765' }
    });

    const start = Date.now();
    while (Date.now() - start < 10000) {
        await new Promise((r) => setTimeout(r, 200));
        try {
            const res = await fetch(`${BASE}/robots.txt`, { signal: AbortSignal.timeout(1000) });
            if (res.status === 200) return;
        } catch (_) {}
    }
    throw new Error('Servidor local não iniciou a tempo para o smoke test');
}

function shutdownSpawnedServer() {
    if (spawnedServer && !spawnedServer.killed) {
        try {
            spawnedServer.kill('SIGTERM');
        } catch (_) {}
    }
}

process.on('SIGINT', () => { shutdownSpawnedServer(); process.exit(1); });
process.on('SIGTERM', () => { shutdownSpawnedServer(); process.exit(1); });
process.on('exit', () => { shutdownSpawnedServer(); });

async function fetchStatus(pathname, headers = {}) {
    const res = await fetch(`${BASE}${pathname}`, { headers, redirect: 'manual' });
    const body = await res.text();
    return { status: res.status, body, headers: res.headers };
}

/*
 * O gate de /admin bloqueado saiu daqui junto com os redirects 404: o painel
 * está servido em produção até Supabase Auth ser configurado. Reintroduzir a
 * asserção de rota quando os 404 force voltarem ao netlify.toml.
 */
function assertNetlifySecurityHeaders() {
    const toml = fs.readFileSync(path.join(ROOT, 'netlify.toml'), 'utf8');
    assert.match(toml, /Content-Security-Policy\s*=/);
    assert.match(
        toml,
        /font-src[^;"]*https:\/\/cdn\.jsdelivr\.net/,
        'CSP font-src deve liberar o CDN da fonte de icones'
    );
    assert.match(toml, /Strict-Transport-Security/);
    const assetsCache = toml.match(
        /\[\[headers\]\]\s*for = "\/assets\/\*"\s*\[headers\.values\]\s*Cache-Control\s*=\s*"([^"]+)"/
    );
    assert.equal(assetsCache?.[1], 'public, max-age=0, must-revalidate');
    assert.match(
        toml,
        /for = "\/assets\/css\/\*"\s*\[headers\.values\]\s*Cache-Control\s*=\s*"no-store, max-age=0, must-revalidate"/,
        'CSS deve ser buscado novamente para evitar estilos persistidos'
    );
    assert.match(
        toml,
        /for = "\/\*\.html"\s*\[headers\.values\]\s*Cache-Control\s*=\s*"no-store, max-age=0, must-revalidate"/,
        'HTML deve sair do cache para atualizar referencias de assets'
    );
    assert.match(
        toml,
        /for = "\/sw\.js"\s*\[headers\.values\]\s*Cache-Control\s*=\s*"no-store, max-age=0, must-revalidate"/,
        'Service worker deve sempre buscar sua versao atual'
    );
    assert.match(toml, /\[functions\."categoria-seo"\]/);
    assert.match(
        toml,
        /media-src[^;"]*'self'/,
        'CSP media-src deve permitir o vídeo da orbe do resumo por IA'
    );
}

function assertSitemapCoversPublished() {
    const sitemap = fs.readFileSync(path.join(ROOT, 'sitemap.xml'), 'utf8');
    for (const slug of listPublishedSlugs()) {
        assert.match(
            sitemap,
            new RegExp(`noticia\\.html\\?slug=${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
            `sitemap deve incluir artigo ${slug}`
        );
    }
    assert.match(sitemap, /categoria\.html\?slug=tech/);
    assert.match(sitemap, /sobre-iara\.html/);
    assert.doesNotMatch(sitemap, /sobre-mary-ai\.html/);
    assert.ok(fs.existsSync(path.join(ROOT, 'manifest.webmanifest')), 'manifest.webmanifest deve existir');
}

async function assertSeoSourceOfTruth() {
    const MD = loadMockData();
    const mockSlugs = MD.publishedArticles()
        .map((a) => a.slug)
        .sort();
    const seoSlugs = listPublishedSlugs().sort();
    assert.deepEqual(seoSlugs, mockSlugs, 'SEO slugs devem espelhar MockData published');

    for (const slug of mockSlugs) {
        const meta = getPublishedArticleMeta(slug);
        const article = MD.publishedArticles().find((a) => a.slug === slug);
        assert.ok(meta, `meta SEO ausente para ${slug}`);
        assert.equal(meta.title, article.title);
        assert.ok(meta.canonical.includes(slug));
    }
}

async function assertAuthGates() {
    const prevAllow = process.env.QT_ALLOW_LOCAL_ADMIN_API;
    const prevCtx = process.env.CONTEXT;
    const prevNetlify = process.env.NETLIFY;

    try {
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '0';
        process.env.CONTEXT = 'production';
        process.env.NETLIFY = 'true';
        const denied = await requireAdminAuth({ headers: {} });
        assert.equal(denied.ok, false);
        assert.equal(denied.status, 401);

        const badToken = await requireAdminAuth({
            headers: { authorization: 'Bearer invalid-token' }
        });
        assert.equal(badToken.ok, false);
        assert.equal(badToken.status, 401);

        delete process.env.CONTEXT;
        delete process.env.NETLIFY;
        process.env.QT_ALLOW_LOCAL_ADMIN_API = '1';
        const local = await requireAdminAuth({ headers: {} });
        assert.equal(local.ok, true);
    } finally {
        if (prevAllow == null) delete process.env.QT_ALLOW_LOCAL_ADMIN_API;
        else process.env.QT_ALLOW_LOCAL_ADMIN_API = prevAllow;
        if (prevCtx == null) delete process.env.CONTEXT;
        else process.env.CONTEXT = prevCtx;
        if (prevNetlify == null) delete process.env.NETLIFY;
        else process.env.NETLIFY = prevNetlify;
    }
}

async function assertHttpSmoke() {
    const publicRoutes = [
        '/',
        '/index.html',
        '/busca.html',
        '/categoria.html?slug=tech',
        '/contato.html',
        '/sobre.html',
        '/sobre-iara.html',
        '/robots.txt',
        '/sitemap.xml',
        '/favicon.ico'
    ];

    for (const route of publicRoutes) {
        const { status } = await fetchStatus(route);
        assert.equal(status, 200, `${route} deveria ser 200`);
    }

    const article = await fetchStatus(
        '/noticia.html?slug=rock-in-rio-2026-guia-completo'
    );
    assert.equal(article.status, 200);
    assert.match(article.body, /Rock in Rio/);
    assert.match(article.body, /application\/ld\+json/);
    assert.match(article.body, /assets\/js\/iara\.js/);
    assert.doesNotMatch(article.body, /assets\/js\/mary\.js/);

    const iaraScript = await fetchStatus('/assets/js/iara.js');
    assert.equal(iaraScript.status, 200, '/assets/js/iara.js deveria ser 200');
    const vmWin = {
        matchMedia: () => ({ matches: false }),
        document: { body: { appendChild: () => {}, classList: { contains: () => false } }, addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null },
        addEventListener: () => {},
        removeEventListener: () => {},
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: () => {},
        console
    };
    vmWin.window = vmWin;
    vm.runInNewContext(iaraScript.body, vmWin);
    assert.ok(vmWin.Iara && typeof vmWin.Iara.mount === 'function', 'window.Iara deve existir');
    assert.equal(vmWin.Mary, undefined, 'window.Mary não deve existir');

    const loaderScript = await fetchStatus('/assets/js/page-loader.js');
    assert.equal(loaderScript.status, 200, '/assets/js/page-loader.js deveria ser 200');
    const makeMockNode = (tag) => {
        const classes = new Set();
        const attrs = {};
        const children = [];
        const node = {
            nodeType: 1,
            tagName: String(tag || 'DIV').toUpperCase(),
            id: '',
            children,
            get childNodes() {
                return children;
            },
            parentNode: null,
            classList: {
                add: (...c) => c.forEach((x) => classes.add(x)),
                remove: (...c) => c.forEach((x) => classes.delete(x)),
                contains: (x) => classes.has(x),
                toggle: (x, force) => {
                    const on = force === undefined ? !classes.has(x) : !!force;
                    if (on) classes.add(x);
                    else classes.delete(x);
                    return on;
                }
            },
            setAttribute: (k, v) => {
                attrs[k] = String(v);
                if (k === 'id') node.id = String(v);
            },
            getAttribute: (k) => (k in attrs ? attrs[k] : null),
            removeAttribute: (k) => {
                delete attrs[k];
            },
            addEventListener: () => {},
            removeEventListener: () => {},
            insertBefore: (child, ref) => {
                child.parentNode = node;
                if (!ref) {
                    children.push(child);
                } else {
                    const idx = children.indexOf(ref);
                    if (idx >= 0) children.splice(idx, 0, child);
                    else children.push(child);
                }
                return child;
            },
            appendChild: (child) => {
                child.parentNode = node;
                children.push(child);
                return child;
            },
            removeChild: (child) => {
                const idx = children.indexOf(child);
                if (idx >= 0) children.splice(idx, 1);
                child.parentNode = null;
                return child;
            },
            get firstChild() {
                return children[0] || null;
            },
            getContext: () => null
        };
        return node;
    };
    const findById = (root, id) => {
        if (!root) return null;
        if (root.id === id) return root;
        for (const ch of root.children || []) {
            const hit = findById(ch, id);
            if (hit) return hit;
        }
        return null;
    };
    const makeLoaderWin = (pathname) => {
        const body = makeMockNode('body');
        const head = makeMockNode('head');
        const root = makeMockNode('html');
        const win = {
            innerWidth: 1280,
            innerHeight: 720,
            devicePixelRatio: 1,
            URL,
            location: {
                pathname,
                href: `http://localhost${pathname}`,
                origin: 'http://localhost',
                search: '',
                hash: ''
            },
            matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
            document: {
                documentElement: root,
                head,
                body,
                readyState: 'loading',
                visibilityState: 'visible',
                createElement: (tag) => makeMockNode(tag),
                createElementNS: (_ns, tag) => makeMockNode(tag),
                getElementById: (id) => findById(body, id) || findById(head, id),
                addEventListener: () => {},
                removeEventListener: () => {}
            },
            addEventListener: () => {},
            removeEventListener: () => {},
            setTimeout,
            clearTimeout,
            requestAnimationFrame: () => 1,
            cancelAnimationFrame: () => {},
            performance: { now: () => Date.now() },
            console
        };
        win.window = win;
        return { win, body };
    };

    const home = makeLoaderWin('/');
    vm.runInNewContext(loaderScript.body, home.win);
    assert.ok(home.win.SiteLoader && typeof home.win.SiteLoader.show === 'function', 'window.SiteLoader deve existir');
    assert.ok(home.win.SiteLoader.isActive(), 'SiteLoader deve iniciar ativo no boot');
    const t1 = home.win.SiteLoader.show();
    const t2 = home.win.SiteLoader.show();
    home.win.SiteLoader.done(t1);
    assert.ok(home.win.SiteLoader.isActive(), 'done(t1) concorrente não pode encerrar enquanto t2 estiver ativo');
    home.win.SiteLoader.done(t2);
    assert.ok(home.body.children.some((n) => n.id === 'qt-page-loader'), 'Overlay #qt-page-loader deve ser montado no body');
    home.win.SiteLoader.destroy();
    assert.equal(home.win.SiteLoader.isActive(), false, 'destroy() deve encerrar o loader');

    const inner = makeLoaderWin('/noticia.html');
    vm.runInNewContext(loaderScript.body, inner.win);
    assert.ok(inner.win.SiteLoader.isActive(), 'Boot Matrix deve iniciar ativo fora da home');
    assert.ok(inner.body.children.some((n) => n.id === 'qt-page-stream'), 'Boot fora da home deve montar o overlay Matrix');
    assert.equal(inner.body.children.some((n) => n.id === 'qt-page-loader'), false, 'Loader SVG/WebGL não deve montar fora da home');
    const bootStream = inner.body.children.find((n) => n.id === 'qt-page-stream');
    assert.ok(bootStream.classList.contains('is-on'), 'Matrix de boot deve estar visível durante a inicialização');
    assert.equal(bootStream.classList.contains('is-looping'), false, 'Matrix deve manter o tempo original (passada única, sem loop)');
    assert.equal(home.win.SiteLoader.kindFor('/noticia.html'), 'matrix', 'kindFor deve classificar páginas internas como Matrix');
    assert.equal(home.win.SiteLoader.kindFor('/index.html'), 'glitch', 'kindFor deve classificar a home como glitch');
    inner.win.SiteLoader.yieldToNavigation();
    assert.equal(inner.win.SiteLoader.isActive(), false, 'yieldToNavigation deve encerrar o ciclo de boot');
    assert.ok(inner.body.children.some((n) => n.id === 'qt-page-stream'), 'yieldToNavigation no modo Matrix deve preservar o overlay para a transição de saída');
    inner.win.SiteLoader.destroy();

    // Regressão: fallback assign() marca qt-stream-skip-boot e boot subsequente não exibe Matrix 2x
    {
        const skipped = makeLoaderWin('/noticia.html');
        const store = new Map([['qt-stream-skip-boot', String(Date.now())]]);
        skipped.win.sessionStorage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => store.set(k, String(v)),
            removeItem: (k) => store.delete(k)
        };
        vm.runInNewContext(loaderScript.body, skipped.win);
        assert.equal(skipped.win.SiteLoader.isActive(), false, 'Boot Matrix deve ser pulado quando qt-stream-skip-boot está ativo');
        assert.equal(skipped.body.children.some((n) => n.id === 'qt-page-stream'), false, 'Skip boot não deve montar #qt-page-stream');
        const holdTok = skipped.win.SiteLoader.hold('qt-public-init');
        assert.equal(skipped.win.SiteLoader.isActive(), false, 'hold(qt-public-init) não deve reabrir Matrix quando boot foi pulado');
        skipped.win.SiteLoader.done(holdTok);
        const explicitTok = skipped.win.SiteLoader.show();
        assert.ok(skipped.win.SiteLoader.isActive(), 'show() explícito posterior deve voltar a abrir o Matrix normalmente');
        skipped.win.SiteLoader.done(explicitTok);
        skipped.win.SiteLoader.destroy();
    }

    // Regressão: SimpleScrollbar não deve mover #qt-page-stream para dentro de #page-scroll (evita reiniciar animação Matrix)
    {
        const ssSource = fs.readFileSync(path.join(ROOT, 'assets/js/simple-scrollbar-init.js'), 'utf8');
        const ssWin = makeLoaderWin('/noticia.html');
        const origCreateElement = ssWin.win.document.createElement.bind(ssWin.win.document);
        const enhanceNode = (n) => {
            n.isConnected = true;
            n.dataset = n.dataset || {};
            n.style = n.style || {};
            n.scrollTop = 0;
            n.querySelector = () => null;
            n.closest = () => null;
            n.contains = (target) => {
                if (!target) return false;
                if (target === n) return true;
                return (n.children || []).some((ch) => (typeof ch.contains === 'function' ? ch.contains(target) : ch === target));
            };
            Object.defineProperty(n, 'nextSibling', {
                configurable: true,
                get() {
                    if (!n.parentNode || !n.parentNode.children) return null;
                    const idx = n.parentNode.children.indexOf(n);
                    return idx >= 0 ? (n.parentNode.children[idx + 1] || null) : null;
                }
            });
            const origAppend = n.appendChild.bind(n);
            n.appendChild = (ch) => {
                if (ch && ch.parentNode && ch.parentNode !== n && typeof ch.parentNode.removeChild === 'function') {
                    ch.parentNode.removeChild(ch);
                }
                return origAppend(ch);
            };
            const origInsert = n.insertBefore.bind(n);
            n.insertBefore = (ch, ref) => {
                if (ch && ch.parentNode && ch.parentNode !== n && typeof ch.parentNode.removeChild === 'function') {
                    ch.parentNode.removeChild(ch);
                }
                return origInsert(ch, ref);
            };
            return n;
        };
        enhanceNode(ssWin.body);
        ssWin.win.document.createElement = (tag) => enhanceNode(origCreateElement(tag));
        const streamEl = ssWin.win.document.createElement('div');
        streamEl.setAttribute('id', 'qt-page-stream');
        const mainEl = ssWin.win.document.createElement('main');
        mainEl.setAttribute('id', 'main-content');
        ssWin.body.appendChild(streamEl);
        ssWin.body.appendChild(mainEl);
        let movedStreamDuringWrap = false;
        const origRemoveChild = ssWin.body.removeChild.bind(ssWin.body);
        ssWin.body.removeChild = (ch) => {
            if (ch === streamEl) movedStreamDuringWrap = true;
            return origRemoveChild(ch);
        };
        const origInsertBefore = ssWin.body.insertBefore.bind(ssWin.body);
        ssWin.body.insertBefore = (ch, ref) => {
            if (ch === streamEl) movedStreamDuringWrap = true;
            return origInsertBefore(ch, ref);
        };
        ssWin.win.document.querySelector = () => null;
        ssWin.win.document.querySelectorAll = () => [];
        ssWin.win.MutationObserver = class {
            observe() {}
            disconnect() {}
        };
        ssWin.win.SimpleScrollbar = {
            initEl(el) {
                el['data-simple-scrollbar'] = { moveBar() {} };
            }
        };
        vm.runInNewContext(ssSource, ssWin.win);
        ssWin.win.SiteScrollbar.init();
        assert.equal(movedStreamDuringWrap, false, '#qt-page-stream não pode ser movido pelo SimpleScrollbar');
        assert.equal(streamEl.parentNode, ssWin.body, '#qt-page-stream deve permanecer filho direto de document.body');
        assert.equal(mainEl.parentNode.id, 'page-scroll', '#main-content deve ser movido para dentro de #page-scroll');
    }

    // Regressão: Orb da Iara não pode entrar em PiP / Remote Playback
    {
        const iaraSource = fs.readFileSync(path.join(ROOT, 'assets/js/iara.js'), 'utf8');
        const styleSource = fs.readFileSync(path.join(ROOT, 'assets/css/style.css'), 'utf8');
        assert.match(iaraSource, /disablepictureinpicture/, 'orbMarkup deve definir atributo disablepictureinpicture');
        assert.match(iaraSource, /disableremoteplayback/, 'orbMarkup deve definir atributo disableremoteplayback');
        assert.match(iaraSource, /disablePictureInPicture\s*=\s*true/, 'initOrbVideos deve definir video.disablePictureInPicture = true');
        assert.match(iaraSource, /enterpictureinpicture/, 'initOrbVideos deve proteger contra enterpictureinpicture');
        assert.match(styleSource, /\.iara-orb__video\s*\{[^}]*pointer-events:\s*none;/, '.iara-orb__video deve ter pointer-events: none');
    }

    // Regressão: remoção abrupta de #commentsOffcanvas não pode travar o scroll nem restaurar scroll antigo após scrollTo(0)
    {
        const ssSource = fs.readFileSync(path.join(ROOT, 'assets/js/simple-scrollbar-init.js'), 'utf8');
        const docListeners = new Map();
        const rafQueue = [];
        const scroller = {
            isConnected: true,
            scrollTop: 420,
            scrollHeight: 2000,
            clientHeight: 800,
            dataset: {},
            style: {},
            scrollTo(opts) {
                this.scrollTop = opts && opts.top != null ? Number(opts.top) : 0;
            },
            scrollBy(opts) {
                this.scrollTop += opts && opts.top != null ? Number(opts.top) : 0;
            },
            addEventListener() {}
        };
        const pageRoot = {
            id: 'page-scroll',
            isConnected: true,
            contains: () => false,
            querySelector: (sel) => (sel === ':scope > .ss-wrapper > .ss-content' ? scroller : null),
            'data-simple-scrollbar': { moveBar() {} }
        };
        let commentsConnected = true;
        const commentsPanel = {
            id: 'commentsOffcanvas',
            get isConnected() { return commentsConnected; },
            classList: {
                _set: new Set(['show']),
                contains(c) { return this._set.has(c); },
                add(c) { this._set.add(c); },
                remove(c) { this._set.delete(c); }
            }
        };
        const body = {
            classList: { contains: () => false },
            childNodes: [],
            contains: () => false
        };
        const docEl = {
            classList: { add() {}, remove() {}, contains: () => false }
        };
        const sandbox = {
            window: null,
            document: {
                body,
                documentElement: docEl,
                getElementById(id) {
                    if (id === 'page-scroll') return pageRoot;
                    if (id === 'commentsOffcanvas' && commentsConnected) return commentsPanel;
                    return null;
                },
                querySelectorAll: () => [],
                addEventListener(type, fn) {
                    if (!docListeners.has(type)) docListeners.set(type, []);
                    docListeners.get(type).push(fn);
                }
            },
            MutationObserver: class {
                observe() {}
                disconnect() {}
            },
            SimpleScrollbar: {
                initEl(el) { el['data-simple-scrollbar'] = { moveBar() {} }; }
            },
            Event: class { constructor(type) { this.type = type; } },
            requestAnimationFrame(cb) {
                rafQueue.push(cb);
                return rafQueue.length;
            },
            scrollTo() {},
            scrollBy() {},
            dispatchEvent() {}
        };
        sandbox.window = sandbox;
        vm.runInNewContext(ssSource, sandbox);
        sandbox.SiteScrollbar.init();

        // 1. show.bs.offcanvas trava o scroller
        (docListeners.get('show.bs.offcanvas') || []).forEach((fn) => fn({ target: commentsPanel }));
        assert.equal(scroller.dataset.ssLocked, '1', 'show.bs.offcanvas em #commentsOffcanvas deve travar o scroller');
        assert.equal(scroller.style.overflow, 'hidden', 'overflow do scroller deve ficar hidden enquanto travado');

        // 2. Remoção abrupta sem hidden.bs.offcanvas + refresh() deve destravar
        commentsConnected = false;
        sandbox.SiteScrollbar.refresh();
        assert.equal(scroller.dataset.ssLocked, '0', 'refresh() após remover #commentsOffcanvas deve destravar o scroller');
        assert.equal(scroller.style.overflow, '', 'overflow do scroller deve ser limpo ao destravar');

        // 3. scrollTo(0) após unlock deve cancelar rAF de restauração do scroll antigo (420)
        sandbox.SiteScrollbar.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        assert.equal(scroller.scrollTop, 0);
        while (rafQueue.length > 0) {
            const cb = rafQueue.shift();
            cb();
        }
        assert.equal(scroller.scrollTop, 0, 'rAF pendente não pode restaurar scroll antigo (420) após scrollTo(0)');
    }

    const activeHtmlFiles = [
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
        '404.html',
        'admin/index.html',
        'admin/dashboard.html',
        'admin/noticias.html',
        'admin/nova-noticia.html',
        'admin/autores.html',
        'admin/categorias.html',
        'admin/configuracoes.html',
        'admin/reacoes.html'
    ];
    for (const rel of activeHtmlFiles) {
        const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        assert.doesNotMatch(html, /mary\.js/i, `${rel} não deve referenciar mary.js`);
        assert.match(html, /assets\/js\/page-loader\.js/, `${rel} deve carregar page-loader.js`);
        assert.match(html, /qt-loader-pending/, `${rel} deve incluir o guard qt-loader-pending`);
        assert.doesNotMatch(
            html,
            /tela_de_carregamento_svg_webgl\.html/i,
            `${rel} não deve depender do HTML de referência`
        );
    }
    assert.match(
        fs.readFileSync(path.join(ROOT, 'noticia.html'), 'utf8'),
        /id="myBar"/,
        'noticia.html deve preservar #myBar'
    );

    const category = await fetchStatus('/categoria.html?slug=tech');
    assert.equal(category.status, 200);
    assert.equal(
        category.headers.get('cache-control'),
        'no-store, max-age=0, must-revalidate',
        'páginas de editoria renderizadas devem sempre atualizar o HTML'
    );
    assert.match(category.body, /Tech/);
    assert.match(category.body, /application\/ld\+json/);
    assert.match(category.body, /categoria\.html\?slug=tech/);

    const articleSlug = listPublishedSlugs()[0];
    assert.ok(articleSlug, 'deve existir ao menos um artigo publicado para validar o prerender');
    const articlePage = await fetchStatus(`/noticia.html?slug=${encodeURIComponent(articleSlug)}`);
    assert.equal(articlePage.status, 200);
    assert.equal(
        articlePage.headers.get('cache-control'),
        'no-store, max-age=0, must-revalidate',
        'páginas de artigo renderizadas devem sempre atualizar o HTML'
    );

    const missingCat = await fetchStatus('/categoria.html?slug=slug-inexistente-xyz');
    assert.equal(missingCat.status, 404);

    const missing = await fetchStatus('/noticia.html?slug=slug-inexistente-xyz');
    assert.equal(missing.status, 404);

    const manifest = await fetchStatus('/manifest.webmanifest');
    assert.equal(manifest.status, 200);
    assert.match(manifest.body, /Qualquer Tecla/);

    const adminLocal = await fetchStatus('/admin/index.html');
    assert.equal(adminLocal.status, 200, 'serve local deve manter admin para protótipo');

    const legacyAboutRedirect = await fetchStatus('/sobre-mary-ai.html');
    assert.equal(legacyAboutRedirect.status, 301, '/sobre-mary-ai.html deve redirecionar com 301');
    assert.equal(legacyAboutRedirect.headers.get('location'), '/sobre-iara.html');

    // API sem auth headers: em local com QT_ALLOW_LOCAL_ADMIN_API=1 do serve, search
    // ainda exige same-site Origin/Referer.
    const noRef = await fetchStatus('/api/google-images/search?query=test');
    assert.ok([401, 403].includes(noRef.status), `search sem referer: ${noRef.status}`);

    const forged = await fetchStatus('/api/google-images/search?query=test', {
        Referer: 'https://evil.example/',
        Origin: 'https://evil.example'
    });
    assert.ok([401, 403].includes(forged.status), `search referer forjado: ${forged.status}`);

    const okSearch = await fetchStatus('/api/google-images/search?query=tecnologia', {
        Referer: `${BASE}/admin/nova-noticia.html`
    });
    assert.notEqual(okSearch.status, 401);
    assert.notEqual(okSearch.status, 403);

    const secret = await fetchStatus('/.env');
    assert.ok([403, 404].includes(secret.status));
}

async function main() {
    try {
        console.log('[test] netlify security headers + CSP…');
        assertNetlifySecurityHeaders();

        console.log('[test] sitemap covers published…');
        assertSitemapCoversPublished();

        console.log('[test] SEO source of truth…');
        await assertSeoSourceOfTruth();

        console.log('[test] admin-auth gates…');
        await assertAuthGates();

        await ensureServerRunning();

        console.log(`[test] HTTP smoke @ ${BASE}…`);
        await assertHttpSmoke();

        console.log('Todos os testes passaram.');
    } finally {
        shutdownSpawnedServer();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});

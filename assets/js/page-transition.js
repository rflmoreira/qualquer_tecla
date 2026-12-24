/**
 * Navegação parcial ("data stream" QT) — Fetch API + DOMParser + History API.
 * Substitui exclusivamente #main-content, sincroniza <head> e ciclo de página
 * e mantém shell global + player Lo-Fi (Hunter.fm) intactos em toda a sessão.
 */
(function (global) {
    'use strict';

    const OVERLAY_ID = 'qt-page-stream';
    const NAV_BEAT_MS = 140;
    const SAFETY_MS = 10000;
    const ARRIVE_FLAG = 'qt-stream-arrive';
    const ARRIVE_CLASS = 'qt-arrive';
    const SKIP_BOOT_STREAM_KEY = 'qt-stream-skip-boot';
    const NON_HTML_EXT_RE = /\.(pdf|png|jpe?g|gif|webp|avif|svg|ico|mp3|wav|ogg|m4a|mp4|webm|json|xml|txt|csv|zip|rar|7z|woff2?|ttf|eot|css|js|mjs|cjs|map)$/i;

    let active = false;
    let bound = false;
    let navSeq = 0;
    let currentAbortController = null;
    let beatTimer = null;
    let safetyTimer = null;
    let streamRaf1 = 0;
    let streamRaf2 = 0;
    let streamStartedForNav = false;
    let registryInitialized = false;
    let currentDocKey = currentLocationKey();
    let historyEntrySeq = 1;
    let currentEntryId = 1;
    const scrollMemory = new Map();

    const loadedStyles = new Set();
    const loadedScripts = new Set();
    const styleLoadPromises = new Map();
    const scriptLoadPromises = new Map();

    function currentLocationKey() {
        try {
            if (!global.location) return '/';
            const u = new URL(global.location.href);
            return `${u.pathname}${u.search}`;
        } catch (_) {
            return '/';
        }
    }

    function normalizePathForCompare(pathname) {
        const trimmed = String(pathname || '/').replace(/\/$/, '') || '/';
        return trimmed === '/index.html' ? '/' : trimmed;
    }

    function sameDocumentUrl(a, b) {
        if (!a || !b) return false;
        return (
            a.origin === b.origin &&
            normalizePathForCompare(a.pathname) === normalizePathForCompare(b.pathname) &&
            a.search === b.search
        );
    }

    function prefersReducedMotion() {
        return (
            typeof global.matchMedia === 'function' &&
            global.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
    }

    function isActive() {
        return active;
    }

    function clearTimers() {
        if (beatTimer) {
            clearTimeout(beatTimer);
            beatTimer = null;
        }
        if (safetyTimer) {
            clearTimeout(safetyTimer);
            safetyTimer = null;
        }
        if (streamRaf1) {
            if (typeof global.cancelAnimationFrame === 'function') {
                global.cancelAnimationFrame(streamRaf1);
            }
            streamRaf1 = 0;
        }
        if (streamRaf2) {
            if (typeof global.cancelAnimationFrame === 'function') {
                global.cancelAnimationFrame(streamRaf2);
            }
            streamRaf2 = 0;
        }
    }

    function pauseLiquid() {
        try {
            if (global.LiquidDistortion && typeof global.LiquidDistortion.pauseAll === 'function') {
                global.LiquidDistortion.pauseAll();
                return;
            }
            document.querySelectorAll('.massive-brand-text').forEach((el) => {
                const inst = el.__liquidInstance;
                if (inst && typeof inst.pause === 'function') inst.pause();
            });
        } catch (_) {
            /* ignore */
        }
    }

    function resumeLiquid() {
        try {
            if (global.LiquidDistortion && typeof global.LiquidDistortion.resumeAll === 'function') {
                global.LiquidDistortion.resumeAll();
            }
        } catch (_) {
            /* ignore */
        }
    }

    function cleanup(options) {
        const abortPending = Boolean(options && options.abort);
        active = false;
        streamStartedForNav = false;
        clearTimers();
        if (abortPending && currentAbortController) {
            try {
                currentAbortController.abort();
            } catch (_) {
                /* ignore */
            }
            currentAbortController = null;
        }

        const loaderOwns =
            global.SiteLoader &&
            typeof global.SiteLoader.isActive === 'function' &&
            global.SiteLoader.isActive();
        const el = document.getElementById(OVERLAY_ID);
        if (el && el.parentNode && !loaderOwns) {
            if (global.SitePageStream && typeof global.SitePageStream.hide === 'function') {
                global.SitePageStream.hide(resumeLiquid);
                return;
            }
            el.parentNode.removeChild(el);
        }
        document.documentElement.classList.remove('qt-page-stream-active');
        resumeLiquid();
    }

    function clearArriveClass() {
        const root = document.documentElement;
        const critical = document.getElementById('qt-arrive-critical');
        try {
            global.sessionStorage.removeItem(ARRIVE_FLAG);
        } catch (_) {
            /* ignore */
        }
        if (!root.classList.contains(ARRIVE_CLASS) && !critical) return;

        const finish = () => {
            root.classList.remove(ARRIVE_CLASS);
            if (critical && critical.parentNode) critical.parentNode.removeChild(critical);
        };

        if (!root.classList.contains(ARRIVE_CLASS)) {
            finish();
            return;
        }

        const onEnd = (ev) => {
            if (ev.animationName && ev.animationName !== 'qt-arrive-out') return;
            root.removeEventListener('animationend', onEnd);
            finish();
        };
        root.addEventListener('animationend', onEnd);
        global.setTimeout(() => {
            root.removeEventListener('animationend', onEnd);
            finish();
        }, 320);
    }

    function assign(url) {
        const shouldSkipNextBoot = streamStartedForNav;
        cleanup({ abort: true });
        if (shouldSkipNextBoot) {
            try {
                if (global.sessionStorage) {
                    global.sessionStorage.setItem(SKIP_BOOT_STREAM_KEY, String(Date.now()));
                }
            } catch (_) {
                /* ignore */
            }
        }
        try {
            global.location.assign(url);
        } catch (_) {
            global.location.href = url;
        }
    }

    function normalizeResourceKey(rawUrl, baseHref) {
        try {
            const base = baseHref || (global.location && global.location.href) || 'http://localhost/';
            const u = new URL(String(rawUrl || ''), base);
            const curOrigin = global.location && global.location.origin;
            if (!curOrigin || u.origin === curOrigin) {
                u.searchParams.delete('v');
                const qs = u.searchParams.toString();
                return `${u.origin}${u.pathname}${qs ? `?${qs}` : ''}`;
            }
            return u.href;
        } catch (_) {
            return String(rawUrl || '').trim();
        }
    }

    function syncExistingResourceRegistry() {
        document.querySelectorAll('link[rel="stylesheet"][href]').forEach((link) => {
            const raw = link.getAttribute('href') || link.href;
            if (raw) loadedStyles.add(normalizeResourceKey(raw));
        });
        document.querySelectorAll('script[src]').forEach((script) => {
            const raw = script.getAttribute('src') || script.src;
            if (raw) loadedScripts.add(normalizeResourceKey(raw));
        });
        registryInitialized = true;
    }

    function readScrollTop() {
        try {
            if (global.SiteScrollbar && typeof global.SiteScrollbar.getScrollTop === 'function') {
                return Math.max(0, global.SiteScrollbar.getScrollTop() || 0);
            }
            return Math.max(0, global.scrollY || document.documentElement.scrollTop || 0);
        } catch (_) {
            return 0;
        }
    }

    function scrollToPosition(top, behavior) {
        const y = Math.max(0, Number(top) || 0);
        const mode = behavior || 'auto';
        try {
            if (global.SiteScrollbar && typeof global.SiteScrollbar.scrollTo === 'function') {
                global.SiteScrollbar.scrollTo({ top: y, left: 0, behavior: mode });
                return;
            }
            if (typeof global.scrollTo === 'function') {
                global.scrollTo({ top: y, left: 0, behavior: mode });
            }
        } catch (_) {
            /* ignore */
        }
    }

    function scrollToHashTarget(hash, behavior) {
        if (!hash || hash === '#') {
            scrollToPosition(0, behavior);
            return;
        }
        const id = decodeURIComponent(String(hash).replace(/^#/, ''));
        if (!id) {
            scrollToPosition(0, behavior);
            return;
        }
        if (id === 'comentarios' && global.bootstrap) {
            const panel = document.getElementById('commentsOffcanvas');
            if (panel) {
                global.bootstrap.Offcanvas.getOrCreateInstance(panel).show();
                return;
            }
        }
        const target = document.getElementById(id);
        if (target && typeof target.scrollIntoView === 'function') {
            target.scrollIntoView({ behavior: behavior || 'auto', block: 'start' });
        } else {
            scrollToPosition(0, behavior);
        }
    }

    function closeTransientOverlays() {
        try {
            if (typeof global.closeSearchOverlay === 'function') {
                global.closeSearchOverlay();
            } else {
                const overlay = document.getElementById('searchOverlay');
                if (overlay) {
                    const opener = document.getElementById('searchOpenBtn');
                    if (
                        opener &&
                        typeof opener.focus === 'function' &&
                        overlay.contains(document.activeElement)
                    ) {
                        opener.focus();
                    }
                    if (overlay._searchOpenTimer) {
                        clearTimeout(overlay._searchOpenTimer);
                        overlay._searchOpenTimer = null;
                    }
                    if (overlay._searchEscHandler) {
                        document.removeEventListener('keydown', overlay._searchEscHandler);
                        overlay._searchEscHandler = null;
                    }
                    const panel = overlay.querySelector('.search-container');
                    if (panel && overlay._searchTransitionEndHandler) {
                        panel.removeEventListener('transitionend', overlay._searchTransitionEndHandler);
                        overlay._searchTransitionEndHandler = null;
                    }
                    if (overlay._searchCloseTimer) {
                        clearTimeout(overlay._searchCloseTimer);
                        overlay._searchCloseTimer = null;
                    }
                    overlay.classList.remove('active', 'is-closing');
                    overlay.hidden = true;
                    overlay.setAttribute('aria-hidden', 'true');
                    overlay.dataset.animating = '0';
                    overlay._searchOpener = null;
                    if (opener) opener.setAttribute('aria-expanded', 'false');
                }
                document.documentElement && document.documentElement.classList.remove('search-open');
                document.body && document.body.classList.remove('search-open');
            }
        } catch (_) {
            /* ignore */
        }

        try {
            const mobileMenu = document.getElementById('mobileMenu');
            if (mobileMenu && mobileMenu.classList.contains('show')) {
                const inst =
                    global.bootstrap &&
                    global.bootstrap.Offcanvas &&
                    global.bootstrap.Offcanvas.getInstance(mobileMenu);
                if (inst && typeof inst.hide === 'function') {
                    inst.hide();
                } else {
                    mobileMenu.classList.remove('show', 'showing');
                    mobileMenu.setAttribute('aria-hidden', 'true');
                }
            }
        } catch (_) {
            /* ignore */
        }

        try {
            const commentsPanel = document.getElementById('commentsOffcanvas');
            if (
                commentsPanel &&
                (commentsPanel.classList.contains('show') ||
                    commentsPanel.classList.contains('showing'))
            ) {
                const inst =
                    global.bootstrap &&
                    global.bootstrap.Offcanvas &&
                    global.bootstrap.Offcanvas.getInstance(commentsPanel);
                if (inst && typeof inst.hide === 'function') {
                    inst.hide();
                } else {
                    commentsPanel.classList.remove('show', 'showing', 'hiding');
                    commentsPanel.removeAttribute('aria-modal');
                    commentsPanel.removeAttribute('role');
                    commentsPanel.setAttribute('aria-hidden', 'true');
                }
            }
        } catch (_) {
            /* ignore */
        }

        try {
            document.querySelectorAll('.main-header .dropdown-toggle.show').forEach((btn) => {
                if (global.bootstrap && global.bootstrap.Dropdown) {
                    const inst = global.bootstrap.Dropdown.getInstance(btn);
                    if (inst) inst.hide();
                }
                btn.classList.remove('show');
            });
        } catch (_) {
            /* ignore */
        }

        try {
            const openPix = document.querySelector('#supportPixRoot .pix-modal-backdrop.is-open');
            if (openPix) {
                const closeBtn = openPix.querySelector('[data-pix-close]');
                if (closeBtn && typeof closeBtn.click === 'function') closeBtn.click();
            }
        } catch (_) {
            /* ignore */
        }

        try {
            const consentRoot = document.getElementById('consentRoot');
            if (
                consentRoot &&
                consentRoot.classList.contains('consent-root--manage') &&
                global.SiteConsent &&
                typeof global.SiteConsent.close === 'function'
            ) {
                global.SiteConsent.close();
            }
        } catch (_) {
            /* ignore */
        }
    }

    function isExcludedPath(pathname) {
        const p = String(pathname || '/').trim() || '/';
        if (/^\/admin(\/|$|\.html$)/i.test(p)) return true;
        if (/^\/login(\/|$|\.html$)/i.test(p)) return true;
        if (/^\/api(\/|$)/i.test(p)) return true;
        if (/^\/\.netlify(\/|$)/i.test(p)) return true;
        if (NON_HTML_EXT_RE.test(p)) return true;
        return false;
    }

    function isPublicShellPresent() {
        if (typeof document === 'undefined' || !document.body) return false;
        if (document.body.classList.contains('admin-page')) return false;
        if (!document.getElementById('main-content')) return false;
        return true;
    }

    function isEligibleUrl(input) {
        if (!input) return false;
        let url;
        try {
            url = input instanceof URL ? input : new URL(String(input), global.location.href);
        } catch (_) {
            return false;
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
        if (global.location && url.origin !== global.location.origin) return false;
        if (isExcludedPath(url.pathname)) return false;
        return true;
    }

    function isSelfHandledLink(link) {
        if (!link || typeof link.closest !== 'function') return false;
        if (link.closest('#mobileMenu')) return true;
        if (link.classList.contains('main-header-logo')) return true;
        if (link.classList.contains('mobile-menu-logo')) return true;
        if (link.classList.contains('qt-footer-brand-link')) return true;
        if (link.classList.contains('login-brand-logo')) return true;
        return false;
    }

    function isEligibleLink(link, event) {
        if (!isPublicShellPresent()) return false;
        if (!link || typeof link.getAttribute !== 'function') return false;
        if (event && event.defaultPrevented) return false;
        if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return false;
        if (event && event.button != null && event.button !== 0) return false;
        if (link.target && link.target !== '' && link.target !== '_self') return false;
        if (link.hasAttribute('download')) return false;
        if (link.hasAttribute('data-no-pjax') || link.closest('[data-no-pjax]')) return false;

        const href = link.getAttribute('href');
        if (!href) return false;
        const trimmed = String(href).trim();
        if (!trimmed) return false;
        if (/^(javascript:|mailto:|tel:|data:|blob:)/i.test(trimmed)) return false;
        if (trimmed.startsWith('#')) return false;
        if (isSelfHandledLink(link)) return false;

        let url;
        try {
            url = new URL(trimmed, global.location.href);
        } catch (_) {
            return false;
        }
        if (!isEligibleUrl(url)) return false;

        const current = new URL(global.location.href);
        if (sameDocumentUrl(url, current) && url.hash && url.hash !== current.hash) {
            return false;
        }

        return true;
    }

    function loadStylesheet(hrefAttr, resolveBase) {
        const absUrl = new URL(hrefAttr, resolveBase).href;
        const key = normalizeResourceKey(absUrl, resolveBase);
        if (loadedStyles.has(key)) return Promise.resolve();
        if (styleLoadPromises.has(key)) return styleLoadPromises.get(key);

        const p = new Promise((resolve) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = absUrl;
            link.setAttribute('data-qt-pjax-asset', '1');
            link.onload = () => {
                loadedStyles.add(key);
                resolve();
            };
            link.onerror = () => {
                styleLoadPromises.delete(key);
                resolve();
            };
            document.head.appendChild(link);
        });
        styleLoadPromises.set(key, p);
        return p;
    }

    function loadScriptSequential(srcAttr, resolveBase) {
        const absUrl = new URL(srcAttr, resolveBase).href;
        const key = normalizeResourceKey(absUrl, resolveBase);
        if (loadedScripts.has(key)) return Promise.resolve();
        if (scriptLoadPromises.has(key)) return scriptLoadPromises.get(key);

        const p = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = absUrl;
            script.async = false;
            script.setAttribute('data-qt-pjax-asset', '1');
            script.onload = () => {
                loadedScripts.add(key);
                resolve();
            };
            script.onerror = (err) => {
                scriptLoadPromises.delete(key);
                reject(err || new Error(`Falha ao carregar script: ${absUrl}`));
            };
            (document.body || document.head).appendChild(script);
        });
        scriptLoadPromises.set(key, p);
        return p;
    }

    async function ensureDocumentAssets(doc, baseHref, token) {
        if (!registryInitialized) {
            syncExistingResourceRegistry();
        } else {
            syncExistingResourceRegistry();
        }

        const stylesheets = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]'));
        await Promise.all(
            stylesheets.map((link) => loadStylesheet(link.getAttribute('href'), baseHref))
        );
        if (token !== navSeq) return;

        const scripts = Array.from(doc.querySelectorAll('script[src]'));
        for (const el of scripts) {
            if (token !== navSeq) return;
            const srcAttr = el.getAttribute('src');
            if (!srcAttr) continue;
            await loadScriptSequential(srcAttr, baseHref);
        }
    }

    function isManagedHeadNode(el) {
        if (!el || el.nodeType !== 1) return false;
        const tag = el.tagName;
        if (tag === 'META') {
            const name = (el.getAttribute('name') || '').toLowerCase();
            const prop = (el.getAttribute('property') || '').toLowerCase();
            if (name === 'description' || name === 'robots' || name.startsWith('twitter:')) {
                return true;
            }
            if (prop.startsWith('og:') || prop.startsWith('article:')) {
                return true;
            }
            return false;
        }
        if (tag === 'LINK') {
            return (el.getAttribute('rel') || '').toLowerCase() === 'canonical';
        }
        if (tag === 'SCRIPT') {
            return (el.getAttribute('type') || '').toLowerCase() === 'application/ld+json';
        }
        return false;
    }

    function syncHeadMetadata(doc) {
        if (!doc || !document.head) return;
        if (doc.title) document.title = doc.title;

        Array.from(document.head.children).forEach((child) => {
            if (isManagedHeadNode(child)) {
                child.parentNode.removeChild(child);
            }
        });

        if (!doc.head) return;
        Array.from(doc.head.children).forEach((srcChild) => {
            if (!isManagedHeadNode(srcChild)) return;
            if (srcChild.tagName === 'SCRIPT') {
                const script = document.createElement('script');
                script.type = 'application/ld+json';
                if (srcChild.id) script.id = srcChild.id;
                script.textContent = srcChild.textContent || '';
                document.head.appendChild(script);
                return;
            }
            document.head.appendChild(document.importNode(srcChild, true));
        });
    }

    function syncCategoryHeader(doc) {
        const curHeader = document.querySelector('.category-header');
        const nextHeader = doc ? doc.querySelector('.category-header') : null;
        if (!curHeader) return;

        if (!nextHeader) {
            curHeader.hidden = true;
            curHeader.removeAttribute('data-watermark');
            curHeader.querySelectorAll('.category-title').forEach((el) => {
                el.textContent = '';
            });
            return;
        }

        curHeader.hidden = false;
        const watermark = nextHeader.getAttribute('data-watermark');
        if (watermark != null) {
            curHeader.setAttribute('data-watermark', watermark);
        } else {
            curHeader.removeAttribute('data-watermark');
        }

        const curStart = curHeader.querySelector('.category-title--start');
        const nextStart = nextHeader.querySelector('.category-title--start');
        if (curStart) {
            curStart.textContent = nextStart ? nextStart.textContent || '' : '';
            if (nextStart && nextStart.id) {
                curStart.id = nextStart.id;
            } else {
                curStart.removeAttribute('id');
            }
        }

        const curEnd = curHeader.querySelector('.category-title--end');
        const nextEnd = nextHeader.querySelector('.category-title--end');
        if (curEnd) {
            curEnd.textContent = nextEnd ? nextEnd.textContent || '' : '';
        }
    }

    function syncElementAttributes(target, source) {
        const preservedId = target.id;
        Array.from(target.attributes).forEach((attr) => {
            if (attr.name !== 'id' && !source.hasAttribute(attr.name)) {
                target.removeAttribute(attr.name);
            }
        });
        Array.from(source.attributes).forEach((attr) => {
            if (attr.name === 'id') return;
            target.setAttribute(attr.name, attr.value);
        });
        if (preservedId) target.id = preservedId;
    }

    function replaceMainContent(currentMain, nextMain) {
        syncElementAttributes(currentMain, nextMain);
        const fragment = document.createDocumentFragment();
        Array.from(nextMain.childNodes).forEach((node) => {
            if (node.nodeType === 1 && node.tagName === 'SCRIPT') {
                return;
            }
            const imported = document.importNode(node, true);
            if (imported.nodeType === 1) {
                imported.querySelectorAll('script').forEach((s) => s.remove());
            }
            fragment.appendChild(imported);
        });
        currentMain.replaceChildren(fragment);
    }

    function applySubtleEnterAnimation(mainEl) {
        if (!mainEl || prefersReducedMotion()) return;
        mainEl.classList.remove('qt-enter');
        void mainEl.offsetWidth;
        mainEl.classList.add('qt-enter');
        global.setTimeout(() => {
            mainEl.classList.remove('qt-enter');
        }, 240);
    }

    function renderPartialErrorState(retryUrl, options) {
        currentDocKey = '__qt_error__';
        const currentMain = document.getElementById('main-content');
        if (!currentMain) return;
        const message =
            (options && options.message) ||
            'Não foi possível carregar esta página no momento. Verifique sua conexão e tente novamente.';
        const titleText = (options && options.title) || 'Erro ao carregar a página';

        if (global.SitePageRouter && typeof global.SitePageRouter.cleanupCurrentPage === 'function') {
            global.SitePageRouter.cleanupCurrentPage({ nextIsArticle: false, fromPartialNav: true });
        }

        currentMain.className = 'container my-5 page-empty';
        currentMain.innerHTML = `
<p class="page-empty-kicker">Conexão</p>
<h1 class="page-empty-title"></h1>
<p class="page-empty-text"></p>
<div class="page-empty-actions">
  <button type="button" class="btn btn-gold" data-qt-retry>Tentar novamente</button>
  <a href="${(global.SITE_BASE || '') + 'index.html'}" class="btn btn-outline-gold">Voltar ao início</a>
</div>`;

        const h1 = currentMain.querySelector('.page-empty-title');
        const p = currentMain.querySelector('.page-empty-text');
        if (h1) h1.textContent = titleText;
        if (p) p.textContent = message;

        const retryBtn = currentMain.querySelector('[data-qt-retry]');
        if (retryBtn) {
            retryBtn.addEventListener('click', () => {
                go(retryUrl, { replace: Boolean(options && options.fromPopState) });
            });
        }

        if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
            global.SiteScrollbar.refresh();
        }
        scrollToPosition(0, 'auto');
        if (global.SitePageRouter && typeof global.SitePageRouter.syncHeaderScroll === 'function') {
            global.SitePageRouter.syncHeaderScroll();
        }
    }

    function isIncompatibleHtmlDocument(doc) {
        if (!doc) return true;
        if (!doc.getElementById('main-content')) return true;
        const body = doc.body;
        if (!body) return true;
        if (body.classList.contains('admin-page')) return true;
        if (doc.getElementById('admin-sidebar') || doc.querySelector('[data-admin-shell]')) return true;
        return false;
    }

    function finishStreamTransition() {
        clearTimers();
        streamStartedForNav = false;
        const el = document.getElementById(OVERLAY_ID);
        if (el && global.SitePageStream && typeof global.SitePageStream.hide === 'function') {
            global.SitePageStream.hide(() => {
                if (!active) {
                    document.documentElement.classList.remove('qt-page-stream-active');
                    resumeLiquid();
                }
            });
        } else {
            document.documentElement.classList.remove('qt-page-stream-active');
            resumeLiquid();
        }
    }

    function saveCurrentScrollState() {
        try {
            const top = readScrollTop();
            scrollMemory.set(currentEntryId, top);
            const prevState =
                global.history && global.history.state && typeof global.history.state === 'object'
                    ? global.history.state
                    : {};
            global.history.replaceState(
                { ...prevState, qtEntryId: currentEntryId, qtScrollTop: top, url: global.location.href },
                '',
                global.location.href
            );
        } catch (_) {
            /* ignore */
        }
    }

    function commitHistory(targetUrl, mode, nextEntryId) {
        if (!global.history) return;
        const nextHref = targetUrl.href;
        if (mode === 'push') {
            currentEntryId = nextEntryId || ++historyEntrySeq;
            global.history.pushState(
                { qtNav: true, qtEntryId: currentEntryId, url: nextHref, qtScrollTop: 0 },
                '',
                nextHref
            );
        } else if (mode === 'replace') {
            currentEntryId = nextEntryId || currentEntryId;
            global.history.replaceState(
                { qtNav: true, qtEntryId: currentEntryId, url: nextHref, qtScrollTop: 0 },
                '',
                nextHref
            );
        } else if (nextEntryId != null) {
            currentEntryId = nextEntryId;
        }
        currentDocKey = `${targetUrl.pathname}${targetUrl.search}`;
    }

    function startMatrixStreamIfNeeded(targetHref, token) {
        const destKind =
            global.SiteLoader && typeof global.SiteLoader.kindFor === 'function'
                ? global.SiteLoader.kindFor(targetHref)
                : 'matrix';

        if (destKind === 'glitch' || prefersReducedMotion()) {
            streamStartedForNav = false;
            finishStreamTransition();
            return Promise.resolve();
        }

        if (global.SiteLoader && typeof global.SiteLoader.yieldToNavigation === 'function') {
            global.SiteLoader.yieldToNavigation();
        }

        pauseLiquid();
        document.documentElement.classList.add('qt-page-stream-active');
        streamStartedForNav = true;

        if (global.SitePageStream && typeof global.SitePageStream.ensure === 'function') {
            const overlay = global.SitePageStream.ensure();
            const alreadyOn = overlay.classList.contains('is-on');
            if (!alreadyOn) {
                streamRaf1 = requestAnimationFrame(() => {
                    streamRaf1 = 0;
                    if (!active || token !== navSeq) return;
                    streamRaf2 = requestAnimationFrame(() => {
                        streamRaf2 = 0;
                        if (!active || token !== navSeq) return;
                        global.SitePageStream.run({ block: false });
                    });
                });
            }
        }

        return new Promise((resolve) => {
            beatTimer = setTimeout(() => {
                beatTimer = null;
                resolve();
            }, NAV_BEAT_MS);
        });
    }

    async function fetchHtmlDocument(targetHref, signal) {
        const res = await fetch(targetHref, {
            method: 'GET',
            credentials: 'same-origin',
            headers: {
                Accept: 'text/html,application/xhtml+xml'
            },
            signal
        });

        const finalHref = res.url || targetHref;
        const finalUrl = new URL(finalHref, global.location.href);
        if (!isEligibleUrl(finalUrl)) {
            return { kind: 'fallback', url: finalUrl.href };
        }

        if (res.status >= 500) {
            return { kind: 'server-error', status: res.status, url: finalUrl.href };
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (!contentType.includes('text/html')) {
            if (res.status === 404) {
                const fallback404Url = new URL(`${global.SITE_BASE || ''}404.html`, global.location.href);
                const r404 = await fetch(fallback404Url.href, {
                    method: 'GET',
                    credentials: 'same-origin',
                    signal
                });
                const ct404 = (r404.headers.get('content-type') || '').toLowerCase();
                if (ct404.includes('text/html')) {
                    const html404 = await r404.text();
                    return {
                        kind: 'html',
                        html: html404,
                        url: finalUrl.href,
                        status: 404
                    };
                }
            }
            return { kind: 'fallback', url: finalUrl.href };
        }

        const html = await res.text();
        return {
            kind: 'html',
            html,
            url: finalUrl.href,
            status: res.status
        };
    }

    async function performNavigation(rawUrl, options = {}) {
        if (!rawUrl) return;
        if (!isPublicShellPresent()) {
            assign(rawUrl);
            return;
        }

        let targetUrl;
        try {
            targetUrl = new URL(String(rawUrl), global.location.href);
        } catch (_) {
            assign(rawUrl);
            return;
        }

        if (!isEligibleUrl(targetUrl)) {
            assign(targetUrl.href);
            return;
        }

        const current = new URL(global.location.href);
        const fromPopState = Boolean(options.fromPopState);
        const historyMode = fromPopState ? 'none' : options.replace ? 'replace' : 'push';

        closeTransientOverlays();

        if (!fromPopState && sameDocumentUrl(targetUrl, current)) {
            if (targetUrl.hash && targetUrl.hash !== current.hash) {
                if (historyMode === 'push') {
                    saveCurrentScrollState();
                    global.history.pushState(
                        { qtNav: true, url: targetUrl.href, qtScrollTop: readScrollTop() },
                        '',
                        targetUrl.href
                    );
                }
                scrollToHashTarget(targetUrl.hash, prefersReducedMotion() ? 'auto' : 'smooth');
            } else {
                scrollToPosition(0, prefersReducedMotion() ? 'auto' : 'smooth');
            }
            return;
        }

        navSeq += 1;
        const token = navSeq;

        if (currentAbortController) {
            try {
                currentAbortController.abort();
            } catch (_) {
                /* ignore */
            }
        }
        currentAbortController = typeof AbortController === 'function' ? new AbortController() : null;
        const signal = currentAbortController ? currentAbortController.signal : undefined;

        active = true;
        clearTimers();
        safetyTimer = setTimeout(() => {
            if (token === navSeq) cleanup({ abort: false });
        }, SAFETY_MS);

        if (!fromPopState && historyMode === 'push') {
            saveCurrentScrollState();
        }

        const streamBeatPromise = startMatrixStreamIfNeeded(targetUrl.href, token);

        try {
            const [result] = await Promise.all([
                fetchHtmlDocument(targetUrl.href, signal),
                streamBeatPromise
            ]);

            if (token !== navSeq) return;

            if (result.kind === 'fallback') {
                assign(result.url || targetUrl.href);
                return;
            }

            if (result.kind === 'server-error') {
                active = false;
                finishStreamTransition();
                renderPartialErrorState(targetUrl.href, {
                    fromPopState,
                    title: 'Erro no servidor',
                    message: 'Não foi possível carregar esta página no momento. Tente novamente.'
                });
                return;
            }

            const parser = new DOMParser();
            const doc = parser.parseFromString(result.html, 'text/html');
            if (isIncompatibleHtmlDocument(doc)) {
                assign(result.url || targetUrl.href);
                return;
            }

            const finalUrl = new URL(result.url || targetUrl.href, global.location.href);
            if (targetUrl.hash && !finalUrl.hash) {
                finalUrl.hash = targetUrl.hash;
            }

            await ensureDocumentAssets(doc, finalUrl.href, token);
            if (token !== navSeq) return;

            const currentMain = document.getElementById('main-content');
            const nextMain = doc.getElementById('main-content');
            if (!currentMain || !nextMain) {
                assign(finalUrl.href);
                return;
            }

            const nextIsArticle = Boolean(doc.getElementById('article-container'));
            if (global.SitePageRouter && typeof global.SitePageRouter.cleanupCurrentPage === 'function') {
                global.SitePageRouter.cleanupCurrentPage({
                    nextIsArticle,
                    fromPartialNav: true
                });
            }

            syncHeadMetadata(doc);
            syncCategoryHeader(doc);
            replaceMainContent(currentMain, nextMain);
            commitHistory(finalUrl, historyMode, options.entryId);
            applySubtleEnterAnimation(currentMain);

            const mountPromise =
                global.SitePageRouter && typeof global.SitePageRouter.mountCurrentPage === 'function'
                    ? Promise.resolve(
                          global.SitePageRouter.mountCurrentPage({ fromPartialNav: true })
                      )
                    : Promise.resolve();

            const targetScroll = fromPopState ? Math.max(0, Number(options.scrollTop) || 0) : 0;
            if (finalUrl.hash && !fromPopState) {
                scrollToHashTarget(finalUrl.hash, 'auto');
            } else {
                scrollToPosition(targetScroll, 'auto');
            }

            active = false;
            finishStreamTransition();

            await mountPromise;
            if (token !== navSeq) return;

            if (fromPopState && targetScroll > 0) {
                scrollToPosition(targetScroll, 'auto');
                requestAnimationFrame(() => {
                    if (token === navSeq) scrollToPosition(targetScroll, 'auto');
                });
            } else if (finalUrl.hash && !fromPopState) {
                scrollToHashTarget(finalUrl.hash, 'auto');
            }
        } catch (err) {
            if (err && err.name === 'AbortError') return;
            if (token !== navSeq) return;
            console.error('[Navegação parcial]', err);
            active = false;
            finishStreamTransition();
            renderPartialErrorState(targetUrl.href, { fromPopState });
        } finally {
            if (token === navSeq) {
                currentAbortController = null;
            }
        }
    }

    function go(url, options) {
        return performNavigation(url, options || {});
    }

    function syncCurrentUrl() {
        currentDocKey = currentLocationKey();
        const stateId =
            global.history && global.history.state && global.history.state.qtEntryId != null
                ? global.history.state.qtEntryId
                : null;
        if (stateId != null) {
            currentEntryId = stateId;
        } else {
            currentEntryId = ++historyEntrySeq;
        }
    }

    async function handlePopState(event) {
        if (!isPublicShellPresent()) {
            if (global.location && typeof global.location.reload === 'function') {
                global.location.reload();
            }
            return;
        }

        scrollMemory.set(currentEntryId, readScrollTop());

        const nextKey = currentLocationKey();
        const nextEntryId =
            event && event.state && event.state.qtEntryId != null
                ? event.state.qtEntryId
                : null;
        const savedScroll =
            nextEntryId != null && scrollMemory.has(nextEntryId)
                ? scrollMemory.get(nextEntryId)
                : event && event.state && typeof event.state.qtScrollTop === 'number'
                    ? event.state.qtScrollTop
                    : 0;

        if (nextKey === currentDocKey) {
            if (nextEntryId != null) currentEntryId = nextEntryId;
            const hash = global.location ? global.location.hash : '';
            if (hash) {
                scrollToHashTarget(hash, prefersReducedMotion() ? 'auto' : 'smooth');
            } else {
                scrollToPosition(savedScroll, 'auto');
            }
            if (global.SitePageRouter && typeof global.SitePageRouter.syncHeaderScroll === 'function') {
                global.SitePageRouter.syncHeaderScroll();
            }
            return;
        }

        await performNavigation(global.location.href, {
            fromPopState: true,
            scrollTop: savedScroll,
            entryId: nextEntryId
        });
    }

    function onClick(event) {
        const link =
            event.target && event.target.closest ? event.target.closest('a[href]') : null;
        if (!isEligibleLink(link, event)) return;
        event.preventDefault();
        go(link.href);
    }

    function onPageShow(event) {
        if (event && event.persisted) {
            cleanup({ abort: true });
            document.documentElement.classList.remove(ARRIVE_CLASS);
            const critical = document.getElementById('qt-arrive-critical');
            if (critical && critical.parentNode) critical.parentNode.removeChild(critical);
            if (global.SiteLoader && typeof global.SiteLoader.destroy === 'function') {
                global.SiteLoader.destroy();
            }
            return;
        }
        if (!active) cleanup({ abort: false });
    }

    function bind() {
        if (bound) return;
        bound = true;
        syncExistingResourceRegistry();
        currentDocKey = currentLocationKey();
        try {
            if (global.history) {
                if ('scrollRestoration' in global.history) {
                    global.history.scrollRestoration = 'manual';
                }
                const st =
                    global.history.state && typeof global.history.state === 'object'
                        ? global.history.state
                        : {};
                if (st.qtEntryId != null) {
                    currentEntryId = st.qtEntryId;
                    historyEntrySeq = Math.max(historyEntrySeq, Number(st.qtEntryId) || 1);
                } else {
                    currentEntryId = 1;
                    global.history.replaceState(
                        { ...st, qtEntryId: currentEntryId, url: global.location.href },
                        '',
                        global.location.href
                    );
                }
            }
        } catch (_) {
            /* ignore */
        }
        document.addEventListener('click', onClick, true);
        global.addEventListener('pagehide', () => cleanup({ abort: true }));
        global.addEventListener('pageshow', onPageShow);
        clearArriveClass();
    }

    global.SitePageTransition = {
        bind,
        go,
        isActive,
        cleanup,
        handlePopState,
        syncCurrentUrl,
        isEligibleUrl,
        isEligibleLink,
        normalizeResourceKey
    };
})(window);

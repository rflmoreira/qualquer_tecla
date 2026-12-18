/**
 * Layout público compartilhado — header, menu mobile, footer editorial, massive brand e overlay de busca.
 * Páginas devem definir window.SITE_BASE ('' na raiz) antes de carregar este script.
 */
(function (global) {
    const base = () => global.SITE_BASE || '';

    const GAMES_LINKS = [
        /* Manter sincronizado com seedCategories (parent: games) em mock-data.js */
        ['playstation', 'PlayStation'],
        ['xbox', 'Xbox'],
        ['nintendo', 'Nintendo'],
        ['pc', 'PC'],
        ['esports', 'eSports'],
        ['lancamentos', 'Lançamentos'],
        ['industria-games', 'Indústria dos Games']
    ];

    const GEEK_LINKS = [
        /* Manter sincronizado com seedCategories (parent: geek) em mock-data.js */
        ['filmes-series', 'Filmes & Séries'],
        ['anime-manga', 'Anime & Mangá'],
        ['quadrinhos', 'Quadrinhos'],
        ['marvel-dc', 'Marvel & DC'],
        ['star-wars', 'Star Wars'],
        ['ficcao-cientifica', 'Ficção Científica'],
        ['cultura-nerd', 'Cultura Nerd'],
        ['cosplay-eventos', 'Cosplay & Eventos']
    ];

    const MAIS_LINKS = [
        /* Manter sincronizado com seedCategories raiz: ciencia, cultura-digital */
        ['ciencia', 'Ciência'],
        ['cultura-digital', 'Cultura Digital']
    ];

    /** Incluído no dropdown Mais apenas em breakpoints onde Música some do topo. */
    const MAIS_LINKS_COMPACT_EXTRA = [['musica', 'Música']];

    const LOFI_STREAM_URL = 'https://live.hunter.fm/lofi_high';
    const LOFI_STATION_HASH = 'jic321Sd-de2s3d7s-S12e24s1daw2';
    const LOFI_STATIONS_API_URL = 'https://api.hunter.fm/stations';
    const LOFI_CDN_ORIGIN = 'https://cdn.hunter.fm';

    const INSTITUCIONAL = [
        ['sobre.html', 'Sobre nós', 'Sobre'],
        ['sobre-iara.html', 'Iara', 'Iara'],
        ['contato.html', 'Contato', 'Contato'],
        ['politica-editorial.html', 'Política Editorial', 'Política Editorial'],
        ['termos-de-uso.html', 'Termos de Uso', 'Termos de Uso'],
        ['politica-privacidade.html', 'Privacidade', 'Privacidade']
    ];

    function catUrl(slug) {
        return `${base()}categoria.html?slug=${encodeURIComponent(slug)}`;
    }

    function pageUrl(file) {
        return `${base()}${file}`;
    }

    function escapeHtml(value) {
        if (global.HtmlSafe && typeof global.HtmlSafe.escapeHtml === 'function') {
            return global.HtmlSafe.escapeHtml(value);
        }
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeAttr(value) {
        if (global.HtmlSafe && typeof global.HtmlSafe.escapeAttr === 'function') {
            return global.HtmlSafe.escapeAttr(value);
        }
        return escapeHtml(value).replace(/`/g, '&#96;');
    }

    function isSafeHref(href) {
        if (global.HtmlSafe && typeof global.HtmlSafe.isSafeHref === 'function') {
            return global.HtmlSafe.isSafeHref(href);
        }
        if (!href) return false;
        const trimmed = String(href).trim();
        if (trimmed.startsWith('//')) return false;
        return /^(https?:|mailto:|tel:|\/|#)/i.test(trimmed);
    }

    const DEFAULT_SITE_SETTINGS = {
        siteName: 'Qualquer Tecla',
        siteDescription: 'Para a próxima novidade, pressione Qualquer Tecla.',
        contactEmail: 'redacao@qualquertecla.com.br',
        supportUrl: 'https://buy.stripe.com/qualquer-tecla',
        supportEnabled: true
    };

    const DEFAULT_SOCIAL_LINKS = [
        { id: 'twitch', label: 'Twitch', url: 'https://www.twitch.tv', icon: 'ph-twitch-logo', enabled: true },
        { id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com', icon: 'ph-youtube-logo', enabled: true },
        { id: 'facebook', label: 'Facebook', url: 'https://www.facebook.com', icon: 'ph-facebook-logo', enabled: true },
        { id: 'instagram', label: 'Instagram', url: 'https://www.instagram.com', icon: 'ph-instagram-logo', enabled: true },
        { id: 'x', label: 'X', url: 'https://x.com', icon: 'ph-x-logo', enabled: true },
        { id: 'spotify', label: 'Spotify', url: 'https://open.spotify.com', icon: 'ph-spotify-logo', enabled: true }
    ];

    const SOCIAL_LINKS_SEED_VERSION_KEY = 'qualquer-tecla_social_links_seed';
    const SOCIAL_LINKS_SEED_VERSION = 'spotify-1';
    const SOCIAL_LINKS_SEED_ADDITIONS = ['spotify'];

    function isHttpUrl(url) {
        try {
            const parsed = new URL(String(url || '').trim());
            return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch (_) {
            return false;
        }
    }

    function filterVisibleSocials(list) {
        return (Array.isArray(list) ? list : []).filter(
            (s) => s && s.enabled !== false && isHttpUrl(s.url)
        );
    }

    const LEGACY_SITE_DESCRIPTIONS = new Set([
        'Portal de Notícias Premium',
        'Portal de Noticias Premium',
        'Portal de Notícias',
        'Portal de Noticias',
        'Tudo o que você quer saber, em qualquer tecla.'
    ]);

    const LEGACY_SITE_NAMES = new Set(['QUALQUER TECLA', 'QUALQUER TECLA']);

    function migrateLegacySiteDescription(desc) {
        const value = String(desc || '').trim();
        if (LEGACY_SITE_DESCRIPTIONS.has(value)) {
            return DEFAULT_SITE_SETTINGS.siteDescription;
        }
        return value || DEFAULT_SITE_SETTINGS.siteDescription;
    }

    function migrateLegacySiteName(name) {
        const value = String(name || '').trim();
        if (!value || LEGACY_SITE_NAMES.has(value.toLocaleUpperCase('pt-BR'))) {
            return DEFAULT_SITE_SETTINGS.siteName;
        }
        return value;
    }

    function readSiteSettingsSync() {
        try {
            const raw =
                localStorage.getItem('qualquer-tecla_site_settings') ||
                sessionStorage.getItem('qualquer-tecla_site_settings');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object') {
                    const rawSiteName = String(parsed.siteName || '').trim();
                    const siteName = brandDisplayName(migrateLegacySiteName(rawSiteName));
                    const siteDescription = migrateLegacySiteDescription(
                        parsed.siteDescription || parsed.siteDesc
                    );
                    const hasSupportUrl =
                        Object.prototype.hasOwnProperty.call(parsed, 'supportUrl') ||
                        Object.prototype.hasOwnProperty.call(parsed, 'support_url');
                    const supportUrl = hasSupportUrl
                        ? String(parsed.supportUrl || parsed.support_url || '').trim()
                        : DEFAULT_SITE_SETTINGS.supportUrl;
                    const supportEnabledRaw =
                        parsed.supportEnabled ?? parsed.support_enabled;
                    const supportEnabled =
                        supportEnabledRaw === undefined || supportEnabledRaw === null
                            ? DEFAULT_SITE_SETTINGS.supportEnabled
                            : Boolean(supportEnabledRaw);
                    const needsPersist =
                        siteName !== rawSiteName ||
                        LEGACY_SITE_DESCRIPTIONS.has(
                            String(parsed.siteDescription || parsed.siteDesc || '').trim()
                        );
                    if (needsPersist) {
                        try {
                            const next = {
                                siteName,
                                siteDesc: siteDescription,
                                siteDescription,
                                contactEmail:
                                    String(parsed.contactEmail || '').trim() ||
                                    DEFAULT_SITE_SETTINGS.contactEmail,
                                supportUrl,
                                supportEnabled
                            };
                            const json = JSON.stringify(next);
                            localStorage.setItem('qualquer-tecla_site_settings', json);
                            sessionStorage.setItem('qualquer-tecla_site_settings', json);
                        } catch (_) {
                            /* ignore */
                        }
                    }
                    return {
                        siteName,
                        siteDescription,
                        contactEmail:
                            String(parsed.contactEmail || '').trim() ||
                            DEFAULT_SITE_SETTINGS.contactEmail,
                        supportUrl,
                        supportEnabled
                    };
                }
            }
        } catch (_) {
            /* ignore */
        }
        return { ...DEFAULT_SITE_SETTINGS };
    }

    function resolveSupportUrl(settings) {
        const s = settings && typeof settings === 'object' ? settings : readSiteSettingsSync();
        const enabled = s.supportEnabled !== false;
        const url = String(s.supportUrl || '').trim();
        if (!enabled || !isHttpUrl(url)) return '';
        return url;
    }

    function supportMenuSectionHtml(url) {
        if (!url) return '';
        return `
      <div class="mobile-menu-section mobile-menu-support">
        <button type="button" class="mobile-menu-support-link" data-support-open aria-haspopup="dialog">
          <i class="ph ph-coffee" aria-hidden="true"></i>
          <span>Me pague um café</span>
        </button>
      </div>`;
    }

    /* BR Code EMV estático (chave EVP) — mesmo payload gravado em assets/img/brand/qt-pix-cafe.svg */
    const PIX_CAFE_PAYLOAD =
        '00020101021126580014br.gov.bcb.pix013656b6b653-4999-4160-838a-7173235fa97e' +
        '5204000053039865802BR5914Qualquer Tecla6009SAO PAULO62070503***6304CB8F';

    let pixModalEl = null;
    let pixFocusReturn = null;
    let pixCopyTimer = null;
    let pixCloseTimer = null;

    function pixModalMarkup() {
        const qrSrc = `${base()}assets/img/brand/qt-pix-cafe.svg`;
        return `
<div class="pix-modal" role="dialog" aria-modal="true" aria-labelledby="pixModalTitle" tabindex="-1">
  <div class="pix-modal-deco" aria-hidden="true"><i class="ph-fill ph-coffee"></i></div>
  <button type="button" class="pix-modal-close" data-pix-close aria-label="Fechar">
    <i class="ph ph-x" aria-hidden="true"></i>
  </button>
  <div class="pix-modal-scroll">
    <h2 class="pix-modal-title font-editorial" id="pixModalTitle">Me pague um café e ajude a manter o Qualquer Tecla no ar.</h2>
    <div class="pix-modal-qr">
      <img src="${escapeAttr(qrSrc)}" alt="QR Code Pix para pagar um café ao Qualquer Tecla" width="216" height="216" decoding="async">
    </div>
    <p class="pix-modal-hint"><i class="ph ph-qr-code" aria-hidden="true"></i>Escaneie com o app do seu banco</p>
    <button type="button" class="btn btn-gold pix-modal-copy" data-pix-copy>
      <i class="ph ph-copy" aria-hidden="true"></i><span>Copiar código Pix</span>
    </button>
  </div>
</div>`;
    }

    function resetPixCopyFeedback() {
        if (pixCopyTimer) {
            clearTimeout(pixCopyTimer);
            pixCopyTimer = null;
        }
        const btn = pixModalEl && pixModalEl.querySelector('[data-pix-copy]');
        if (!btn) return;
        btn.classList.remove('is-copied');
        const icon = btn.querySelector('i');
        if (icon) icon.className = 'ph ph-copy';
        const label = btn.querySelector('span');
        if (label) label.textContent = 'Copiar código Pix';
    }

    async function copyPixCode(btn) {
        let ok = false;
        try {
            await navigator.clipboard.writeText(PIX_CAFE_PAYLOAD);
            ok = true;
        } catch (_) {
            try {
                const ta = document.createElement('textarea');
                ta.value = PIX_CAFE_PAYLOAD;
                ta.setAttribute('readonly', '');
                ta.style.position = 'fixed';
                ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                ok = document.execCommand('copy');
                ta.remove();
            } catch (_) {
                ok = false;
            }
        }
        btn.classList.toggle('is-copied', ok);
        const icon = btn.querySelector('i');
        if (icon) icon.className = ok ? 'ph ph-check' : 'ph ph-warning';
        const label = btn.querySelector('span');
        if (label) label.textContent = ok ? 'Código copiado!' : 'Não foi possível copiar';
        if (pixCopyTimer) clearTimeout(pixCopyTimer);
        pixCopyTimer = setTimeout(resetPixCopyFeedback, 2400);
    }

    function ensurePixModal() {
        if (pixModalEl && pixModalEl.isConnected) return pixModalEl;
        const root = document.createElement('div');
        root.className = 'pix-modal-overlay';
        root.id = 'supportPixRoot';
        root.hidden = true;
        root.innerHTML = pixModalMarkup();
        document.body.appendChild(root);
        pixModalEl = root;

        root.addEventListener('click', (e) => {
            if (e.target === root) {
                closePixModal();
                return;
            }
            if (e.target.closest('[data-pix-close]')) {
                closePixModal();
                return;
            }
            const copyBtn = e.target.closest('[data-pix-copy]');
            if (copyBtn) copyPixCode(copyBtn);
        });

        /* keydown no document: o blur-on-pointer pode mover o foco para fora do modal */
        document.addEventListener('keydown', (e) => {
            if (!pixModalEl || pixModalEl.hidden || !pixModalEl.classList.contains('active')) return;
            if (e.key === 'Escape') {
                e.preventDefault();
                closePixModal();
                return;
            }
            if (e.key !== 'Tab') return;
            const focusables = Array.from(
                root.querySelectorAll('button:not([disabled])')
            );
            if (!focusables.length) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey) {
                if (document.activeElement === first || !root.contains(document.activeElement)) {
                    e.preventDefault();
                    last.focus();
                }
            } else if (document.activeElement === last || !root.contains(document.activeElement)) {
                e.preventDefault();
                first.focus();
            }
        });

        return root;
    }

    function openPixModal() {
        const el = ensurePixModal();
        if (pixCloseTimer) {
            clearTimeout(pixCloseTimer);
            pixCloseTimer = null;
        }
        if (!el.hidden && el.classList.contains('active')) return;
        pixFocusReturn = document.activeElement;
        resetPixCopyFeedback();
        el.hidden = false;
        void el.offsetWidth;
        el.classList.add('active');
        document.documentElement.classList.add('pix-modal-open');
        if (global.SiteScrollbar && typeof global.SiteScrollbar.refresh === 'function') {
            global.SiteScrollbar.refresh();
        }
        const panel = el.querySelector('.pix-modal');
        requestAnimationFrame(() => {
            if (panel) panel.focus({ preventScroll: true });
        });
    }

    function closePixModal() {
        const el = pixModalEl;
        if (!el || el.hidden) return;
        el.classList.remove('active');
        document.documentElement.classList.remove('pix-modal-open');
        resetPixCopyFeedback();
        const reduce =
            typeof matchMedia === 'function' &&
            matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (pixCloseTimer) clearTimeout(pixCloseTimer);
        pixCloseTimer = setTimeout(() => {
            el.hidden = true;
            pixCloseTimer = null;
        }, reduce ? 0 : 220);
        let target = pixFocusReturn;
        if (target && target.closest && target.closest('#mobileMenu')) {
            target = document.querySelector('.main-header-menu-btn');
        }
        if (target && typeof target.focus === 'function') {
            try {
                target.focus({ preventScroll: true });
            } catch (_) {
                /* ignore */
            }
        }
        pixFocusReturn = null;
    }

    function bindSupportPixModal() {
        if (document.documentElement.dataset.supportPixBound === '1') return;
        document.documentElement.dataset.supportPixBound = '1';
        document.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-support-open]');
            if (!btn) return;
            e.preventDefault();
            closeMobileMenuThen(openPixModal);
        });
    }

    function applySupportLinkToDom(settings) {
        const nav = document.querySelector('#mobileMenu .mobile-menu-nav');
        if (!nav) return;
        const url = resolveSupportUrl(settings);
        const existing = nav.querySelector('.mobile-menu-support');
        if (!url) {
            if (existing) existing.remove();
            return;
        }
        const html = supportMenuSectionHtml(url).trim();
        if (existing) {
            existing.outerHTML = html;
            return;
        }
        const meta = nav.querySelector('.mobile-menu-meta');
        if (meta) {
            meta.insertAdjacentHTML('afterend', html);
        } else {
            nav.insertAdjacentHTML('beforeend', html);
        }
    }

    /** Nome da marca para prosa: Title Case (ex.: Qualquer Tecla). */
    function brandDisplayName(name) {
        const raw =
            String(name || DEFAULT_SITE_SETTINGS.siteName).trim() ||
            DEFAULT_SITE_SETTINGS.siteName;
        return raw
            .toLocaleLowerCase('pt-BR')
            .split(/\s+/)
            .filter(Boolean)
            .map((word) => word.charAt(0).toLocaleUpperCase('pt-BR') + word.slice(1))
            .join(' ');
    }

    /** Partes do lockup visual: lead minúsculo + mark em caixa alta (ex.: qualquer / TECLA). */
    function brandLockupParts(name) {
        const words = brandDisplayName(name)
            .split(/\s+/)
            .filter(Boolean);
        if (words.length >= 2) {
            return {
                lead: words
                    .slice(0, -1)
                    .join(' ')
                    .toLocaleLowerCase('pt-BR'),
                mark: words[words.length - 1].toLocaleUpperCase('pt-BR')
            };
        }
        if (words.length === 1) {
            return { lead: '', mark: words[0].toLocaleUpperCase('pt-BR') };
        }
        return { lead: 'qualquer', mark: 'TECLA' };
    }

    /** String visual do lockup (watermarks, massive): "qualquer TECLA". */
    function brandLockupText(name) {
        const { lead, mark } = brandLockupParts(name);
        return lead ? `${lead} ${mark}` : mark;
    }

    /**
     * Lockup do massive brand: caixa alta + espaço normal entre palavras.
     * (word-spacing CSS/canvas só age em U+0020 — thin/hair space ignoram o token.)
     */
    function brandLockupTextMassive(name) {
        const { lead, mark } = brandLockupParts(name);
        const leadUp = lead ? lead.toLocaleUpperCase('pt-BR') : '';
        const markUp = mark.toLocaleUpperCase('pt-BR');
        return leadUp ? `${leadUp} ${markUp}` : markUp;
    }

    /** Logo do header: keycap PNG gerada + base WebGL (somente o logotipo, sem wordmark). */
    function headerBrandLogoHtml(name) {
        const assetBase = base();
        const v = '20261209mustard5';
        const tex = `${assetBase}assets/img/brand/qt-keycap-top.png?v=${v}`;
        const fallback = `${assetBase}assets/img/brand/qt-keycap-fallback.png?v=${v}`;
        const prose = brandDisplayName(name);
        return (
            `<span class="main-header-logo-keycap" aria-hidden="true" ` +
            `data-keycap-texture="${tex}">` +
            `<img class="qt-keycap-fallback" src="${fallback}" alt="" width="64" height="64" decoding="async">` +
            `<canvas class="qt-keycap-canvas" aria-hidden="true"></canvas>` +
            `</span>` +
            `<span class="visually-hidden">${escapeHtml(prose)}</span>`
        );
    }

    /** Lockup tipográfico do footer: QUALQUER + TECLA em caixa alta. */
    function footerWordmarkHtml(name) {
        const { lead, mark } = brandLockupParts(name);
        const leadUp = lead ? lead.toLocaleUpperCase('pt-BR') : '';
        const markUp = mark.toLocaleUpperCase('pt-BR');
        const leadHtml = leadUp
            ? `<span class="brand-word brand-word--lead">${escapeHtml(leadUp)}</span>`
            : '';
        return (
            `<span class="qt-footer-wordmark" aria-hidden="true">` +
            `${leadHtml}<span class="brand-word brand-word--mark">${escapeHtml(markUp)}</span>` +
            `</span>`
        );
    }

    /** Logo do footer: keycap + wordmark tipográfico integrado. */
    function footerBrandLogoHtml(name) {
        const assetBase = base();
        const v = '20261209mustard5';
        const tex = `${assetBase}assets/img/brand/qt-keycap-top.png?v=${v}`;
        const fallback = `${assetBase}assets/img/brand/qt-keycap-fallback.png?v=${v}`;
        const prose = brandDisplayName(name);
        return (
            `<span class="main-header-logo-keycap" aria-hidden="true" ` +
            `data-keycap-texture="${tex}">` +
            `<img class="qt-keycap-fallback" src="${fallback}" alt="" width="64" height="64" decoding="async">` +
            `<canvas class="qt-keycap-canvas" aria-hidden="true"></canvas>` +
            `</span>` +
            footerWordmarkHtml(name) +
            `<span class="visually-hidden">${escapeHtml(prose)}</span>`
        );
    }

    function syncFooterWordmark(el, name) {
        const { lead, mark } = brandLockupParts(name);
        const leadUp = lead ? lead.toLocaleUpperCase('pt-BR') : '';
        const markUp = mark.toLocaleUpperCase('pt-BR');
        let wm = el.querySelector('.qt-footer-wordmark');
        if (!wm) {
            wm = document.createElement('span');
            wm.className = 'qt-footer-wordmark';
            wm.setAttribute('aria-hidden', 'true');
            const keycap = el.querySelector('.main-header-logo-keycap');
            if (keycap && keycap.nextSibling) {
                el.insertBefore(wm, keycap.nextSibling);
            } else if (keycap) {
                keycap.after(wm);
            } else {
                el.appendChild(wm);
            }
        }
        let leadEl = wm.querySelector('.brand-word--lead');
        let markEl = wm.querySelector('.brand-word--mark');
        if (leadUp) {
            if (!leadEl) {
                leadEl = document.createElement('span');
                leadEl.className = 'brand-word brand-word--lead';
                wm.insertBefore(leadEl, markEl || null);
            }
            leadEl.textContent = leadUp;
            leadEl.hidden = false;
        } else if (leadEl) {
            leadEl.remove();
        }
        if (!markEl) {
            markEl = document.createElement('span');
            markEl.className = 'brand-word brand-word--mark';
            wm.appendChild(markEl);
        }
        markEl.textContent = markUp;
    }

    function bindHeaderKeycapLogo() {
        if (global.KeycapLogo && typeof global.KeycapLogo.bind === 'function') {
            global.KeycapLogo.bind(document);
        }
    }

    /**
     * Completa a lista persistida com as redes novas do seed, enquanto a flag de
     * versão não estiver marcada. Só afeta a renderização: quem persiste é o
     * MockData/admin, então uma remoção feita no admin continua valendo.
     */
    function mergeSeedSocialAdditions(list) {
        try {
            if (localStorage.getItem(SOCIAL_LINKS_SEED_VERSION_KEY) === SOCIAL_LINKS_SEED_VERSION) {
                return list;
            }
        } catch (_) {
            return list;
        }
        const ids = new Set(list.map((item) => item && item.id));
        const missing = DEFAULT_SOCIAL_LINKS.filter(
            (item) => SOCIAL_LINKS_SEED_ADDITIONS.includes(item.id) && !ids.has(item.id)
        );
        return missing.length ? list.concat(missing) : list;
    }

    function readSocialLinksSync() {
        try {
            const raw =
                localStorage.getItem('qualquer-tecla_social_links') ||
                sessionStorage.getItem('qualquer-tecla_social_links');
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length) {
                    return filterVisibleSocials(mergeSeedSocialAdditions(parsed));
                }
            }
        } catch (_) {
            /* ignore */
        }
        return filterVisibleSocials(DEFAULT_SOCIAL_LINKS);
    }

    function renderSocialButtons(links, options = {}) {
        const className = String(options.className || 'footer-social-btn').trim();
        const limit = Number.isFinite(options.limit) ? options.limit : null;
        let list = Array.isArray(links) ? links : [];
        if (limit != null && limit >= 0) list = list.slice(0, limit);
        return list
            .map((item) => {
                const label = escapeAttr(item.label || 'Rede social');
                let rawUrl = String(item.url || '#').trim();
                if (!isSafeHref(rawUrl)) rawUrl = '#';
                const url = escapeAttr(rawUrl);
                const icon = escapeAttr(item.icon || 'ph-link');
                return (
                    `<a href="${url}" class="${className}" aria-label="${label}" ` +
                    `rel="noopener noreferrer" target="_blank">` +
                    `<i class="ph ${icon}" aria-hidden="true"></i></a>`
                );
            })
            .join('');
    }

    function socialConnectBlock(links, { titleTag, titleClass, iconsClass, wrapperClass }) {
        const buttons = renderSocialButtons(links);
        if (!buttons) return '';
        const title = titleTag === 'h6'
            ? `<h6 class="${titleClass}">Conecte-se</h6>`
            : `<h5 class="${titleClass}">Conecte-se</h5>`;
        const inner = `${title}<div class="${iconsClass}">${buttons}</div>`;
        if (wrapperClass) {
            return `<div class="${wrapperClass}">${inner}</div>`;
        }
        return inner;
    }

    function applySocialLinksToDom(links) {
        const visible = filterVisibleSocials(
            Array.isArray(links) ? links : readSocialLinksSync()
        );

        const mobileWrapper = document.querySelector('.mobile-socials-wrapper');
        if (mobileWrapper) {
            const connectHost = mobileWrapper.querySelector('.mobile-socials-connect');
            const html = socialConnectBlock(visible, {
                titleTag: 'h6',
                titleClass: 'mobile-menu-connect-title',
                iconsClass: 'mobile-menu-socials'
            });
            if (connectHost) {
                connectHost.hidden = !html;
                connectHost.innerHTML = html;
                mobileWrapper.hidden = false;
            } else if (html) {
                mobileWrapper.hidden = false;
                mobileWrapper.innerHTML = html;
            } else {
                mobileWrapper.hidden = true;
                mobileWrapper.innerHTML = '';
            }
        }

        const footerConnect = document.querySelector('.qt-footer-col--connect');
        const footerSocials = document.querySelector('.qt-footer-socials-host');
        if (footerSocials) {
            const buttons = renderSocialButtons(visible);
            if (buttons) {
                if (footerConnect) footerConnect.hidden = false;
                footerSocials.hidden = false;
                footerSocials.innerHTML = buttons;
            } else {
                if (footerConnect) footerConnect.hidden = true;
                footerSocials.hidden = true;
                footerSocials.innerHTML = '';
            }
        }
    }

    async function refreshSocialLinksFromApi() {
        if (!global.API || typeof global.API.getSiteSettings !== 'function') {
            if (!global.API || typeof global.API.getSocialLinks !== 'function') return;
            if (!global.API.isRemoteEnabled || !global.API.isRemoteEnabled()) return;
            try {
                const links = await global.API.getSocialLinks();
                applySocialLinksToDom(links);
            } catch (err) {
                console.error('[Layout] Redes sociais:', err);
            }
            return;
        }
        if (!global.API.isRemoteEnabled || !global.API.isRemoteEnabled()) return;
        try {
            const settings = await global.API.getSiteSettings();
            applySiteIdentityToDom(settings);
            applySocialLinksToDom(settings.socialLinks);
        } catch (err) {
            console.error('[Layout] Configurações do site:', err);
        }
    }

    function applySiteIdentityToDom(settings) {
        const s = settings && typeof settings === 'object' ? settings : readSiteSettingsSync();
        const name = brandDisplayName(s.siteName);
        const lockup = brandLockupText(s.siteName);
        const email =
            String(s.contactEmail || '').trim() || DEFAULT_SITE_SETTINGS.contactEmail;

        let keycapRemounted = false;
        document.querySelectorAll('.main-header-logo, .mobile-menu-logo, .qt-footer-brand-link').forEach((el) => {
            const isFooter = el.classList.contains('qt-footer-brand-link');
            const withWordmark =
                isFooter || el.classList.contains('mobile-menu-logo');
            const legacyWordmark = el.querySelector('.main-header-logo-wordmark');
            if (legacyWordmark) {
                legacyWordmark.remove();
            }
            const keycap = el.querySelector('.main-header-logo-keycap');
            if (keycap) {
                let sr = el.querySelector('.visually-hidden');
                if (!sr) {
                    sr = document.createElement('span');
                    sr.className = 'visually-hidden';
                    el.appendChild(sr);
                }
                sr.textContent = name;
                if (withWordmark) {
                    syncFooterWordmark(el, s.siteName);
                }
            } else {
                el.innerHTML = withWordmark
                    ? footerBrandLogoHtml(s.siteName)
                    : headerBrandLogoHtml(s.siteName);
                keycapRemounted = true;
            }
            el.setAttribute('aria-label', name);
        });
        if (keycapRemounted) {
            bindHeaderKeycapLogo();
        }

        document.querySelectorAll('[data-site-description]').forEach((el) => {
            el.textContent =
                String(s.siteDescription || '').trim() || DEFAULT_SITE_SETTINGS.siteDescription;
        });

        document.querySelectorAll('.mobile-menu-watermark:not(.comments-watermark)').forEach((el) => {
            el.textContent = lockup;
        });

        document.querySelectorAll('.massive-brand-text').forEach((el) => {
            const massiveLockup = brandLockupTextMassive(s.siteName);
            el.setAttribute('data-text', massiveLockup);
            el.setAttribute('aria-label', name);
            if (el.classList.contains('is-liquid-static')) {
                if (
                    global.QualquerTeclaMassiveBrand &&
                    typeof global.QualquerTeclaMassiveBrand.layoutStatic === 'function'
                ) {
                    global.QualquerTeclaMassiveBrand.layoutStatic(el);
                }
                return;
            }
            const inst = el.__liquidInstance;
            if (inst && !inst.destroyed && inst.active && inst.material && inst.material.uniforms) {
                if (inst.text !== massiveLockup) {
                    inst.text = massiveLockup;
                    try {
                        const oldTexture = inst.material.uniforms.uTexture.value;
                        inst.material.uniforms.uTexture.value = inst.createTextTexture();
                        if (oldTexture && typeof oldTexture.dispose === 'function') oldTexture.dispose();
                    } catch (_) {
                        /* ignore */
                    }
                }
            }
        });

        /* Home watermark only — não sobrescreve editoria do artigo/categoria */
        document.querySelectorAll('.category-header').forEach((header) => {
            if (header.getAttribute('data-watermark') === 'editorial') return;
            header.querySelectorAll('.category-title').forEach((el) => {
                el.textContent = lockup;
            });
        });

        document.querySelectorAll('[data-site-email]').forEach((el) => {
            if (el.tagName === 'A') {
                el.setAttribute('href', `mailto:${email}`);
                el.textContent = email;
            } else {
                el.textContent = email;
            }
        });

        document.querySelectorAll('[data-site-name]').forEach((el) => {
            el.textContent = name;
        });

        applySupportLinkToDom(s);
    }

    function dropdownItems(items, options = {}) {
        const itemClass = String(options.itemClass || '').trim();
        return items
            .map(([slug, label]) => {
                const liClass = itemClass ? ` class="${itemClass}"` : '';
                return `<li${liClass}><a class="dropdown-item" href="${catUrl(slug)}">${label}</a></li>`;
            })
            .join('');
    }

    function renderHeader() {
        const root = document.getElementById('app-header');
        if (!root) return;
        const settings = readSiteSettingsSync();
        const brandLabel = escapeAttr(brandDisplayName(settings.siteName));
        const newsletterHref = `${pageUrl('index.html')}#newsletter-form`;

        root.innerHTML = `
<header class="main-header">
  <div class="main-header-masthead">
    <div class="main-header-inner main-header-inner--masthead">
      <div class="main-header-cluster main-header-cluster--start">
        <button type="button" class="main-header-icon main-header-menu-btn" data-bs-toggle="offcanvas" data-bs-target="#mobileMenu" aria-controls="mobileMenu" aria-expanded="false" aria-label="Abrir menu">
          <span class="main-header-burger" aria-hidden="true"><span></span><span></span><span></span></span>
        </button>
        <a href="${newsletterHref}" class="main-header-news-cta">
          <span class="main-header-news-cta-label">Receba destaques</span>
          <i class="ph ph-envelope-simple" aria-hidden="true"></i>
        </a>
      </div>
      <div class="main-header-cluster main-header-cluster--brand">
        <a href="${pageUrl('index.html')}" class="logo main-header-logo" aria-label="${brandLabel}">${headerBrandLogoHtml(settings.siteName)}</a>
      </div>
      <div class="main-header-cluster main-header-cluster--end">
        <button type="button" class="main-header-icon" onclick="toggleSearch(event)" aria-label="Abrir busca" aria-controls="searchOverlay" aria-expanded="false" id="searchOpenBtn">
          <i class="ph ph-magnifying-glass" aria-hidden="true"></i>
        </button>
      </div>
    </div>
  </div>
  <nav class="main-header-subnav" aria-label="Editorias">
    <div class="main-header-inner main-header-inner--subnav">
      <ul class="main-header-subnav-list">
        <li class="main-header-item main-header-item--link">
          <a href="${catUrl('tech')}" class="main-header-link">Tech</a>
        </li>
        <li class="main-header-item main-header-item--link">
          <a href="${catUrl('ia')}" class="main-header-link">IA</a>
        </li>
        <li class="main-header-item main-header-item--link dropdown">
          <button type="button" class="main-header-link dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false" aria-haspopup="true" id="dropdownGames">Games<i class="ph ph-plus main-header-chevron" aria-hidden="true"></i></button>
          <ul class="dropdown-menu" aria-labelledby="dropdownGames">${dropdownItems(GAMES_LINKS)}</ul>
        </li>
        <li class="main-header-item main-header-item--link dropdown">
          <button type="button" class="main-header-link dropdown-toggle" data-bs-toggle="dropdown" aria-expanded="false" aria-haspopup="true" id="dropdownGeek">Geek<i class="ph ph-plus main-header-chevron" aria-hidden="true"></i></button>
          <ul class="dropdown-menu" aria-labelledby="dropdownGeek">${dropdownItems(GEEK_LINKS)}</ul>
        </li>
        <li class="main-header-item main-header-item--link">
          <a href="${catUrl('ciencia')}" class="main-header-link">Ciência</a>
        </li>
        <li class="main-header-item main-header-item--link main-header-item--cultura">
          <a href="${catUrl('cultura-digital')}" class="main-header-link">Cultura Digital</a>
        </li>
        <li class="main-header-item main-header-item--link main-header-item--musica">
          <a href="${catUrl('musica')}" class="main-header-link">Música</a>
        </li>

      </ul>
    </div>
  </nav>
</header>`;
    }

    function collapseLinks(items) {
        return items
            .map(
                ([slug, label]) =>
                    `<a href="${catUrl(slug)}" class="mobile-menu-sublink">${label}</a>`
            )
            .join('');
    }

    function expandToggle(id, label) {
        return `
<button type="button" class="mobile-menu-item mobile-menu-item--toggle" data-bs-toggle="collapse" data-bs-target="#${id}" aria-expanded="false" aria-controls="${id}">
  <span class="mobile-menu-item-label">${label}</span>
  <span class="mobile-menu-plus" aria-hidden="true">
    <i class="ph ph-plus mobile-menu-plus-icon"></i>
  </span>
</button>`;
    }

    const LOFI_RING_HTML =
        '<svg class="iara-auto-next-ring" viewBox="0 0 44 44" width="44" height="44" aria-hidden="true" focusable="false">' +
        '<circle class="iara-auto-next-ring__track" cx="22" cy="22" r="20.75" fill="none" />' +
        '<circle class="iara-auto-next-ring__prog" cx="22" cy="22" r="20.75" fill="none" pathLength="100" />' +
        '</svg>';

    function mobileLofiPlayerHtml() {
        return `
<section class="mobile-lofi-player" id="mobileLofiPlayer" aria-label="Player de música Canal Lo-Fi">
  <img src="" class="iara-player-mini__bg-cover" id="mobileLofiBgCover" alt="" aria-hidden="true" hidden>
  <div class="mobile-lofi-player__progress" aria-hidden="true">
    <div class="mobile-lofi-player__progress-track">
      <div class="mobile-lofi-player__progress-fill" id="mobileLofiProgressFill"></div>
    </div>
  </div>
  <div class="mobile-lofi-player__body">
    <div class="iara-player-mini__top">
      <div class="iara-player-mini__info" id="mobileLofiInfo">
        <div class="iara-player-mini__title" id="mobileLofiTitle">Canal Lo-Fi</div>
        <div class="iara-player-mini__author" id="mobileLofiStatus">Rádio Lo-Fi</div>
      </div>
      <div class="iara-player-mini__controls mobile-lofi-player__controls">
        <span class="mobile-lofi-player__live-label" id="mobileLofiLiveLabel" hidden>Ao vivo</span>
        <button type="button" class="iara-player-mini__play-circle mobile-lofi-player__play" id="mobileLofiPlay" aria-label="Reproduzir Canal Lo-Fi" aria-pressed="false">
          <span class="mobile-lofi-player__icon-circle" aria-hidden="true">
            <i class="ph-fill ph-circle"></i>
            <i class="ph-fill ph-speaker-slash" data-lofi-audio-icon></i>
          </span>
        </button>
      </div>
    </div>
  </div>
</section>`;
    }

    function renderMobileMenu() {
        const root = document.getElementById('app-mobile-menu');
        if (!root) return;

        const settings = readSiteSettingsSync();
        const name = brandDisplayName(settings.siteName);

        const inst = INSTITUCIONAL.map(
            ([file, label]) =>
                `<a href="${pageUrl(file)}" class="mobile-menu-item mobile-menu-item--meta">${label}</a>`
        ).join('');

        const initialSocialsHtml = socialConnectBlock(readSocialLinksSync(), {
            titleTag: 'h6',
            titleClass: 'mobile-menu-connect-title',
            iconsClass: 'mobile-menu-socials'
        });

        root.innerHTML = `
<div class="offcanvas offcanvas-start mobile-menu-offcanvas mobile-menu-offcanvas--nav" tabindex="-1" id="mobileMenu" aria-labelledby="mobileMenuLabel">
  <div class="mobile-menu-watermark" aria-hidden="true">${escapeHtml(name)}</div>

  <div class="mobile-menu-top">
    <div class="mobile-menu-header">
      <a href="${pageUrl('index.html')}" class="logo mobile-menu-logo" id="mobileMenuLabel" aria-label="${escapeAttr(brandDisplayName(settings.siteName))}">${footerBrandLogoHtml(settings.siteName)}</a>
      <button type="button" class="mobile-menu-close" data-bs-dismiss="offcanvas" aria-label="Fechar menu">
        <i class="ph ph-x" aria-hidden="true"></i>
      </button>
    </div>
    <form action="${pageUrl('busca.html')}" method="get" class="mobile-search-form" role="search">
      <label for="mobileSearchInput" class="visually-hidden">Buscar no site</label>
      <div class="mobile-search-field">
        <button type="submit" class="mobile-search-submit" aria-label="Buscar">
          <i class="ph ph-magnifying-glass" aria-hidden="true"></i>
        </button>
        <input type="search" name="q" id="mobileSearchInput" class="mobile-search-input" placeholder="O que você procura?" autocomplete="off" enterkeyhint="search" inputmode="search">
        <button type="button" class="mobile-search-clear" id="mobileSearchClear" hidden aria-label="Limpar busca">
          <i class="ph ph-eraser" aria-hidden="true"></i>
        </button>
      </div>
    </form>
    <div class="mobile-theme-switch" role="group" aria-label="Tema do site">
      <button type="button" class="btn btn-outline-gold mobile-theme-btn" data-theme-set="light">
        <svg class="mobile-theme-icon mobile-theme-icon--sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <circle cx="12" cy="12" r="4"></circle>
          <path class="mobile-theme-sun-ray" style="--ray-i: 1" d="M12 2v2"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 2" d="m19.07 4.93-1.41 1.41"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 3" d="M20 12h2"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 4" d="m17.66 17.66 1.41 1.41"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 5" d="M12 20v2"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 6" d="m6.34 17.66-1.41 1.41"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 7" d="M2 12h2"></path>
          <path class="mobile-theme-sun-ray" style="--ray-i: 8" d="m4.93 4.93 1.41 1.41"></path>
        </svg>
        <span>Claro</span>
      </button>
      <button type="button" class="btn btn-outline-gold mobile-theme-btn" data-theme-set="dark">
        <svg class="mobile-theme-icon mobile-theme-icon--moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"></path>
        </svg>
        <span>Escuro</span>
      </button>
    </div>
  </div>

  <div class="offcanvas-body mobile-menu-body p-0 d-flex flex-column">
    <nav class="mobile-menu-nav" aria-label="Navegação">
      <div class="mobile-menu-section">
        <h2 class="mobile-menu-section-title">Editorias</h2>
        <div class="mobile-menu-primary">
          <a href="${catUrl('tech')}" class="mobile-menu-item">Tech</a>
          <a href="${catUrl('ia')}" class="mobile-menu-item">IA</a>
          ${expandToggle('collapseGames', 'Games')}
          <div class="collapse" id="collapseGames"><div class="mobile-menu-subnav">${collapseLinks(GAMES_LINKS)}</div></div>
          ${expandToggle('collapseGeek', 'Geek')}
          <div class="collapse" id="collapseGeek"><div class="mobile-menu-subnav">${collapseLinks(GEEK_LINKS)}</div></div>
          <a href="${catUrl('ciencia')}" class="mobile-menu-item">Ciência</a>
          <a href="${catUrl('cultura-digital')}" class="mobile-menu-item">Cultura Digital</a>
          <a href="${catUrl('musica')}" class="mobile-menu-item">Música</a>
        </div>
      </div>
      <div class="mobile-menu-section mobile-menu-meta">
        <h2 class="mobile-menu-section-title">Institucional</h2>
        <div class="mobile-menu-meta-links">${inst}</div>
      </div>
      ${supportMenuSectionHtml(resolveSupportUrl(settings))}
    </nav>
    <div class="mobile-socials-wrapper">
      <div class="mobile-socials-connect"${initialSocialsHtml ? '' : ' hidden'}>
        ${initialSocialsHtml}
      </div>
      ${mobileLofiPlayerHtml()}
    </div>
  </div>
</div>`;
        bindMobileMenuMotion();
        bindMobileMenuNavigation();
        bindSearchInputClear();
        bindMobileThemeSwitch();
        bindMobileLofiPlayer();
    }

    let lofiAudio = null;
    let lofiState = 'idle'; // 'idle' | 'loading' | 'playing' | 'error'
    let lofiIntentionallyPaused = false;
    let lofiConflictBound = false;
    let lofiStationHash = LOFI_STATION_HASH;
    let lofiMeta = {
        stationName: 'O Canal Lo-Fi',
        trackTitle: '',
        artist: '',
        coverUrl: '',
        stationThumbUrl: '',
        startedAtMs: 0,
        endsAtMs: 0,
        fetchedAtMs: 0
    };
    let lofiMetaInFlight = false;
    let lofiRefreshTimer = null;
    let lofiProgressTimer = null;

    function safeHunterThumbUrl(rawUrl) {
        const val = String(rawUrl || '').trim();
        if (!val) return '';
        try {
            const parsed = new URL(val);
            if (parsed.protocol === 'https:' && parsed.origin === LOFI_CDN_ORIGIN) {
                return parsed.href;
            }
        } catch (_) {}
        return '';
    }

    function buildLofiMusicThumbUrl(hashThumb) {
        const clean = String(hashThumb || '').trim();
        if (!clean || !/^[A-Za-z0-9_-]+$/.test(clean)) return '';
        return `${LOFI_CDN_ORIGIN}/image/thumb/music/${encodeURIComponent(clean)}/300x300ht.jpg`;
    }

    function formatLofiArtists(now) {
        if (!now || typeof now !== 'object') return '';
        const singers = Array.isArray(now.singers)
            ? now.singers.map((s) => String(s || '').trim()).filter(Boolean)
            : [];
        const feats = Array.isArray(now.feats)
            ? now.feats.map((s) => String(s || '').trim()).filter(Boolean)
            : [];
        if (!singers.length && !feats.length) return '';
        if (singers.length && feats.length) {
            return `${singers.join(', ')} feat. ${feats.join(', ')}`;
        }
        return (singers.length ? singers : feats).join(', ');
    }

    function updateLofiMediaSession() {
        if (lofiState !== 'playing' || !('mediaSession' in navigator)) return;
        try {
            if (typeof global.MediaMetadata === 'function') {
                const cover = lofiMeta.coverUrl || lofiMeta.stationThumbUrl;
                const metaInit = {
                    title: lofiMeta.trackTitle || 'Canal Lo-Fi',
                    artist: lofiMeta.artist || 'Qualquer Tecla',
                    album: lofiMeta.stationName || 'Canal Lo-Fi'
                };
                if (cover) {
                    metaInit.artwork = [{ src: cover, sizes: '300x300', type: 'image/jpeg' }];
                }
                navigator.mediaSession.metadata = new global.MediaMetadata(metaInit);
            }
            navigator.mediaSession.playbackState = 'playing';
            if (typeof navigator.mediaSession.setActionHandler === 'function') {
                ['nexttrack', 'previoustrack', 'seekto'].forEach((action) => {
                    try {
                        navigator.mediaSession.setActionHandler(action, null);
                    } catch (_) {}
                });
                navigator.mediaSession.setActionHandler('play', () => startLofiPlayback(syncMobileLofiUi));
                navigator.mediaSession.setActionHandler('pause', () => stopLofiPlayback(syncMobileLofiUi));
                navigator.mediaSession.setActionHandler('stop', () => stopLofiPlayback(syncMobileLofiUi));
            }
        } catch (_) {}
    }

    function syncMobileLofiProgress() {
        const fill = document.getElementById('mobileLofiProgressFill');
        if (!fill) return;
        if (lofiState === 'loading' || lofiState === 'error') {
            fill.style.width = '';
            return;
        }
        if (lofiState !== 'playing') {
            fill.style.width = '0%';
            return;
        }
        const start = lofiMeta.startedAtMs;
        const end = lofiMeta.endsAtMs;
        if (start > 0 && end > start) {
            const pct = Math.max(0, Math.min(100, ((Date.now() - start) / (end - start)) * 100));
            fill.style.width = `${pct.toFixed(1)}%`;
        } else {
            fill.style.width = '100%';
        }
    }

    function syncLofiTimers() {
        if (lofiProgressTimer) {
            clearInterval(lofiProgressTimer);
            lofiProgressTimer = null;
        }
        if (lofiState === 'playing') {
            syncMobileLofiProgress();
            lofiProgressTimer = setInterval(syncMobileLofiProgress, 1000);
        } else {
            syncMobileLofiProgress();
        }
    }

    function scheduleNextLofiMetaRefresh() {
        if (lofiRefreshTimer) {
            clearTimeout(lofiRefreshTimer);
            lofiRefreshTimer = null;
        }
        const menu = document.getElementById('mobileMenu');
        const menuOpen = Boolean(menu && menu.classList.contains('show'));
        if (lofiState !== 'playing' && !menuOpen) return;

        let delayMs = 30000;
        if (lofiMeta.endsAtMs > 0) {
            const remaining = lofiMeta.endsAtMs - Date.now() + 2500;
            delayMs = Math.max(8000, Math.min(45000, remaining));
        }
        lofiRefreshTimer = setTimeout(() => {
            refreshLofiMetadata();
        }, delayMs);
    }

    function applyLofiStationPayload(station) {
        if (!station || typeof station !== 'object') return false;
        const stationThumb = safeHunterThumbUrl(
            station.thumb && (station.thumb.HDPI || station.thumb.MDPI || station.thumb.XHDPI)
        );
        const now = station.live && station.live.now ? station.live.now : null;
        const trackTitle = now && now.name ? String(now.name).trim() : '';
        const artist = formatLofiArtists(now);
        const songThumb = now && now.hashThumb ? buildLofiMusicThumbUrl(now.hashThumb) : '';
        const startMs = now && now.time && now.time.start ? Date.parse(now.time.start) : 0;
        const endMs = now && now.time && now.time.end ? Date.parse(now.time.end) : 0;

        if (station.hash && typeof station.hash === 'string') {
            lofiStationHash = station.hash.trim() || LOFI_STATION_HASH;
        }

        lofiMeta = {
            stationName: String(station.name || 'O Canal Lo-Fi').trim(),
            trackTitle,
            artist,
            coverUrl: songThumb || stationThumb,
            stationThumbUrl: stationThumb,
            startedAtMs: Number.isFinite(startMs) ? startMs : 0,
            endsAtMs: Number.isFinite(endMs) ? endMs : 0,
            fetchedAtMs: Date.now()
        };

        syncMobileLofiUi();
        updateLofiMediaSession();
        return Boolean(now);
    }

    async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let timer = null;
        const timeoutPromise = new Promise((_, reject) => {
            timer = setTimeout(() => {
                if (controller) {
                    try {
                        controller.abort();
                    } catch (_) {
                        /* ignore */
                    }
                }
                const err = new Error('FETCH_TIMEOUT');
                err.name = 'TimeoutError';
                reject(err);
            }, timeoutMs);
        });

        try {
            const fetchOpts = controller ? { ...options, signal: controller.signal } : options;
            const res = await Promise.race([fetch(url, fetchOpts), timeoutPromise]);
            if (!res || !res.ok) {
                if (res && res.body && typeof res.body.cancel === 'function') {
                    res.body.cancel().catch(() => {});
                }
                return { ok: false, status: res ? res.status : 0, data: null };
            }
            const data = await Promise.race([res.json(), timeoutPromise]);
            return { ok: true, status: res.status, data };
        } finally {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }
    }

    async function refreshLofiMetadata() {
        if (lofiMetaInFlight) return;
        lofiMetaInFlight = true;
        try {
            const url = `https://api.hunter.fm/station/${encodeURIComponent(lofiStationHash)}`;
            const res = await fetchJsonWithTimeout(url, { cache: 'no-store' });
            if (res.ok && applyLofiStationPayload(res.data)) {
                return;
            }
            // Fallback: resolve hash atual em /stations caso tenha mudado
            const listRes = await fetchJsonWithTimeout(LOFI_STATIONS_API_URL, { cache: 'no-store' });
            if (listRes.ok && Array.isArray(listRes.data)) {
                const lofi = listRes.data.find((s) => s && s.url === 'lofi');
                if (lofi) {
                    if (lofi.hash && lofi.hash !== lofiStationHash) {
                        lofiStationHash = lofi.hash;
                        const retry = await fetchJsonWithTimeout(
                            `https://api.hunter.fm/station/${encodeURIComponent(lofiStationHash)}`,
                            { cache: 'no-store' }
                        );
                        if (retry.ok) {
                            applyLofiStationPayload(retry.data);
                            return;
                        }
                    }
                    applyLofiStationPayload(lofi);
                }
            }
        } catch (_) {
            // Falha silenciosa: mantém os metadados ou fallback padrão da estação
        } finally {
            lofiMetaInFlight = false;
            scheduleNextLofiMetaRefresh();
        }
    }

    /** Garante áudio singleton do player Lo-Fi e sincroniza os eventos do stream Icecast. */
    function ensureLofiAudio(syncUi) {
        if (lofiAudio) return lofiAudio;
        const audio = new Audio();
        audio.preload = 'none';

        audio.addEventListener('playing', () => {
            lofiIntentionallyPaused = false;
            lofiState = 'playing';
            updateLofiMediaSession();
            syncUi();
            syncLofiTimers();
            if (!lofiMeta.fetchedAtMs || Date.now() - lofiMeta.fetchedAtMs > 10000) {
                refreshLofiMetadata();
            } else {
                scheduleNextLofiMetaRefresh();
            }
        });

        audio.addEventListener('waiting', () => {
            if (lofiIntentionallyPaused || lofiState === 'idle') return;
            lofiState = 'loading';
            syncUi();
            syncLofiTimers();
        });

        audio.addEventListener('stalled', () => {
            if (lofiIntentionallyPaused || lofiState === 'idle') return;
            lofiState = 'loading';
            syncUi();
            syncLofiTimers();
        });

        audio.addEventListener('pause', () => {
            if (lofiIntentionallyPaused) return;
            lofiState = 'idle';
            syncUi();
            syncLofiTimers();
            scheduleNextLofiMetaRefresh();
        });

        audio.addEventListener('ended', () => {
            if (lofiIntentionallyPaused) return;
            lofiState = 'idle';
            syncUi();
            syncLofiTimers();
            scheduleNextLofiMetaRefresh();
        });

        audio.addEventListener('error', () => {
            if (lofiIntentionallyPaused || !audio.getAttribute('src')) return;
            lofiState = 'error';
            syncUi();
            syncLofiTimers();
            scheduleNextLofiMetaRefresh();
        });

        lofiAudio = audio;
        return lofiAudio;
    }

    function stopLofiPlayback(syncUi) {
        lofiIntentionallyPaused = true;
        lofiState = 'idle';
        if (lofiAudio) {
            try {
                lofiAudio.pause();
                lofiAudio.removeAttribute('src');
                lofiAudio.load();
            } catch (_) {}
        }
        if ('mediaSession' in navigator) {
            try {
                if (navigator.mediaSession.playbackState === 'playing') {
                    navigator.mediaSession.playbackState = 'paused';
                }
            } catch (_) {}
        }
        syncLofiTimers();
        scheduleNextLofiMetaRefresh();
        if (typeof syncUi === 'function') syncUi();
    }

    function startLofiPlayback(syncUi) {
        const audio = ensureLofiAudio(syncUi);
        // Pausa outros <audio> ativos na página (ex.: narração de matéria da Iara)
        try {
            document.querySelectorAll('audio').forEach((other) => {
                if (other !== audio && !other.paused) {
                    other.pause();
                }
            });
        } catch (_) {}

        lofiIntentionallyPaused = false;
        lofiState = 'loading';
        audio.src = LOFI_STREAM_URL;
        syncLofiTimers();
        if (typeof syncUi === 'function') syncUi();

        try {
            const playPromise = audio.play();
            if (playPromise && typeof playPromise.catch === 'function') {
                playPromise.catch((err) => {
                    if (lofiIntentionallyPaused) return;
                    if (err && err.name === 'AbortError') return;
                    lofiState = 'error';
                    syncLofiTimers();
                    if (typeof syncUi === 'function') syncUi();
                });
            }
        } catch (_) {
            lofiState = 'error';
            syncLofiTimers();
            if (typeof syncUi === 'function') syncUi();
        }
    }

    function applyLofiCoverImages(bgCoverEl, url) {
        if (!bgCoverEl) return;
        const safeUrl = safeHunterThumbUrl(url);
        if (!safeUrl) {
            bgCoverEl.hidden = true;
            bgCoverEl.removeAttribute('src');
            delete bgCoverEl.dataset.lofiSrc;
            return;
        }
        if (bgCoverEl.dataset.lofiSrc !== safeUrl) {
            bgCoverEl.dataset.lofiSrc = safeUrl;
            bgCoverEl.src = safeUrl;
            bgCoverEl.hidden = false;
        } else if (bgCoverEl.hidden && bgCoverEl.complete && bgCoverEl.naturalWidth > 0) {
            bgCoverEl.hidden = false;
        }
    }

    function syncMobileLofiPlayRing(playBtn, isLoading) {
        if (!playBtn) return;
        const existingRing = playBtn.querySelector('.iara-auto-next-ring');
        if (isLoading) {
            playBtn.classList.add('is-audio-loading');
            playBtn.setAttribute('aria-busy', 'true');
            if (!existingRing) {
                const icon = playBtn.querySelector('i');
                if (icon && typeof icon.insertAdjacentHTML === 'function') {
                    icon.insertAdjacentHTML('afterend', LOFI_RING_HTML);
                } else {
                    playBtn.insertAdjacentHTML('beforeend', LOFI_RING_HTML);
                }
            }
        } else {
            playBtn.classList.remove('is-audio-loading');
            playBtn.removeAttribute('aria-busy');
            if (existingRing) {
                existingRing.remove();
            }
        }
    }

    function syncMobileLofiUi() {
        const player = document.getElementById('mobileLofiPlayer');
        const playBtn = document.getElementById('mobileLofiPlay');
        const titleEl = document.getElementById('mobileLofiTitle');
        const infoEl = document.getElementById('mobileLofiInfo');
        const statusEl = document.getElementById('mobileLofiStatus');
        const liveLabel = document.getElementById('mobileLofiLiveLabel');
        const bgCoverEl = document.getElementById('mobileLofiBgCover');
        if (!player || !playBtn || !statusEl) return;

        const isPlaying = lofiState === 'playing';
        const isLoading = lofiState === 'loading';
        const isError = lofiState === 'error';

        player.classList.toggle('is-playing', isPlaying);
        player.classList.toggle('is-loading', isLoading);
        player.classList.toggle('is-audio-loading', isLoading);
        player.classList.toggle('is-error', isError);

        const active = isPlaying || isLoading;
        syncMobileLofiPlayRing(playBtn, isLoading);
        playBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
        playBtn.setAttribute('aria-label', active ? 'Parar Canal Lo-Fi' : 'Reproduzir Canal Lo-Fi');

        if (liveLabel) {
            liveLabel.hidden = !isPlaying;
        }

        const playIcon = playBtn.querySelector('[data-lofi-audio-icon]');
        if (playIcon) {
            playIcon.className = active ? 'ph-fill ph-speaker-high' : 'ph-fill ph-speaker-slash';
        }

        const trackTitle = lofiMeta.trackTitle || 'Canal Lo-Fi';
        const artistLabel = lofiMeta.artist || 'Rádio Lo-Fi';
        if (titleEl) {
            titleEl.textContent = trackTitle;
        }
        if (infoEl) {
            infoEl.title = lofiMeta.trackTitle && lofiMeta.artist
                ? `${lofiMeta.trackTitle} — ${lofiMeta.artist}`
                : 'Canal Lo-Fi';
        }

        if (isLoading) {
            statusEl.textContent = lofiMeta.artist ? `Conectando · ${lofiMeta.artist}` : 'Conectando…';
        } else if (isError) {
            statusEl.textContent = 'Indisponível · Tentar';
        } else {
            statusEl.textContent = artistLabel;
        }

        applyLofiCoverImages(bgCoverEl, lofiMeta.coverUrl || lofiMeta.stationThumbUrl);
        syncMobileLofiProgress();
    }

    function bindMobileLofiPlayer() {
        const player = document.getElementById('mobileLofiPlayer');
        const playBtn = document.getElementById('mobileLofiPlay');
        const bgCoverEl = document.getElementById('mobileLofiBgCover');
        const menu = document.getElementById('mobileMenu');
        if (!player || !playBtn || player.dataset.lofiBound === '1') return;
        player.dataset.lofiBound = '1';

        if (bgCoverEl) {
            bgCoverEl.addEventListener('error', () => {
                const fallback = safeHunterThumbUrl(lofiMeta.stationThumbUrl);
                if (fallback && bgCoverEl.dataset.lofiSrc !== fallback) {
                    applyLofiCoverImages(bgCoverEl, fallback);
                    return;
                }
                bgCoverEl.hidden = true;
            });
        }

        playBtn.addEventListener('click', (e) => {
            e.preventDefault();
            if (lofiState === 'playing' || lofiState === 'loading') {
                stopLofiPlayback(syncMobileLofiUi);
            } else {
                startLofiPlayback(syncMobileLofiUi);
            }
        });

        if (menu) {
            menu.addEventListener('show.bs.offcanvas', () => {
                const expired =
                    !lofiMeta.fetchedAtMs ||
                    (lofiMeta.endsAtMs > 0 && Date.now() >= lofiMeta.endsAtMs) ||
                    Date.now() - lofiMeta.fetchedAtMs > 20000;
                if (expired) {
                    refreshLofiMetadata();
                } else {
                    scheduleNextLofiMetaRefresh();
                }
            });
            menu.addEventListener('hidden.bs.offcanvas', () => {
                scheduleNextLofiMetaRefresh();
            });
        }

        if (!lofiConflictBound) {
            lofiConflictBound = true;
            document.addEventListener(
                'play',
                (e) => {
                    const target = e.target;
                    if (
                        target &&
                        target.tagName === 'AUDIO' &&
                        target !== lofiAudio &&
                        (lofiState === 'playing' || lofiState === 'loading')
                    ) {
                        stopLofiPlayback(syncMobileLofiUi);
                    }
                },
                true
            );
        }

        syncMobileLofiUi();
        refreshLofiMetadata();
    }

    const lucideIconAnimTimers = new WeakMap();

    function prefersReducedMotion() {
        return Boolean(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function triggerLucideIconAnimation(icon, durationMs) {
        if (!icon || prefersReducedMotion()) return;
        const prevTimer = lucideIconAnimTimers.get(icon);
        if (prevTimer) {
            global.clearTimeout(prevTimer);
        }
        icon.classList.remove('is-animating');
        void icon.getBoundingClientRect();
        icon.classList.add('is-animating');
        const timerId = global.setTimeout(() => {
            icon.classList.remove('is-animating');
            lucideIconAnimTimers.delete(icon);
        }, durationMs || 1250);
        lucideIconAnimTimers.set(icon, timerId);
    }

    function bindMobileThemeSwitch() {
        const root = document.getElementById('mobileMenu');
        if (!root || root.dataset.themeSwitchBound === '1') return;
        root.dataset.themeSwitchBound = '1';

        const triggerIconAnimation = (btn) => {
            const icon = btn && btn.querySelector('.mobile-theme-icon');
            triggerLucideIconAnimation(icon, 1250);
        };

        const sync = () => {
            const current =
                (global.SiteTheme && typeof global.SiteTheme.get === 'function' && global.SiteTheme.get()) ||
                document.documentElement.getAttribute('data-theme') ||
                'dark';
            root.querySelectorAll('[data-theme-set]').forEach((btn) => {
                const on = btn.getAttribute('data-theme-set') === current;
                btn.classList.toggle('is-active', on);
                btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
        };

        root.querySelectorAll('[data-theme-set]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const next = btn.getAttribute('data-theme-set');
                if (global.SiteTheme && typeof global.SiteTheme.set === 'function') {
                    global.SiteTheme.set(next);
                } else {
                    document.documentElement.setAttribute('data-theme', next);
                }
                sync();
                triggerIconAnimation(btn);
                btn.blur();
            });

            btn.addEventListener('pointerenter', (e) => {
                if (e && e.pointerType === 'touch') return;
                triggerIconAnimation(btn);
            });
        });

        root.addEventListener('shown.bs.offcanvas', () => {
            const activeBtn = root.querySelector('.mobile-theme-btn.is-active');
            triggerIconAnimation(activeBtn);
        });

        global.addEventListener('qualquer-tecla:themechange', sync);
        sync();
    }

    function footerCatLinks(items) {
        return items
            .map(
                ([slug, label]) =>
                    `<li><a class="qt-footer-link" href="${catUrl(slug)}">${escapeHtml(label)}</a></li>`
            )
            .join('');
    }

    function footerPageLinks(items) {
        return items
            .map(([file, label]) => {
                const isExternalTab = String(file).startsWith('admin/');
                const tabAttrs = isExternalTab
                    ? ' target="_blank" rel="noopener noreferrer"'
                    : '';
                return `<li><a class="qt-footer-link" href="${pageUrl(file)}"${tabAttrs}>${escapeHtml(label)}</a></li>`;
            })
            .join('');
    }

    function footerNavColumn(id, title, listHtml) {
        return `
<nav class="qt-footer-col" aria-labelledby="${id}">
  <h2 class="qt-footer-col-title" id="${id}">${escapeHtml(title)}</h2>
  <ul class="qt-footer-list">${listHtml}</ul>
</nav>`;
    }

    function bindFooterInteractions() {
        const root = document.getElementById('app-footer');
        if (!root || root.dataset.footerBound === '1') return;
        root.dataset.footerBound = '1';
        root.addEventListener('click', (e) => {
            const scrollTopBtn = e.target.closest('[data-scroll-top]');
            if (scrollTopBtn) {
                e.preventDefault();
                const reduceMotion =
                    typeof matchMedia === 'function' &&
                    matchMedia('(prefers-reduced-motion: reduce)').matches;
                const scrollApi = global.SiteScrollbar;
                if (scrollApi && typeof scrollApi.scrollTo === 'function') {
                    scrollApi.scrollTo({
                        top: 0,
                        behavior: reduceMotion ? 'auto' : 'smooth'
                    });
                } else if (reduceMotion) {
                    global.scrollTo(0, 0);
                } else {
                    global.scrollTo({ top: 0, behavior: 'smooth' });
                }
                if (typeof scrollTopBtn.blur === 'function') scrollTopBtn.blur();
                return;
            }

            const btn = e.target.closest('[data-consent-open]');
            if (!btn) return;
            e.preventDefault();
            if (global.SiteConsent && typeof global.SiteConsent.open === 'function') {
                global.SiteConsent.open();
            }
            if (typeof btn.blur === 'function') btn.blur();
        });
    }

    function renderFooter() {
        const root = document.getElementById('app-footer');
        if (!root) return;

        const settings = readSiteSettingsSync();
        const brandLabel = escapeAttr(brandDisplayName(settings.siteName));
        const lockupAttr = escapeAttr(brandLockupTextMassive(settings.siteName));
        const description = escapeHtml(
            String(settings.siteDescription || '').trim() || DEFAULT_SITE_SETTINGS.siteDescription
        );
        const email =
            String(settings.contactEmail || '').trim() || DEFAULT_SITE_SETTINGS.contactEmail;
        const emailAttr = escapeAttr(email);
        const year = new Date().getFullYear();
        const assetBase = base();
        const alt42Inverse = `${assetBase}assets/img/brand/alt42-wordmark-inverse.png?v=20260908alt42t`;
        const maisLinks = [...MAIS_LINKS, ...MAIS_LINKS_COMPACT_EXTRA];
        const socialButtons = renderSocialButtons(readSocialLinksSync());

        root.innerHTML = `
<footer class="qt-site-footer">
  <div class="qt-footer-deck">
    <div class="qt-footer-inner">
      <div class="qt-footer-brand">
        <a href="${pageUrl('index.html')}" class="logo qt-footer-brand-link" aria-label="${brandLabel}">${footerBrandLogoHtml(settings.siteName)}</a>
        <p class="qt-footer-tagline font-editorial" data-site-description>${description}</p>
      </div>
      <div class="qt-footer-indexes">
        ${footerNavColumn('qt-footer-games', 'Games', footerCatLinks(GAMES_LINKS))}
        ${footerNavColumn('qt-footer-geek', 'Geek', footerCatLinks(GEEK_LINKS))}
        ${footerNavColumn('qt-footer-mais', 'Mais', footerCatLinks(maisLinks))}
        ${footerNavColumn('qt-footer-site', 'Site', footerPageLinks([...INSTITUCIONAL, ['admin/index.html', 'Acesso Editorial']]))}
        <div class="qt-footer-col qt-footer-col--connect"${socialButtons ? '' : ' hidden'}>
          <h2 class="qt-footer-col-title" id="qt-footer-connect">Conecte-se</h2>
          <div class="qt-footer-socials-host" aria-labelledby="qt-footer-connect"${socialButtons ? '' : ' hidden'}>${socialButtons}</div>
        </div>
      </div>
    </div>
  </div>
  <div class="qt-footer-colophon">
    <div class="qt-footer-inner qt-footer-colophon-inner">
      <div class="qt-footer-publisher">
        <img class="qt-footer-alt42" src="${escapeAttr(alt42Inverse)}" alt="" width="148" height="53" decoding="async" aria-hidden="true">
        <p class="qt-footer-publisher-label">Publicado por ALT42</p>
      </div>
      <div class="qt-footer-meta">
        <span class="qt-footer-meta-item">© ${year} <span data-site-name>${escapeHtml(brandDisplayName(settings.siteName))}</span></span>
        <a class="qt-footer-meta-link" href="mailto:${emailAttr}" data-site-email>${escapeHtml(email)}</a>
        <button type="button" class="qt-footer-meta-btn" data-consent-open>Cookies</button>
        <a class="qt-footer-meta-link" href="${pageUrl('politica-privacidade.html')}">Privacidade</a>
        <a class="qt-footer-meta-link" href="${pageUrl('termos-de-uso.html')}">Termos</a>
        <button type="button" class="qt-footer-meta-btn" data-scroll-top>Subir para o Topo</button>
      </div>
    </div>
  </div>
</footer>
<div class="massive-brand-wrapper">
  <div class="massive-brand-text" data-text="${lockupAttr}" data-liquid="true" aria-label="${brandLabel}"></div>
</div>`;

        bindFooterInteractions();
    }

    function renderSearchOverlay() {
        const root = document.getElementById('app-search');
        if (!root) return;

        root.innerHTML = `
<div class="search-overlay" id="searchOverlay" role="dialog" aria-modal="true" aria-label="Busca" hidden>
  <div class="search-container">
    <div class="search-deco" aria-hidden="true">
      <i class="ph-fill ph-magnifying-glass"></i>
    </div>
    <div class="container">
      <div class="search-bar">
        <form action="${pageUrl('busca.html')}" method="get" class="search-bar-form" role="search">
          <label for="searchInput" class="visually-hidden">Buscar notícias</label>
          <div class="search-field">
            <input type="text" name="q" class="search-input" id="searchInput" placeholder="O que você procura?" autocomplete="off" enterkeyhint="search" inputmode="search">
            <button type="button" class="search-input-clear" id="searchInputClear" hidden aria-label="Limpar busca">
              <i class="ph ph-eraser" aria-hidden="true"></i>
            </button>
          </div>
        </form>
        <button type="button" class="search-close" id="search-close" onclick="toggleSearch(event)" aria-label="Fechar busca">
          <i class="ph ph-x" aria-hidden="true"></i>
        </button>
      </div>
    </div>
  </div>
</div>`;
        bindSearchInputClear();
        bindDesktopSearchNavigation();
    }

    function bindDesktopSearchNavigation() {
        const overlay = document.getElementById('searchOverlay');
        const form = overlay ? overlay.querySelector('.search-bar-form') : null;
        if (!form || form.dataset.searchNavBound === '1') return;
        form.dataset.searchNavBound = '1';

        form.addEventListener('submit', (e) => {
            if (!global.SitePageTransition || typeof global.SitePageTransition.go !== 'function') {
                return;
            }
            e.preventDefault();
            const input = form.querySelector('input[name="q"]');
            const query = String(input ? input.value : '').trim();
            const action = form.getAttribute('action') || pageUrl('busca.html');
            const target = new URL(action, global.location.href);
            if (query) target.searchParams.set('q', query);
            else target.searchParams.delete('q');

            if (overlay.classList.contains('active') && typeof global.toggleSearch === 'function') {
                global.toggleSearch();
            }
            global.SitePageTransition.go(target.href);
        });
    }


    function bindMobileMenuMotion() {
        const menu = document.getElementById('mobileMenu');
        const btn = document.querySelector('.main-header-menu-btn');
        if (!menu || menu.dataset.motionBound === '1') return;
        menu.dataset.motionBound = '1';

        const root = document.documentElement;

        const setOpen = (open) => {
            if (btn) {
                btn.classList.toggle('is-open', open);
                btn.setAttribute('aria-expanded', String(open));
                btn.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
            }
            root.classList.toggle('mobile-menu-open', open);
        };

        menu.addEventListener('show.bs.offcanvas', () => setOpen(true));
        menu.addEventListener('shown.bs.offcanvas', () => setOpen(true));
        menu.addEventListener('hide.bs.offcanvas', () => setOpen(false));
        menu.addEventListener('hidden.bs.offcanvas', () => setOpen(false));
    }

    /** Fecha o menu hambúrguer e aguarda a animação terminar completamente antes de executar o callback. */
    function closeMobileMenuThen(callback) {
        if (typeof callback !== 'function') return;
        const menu = document.getElementById('mobileMenu');
        if (!menu || !menu.classList.contains('show')) {
            callback();
            return;
        }

        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            menu.removeEventListener('hidden.bs.offcanvas', finish);
            callback();
        };

        menu.addEventListener('hidden.bs.offcanvas', finish, { once: true });
        // Fallback garantido caso a transição seja abortada ou prefers-reduced-motion
        setTimeout(finish, 550);

        try {
            if (global.bootstrap && global.bootstrap.Offcanvas) {
                const inst =
                    global.bootstrap.Offcanvas.getInstance(menu) ||
                    global.bootstrap.Offcanvas.getOrCreateInstance(menu);
                inst.hide();
            } else {
                menu.classList.remove('show');
                setTimeout(finish, 420);
            }
        } catch (_) {
            finish();
        }
    }

    /** Intercepta cliques de navegação e buscas na gaveta do menu móvel para fechar suavemente antes de carregar a página. */
    function bindMobileMenuNavigation() {
        const menu = document.getElementById('mobileMenu');
        if (!menu || menu.dataset.navBound === '1') return;
        menu.dataset.navBound = '1';

        menu.addEventListener('click', (e) => {
            const link = e.target.closest('a[href]');
            if (!link || !menu.contains(link)) return;

            // Logotipo keycap possui tratamento próprio de toque e fechamento
            if (link.classList.contains('mobile-menu-logo')) return;

            // Permite abertura nativa com Ctrl/Cmd ou botão do meio
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.button != null && e.button !== 0)) {
                return;
            }

            if (link.target === '_blank') return;

            const href = link.getAttribute('href');
            if (!href || href.startsWith('javascript:')) return;

            if (href.startsWith('#')) {
                if (href === '#' || href === '#!') return;
                e.preventDefault();
                closeMobileMenuThen(() => {
                    global.location.hash = href;
                });
                return;
            }

            e.preventDefault();
            closeMobileMenuThen(() => {
                try {
                    const targetUrl = new URL(href, global.location.href);
                    const dest = targetUrl.href;
                    if (global.SitePageTransition && typeof global.SitePageTransition.go === 'function') {
                        global.SitePageTransition.go(dest);
                    } else if (targetUrl.href === global.location.href) {
                        global.location.reload();
                    } else {
                        global.location.href = dest;
                    }
                } catch (_) {
                    if (global.SitePageTransition && typeof global.SitePageTransition.go === 'function') {
                        global.SitePageTransition.go(href);
                    } else {
                        global.location.href = href;
                    }
                }
            });
        });

        const searchForm = menu.querySelector('.mobile-search-form');
        if (searchForm) {
            searchForm.addEventListener('submit', (e) => {
                const input = searchForm.querySelector('input[name="q"]');
                const query = String(input ? input.value : '').trim();
                if (!query) return;

                e.preventDefault();
                const action = searchForm.getAttribute('action') || 'busca.html';
                const searchUrl = `${action}?q=${encodeURIComponent(query)}`;

                closeMobileMenuThen(() => {
                    if (global.SitePageTransition && typeof global.SitePageTransition.go === 'function') {
                        global.SitePageTransition.go(searchUrl);
                    } else {
                        global.location.href = searchUrl;
                    }
                });
            });
        }
    }

    function bindSearchInputClear() {
        bindClearControl('searchInput', 'searchInputClear');
        bindClearControl('mobileSearchInput', 'mobileSearchClear');
    }

    function bindClearControl(inputId, clearId) {
        const input = document.getElementById(inputId);
        const clearBtn = document.getElementById(clearId);
        if (!input || !clearBtn || clearBtn.dataset.bound === '1') return;
        clearBtn.dataset.bound = '1';

        const sync = () => {
            clearBtn.hidden = !String(input.value || '').length;
        };

        input.addEventListener('input', sync);
        clearBtn.addEventListener('click', (e) => {
            e.preventDefault();
            input.value = '';
            sync();
            input.focus();
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        sync();
    }

    function ensureFavicon() {
        if (document.querySelector('link[rel="icon"]')) return;
        const link = document.createElement('link');
        link.rel = 'icon';
        link.href = pageUrl('favicon.ico?v=20261209mustard5');
        link.sizes = 'any';
        document.head.appendChild(link);
    }

    function bindBlurOnPointerActivate() {
        if (document.documentElement.dataset.blurFocusBound === '1') return;
        document.documentElement.dataset.blurFocusBound = '1';
        document.addEventListener(
            'pointerup',
            (e) => {
                if (e.pointerType === 'keyboard') return;
                const el = e.target.closest(
                    [
                        'button',
                        '.btn',
                        '.main-header-icon',
                        '.main-header-link.dropdown-toggle',
                        '.modern-share-btn',
                        '.article-meta-action',
                        '.footer-social-btn',
                        '.qt-footer-meta-btn',
                        '.qt-footer-brand-link',
                        '.search-close',
                        '.mobile-menu-link',
                        '.mobile-menu-item',
                        '.mobile-menu-support-link',
                        '.mobile-menu-close',
                        '.pix-modal-close',
                        '.mobile-theme-btn',
                        '.consent-btn-text',
                        '[data-consent-action]',
                        '[data-consent-open]'
                    ].join(',')
                );
                if (!el || el.disabled) return;
                requestAnimationFrame(() => {
                    if (document.activeElement === el) el.blur();
                });
            },
            true
        );
    }

    
    
    let layoutMounted = false;

    function isLofiPlaying() {
        return lofiState === 'playing' && Boolean(lofiAudio && !lofiAudio.paused);
    }

    function isLofiActive() {
        return lofiState === 'playing' || lofiState === 'loading';
    }

    function mount() {
        if (layoutMounted) return;
        layoutMounted = true;
        ensureFavicon();
        renderHeader();
        renderMobileMenu();
        renderFooter();
        renderSearchOverlay();
        bindBlurOnPointerActivate();
        bindSupportPixModal();
        if (global.SiteTheme && typeof global.SiteTheme.bindToggles === 'function') {
            global.SiteTheme.bindToggles(document);
        }
        if (global.SiteConsent && typeof global.SiteConsent.mount === 'function') {
            global.SiteConsent.mount();
        }
        if (global.SitePwaInstall && typeof global.SitePwaInstall.mount === 'function') {
            global.SitePwaInstall.mount();
        }
        applySiteIdentityToDom(readSiteSettingsSync());
        applySocialLinksToDom(readSocialLinksSync());
        bindHeaderKeycapLogo();
        refreshSocialLinksFromApi();
        if (global.SitePageTransition && typeof global.SitePageTransition.bind === 'function') {
            global.SitePageTransition.bind();
        }
        if (global.SiteScrollbar && typeof global.SiteScrollbar.init === 'function') {
            global.SiteScrollbar.init();
        }
    }

    global.SiteLayout = {
        mount,
        catUrl,
        pageUrl,
        closeMobileMenuThen,
        applySocialLinksToDom,
        applySiteIdentityToDom,
        readSiteSettingsSync,
        brandDisplayName,
        brandLockupText,
        brandLockupTextMassive,
        isLofiPlaying,
        isLofiActive,
        getLofiState: () => lofiState,
        getLofiAudio: () => lofiAudio
    };
})(window);

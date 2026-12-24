/**
 * Main JS — UI pública, renderização segura e interações.
 */
(function () {
    const fallbackHtmlSafe = {
        escapeHtml: (s) => String(s ?? ''),
        escapeAttr: (s) => String(s ?? ''),
        sanitizeHtml: (s) => String(s ?? ''),
        isSafeHref: (href) => {
            const t = String(href || '').trim();
            if (!t || t.startsWith('//')) return false;
            return /^(https?:|mailto:|tel:|\/|#)/i.test(t);
        }
    };
    const escapeHtml = (s) =>
        window.HtmlSafe && window.HtmlSafe.escapeHtml
            ? window.HtmlSafe.escapeHtml(s)
            : fallbackHtmlSafe.escapeHtml(s);
    const escapeAttr = (s) =>
        window.HtmlSafe && window.HtmlSafe.escapeAttr
            ? window.HtmlSafe.escapeAttr(s)
            : fallbackHtmlSafe.escapeAttr(s);
    const sanitizeHtml = (s) =>
        window.HtmlSafe && window.HtmlSafe.sanitizeHtml
            ? window.HtmlSafe.sanitizeHtml(s)
            : fallbackHtmlSafe.sanitizeHtml(s);
    const isSafeHref = (href) =>
        window.HtmlSafe && window.HtmlSafe.isSafeHref
            ? window.HtmlSafe.isSafeHref(href)
            : fallbackHtmlSafe.isSafeHref(href);
    const formatDate = (d, withTime) =>
        window.Format && window.Format.formatDate ? window.Format.formatDate(d, withTime) : d;
    const formatArticleDateTime = (d) =>
        window.Format && window.Format.formatArticleDateTime
            ? window.Format.formatArticleDateTime(d)
            : formatDate(d, true);

    let pageCycleToken = 0;
    function isCurrentPageCycle(token) {
        return token === pageCycleToken;
    }

    /**
     * Ajusta automaticamente a altura dos embeds do Instagram via postMessage (MEASURE)
     * e desativa rolagem interna no iframe.
     */
    function initInstagramEmbedResize(root) {
        if (root && typeof root.querySelectorAll === 'function') {
            root.querySelectorAll('.social-embed--instagram iframe').forEach((ifr) => {
                ifr.setAttribute('scrolling', 'no');
            });
        }

        if (window.__qtIgEmbedResizeBound) return;
        window.__qtIgEmbedResizeBound = true;

        window.addEventListener('message', (event) => {
            if (
                event.origin !== 'https://www.instagram.com' &&
                event.origin !== 'https://instagram.com'
            ) {
                return;
            }
            let msg = event.data;
            if (typeof msg === 'string') {
                try {
                    msg = JSON.parse(msg);
                } catch (_) {
                    return;
                }
            }
            if (!msg || msg.type !== 'MEASURE' || !msg.details) return;
            const height = Number(msg.details.height);
            if (!Number.isFinite(height) || height < 200 || height > 2000) return;

            const iframes = document.querySelectorAll('.social-embed--instagram iframe');
            for (const ifr of iframes) {
                if (ifr.contentWindow === event.source) {
                    ifr.setAttribute('scrolling', 'no');
                    ifr.style.height = `${Math.ceil(height)}px`;
                    const wrap = ifr.closest('.social-embed--instagram');
                    if (wrap) wrap.classList.add('is-sized');
                    if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
                        window.SiteScrollbar.refresh();
                    }
                    refreshReadingProgress();
                    break;
                }
            }
        });
    }

    initInstagramEmbedResize(null);

    function getCurrentPageTheme(explicit) {
        if (explicit === 'light' || explicit === 'dark') return explicit;
        if (window.SiteTheme && typeof window.SiteTheme.get === 'function') {
            return window.SiteTheme.get() === 'light' ? 'light' : 'dark';
        }
        const attr = document.documentElement.getAttribute('data-theme');
        return attr === 'light' ? 'light' : 'dark';
    }

    function applyThemeToEmbedUrl(rawSrc, theme) {
        if (!rawSrc) return null;
        try {
            const u = new URL(String(rawSrc).trim());
            if (u.protocol !== 'https:') return null;
            const host = u.hostname.replace(/^www\./, '').toLowerCase();
            const pathname = (u.pathname || '').toLowerCase();
            if (
                (host === 'platform.twitter.com' && pathname.includes('/embed/tweet.html')) ||
                host === 'embed.reddit.com' ||
                host === 'redditmedia.com'
            ) {
                u.searchParams.set('theme', theme === 'light' ? 'light' : 'dark');
                return u.href;
            }
            return null;
        } catch (_) {
            return null;
        }
    }

    function applyThemeToEmbedsHtml(html, theme) {
        if (!html || !/<iframe\b/i.test(String(html))) return html;
        try {
            const doc = new DOMParser().parseFromString(String(html), 'text/html');
            let changed = false;
            doc.body.querySelectorAll('iframe[src]').forEach((ifr) => {
                const cur = ifr.getAttribute('src') || '';
                const next = applyThemeToEmbedUrl(cur, theme);
                if (next && next !== cur) {
                    ifr.setAttribute('src', next);
                    changed = true;
                }
            });
            return changed ? doc.body.innerHTML : html;
        } catch (_) {
            return html;
        }
    }

    function syncThemedSocialEmbeds(root, explicitTheme) {
        const theme = getCurrentPageTheme(explicitTheme);
        const scope = root || document;
        scope.querySelectorAll('.social-embed iframe[src], .article-content iframe[src]').forEach((ifr) => {
            const cur = ifr.getAttribute('src') || '';
            const next = applyThemeToEmbedUrl(cur, theme);
            if (next && next !== cur) {
                ifr.setAttribute('src', next);
            }
        });
    }

    function initSocialEmbedThemeSync() {
        if (window.__qtSocialEmbedThemeBound) return;
        window.__qtSocialEmbedThemeBound = true;
        window.addEventListener('qualquer-tecla:themechange', (event) => {
            const next = event && event.detail && event.detail.theme;
            syncThemedSocialEmbeds(document, next);
        });
    }

    initSocialEmbedThemeSync();

    function articleUrl(slug) {
        const base = window.SITE_BASE || '';
        return `${base}noticia.html?slug=${encodeURIComponent(slug)}`;
    }

    function categoryUrl(slug) {
        const base = window.SITE_BASE || '';
        return `${base}categoria.html?slug=${encodeURIComponent(slug)}`;
    }

    /**
     * Resolve URLs de áudio com path do MockData e versionamento canônico ?v=hash.
     */
    function resolveArticleAudioUrl(u, hash) {
        const raw = String(u || '').trim();
        if (!raw) return '';
        let path = window.MockData && typeof window.MockData.assetPath === 'function'
            ? window.MockData.assetPath(raw)
            : raw;
        const hasVersion = /[?&]v=[^&#]*/.test(path);
        if (hash && !hasVersion) {
            path += (path.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(String(hash).slice(0, 12));
        }
        return path;
    }
    window.resolveArticleAudioUrl = resolveArticleAudioUrl;

    /** Texto do watermark de fundo — abreviações curtas (ex.: IA) ficam por extenso. */
    function categoryWatermarkLabel(name, slug) {
        const s = String(slug || '').trim().toLowerCase();
        const n = String(name || '').trim();
        if (s === 'ia' || /^ia$/i.test(n)) return 'Inteligência Artificial';
        return n;
    }

    function setCategoryWatermarkText(text) {
        const value = String(text || '');
        document.querySelectorAll('.category-header .category-title').forEach((el) => {
            el.textContent = value;
        });
    }

    /**
     * Trilha: Início > [Geek] > Editoria > Artigo
     * Inclui hub Geek quando a editoria tem parent.
     */
    function buildArticleBreadcrumbTrail(cat, articleTitle, articleCanonical) {
        const origin = 'https://qualquertecla.com.br';
        const base = window.SITE_BASE || '';
        const trail = [
            {
                name: 'Início',
                path: `${base}index.html`,
                url: `${origin}/`
            }
        ];

        let parentSlug = cat && cat.parent ? String(cat.parent) : '';
        if (!parentSlug && cat && cat.slug && window.SiteState && Array.isArray(window.SiteState.categories)) {
            const full = window.SiteState.categories.find((c) => c.slug === cat.slug);
            parentSlug = full && full.parent ? String(full.parent) : '';
        }

        if (parentSlug) {
            let parentName = parentSlug;
            if (window.SiteState && Array.isArray(window.SiteState.categories)) {
                const parent = window.SiteState.categories.find((c) => c.slug === parentSlug);
                if (parent && parent.name) parentName = parent.name;
            }
            trail.push({
                name: parentName,
                path: categoryUrl(parentSlug),
                url: `${origin}/categoria.html?slug=${encodeURIComponent(parentSlug)}`
            });
        }

        if (cat && cat.slug) {
            trail.push({
                name: cat.name || cat.slug,
                path: categoryUrl(cat.slug),
                url: `${origin}/categoria.html?slug=${encodeURIComponent(cat.slug)}`
            });
        }

        trail.push({
            name: articleTitle || 'Matéria',
            path: '',
            url: articleCanonical || ''
        });

        return trail;
    }

    function authorAvatarUrl(author) {
        const fallback = 'assets/img/authors/avatar-default.svg?v=20261208mustard4';
        if (!author) return fallback;
        const raw = author.avatar || author.avatar_url || '';
        if (!raw) return fallback;
        // A API já envia a URL do avatar resolvida (absoluta ou path relativo tratado)
        return raw;
    }

    function authorAvatarImgHtml(author, extraClass, size) {
        const name = (author && author.name) || 'Autor';
        const src = authorAvatarUrl(author);
        const fallback = 'assets/img/authors/avatar-default.svg?v=20261208mustard4';
        const dim = size || 44;
        const cls = extraClass ? `author-avatar-img ${extraClass}` : 'author-avatar-img';
        const img =
            `<img class="${cls}" src="${escapeAttr(src)}" alt="${escapeAttr(name)}" width="${dim}" height="${dim}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${escapeAttr(fallback)}'">`;
        if (/\-128w\.jpe?g$/i.test(src)) {
            const webp = src.replace(/\.jpe?g$/i, '.webp');
            return `<picture><source type="image/webp" srcset="${escapeAttr(webp)}">${img}</picture>`;
        }
        return img;
    }

    function authorBioText(author) {
        const raw = author && (author.bio || author.description);
        const trimmed = String(raw || '').trim();
        if (trimmed) return trimmed;
        return 'Colaborador do Qualquer Tecla.';
    }

    function articleAuthorSocialsHtml(author) {
        const links =
            author && Array.isArray(author.socialLinks)
                ? author.socialLinks
                : [];
        if (!links.length) return '';
        const buttons = links
            .map((item) => {
                const rawUrl = String(item.url || '').trim();
                if (!isSafeHref(rawUrl)) return '';
                const label = escapeAttr(item.label || 'Rede social');
                const url = escapeAttr(rawUrl);
                const icon = escapeAttr(item.icon || 'ph-link');
                return (
                    `<a href="${url}" class="modern-share-btn" aria-label="${label}" title="${label}" ` +
                    `rel="noopener noreferrer" target="_blank">` +
                    `<i class="ph ${icon}" aria-hidden="true"></i></a>`
                );
            })
            .filter(Boolean)
            .join('');
        if (!buttons) return '';
        return `<div class="article-author-socials">${buttons}</div>`;
    }

    function articleAuthorBoxHtml(author) {
        const authorObj = author || { name: 'Autor' };
        const name = authorObj.name || 'Autor';
        const bio = authorBioText(authorObj);
        const socials = articleAuthorSocialsHtml(authorObj);
        return `
<section class="article-author" aria-labelledby="article-author-heading">
  <p class="article-author-label" id="article-author-heading">Sobre o autor</p>
  <div class="article-author-inner">
    <div class="article-author-avatar">${authorAvatarImgHtml(authorObj, 'article-author-avatar-img', 64)}</div>
    <div class="article-author-body">
      <p class="article-author-byline"><span class="article-author-name">${escapeHtml(name)}</span></p>
      <p class="article-author-bio">${escapeHtml(bio)}</p>
      ${socials}
    </div>
  </div>
</section>`;
    }

    /**
     * Picture/srcset para imagens locais de capa (derivados -640w/-960w/-1600w).
     * URLs externas ou paths sem derivados caem em <img> simples.
     */
    function responsiveFeaturedHtml(src, alt, opts) {
        const o = opts || {};
        const className = o.className || '';
        const width = o.width || 640;
        const height = o.height || 360;
        const sizes = o.sizes || '(max-width: 768px) 100vw, 640px';
        const lazy = o.lazy !== false;
        const fetchPriority = o.fetchPriority || '';
        const raw = String(src || '').trim();
        const cls = className ? ` class="${escapeAttr(className)}"` : '';
        const loading = lazy ? ' loading="lazy"' : '';
        const fp = fetchPriority ? ` fetchpriority="${escapeAttr(fetchPriority)}"` : '';
        if (!raw) {
            return `<img${cls} src="" alt="${escapeAttr(alt)}" width="${width}" height="${height}" decoding="async"${loading}${fp}>`;
        }
        const m = raw.match(/^(assets\/img\/)([A-Za-z0-9_-]+)\.(jpe?g)$/i);
        const canOpt = !!(m && !/-\d+w$/i.test(m[2]));
        if (!canOpt) {
            return `<img${cls} src="${escapeAttr(raw)}" alt="${escapeAttr(alt)}" width="${width}" height="${height}" decoding="async"${loading}${fp}>`;
        }
        const base = m[1] + m[2];
        const webpSet = `${escapeAttr(base + '-640w.webp')} 640w, ${escapeAttr(base + '-960w.webp')} 960w, ${escapeAttr(base + '-1600w.webp')} 1600w`;
        const jpegSet = `${escapeAttr(base + '-640w.jpg')} 640w, ${escapeAttr(base + '-960w.jpg')} 960w, ${escapeAttr(base + '-1600w.jpg')} 1600w`;
        return (
            `<picture>` +
            `<source type="image/webp" srcset="${webpSet}" sizes="${escapeAttr(sizes)}">` +
            `<source type="image/jpeg" srcset="${jpegSet}" sizes="${escapeAttr(sizes)}">` +
            `<img${cls} src="${escapeAttr(base + '-1600w.jpg')}" alt="${escapeAttr(alt)}" width="${width}" height="${height}" decoding="async"${loading}${fp}>` +
            `</picture>`
        );
    }

    function newsCardHtml(item, colClass, variant, headingTag) {
        const cat = item.categories || {};
        const isCompact = variant === 'compact';
        const isFeatured = variant === 'featured';
        const cardSubtitle = item.subtitle || item.excerpt || '';
        const tag = headingTag === 'h2' ? 'h2' : 'h3';

        let itemClass = 'latest-news-item';
        if (colClass) itemClass += ` ${colClass}`;
        if (variant) itemClass += ` latest-news-item--${variant}`;

        const imageHtml = `<div class="img-wrapper">
        ${responsiveFeaturedHtml(item.featured_image || '', item.title, {
            width: isFeatured ? 800 : (isCompact ? 272 : 640),
            height: isFeatured ? 500 : (isCompact ? 170 : 400),
            sizes: isFeatured
                ? '(max-width: 768px) 100vw, (max-width: 1200px) 66vw, 540px'
                : isCompact
                ? '(max-width: 768px) 112px, 136px'
                : '(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 480px',
            lazy: true
        })}
      </div>`;

        const categoryHtml = cat.name ? `<span class="category-badge">${escapeHtml(cat.name)}</span>` : '';

        return `
<div class="${itemClass}">
  <a href="${escapeAttr(articleUrl(item.slug))}" class="text-decoration-none h-100 d-block latest-news-link">
    <article class="editorial-card">
      ${imageHtml}
      <div class="editorial-card-body">
        ${categoryHtml}
        <${tag} class="editorial-card-title"><span class="title-ink">${escapeHtml(item.title)}</span></${tag}>
        <p class="editorial-card-excerpt">${escapeHtml(cardSubtitle)}</p>
        <div class="editorial-card-meta">
          <span><i class="ph ph-calendar-blank" aria-hidden="true"></i> ${escapeHtml(formatDate(item.published_at))}</span>
          <span><i class="ph ph-clock" aria-hidden="true"></i> ${escapeHtml(String(item.reading_time || 5))} min</span>
        </div>
      </div>
    </article>
  </a>
</div>`;
    }

    function emptyStateHtml(options) {
        const opts = options && typeof options === 'object' ? options : { title: String(options || '') };
        const title = String(opts.title || '').trim() || 'Conteúdo indisponível';
        const detail = opts.text === null || opts.text === undefined
            ? 'O conteúdo pode ter sido removido ou o link está incorreto.'
            : String(opts.text).trim();
        const icon = String(opts.icon || 'ph-smiley-sad').replace(/^ph\s+/, '');
        const compact = Boolean(opts.compact);
        const showHomeCta = opts.showHomeCta !== false && !compact;
        const homeHref = (window.SITE_BASE || '') + 'index.html';
        const textHtml = detail
            ? `<p class="page-empty-text">${escapeHtml(detail)}</p>`
            : '';
        const actionsHtml = showHomeCta
            ? `<div class="page-empty-actions">
    <a href="${escapeAttr(homeHref)}" class="btn btn-outline-gold px-4 py-2">Voltar à Página Inicial</a>
  </div>`
            : '';
        return `
<div class="page-empty${compact ? ' page-empty--compact' : ''}">
  <i class="ph ${escapeAttr(icon)} page-empty-icon" aria-hidden="true"></i>
  <h1 class="page-empty-title">${escapeHtml(title)}</h1>
  ${textHtml}
  ${actionsHtml}
</div>`;
    }

    function showError(container, message) {
        if (!container) return;
        container.innerHTML = `<div class="col-12">${emptyStateHtml({
            title: message,
            text: '',
            icon: 'ph-smiley-sad',
            showHomeCta: false
        })}</div>`;
    }

    /** Empty state visual idêntico ao “Artigo não encontrado” (só o título / complemento mudam). */
    function notFoundStateHtml(title, text) {
        return emptyStateHtml({
            title,
            text: text === undefined
                ? 'O conteúdo pode ter sido removido ou o link está incorreto.'
                : text,
            icon: 'ph-smiley-sad',
            showHomeCta: true
        });
    }

    function heroRailItemHtml(item) {
        const cat = item.categories || {};
        return `
<a href="${escapeAttr(articleUrl(item.slug))}" class="hero-rail-item text-decoration-none">
  ${responsiveFeaturedHtml(item.featured_image || '', item.title, {
      className: 'hero-rail-thumb',
      width: 176,
      height: 110,
      sizes: '(max-width: 991.98px) 120px, 176px',
      lazy: true
  })}
  <div class="hero-rail-body">
    <span class="category-badge">${escapeHtml(cat.name || '')}</span>
    <h2 class="hero-rail-title font-editorial"><span class="title-ink">${escapeHtml(item.title)}</span></h2>
  </div>
</a>`;
    }

    async function renderHero() {
        const cycleToken = pageCycleToken;
        const section = document.getElementById('hero-section');
        if (!section || !window.API) {
            if (section) section.removeAttribute('aria-busy');
            return;
        }
        const shellStartedAt = Date.now();

        try {
            const [heroNews, latestNews] = await Promise.all([
                window.API.getHeroNews(),
                window.API.getLatestNews(8)
            ]);
            if (!isCurrentPageCycle(cycleToken)) return;

            if (!heroNews) {
                if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                    await window.PublicSkeleton.waitTextShell(shellStartedAt);
                }
                if (!isCurrentPageCycle(cycleToken)) return;
                showError(section, 'Nenhum destaque disponível no momento.');
                section.removeAttribute('aria-busy');
                return;
            }

            const cat = heroNews.categories || {};
            const authorObj = heroNews.authors || { name: 'Autor' };
            const authorName = authorObj.name || 'Autor';
            const heroId = heroNews.id != null ? String(heroNews.id) : '';
            const heroSlug = String(heroNews.slug || '');
            const heroSubtitle = heroNews.subtitle || heroNews.excerpt || '';
            const railItems = (Array.isArray(latestNews) ? latestNews : [])
                .filter((item) => {
                    if (!item) return false;
                    if (heroSlug && item.slug === heroSlug) return false;
                    if (heroId && item.id != null && String(item.id) === heroId) return false;
                    return true;
                })
                .slice(0, 3);

            featuredExcludeSlugs = new Set(
                [heroSlug, ...railItems.map((item) => String(item.slug || ''))].filter(Boolean)
            );

            const featuredCol = railItems.length ? 'col-lg-8' : 'col-12';
            const railHtml = railItems.length
                ? `
<div class="col-lg-4">
  <div class="hero-rail">
    ${railItems.map(heroRailItemHtml).join('')}
  </div>
</div>`
                : '';

            if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                await window.PublicSkeleton.waitTextShell(shellStartedAt);
            }
            if (!isCurrentPageCycle(cycleToken)) return;

            section.innerHTML = `
<div class="${featuredCol}">
  <a href="${escapeAttr(articleUrl(heroNews.slug))}" class="hero-card-link text-decoration-none d-block h-100">
    <div class="card border-0 overflow-hidden hero-card">
      ${responsiveFeaturedHtml(heroNews.featured_image || '', heroNews.title, {
          className: 'card-img hero-card-img',
          width: 1200,
          height: 500,
          sizes: railItems.length
              ? '(max-width: 991.98px) 100vw, 66vw'
              : '100vw',
          lazy: false,
          fetchPriority: 'high'
      })}
      <div class="card-img-overlay d-flex flex-column justify-content-end hero-card-overlay">
        <div class="col-md-8">
          <span class="category-badge">${escapeHtml(cat.name || '')}</span>
          <h1 class="card-title font-editorial hero-card-title"><span class="title-ink">${escapeHtml(heroNews.title)}</span></h1>
          <p class="card-text d-none d-md-block hero-card-excerpt">${escapeHtml(heroSubtitle)}</p>
          <div class="editorial-card-meta">
            <span class="hero-author">
              ${authorAvatarImgHtml(authorObj, 'hero-author-avatar')}
              <span>${escapeHtml(authorName)}</span>
            </span>
            <span><i class="ph ph-calendar-blank" aria-hidden="true"></i> ${escapeHtml(formatDate(heroNews.published_at))}</span>
            <span><i class="ph ph-clock" aria-hidden="true"></i> ${escapeHtml(String(heroNews.reading_time || 5))} min</span>
          </div>
        </div>
      </div>
    </div>
  </a>
</div>
${railHtml}`;
            section.classList.add('g-4');
            section.removeAttribute('aria-busy');
            if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                window.PublicSkeleton.enter(section);
            }
        } catch (err) {
            if (!isCurrentPageCycle(cycleToken)) return;
            console.error(err);
            showError(section, 'Não foi possível carregar o destaque.');
            section.removeAttribute('aria-busy');
        }
    }

    let latestOffset = 0;
    let latestAll = null;
    let latestLoading = false;
    let latestHasMore = true;
    /* Lote de 6 itens fecha exatamente 3 linhas completas no grid de 2 colunas:
       Linha 1: 1 Featured (2 colunas)
       Linha 2: 1 Standard (coluna 1) + 2 Compacts empilhados em Stack (coluna 2)
       Linha 3: 2 Standards (colunas 1 e 2) */
    const LATEST_PAGE = 6;
    /** Slugs já no hero/rail — “Últimas” não deve repetir o featured. */
    let featuredExcludeSlugs = new Set();

    function buildAdSlotHtml() {
        return `<aside class="latest-news-ad-slot" data-ad-slot="latest-news-compact" aria-label="Publicidade">` +
            `<a href="https://open.spotify.com" target="_blank" rel="noopener noreferrer" class="latest-news-ad-banner" title="Ouça o Qualquer Tecla também no Spotify">` +
            `<span class="latest-news-ad-pill">Publicidade</span>` +
            `<img src="assets/img/brand/banner-spotify-anime.jpg?v=20261206mustard1" alt="Ouça o Qualquer Tecla também no Spotify" class="latest-news-ad-img" loading="lazy" width="1200" height="400">` +
            `</a>` +
            `</aside>`;
    }

    function buildLatestBatchHtml(slice) {
        let html = '';
        let i = 0;
        while (i < slice.length) {
            const rel = i % 6;
            if (rel === 0) {
                html += newsCardHtml(slice[i], '', 'featured');
                i += 1;
            } else if (rel === 1) {
                html += newsCardHtml(slice[i], '', 'standard');
                i += 1;
            } else if (rel === 2) {
                if (i + 1 < slice.length) {
                    const c1 = newsCardHtml(slice[i], '', 'compact');
                    const c2 = newsCardHtml(slice[i + 1], '', 'compact');
                    html += `<div class="latest-news-compact-stack">${c1}${c2}${buildAdSlotHtml()}</div>`;
                    i += 2;
                } else {
                    html += newsCardHtml(slice[i], '', 'compact');
                    i += 1;
                }
            } else {
                html += newsCardHtml(slice[i], '', 'standard');
                i += 1;
            }
        }
        return html;
    }

    function setLatestLoadMoreVisible(active) {
        const btn = document.getElementById('load-more-news');
        if (!btn) return;
        btn.hidden = !active;
        btn.disabled = !active;
    }

    let latestLoaderCleanup = null;

    function cleanupLatestLoader() {
        if (typeof latestLoaderCleanup === 'function') {
            latestLoaderCleanup();
            latestLoaderCleanup = null;
        }
    }

    function setLatestLoaderVisible(active) {
        const actions = document.querySelector('.latest-news-actions');
        if (!actions) return;

        actions.classList.toggle('is-loading', active);

        let loader = document.getElementById('qt-load-more-loader');
        if (!loader) {
            cleanupLatestLoader();
            loader = document.createElement('img');
            loader.id = 'qt-load-more-loader';
            loader.src = `${window.SITE_BASE || ''}assets/img/load-more-loader.svg?v=20261209mustard5`;
            loader.alt = 'Carregando mais notícias';
            loader.hidden = true;
            actions.appendChild(loader);

            const positionLoader = () => {
                if (loader.hidden) return;
                const button = document.getElementById('load-more-news');
                if (!button) return;
                const rect = button.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) {
                    return;
                }
                loader.style.left = `${rect.left + (rect.width / 2)}px`;
                loader.style.top = `${rect.top + (rect.height / 2) - (loader.offsetHeight / 2)}px`;
            };

            loader.__qtPositionLoader = positionLoader;
            window.addEventListener('resize', positionLoader, { passive: true });
            window.addEventListener('scroll', positionLoader, { passive: true });
            const scrollTargets = Array.from(
                document.querySelectorAll('#page-scroll, .ss-wrapper, .ss-content')
            );
            scrollTargets.forEach((element) => {
                element.addEventListener('scroll', positionLoader, { passive: true });
            });
            latestLoaderCleanup = () => {
                window.removeEventListener('resize', positionLoader);
                window.removeEventListener('scroll', positionLoader);
                scrollTargets.forEach((element) => {
                    element.removeEventListener('scroll', positionLoader);
                });
                loader.hidden = true;
            };
        }

        loader.hidden = !active;
        if (active) {
            const positionLoader = loader.__qtPositionLoader;
            if (typeof positionLoader === 'function') {
                positionLoader();
                window.requestAnimationFrame(positionLoader);
            }
        }
    }

    async function renderLatestNews(append) {
        const cycleToken = pageCycleToken;
        const container = document.getElementById('latest-news-container');
        if (!container || !window.API) {
            if (container) container.removeAttribute('aria-busy');
            return;
        }
        if (latestLoading) return;
        if (append && !latestHasMore) return;

        latestLoading = true;
        const shellStartedAt = !append ? Date.now() : 0;
        const appendStartedAt = append ? Date.now() : 0;
        const btn = document.getElementById('load-more-news');
        if (append && btn) {
            btn.disabled = true;
            btn.setAttribute('aria-busy', 'true');
            setLatestLoaderVisible(true);
            btn.style.visibility = 'hidden';
            btn.style.pointerEvents = 'none';
        }

        try {
            if (!append) {
                latestOffset = 0;
                latestAll = null;
                latestHasMore = true;
            }

            if (!latestAll) {
                const raw = await window.API.getLatestNews(100);
                if (!isCurrentPageCycle(cycleToken)) return;
                latestAll = (Array.isArray(raw) ? raw : []).filter((item) => {
                    if (!item) return false;
                    const slug = String(item.slug || '');
                    if (slug && featuredExcludeSlugs.has(slug)) return false;
                    return true;
                });
            }

            const slice = latestAll.slice(latestOffset, latestOffset + LATEST_PAGE);

            if (!append && latestAll.length === 0) {
                if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                    await window.PublicSkeleton.waitTextShell(shellStartedAt);
                }
                if (!isCurrentPageCycle(cycleToken)) return;
                showError(container, 'Nenhuma notícia publicada ainda.');
                latestHasMore = false;
                setLatestLoadMoreVisible(false);
                container.removeAttribute('aria-busy');
                return;
            }

            if (!append) {
                if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                    await window.PublicSkeleton.waitTextShell(shellStartedAt);
                }
                if (!isCurrentPageCycle(cycleToken)) return;
                container.innerHTML = '';
            }

            const cardsHtml = buildLatestBatchHtml(slice);
            container.insertAdjacentHTML('beforeend', cardsHtml);

            if (!append && window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                window.PublicSkeleton.enter(container);
            }

            latestOffset += slice.length;
            latestHasMore = latestOffset < latestAll.length;
            if (!append) setLatestLoadMoreVisible(latestHasMore);
            container.removeAttribute('aria-busy');
        } catch (err) {
            if (!isCurrentPageCycle(cycleToken)) return;
            console.error(err);
            if (!append) {
                showError(container, 'Erro ao carregar notícias.');
                setLatestLoadMoreVisible(false);
                container.removeAttribute('aria-busy');
            }
        } finally {
            if (append) {
                const elapsed = Date.now() - appendStartedAt;
                if (elapsed < 600) {
                    await new Promise((resolve) => setTimeout(resolve, 600 - elapsed));
                }
            }

            latestLoading = false;
            if (!isCurrentPageCycle(cycleToken)) return;
            if (append && btn) {
                setLatestLoaderVisible(false);
                btn.removeAttribute('aria-busy');
                btn.style.removeProperty('visibility');
                btn.style.removeProperty('pointer-events');
                setLatestLoadMoreVisible(latestHasMore);
            }
        }
    }

async function renderMostRead() {
        const cycleToken = pageCycleToken;
        const container = document.getElementById('most-read-container');
        if (!container || !window.API) {
            if (container) container.removeAttribute('aria-busy');
            return;
        }
        const shellStartedAt = Date.now();
    
        try {
            const news = await window.API.getMostReadNews(5);
            if (!isCurrentPageCycle(cycleToken)) return;
            if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                await window.PublicSkeleton.waitTextShell(shellStartedAt);
            }
            if (!isCurrentPageCycle(cycleToken)) return;
            if (!news.length) {
                container.innerHTML = emptyStateHtml({
                    title: 'Nenhuma matéria ranqueada ainda.',
                    text: '',
                    icon: 'ph-chart-bar',
                    compact: true,
                    showHomeCta: false
                });
                container.removeAttribute('aria-busy');
                return;
            }

            container.innerHTML = news
                .map((item, index) => {
                    const cat = item.categories || {};
                    return `
<a href="${escapeAttr(articleUrl(item.slug))}" class="text-decoration-none d-block most-read-link">
                <div class="d-flex gap-3 align-items-start">
    <span class="font-ui m-0 most-read-rank">${index + 1}</span>
                    <div>
      <span class="category-badge mb-1">${escapeHtml(cat.name || '')}</span>
      <h3 class="font-editorial h6 mb-0 most-read-title"><span class="title-ink">${escapeHtml(item.title)}</span></h3>
                    </div>
                </div>
</a>`;
                })
                .join('');
            if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                window.PublicSkeleton.enter(container);
            }
            container.removeAttribute('aria-busy');
        } catch (err) {
            if (!isCurrentPageCycle(cycleToken)) return;
            console.error(err);
            container.innerHTML = emptyStateHtml({
                title: 'Não foi possível carregar as mais lidas.',
                text: '',
                icon: 'ph-warning-circle',
                compact: true,
                showHomeCta: false
            });
            container.removeAttribute('aria-busy');
        }
    }

    function newsletterBoxHtml() {
        return `
<h2 id="newsletter-heading" class="visually-hidden">Newsletter</h2>
<div class="newsletter-deco" aria-hidden="true">
  <i class="ph-fill ph-envelope"></i>
</div>
<p class="newsletter-box-text">Receba os destaques editoriais do Qualquer Tecla no seu e-mail.</p>
<form id="newsletter-form" novalidate aria-labelledby="newsletter-heading">
  <div class="input-group">
    <label for="newsletter-email" class="visually-hidden">E-mail</label>
    <input type="email" id="newsletter-email" class="form-control shadow-none" placeholder="Seu melhor e-mail" required autocomplete="email">
    <button class="btn btn-gold" type="submit">Assinar</button>
  </div>
  <p id="newsletter-feedback" class="small mt-2 mb-0" role="status"></p>
</form>`;
    }

    async function hydrateNewsletter() {
        const box = document.querySelector('#main-content .newsletter-box');
        if (!box) return;
        /* HTML estático sem dependência de API — sem waitTextShell artificial */
        box.innerHTML = newsletterBoxHtml();
        box.removeAttribute('aria-busy');
        if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
            window.PublicSkeleton.enter(box);
        }
        initNewsletter();
    }

    function initNewsletter() {
        const form = document.getElementById('newsletter-form');
        if (!form || form.dataset.newsletterBound === '1') return;
        form.dataset.newsletterBound = '1';

        const emailInput = document.getElementById('newsletter-email') || form.querySelector('input[type="email"]');
        const feedback = document.getElementById('newsletter-feedback');
        const submitBtn = form.querySelector('button[type="submit"]');
        const copyEl = (() => {
            const box = form.closest('.newsletter-box');
            return box ? box.querySelector('.newsletter-box-text') : null;
        })();

        if (copyEl && window.SiteLayout && typeof window.SiteLayout.readSiteSettingsSync === 'function') {
            const settings = window.SiteLayout.readSiteSettingsSync();
            const brand =
                typeof window.SiteLayout.brandDisplayName === 'function'
                    ? window.SiteLayout.brandDisplayName(settings.siteName)
                    : String(settings.siteName || 'Qualquer Tecla');
            copyEl.textContent = `Receba os destaques editoriais do ${brand} no seu e-mail.`;
        }

        function setFeedback(type, message) {
            if (!feedback) return;
            feedback.hidden = !message;
            feedback.textContent = message || '';
            feedback.classList.remove('text-danger', 'text-success', 'text-secondary', 'is-newsletter-error', 'is-newsletter-success');
            if (type === 'error') {
                feedback.classList.add('text-danger', 'is-newsletter-error');
            } else if (type === 'success') {
                feedback.classList.add('text-success', 'is-newsletter-success');
            } else if (type === 'info') {
                feedback.classList.add('text-secondary');
            }
        }

        function setLoading(loading) {
            if (!submitBtn) return;
            submitBtn.disabled = !!loading;
            submitBtn.classList.toggle('is-loading', !!loading);
            submitBtn.setAttribute('aria-busy', loading ? 'true' : 'false');
            if (loading) {
                submitBtn.dataset.label = submitBtn.textContent;
                submitBtn.textContent = 'Enviando…';
            } else if (submitBtn.dataset.label) {
                submitBtn.textContent = submitBtn.dataset.label;
                delete submitBtn.dataset.label;
            }
        }

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const raw = emailInput ? emailInput.value : '';
            setFeedback('', '');

            const store = window.NewsletterStore;
            const api = window.API;
            const validate =
                (store && typeof store.isValidEmail === 'function' && store.isValidEmail.bind(store)) ||
                ((value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || '').trim()));

            if (!validate(raw)) {
                setFeedback('error', 'Informe um e-mail válido.');
                if (emailInput) {
                    emailInput.setAttribute('aria-invalid', 'true');
                    emailInput.focus();
                }
                return;
            }

            if (emailInput) emailInput.setAttribute('aria-invalid', 'false');
            setLoading(true);

            try {
                const result =
                    api && typeof api.subscribeNewsletter === 'function'
                        ? await api.subscribeNewsletter(raw)
                        : await store.subscribe(raw);

                if (result.status === 'already') {
                    setFeedback('success', 'Este e-mail já está inscrito. Você continua recebendo os destaques.');
                } else {
                    setFeedback('success', 'Inscrição confirmada. Você receberá os destaques neste e-mail.');
                }
                form.reset();
                if (emailInput) emailInput.blur();
            } catch (err) {
                console.error('[Newsletter]', err);
                setFeedback('error', (err && err.message) || 'Não foi possível concluir a inscrição.');
                if (emailInput) emailInput.focus();
            } finally {
                setLoading(false);
            }
        });
    }

    window.toggleSearch = function toggleSearch(e) {
        if (e) e.preventDefault();
        const overlay = document.getElementById('searchOverlay');
        const openBtn = document.getElementById('searchOpenBtn');
        if (!overlay || overlay.dataset.animating === '1') return;

        const panel = overlay.querySelector('.search-container');
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const willOpen = !overlay.classList.contains('active');

        const getFocusable = () =>
            Array.from(
                overlay.querySelectorAll(
                    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
                )
            ).filter((el) => {
                if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
                if (el.hasAttribute('hidden')) return false;
                const style = window.getComputedStyle(el);
                return style.visibility !== 'hidden' && style.display !== 'none';
            });

        if (!overlay._backdropBound) {
            overlay.addEventListener('click', (ev) => {
                if (ev.target !== overlay) return;
                if (!overlay.classList.contains('active') || overlay.dataset.animating === '1') return;
                toggleSearch(ev);
            });
            overlay._backdropBound = true;
        }

        if (willOpen) {
            const opener =
                (e && e.currentTarget) ||
                openBtn ||
                (document.activeElement instanceof HTMLElement ? document.activeElement : null);
            overlay._searchOpener = opener;

            overlay.classList.remove('is-closing');
            overlay.hidden = false;
            overlay.setAttribute('aria-hidden', 'false');
            void (panel && panel.offsetWidth);
            overlay.classList.add('active');
            document.documentElement.classList.add('search-open');
            if (openBtn) openBtn.setAttribute('aria-expanded', 'true');

            overlay._searchOpenTimer = setTimeout(
                () => {
                    overlay._searchOpenTimer = null;
                    if (!overlay.classList.contains('active') || overlay.hidden) return;
                    const input = document.getElementById('searchInput');
                    if (input) input.focus();
                },
                reduce ? 0 : 280
            );

            const onKey = (ev) => {
                if (ev.key === 'Escape') {
                    toggleSearch();
                    return;
                }
                if (ev.key !== 'Tab') return;
                const focusables = getFocusable();
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (ev.shiftKey) {
                    if (document.activeElement === first || !overlay.contains(document.activeElement)) {
                        ev.preventDefault();
                        last.focus();
                    }
                } else if (
                    document.activeElement === last ||
                    !overlay.contains(document.activeElement)
                ) {
                    ev.preventDefault();
                    first.focus();
                }
            };
            document.addEventListener('keydown', onKey);
            overlay._searchEscHandler = onKey;
            return;
        }

        document.documentElement.classList.remove('search-open');
        if (openBtn) openBtn.setAttribute('aria-expanded', 'false');
        if (overlay._searchEscHandler) {
            document.removeEventListener('keydown', overlay._searchEscHandler);
            overlay._searchEscHandler = null;
        }

        const opener = overlay._searchOpener;
        overlay._searchOpener = null;
        if (overlay._searchOpenTimer) {
            clearTimeout(overlay._searchOpenTimer);
            overlay._searchOpenTimer = null;
        }

        const finishClose = () => {
            if (opener && typeof opener.focus === 'function') {
                try {
                    opener.focus();
                } catch (_) {
                    /* ignore */
                }
            }
            overlay.classList.remove('active', 'is-closing');
            overlay.hidden = true;
            overlay.setAttribute('aria-hidden', 'true');
            overlay.dataset.animating = '0';
            if (panel && overlay._searchTransitionEndHandler) {
                panel.removeEventListener('transitionend', overlay._searchTransitionEndHandler);
                overlay._searchTransitionEndHandler = null;
            }
            if (overlay._searchCloseTimer) {
                clearTimeout(overlay._searchCloseTimer);
                overlay._searchCloseTimer = null;
            }
        };

        const onTransitionEnd = (ev) => {
            if (!panel || ev.target !== panel || ev.propertyName !== 'transform') return;
            finishClose();
        };

        if (reduce || !panel) {
            finishClose();
            return;
        }

        overlay.dataset.animating = '1';
        overlay.classList.add('is-closing');
        overlay.classList.remove('active');
        void panel.offsetWidth;
        overlay._searchTransitionEndHandler = onTransitionEnd;
        panel.addEventListener('transitionend', onTransitionEnd);
        overlay._searchCloseTimer = setTimeout(finishClose, 450);
    };

let headerScrollBound = false;
let syncHeaderScrollNow = null;

function initHeaderScroll() {
    const header = document.querySelector('.main-header');
    if (!header) return;

    if (headerScrollBound) {
        if (typeof syncHeaderScrollNow === 'function') syncHeaderScrollNow();
        return;
    }
    headerScrollBound = true;

    const readScrollY = () => {
        if (window.SiteScrollbar && typeof window.SiteScrollbar.getScrollTop === 'function') {
            return Math.max(0, window.SiteScrollbar.getScrollTop());
        }
        return Math.max(0, window.scrollY || 0);
    };

    let ticking = false;
    let isAnimating = false;
    let lastScrollY = readScrollY();

    const HIDE_MIN_THRESHOLD = 60;
    const SCROLL_DOWN_DELTA = 15;
    const SCROLL_UP_DELTA = 30; // Maior intenção necessária para revelar
    const ANIMATION_DURATION = 300; // Tempo de trava da transição CSS para evitar loop

    const appHeader = document.getElementById('app-header');
    const reducedMotionQuery = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const syncWatermarkParallax = (scrollTop) => {
        if (reducedMotionQuery && reducedMotionQuery.matches) {
            document.documentElement.style.setProperty('--wm-parallax', '0px');
            return;
        }
        const offset = Math.round(Math.max(0, scrollTop) * 0.025 * 10) / 10;
        document.documentElement.style.setProperty('--wm-parallax', `${offset}px`);
    };
    const syncSidebarStickyTop = () => {
        if (!appHeader) return;
        const rect = appHeader.getBoundingClientRect();
        const bottom = Math.max(0, Math.round(rect.bottom));
        document.documentElement.style.setProperty('--sidebar-sticky-top', `${bottom + 24}px`);
    };

    const sync = () => {
        const currentScrollY = readScrollY();
        const isCompact = header.classList.contains('compact');
        syncWatermarkParallax(currentScrollY);

        // Sempre expandir se estiver muito perto do topo
        if (currentScrollY <= HIDE_MIN_THRESHOLD) {
            if (isCompact && !isAnimating) toggleState(false);
            lastScrollY = currentScrollY;
            syncSidebarStickyTop();
            return;
        }

        // Bloqueia a leitura de deltas enquanto o layout está sofrendo resize da animação
        if (isAnimating) {
            syncSidebarStickyTop();
            return;
        }

        const delta = currentScrollY - lastScrollY;

        // Rolando para baixo de forma intencional
        if (delta > SCROLL_DOWN_DELTA && currentScrollY > HIDE_MIN_THRESHOLD) {
            if (!isCompact) toggleState(true);
            else lastScrollY = currentScrollY; // Atualiza base se já estiver compacto
        } 
        // Rolando para cima de forma intencional
        else if (delta < -SCROLL_UP_DELTA) {
            if (isCompact) toggleState(false);
            else lastScrollY = currentScrollY; // Atualiza base se já estiver expandido
        }
        syncSidebarStickyTop();
    };

    const toggleState = (shouldCompact) => {
        isAnimating = true;
        if (shouldCompact) {
            header.classList.add('compact');
            
            // Corrige o "Dropdown Fantasma": fecha qualquer menu aberto no subnav ao rolar para baixo
            const openDropdowns = header.querySelectorAll('.dropdown-toggle.show');
            openDropdowns.forEach(btn => {
                if (window.bootstrap && bootstrap.Dropdown) {
                    const inst = bootstrap.Dropdown.getInstance(btn);
                    if (inst) inst.hide();
                }
            });
        } else {
            header.classList.remove('compact');
        }
        
        // Aguarda a transição terminar. Zera lastScrollY para o valor ESTÁVEL pós-animação
        // impedindo que os pulos automáticos do navegador causem re-trigger (loop).
        setTimeout(() => {
            lastScrollY = readScrollY();
            isAnimating = false;
            syncSidebarStickyTop();
        }, ANIMATION_DURATION);
    };

    syncHeaderScrollNow = () => {
        const currentScrollY = readScrollY();
        lastScrollY = currentScrollY;
        isAnimating = false;
        syncWatermarkParallax(currentScrollY);
        if (currentScrollY <= HIDE_MIN_THRESHOLD) {
            header.classList.remove('compact');
        } else {
            sync();
        }
    };

    sync();

    window.addEventListener(
        'scroll',
        () => {
            if (ticking) return;
            ticking = true;
            requestAnimationFrame(() => {
                sync();
                ticking = false;
            });
        },
        { passive: true }
    );

    window.addEventListener('resize', syncSidebarStickyTop, { passive: true });
    if (appHeader) {
        if (typeof ResizeObserver === 'function') {
            new ResizeObserver(syncSidebarStickyTop).observe(appHeader);
        }
        if (typeof MutationObserver === 'function') {
            new MutationObserver(syncSidebarStickyTop).observe(appHeader, {
                attributes: true,
                attributeFilter: ['style']
            });
        }
    }
}

    /**
     * Mark the subnav link matching the current page with aria-current="page".
     * Matches by comparing the `slug` query param in categoria.html URLs.
     */
    function initActiveSubnavLink() {
        document
            .querySelectorAll('.main-header-subnav-list [aria-current], .mobile-menu-offcanvas [aria-current]')
            .forEach((el) => el.removeAttribute('aria-current'));

        const normalizePath = (pathname) => {
            const trimmed = String(pathname || '/').replace(/\/$/, '') || '/';
            return trimmed === '/index.html' ? '/' : trimmed;
        };

        const currentUrl = new URL(window.location.href);
        const currentSlug = currentUrl.searchParams.get('slug');
        const currentPath = normalizePath(currentUrl.pathname);

        function markIfMatch(link) {
            if (!link || !link.getAttribute('href')) return false;
            try {
                const linkUrl = new URL(link.href, window.location.origin);
                const linkSlug = linkUrl.searchParams.get('slug');
                const linkPath = normalizePath(linkUrl.pathname);
                if (currentSlug && linkSlug && currentSlug === linkSlug && currentPath === linkPath) {
                    link.setAttribute('aria-current', 'page');
                    return true;
                }
                if (!currentSlug && !linkSlug && currentPath === linkPath) {
                    link.setAttribute('aria-current', 'page');
                    return true;
                }
            } catch (_) { /* ignore */ }
            return false;
        }

        document
            .querySelectorAll(
                '.main-header-subnav-list a.main-header-link:not(.dropdown-toggle), .main-header-subnav-list a.dropdown-item, a.mobile-menu-item, a.mobile-menu-sublink'
            )
            .forEach((link) => {
                if (!markIfMatch(link)) return;
                if (link.classList.contains('dropdown-item')) {
                    const toggle = link
                        .closest('.main-header-item--link, .dropdown')
                        ?.querySelector('.dropdown-toggle');
                    if (toggle) toggle.setAttribute('aria-current', 'true');
                }
                if (link.classList.contains('mobile-menu-sublink')) {
                    const collapse = link.closest('.collapse');
                    const parentToggle = collapse?.previousElementSibling;
                    if (parentToggle && parentToggle.matches('button, a')) {
                        parentToggle.setAttribute('aria-current', 'true');
                    }
                }
            });
    }

    /* v2: invalida sessões antigas marcadas com three-load-failed do CDN cdnjs. */
    const LIQUID_SESSION_KEY = 'qualquer-tecla_liquid_static_v2';
    const LIQUID_SCRIPT_TIMEOUT_MS = 8000;
    const LIQUID_ASSET_VERSION = '20261205liquid2';
    const LIQUID_DEBUG = false;
    const LIQUID_SESSION_REASONS = new Set([
        'three-load-failed',
        'script-timeout',
        'fx-load-failed',
        'webgl-unavailable',
        'shader-failed',
        'context-lost'
    ]);

    function liquidDebug(...args) {
        if (LIQUID_DEBUG) console.debug('[Liquid]', ...args);
    }

    function prefersReducedLiquidMotion() {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }

    function isTechnicalLiquidReason(reason) {
        return LIQUID_SESSION_REASONS.has(String(reason || ''));
    }

    function hasLiquidSessionFallback() {
        try {
            const stored = sessionStorage.getItem(LIQUID_SESSION_KEY);
            liquidDebug('session fallback:', stored);
            return stored && isTechnicalLiquidReason(stored) ? stored : '';
        } catch (_) {
            return '';
        }
    }

    function measureStaticWordmarkFontSize(container, text) {
        const width = container.clientWidth;
        const cssSize = parseFloat(window.getComputedStyle(container).fontSize) || 0;
        const height = Math.max(
            container.clientHeight,
            cssSize > 0 ? cssSize * 0.92 : 0,
            Math.min(window.innerWidth * 0.14, window.innerHeight * 0.28, 360)
        );
        if (width < 1 || height < 1) return null;

        const computed = window.getComputedStyle(container);
        const fontFamily =
            computed.fontFamily ||
            '"Genos", "Bricolage Grotesque", system-ui, sans-serif';
        const rawWeight = computed.fontWeight || '700';
        const fontWeight = rawWeight === 'bold' || Number(rawWeight) >= 700 ? '700' : rawWeight;
        const letterSpacing = computed.letterSpacing || 'normal';
        const wordSpacing = computed.wordSpacing || '0px';

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        const insetX = Math.max(2, width * 0.012);
        const insetY = height * 0.04;
        const usableW = Math.max(2, width - insetX * 2);
        const usableH = Math.max(2, height - insetY * 2);
        const widthFill = 0.95;

        const applyFont = (size) => {
            ctx.font = `${fontWeight} ${size}px ${fontFamily}`;
            if (typeof ctx.letterSpacing !== 'undefined') {
                ctx.letterSpacing = letterSpacing;
            }
            if (typeof ctx.wordSpacing !== 'undefined') {
                ctx.wordSpacing = wordSpacing;
            }
        };

        const measure = (size) => {
            applyFont(size);
            const m = ctx.measureText(text);
            const ascent = m.actualBoundingBoxAscent || size * 0.8;
            const descent = m.actualBoundingBoxDescent || size * 0.2;
            const strokeW = Math.max(1, size * 0.01);
            return {
                width: m.width + strokeW,
                height: ascent + descent + strokeW
            };
        };

        let fontSize = usableW * 0.12;
        let fit = measure(fontSize);
        if (fit.width > 0) {
            fontSize *= (usableW * widthFill) / fit.width;
            fit = measure(fontSize);
        }
        if (fit.height > usableH) {
            fontSize *= usableH / fit.height;
        }
        return fontSize;
    }

    function layoutStaticWordmark(container) {
        if (!container || !container.classList.contains('is-liquid-static')) return;

        const run = () => {
            const text = String(
                container.dataset.text ||
                    (window.SiteLayout && typeof window.SiteLayout.brandLockupTextMassive === 'function'
                        ? window.SiteLayout.brandLockupTextMassive()
                        : 'QUALQUER TECLA')
            );
            const fontSize = measureStaticWordmarkFontSize(container, text);
            if (fontSize && fontSize > 0) {
                container.style.setProperty('--static-wordmark-font-size', `${fontSize}px`);
            }
        };

        const fontsReady =
            document.fonts && typeof document.fonts.ready !== 'undefined'
                ? document.fonts.ready
                : Promise.resolve();

        fontsReady.then(() => {
            requestAnimationFrame(() => {
                run();
                requestAnimationFrame(run);
            });
        });
    }

    let staticWordmarkResizeCleanup = null;

    function cleanupStaticWordmarkResize() {
        if (typeof staticWordmarkResizeCleanup === 'function') {
            const fn = staticWordmarkResizeCleanup;
            staticWordmarkResizeCleanup = null;
            fn();
        }
    }

    function bindStaticWordmarkResize(container) {
        if (!container) return;
        if (container.dataset.staticLayoutBound === '1' && typeof staticWordmarkResizeCleanup === 'function') {
            return;
        }
        cleanupStaticWordmarkResize();

        let boundContainer = container;
        let resizeTimer = null;
        boundContainer.dataset.staticLayoutBound = '1';

        const onResize = () => {
            if (!boundContainer || !boundContainer.isConnected) {
                cleanupStaticWordmarkResize();
                return;
            }
            if (!boundContainer.classList.contains('is-liquid-static')) return;
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (boundContainer && boundContainer.isConnected) {
                    layoutStaticWordmark(boundContainer);
                }
            }, 150);
        };
        window.addEventListener('resize', onResize, { passive: true });
        staticWordmarkResizeCleanup = () => {
            clearTimeout(resizeTimer);
            resizeTimer = null;
            window.removeEventListener('resize', onResize);
            if (boundContainer) {
                delete boundContainer.dataset.staticLayoutBound;
                boundContainer = null;
            }
        };
    }

    function activateMassiveBrandStatic(container, reason, options) {
        if (!container || container.classList.contains('is-liquid-static')) return;

        const opts = options && typeof options === 'object' ? options : {};
        const persistSession = opts.persistSession !== false;
        const reasonStr = String(reason || '');
        liquidDebug('fallback:', reasonStr);

        container.classList.add('is-liquid-static');
        container.dataset.liquid = 'false';
        if (reasonStr) {
            container.dataset.liquidFallbackReason = reasonStr;
        }

        const inst = container.__liquidInstance;
        if (inst && typeof inst.destroy === 'function') {
            inst.destroy();
        } else if (inst && inst.rafId != null) {
            cancelAnimationFrame(inst.rafId);
        }
        container.__liquidInstance = null;

        container.querySelectorAll('canvas').forEach((el) => el.remove());
        delete container.dataset.liquidInit;
        delete container.dataset.liquidBooting;

        if (persistSession && isTechnicalLiquidReason(reasonStr)) {
            try {
                sessionStorage.setItem(LIQUID_SESSION_KEY, reasonStr);
            } catch (_) {
                /* ignore */
            }
        }

        layoutStaticWordmark(container);
        bindStaticWordmarkResize(container);
    }

    window.QualquerTeclaMassiveBrand = {
        activateStatic: activateMassiveBrandStatic,
        layoutStatic: layoutStaticWordmark,
        bindStaticResize: bindStaticWordmarkResize,
        cleanupStaticResize: cleanupStaticWordmarkResize
    };

    function bootLiquidEffect(container) {
        if (!container || container.classList.contains('is-liquid-static')) return;
        if (!window.LiquidDistortion || typeof window.LiquidDistortion.boot !== 'function') {
            activateMassiveBrandStatic(container, 'fx-load-failed');
            return;
        }
        window.LiquidDistortion.boot(container, activateMassiveBrandStatic);
    }

    const THREE_MODULE_CDN =
        'https://cdn.jsdelivr.net/npm/three@0.185.1/build/three.module.min.js';

    function loadLiquidScripts(container) {
        if (!container || window.__liquidLoadStarted) return;
        window.__liquidLoadStarted = true;

        const base = window.SITE_BASE || '';
        let settled = false;

        const finishWithFallback = (reason) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            activateMassiveBrandStatic(container, reason);
        };

        const timeoutId = setTimeout(() => {
            finishWithFallback('script-timeout');
        }, LIQUID_SCRIPT_TIMEOUT_MS);

        const onFxReady = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            bootLiquidEffect(container);
        };

        const loadFx = () => {
            if (settled) return;
            const fx = document.createElement('script');
            fx.src = `${base}assets/js/liquid-distortion.js?v=${LIQUID_ASSET_VERSION}`;
            fx.onload = onFxReady;
            fx.onerror = () => finishWithFallback('fx-load-failed');
            document.body.appendChild(fx);
        };

        if (window.THREE) {
            loadFx();
            return;
        }

        import(THREE_MODULE_CDN)
            .then((threeModule) => {
                if (settled) return;
                window.THREE = threeModule;
                loadFx();
            })
            .catch(() => finishWithFallback('three-load-failed'));
    }

    /** Antecipa Genos (textura/estático). */
    function preloadMassiveBrandVisuals() {
        if (window.__massiveBrandPreloadStarted) return;
        window.__massiveBrandPreloadStarted = true;

        if (document.fonts && typeof document.fonts.load === 'function') {
            try {
                document.fonts.load('700 1em Genos').catch(() => {});
            } catch (_) {
                /* ignore */
            }
        }
    }

    /** Carrega os scripts WebGL somente quando o brand se aproxima da viewport. */
    function initLiquidLazy() {
        const target = document.querySelector('.massive-brand-text[data-liquid="true"]');
        if (!target) return;

        const start = () => {
            preloadMassiveBrandVisuals();
            if (prefersReducedLiquidMotion()) {
                activateMassiveBrandStatic(target, 'reduced-motion', { persistSession: false });
                return;
            }
            const sessionReason = hasLiquidSessionFallback();
            if (sessionReason) {
                activateMassiveBrandStatic(target, sessionReason);
                return;
            }
            liquidDebug('attempting WebGL');
            loadLiquidScripts(target);
        };

        if ('IntersectionObserver' in window) {
            const io = new IntersectionObserver(
                (entries) => {
                    if (entries.some((e) => e.isIntersecting)) {
                        start();
                        io.disconnect();
                    }
                },
                /* Antecipa o boot enquanto o usuário ainda está acima do footer */
                { rootMargin: '600px 0px' }
            );
            io.observe(target);
        } else {
            start();
        }
    }

    // Páginas
    async function initCategoryPage(overrideSlug) {
        const cycleToken = pageCycleToken;
        const feed = document.getElementById('category-feed');
        if (!feed || !window.API) {
            if (feed) feed.removeAttribute('aria-busy');
            const nameElEarly = document.getElementById('categoryName');
            if (nameElEarly) {
                if (nameElEarly.getAttribute('aria-busy') === 'true' || nameElEarly.querySelector('.qt-skel-line')) {
                    nameElEarly.textContent = 'Editoria';
                }
                nameElEarly.removeAttribute('aria-busy');
            }
            return;
        }
        const shellStartedAt = Date.now();

        const params = new URLSearchParams(window.location.search);
        const slugRaw = overrideSlug != null ? overrideSlug : params.get('slug');
        const slug = String(slugRaw || '').trim();

        /** Destinos 301 editoriais para slugs removidos na Taxonomia v2. */
        const LEGACY_CATEGORY_REDIRECTS = {
            negocios: 'tech',
            politica: 'cultura-digital'
        };

        const setRobots = (content) => {
            let el = document.querySelector('meta[name="robots"]');
            if (!el) {
                el = document.createElement('meta');
                el.setAttribute('name', 'robots');
                document.head.appendChild(el);
            }
            el.setAttribute('content', content);
        };

        const setMetaProperty = (property, content) => {
            let el = document.querySelector(`meta[property="${property}"]`);
            if (!el) {
                el = document.createElement('meta');
                el.setAttribute('property', property);
                document.head.appendChild(el);
            }
            el.setAttribute('content', content);
        };

        const nameEl = document.getElementById('categoryName');
        const descEl = document.getElementById('categoryDescription');
        const subnavEl = document.getElementById('categorySubnav');
        const btn = document.getElementById('load-more-category');

        const clearRobotsNoindex = () => {
            const el = document.querySelector('meta[name="robots"]');
            if (!el) return;
            const content = String(el.getAttribute('content') || '').toLowerCase();
            if (content.includes('noindex')) {
                el.setAttribute('content', 'index,follow');
            }
        };

        const setCategoryHeading = (label, description, slug) => {
            const title = String(label || '').trim() || 'Editoria';
            if (nameEl) {
                nameEl.textContent = title;
                nameEl.removeAttribute('aria-busy');
            }
            const mark = categoryWatermarkLabel(title, slug);
            setCategoryWatermarkText(mark.toLocaleUpperCase('pt-BR'));
            if (descEl) {
                const text = String(description || '').trim();
                descEl.textContent = text;
                descEl.hidden = !text;
            }
        };

        const renderCategorySubnav = (hubSlug) => {
            if (!subnavEl) return;
            subnavEl.innerHTML = '';
            subnavEl.hidden = true;
            if (!hubSlug || !window.SiteState || !Array.isArray(window.SiteState.categories)) {
                return;
            }
            const children = window.SiteState.categories.filter(
                (c) => c && c.parent === hubSlug && c.slug
            );
            if (!children.length) return;

            const list = document.createElement('ul');
            list.className = 'category-subnav-list';
            children.forEach((c) => {
                const li = document.createElement('li');
                const a = document.createElement('a');
                a.href = categoryUrl(c.slug);
                a.textContent = c.name || c.slug;
                li.appendChild(a);
                list.appendChild(li);
            });
            subnavEl.appendChild(list);
            subnavEl.hidden = false;
        };

        const showCategoryNotFound = (message) => {
            setRobots('noindex,follow');
            if (subnavEl) {
                subnavEl.innerHTML = '';
                subnavEl.hidden = true;
            }
            setCategoryHeading(
                'Editoria não encontrada',
                'Esta editoria não faz parte da cobertura do Qualquer Tecla.'
            );
            document.title = 'Editoria não encontrada | Qualquer Tecla';
            const metaDesc = document.querySelector('meta[name="description"]');
            if (metaDesc) {
                metaDesc.setAttribute(
                    'content',
                    'Editoria não encontrada no portal Qualquer Tecla.'
                );
            }
            let canonical = document.querySelector('link[rel="canonical"]');
            if (canonical) {
                canonical.setAttribute('href', 'https://qualquertecla.com.br/');
            }
            feed.innerHTML = `<div class="col-12">${notFoundStateHtml(
                message ||
                    'Editoria não encontrada. Confira as editorias no menu ou volte ao início.'
            )}</div>`;
            feed.removeAttribute('aria-busy');
            if (btn) btn.hidden = true;
        };

        if (!slug) {
            showCategoryNotFound(
                'Nenhuma editoria especificada. Escolha uma categoria no menu.'
            );
            return;
        }

        if (Object.prototype.hasOwnProperty.call(LEGACY_CATEGORY_REDIRECTS, slug)) {
            const dest = LEGACY_CATEGORY_REDIRECTS[slug];
            const url = `${window.SITE_BASE || ''}categoria.html?slug=${encodeURIComponent(dest)}`;
            if (window.history && typeof window.history.replaceState === 'function') {
                try {
                    const prevState =
                        window.history.state && typeof window.history.state === 'object'
                            ? window.history.state
                            : {};
                    const nextHref = new URL(url, window.location.href).href;
                    window.history.replaceState({ ...prevState, url: nextHref }, '', nextHref);
                    if (
                        window.SitePageTransition &&
                        typeof window.SitePageTransition.syncCurrentUrl === 'function'
                    ) {
                        window.SitePageTransition.syncCurrentUrl();
                    }
                    return initCategoryPage(dest);
                } catch (_) {
                    /* fallback abaixo */
                }
            }
            if (window.SitePageTransition && typeof window.SitePageTransition.go === 'function') {
                window.SitePageTransition.go(url, { replace: true });
            } else {
                window.location.replace(url);
            }
            return;
        }

        try {
            const cat = await window.API.getCategoryBySlug(slug);
            if (!isCurrentPageCycle(cycleToken)) return;

            if (!cat) {
                showCategoryNotFound();
                return;
            }

            const displayName = cat.name;
            const desc = cat.description || 'Editoria do Qualquer Tecla.';

            setCategoryHeading(displayName, desc, slug);
            renderCategorySubnav(slug);
            document.title = `${displayName} | Qualquer Tecla`;
            const metaDesc = document.querySelector('meta[name="description"]');
            if (metaDesc) metaDesc.setAttribute('content', desc);
            const canonicalHref = `https://qualquertecla.com.br/categoria.html?slug=${encodeURIComponent(slug)}`;
            let canonical = document.querySelector('link[rel="canonical"]');
            if (!canonical) {
                canonical = document.createElement('link');
                canonical.setAttribute('rel', 'canonical');
                document.head.appendChild(canonical);
            }
            canonical.setAttribute('href', canonicalHref);
            setMetaProperty('og:title', `${displayName} | Qualquer Tecla`);
            setMetaProperty('og:description', desc);
            setMetaProperty('og:url', canonicalHref);

            const news = await window.API.getNewsByCategory(slug, 12);
            if (!isCurrentPageCycle(cycleToken)) return;
            if (!news.length) {
                setRobots('noindex,follow');
                feed.innerHTML = `<div class="col-12">${notFoundStateHtml(
                    'Nenhuma notícia encontrada para esta editoria no momento.',
                    'Ainda não há conteúdos publicados nesta seção.'
                )}</div>`;
                feed.removeAttribute('aria-busy');
                if (btn) btn.hidden = true;
                return;
            }

            clearRobotsNoindex();
            if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                await window.PublicSkeleton.waitTextShell(shellStartedAt);
            }
            if (!isCurrentPageCycle(cycleToken)) return;
            feed.innerHTML = news.map((item) => newsCardHtml(item, 'col-md-6 col-lg-4', '', 'h2')).join('');
            feed.removeAttribute('aria-busy');
            if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                window.PublicSkeleton.enter(feed);
            }
            if (btn) btn.hidden = true;
        } catch (err) {
            if (!isCurrentPageCycle(cycleToken)) return;
            console.error(err);
            setCategoryHeading(
                'Editoria',
                'Não foi possível carregar esta editoria no momento.'
            );
            showError(feed, 'Erro ao carregar a editoria.');
            feed.removeAttribute('aria-busy');
        }
    }

    async function initSearchPage() {
        const results = document.getElementById('search-results');
        const resText = document.getElementById('searchResultText');
        if (!results || !window.API) {
            if (results) results.removeAttribute('aria-busy');
            return;
        }

        if (!results.dataset.qtSearchBound) {
            results.dataset.qtSearchBound = '1';
            results.addEventListener('submit', (e) => {
                const form = e.target && e.target.closest ? e.target.closest('.page-search-form') : null;
                if (!form) return;
                e.preventDefault();
                const input = form.querySelector('input[name="q"], #pageSearchInput');
                const term = input ? String(input.value || '').trim() : '';
                if (!term) {
                    if (input) input.focus();
                    return;
                }
                const base = window.SITE_BASE || '';
                const dest = `${base}busca.html?q=${encodeURIComponent(term)}`;
                if (window.SitePageTransition && typeof window.SitePageTransition.go === 'function') {
                    window.SitePageTransition.go(dest);
                } else {
                    window.location.href = dest;
                }
            });
        }

        function searchPromptHtml(opts = {}) {
            const prefill = escapeHtml(String(opts.prefill || ''));
            const hint =
                opts.hint ||
                'Digite um termo ou use a lupa no topo da página.';
            return `
<div class="col-12">
  <div class="page-search-prompt">
    <form class="page-search-form" action="busca.html" method="get" role="search">
      <label class="visually-hidden" for="pageSearchInput">Buscar notícias</label>
      <div class="input-group page-search-input-group">
        <input type="search" class="form-control" id="pageSearchInput" name="q" value="${prefill}" placeholder="Buscar no Qualquer Tecla…" autocomplete="off" required>
        <button type="submit" class="btn btn-gold">Buscar</button>
      </div>
    </form>
    <p class="page-search-hint text-secondary mt-3 mb-0">${escapeHtml(hint)}</p>
  </div>
</div>`;
        }

        async function runSearch(term) {
            const cycleToken = pageCycleToken;
            const q = String(term || '').trim();
            if (!q) {
                results.innerHTML = searchPromptHtml();
                results.removeAttribute('aria-busy');
                if (resText) resText.textContent = 'Buscar notícias';
                document.getElementById('pageSearchInput')?.focus();
                return;
            }

            const shellStartedAt = Date.now();

            if (resText) {
                resText.textContent = '';
                resText.appendChild(document.createTextNode('Exibindo resultados para: '));
                const span = document.createElement('span');
                span.className = 'text-gold';
                span.textContent = `"${q}"`;
                resText.appendChild(span);
            }

            results.setAttribute('aria-busy', 'true');
            results.innerHTML =
                window.PublicSkeleton && typeof window.PublicSkeleton.feedHtml === 'function'
                    ? window.PublicSkeleton.feedHtml(6, 'col-md-6 col-lg-4')
                    : results.innerHTML;

            try {
                const news = await window.API.searchArticles(q, 20);
                if (!isCurrentPageCycle(cycleToken)) return;
                if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                    await window.PublicSkeleton.waitTextShell(shellStartedAt);
                }
                if (!isCurrentPageCycle(cycleToken)) return;
                if (!news.length) {
                    results.innerHTML = `${searchPromptHtml({
                        prefill: q,
                        hint: 'Nenhum resultado para este termo. Tente outra busca.'
                    })}`;
                    if (resText) {
                        resText.textContent = '';
                        resText.appendChild(document.createTextNode('Nenhum resultado para: '));
                        const span = document.createElement('span');
                        span.className = 'text-gold';
                        span.textContent = `"${q}"`;
                        resText.appendChild(span);
                    }
                    document.getElementById('pageSearchInput')?.focus();
                    results.removeAttribute('aria-busy');
                    return;
                }
                if (resText) {
                    resText.textContent = '';
                    resText.appendChild(
                        document.createTextNode(
                            `${news.length} resultado${news.length === 1 ? '' : 's'} para: `
                        )
                    );
                    const span = document.createElement('span');
                    span.className = 'text-gold';
                    span.textContent = `"${q}"`;
                    resText.appendChild(span);
                }
                results.innerHTML = news.map((item) => newsCardHtml(item, 'col-md-6 col-lg-4', '', 'h2')).join('');
                results.removeAttribute('aria-busy');
                if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                    window.PublicSkeleton.enter(results);
                }
            } catch (err) {
                if (!isCurrentPageCycle(cycleToken)) return;
                console.error(err);
                showError(results, 'Erro ao realizar a busca.');
                results.removeAttribute('aria-busy');
            }
        }

        const initial = new URLSearchParams(window.location.search).get('q') || '';
        return runSearch(initial);
    }

    async function initArticlePage(overrideSlug) {
        const cycleToken = pageCycleToken;
        // Bugfix: token global para evitar que navegações antigas 
        // ou mais lentas sobrescrevam a interface do artigo atual
        // durante skips muito rápidos (A->B->C).
        window.__iaraArticlePageToken = (window.__iaraArticlePageToken || 0) + 1;
        const currentToken = window.__iaraArticlePageToken;

        resetArticleExpansionState();

        const container = document.getElementById('article-container');
        if (!container || !window.API) {
            if (container) container.removeAttribute('aria-busy');
            return;
        }
        const shellStartedAt = Date.now();

        const setRobots = (content) => {
            let el = document.querySelector('meta[name="robots"]');
            if (!el) {
                el = document.createElement('meta');
                el.setAttribute('name', 'robots');
                document.head.appendChild(el);
            }
            el.setAttribute('content', content);
        };

        const slug = overrideSlug || new URLSearchParams(window.location.search).get('slug');
        if (!slug) {
            setRobots('noindex,follow');
            if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                await window.PublicSkeleton.waitTextShell(shellStartedAt);
            }
            if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;
            container.innerHTML = emptyStateHtml({
                title: 'Nenhuma notícia especificada',
                text: 'Abra uma matéria a partir da home, de uma editoria ou da busca.',
                icon: 'ph-article',
                showHomeCta: true
            });
            container.removeAttribute('aria-busy');
            return;
        }

        try {
            const article = await window.API.getArticleBySlug(slug);
            if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;

            if (!article) {
                setRobots('noindex,follow');
                if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                    await window.PublicSkeleton.waitTextShell(shellStartedAt);
                }
                if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;
                container.innerHTML = notFoundStateHtml('Artigo não encontrado');
                container.removeAttribute('aria-busy');
                return;
            }

            const cat = article.categories || {};
            const authorObj = article.authors || { name: 'Autor' };
            const authorName = authorObj.name || 'Autor';
            const safeContent = sanitizeHtml(article.content || '');
            const themedContent = applyThemeToEmbedsHtml(safeContent, getCurrentPageTheme());
            const searchBase = (window.SITE_BASE || '') + 'busca.html';
            const tags = (article.tags || [])
                .map((tag) => {
                    const label = String(tag || '').trim();
                    if (!label) return '';
                    const href = `${searchBase}?q=${encodeURIComponent(label)}`;
                    return `<a href="${escapeAttr(href)}" class="article-tag">${escapeHtml(label)}</a>`;
                })
                .filter(Boolean)
                .join('');

            const relatedList = await window.API.getRelatedArticles(article, 3);
            if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;
            const relatedHtml =
                relatedList && relatedList.length
                    ? `
<section class="article-related" aria-labelledby="related-heading">
  <h2 id="related-heading" class="font-editorial article-related-heading">Artigos relacionados</h2>
  <div class="row g-4 article-related-grid">
    ${relatedList.map((item) => newsCardHtml(item, 'col-12 col-md-4')).join('')}
  </div>
</section>`
                    : '';

            let sourceHtml = '';
            {
                const reportSubject = encodeURIComponent(
                    `Reportar este artigo: ${article.title || article.slug || 'sem título'}`
                );
                const reportBody = encodeURIComponent(
                    `Gostaria de reportar o seguinte artigo:\n\n${window.location.href}\n\nMotivo:\n`
                );
                const contactEmail =
                    (window.SiteLayout &&
                        typeof window.SiteLayout.readSiteSettingsSync === 'function' &&
                        window.SiteLayout.readSiteSettingsSync().contactEmail) ||
                    'redacao@qualquertecla.com.br';
                const reportHref = `mailto:${contactEmail}?subject=${reportSubject}&body=${reportBody}`;
                const reportLink = `
  <a href="${escapeAttr(reportHref)}" class="article-report-link">
    <i class="ph ph-flag" aria-hidden="true"></i>
    <span>Reportar este artigo</span>
  </a>`;

                let fonteLine = '';
                const sourceList = Array.isArray(article.sources)
                    ? article.sources.filter((s) => s && (s.name || s.url))
                    : [];
                const renderSourceItem = (s) => {
                    const label = escapeHtml(s.name || 'Fonte original');
                    if (s.url && /^https?:\/\//i.test(s.url)) {
                        return `<a href="${escapeAttr(s.url)}" class="article-source-link" target="_blank" rel="noopener noreferrer">${label}</a>`;
                    }
                    return `<span class="article-source-label">${label}</span>`;
                };
                if (sourceList.length) {
                    const prefix = sourceList.length > 1 ? 'Fontes' : 'Fonte';
                    const items = sourceList.map(renderSourceItem).join(' <span class="article-source-sep" aria-hidden="true">·</span> ');
                    fonteLine = `
  <p class="article-source-line">
    <i class="ph ph-link-simple text-gold me-1" aria-hidden="true"></i>
    ${prefix} ·
    ${items}
  </p>`;
                } else if (article.source_name || article.source_url) {
                    fonteLine = `
  <p class="article-source-line">
    <i class="ph ph-link-simple text-gold me-1" aria-hidden="true"></i>
    Fonte ·
    ${renderSourceItem({ name: article.source_name, url: article.source_url })}
  </p>`;
                }

                sourceHtml = `
<div class="article-source">
  <div class="article-source-row">
    ${fonteLine}
    ${reportLink}
  </div>
</div>`;
            }

            document.title = `${article.title} | Qualquer Tecla`;
            const editorial = categoryWatermarkLabel(cat.name, cat.slug);
            setCategoryWatermarkText(
                editorial ? editorial.toLocaleUpperCase('pt-BR') : ''
            );
            const metaDesc = document.querySelector('meta[name="description"]');
            if (metaDesc) metaDesc.setAttribute('content', article.excerpt || article.subtitle || '');

            // Open Graph dinâmico
            const setMeta = (attr, key, val) => {
                let el = document.querySelector(`meta[${attr}="${key}"]`);
                if (!el) {
                    el = document.createElement('meta');
                    el.setAttribute(attr, key);
                    document.head.appendChild(el);
                }
                el.setAttribute('content', val);
            };
            setMeta('property', 'og:title', article.title);
            setMeta('property', 'og:description', article.excerpt || article.subtitle || '');
            setMeta('property', 'og:type', 'article');
            const pageUrl = `https://qualquertecla.com.br/noticia.html?slug=${encodeURIComponent(article.slug || '')}`;
            setMeta('property', 'og:url', pageUrl);
            let canonical = document.querySelector('link[rel="canonical"]');
            if (!canonical) {
                canonical = document.createElement('link');
                canonical.setAttribute('rel', 'canonical');
                document.head.appendChild(canonical);
            }
            canonical.setAttribute('href', pageUrl);
            const ogImage = article.featured_image
                ? (/^https?:\/\//i.test(article.featured_image)
                      ? article.featured_image
                      : `https://qualquertecla.com.br/${article.featured_image.replace(/^\//, '')}`)
                : '';
            if (ogImage) setMeta('property', 'og:image', ogImage);
            if (article.published_at) {
                setMeta('property', 'article:published_time', article.published_at);
            }
            const modifiedAt = article.updated_at || article.published_at;
            if (modifiedAt) {
                setMeta('property', 'article:modified_time', modifiedAt);
            }
            if (authorName) {
                setMeta('property', 'article:author', authorName);
            }
            if (cat.name) {
                setMeta('property', 'article:section', cat.name);
            }
            setMeta('name', 'twitter:card', ogImage ? 'summary_large_image' : 'summary');
            setMeta('name', 'twitter:title', article.title);
            setMeta('name', 'twitter:description', article.excerpt || article.subtitle || '');
            if (ogImage) setMeta('name', 'twitter:image', ogImage);

            // JSON-LD NewsArticle (Googlebot executa JS).
            // LIMITAÇÃO: scrapers sociais (WhatsApp/Facebook/LinkedIn) leem o HTML inicial
            // estático de noticia.html — meta genérica até haver prerender/edge injection.
            let ld = document.getElementById('article-jsonld');
            if (!ld) {
                ld = document.createElement('script');
                ld.type = 'application/ld+json';
                ld.id = 'article-jsonld';
                document.head.appendChild(ld);
            }
            const absImage = ogImage || undefined;
            const crumbTrail = buildArticleBreadcrumbTrail(cat, article.title, pageUrl);
            const breadcrumbJsonLd = {
                '@type': 'BreadcrumbList',
                itemListElement: crumbTrail.map((item, idx) => {
                    const entry = {
                        '@type': 'ListItem',
                        position: idx + 1,
                        name: item.name
                    };
                    if (item.url) entry.item = item.url;
                    return entry;
                })
            };
            ld.textContent = JSON.stringify({
                '@context': 'https://schema.org',
                '@graph': [
                    {
                        '@type': 'NewsArticle',
                        headline: article.title,
                        description: article.excerpt || article.subtitle || '',
                        image: absImage ? [absImage] : undefined,
                        datePublished: article.published_at || undefined,
                        dateModified: article.updated_at || article.published_at || undefined,
                        author: {
                            '@type': 'Person',
                            name: authorName
                        },
                        publisher: {
                            '@type': 'Organization',
                            name: 'Qualquer Tecla',
                            url: 'https://qualquertecla.com.br/'
                        },
                        mainEntityOfPage: pageUrl,
                        articleSection: cat.name || undefined
                    },
                    breadcrumbJsonLd
                ]
            });

            const hasImage = Boolean(article.featured_image);
            const headerClass = hasImage
                ? 'article-header article-header--with-image'
                : 'article-header';
            const publishedLabel = formatArticleDateTime(article.published_at);
            const publishedMs = article.published_at ? new Date(article.published_at).getTime() : NaN;
            const updatedMs = article.updated_at ? new Date(article.updated_at).getTime() : NaN;
            const isUpdated =
                Number.isFinite(publishedMs) &&
                Number.isFinite(updatedMs) &&
                updatedMs - publishedMs >= 60 * 1000;
            const updatedLabel = isUpdated ? formatArticleDateTime(article.updated_at) : '';
            const authorDatetimeLabel =
                isUpdated && updatedLabel
                    ? `${publishedLabel.replace(/\.$/, '')} · Atualizado em ${updatedLabel}`
                    : publishedLabel;
            const readingMins = String(article.reading_time || 5);

            const featuredHtml = hasImage
                ? `
<figure class="article-featured">
  ${responsiveFeaturedHtml(article.featured_image, article.title, {
      className: 'article-featured-img',
      width: 1280,
      height: 720,
      sizes: '(max-width: 992px) 100vw, 800px',
      lazy: false,
      fetchPriority: 'high'
  })}
  ${
      article.image_caption
          ? `<figcaption class="image-caption">${escapeHtml(article.image_caption)}</figcaption>`
          : ''
  }
</figure>`
                : '';

            const breadcrumbHtml = crumbTrail
                .map((item, idx) => {
                    const isLast = idx === crumbTrail.length - 1;
                    if (isLast || !item.path) {
                        return `<li class="breadcrumb-item active" aria-current="page">${escapeHtml(item.name)}</li>`;
                    }
                    const linkClass =
                        idx === 0
                            ? 'text-secondary text-decoration-none'
                            : 'text-gold fw-bold text-decoration-none';
                    const icon =
                        idx === 0
                            ? '<i class="ph ph-house" aria-hidden="true"></i> '
                            : '';
                    return `<li class="breadcrumb-item"><a href="${escapeAttr(item.path)}" class="${linkClass}">${icon}${escapeHtml(item.name)}</a></li>`;
                })
                .join('');

            const aiSummaryText = String(article.ai_summary || '').trim();
            const articleSources = Array.isArray(article.sources)
                ? article.sources.filter((source) => source && (source.name || source.url))
                : [];
            if (!articleSources.length && (article.source_name || article.source_url)) {
                articleSources.push({ name: article.source_name, url: article.source_url });
            }
            const bodyLayout = buildProgressiveArticleContentHtml(themedContent);

            if (window.PublicSkeleton && typeof window.PublicSkeleton.waitTextShell === 'function') {
                await window.PublicSkeleton.waitTextShell(shellStartedAt);
            }
            if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;

            const articleContentClass = bodyLayout.collapsible
                ? 'article-content font-editorial is-collapsed'
                : 'article-content font-editorial';

            container.innerHTML = `
<div class="row position-relative">
  <div class="col-lg-2 d-none d-lg-block"></div>
  <div class="col-lg-8">
    <header class="${headerClass}">
      <nav aria-label="breadcrumb">
        <ol class="breadcrumb article-breadcrumb">
          ${breadcrumbHtml}
        </ol>
      </nav>
      <h1 class="article-title font-editorial">${escapeHtml(article.title)}</h1>
      ${
          article.subtitle
              ? `<p class="article-subtitle">${escapeHtml(article.subtitle)}</p>`
              : ''
      }
      <p class="article-reading-time">
        <i class="ph ph-clock" aria-hidden="true"></i>
        <span>${escapeHtml(readingMins)} min de leitura</span>
      </p>
      <div class="article-meta-bar">
        <div class="author-info">
          <div class="author-avatar">${authorAvatarImgHtml(authorObj)}</div>
          <div class="author-meta-text">
            <div class="author-name">${escapeHtml(authorName)}</div>
            <time class="author-datetime" datetime="${escapeAttr((isUpdated ? article.updated_at : article.published_at) || '')}" data-full="${escapeAttr(authorDatetimeLabel)}" title="${escapeAttr(authorDatetimeLabel)}">${escapeHtml(authorDatetimeLabel)}</time>
          </div>
        </div>
        <div class="article-meta-actions">
          <button type="button" class="article-meta-action article-meta-action--listen" id="articleListenBtn" aria-pressed="false" aria-label="Ouvir com Iara">
            <i class="ph ph-speaker-high" aria-hidden="true" data-listen-icon></i>
            <span data-listen-label>Ouvir com Iara</span>
          </button>
          <button type="button" class="article-meta-action" id="articleCommentBtn" aria-controls="commentsOffcanvas" data-bs-toggle="offcanvas" data-bs-target="#commentsOffcanvas">
            <i class="ph ph-chat-circle-text" aria-hidden="true"></i>
            <span>Comentar</span>
          </button>
          <button type="button" class="article-meta-action" id="articleShareBtn" aria-label="Enviar matéria">
            <i class="ph ph-export" aria-hidden="true"></i>
            <span>Enviar</span>
          </button>
        </div>
      </div>
      ${featuredHtml}
    </header>
    <div class="${articleContentClass}" id="article-content">${bodyLayout.contentHtml}</div>
    ${bodyLayout.gateHtml}
    <div class="article-outro">
      ${sourceHtml}
      ${articleAuthorBoxHtml(authorObj)}
      ${
          tags
              ? `<div class="article-tags"><div class="d-flex flex-wrap gap-2">${tags}</div></div>`
              : ''
      }
      ${relatedHtml}
      ${
          window.ArticleReactions
              ? window.ArticleReactions.markup(article.slug || article.id || '')
              : ''
      }
      <div class="article-comments-launch" id="comentarios">
        <button type="button" class="btn btn-outline-gold comments-launch-btn" data-bs-toggle="offcanvas" data-bs-target="#commentsOffcanvas" aria-controls="commentsOffcanvas">
          <span>
            <span class="disqus-comment-count" data-disqus-identifier="${escapeAttr(article.slug)}">0</span>
            Comentários
          </span>
        </button>
      </div>
    </div>
  </div>
  <div class="col-lg-2 d-none d-lg-block"></div>
</div>`;

            if (window.PublicSkeleton && typeof window.PublicSkeleton.enter === 'function') {
                window.PublicSkeleton.enter(container);
            }
            initInstagramEmbedResize(container);
            mountCommentsPanel(article);
            initAuthorDatetimeReveal();
            initArticleExpansion(article, bodyLayout.collapsible);
            initReadingProgress();
            if (window.Iara && typeof window.Iara.mount === 'function' && aiSummaryText) {
                window.Iara.mount({
                    summary: aiSummaryText,
                    title: article.title || '',
                    slug: article.slug || '',
                    category: cat.name || '',
                    author: authorName,
                    publishedAt: authorDatetimeLabel,
                    readingTime: readingMins,
                    sources: articleSources,
                    articleId: article.id || '',
                    audioSummaryUrl: resolveArticleAudioUrl(
                        article.audio_summary_url,
                        article.audio_summary_wav_sha256 || article.audio_summary_hash
                    ),
                    audioStatus: String(article.audio_status || '').trim()
                });
            } else if (window.Iara && typeof window.Iara.unmount === 'function') {
                window.Iara.unmount();
            }
            initArticleMetaActions(article);
            container.removeAttribute('aria-busy');
            if (window.ArticleReactions) {
                window.ArticleReactions.initInContainer(
                    container,
                    article.slug || article.id || '',
                    { articleUuid: article.id || null }
                );
            }
        } catch (err) {
            if (currentToken !== window.__iaraArticlePageToken || !isCurrentPageCycle(cycleToken)) return;
            console.error(err);
            showError(container, 'Erro ao carregar o artigo.');
            container.removeAttribute('aria-busy');
        }
    }


    function mountCommentsPanel(article) {
        const root = document.getElementById('comments-root');
        if (!root) return;

        window.__qualquerTeclaCommentsArticle = article;

        const guidelines = (window.SITE_BASE || '') + 'politica-editorial.html';
        const identifier = article.slug || article.id || window.location.pathname;

        root.innerHTML = `
<aside class="offcanvas offcanvas-end mobile-menu-offcanvas comments-offcanvas" tabindex="-1" id="commentsOffcanvas" aria-labelledby="commentsOffcanvasLabel">
  <div class="mobile-menu-watermark comments-watermark" aria-hidden="true">COMENTÁRIOS</div>

  <div class="comments-panel-top">
    <div class="comments-panel-header">
      <h2 class="comments-panel-title" id="commentsOffcanvasLabel">
        <i class="ph ph-chat-circle-text" aria-hidden="true"></i>
        <span>Comentários</span>
      </h2>
      <button type="button" class="mobile-menu-close" data-bs-dismiss="offcanvas" aria-label="Fechar comentários">
        <i class="ph ph-x" aria-hidden="true"></i>
      </button>
    </div>
  </div>

  <div class="offcanvas-body comments-panel-body p-0 d-flex flex-column">
    <div class="comments-panel-scroll" id="commentsPanelScroll">
      <p class="comments-intro">
        Participe da conversa com respeito. Leia as
        <a href="${escapeAttr(guidelines)}">diretrizes da comunidade</a>
        antes de comentar.
      </p>
      <div class="comments-status" role="status">
        <i class="ph ph-users" aria-hidden="true"></i>
        <span>Discussão aberta nesta matéria</span>
      </div>
      <div class="comments-toolbar">
        <div class="comments-count-pill">
          Todos
          <span class="count"><span class="disqus-comment-count" data-disqus-identifier="${escapeAttr(identifier)}">0</span></span>
        </div>
        <span class="comments-sort-hint">Ordenação via Disqus</span>
      </div>
      <div class="comments-disqus-shell">
        <div id="disqus_thread"></div>
        <div class="comments-fallback" id="disqusFallback" hidden>
          <i class="ph ph-chat-circle-dots" aria-hidden="true"></i>
          <p class="comments-fallback-title">Comentários em breve</p>
          <p class="comments-fallback-text">
            A discussão desta matéria ainda não está disponível. Volte em breve para participar.
          </p>
        </div>
      </div>
    </div>
    <div class="comments-panel-footer">
      <a href="#commentsPanelScroll" class="comments-top-link" id="commentsTopLink">
        <i class="ph ph-arrow-up" aria-hidden="true"></i>
        Topo dos comentários
      </a>
    </div>
  </div>
</aside>`;

        const topLink = document.getElementById('commentsTopLink');
        if (topLink) {
            topLink.addEventListener('click', (e) => {
                e.preventDefault();
                const host = document.getElementById('commentsPanelScroll');
                const scroller =
                    (window.SiteScrollbar &&
                        typeof window.SiteScrollbar.getScroller === 'function' &&
                        window.SiteScrollbar.getScroller(host)) ||
                    host;
                if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
            });
        }

        if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
            window.SiteScrollbar.refresh();
        }

        const panel = document.getElementById('commentsOffcanvas');
        if (panel) {
            panel.addEventListener('shown.bs.offcanvas', () => {
                loadDisqus(article);
                // Evita o trigger ficar com :focus “preso” sob o painel
                document.querySelectorAll('.comments-launch-btn, #articleCommentBtn').forEach((el) => {
                    if (el && typeof el.blur === 'function') el.blur();
                });
                if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
                    window.SiteScrollbar.refresh();
                }
            });
            panel.addEventListener('hidden.bs.offcanvas', () => {
                // Bootstrap devolve o foco ao botão; solta para não parecer pressionado
                requestAnimationFrame(() => {
                    document.querySelectorAll('.comments-launch-btn, #articleCommentBtn').forEach((el) => {
                        if (el && typeof el.blur === 'function') el.blur();
                    });
                });
            });
        }

        if (!document.documentElement.dataset.consentDisqusBound) {
            document.documentElement.dataset.consentDisqusBound = '1';
            window.addEventListener('qualquer-tecla:consentchange', (ev) => {
                const marketing = ev && ev.detail && ev.detail.consent && ev.detail.consent.marketing;
                const openPanel = document.getElementById('commentsOffcanvas');
                const current = window.__qualquerTeclaCommentsArticle;
                if (!marketing || !current || !openPanel || !openPanel.classList.contains('show')) return;
                loadDisqus(current);
            });
        }

        if (window.location.hash === '#comentarios' && window.bootstrap) {
            const instance = window.bootstrap.Offcanvas.getOrCreateInstance(panel);
            instance.show();
        }
    }

    function showDisqusFallback(message) {
        const fallback = document.getElementById('disqusFallback');
        const thread = document.getElementById('disqus_thread');
        if (thread) {
            thread.innerHTML = '';
            thread.hidden = true;
        }
        if (!fallback) return;
        fallback.hidden = false;
        fallback.querySelectorAll('[data-consent-open-disqus]').forEach((el) => el.remove());
        if (message) {
            const text = fallback.querySelector('.comments-fallback-text');
            if (text) text.textContent = message;
        }
    }

    function watchDisqusFailure(thread) {
        const failRe = /n[aã]o foi poss[ií]vel carregar o disqus/i;
        const check = () => {
            if (!thread || thread.hidden) return;
            const text = (thread.textContent || '').trim();
            if (failRe.test(text)) {
                showDisqusFallback(
                    'Não foi possível carregar a discussão. Confira o shortname em config/disqus.js e o domínio no Disqus Admin.'
                );
                return true;
            }
            return false;
        };

        if (check()) return;
        const observer = new MutationObserver(() => {
            if (check()) observer.disconnect();
        });
        observer.observe(thread, { childList: true, subtree: true, characterData: true });
        window.setTimeout(() => {
            observer.disconnect();
            check();
        }, 8000);
    }

    function loadDisqus(article) {
        const shortname = window.DISQUS_SHORTNAME;
        const fallback = document.getElementById('disqusFallback');
        const thread = document.getElementById('disqus_thread');
        if (!thread) return;

        const consentOk =
            !window.SiteConsent ||
            (typeof window.SiteConsent.allows === 'function' &&
                window.SiteConsent.allows('marketing'));

        if (!consentOk) {
            showDisqusFallback(
                'Os comentários usam um serviço de terceiros. Ative os cookies de marketing nas preferências de privacidade para carregar a discussão.'
            );
            const prefsLink = document.createElement('button');
            prefsLink.type = 'button';
            prefsLink.className = 'btn btn-outline-gold btn-sm mt-3';
            prefsLink.textContent = 'Gerenciar cookies';
            prefsLink.addEventListener('click', () => {
                if (window.SiteConsent) window.SiteConsent.open();
            });
            if (fallback && !fallback.querySelector('[data-consent-open-disqus]')) {
                prefsLink.setAttribute('data-consent-open-disqus', '1');
                fallback.appendChild(prefsLink);
            }
            return;
        }

        if (!window.DISQUS_ENABLED || !shortname) {
            showDisqusFallback();
            return;
        }
        if (fallback) fallback.hidden = true;
        thread.hidden = false;

        const pageUrl = window.location.href.split('#')[0];
        const pageId = article.slug || article.id || pageUrl;

        window.disqus_config = function disqus_config() {
            this.page.url = pageUrl;
            this.page.identifier = pageId;
            this.page.title = article.title || document.title;
            this.language = 'pt_BR';
        };

        if (window.DISQUS) {
            try {
                window.DISQUS.reset({
                    reload: true,
                    config: window.disqus_config
                });
                watchDisqusFailure(thread);
            } catch (_) {
                showDisqusFallback();
            }
            return;
        }

        if (document.getElementById('disqus-embed-js')) {
            watchDisqusFailure(thread);
            return;
        }

        const s = document.createElement('script');
        s.id = 'disqus-embed-js';
        s.src = `https://${encodeURIComponent(shortname)}.disqus.com/embed.js`;
        s.setAttribute('data-timestamp', String(Date.now()));
        s.setAttribute('data-consent-category', 'marketing');
        s.async = true;
        s.onload = () => watchDisqusFailure(thread);
        s.onerror = () => {
            showDisqusFallback(
                'Não foi possível carregar a discussão. Verifique o shortname em config/disqus.js.'
            );
        };
        (document.head || document.body).appendChild(s);

        if (!document.getElementById('dsq-count-scr')) {
            const c = document.createElement('script');
            c.id = 'dsq-count-scr';
            c.src = `https://${encodeURIComponent(shortname)}.disqus.com/count.js`;
            c.setAttribute('data-consent-category', 'marketing');
            c.async = true;
            (document.head || document.body).appendChild(c);
        }
    }

    let authorDatetimeCleanup = null;

    function initAuthorDatetimeReveal() {
        if (typeof authorDatetimeCleanup === 'function') {
            authorDatetimeCleanup();
            authorDatetimeCleanup = null;
        }

        const el = document.querySelector('.article-meta-bar .author-datetime');
        if (!el) return;

        const full = String(el.getAttribute('data-full') || el.textContent || '').trim();
        if (full) {
            el.setAttribute('data-full', full);
            el.setAttribute('title', full);
        }

        let ignoreOutsideUntil = 0;
        let ro = null;

        const applyTruncationUi = (truncated) => {
            el.classList.toggle('is-truncated', truncated);
            if (truncated) {
                el.setAttribute('tabindex', '0');
                el.setAttribute('role', 'button');
                el.setAttribute('aria-expanded', el.classList.contains('is-expanded') ? 'true' : 'false');
                el.setAttribute('aria-label', `Data completa: ${full}`);
            } else {
                el.removeAttribute('tabindex');
                el.removeAttribute('role');
                el.removeAttribute('aria-expanded');
                el.classList.remove('is-expanded');
                if (full) el.setAttribute('aria-label', full);
            }
        };

        const syncTruncation = () => {
            // Medir só no estado recolhido — expandido muda a largura e causa loop/flicker.
            if (el.classList.contains('is-expanded')) return;
            const truncated = el.scrollWidth > el.clientWidth + 1;
            applyTruncationUi(truncated);
        };

        const setExpanded = (open) => {
            if (!el.classList.contains('is-truncated') && open) return;
            el.classList.toggle('is-expanded', !!open);
            if (el.classList.contains('is-truncated')) {
                el.setAttribute('aria-expanded', open ? 'true' : 'false');
            }
            if (!open) {
                // Remedir depois de recolhido (layout estável).
                requestAnimationFrame(syncTruncation);
            }
        };

        const onClick = (event) => {
            if (!el.classList.contains('is-truncated')) return;
            event.preventDefault();
            event.stopPropagation();
            ignoreOutsideUntil = Date.now() + 400;
            setExpanded(!el.classList.contains('is-expanded'));
        };

        const onKeydown = (event) => {
            if (!el.classList.contains('is-truncated')) return;
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            ignoreOutsideUntil = Date.now() + 400;
            setExpanded(!el.classList.contains('is-expanded'));
        };

        const onPointerDown = (event) => {
            if (!el.classList.contains('is-expanded')) return;
            if (Date.now() < ignoreOutsideUntil) return;
            if (el.contains(event.target)) return;
            setExpanded(false);
        };

        const onResize = () => {
            if (el.classList.contains('is-expanded')) return;
            syncTruncation();
        };

        syncTruncation();
        if (typeof ResizeObserver === 'function') {
            ro = new ResizeObserver(() => {
                if (el.classList.contains('is-expanded')) return;
                syncTruncation();
            });
            ro.observe(el);
            if (el.parentElement) ro.observe(el.parentElement);
        } else {
            window.addEventListener('resize', onResize, { passive: true });
        }

        el.addEventListener('click', onClick);
        el.addEventListener('keydown', onKeydown);
        document.addEventListener('pointerdown', onPointerDown, true);

        authorDatetimeCleanup = () => {
            el.removeEventListener('click', onClick);
            el.removeEventListener('keydown', onKeydown);
            document.removeEventListener('pointerdown', onPointerDown, true);
            if (ro) {
                try { ro.disconnect(); } catch (_) { /* ignore */ }
                ro = null;
            } else {
                window.removeEventListener('resize', onResize);
            }
        };
    }

    function initArticleMetaActions(article) {
        const listenBtn = document.getElementById('articleListenBtn');
        if (listenBtn && window.ArticleListen && typeof window.ArticleListen.bind === 'function') {
            window.ArticleListen.bind(listenBtn, {
                ...article,
                audio_full_url: resolveArticleAudioUrl(article.audio_full_url, article.audio_full_wav_sha256 || article.audio_full_hash),
                audio_summary_url: resolveArticleAudioUrl(article.audio_summary_url, article.audio_summary_wav_sha256 || article.audio_summary_hash)
            });
        } else if (listenBtn) {
            listenBtn.hidden = true;
        }

        const shareBtn = document.getElementById('articleShareBtn');
        if (!shareBtn) return;

        shareBtn.addEventListener('click', async () => {
            const shareData = {
                title: article.title || 'Qualquer Tecla',
                text: article.excerpt || article.subtitle || '',
                url: window.location.href
            };
            try {
                if (navigator.share) {
                    await navigator.share(shareData);
                    shareBtn.blur();
                    return;
                }
            } catch (_) {
                /* usuário cancelou ou indisponível */
            }

            try {
                await navigator.clipboard.writeText(window.location.href);
                shareBtn.classList.add('is-copied');
                const label = shareBtn.querySelector('span');
                const prev = label ? label.textContent : '';
                if (label) label.textContent = 'Link copiado';
                setTimeout(() => {
                    shareBtn.classList.remove('is-copied');
                    if (label) label.textContent = prev || 'Enviar';
                    shareBtn.blur();
                }, 1800);
            } catch (_) {
                shareBtn.blur();
            }
        });
    }


    let readingProgressBound = false;
    let updateReadingProgressNow = null;

    function refreshReadingProgress() {
        if (typeof updateReadingProgressNow === 'function') {
            updateReadingProgressNow();
        }
    }

    const articleExpandState = {
        slug: null,
        collapsible: false,
        expanded: true,
        animating: false,
        collapseLocked: false,
        contentEl: null,
        restEl: null,
        gateEl: null,
        btnEl: null,
        transitionTimer: null,
        cleanup: null
    };

    function prefersReducedArticleMotion() {
        return Boolean(
            window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
    }

    function isPageScrollLocked() {
        const api = window.SiteScrollbar;
        if (api && typeof api.getPageScroller === 'function') {
            const scroller = api.getPageScroller();
            if (scroller && scroller.dataset && scroller.dataset.ssLocked === '1') {
                return true;
            }
        }
        return (
            document.body.classList.contains('iara-is-expanded') ||
            document.documentElement.classList.contains('search-open') ||
            document.documentElement.classList.contains('pix-modal-open')
        );
    }

    function getArticleScrollTop() {
        const api = window.SiteScrollbar;
        if (api && typeof api.getScrollTop === 'function') {
            return api.getScrollTop();
        }
        return window.scrollY || document.documentElement.scrollTop || document.body.scrollTop || 0;
    }

    function setArticleScrollTop(top, behavior = 'auto') {
        const target = Math.max(0, Number(top) || 0);
        const api = window.SiteScrollbar;
        if (api && typeof api.scrollTo === 'function') {
            api.scrollTo({ top: target, behavior });
            return;
        }
        try {
            window.scrollTo({ top: target, behavior });
        } catch (_) {
            window.scrollTo(0, target);
        }
    }

    function clearArticleExpandTimer() {
        if (articleExpandState.transitionTimer) {
            clearTimeout(articleExpandState.transitionTimer);
            articleExpandState.transitionTimer = null;
        }
    }

    function syncArticleExpandUi() {
        const { collapsible, expanded, collapseLocked, btnEl, gateEl } = articleExpandState;
        if (!collapsible || !btnEl || !gateEl) return;

        const labelEl = btnEl.querySelector('[data-expand-label]');
        const iconEl = btnEl.querySelector('[data-expand-icon]');

        gateEl.classList.toggle('is-expanded', expanded);
        gateEl.classList.toggle('is-collapsed', !expanded);
        btnEl.setAttribute('aria-expanded', expanded ? 'true' : 'false');

        if (expanded) {
            btnEl.classList.add('article-expand-btn--collapse');
            if (labelEl) labelEl.textContent = 'Recolher conteúdo';
            if (iconEl) iconEl.className = 'ph ph-caret-up';

            const locked =
                collapseLocked ||
                Boolean(
                    window.ArticleListen &&
                        typeof window.ArticleListen.isPlaying === 'function' &&
                        window.ArticleListen.isPlaying()
                );
            btnEl.disabled = locked;
            btnEl.classList.toggle('is-locked', locked);
            if (locked) {
                btnEl.setAttribute('aria-disabled', 'true');
                btnEl.setAttribute('title', 'Recolhimento indisponível durante a reprodução em áudio');
            } else {
                btnEl.removeAttribute('aria-disabled');
                btnEl.removeAttribute('title');
            }
        } else {
            btnEl.classList.remove('article-expand-btn--collapse', 'is-locked');
            btnEl.disabled = false;
            btnEl.removeAttribute('aria-disabled');
            btnEl.removeAttribute('title');
            if (labelEl) labelEl.textContent = 'Continuar lendo';
            if (iconEl) iconEl.className = 'ph ph-caret-down';
        }
    }

    function refreshLayoutMetricsAfterExpandChange() {
        if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
            window.SiteScrollbar.refresh();
        }
        refreshReadingProgress();
    }

    function resetArticleExpansionState() {
        clearArticleExpandTimer();
        if (typeof articleExpandState.cleanup === 'function') {
            articleExpandState.cleanup();
        }
        articleExpandState.slug = null;
        articleExpandState.collapsible = false;
        articleExpandState.expanded = true;
        articleExpandState.animating = false;
        articleExpandState.collapseLocked = false;
        articleExpandState.contentEl = null;
        articleExpandState.restEl = null;
        articleExpandState.gateEl = null;
        articleExpandState.btnEl = null;
        articleExpandState.cleanup = null;
    }

    function buildProgressiveArticleContentHtml(safeContent) {
        const raw = String(safeContent || '');
        if (!raw.trim() || typeof document === 'undefined') {
            return { contentHtml: raw, gateHtml: '', collapsible: false };
        }

        const temp = document.createElement('div');
        temp.innerHTML = raw;

        const meaningfulNodes = Array.from(temp.childNodes).filter((node) => {
            if (node.nodeType === Node.TEXT_NODE) {
                return Boolean((node.textContent || '').trim());
            }
            return node.nodeType === Node.ELEMENT_NODE;
        });

        if (meaningfulNodes.length < 4) {
            return { contentHtml: raw, gateHtml: '', collapsible: false };
        }

        let pCount = 0;
        let charCount = 0;
        let cutIdx = -1;

        for (let i = 0; i < meaningfulNodes.length; i += 1) {
            const node = meaningfulNodes[i];
            const tag = node.nodeType === Node.ELEMENT_NODE ? node.tagName.toUpperCase() : 'P';
            const textLen = (node.textContent || '').replace(/\s+/g, ' ').trim().length;
            if (tag === 'P' && textLen > 0) {
                pCount += 1;
            }
            charCount += textLen;
            if (
                cutIdx === -1 &&
                tag === 'P' &&
                textLen > 0 &&
                (pCount >= 3 || (pCount >= 2 && charCount >= 620))
            ) {
                cutIdx = i + 1;
                break;
            }
        }

        if (cutIdx <= 0 || cutIdx >= meaningfulNodes.length) {
            return { contentHtml: raw, gateHtml: '', collapsible: false };
        }

        const isHeadingOrBreak = (n) =>
            Boolean(n && n.nodeType === Node.ELEMENT_NODE && /^(H[1-6]|HR)$/.test(n.tagName));
        while (cutIdx > 1 && isHeadingOrBreak(meaningfulNodes[cutIdx - 1])) {
            cutIdx -= 1;
        }

        const remaining = meaningfulNodes.slice(cutIdx);
        const remainingChars = remaining.reduce(
            (sum, n) => sum + (n.textContent || '').replace(/\s+/g, ' ').trim().length,
            0
        );
        const hasRemainingMedia = remaining.some(
            (n) =>
                n.nodeType === Node.ELEMENT_NODE &&
                ((typeof n.matches === 'function' &&
                    n.matches('figure, .video-embed, .social-embed, img, iframe, ul, ol, blockquote, pre, table')) ||
                    (typeof n.querySelector === 'function' && Boolean(n.querySelector('img, iframe'))))
        );

        if (remaining.length < 2 && remainingChars < 240 && !hasRemainingMedia) {
            return { contentHtml: raw, gateHtml: '', collapsible: false };
        }

        const serializeNode = (node) => {
            if (node.nodeType === Node.ELEMENT_NODE) return node.outerHTML;
            return `<p>${escapeHtml((node.textContent || '').trim())}</p>`;
        };

        const previewHtml = meaningfulNodes.slice(0, cutIdx).map(serializeNode).join('');
        const restHtml = remaining.map(serializeNode).join('');

        const contentHtml = `${previewHtml}<div class="article-content__rest" id="article-content-rest" aria-hidden="true" inert tabindex="-1"><div class="article-content__rest-inner">${restHtml}</div></div>`;
        const gateHtml = `
<div class="article-expand-gate is-collapsed" id="article-expand-gate">
  <div class="article-expand-fade" aria-hidden="true"></div>
  <button
    type="button"
    class="article-expand-btn"
    id="articleExpandBtn"
    aria-expanded="false"
    aria-controls="article-content-rest">
    <span data-expand-label>Continuar lendo</span>
    <i class="ph ph-caret-down" aria-hidden="true" data-expand-icon></i>
  </button>
</div>`;

        return { contentHtml, gateHtml, collapsible: true };
    }

    function expandArticle(options = {}) {
        const opts = options && typeof options === 'object' ? options : {};
        const { contentEl, restEl, gateEl, collapsible } = articleExpandState;

        if (!collapsible || !contentEl || !restEl) {
            return { expanded: true, changed: false, collapsible: Boolean(collapsible) };
        }

        const immediate = Boolean(opts.immediate) || prefersReducedArticleMotion();
        const preserveScroll = opts.preserveScroll !== false;

        if (articleExpandState.expanded) {
            if (articleExpandState.animating && immediate) {
                clearArticleExpandTimer();
                articleExpandState.animating = false;
                contentEl.classList.add('is-expand-instant');
                contentEl.classList.remove('is-expanding', 'is-collapsing');
                void restEl.offsetHeight;
                contentEl.classList.remove('is-expand-instant');
                refreshLayoutMetricsAfterExpandChange();
            }
            return { expanded: true, changed: false, collapsible: true };
        }

        clearArticleExpandTimer();

        const scrollLocked = isPageScrollLocked();
        const prevScrollTop = preserveScroll && !scrollLocked ? getArticleScrollTop() : null;

        articleExpandState.expanded = true;
        restEl.removeAttribute('aria-hidden');
        restEl.inert = false;
        restEl.removeAttribute('inert');

        contentEl.classList.remove('is-collapsed', 'is-collapsing');
        contentEl.classList.add('is-expanded');
        if (gateEl) {
            gateEl.classList.remove('is-collapsed');
            gateEl.classList.add('is-expanded');
        }
        syncArticleExpandUi();

        const restoreScrollIfNeeded = () => {
            if (prevScrollTop == null || isPageScrollLocked()) return;
            const currentTop = getArticleScrollTop();
            if (Math.abs(currentTop - prevScrollTop) > 2) {
                setArticleScrollTop(prevScrollTop, 'auto');
            }
        };

        if (immediate) {
            articleExpandState.animating = false;
            contentEl.classList.add('is-expand-instant');
            contentEl.classList.remove('is-expanding');
            void restEl.offsetHeight;
            contentEl.classList.remove('is-expand-instant');
            restoreScrollIfNeeded();
            refreshLayoutMetricsAfterExpandChange();
        } else {
            articleExpandState.animating = true;
            contentEl.classList.add('is-expanding');
            restoreScrollIfNeeded();
            requestAnimationFrame(restoreScrollIfNeeded);

            const finishExpand = () => {
                if (!articleExpandState.animating || !articleExpandState.expanded) return;
                clearArticleExpandTimer();
                articleExpandState.animating = false;
                contentEl.classList.remove('is-expanding');
                restoreScrollIfNeeded();
                refreshLayoutMetricsAfterExpandChange();
            };

            const onEnd = (ev) => {
                if (ev.target !== restEl || ev.propertyName !== 'grid-template-rows') return;
                restEl.removeEventListener('transitionend', onEnd);
                finishExpand();
            };
            restEl.addEventListener('transitionend', onEnd);
            articleExpandState.transitionTimer = setTimeout(() => {
                restEl.removeEventListener('transitionend', onEnd);
                finishExpand();
            }, 420);
        }

        if (opts.focusContent) {
            try {
                restEl.focus({ preventScroll: true });
            } catch (_) {
                /* ignore */
            }
            restoreScrollIfNeeded();
        }

        return { expanded: true, changed: true, collapsible: true };
    }

    function collapseArticle(options = {}) {
        const opts = options && typeof options === 'object' ? options : {};
        const { contentEl, restEl, gateEl, collapsible } = articleExpandState;

        if (!collapsible || !contentEl || !restEl) {
            return { expanded: true, changed: false, collapsible: false };
        }

        const audioPlaying =
            articleExpandState.collapseLocked ||
            Boolean(
                window.ArticleListen &&
                    typeof window.ArticleListen.isPlaying === 'function' &&
                    window.ArticleListen.isPlaying()
            );
        if (audioPlaying) {
            syncArticleExpandUi();
            return {
                expanded: articleExpandState.expanded,
                changed: false,
                blocked: true,
                reason: 'audio-playing'
            };
        }

        if (!articleExpandState.expanded && !articleExpandState.animating) {
            return { expanded: false, changed: false, collapsible: true };
        }

        clearArticleExpandTimer();
        const immediate = Boolean(opts.immediate) || prefersReducedArticleMotion();

        articleExpandState.expanded = false;
        restEl.setAttribute('aria-hidden', 'true');
        restEl.inert = true;
        restEl.setAttribute('inert', '');

        contentEl.classList.remove('is-expanded', 'is-expanding');
        contentEl.classList.add('is-collapsed');
        if (gateEl) {
            gateEl.classList.remove('is-expanded');
            gateEl.classList.add('is-collapsed');
        }
        syncArticleExpandUi();

        const adjustScrollAfterCollapse = () => {
            if (isPageScrollLocked() || !gateEl) return;
            const rect = gateEl.getBoundingClientRect();
            const vh = window.innerHeight || document.documentElement.clientHeight || 800;
            if (rect.top < 80 || rect.bottom > vh - 16) {
                const currentTop = getArticleScrollTop();
                const targetTop = Math.max(0, currentTop + rect.bottom - Math.round(vh * 0.72));
                setArticleScrollTop(targetTop, immediate ? 'auto' : 'smooth');
            }
        };

        if (immediate) {
            articleExpandState.animating = false;
            contentEl.classList.add('is-expand-instant');
            contentEl.classList.remove('is-collapsing');
            void restEl.offsetHeight;
            contentEl.classList.remove('is-expand-instant');
            adjustScrollAfterCollapse();
            refreshLayoutMetricsAfterExpandChange();
        } else {
            articleExpandState.animating = true;
            contentEl.classList.add('is-collapsing');

            const finishCollapse = () => {
                if (!articleExpandState.animating || articleExpandState.expanded) return;
                clearArticleExpandTimer();
                articleExpandState.animating = false;
                contentEl.classList.remove('is-collapsing');
                adjustScrollAfterCollapse();
                refreshLayoutMetricsAfterExpandChange();
            };

            const onEnd = (ev) => {
                if (ev.target !== restEl || ev.propertyName !== 'grid-template-rows') return;
                restEl.removeEventListener('transitionend', onEnd);
                finishCollapse();
            };
            restEl.addEventListener('transitionend', onEnd);
            articleExpandState.transitionTimer = setTimeout(() => {
                restEl.removeEventListener('transitionend', onEnd);
                finishCollapse();
            }, 400);
        }

        return { expanded: false, changed: true, collapsible: true };
    }

    function isArticleExpanded() {
        if (!articleExpandState.collapsible) return true;
        return Boolean(articleExpandState.expanded);
    }

    function setArticleCollapseLocked(locked) {
        articleExpandState.collapseLocked = Boolean(locked);
        syncArticleExpandUi();
    }

    function initArticleExpansion(article, collapsible) {
        const contentEl = document.getElementById('article-content');
        const restEl = document.getElementById('article-content-rest');
        const gateEl = document.getElementById('article-expand-gate');
        const btnEl = document.getElementById('articleExpandBtn');

        articleExpandState.slug = (article && article.slug) || null;
        articleExpandState.collapsible = Boolean(collapsible && contentEl && restEl && btnEl);
        articleExpandState.expanded = !articleExpandState.collapsible;
        articleExpandState.animating = false;
        articleExpandState.collapseLocked = false;
        articleExpandState.contentEl = contentEl;
        articleExpandState.restEl = restEl;
        articleExpandState.gateEl = gateEl;
        articleExpandState.btnEl = btnEl;

        if (!articleExpandState.collapsible) {
            return;
        }

        syncArticleExpandUi();

        let lastInputKeyboard = false;
        const onKeyDown = (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                lastInputKeyboard = true;
            }
        };
        const onPointerDown = () => {
            lastInputKeyboard = false;
        };
        const onBtnClick = () => {
            const viaKeyboard = lastInputKeyboard;
            lastInputKeyboard = false;
            if (!articleExpandState.expanded) {
                expandArticle({
                    immediate: false,
                    focusContent: viaKeyboard,
                    reason: 'user-click'
                });
                if (!viaKeyboard) btnEl.blur();
            } else {
                collapseArticle({
                    immediate: false,
                    reason: 'user-click'
                });
                if (!viaKeyboard) btnEl.blur();
            }
        };

        btnEl.addEventListener('keydown', onKeyDown);
        btnEl.addEventListener('pointerdown', onPointerDown);
        btnEl.addEventListener('click', onBtnClick);

        articleExpandState.cleanup = () => {
            btnEl.removeEventListener('keydown', onKeyDown);
            btnEl.removeEventListener('pointerdown', onPointerDown);
            btnEl.removeEventListener('click', onBtnClick);
        };
    }

    window.expandArticle = expandArticle;
    window.collapseArticle = collapseArticle;
    window.isArticleExpanded = isArticleExpanded;
    window.ArticleExpand = {
        expand: expandArticle,
        collapse: collapseArticle,
        isExpanded: isArticleExpanded,
        setCollapseLocked: setArticleCollapseLocked,
        reset: resetArticleExpansionState
    };

    function initReadingProgress() {
        const bar = document.getElementById('myBar');
        if (!bar) return;

        const readScrollMetrics = () => {
            const api = window.SiteScrollbar;
            if (api && typeof api.getScrollTop === 'function') {
                const winScroll = api.getScrollTop();
                const height = Math.max(0, api.getScrollHeight() - api.getClientHeight());
                return { winScroll, height };
            }
            const winScroll = document.documentElement.scrollTop || document.body.scrollTop;
            const height =
                document.documentElement.scrollHeight - document.documentElement.clientHeight;
            return { winScroll, height };
        };

        const update = () => {
            const { winScroll, height } = readScrollMetrics();
            const progress = height > 0 ? Math.min(1, Math.max(0, winScroll / height)) : 0;
            bar.style.transform = `scaleX(${progress})`;
        };
        updateReadingProgressNow = update;

        if (!readingProgressBound) {
            readingProgressBound = true;
            let ticking = false;
            window.addEventListener(
                'scroll',
                () => {
                    if (ticking) return;
                    ticking = true;
                    requestAnimationFrame(() => {
                        ticking = false;
                        const currentBar = document.getElementById('myBar');
                        if (!currentBar) return;
                        const { winScroll, height } = readScrollMetrics();
                        const progress = height > 0 ? Math.min(1, Math.max(0, winScroll / height)) : 0;
                        currentBar.style.transform = `scaleX(${progress})`;
                    });
                },
                { passive: true }
            );
        }
        update();
    }

const bootLoaderToken =
    window.SiteLoader && typeof window.SiteLoader.hold === 'function'
        ? window.SiteLoader.hold('qt-public-init')
        : null;

function ensureReadingProgressContainer(visible) {
    let container = document.querySelector('.progress-container');
    if (!container && visible) {
        container = document.createElement('div');
        container.className = 'progress-container';
        container.setAttribute('aria-hidden', 'true');
        const bar = document.createElement('div');
        bar.className = 'progress-bar';
        bar.id = 'myBar';
        container.appendChild(bar);
        const host = document.querySelector('#page-scroll .ss-content') || document.body;
        if (host) {
            host.insertBefore(container, host.firstChild);
        }
    }
    if (container) {
        container.hidden = !visible;
        const bar = container.querySelector('#myBar');
        if (bar && !visible) {
            bar.style.transform = 'scaleX(0)';
        }
    }
}

function ensureCommentsRoot() {
    let root = document.getElementById('comments-root');
    if (!root && document.body) {
        root = document.createElement('div');
        root.id = 'comments-root';
        document.body.appendChild(root);
    }
    return root;
}

function hideCommentsPanelImmediate() {
    const panel = document.getElementById('commentsOffcanvas');
    if (panel) {
        const inst =
            window.bootstrap && window.bootstrap.Offcanvas
                ? window.bootstrap.Offcanvas.getInstance(panel)
                : null;
        panel.classList.remove('show', 'showing', 'hiding');
        panel.removeAttribute('aria-modal');
        panel.removeAttribute('role');
        panel.setAttribute('aria-hidden', 'true');
        if (inst) {
            if (inst._scrollBar && typeof inst._scrollBar.reset === 'function') {
                try {
                    inst._scrollBar.reset();
                } catch (_) { /* ignore */ }
            }
            if (typeof inst.dispose === 'function') {
                try {
                    inst.dispose();
                } catch (_) { /* ignore */ }
            }
        }
    }
    document.querySelectorAll('.offcanvas-backdrop').forEach((el) => {
        if (!document.querySelector('.offcanvas.show, .offcanvas.showing')) el.remove();
    });
    const root = document.getElementById('comments-root');
    if (root) root.innerHTML = '';
    window.__qualquerTeclaCommentsArticle = null;
    if (
        document.body &&
        !document.querySelector('.offcanvas.show, .offcanvas.showing, .modal.show')
    ) {
        if (
            document.body.hasAttribute('data-bs-overflow') ||
            document.body.style.overflow === 'hidden'
        ) {
            document.body.style.removeProperty('overflow');
            document.body.removeAttribute('data-bs-overflow');
        }
        if (document.body.hasAttribute('data-bs-padding-right')) {
            document.body.style.removeProperty('padding-right');
            document.body.removeAttribute('data-bs-padding-right');
        }
    }
    if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
        window.SiteScrollbar.refresh();
    }
}

function cleanupCurrentPage(options = {}) {
    pageCycleToken += 1;
    window.__iaraArticlePageToken = (window.__iaraArticlePageToken || 0) + 1;

    latestOffset = 0;
    latestAll = null;
    latestLoading = false;
    latestHasMore = true;
    featuredExcludeSlugs = new Set();
    cleanupLatestLoader();
    if (
        window.QualquerTeclaMassiveBrand &&
        typeof window.QualquerTeclaMassiveBrand.cleanupStaticResize === 'function'
    ) {
        window.QualquerTeclaMassiveBrand.cleanupStaticResize();
    }

    resetArticleExpansionState();

    if (typeof authorDatetimeCleanup === 'function') {
        authorDatetimeCleanup();
        authorDatetimeCleanup = null;
    }

    if (window.ArticleListen && typeof window.ArticleListen.unmount === 'function') {
        window.ArticleListen.unmount();
    }

    if (window.Iara && typeof window.Iara.unmount === 'function') {
        window.Iara.unmount();
    }

    hideCommentsPanelImmediate();

    const nextIsArticle = Boolean(options && options.nextIsArticle);
    ensureReadingProgressContainer(nextIsArticle);
}

async function ensureSiteCategories() {
    window.SiteState = window.SiteState || {};
    if (Array.isArray(window.SiteState.categories) && window.SiteState.categories.length > 0) {
        return;
    }
    try {
        if (window.API && typeof window.API.getAllCategories === 'function') {
            window.SiteState.categories = await window.API.getAllCategories();
        } else {
            window.SiteState.categories = [];
        }
    } catch (e) {
        console.error('Failed to load categories', e);
        window.SiteState.categories = [];
    }
}

let liquidLazyInitialized = false;

async function mountCurrentPage(options = {}) {
    const cycleToken = pageCycleToken;
    const fromPartialNav = Boolean(options && options.fromPartialNav);
    const activeToken =
        !fromPartialNav && bootLoaderToken
            ? bootLoaderToken
            : !fromPartialNav && window.SiteLoader && typeof window.SiteLoader.hold === 'function'
                ? window.SiteLoader.hold('qt-public-init')
                : null;

    try {
        await ensureSiteCategories();
        if (!isCurrentPageCycle(cycleToken)) return;

        if (window.SiteLayout && typeof window.SiteLayout.mount === 'function') {
            window.SiteLayout.mount();
        }

        if (window.PublicSkeleton && typeof window.PublicSkeleton.refresh === 'function') {
            window.PublicSkeleton.refresh();
        }

        initHeaderScroll();
        initActiveSubnavLink();

        const staticBrand = document.querySelector('.massive-brand-text.is-liquid-static');
        if (
            staticBrand &&
            window.QualquerTeclaMassiveBrand &&
            typeof window.QualquerTeclaMassiveBrand.bindStaticResize === 'function'
        ) {
            window.QualquerTeclaMassiveBrand.bindStaticResize(staticBrand);
        }

        if (!liquidLazyInitialized) {
            liquidLazyInitialized = true;
            initLiquidLazy();
        }

        hydrateNewsletter();

        const initTasks = [];
        if (document.getElementById('hero-section')) {
            const heroAndLatest = renderHero()
                .then(() => {
                    if (!isCurrentPageCycle(cycleToken)) return;
                    return renderLatestNews(false);
                })
                .catch(() => {
                    if (!isCurrentPageCycle(cycleToken)) return;
                    return renderLatestNews(false);
                });
            initTasks.push(heroAndLatest, renderMostRead());
            const loadMore = document.getElementById('load-more-news');
            if (loadMore && !loadMore.dataset.qtLoadMoreBound) {
                loadMore.dataset.qtLoadMoreBound = '1';
                loadMore.addEventListener('click', () => {
                    renderLatestNews(true);
                });
            }
        }

        if (document.getElementById('category-feed')) initTasks.push(initCategoryPage());
        if (document.getElementById('search-results')) initTasks.push(initSearchPage());
        if (document.getElementById('article-container')) {
            ensureReadingProgressContainer(true);
            ensureCommentsRoot();
            initTasks.push(initArticlePage());
        } else {
            ensureReadingProgressContainer(false);
        }
        window.updateArticleContent = initArticlePage;

        if (initTasks.length > 0) {
            await Promise.allSettled(initTasks);
        }

        if (isCurrentPageCycle(cycleToken)) {
            if (window.SiteScrollbar && typeof window.SiteScrollbar.refresh === 'function') {
                window.SiteScrollbar.refresh();
            }
            if (typeof syncHeaderScrollNow === 'function') {
                syncHeaderScrollNow();
            }
            refreshReadingProgress();
        }
    } finally {
        if (activeToken != null && window.SiteLoader && typeof window.SiteLoader.done === 'function') {
            window.SiteLoader.done(activeToken);
        }
    }
}

window.SitePageRouter = {
    cleanupCurrentPage,
    mountCurrentPage,
    refreshActiveNavLinks: initActiveSubnavLink,
    syncHeaderScroll: () => {
        if (typeof syncHeaderScrollNow === 'function') syncHeaderScrollNow();
    }
};

document.addEventListener('DOMContentLoaded', async () => {
    await mountCurrentPage({ fromPartialNav: false });
});
})();

window.addEventListener('popstate', async (event) => {
    if (window.SitePageTransition && typeof window.SitePageTransition.handlePopState === 'function') {
        await window.SitePageTransition.handlePopState(event);
        return;
    }
    if (document.getElementById('article-container') && typeof window.updateArticleContent === 'function') {
        const shouldShowLoader =
            window.SiteLoader &&
            typeof window.SiteLoader.show === 'function' &&
            !document.body.classList.contains('iara-is-expanded');
        const navToken = shouldShowLoader ? window.SiteLoader.show() : null;
        try {
            await window.updateArticleContent();
        } finally {
            if (navToken != null && window.SiteLoader && typeof window.SiteLoader.done === 'function') {
                window.SiteLoader.done(navToken);
            }
        }
    } else if (window.location && typeof window.location.reload === 'function') {
        window.location.reload();
    }
});

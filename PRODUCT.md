# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Leitores de cultura digital no Brasil (público primário):** pessoas interessadas em tecnologia, inteligência artificial, games, ciência, cultura geek, cultura digital e música que buscam cobertura independente com contexto, apuração e leitura confortável — em texto ou em áudio — tanto no desktop quanto no celular (inclusive via PWA).
- **Equipe editorial / redação (público secundário — painel `/admin`):** editores e autores que gerenciam matérias, rascunhos, categorias, autores, métricas de reações/favoritos, geração de resumo por IA e síntese de áudio pela Iara.

## Product Purpose

O **Qualquer Tecla** (`qualquertecla.com.br`) é um portal editorial independente publicado pela **ALT42** (*"Para a próxima novidade, pressione Qualquer Tecla"*). Seu propósito é informar, contextualizar e oferecer perspectivas próprias sobre as transformações contemporâneas em tecnologia e cultura digital — indo além das manchetes e permitindo que o leitor leia ou escute as matérias com fluidez.

O sucesso do produto se mede pela clareza editorial, conforto de leitura/escuta em qualquer tela, confiabilidade jornalística, acessibilidade e fluidez da operação editorial no painel administrativo.

## Positioning

- Jornalismo independente especializado em sete editorias claras (Tech, IA, Games, Geek, Ciência, Cultura Digital e Música), sem ruído generalista.
- Ecossistema editorial assistido pela **Iara** (desenvolvida pela ALT42): resumo editorial, chat contextual sobre a matéria e narração pré-gerada com destaque sincronizado de leitura e continuidade de reprodução (inclusive com rádio Lo-Fi integrada).
- Experiência de leitura tátil e autoral inspirada em publicações contemporâneas de cultura digital, sem estética genérica de portal algorítmico ou template SaaS.

## Operating Context

- **Superfícies públicas:** Home (`index.html`), Artigo (`noticia.html`), Editorias/Subeditorias (`categoria.html`), Busca (`busca.html`), Páginas institucionais (`sobre.html`, `sobre-iara.html`, `contato.html`, `politica-editorial.html`, `politica-privacidade.html`, `termos-de-uso.html`) e 404 (`404.html`).
- **Superfície operacional (`/admin`):** Login (`admin/index.html`), Dashboard (`admin/dashboard.html`), Notícias (`admin/noticias.html`), Editor de matérias (`admin/nova-noticia.html`), Autores (`admin/autores.html`), Categorias (`admin/categorias.html`), Reações (`admin/reacoes.html`) e Configurações (`admin/configuracoes.html`).
- **Infraestrutura e entrega:** front-end estático (HTML, CSS e JavaScript vanilla + Bootstrap 5 + Phosphor Icons), PWA (`manifest.webmanifest`, `sw.js`), SEO via prerender/functions e publicação na Netlify (`netlify.toml`, `netlify/functions/`).

## Capabilities and Constraints

- **Stack preservada:** HTML, CSS, JavaScript vanilla, Bootstrap 5.3.2, Phosphor Icons e Netlify Functions. Não introduzir frameworks (React/Vue/Angular), Tailwind CSS ou dependências desnecessárias.
- **Camada de dados:** MockData local (`assets/js/data/mock-data.js`) como fonte ativa padrão; integração opcional com Supabase controlada por `SUPABASE_READY` (não ativar sem autorização explícita).
- **Subsistema Iara:** reprodução de áudio pré-gerado, continuidade, MediaSession, rádio Lo-Fi e destaque sincronizado de leitura (`.iara-reading-active .iara-highlight-current`) possuem suíte dedicada de 31+ testes e não devem ter sua lógica alterada por refinamentos visuais.
- **Temas:** suporte completo a modo escuro (padrão) e modo claro (`data-theme="dark"` / `data-theme="light"`), além de navegação parcial PJAX (`assets/js/page-transition.js`).
- **Qualidade automatizada:** `npm run check:js`, `npm run test:all` e `npm run test:e2e`.

## Brand Commitments

- **Marca:** Qualquer Tecla.
- **Assinatura / Publicadora:** ALT42 (`Publicado por ALT42`).
- **Slogan:** *"Para a próxima novidade, pressione Qualquer Tecla."*
- **Voz:** jovem, contemporânea, editorial, direta, informada e transparente (inclusive sobre o papel e os limites da Iara).
- **Ativos e elementos de identidade intocáveis:** keycap 3D (`QT`) e wordmark, masthead e rodapé escuros com listras diagonais sutis, marcas d'água verticais, faixa mostarda massiva no rodapé, badges de editoria, identidade visual da Iara, composição editorial da home e tela de login editorial do admin.

## Evidence on Hand

- Conteúdo editorial real e taxonomia de 7 editorias/subeditorias em `assets/js/data/mock-data.js`.
- Assets visuais de marca, avatares e imagens responsivas (`.webp` / `.jpg` em 640w/960w/1600w) em `assets/img/`.
- Áudios pré-gerados e timelines sincronizadas em `assets/audio/` e `assets/js/data/article-audio-timelines.js`.
- Políticas editoriais, de privacidade, termos de uso e página de transparência da Iara em `politica-editorial.html`, `politica-privacidade.html`, `termos-de-uso.html` e `sobre-iara.html`.

## Product Principles

1. **Leitura e escuta em primeiro lugar:** toda decisão de interface deve favorecer compreensão, escaneabilidade e conforto contínuo no artigo e no feed.
2. **Identidade editorial acima de tendências:** fortalecer a voz tátil e autoral do Qualquer Tecla em vez de adotar templates genéricos de SaaS ou portais algorítmicos.
3. **Evolução cirúrgica sem regressões:** aprimorar precisão visual e acessibilidade preservando funcionalidades, arquitetura e contratos existentes.
4. **Transparência e consistência entre superfícies:** o leitor e o editor percebem um mesmo produto coerente entre páginas públicas, modos claro/escuro, mobile/desktop e painel administrativo.

## Accessibility & Inclusion

- **Padrão obrigatório:** WCAG 2.2 AA verificável em todas as páginas públicas e no painel administrativo.
- Contraste mínimo de 4,5:1 para texto normal, 3:1 para texto grande e componentes gráficos/indicadores relevantes, validado separadamente nos modos claro e escuro e em todos os estados (`default`, `hover`, `focus-visible`, `active`, `disabled`).
- Navegação completa por teclado (incluindo skip link funcional), hierarquia semântica de headings sem saltos, alvos táteis adequados em mobile e respeito a `prefers-reduced-motion`.

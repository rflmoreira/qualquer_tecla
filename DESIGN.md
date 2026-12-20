---
name: Qualquer Tecla
description: Portal editorial independente de cultura digital, tecnologia, IA, games, ciência, cultura geek e música, publicado pela ALT42.
colors:
  mustard-primary: "#d4af37"
  mustard-hover: "#b8962e"
  obsidian-chrome: "#0c0c0c"
  obsidian-hover: "#1a1a1a"
  dark-canvas: "#141414"
  dark-surface: "#1c1c1c"
  dark-surface-muted: "#181818"
  dark-text-primary: "#f2f2f2"
  dark-text-secondary: "#adb5bd"
  dark-border-subtle: "#262626"
  dark-border-muted: "#333333"
  light-canvas: "#f2f2f3"
  light-surface: "#fbfbfc"
  light-surface-muted: "#efeff0"
  light-surface-elevated: "#e7e7e9"
  light-text-primary: "#0c0c0c"
  light-text-secondary: "#5a6268"
  light-border-subtle: "#e7e7e9"
  light-border-muted: "#dfdfe1"
  semantic-success-light: "#1f6142"
  semantic-danger-light: "#b42318"
  semantic-success-dark: "#59b189"
  semantic-danger-dark: "#f17b86"
typography:
  article-title:
    fontFamily: "Noticia Text, serif"
    fontSize: "clamp(1.72rem, 3.6vw, 2.38rem)"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.02em"
  hero-title:
    fontFamily: "Noticia Text, serif"
    fontSize: "clamp(1.5rem, 3.2vw, 2.2rem)"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.014em"
  section-heading:
    fontFamily: "Noticia Text, serif"
    fontSize: "clamp(1.2rem, 1.85vw, 1.42rem)"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.014em"
  card-title:
    fontFamily: "Noticia Text, serif"
    fontSize: "clamp(1.12rem, 1.2vw, 1.18rem)"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.014em"
  editorial-body:
    fontFamily: "Noticia Text, serif"
    fontSize: "1.125rem"
    fontWeight: 400
    lineHeight: 1.78
    letterSpacing: "0em"
  ui-body:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0em"
  meta-label:
    fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "0.08em"
  brand-lockup:
    fontFamily: "Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(5.5rem, 28vw, 8.5rem)"
    fontWeight: 800
    lineHeight: 0.85
    letterSpacing: "-0.014em"
  brand-tech:
    fontFamily: "Genos, Bricolage Grotesque, system-ui, sans-serif"
    fontSize: "clamp(1.12rem, 2vw, 1.32rem)"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "0.06em"
rounded:
  xs: "0.2rem"
  sm: "0.3125rem"
  md: "0.4375rem"
  lg: "0.625rem"
  pill: "999px"
spacing:
  xs: "0.35rem"
  sm: "0.4rem"
  md: "0.5rem"
  lg: "0.65rem"
  xl: "0.75rem"
  cozy: "1rem"
  section: "1.6rem"
  block: "2.15rem"
components:
  button-primary:
    backgroundColor: "{colors.mustard-primary}"
    textColor: "{colors.obsidian-chrome}"
    rounded: "{rounded.sm}"
    padding: "0.6rem 1.2rem"
  button-primary-hover:
    backgroundColor: "{colors.mustard-hover}"
    textColor: "{colors.obsidian-chrome}"
  category-badge:
    backgroundColor: "{colors.mustard-primary}"
    textColor: "{colors.obsidian-chrome}"
    rounded: "{rounded.xs}"
    padding: "0.18rem 0.5rem"
  category-badge-hover:
    backgroundColor: "{colors.mustard-hover}"
    textColor: "{colors.obsidian-chrome}"
  editorial-card:
    backgroundColor: "transparent"
    textColor: "{colors.dark-text-primary}"
    rounded: "{rounded.sm}"
    padding: "0"
---

# Design System: Qualquer Tecla

## Overview

**Creative North Star: "A Redação Tátil"**

O sistema visual do Qualquer Tecla combina a autoridade de uma publicação editorial independente com a materialidade discreta de hardware e cultura digital contemporânea — sintetizada no keycap 3D `QT`, nas marcas d'água verticais em escala monumental e no contraste cirúrgico entre superfícies neutras profundas e o mostarda editorial. A interface evita tanto o minimalismo estéril de SaaS genérico quanto o excesso decorativo: o protagonismo pertence à manchete em serifa, à fotografia editorial e ao ritmo da leitura.

O chrome estrutural da marca (masthead, subnav, gaveta de navegação mobile, painéis utilitários e rodapé) permanece escuro e tátil nos dois temas, ancorando a identidade enquanto o canvas editorial alterna entre o modo escuro padrão (grafite profundo com pontilhado sutil) e o modo claro gelo (off-white neutro, nunca branco puro). No modo claro, hero, cards e leitura continuam sobre superfícies claras; navegação secundária, sidebar, newsletter, busca, comentários e painéis de consentimento/doação usam o mesmo chrome escuro do modo escuro.

**Key Characteristics:**
- Hierarquia editorial ancorada em **Noticia Text** para títulos e leitura longa, separada com rigor de **system-ui** para metadados, navegação e controles.
- Uso disciplinado de **Bricolage Grotesque** (lockup e marcas d'água) e **Genos** (rodapé técnico e faixa massiva), nunca espalhados pela UI operacional.
- Mostarda `#d4af37` / `#b8962e` reservado para identidade, badges de editoria, preenchimentos e ações-chave — nunca diluído em gradientes decorativos ou halos artificiais.
- Superfícies editorialmente planas, com elevação reservada apenas a elementos flutuantes reais (menus, consentimento, painéis e players).

## Colors

Paleta de alto contraste baseada em grafites neutros (no dark) e gelo mineral (no light), pontuada pelo par mostarda oficial da marca e por estados semânticos independentes.

### Primary
- **Mostarda Editorial** (`#d4af37` / `--brand-mustard`): cor principal da marca, badges de editoria, botão primário `.btn-gold`, destaque de seleção `::selection`, foco no tema escuro e faixa massiva do rodapé.
- **Mostarda Interação** (`#b8962e` / `--brand-mustard-hover`): estado hover/active de botões primários, badges em foco e elementos de interação.
- **Foreground funcional** (`--brand-accent-ink` / `--brand-accent-ink-hover`): mostarda canônica em superfícies escuras; em superfícies claras usa `--text-primary` para texto, links, ícones funcionais e foco. No modo claro, painéis de chrome escuro recuperam o acento mostarda; sem criar um tom oliva intermediário.

### Neutral
- **Obsidiana Chrome** (`#0c0c0c` / `--qualquer-tecla-black`): masthead, rodapé, sidebar escura e tinta escura sobre fundos mostarda.
- **Canvas Escuro** (`#141414` / `--body-bg` dark) e **Superfície Escura** (`#1c1c1c` / `--surface` dark): leitura prolongada sem preto chapado puro, com texto primário `#f2f2f2` e secundário `#adb5bd`.
- **Canvas Gelo** (`#f2f2f3` / `--body-bg` light) e **Superfície Clara** (`#fbfbfc` / `--surface` light): modo claro sem brilho excessivo, com texto primário `#0c0c0c` e secundário `#5a6268` (contraste AA confortável).
- **Bordas Semânticas**: `--border-subtle` (`#262626` dark / `#e7e7e9` light), `--border-muted` (`#333333` dark / `#dfdfe1` light) e `--border-control` (`#6c757d`, contraste de controle ≥ 3:1).

### Semantic
- **Sucesso**: `#1f6142` (light) / `#59b189` (dark).
- **Erro / Alerta crítico**: `#b42318` (light) / `#f17b86` (dark).

### Named Rules
**The Mustard Restraint Rule.** Use `#d4af37` e `#b8962e` com propósito editorial — marca, badges de categoria, CTAs primários e preenchimentos. Em textos, ícones funcionais e foco sobre superfícies claras (`#f2f2f3`/`#fbfbfc`), use a tinta neutra existente (`--text-primary`); em chrome escuro, a mostarda canônica permanece como foreground funcional. Não escureça a mostarda para criar uma cor de foreground.

**The Permanent Dark Chrome Rule.** Masthead, subnav, gaveta `.mobile-menu-offcanvas--nav`, sidebar/newsletter, busca, comentários, consentimento/doação e rodapé mantêm superfícies escuras nos dois temas. O modo claro preserva o canvas editorial gelo e aplica mostarda funcional somente dentro desse chrome escuro.

## Typography

**Editorial (Headings & Body):** `"Noticia Text", serif` — serifa robusta de alta legibilidade em tela, usada em manchetes, subtítulos de seção, títulos de cards e corpo das matérias.
**UI & Metadata:** `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` — neutra e compacta para navegação, filtros, formulários, datas e painel administrativo.
**Brand Lockup & Watermarks:** `"Bricolage Grotesque", system-ui, sans-serif` (pesos `700`/`800`) — restrita a lockup e marcas d'água.
**Brand Display Tech:** `"Genos", "Bricolage Grotesque", system-ui, sans-serif` (pesos `700`/`800`) — restrita ao wordmark técnico do rodapé, à faixa massiva inferior e ao código display `.page-empty-code` (`404`).
**Code:** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace`.

### Hierarchy
- **Article Title (`h1.article-title`)**: Noticia Text `700`, `clamp(1.72rem, 3.6vw, 2.38rem)`, line-height `1.2`, tracking `-0.02em`, `text-wrap: balance`.
- **Hero Title (`h1.hero-title`)**: Noticia Text `700`, `clamp(1.5rem, 3.2vw, 2.2rem)`, line-height `1.2`, tracking `-0.014em`, `text-wrap: balance`.
- **Section Heading (`h2.latest-news-heading` / `h1.search-results-heading`)**: Noticia Text `700`, `clamp(1.2rem, 1.85vw, 1.42rem)` (seções) e `clamp(1.45rem, 2.4vw, 1.85rem)` (cabeçalhos de página), line-height `1.25`.
- **Card Title (`.editorial-card-title`)**: Noticia Text `700`, `clamp(1.12rem, 1.2vw, 1.18rem)`, line-height `1.3`, `text-wrap: balance`.
- **Editorial Body (`.article-content`)**: Noticia Text `400`, `1.125rem` com line-height `1.78` em desktop (`1.05rem` / `1.75` em mobile), `text-wrap: pretty`.
- **Institutional Prose (`.page-prose p`)**: `system-ui` (`--font-ui`), `1.05rem`, line-height `1.72`, medida controlada (`65ch`), `text-wrap: pretty`.
- **Meta & Badges (`.category-badge`, `.editorial-card-meta`)**: `0.6875rem` (`11px`, piso mínimo funcional), peso `600`, tracking `0.08em`, `font-variant-numeric: tabular-nums` em datas, tempos de leitura e rankings.

### Named Rules
**The Strict Type-Role Rule.** Nunca espalhe `Bricolage Grotesque` ou `Genos` para controles, botões ou headings de conteúdo; nunca caia abaixo do piso de `11px` em texto funcional.

## Layout

- **Container e rail:** grade baseada em Bootstrap 5 (`max-width: 1320px`, margem horizontal de chrome `--chrome-inline: 1.25rem`, gutters `1.35rem` no mobile e `1.5rem` a partir de `992px`).
- **Home editorial:** abertura em 12 colunas (`col-lg-8` hero + `col-lg-4` rail com 3 destaques), seguida de grade principal de últimas notícias (`2 colunas` em desktop com composição featured/standard/compact + slot editorial) acompanhada de sidebar (`Mais Lidas` + newsletter).
- **Artigo e prosa:** coluna editorial centralizada (`col-lg-8` em `noticia.html`; `max-width: 65ch` em `.page-prose`) com respiro lateral amplo em desktop para acomodar as marcas d'água verticais sem competir com o texto.
- **Breakpoints reais:** `575.98px` (mobile estreito), `767.98px` (tablet retrato), `991.98px` (tablet paisagem / desktop inicial), `1200px` e `1320px` (rail máximo).

## Elevation & Depth

A linguagem base do Qualquer Tecla é **editorial plana** (`.shadow`, `.shadow-sm` e `.shadow-lg` do Bootstrap são neutralizados). A profundidade é comunicada por contraste tonal entre `--body-bg`, `--surface`, `--surface-muted` e bordas finas (`1px solid var(--border-subtle)` / `var(--border-muted)`).

**Shadow Vocabulary:**
- `--shadow-sm` (`0 1px 4px rgba(0, 0, 0, 0.10), 0 0 1px rgba(0, 0, 0, 0.06)` light / `0 1px 6px rgba(0, 0, 0, 0.28)` dark): dropdowns, tooltips e pequenos painéis suspensos.
- `--shadow-md` (`0 4px 20px rgba(0, 0, 0, 0.12), 0 1px 4px rgba(0, 0, 0, 0.08)` light / `0 4px 24px rgba(0, 0, 0, 0.35)` dark): painel de cookies, drawers flutuantes e painéis da Iara.

## Shapes

- **Arredondamentos contidos e consistentes:** `0.2rem` (`--radius-xs`) para badges de editoria; `0.3125rem` (`--radius-sm`, ~5px) como padrão universal de cards, imagens, botões, inputs e dropdowns; `0.4375rem` (`--radius-md`) e `0.625rem` (`--radius-lg`) apenas em superfícies/players dedicados; `0` em offcanvas e modais full-bleed públicos; `50%` exclusivamente em avatares e botões circulares.
- **Bordas completas e limpas:** evitar barras coloridas de um único lado (`side-tab`) em caixas arredondadas; preferir borda completa sutil ou tintagem suave de superfície.

## Components

- **Botão Primário (`.btn-gold`)**: ação editorial em caixa alta com preenchimento `#d4af37`, texto `#0c0c0c`, raio `0.3125rem`, padding `0.6rem 1.2rem`; hover/active em `#b8962e` mantendo texto `#0c0c0c`; foco mostarda no tema escuro e neutro no claro.
- **Botão Secundário (`.btn-outline-gold`)**: ação secundária contornada; usa mostarda sobre chrome escuro e tinta neutra sobre canvas claro. A chamada de comentários do artigo mantém o contorno mostarda transparente nos dois temas; hover/active preenche `#b8962e` com texto `#0c0c0c`.
- **Ações do artigo (`.article-meta-action`)**: ações de ouvir, comentar e compartilhar usam o mesmo acento mostarda em hover, foco visível, cópia e reprodução nos dois temas; o anel de foco se adapta ao contraste de cada tema.
- **Ícones de fontes e redes do autor**: o ícone de fonte mantém mostarda; os ícones sociais do autor usam a cor da superfície em repouso e mostarda apenas no hover.
- **Fonte e denúncia do artigo**: links ficam neutros em repouso e no foco; mostarda apenas no hover, com anel de foco visível adaptado ao tema. O botão de expansão mantém o acento mostarda nos estados definidos.
- **Badge de Editoria (`.category-badge`)**: etiqueta editorial compacta (`0.6875rem`, peso `600`, tracking `0.08em`), fundo `#d4af37`, texto `#0c0c0c`, raio `0.2rem`, padding `0.18rem 0.5rem`; transiciona para `#b8962e` no hover do card.
- **Card Editorial (`.editorial-card`)**: transparente, sem borda externa nem sombra, com imagem em proporção fixa `16 / 10` (`--radius-sm`, borda `var(--border-subtle)`), badge de editoria, título em Noticia Text, resumo com `text-wrap: pretty` e metadados tabulares.
- **Navegação & Masthead (`.main-header-masthead` + `.main-header-subnav`)**: faixa superior escura com keycap 3D centralizado, ação de newsletter e busca; subnav editorial em vidro escuro (`--chrome-glass-bg`, `blur(6px)`) nos dois temas, com links em caixa alta e dropdowns de subeditorias.
- **Gaveta mobile (`.mobile-menu-offcanvas--nav`)**: chrome escuro permanente nos dois temas, com links claros e acentos mostarda; o botão de comentários usa preenchimento mostarda e tinta escura no tema claro para preservar contraste.
- **Painéis utilitários (`.sidebar-panel`, `.newsletter-box`, `.search-container`, `.comments-offcanvas`, `.consent-panel`, `.pix-modal`)**: superfícies escuras compartilhadas entre os temas, com texto claro, controles de formulário escuros e estados funcionais mostarda; o hero mantém seu tratamento claro no modo claro.
- **Subeditorias (`.category-subnav-list`)**: faixa horizontal flexível de links táteis para refinar a leitura dentro de uma editoria; hover/foco usa mostarda no tema escuro e tinta neutra no claro para preservar contraste.
- **Iara (Launcher, Painel, Resumo e Player)**: orbe flutuante + painel dedicado + player de áudio sincronizado com destaque de leitura ao vivo; “Gravando áudio” e hover do botão fechar mantêm o mostarda nos dois temas; cartões de resumo com borda completa sutil e superfície elevada sem `side-tab`.
- **Painel Admin (`.admin-shell`, `.admin-sidebar`, `.dashboard-panel`)**: densidade operacional limpa compartilhando os mesmos tokens de cor, foco e tipografia (`.admin-action--primary`, `.sidebar-link.active` sólido em `#d4af37` com texto `#0c0c0c`, KPIs em `tabular-nums`).

## Do's and Don'ts

### Do:
- **Do** preservar `#d4af37` (primário), `#b8962e` (interação) e os papéis exatos de `Noticia Text`, `Bricolage Grotesque` e `Genos`.
- **Do** validar contraste WCAG 2.2 AA (4,5:1 texto normal, 3:1 texto grande e componentes) nos dois temas (`dark` e `light`) e em todos os estados (`hover`, `focus-visible`, `active`, `disabled`).
- **Do** usar `var(--border-subtle)` e `var(--border-muted)` em vez de cores hexadecimais fixas como `#1a1a1a` em componentes sujeitos a troca de tema.
- **Do** manter o piso de `11px` (`0.6875rem`) para qualquer texto funcional e alvos táteis confortáveis em mobile.
- **Do** usar `text-wrap: balance` em manchetes/títulos, `text-wrap: pretty` em parágrafos e `tabular-nums` em datas, tempos e contadores.

### Don't:
- **Don't** aplicar gradientes decorativos, sombras pesadas ou cards aninhados em superfícies editoriais.
- **Don't** inserir barras laterais decorativas (`border-left` / `inset box-shadow` de um lado) em caixas arredondadas.
- **Don't** colocar kickers/eyebrows genéricos acima de `<h1>` em páginas institucionais, 404 ou cabeçalhos do painel administrativo (badges de editoria em matérias permanecem como taxonomia jornalística).
- **Don't** pular níveis de heading (`h1` direto para `h3`) nem permitir que `h1` de página seja menor que títulos de cards subordinados.
- **Don't** alterar a lógica funcional, a marca d'água vertical, o keycap 3D, a assinatura ALT42 ou o destaque de leitura da Iara.

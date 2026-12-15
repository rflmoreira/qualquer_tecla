# Áudio na publicação (Gemini Leda)

Na publicação e no botão **Gerar áudios** do Admin, o portal **tenta** em sequência:

1. Resumo por IA (`POST /api/ai-summary`, Groq) — opcional; se falhar, mantém o texto do campo
2. Áudio do resumo (Gemini TTS, voz **Leda**) — opcional
3. Áudio da leitura completa (Gemini TTS, voz **Leda**) — opcional

A matéria **publica mesmo se o áudio falhar**. Nesse caso `audio_status` fica `missing` e o botão **Ouvir** / a oferta de áudio na Iara ficam **desabilitados** (sem fallback de TTS no navegador).

Só marca `audio_status: 'ready'` quando resumo **e** leitura completa forem gerados com sucesso.
Rascunho, edição e visualização **não** disparam geração de áudio.

## Variáveis de ambiente

| Variável | Uso |
|---|---|
| `GEMINI_API_KEY` | Chave única (retrocompatível) — síntese TTS, modelo `gemini-3.1-flash-tts-preview`, voz Leda |
| `GEMINI_API_KEY_1` … `GEMINI_API_KEY_8` | Múltiplas chaves com rotação automática (prioritário sobre `GEMINI_API_KEY`; pool suporta até 16 chaves) |
| `GEMINI_API_KEYS` | Alternativa CSV: `"key1,key2,key3"` (prioritário sobre `GEMINI_API_KEY`, usado se `_1…_8` não estiverem definidas) |
| `GROQ_API_KEY` | Resumo por IA na publicação |

**Rotação de chaves:** quando mais de uma chave está configurada, o sistema alterna automaticamente entre elas. Chaves que falham por quota/rate-limit entram em cooldown temporário; chaves comprovadamente inválidas (401 / 403 de credencial revogada) são desativadas permanentemente até restart. Erros de faturamento (billing) ou permissão de projeto não invalidam o pool. Logs identificam chaves por índice (`key-1`, `key-2`, …) sem revelar valores.

Local: arquivo `.env` na raiz (já bloqueado por redirects; `scripts/serve.mjs` carrega automaticamente).
Produção: painel Netlify → Environment variables (mesmos nomes). **Não** versionar as chaves.

## Modelo e Síntese de Voz (Gemini 3.1 Flash TTS Preview)

- **Identificador do Modelo:** `gemini-3.1-flash-tts-preview`
- **Voz Predefinida:** `Leda` (feminina, 24.000 Hz, 16-bit mono).
- **Endpoints REST Oficiais:**
  - `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-tts-preview:generateContent`
  - `POST https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-tts-preview:countTokens`
- **Desacoplamento e Conformidade de Schema REST:** O texto a sintetizar é transmitido estritamente limpo (*verbatim*) em `contents[].parts[].text`. Em modelos que suportam `speechMetadata` (como Gemini 3.8+), as diretivas de tom editorial da `STYLE_DIRECTIVE` canônica são transmitidas via `contents[].parts[].speechMetadata = { style: STYLE_DIRECTIVE }`. Para a família Gemini 3.1 (`gemini-3.1-flash-tts-preview`), que rejeita requisições contendo esse campo com HTTP 400, o pipeline omite automaticamente `speechMetadata` via `supportsSpeechMetadata()`, preservando a pureza estrita do texto falado sem contaminação do texto editorial.
- **Orçamento de Tokens:** O modelo suporta até 8.192 tokens. O projeto adota um orçamento de **4.096 tokens úteis** por chamada, com preflight via `:countTokens` antes de qualquer síntese para garantir estabilidade e folga estrutural de 50%.

## Perfil Canônico Único de Processamento de Áudio (`podcast-studio`)

Todo o subsistema TTS do Qualquer Tecla utiliza **um único pipeline canônico de produção**:

- **Identificador Canônico Único:** `podcast-studio`
- **Tratamento Acústico Unificado:** Baseado no acabamento aprovado e homologado nas fases C7/C8 do Warp Code, combinando:
  1. High-pass 80 Hz (corte de rumble subsônico);
  2. Redução espectral conservadora de ruído na fala ativa via `afftdn` (`nr=4:nf=-54:tn=1:gs=30:bm=1.0`);
  3. Equalização suave de corpo vocal (160 Hz / +0.6 dB);
  4. Anti-boxiness (320 Hz / -0.4 dB), suavização de aspereza nos médios-agudos (3.500 Hz / -0.5 dB) e brilho sibilante (6.500 Hz / -0.5 dB);
  5. De-Esser moderado centrado em 6,7 kHz (`deesser=i=0.36:m=0.50:f=0.56:s=o`) complementado pelo de-esser analítico transparente por chamada (> 7 kHz);
  6. **Nivelamento Vocal Transparente (`acompressor=threshold=-21dB:ratio=1.75:attack=24:release=220:knee=4:makeup=1`):** compressor musical analógico de estúdio com transição suave soft-knee (`knee=4`) que suaviza a variação de loudness de curto prazo entre frases enfáticas e suaves, sem bombeamento, preservando 100% dos transientes e microdinâmica com ataque de 24 ms e recuperação de 220 ms;
  7. **Limpeza e Ancoragem Analítica de Pausas (`cleanAudioPauses`):** detecção inteligente com duplo critério estrito (RMS $< -54$ dBFS e Pico $< -44$ dBFS, duração mínima de 250 ms), margem de guarda de 50 ms e rampas suaves de cosseno (20 ms), garantindo silêncio analítico nas pausas sem corte de fala suave, fonemas fracos, respirações naturais ou caudas de palavras;
  8. Normalização analítica BS.1770 (-18 LUFS) e limitador lookahead analítico (`alimiter=limit=0.86099:attack=5:release=50:asc=true:level=false`) com True Peak $\le -1,0$ dBTP.

### Controle de Linearidade e Uniformidade de Volume Pré-Concatenação
- Segmentos curtos (< 1,5s ou com poucos blocos gated) recebem ganho analítico estimado com base no RMS de fala ativa acima de −55 dBFS, evitando quedas involuntárias de volume entre parágrafos ou em intertítulos.
- `finalizeCalls` monitora os deltas de loudness entre blocos adjacentes (`levelDeltas` e `maxLevelDelta <= 1.5 LU`), garantindo transições contínuas e eliminando saltos abruptos de intensidade.

### Eliminação de Concorrência e Tratamento Igualitário
- Tanto `summary.wav` quanto `full.wav` passam rigorosamente pela mesma cadeia acústica canônica e pela limpeza de pausas.
- A geração não aceita seleção de perfis alternativos de produção. Metadados legados (`dinamico-forte`, `podcast-dplus3`) são mantidos exclusivamente em modo de compatibilidade de leitura para validar arquivos já publicados sem exigir regeneração.

### Política Universal de Proteção e Substituição de Ativos
- **Idempotência:** se o roteiro já possui áudio correspondente com o mesmo hash e integridade física válida, a síntese é evitada e o ativo existente é reutilizado (`reused: true`).
- **Autorização explícita de substituição:** se já existe um áudio completo verificado para o artigo e for solicitada nova síntese (ou roteiro alterado), o sistema recusa a sobrescrita silenciosa com o erro `TTS_OVERWRITE_DISALLOWED` (HTTP 409). A substituição exige autorização expressa:
  - Na CLI: flag `--replace-full` com indicação obrigatória de um único `--slug`.
  - Na API administrativa: parâmetro `replaceExisting: true` (ou `replaceVerified: true`).
- **Escrita atômica e persistência segura:** o áudio sintetizado é validado integralmente em memória e gravado no storage antes de qualquer modificação física em disco. A gravação em `assets/audio/articles/` é atômica (arquivo temporário seguido de `fs.promises.rename`), prevenindo arquivos truncados ou descompasso com metadados.

## Endpoints

| Rota | Quem | Função |
|---|---|---|
| `POST /api/article-audio/generate` | Admin (auth + same-site) | Gera e armazena WAV (`kind=summary\|full`) |
| `GET /api/article-audio?slug=&kind=&v=` | Público | Entrega WAV pré-gerado (nunca gera) |

## Armazenamento

- Local: `assets/audio/articles/<slug>/` (arquivos estáticos oficiais e fallback direto do storage)
- Netlify: Blobs (`@netlify/blobs`, store `article-audio`)
- Campos no artigo: `audio_summary_url`, `audio_full_url`, `audio_*_hash`, `audio_generated_at`, `audio_status`

Migração SQL preparada (não executada): [db/articles_audio.sql](../db/articles_audio.sql).

## Página pública

Botão **Ouvir** em `.article-meta-actions` ([assets/js/article-listen.js](../assets/js/article-listen.js)):

1. Usa `audio_full_url` quando o arquivo existir
2. Se o arquivo faltar, Ouvir e os controles de reprodução ficam desabilitados
3. Sem áudio, **não** há TTS nativo do navegador e **não** chama `/generate`

A Iara usa `audio_summary_url` no chip Ouvir do resumo; sem URL válida, informa que não consegue enviar áudio.

## Idempotência e rotação

- `POST /api/article-audio/generate` reutiliza o WAV se o **hash do texto** já existir e o arquivo estiver íntegro (não chama Gemini de novo).
- Gerações do mesmo `slug` são serializadas no processo (evita cliques duplos / publish + gerar em paralelo no mesmo isolate).
- Chaves Gemini: ver `.env.example` (`GEMINI_API_KEY_1`…`8`). Logs usam só `key-N`.

## Exemplos do MockData

Gera **uma notícia por vez** (nunca várias em paralelo), em duas fases:

1. Áudio do resumo — confirma sucesso
2. Áudio do texto completo da notícia — só depois da fase 1

```bash
# Próxima pendente (só uma)
node scripts/article-audio/cli.mjs
# ou via npm:
npm run audio:generate

# Uma específica
node scripts/article-audio/cli.mjs --slug=cosplay-brasil-industria-criativa

# Todas em sequência (ainda uma após a outra; para no primeiro QUOTA)
node scripts/article-audio/cli.mjs --all
```

- Reaproveita WAV já existentes em `assets/audio/articles/<slug>/`
- Em `FALHA: QUOTA` (HTTP 429), a execução **para** nessa notícia; aguarde o reset e rode de novo
- Free tier do Gemini TTS: cota típica de **~10 requisições/dia por modelo** (`GenerateRequestsPerDayPerProjectPerModel-FreeTier`). Cada abertura ou seção H2 é uma chamada, depois de `countTokens` confirmar que a diretiva e o texto cabem no limite de 8.192 tokens do modelo, com margem. O corte antigo de ~1.400 caracteres não é o limite da API
- Modelo de produção: `gemini-3.1-flash-tts-preview`, voz Leda
- Prioriza matérias que já têm `summary.wav` e faltam `full.wav`

## Persistência Resiliente e Reconciliação (Stage & Commit)

O subsistema TTS implementa um protocolo de publicação em 3 etapas para garantir que falhas parciais (interrupções por sinal, queda de energia ou erro de E/S) nunca corrompam o repositório nem exijam intervenção manual:

1. **Stage (Preparação Imutável):** Os binários versionados e metadados históricos são gravados no storage (`aKey` e `vmKey`). O ponteiro principal ativo (`mKey`) e o arquivo do repositório (`full.wav`) não são tocados.
2. **Commit Físico (Rename Atômico):** O arquivo WAV oficial é gravado em arquivo temporário oculto (`.${kind}.${pid}.${timestamp}.tmp`) no mesmo diretório e renomeado atomicamente para `${kind}.wav` via `fs.promises.rename`.
3. **Commit Lógico (Promoção de Metadados):** Após o arquivo físico estar íntegro no disco, o ponteiro principal `mKey` é promovido com validação acústica e SHA-256.

### Auto-Cura e Reconciliação Idempotente

Em caso de interrupção entre as etapas:
- **Estado 1 (Storage atualizado, mas disco defasado):** A CLI detecta o WAV novo certificado no storage e o grava no disco sem acionar a API Gemini.
- **Estado 2 (Disco atualizado, mas storage defasado):** A CLI valida o WAV físico em disco e promove os metadados no storage sem acionar a API Gemini.
- **Limpeza Segura de Temporários:** A função `cleanupOrphanTempFiles()` varre `assets/audio/articles/` e remove apenas arquivos temporários com mais de 15 minutos de criação cujo PID criador comprovadamente não exista mais (`process.kill(pid, 0)` retornando `ESRCH`). Temporários ativos são rigorosamente preservados.


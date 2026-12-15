#!/usr/bin/env python3
"""
scripts/article-audio/acoustic-word-aligner.py

Módulo de alinhamento acústico forçado no nível de palavras para o Iara Highlighter.
Utiliza Stable-Whisper para realizar alinhamento fonético-acústico determinístico
entre os arquivos full.wav e summary.wav certificados e o texto de síntese normalizado PT-BR.
Realiza o mapeamento léxico com os blocos editoriais do DOM (.article-title, .article-subtitle, h2, h3, p, li)
e herda os limites speechStartSec/speechEndSec e displayStartSec/displayEndSec de forma estritamente monotônica e contígua.
Gera assets/js/data/article-audio-timelines.js preservando retrocompatibilidade total com o runtime.
"""

import sys
import os
import json
import re
import hashlib
import soundfile as sf
import numpy as np
import stable_whisper

ALIGNER_VERSION = 'stable-whisper-v2.19'

def clean_token(text):
    return re.sub(r'[^\w\d]', '', str(text).lower())

def compute_sha256(filepath):
    h = hashlib.sha256()
    with open(filepath, 'rb') as f:
        while chunk := f.read(65536):
            h.update(chunk)
    return h.hexdigest()

def compute_sha256_text(text):
    return hashlib.sha256(str(text or '').encode('utf-8')).hexdigest()

def align_summary_words(model, article_data, audio_path):
    slug = article_data['slug']
    summary_spoken_text = article_data.get('summarySpokenText')
    summary_dom_blocks = article_data.get('summaryDomBlocks', [])
    
    if not summary_spoken_text or not os.path.exists(audio_path):
        return None
        
    info = sf.info(audio_path)
    sample_rate = info.samplerate
    duration_sec = round(info.duration, 3)
    total_samples = int(info.frames)
    audio_hash = compute_sha256(audio_path)
    audio_version = audio_hash[:12]
    ref_text_hash = compute_sha256_text(summary_spoken_text)
    
    result = model.align(audio_path, summary_spoken_text, language='pt')
    raw_words = result.all_words()
    
    aligned_words = []
    for w in raw_words:
        aligned_words.append({
            'word': w.word,
            'clean': clean_token(w.word),
            'startSec': round(w.start, 3),
            'endSec': round(w.end, 3),
            'score': round(float(w.probability), 3)
        })
        
    aligned_blocks = []
    if not summary_dom_blocks:
        summary_dom_blocks = [{
            'id': 'article-summary-p',
            'tag': 'p',
            'type': 'summary',
            'text': summary_spoken_text,
            'spokenText': summary_spoken_text
        }]
        
    for b_idx, b in enumerate(summary_dom_blocks):
        b_spoken = b.get('spokenText', b['text'])
        b_tokens = [clean_token(t) for t in b_spoken.split() if clean_token(t)]
        
        words_payload = []
        for widx, bw in enumerate(aligned_words):
            words_payload.append({
                'id': f"{b['id']}-w{widx}",
                'word': bw['word'].strip(),
                'startSec': bw['startSec'],
                'endSec': bw['endSec'],
                'score': bw['score']
            })
            
        speech_start_sec = aligned_words[0]['startSec'] if aligned_words else 0.0
        speech_end_sec = aligned_words[-1]['endSec'] if aligned_words else duration_sec
        if speech_end_sec <= speech_start_sec:
            speech_end_sec = round(speech_start_sec + 0.2, 3)
        speech_dur_sec = round(speech_end_sec - speech_start_sec, 3)
        char_count = len(b['text'])
        rate_ch_sec = round(char_count / speech_dur_sec, 2) if speech_dur_sec > 0 else 0.0
        
        scores = [bw['score'] for bw in aligned_words]
        avg_score = sum(scores) / len(scores) if scores else 0.85
        norm_conf = max(0.80, min(1.0, round(0.80 + 0.20 * float(avg_score), 2)))
        
        aligned_blocks.append({
            'id': b['id'],
            'index': b_idx,
            'sectionId': 'summary-0',
            'tag': b.get('tag', 'p'),
            'type': b.get('type', 'summary'),
            'text': b['text'],
            'charCount': char_count,
            'wordCount': len(words_payload),
            'speechStartSec': speech_start_sec,
            'speechEndSec': speech_end_sec,
            'speechDurSec': speech_dur_sec,
            'displayStartSec': 0.0,
            'displayEndSec': duration_sec,
            'displayDurSec': duration_sec,
            'startSec': 0.0,
            'endSec': duration_sec,
            'startRatio': 0.0,
            'endRatio': 1.0,
            'startSample': 0,
            'endSample': total_samples,
            'rateChSec': rate_ch_sec,
            'confidence': norm_conf,
            'words': words_payload,
            'alignmentMethod': 'measured-acoustic'
        })
        
    return {
        'slug': slug,
        'kind': 'summary',
        'audioHash': audio_hash,
        'audioVersion': audio_version,
        'referenceTextHash': ref_text_hash,
        'alignerVersion': ALIGNER_VERSION,
        'sampleRate': sample_rate,
        'totalSamples': total_samples,
        'durationSec': duration_sec,
        'alignmentMethod': 'measured-acoustic',
        'blockCount': len(aligned_blocks),
        'totalWords': len(aligned_words),
        'blocks': aligned_blocks
    }

def align_article_words(model, article_data, audio_path):
    slug = article_data['slug']
    dom_blocks = article_data['domBlocks']
    full_spoken_text = article_data['fullSpokenText']
    sections = article_data.get('sections', [])
    
    info = sf.info(audio_path)
    sample_rate = info.samplerate
    duration_sec = round(info.duration, 3)
    total_samples = int(info.frames)
    audio_hash = compute_sha256(audio_path)
    audio_version = audio_hash[:12]
    ref_text_hash = compute_sha256_text(full_spoken_text)
    
    # 1. Alinhamento acústico das palavras com Whisper
    result = model.align(audio_path, full_spoken_text, language='pt')
    raw_words = result.all_words()
    
    aligned_words = []
    for w in raw_words:
        aligned_words.append({
            'word': w.word,
            'clean': clean_token(w.word),
            'startSec': round(w.start, 3),
            'endSec': round(w.end, 3),
            'score': round(float(w.probability), 3)
        })
    
    # Mapeamento de blocos para seções (sectionId)
    # Bloco 0 (title) e Bloco 1 (subtitle) pertencem à seg-0
    # Cada H2/H3 avança a seção
    section_ids = []
    curr_sec_idx = 0
    is_lead = True
    for b in dom_blocks:
        if b.get('type') == 'title' or b.get('type') == 'subtitle':
            section_ids.append('seg-0')
            continue
        if b.get('tag') in ['h2', 'h3']:
            if is_lead:
                is_lead = False
                curr_sec_idx = 1
            else:
                curr_sec_idx = min(len(sections) - 1, curr_sec_idx + 1)
        section_ids.append(f'seg-{curr_sec_idx}')
    
    # 2. Mapeamento léxico monotônico com os blocos editoriais do DOM
    aligned_blocks = []
    cur_word_idx = 0
    total_words = len(aligned_words)
    
    for b_idx, b in enumerate(dom_blocks):
        b_spoken = b.get('spokenText', b['text'])
        b_tokens = [clean_token(t) for t in b_spoken.split() if clean_token(t)]
        
        if not b_tokens:
            continue
            
        first_token = b_tokens[0]
        last_token = b_tokens[-1]
        
        # Localiza o início do bloco a partir de cur_word_idx
        match_start = -1
        search_window = min(total_words, cur_word_idx + max(60, len(b_tokens) * 2))
        
        for i in range(cur_word_idx, search_window):
            if aligned_words[i]['clean'] == first_token:
                check_len = min(4, len(b_tokens))
                window_slice = [aligned_words[k]['clean'] for k in range(i, min(total_words, i + check_len))]
                if window_slice == b_tokens[:len(window_slice)]:
                    match_start = i
                    break
                    
        if match_start == -1:
            for i in range(cur_word_idx, search_window):
                if aligned_words[i]['clean'] == first_token:
                    match_start = i
                    break
                    
        if match_start == -1:
            match_start = min(cur_word_idx, total_words - 1)
            
        # Localiza o término do bloco
        expected_end = match_start + len(b_tokens) - 1
        match_end = expected_end
        
        end_search_start = max(match_start, expected_end - 6)
        end_search_stop = min(total_words, expected_end + 7)
        for j in range(end_search_start, end_search_stop):
            if aligned_words[j]['clean'] == last_token:
                match_end = j
                break
                
        match_end = min(total_words - 1, max(match_start, match_end))
        
        block_words = aligned_words[match_start:match_end + 1]
        if not block_words:
            # Proteção contra slice vazio
            block_words = [aligned_words[match_start]]
            
        speech_start_sec = block_words[0]['startSec']
        speech_end_sec = block_words[-1]['endSec']
        
        # Garantir monotonicidade interna de fala
        if speech_end_sec <= speech_start_sec:
            speech_end_sec = round(speech_start_sec + 0.2, 3)
            
        speech_dur_sec = round(speech_end_sec - speech_start_sec, 3)
        char_count = len(b['text'])
        rate_ch_sec = round(char_count / speech_dur_sec, 2) if speech_dur_sec > 0 else 0.0
        
        scores = [bw['score'] for bw in block_words]
        avg_score = sum(scores) / len(scores) if scores else 0.85
        norm_conf = max(0.80, min(1.0, round(0.80 + 0.20 * float(avg_score), 2)))
        
        words_payload = []
        for widx, bw in enumerate(block_words):
            words_payload.append({
                'id': f"{b['id']}-w{widx}",
                'word': bw['word'].strip(),
                'startSec': bw['startSec'],
                'endSec': bw['endSec'],
                'score': bw['score']
            })
            
        aligned_blocks.append({
            'id': b['id'],
            'index': b_idx,
            'sectionId': section_ids[b_idx] if b_idx < len(section_ids) else 'seg-0',
            'tag': b['tag'],
            'type': b['type'],
            'text': b['text'],
            'charCount': char_count,
            'wordCount': len(words_payload),
            'speechStartSec': speech_start_sec,
            'speechEndSec': speech_end_sec,
            'speechDurSec': speech_dur_sec,
            'rateChSec': rate_ch_sec,
            'confidence': norm_conf,
            'words': words_payload,
            'alignmentMethod': 'measured-acoustic'
        })
        
        cur_word_idx = match_end + 1

    # 3. Cálculo dos limites de exibição (displayStartSec / displayEndSec) contíguos
    n_blocks = len(aligned_blocks)
    if n_blocks > 0:
        aligned_blocks[0]['displayStartSec'] = 0.0
        for k in range(1, n_blocks):
            prev_end = aligned_blocks[k - 1]['speechEndSec']
            curr_start = aligned_blocks[k]['speechStartSec']
            if curr_start >= prev_end:
                mid = round((prev_end + curr_start) / 2.0, 3)
            else:
                mid = round(curr_start, 3)
                
            # Proteção: nunca criar displayDurSec nulo ou negativo
            if mid <= aligned_blocks[k - 1]['displayStartSec']:
                mid = round(aligned_blocks[k - 1]['displayStartSec'] + 0.1, 3)
                
            aligned_blocks[k - 1]['displayEndSec'] = mid
            aligned_blocks[k]['displayStartSec'] = mid
            
        aligned_blocks[n_blocks - 1]['displayEndSec'] = duration_sec

        # Sanidade de headings curtos (<= 50 chars): displayDurSec entre 0.8s e 4.5s
        for k in range(n_blocks):
            b = aligned_blocks[k]
            if b['tag'].startswith('h') and b['charCount'] <= 50:
                cur_dur = b['displayEndSec'] - b['displayStartSec']
                if cur_dur < 0.85 and k < n_blocks - 1:
                    deficit = 0.85 - cur_dur
                    if aligned_blocks[k + 1]['displayEndSec'] - (aligned_blocks[k]['displayEndSec'] + deficit) > 1.0:
                        aligned_blocks[k]['displayEndSec'] = round(aligned_blocks[k]['displayEndSec'] + deficit, 3)
                        aligned_blocks[k + 1]['displayStartSec'] = aligned_blocks[k]['displayEndSec']

        # Finalizar cálculos derivados
        for b in aligned_blocks:
            b['displayDurSec'] = round(b['displayEndSec'] - b['displayStartSec'], 3)
            b['startSec'] = b['displayStartSec']
            b['endSec'] = b['displayEndSec']
            b['startRatio'] = round(b['displayStartSec'] / duration_sec, 6)
            b['endRatio'] = round(b['displayEndSec'] / duration_sec, 6)
            b['startSample'] = int(round(b['displayStartSec'] * sample_rate))
            b['endSample'] = int(round(b['displayEndSec'] * sample_rate))
            
    # Validações estritas
    assert len(aligned_blocks) == len(dom_blocks), f"Blocos divergentes: {len(aligned_blocks)} != {len(dom_blocks)}"
    assert aligned_blocks[0]['displayStartSec'] == 0.0, "Bloco 0 deve iniciar em 0.0s"
    assert aligned_blocks[-1]['displayEndSec'] == duration_sec, "Último bloco deve terminar na duração total"
    for k in range(1, n_blocks):
        assert aligned_blocks[k]['displayStartSec'] == aligned_blocks[k - 1]['displayEndSec'], f"Lacuna de display no bloco {k}"
        assert aligned_blocks[k]['displayStartSec'] > aligned_blocks[k - 1]['displayStartSec'], f"Inversão de display no bloco {k}"
        
    # Alinhamento opcional do resumo (summary.wav) se disponível
    summary_path = os.path.join(os.path.dirname(audio_path), 'summary.wav')
    summary_timeline = None
    if os.path.exists(summary_path) and article_data.get('summarySpokenText'):
        try:
            summary_timeline = align_summary_words(model, article_data, summary_path)
        except Exception as e:
            print(f"  [aviso] Falha no alinhamento do resumo para {slug}: {e}", file=sys.stderr)
        
    out = {
        'slug': slug,
        'audioHash': audio_hash,
        'audioVersion': audio_version,
        'referenceTextHash': ref_text_hash,
        'alignerVersion': ALIGNER_VERSION,
        'sampleRate': sample_rate,
        'totalSamples': total_samples,
        'durationSec': duration_sec,
        'alignmentMethod': 'measured-acoustic',
        'blockCount': n_blocks,
        'totalWords': len(aligned_words),
        'blocks': aligned_blocks
    }
    if summary_timeline:
        out['summary'] = summary_timeline
        
    return out

import argparse

def extract_existing_timelines(filepath):
    if not os.path.exists(filepath):
        return {}
    try:
        with open(filepath, 'r', encoding='utf-8') as f:
            content = f.read()
        m = re.search(r'const\s+TIMELINES\s*=\s*(\{[\s\S]*?\});\s*(?:const|var|let|window|\(function)', content)
        if m:
            return json.loads(m.group(1))
    except Exception as e:
        print(f"Aviso: falha ao extrair timelines existentes de {filepath}: {e}", file=sys.stderr)
    return {}

def main():
    parser = argparse.ArgumentParser(
        description="Alinhador acústico no nível de palavras para o Iara Highlighter via Stable-Whisper."
    )
    parser.add_argument(
        '--prep',
        type=str,
        required=True,
        help="Caminho do arquivo JSON de preparação (contendo blocos editoriais e texto normalizado)."
    )
    parser.add_argument(
        '--output',
        type=str,
        required=True,
        help="Caminho do arquivo JavaScript de saída para gravação das timelines."
    )
    parser.add_argument(
        '--model',
        type=str,
        default='base',
        help="Modelo do Whisper a ser carregado (padrão: 'base')."
    )
    parser.add_argument(
        '--slug',
        type=str,
        default=None,
        help="Slug opcional para alinhar um único artigo específico."
    )
    parser.add_argument(
        '--slugs',
        type=str,
        default=None,
        help="Lista de slugs separados por vírgula para alinhar."
    )
    parser.add_argument(
        '--existing',
        type=str,
        default=None,
        help="Caminho de arquivo JS com timelines existentes para mesclagem cirúrgica."
    )

    args = parser.parse_args()

    if not os.path.exists(args.prep):
        print(f"ERRO: Arquivo de preparação não encontrado: {args.prep}", file=sys.stderr)
        sys.exit(1)

    with open(args.prep, 'r', encoding='utf-8') as f:
        articles = json.load(f)

    target_slugs = None
    if args.slugs:
        target_slugs = [s.strip() for s in args.slugs.split(',') if s.strip()]
    elif args.slug:
        target_slugs = [args.slug.strip()]

    if target_slugs:
        selected_articles = [a for a in articles if a.get('slug') in target_slugs]
        if not selected_articles:
            print(f"ERRO: Nenhum dos slugs especificados ({target_slugs}) foi encontrado no arquivo de preparação.", file=sys.stderr)
            sys.exit(1)
    else:
        selected_articles = articles

    existing_file = args.existing or (args.output if os.path.exists(args.output) else None)
    timelines = {}
    if existing_file and os.path.exists(existing_file):
        timelines = extract_existing_timelines(existing_file)
        if timelines:
            print(f"Carregadas {len(timelines)} timeline(s) pré-existente(s) de: {existing_file}")

    print(f"Carregando modelo Whisper '{args.model}'...")
    model = stable_whisper.load_model(args.model)

    print(f"Iniciando alinhamento acústico de {len(selected_articles)} artigo(s)...")

    for idx, art in enumerate(selected_articles):
        slug = art['slug']
        wav_path = os.path.join('assets/audio/articles', slug, 'full.wav')
        if not os.path.exists(wav_path):
            print(f"ERRO: Arquivo WAV não encontrado para {slug}: {wav_path}", file=sys.stderr)
            continue

        num_dom_blocks = len(art.get('domBlocks', []))
        has_summary = bool(art.get('summarySpokenText') and os.path.exists(os.path.join('assets/audio/articles', slug, 'summary.wav')))
        extra_info = " + resumo" if has_summary else ""
        print(f"[{idx+1}/{len(selected_articles)}] Alinhando {slug} ({num_dom_blocks} blocos{extra_info})...")
        tl = align_article_words(model, art, wav_path)
        timelines[slug] = tl
        print(f"  ✓ Concluído: {tl['blockCount']} blocos, {tl['totalWords']} palavras, duração: {tl['durationSec']}s")
        if tl.get('summary'):
            s = tl['summary']
            print(f"    ✓ Resumo alinhado: {s['blockCount']} bloco(s), {s['totalWords']} palavras, duração: {s['durationSec']}s")

    # Serialização do arquivo JavaScript canônico com API rica de consulta e integridade
    js_content = f"""/**
 * assets/js/data/article-audio-timelines.js
 *
 * Timelines temporais reais medidas a partir dos arquivos full.wav e summary.wav certificados.
 * Mapeamento acústico de início e fim de cada bloco editorial (.article-title, .article-subtitle, h2, h3, p, li)
 * e alinhamento forçado no nível de palavras via Stable-Whisper.
 * Gerado deterministicamente por scripts/article-audio/extract-timelines.mjs.
 * NÃO MODIFICAR MANUALMENTE.
 */

(function (global) {{
    'use strict';

    const TIMELINES = {json.dumps(timelines, indent=4, ensure_ascii=False)};

    const ArticleAudioTimelines = {{
        get(slug, kind) {{
            if (!slug || typeof slug !== 'string') return null;
            const isSummary = kind === 'summary' || slug.endsWith(':summary') || slug.endsWith('-summary');
            const baseSlug = slug.replace(/:(summary|full)$/, '').replace(/-(summary|full)$/, '');
            const entry = TIMELINES[baseSlug] || TIMELINES[slug] || null;
            if (!entry) return null;
            if (isSummary) {{
                return entry.summary || null;
            }}
            return entry;
        }},
        getAll() {{
            return TIMELINES;
        }},
        has(slug) {{
            if (!slug || typeof slug !== 'string') return false;
            const baseSlug = slug.replace(/:(summary|full)$/, '').replace(/-(summary|full)$/, '');
            return Boolean(TIMELINES[baseSlug] || TIMELINES[slug]);
        }},
        verifyCompatibility(slug, audioWavSha256, kind) {{
            const tl = this.get(slug, kind);
            if (!tl) return {{ compatible: false, reason: 'TIMELINE_NOT_FOUND' }};
            if (!audioWavSha256) return {{ compatible: true, timeline: tl, warning: 'AUDIO_HASH_UNAVAILABLE' }};
            const cleanWavHash = String(audioWavSha256).trim().toLowerCase();
            const cleanTlHash = String(tl.audioHash).trim().toLowerCase();
            if (cleanTlHash !== cleanWavHash) {{
                return {{
                    compatible: false,
                    reason: 'HASH_MISMATCH',
                    expectedHash: cleanTlHash,
                    actualHash: cleanWavHash,
                    timeline: tl
                }};
            }}
            return {{ compatible: true, timeline: tl }};
        }}
    }};

    if (typeof module !== 'undefined' && module.exports) {{
        module.exports = {{ ArticleAudioTimelines, TIMELINES }};
    }}
    global.ArticleAudioTimelines = ArticleAudioTimelines;
}})(typeof window !== 'undefined' ? window : globalThis);
"""

    out_dir = os.path.dirname(os.path.abspath(args.output))
    if out_dir and not os.path.exists(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    with open(args.output, 'w', encoding='utf-8') as f:
        f.write(js_content)

    print(f"\nAlinhamento concluído com sucesso em:\n  {args.output}")

if __name__ == '__main__':
    main()

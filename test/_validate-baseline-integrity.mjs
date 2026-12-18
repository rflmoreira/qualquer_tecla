import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';

export function validateBaselineHomologated(rootDir = '.') {
    const timelinesPath = path.resolve(rootDir, 'assets/js/data/article-audio-timelines.js');
    const snapshotPath = path.resolve(rootDir, 'test/fixtures/baseline-timelines-homologated.json');

    if (!fs.existsSync(timelinesPath)) {
        throw new Error(`Arquivo de timelines ausente em: ${timelinesPath}`);
    }
    if (!fs.existsSync(snapshotPath)) {
        throw new Error(`Snapshot de referência ausente em: ${snapshotPath}`);
    }

    const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
    const liveCode = fs.readFileSync(timelinesPath, 'utf8');

    const sandbox = { window: {}, globalThis: {} };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(liveCode, sandbox);

    const liveTimelines = sandbox.ArticleAudioTimelines.getAll();
    const snapTimelines = snapshot.timelines;

    const liveSlugs = Object.keys(liveTimelines).sort();
    const snapSlugs = Object.keys(snapTimelines).sort();

    assert.deepEqual(liveSlugs, snapSlugs, 'Slugs dos artigos devem ser estritamente idênticos');

    let totalBlocksChecked = 0;
    let totalWordsChecked = 0;

    for (const slug of liveSlugs) {
        const live = liveTimelines[slug];
        const snap = snapTimelines[slug];

        assert.equal(live.slug, snap.slug);
        assert.equal(live.audioHash, snap.audioHash);
        assert.equal(live.sampleRate, snap.sampleRate);
        assert.equal(live.totalSamples, snap.totalSamples);
        assert.equal(live.durationSec, snap.durationSec);
        assert.equal(live.narrationOffsetSec, snap.narrationOffsetSec);
        assert.equal(live.alignmentMethod, snap.alignmentMethod);
        assert.equal(live.blockCount, snap.blockCount);
        assert.equal(live.totalWords, snap.totalWords);

        assert.equal(live.blocks.length, snap.blocks.length);

        for (let i = 0; i < live.blocks.length; i++) {
            const lb = live.blocks[i];
            const sb = snap.blocks[i];
            totalBlocksChecked++;

            assert.equal(lb.id, sb.id, `${slug} bloco ${i}: id divergente`);
            assert.equal(lb.index, sb.index, `${slug} bloco ${i}: index divergente`);
            assert.equal(lb.sectionId, sb.sectionId, `${slug} bloco ${i}: sectionId divergente`);
            assert.equal(lb.tag, sb.tag, `${slug} bloco ${i}: tag divergente`);
            assert.equal(lb.type, sb.type, `${slug} bloco ${i}: type divergente`);
            assert.equal(lb.text, sb.text, `${slug} bloco ${i}: text divergente`);
            assert.equal(lb.charCount, sb.charCount, `${slug} bloco ${i}: charCount divergente`);
            assert.equal(lb.wordCount, sb.wordCount, `${slug} bloco ${i}: wordCount divergente`);
            assert.equal(lb.speechStartSec, sb.speechStartSec, `${slug} bloco ${i}: speechStartSec divergente`);
            assert.equal(lb.speechEndSec, sb.speechEndSec, `${slug} bloco ${i}: speechEndSec divergente`);
            assert.equal(lb.speechDurSec, sb.speechDurSec, `${slug} bloco ${i}: speechDurSec divergente`);
            assert.equal(lb.displayStartSec, sb.displayStartSec, `${slug} bloco ${i}: displayStartSec divergente`);
            assert.equal(lb.displayEndSec, sb.displayEndSec, `${slug} bloco ${i}: displayEndSec divergente`);
            assert.equal(lb.displayDurSec, sb.displayDurSec, `${slug} bloco ${i}: displayDurSec divergente`);
            assert.equal(lb.rateChSec, sb.rateChSec, `${slug} bloco ${i}: rateChSec divergente`);
            assert.equal(lb.confidence, sb.confidence, `${slug} bloco ${i}: confidence divergente`);
            assert.equal(lb.startRatio, sb.startRatio, `${slug} bloco ${i}: startRatio divergente`);
            assert.equal(lb.endRatio, sb.endRatio, `${slug} bloco ${i}: endRatio divergente`);
            assert.equal(lb.alignmentMethod, sb.alignmentMethod, `${slug} bloco ${i}: alignmentMethod divergente`);

            assert.equal(lb.words.length, sb.words.length, `${slug} bloco ${i}: quantidade de palavras divergente`);

            for (let w = 0; w < lb.words.length; w++) {
                const lw = lb.words[w];
                const sw = sb.words[w];
                totalWordsChecked++;

                assert.equal(lw.id, sw.id, `${slug} bloco ${i} palavra ${w}: id divergente`);
                assert.equal(lw.word, sw.word, `${slug} bloco ${i} palavra ${w}: word divergente`);
                assert.equal(lw.startSec, sw.startSec, `${slug} bloco ${i} palavra ${w}: startSec divergente`);
                assert.equal(lw.endSec, sw.endSec, `${slug} bloco ${i} palavra ${w}: endSec divergente`);
                assert.equal(lw.score, sw.score, `${slug} bloco ${i} palavra ${w}: score divergente`);
            }
        }
    }

    return {
        articles: liveSlugs.length,
        blocks: totalBlocksChecked,
        words: totalWordsChecked,
        status: 'IDENTICAL_TO_HOMOLOGATED_BASELINE'
    };
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const res = validateBaselineHomologated();
    console.log(`✓ Validação profunda da baseline homologada concluída com sucesso:`);
    console.log(`  - ${res.articles} artigos verificados`);
    console.log(`  - ${res.blocks} blocos editoriais estritamente idênticos`);
    console.log(`  - ${res.words} palavras alinhadas estritamente idênticas`);
    console.log(`  - Status: ${res.status}`);
}

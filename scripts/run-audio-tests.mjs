#!/usr/bin/env node

/**
 * Executor padronizado e determinístico de testes do subsistema TTS e áudio.
 * Executa todas as suítes de teste de áudio em test/ sequencialmente.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const TEST_DIR = path.join(ROOT, 'test');

const testFiles = fs.readdirSync(TEST_DIR)
    .filter((f) => (f.startsWith('article-audio') || f.startsWith('resolve-article-audio')) && f.endsWith('.mjs'))
    .sort();

console.log(`\n========================================`);
console.log(`Executando ${testFiles.length} suítes de testes de áudio`);
console.log(`========================================\n`);

let passed = 0;
let failed = 0;
const startTotal = Date.now();

for (const file of testFiles) {
    const fullPath = path.join(TEST_DIR, file);
    const start = Date.now();
    try {
        console.log(`▶  [TEST] ${file}`);
        execFileSync(process.execPath, [fullPath], {
            stdio: 'inherit',
            cwd: ROOT,
            env: { ...process.env }
        });
        const elapsed = ((Date.now() - start) / 1000).toFixed(2);
        console.log(`✔  PASS: ${file} (${elapsed}s)\n`);
        passed++;
    } catch (err) {
        console.error(`✖  FAIL: ${file}\n`);
        failed++;
        process.exit(1);
    }
}

const totalElapsed = ((Date.now() - startTotal) / 1000).toFixed(2);
console.log(`========================================`);
console.log(`Resultado dos Testes de Áudio:`);
console.log(`Suítes Aprovadas: ${passed}`);
console.log(`Suítes com Falha: ${failed}`);
console.log(`Tempo Total: ${totalElapsed}s`);
console.log(`========================================\n`);

if (failed > 0) {
    process.exit(1);
}

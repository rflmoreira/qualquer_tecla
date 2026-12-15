#!/usr/bin/env node

/**
 * Verifica sintaxe de todos os arquivos JS/MJS/CJS legítimos do projeto.
 * Descoberta determinística: varre assets/js, scripts, netlify, test, config e raiz.
 * Exclui: node_modules, .git, .tmp, vendor, .cache e snapshots corrompidos.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const IGNORED_DIRS = new Set([
    'node_modules',
    '.git',
    '.tmp',
    'vendor',
    '.cache',
    'scratch',
    '.netlify'
]);

function walk(dir, fileList = []) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walk(full, fileList);
        } else if (entry.isFile()) {
            if (/\.(?:m?js|cjs)$/.test(entry.name)) {
                if (
                    !entry.name.includes('.corrompido') &&
                    !entry.name.includes('recovered-from-cursor')
                ) {
                    fileList.push(path.relative(ROOT, full));
                }
            }
        }
    }
    return fileList;
}

const targetDirs = ['assets/js', 'scripts', 'netlify', 'test', 'config'];
const files = [];

for (const td of targetDirs) {
    const p = path.join(ROOT, td);
    if (fs.existsSync(p)) {
        walk(p, files);
    }
}

// Arquivos raiz
for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:m?js|cjs)$/.test(entry.name) && !entry.name.startsWith('.')) {
        files.push(entry.name);
    }
}

files.sort();

let failed = 0;

for (const file of files) {
    try {
        execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
        console.log(`✓  ${file}`);
    } catch (err) {
        console.error(`✗  ${file}`);
        console.error(err.stderr?.toString() || err.message);
        failed++;
    }
}

if (failed > 0) {
    console.error(`\n${failed} arquivo(s) com erro de sintaxe.`);
    process.exit(1);
} else {
    console.log(`\n✓ Todos os ${files.length} arquivos verificados com sucesso.`);
}

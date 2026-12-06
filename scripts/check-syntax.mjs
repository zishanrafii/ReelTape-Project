import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const roots = ['src', 'server', 'tests', 'scripts'];
const extensions = new Set(['.js', '.mjs', '.cjs']);
const files = [];

async function walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(fullPath);
    else if (entry.isFile() && extensions.has(path.extname(entry.name))) files.push(fullPath);
  }
}

for (const root of roots) await walk(root);
files.sort();
let failures = 0;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failures += 1;
    process.stderr.write(`\n[syntax error] ${file}\n${result.stderr || result.stdout}`);
  }
}

console.log(`Syntax check: ${files.length - failures}/${files.length} files passed.`);
if (failures) process.exitCode = 1;

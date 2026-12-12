import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const loader = readFileSync(resolve(root, 'mod-loader.js'), 'utf8');
const checks = [
  ['uses IndexedDB to save installed mods', /indexedDB\.open\(DB_NAME, DB_VERSION\)/],
  ['loads ZIP archives through JSZip', /JSZip\.loadAsync\(buffer, \{ checkCRC32: true \}\)/],
  ['requires a mod.ini file', /mod\.ini/],
  ['requires a Data folder for asset mods', /data\//i],
  ['rejects unsafe archive paths', /function safeArchivePath\([\s\S]*?parts\.every\([\s\S]*?part !== "\.\."[\s\S]*?part !== "\."/],
  ['records native LogicFile and DLLFile as unsupported', /logicFile: ini\.logicfile[\s\S]*?dllFile: ini\.dllfile/],
  ['hooks asset injection into Emscripten preRun', /Module\.preRun\.push\(function \(\)/],
  ['writes enabled mod assets into the virtual filesystem', /fs\.writeFile\(destination, file\.bytes\)/],
  ['does not execute uploaded WebAssembly modules in this first version', !/WebAssembly\.instantiate\(/.test(loader)]
];

for (const [label, check] of checks) {
  if (check instanceof RegExp) assert.match(loader, check, `mod-loader.js: missing ${label}`);
  else assert.equal(check, true, `mod-loader.js: unexpected execution support detected`);
  console.log(`PASS loader wiring: ${label}`);
}

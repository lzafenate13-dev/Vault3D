const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const builtins = new Set([...builtinModules, ...builtinModules.map(m => 'node:' + m), 'electron']);

/** Módulos CJS carregados no processo principal/preload a partir de um entrypoint. */
function collectLocalRequires(entry) {
  const seen = new Set();
  const bare = new Set();
  const queue = [path.resolve(ROOT, entry)];
  while (queue.length) {
    const file = queue.shift();
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file);
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const spec = m[1];
      if (spec.startsWith('.') || path.isAbsolute(spec)) {
        const resolved = path.resolve(path.dirname(file), spec);
        const candidates = [resolved, resolved + '.js', path.join(resolved, 'index.js')];
        const found = candidates.find(c => fs.existsSync(c) && fs.statSync(c).isFile());
        if (found && found.endsWith('.js')) queue.push(found);
      } else {
        bare.add(spec);
      }
    }
  }
  return { local: [...seen], bare: [...bare] };
}

test('dependências exigidas pelo processo principal sobrevivem ao empacotamento (app.asar)', () => {
  const { local, bare } = collectLocalRequires('main.js');
  const preload = collectLocalRequires('preload.js');
  const allBare = [...new Set([...bare, ...preload.bare])];
  assert.ok(local.some(f => f.endsWith('makerworld-scad.js')), 'o grafo deve incluir makerworld-scad.js');
  assert.ok(allBare.includes('jszip'), 'o grafo deve incluir jszip');

  const runtimeDeps = Object.keys(pkg.dependencies || {});
  for (const spec of allBare) {
    const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
    if (builtins.has(spec) || builtins.has(name) || runtimeDeps.includes(name)) continue;
    assert.fail(`"${spec}" é exigido em ${local.join(', ')} mas não está em dependencies (electron-builder remove devDependencies do asar)`);
  }
  assert.ok(runtimeDeps.includes('jszip'), 'jszip precisa estar em dependencies, não apenas em devDependencies');
});

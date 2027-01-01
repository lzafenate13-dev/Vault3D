import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { findOpenSCAD, getOpenSCADVersion, runOpenSCAD, abortRender, buildRenderArgs, cleanLog } = require('../openscad-runner.js');
const JSZip = require('jszip');

// Estes testes compilam de verdade: pulam quando o OpenSCAD não está instalado (ex.: CI, máquina nova)
const SKIP_WITHOUT_OPENSCAD = findOpenSCAD() ? false : 'OpenSCAD não instalado nesta máquina';

test('comando de renderização usa só opções que qualquer OpenSCAD aceita', () => {
  const out = path.join('saida', 'output.stl');
  const args = buildRenderArgs(out, ['-D', 'w=40']);
  assert.deepEqual(args, ['-o', out, '-D', 'w=40', 'render.scad']);
  // --enable=all derruba as builds estáveis oficiais (a opção não existe lá: o OpenSCAD
  // imprime a ajuda e encerra com código 1). Nenhuma opção experimental pode voltar aqui.
  assert.ok(!args.some(a => a.startsWith('--')), 'args não podem depender de opções experimentais');
});

test('log de falha mostra a opção rejeitada pelo OpenSCAD', () => {
  const log = "unrecognised option '--enable=all'\n\nUsage: openscad [options] file.scad\n" +
    "  -q [ --quiet ]               quiet mode (don't print anything *except* \n" +
    "                               errors)\n  --hardwarnings               Stop on the first warning\n";
  const limpo = cleanLog(log);
  assert.match(limpo, /unrecognised option '--enable=all'/);
});

test('localiza o OpenSCAD instalado e lê a versão', { skip: SKIP_WITHOUT_OPENSCAD }, async () => {
  const found = findOpenSCAD();
  assert.ok(found && found.exe, 'OpenSCAD deve estar instalado nesta máquina para este teste');
  assert.equal(fs.statSync(found.exe).isFile(), true);
  const version = await getOpenSCADVersion(found.exe);
  assert.match(version, /OpenSCAD version/i);
  assert.equal(findOpenSCAD('C:\\caminho\\inexistente\\openscad.exe').exe, found.exe);
});

test('compila .scad com overrides e gera STL e 3MF válidos', { timeout: 60000, skip: SKIP_WITHOUT_OPENSCAD }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-runner-test-'));
  try {
    const scadPath = path.join(dir, 'modelo.scad');
    fs.writeFileSync(scadPath, 'w = 20;\nd = 10;\nh = 5;\ncube([w, d, h]);\n', 'utf8');
    const overrides = 'w = 40;\nd = 12;\n';

    const stlPath = path.join(dir, 'out.stl');
    const stl = await runOpenSCAD({ scadPath, overridesText: overrides, outputPath: stlPath, format: 'stl', timeoutMs: 30000 });
    assert.equal(stl.ok, true, stl.error || '');
    const text = fs.readFileSync(stlPath, 'utf8');
    const verts = [...text.matchAll(/vertex\s+([-\d.e+]+)\s+([-\d.e+]+)\s+([-\d.e+]+)/g)]
      .map(m => [Number(m[1]), Number(m[2]), Number(m[3])]);
    assert.ok(verts.length >= 36);
    const size = [0, 1, 2].map(k => Math.max(...verts.map(v => v[k])) - Math.min(...verts.map(v => v[k])));
    assert.deepEqual(size.map(Math.round), [40, 12, 5]);

    const mfPath = path.join(dir, 'out.3mf');
    const mf = await runOpenSCAD({ scadPath, overridesText: 'w = 25;\n', outputPath: mfPath, format: '3mf', timeoutMs: 30000 });
    assert.equal(mf.ok, true, mf.error || '');
    const zip = await JSZip.loadAsync(fs.readFileSync(mfPath));
    assert.ok(zip.file('3D/3dmodel.model'));
    const xml = await zip.file('3D/3dmodel.model').async('string');
    assert.match(xml, /unit="millimeter"/);
    assert.match(xml, /<mesh>/);

    // Overrides malformados são ignorados com segurança
    const ignored = await runOpenSCAD({ scadPath, overridesText: 'w = ;\n', outputPath: path.join(dir, 'ignored.stl'), format: 'stl', timeoutMs: 30000 });
    assert.equal(ignored.ok, true, ignored.error || '');

    const broken = path.join(dir, 'quebrado.scad');
    fs.writeFileSync(broken, 'cube([10, 5);\n', 'utf8');
    const bad = await runOpenSCAD({ scadPath: broken, overridesText: '', outputPath: path.join(dir, 'bad.stl'), format: 'stl', timeoutMs: 30000 });
    assert.equal(bad.ok, false);
    assert.match(String(bad.error), /syntax|parser|ERROR/i);
  } finally {
    abortRender('nao-existe');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

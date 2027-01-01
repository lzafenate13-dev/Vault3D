import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { findOpenSCAD } = require('../openscad-runner.js');

test('prefere o executável de console (openscad.com) ao lado do gráfico (openscad.exe)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-detect-'));
  try {
    const exe = path.join(dir, 'openscad.exe');
    const com = path.join(dir, 'openscad.com');
    fs.writeFileSync(exe, 'gui');
    // Só o gráfico existe: é ele
    assert.equal(findOpenSCAD(exe).exe, exe);
    assert.equal(findOpenSCAD(exe).isConsole, false);
    // Com o de console ao lado: ele passa a ser usado (é quem devolve a saída do comando)
    fs.writeFileSync(com, 'console');
    const found = findOpenSCAD(exe);
    assert.equal(found.exe, com);
    assert.equal(found.isConsole, true);
    // Caminho inexistente nunca é devolvido: sem outro OpenSCAD na máquina não acha
    // nada; com um instalado (ex.: C:\Program Files\OpenSCAD), cai para a instalação real.
    const fallback = findOpenSCAD(path.join(dir, 'nada.exe'));
    if (fallback) {
      assert.ok(fs.existsSync(fallback.exe), 'deve cair para uma instalação que existe');
      assert.notEqual(path.resolve(fallback.exe), path.resolve(path.join(dir, 'nada.exe')));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

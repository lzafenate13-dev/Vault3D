const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const g = require('../file-guards');

const abs = (...p) => path.resolve(path.sep, ...p);
const library = abs('Usuarios', 'Eu', 'Modelos');
const dentro = (...p) => path.join(library, ...p);

test('isPathInside: só caminhos realmente dentro da pasta', () => {
  assert.equal(g.isPathInside(library, dentro('caixa.stl')), true);
  assert.equal(g.isPathInside(library, dentro('mini', 'dragao.stl')), true);
  // A própria pasta só conta quando pedido
  assert.equal(g.isPathInside(library, library), false);
  assert.equal(g.isPathInside(library, library, true), true);
  // Vizinhos com nome parecido e "subir uma pasta" não entram
  assert.equal(g.isPathInside(library, library + '2' + path.sep + 'caixa.stl'), false);
  assert.equal(g.isPathInside(library, path.join(path.dirname(library), 'Modelos', '..', 'Modelos', 'x.stl')), true);
  assert.equal(g.isPathInside(dentro('mini'), path.join(dentro('mini'), '..', 'fora.stl')), false);
  // Caminho relativo ou inválido nunca entra
  assert.equal(g.isPathInside(library, 'caixa.stl'), false);
  assert.equal(g.isPathInside(library, ''), false);
  assert.equal(g.isPathInside('', dentro('caixa.stl')), false);
  assert.equal(g.isPathInside(null, dentro('caixa.stl')), false);
});

test('isPathInsideAny: basta uma das pastas conter o caminho', () => {
  const outra = abs('DiscoExterno', 'Impressoes');
  assert.equal(g.isPathInsideAny([library, outra], path.join(outra, 'peca.3mf')), true);
  assert.equal(g.isPathInsideAny([library, outra], abs('Windows', 'system32', 'x.stl')), false);
  assert.equal(g.isPathInsideAny([], dentro('caixa.stl')), false);
  assert.equal(g.isPathInsideAny(null, dentro('caixa.stl')), false);
});

test('isSamePath: mesmo caminho com barras e maiúsculas diferentes no Windows', () => {
  assert.equal(g.isSamePath(library, library), true);
  assert.equal(g.isSamePath(library, path.join(library, 'sub', '..', '.')), true);
  assert.equal(g.isSamePath(library, dentro('caixa.stl')), false);
  assert.equal(g.isSamePath('', ''), false);
});

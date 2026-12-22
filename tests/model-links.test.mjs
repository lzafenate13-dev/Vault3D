import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear()
};

const { isValidModelLink, getModelLink, setModelLink, applyModelLinks, renameFolderModelLinks,
  retargetModelLink, removeModelLinksForModels } = await import('../custom-links.js');

const model = (folderName, path, extra = {}) => ({
  folderName,
  path,
  name: path.split('/').pop(),
  ...extra
});

test('Link funciona igual para 3MF, STL e SVG e não mistura arquivos de pastas diferentes', () => {
  store.clear();
  const mw = model('Modelos', 'peca.3mf');
  const stl = model('Modelos', 'peca.stl');
  const svg = model('Modelos', 'peca.svg');
  const outraPasta = model('Outra', 'peca.3mf');

  assert.equal(setModelLink(mw, 'https://makerworld.com/models/123'), true);
  assert.equal(setModelLink(stl, 'https://www.printables.com/model/456'), true);
  assert.equal(setModelLink(svg, 'https://www.makeronline.com/en/model/abc/1.html'), true);

  assert.equal(getModelLink(mw), 'https://makerworld.com/models/123');
  assert.equal(getModelLink(stl), 'https://www.printables.com/model/456');
  assert.equal(getModelLink(svg), 'https://www.makeronline.com/en/model/abc/1.html');
  assert.equal(getModelLink(outraPasta), null);
});

test('Apenas endereços http(s) são aceitos', () => {
  store.clear();
  const m = model('Modelos', 'peca.3mf');
  assert.equal(isValidModelLink('https://makerworld.com/models/1?a=1&b=2'), true);
  assert.equal(isValidModelLink('http://example.com/model'), true);
  assert.equal(isValidModelLink('javascript:alert(1)'), false);
  assert.equal(isValidModelLink('file:///C:/modelo.3mf'), false);
  assert.equal(isValidModelLink('makerworld.com/models/1'), false);
  assert.equal(setModelLink(m, 'javascript:alert(1)'), false);
  assert.equal(getModelLink(m), null);
});

test('Link sobrevive à atualização da lista (tamanho/data/cache diferentes)', () => {
  store.clear();
  const antes = model('Modelos', 'sub/peca.3mf', { size: 1000, lastModified: 111 });
  setModelLink(antes, 'https://makerworld.com/models/999');
  const depois = model('Modelos', 'sub/peca.3mf', { size: 2500, lastModified: 999 });
  applyModelLinks([depois]);
  assert.equal(depois.customLink, 'https://makerworld.com/models/999');
  assert.equal(getModelLink(depois), 'https://makerworld.com/models/999');
});

test('Limpar o campo remove o link salvo', () => {
  store.clear();
  const m = model('Modelos', 'peca.3mf');
  setModelLink(m, 'https://makerworld.com/models/1');
  assert.equal(setModelLink(m, ''), true);
  assert.equal(getModelLink(m), null);
});

test('Renomear pasta, arquivo e remover arquivos mantém o padrão dos favoritos', () => {
  store.clear();
  const m = model('Brinquedos', 'sub/peca.3mf');
  const outro = model('Outra', 'peca.3mf');
  setModelLink(m, 'https://makerworld.com/models/42');
  setModelLink(outro, 'https://makerworld.com/models/77');

  assert.equal(renameFolderModelLinks('Brinquedos', 'Jogos'), true);
  const movidoPasta = model('Jogos', 'sub/peca.3mf');
  assert.equal(getModelLink(movidoPasta), 'https://makerworld.com/models/42');
  assert.equal(getModelLink(outro), 'https://makerworld.com/models/77');

  const renomeado = model('Jogos', 'sub/peca-nova.3mf');
  retargetModelLink(movidoPasta, renomeado);
  assert.equal(getModelLink(movidoPasta), null);
  assert.equal(getModelLink(renomeado), 'https://makerworld.com/models/42');
  assert.equal(renomeado.customLink, 'https://makerworld.com/models/42');

  removeModelLinksForModels([renomeado], [outro]);
  assert.equal(getModelLink(renomeado), null);
  assert.equal(getModelLink(outro), 'https://makerworld.com/models/77');
});

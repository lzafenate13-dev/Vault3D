import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const guards = createRequire(import.meta.url)('../file-guards.js');

test('Nomes de categoria aceitam letras, números, espaços e acentos', () => {
  for (const name of ['Peças para venda', '2026', 'Caixas/Organizadores'.split('/')[0], 'Ação']) {
    assert.equal(guards.isValidCategoryName(name), true, name);
  }
  assert.equal(guards.isValidCategoryRelativePath('Pai/Filha/Neto'), true);
});

test('Nomes de categoria rejeitam caminhos, caracteres proibidos e nomes reservados', () => {
  for (const name of ['', '   ', '.', '..', '.oculta', 'fim.', 'fim ', 'a/b', 'a\\b', 'con', 'NUL', 'a:b', 'a*b', 'a?b']) {
    assert.equal(guards.isValidCategoryName(name), false, name);
  }
  for (const rel of ['', '../sai', 'Pai/../sai', 'Pai//Filha', '/absoluta', 'Pai/..']) {
    assert.equal(guards.isValidCategoryRelativePath(rel), false, rel);
  }
});

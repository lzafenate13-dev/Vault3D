import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractDownloadUrl } from '../makerworld-api.js';

test('extrai url do topo do JSON retornado por /instance/{id}/f3mf', () => {
  const url = 'https://makerworld.bblmw.com/makerworld/model/USf4b0e523dd54a2/1123010422/instance/abc.3mf?at=1&exp=2&key=3';
  assert.equal(extractDownloadUrl({ name: 'singlecolor.3mf', url, highCompression: '' }), url);
});

test('não confunde resposta de metadados com url vazia como link válido', () => {
  assert.equal(extractDownloadUrl({ message: 'success', filename: 'singlecolor.3mf', url: '' }), '');
});

test('aceita wrapper data e lista files', () => {
  assert.equal(extractDownloadUrl({ data: { url: 'https://cdn.example/a.3mf' } }), 'https://cdn.example/a.3mf');
  assert.equal(extractDownloadUrl({ data: { files: [{ url: '  ' }, { downloadUrl: 'https://cdn.example/b.3mf' }] } }), 'https://cdn.example/b.3mf');
});

test('retorna vazio para respostas inesperadas', () => {
  assert.equal(extractDownloadUrl(null), '');
  assert.equal(extractDownloadUrl({}), '');
  assert.equal(extractDownloadUrl({ code: 1, error: 'Please log in to download models.' }), '');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { flattenModelFiles, findScadFiles, buildScadEndpoints, looksLikeScad } = require('../makerworld-scad.js');

test('achata pastas e encontra arquivos .scad aninhados', () => {
  const design = {
    designExtension: {
      model_files: [
        { modelName: 'Pasta', isDir: true, children: [
          { modelName: 'peca.stl', modelType: 'stl' },
          { modelName: 'Kit-Escolar.scad', modelType: 'scad', unikey: 'abc-123', scadStatus: 2, protected: false }
        ] },
        { modelName: 'outro.scad', modelType: 'scad', unikey: 'def-456', protected: true }
      ]
    }
  };
  assert.equal(flattenModelFiles(design.designExtension.model_files).length, 4);
  const scads = findScadFiles(design);
  assert.equal(scads.length, 2);
  assert.equal(scads[0].name, 'Kit-Escolar.scad');
  assert.equal(scads[0].unikey, 'abc-123');
  assert.equal(scads[1].protected, true);
  assert.deepEqual(findScadFiles(null), []);
});

test('monta endpoints de download espelhando o customizer, com região', () => {
  const endpoints = buildScadEndpoints('3899969', { name: 'Kit.scad', unikey: 'u1', dirName: 'src' });
  // 5 variações de query × 2 hosts (global e China)
  assert.equal(endpoints.length, 10);
  // Espelho da tela Personalizar do site: unikey + modelName juntos, type=download
  assert.match(endpoints[0], /\/design\/3899969\/model\?modelFileName=Kit\.scad&modelType=scad&key=u1&modelName=Kit\.scad&dirName=src&type=download$/);
  // Variante preview (o customizador carrega o código por aqui), depois da variante antiga por unikey
  assert.match(endpoints[4], /key=u1&modelName=Kit\.scad&dirName=src&type=preview$/);
  // Pacote all.zip por último, um por host
  assert.match(endpoints[8], /modelType=all&type=download$/);
  assert.match(endpoints[9], /modelType=all&type=download$/);
  const cn = buildScadEndpoints('1', { name: 'a.scad', unikey: '' }, 'china');
  assert.equal(cn.length, 4);
  assert.ok(cn[0].startsWith('https://api.bambulab.cn/'));
  assert.match(cn[0], /modelFileName=a\.scad&modelType=scad&type=download/);
});

test('reconhece texto .scad e rejeita zip/HTML', () => {
  assert.equal(looksLikeScad(Buffer.from('largura = 80;\ncube([largura, 10, 5]);\n')), true);
  assert.equal(looksLikeScad(Buffer.from('module caixa(l) { cube([l, 1, 1]); }')), true);
  assert.equal(looksLikeScad(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0])), false);
  assert.equal(looksLikeScad(Buffer.from('<!DOCTYPE html><html>Just a moment...</html>')), false);
  assert.equal(looksLikeScad(null), false);
});

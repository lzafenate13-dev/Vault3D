import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { flattenModelFiles, findScadFiles, buildScadEndpoints, looksLikeScad, downloadMakerworldScad } = require('../makerworld-scad.js');

/** Simula a API do MakerWorld: cada chamada consome a próxima resposta da lista. */
function withMockedFetch(responses, run) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const next = responses[Math.min(calls.length - 1, responses.length - 1)];
    return typeof next === 'function' ? next() : next;
  };
  return run(calls).finally(() => { globalThis.fetch = realFetch; });
}

const SCAD_TEXT_RESPONSE = {
  ok: true, status: 200,
  headers: { get: () => 'text/plain' },
  arrayBuffer: async () => new TextEncoder().encode('largura = 80;\nmodule caixa() { cube([largura, 1, 1]); }\n').buffer
};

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

test('download do .scad usa o id numérico do design, nunca o modelId alfanumérico', async () => {
  // Caso real: makerworld.com/pt/models/3473703-... tem modelId "USd81f3bd7975b62".
  // Com o alfanumérico a API responde HTTP 400 (strconv.ParseInt) em todas as tentativas.
  const file = { name: 'parametric-name-keychain.scad', unikey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069' };
  await withMockedFetch([SCAD_TEXT_RESPONSE], async (calls) => {
    const res = await downloadMakerworldScad({ modelId: 'USd81f3bd7975b62', designId: '3473703', file, token: 't', region: '' });
    assert.equal(res.fileName, 'parametric-name-keychain.scad');
    assert.match(res.scadText, /module caixa/);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/design\/3473703\/model\?/);
    assert.doesNotMatch(calls[0], /USd81f3bd7975b62/);
  });

  // Sem id numérico: erro claro e nenhuma chamada à API
  await withMockedFetch([SCAD_TEXT_RESPONSE], async (calls) => {
    await assert.rejects(
      () => downloadMakerworldScad({ modelId: 'USd81f3bd7975b62', file, token: 't', region: '' }),
      /id numérico do design/
    );
    assert.equal(calls.length, 0);
  });

  // Id numérico passado como modelId também é aceito
  await withMockedFetch([SCAD_TEXT_RESPONSE], async (calls) => {
    await downloadMakerworldScad({ modelId: '3473703', file, token: 't', region: '' });
    assert.match(calls[0], /\/design\/3473703\/model\?/);
  });
});

test('só culpa o token quando TODAS as tentativas voltam 401/403', async () => {
  const file = { name: 'x.scad', unikey: 'k' };
  // Todas 401: é a conta/token
  await withMockedFetch([{ ok: false, status: 401 }], async () => {
    await assert.rejects(
      () => downloadMakerworldScad({ designId: '1', file, token: 't', region: '' }),
      (err) => err.auth === true && /Token MakerWorld\/Bambu inválido/.test(err.message)
    );
  });
  // Um 403 isolado no meio de outras falhas: não é a conta
  await withMockedFetch([
    { ok: false, status: 403 },
    { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) },
    { ok: false, status: 404 }
  ], async () => {
    await assert.rejects(
      () => downloadMakerworldScad({ designId: '1', file, token: 't', region: '' }),
      (err) => err.auth === false
        && /Não foi possível baixar o \.scad/.test(err.message)
        && /HTTP 403/.test(err.message)
        && /resposta sem link de download/.test(err.message)
    );
  });
});

test('reconhece texto .scad e rejeita zip/HTML', () => {
  assert.equal(looksLikeScad(Buffer.from('largura = 80;\ncube([largura, 10, 5]);\n')), true);
  assert.equal(looksLikeScad(Buffer.from('module caixa(l) { cube([l, 1, 1]); }')), true);
  assert.equal(looksLikeScad(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0])), false);
  assert.equal(looksLikeScad(Buffer.from('<!DOCTYPE html><html>Just a moment...</html>')), false);
  assert.equal(looksLikeScad(null), false);
});

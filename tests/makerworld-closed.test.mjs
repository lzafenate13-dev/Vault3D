import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  closedSourceMarker, parseClosedSourceMarker, stripClosedSourceMarker,
  parseMakerworldScad, renderMakerworldScad, downloadMakerworldScad
} = require('../makerworld-scad.js');

/** Simula a API por rotas: cada chamada bate nas regras em ordem e devolve a resposta. */
function withMockedFetch(routes, run) {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', body: init.body || null });
    for (const r of routes) {
      if (r.match(String(url), init)) return r.respond();
    }
    return { ok: false, status: 404, headers: { get: () => '' }, text: async () => 'not found', json: async () => ({}) };
  };
  return run(calls).finally(() => { globalThis.fetch = realFetch; });
}

const jsonResponse = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status,
  headers: { get: () => 'application/json' },
  json: async () => data,
  text: async () => JSON.stringify(data)
});

test('marcador de código fechado: grava, lê e remove', () => {
  const marker = closedSourceMarker('3473703', '6091d32a-2dff-4b97-b5fa-c67ed13d7069');
  assert.match(marker, /^\/\* vault3d-makerworld-closed-source designId=3473703 unikey=6091d32a-2dff-4b97-b5fa-c67ed13d7069 \*\/\n$/);
  const marked = marker + 'names_text = "Ana";\n';
  assert.deepEqual(parseClosedSourceMarker(marked), { designId: '3473703', unikey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069' });
  // arquivo comum não tem marcador
  assert.equal(parseClosedSourceMarker('names_text = "Ana";\n'), null);
  // a remoção devolve o código original (o servidor não deve receber o marcador)
  assert.equal(stripClosedSourceMarker(marked), 'names_text = "Ana";\n');
});

test('parseMakerworldScad: POST na API com designId e uniqueKey, base64 no retorno', async () => {
  const paramsText = 'names_text = "Ana";\n// [10:90]\n';
  await withMockedFetch([
    { match: (u) => u.includes('/v1/creation-executor-service/scad/parse'), respond: () => jsonResponse({ scadCode: Buffer.from(paramsText, 'utf8').toString('base64') }) }
  ], async (calls) => {
    const res = await parseMakerworldScad({ designId: '3473703', unikey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069', token: 'tk', region: '' });
    assert.equal(res.scadText, paramsText);
    assert.equal(calls.length, 1);
    // POST direto na API pública (o gateway do site exige CSRF assinado)
    assert.equal(calls[0].method, 'POST');
    assert.match(calls[0].url, /^https:\/\/api\.bambulab\.com\/v1\/creation-executor-service\/scad\/parse$/);
    assert.deepEqual(JSON.parse(calls[0].body), { designId: 3473703, uniqueKey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069' });
  });

  // Região China: a API da China vem primeiro
  await withMockedFetch([
    { match: (u) => u.includes('api.bambulab.cn'), respond: () => jsonResponse({ scadCode: Buffer.from('altura = 10;\nlargura = 20;\n', 'utf8').toString('base64') }) }
  ], async (calls) => {
    await parseMakerworldScad({ designId: '1', unikey: 'u', token: 'tk', region: 'china' });
    assert.match(calls[0].url, /^https:\/\/api\.bambulab\.cn\//);
  });

  // Sem token: erro de autenticação sem chamar a rede
  await withMockedFetch([], async (calls) => {
    await assert.rejects(
      () => parseMakerworldScad({ designId: '1', unikey: 'u', token: '', region: '' }),
      (err) => err.auth === true
    );
    assert.equal(calls.length, 0);
  });
});

test('renderMakerworldScad: corpo do POST, polling e download do STL', async () => {
  const stlBytes = new TextEncoder().encode('solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n');
  await withMockedFetch([
    // o POST inicial responde só com o id; o resultado vem no polling
    { match: (u, init) => init.method === 'POST' && u.includes('/v1/creation-executor-service/scad/modelv2'), respond: () => jsonResponse({ id: 'JOB1', status: '' }) },
    { match: (u) => u.includes('/v1/creation-executor-service/scad/modelv2?id=JOB1'), respond: () => jsonResponse({ status: 'success', stlUrl: 'https://s3.example.com/render.stl' }) },
    { match: (u) => u.includes('s3.example.com'), respond: () => ({ ok: true, status: 200, headers: { get: () => '' }, arrayBuffer: async () => stlBytes.buffer }) }
  ], async (calls) => {
    const res = await renderMakerworldScad({
      designId: '3473703', unikey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069', token: 'tk', region: '',
      scadText: 'names_text = "Ana";\n', overridesText: 'text_size = 12;\n'
    });
    assert.equal(Buffer.from(res.buffer).toString('utf8').startsWith('solid x'), true);

    const post = calls.find(c => c.method === 'POST');
    assert.ok(post, 'fez o POST de render');
    const body = JSON.parse(post.body);
    assert.equal(body.designId, 3473703);
    assert.equal(body.isClosedSource, true);
    assert.equal(body.type, 'stl');
    assert.equal(body.uniqueKey, '6091d32a-2dff-4b97-b5fa-c67ed13d7069');
    // o código vai em base64; os overrides viram linhas -D junto da configuração do servidor
    assert.equal(Buffer.from(body.code, 'base64').toString('utf8'), 'names_text = "Ana";\n');
    const params = Buffer.from(body.params, 'base64').toString('utf8');
    assert.match(params, /^--backend=manifold/);
    assert.match(params, /-Dtext_size=12/);
  });

  // falha relatada pelo servidor vira erro com a mensagem
  await withMockedFetch([
    { match: (u, init) => init.method === 'POST', respond: () => jsonResponse({ id: 'JOB2', status: '' }) },
    { match: (u) => u.includes('id=JOB2'), respond: () => jsonResponse({ status: 'failed', errMsg: 'syntax error' }) }
  ], async () => {
    await assert.rejects(
      () => renderMakerworldScad({ designId: '1', unikey: 'u', token: 'tk', region: '', scadText: 'a=1;', overridesText: '' }),
      /syntax error/
    );
  });
});

test('download do .scad cai no bloco de parâmetros quando o design é de código fechado', async () => {
  const paramsText = 'names_text = "Ana";\ntext_size = 9;\n';
  const file = { name: 'parametric-name-keychain.scad', unikey: '6091d32a-2dff-4b97-b5fa-c67ed13d7069', dirName: '' };
  await withMockedFetch([
    // todas as rotas /model falham (é o que acontece nos modelos protegidos reais)
    { match: (u) => u.includes('/design-service/design/3473703/model'), respond: () => jsonResponse({ name: '', url: '', highCompression: '' }) },
    { match: (u) => u.includes('/v1/creation-executor-service/scad/parse'), respond: () => jsonResponse({ scadCode: Buffer.from(paramsText, 'utf8').toString('base64') }) }
  ], async (calls) => {
    const res = await downloadMakerworldScad({ designId: '3473703', file, token: 'tk', region: '' });
    assert.equal(res.closedSource, true);
    assert.equal(res.fileName, 'parametric-name-keychain.scad');
    // o arquivo salvo começa com o marcador e traz os parâmetros
    assert.match(res.scadText, /^\/\* vault3d-makerworld-closed-source designId=3473703 unikey=6091d32a-2dff-4b97-b5fa-c67ed13d7069 \*\/\n/);
    assert.match(res.scadText, /names_text = "Ana";/);
    // o POST de parâmetros aconteceu depois das tentativas de arquivo
    const parseCall = calls.find(c => c.url.includes('/scad/parse'));
    assert.ok(parseCall, 'chamou o /scad/parse');
    assert.ok(calls.indexOf(parseCall) > 0, 'o /scad/parse é o plano B');
  });
});

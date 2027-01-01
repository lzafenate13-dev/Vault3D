// Teste de fumaça: .scad de código fechado do MakerWorld sem marcador (baixado do site)
// cai na renderização remota quando o OpenSCAD local devolve "Current top level object is empty".
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchVault3D } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window } = vault;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-closed-scad-'));
const localScad = path.join(tmpDir, 'parametric-test.scad');
fs.writeFileSync(localScad, 'largura = 20; // [10:50]\n', 'utf8');

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  return vault.close();
});

const ORIGIN_URL = 'https://makerworld.com/pt/models/3473703-modelo-teste#profileId-1';
const STL_TEXT = 'solid cube\n' +
  'facet normal 0 0 1\n outer loop\n  vertex 0 0 0\n  vertex 20 0 0\n  vertex 0 20 0\n endloop\nendfacet\n' +
  'facet normal 0 0 1\n outer loop\n  vertex 0 0 20\n  vertex 0 20 20\n  vertex 20 0 20\n endloop\nendfacet\n' +
  'endsolid cube\n';

test('Personalizar .scad de código fechado: fallback remoto após "top level object is empty"', { timeout: 60000 }, async () => {
  await vault.waitForLibrary();
  const { SAMPLE_FOLDER } = await import('./vault3d-app.mjs');
  await vault.connectFolder(SAMPLE_FOLDER);
  await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', 'token-teste-vault3d'));

  await vault.app.evaluate((electron, { stlText }) => {
    const originalFetch = globalThis.fetch;
    globalThis.__vault3dMockFetchOff = false;
    globalThis.fetch = (input, init = {}) => {
      const target = String(input && input.url ? input.url : input);
      if (!globalThis.__vault3dMockFetchOff && target === 'https://api.bambulab.com/v1/design-service/design/3473703') {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ data: { modelId: 'USabc123', title: 'Modelo Teste', designExtension: { model_files: [
            { modelName: 'parametric-test.scad', modelType: 'scad', unikey: 'u-1', protected: false }
          ] } } })
        });
      }
      if (!globalThis.__vault3dMockFetchOff && target === 'https://api.bambulab.com/v1/creation-executor-service/scad/modelv2' && init.method === 'POST') {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ id: 'JOB1', status: 'success', stlUrl: 'https://s3.example.com/render.stl' }) });
      }
      if (!globalThis.__vault3dMockFetchOff && target === 'https://s3.example.com/render.stl') {
        const bytes = Uint8Array.from(Buffer.from(stlText, 'utf8'));
        return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => bytes.buffer });
      }
      return originalFetch(input, init);
    };
  }, { stlText: STL_TEXT });

  try {
    const session = await window.evaluate((p) => window.electronAPI.openscadImportLocal({ scadPath: p }), localScad);
    assert.equal(session.ok, true);

    // Sem o link de origem, o OpenSCAD local devolve exatamente o erro relatado
    const localOnly = await window.evaluate((p) => window.electronAPI.openscadRender({
      scadPath: p.scadPath, overridesText: '', format: 'stl', renderId: 'closed-local-only'
    }), session);
    assert.equal(localOnly.ok, false);
    assert.match(localOnly.error, /não contém geometria[\s\S]*Current top level object is empty/);

    // Com o link do MakerWorld e a conta conectada, a prévia é gerada no servidor deles
    await window.evaluate(({ s, sourceUrl }) => window.openScadCustomizerSession({
      scadPath: s.scadPath, fileName: 'parametric-test.scad', sourceUrl
    }), { s: session, sourceUrl: ORIGIN_URL });
    await window.locator('#scadCustomizerModal').waitFor({ state: 'visible' });
    try {
      await window.locator('#scadPreviewOverlay').waitFor({ state: 'hidden', timeout: 10000 });
    } catch (err) {
      console.log('LOG', await window.locator('#scadPreviewLog').textContent());
      console.log('OVERLAY', await window.locator('#scadPreviewOverlay').textContent());
      throw err;
    }
    assert.match(await window.locator('#scadPreviewMeta').textContent(), /20 × 20 × 20/);
    assert.deepEqual(vault.consoleErrors, []);
  } finally {
    await vault.app.evaluate(() => { globalThis.__vault3dMockFetchOff = true; });
    await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', ''));
  }
});

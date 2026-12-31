// Teste de fumaça: personalizar parâmetros de um .scad com o OpenSCAD local,
// visualizar a prévia 3D e salvar o 3MF na pasta conectada da biblioteca.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchVault3D, SAMPLE_FOLDER } from './vault3d-app.mjs';

const SCAD_PATH = fileURLToPath(new URL('./fixtures/scad-fixture/kit_personalizavel.scad', import.meta.url));
const SAVED_NAME = 'kit_personalizado_teste.3mf';
const SAVED_PATH = path.join(SAMPLE_FOLDER, SAVED_NAME);

const vault = await launchVault3D();
const { window, consoleErrors } = vault;
after(() => {
  try { fs.rmSync(SAVED_PATH, { force: true }); } catch (_) {}
  return vault.close();
});

test('Customizador .scad: detecta OpenSCAD, gera prévia e salva 3MF na biblioteca', { timeout: 90000 }, async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await window.locator('#modelsGrid .model-card').first().waitFor({ state: 'visible' });

  const detected = await window.evaluate(() => window.electronAPI.openscadDetect());
  assert.equal(detected.found, true, 'OpenSCAD precisa estar instalado para este teste');

  const session = await window.evaluate((p) => window.electronAPI.openscadImportLocal({ scadPath: p }), SCAD_PATH);
  assert.equal(session.ok, true, session.error || '');
  assert.match(session.fileName, /\.scad$/i);

  // O botão "Abrir arquivo .scad local" está no modal Importar URL
  await window.locator('#btnImportUrl').click();
  await window.locator('#scadEntryBox').waitFor({ state: 'visible' });
  assert.equal(await window.locator('#btnOpenLocalScad').isVisible(), true);

  await window.evaluate((s) => window.openScadCustomizerSession(s), session);
  await window.locator('#scadCustomizerModal').waitFor({ state: 'visible' });
  await window.locator('#scadEnvBar.ok').waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await window.locator('#scadParamsList .scad-param-row').count(), 4);
  await window.locator('#scadPreviewOverlay').waitFor({ state: 'hidden', timeout: 40000 });

  // Altera o parâmetro "largura" (slider 30..120) e espera a nova prévia:
  // com base reforçada a caixa passa a medir 94 × 44 × 27 mm.
  const larguraRow = window.locator('#scadParamsList .scad-param-row', { has: window.locator('code', { hasText: /^largura$/ }) });
  await larguraRow.locator('input[type="number"]').fill('90');
  await larguraRow.locator('input[type="number"]').dispatchEvent('change');
  await window.waitForFunction(() => (document.getElementById('scadPreviewMeta')?.textContent || '').includes('94 × 44 × 27'), { timeout: 40000 });

  await window.locator('#scadSaveName').fill(SAVED_NAME);
  await window.locator('#btnSaveScadModel').click();
  await window.locator('#scadCustomizerModal').waitFor({ state: 'hidden', timeout: 60000 });

  assert.equal(fs.existsSync(SAVED_PATH), true, 'O 3MF personalizado deve ser salvo na pasta conectada');
  const zip = await import('jszip').then(m => m.default || m);
  const loaded = await zip.loadAsync(fs.readFileSync(SAVED_PATH));
  assert.ok(loaded.file('3D/3dmodel.model'), 'O arquivo salvo deve ser um 3MF válido');
  assert.equal(consoleErrors.length, 0, 'Erros no console: ' + consoleErrors.join(' | '));
});

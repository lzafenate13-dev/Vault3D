// Teste de fumaça: botão "Importar URL", configuração do token e confirmação do SQLite.
// Regressão coberta: o modal existia no HTML, mas o botão que o abre não estava na página.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchVault3D, SAMPLE_FOLDER } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window, userDataDir } = vault;
after(() => vault.close());

test('Botão Importar URL aparece e abre o modal com campo de token', { timeout: 30000 }, async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await window.locator('#modelsGrid .model-card').first().waitFor({ state: 'visible' });

  const btn = window.locator('#btnImportUrl');
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  await btn.click();
  await window.locator('#importUrlModal').waitFor({ state: 'visible', timeout: 5000 });
  assert.ok(await window.locator('#makerworldTokenInput').isVisible());
  assert.match(await window.locator('#importUrlHint').textContent(), /Configurações/);
  assert.match(await window.locator('#importUrlModal .edit-card-hint').last().textContent(), /O token é salvo localmente no SQLite.*Necessário/s);
  assert.doesNotMatch(await window.locator('#importUrlModal').textContent(), /\uFFFD/);
  await window.locator('#btnCloseImportUrlModal').click();
});

test('Configurações exibem status do SQLite e salvam o token MakerWorld', { timeout: 30000 }, async () => {
  await window.locator('#navSettings').click({ timeout: 5000 });
  const status = window.locator('#dbStatusBox');
  await status.getByText('SQLite ativo', { exact: false }).waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await status.textContent(), /schema v1/i);
  assert.match(await status.textContent(), /vault3d\.db/i);

  const dbFile = path.join(userDataDir, 'vault3d.db');
  assert.ok(fs.existsSync(dbFile), 'arquivo vault3d.db deve existir no userData');
  const header = fs.readFileSync(dbFile).subarray(0, 16).toString('ascii');
  assert.equal(header, 'SQLite format 3\0');

  await window.locator('#settingsMakerworldToken').fill('token-teste-vault3d');
  await window.locator('#btnSaveMakerworldToken').click();
  await window.locator('.toast-text', { hasText: 'Token MakerWorld salvo no SQLite.' }).waitFor({ state: 'visible', timeout: 5000 });

  const saved = await window.evaluate(() => window.electronAPI.dbGetSettings());
  assert.equal(saved.makerworld_token, 'token-teste-vault3d');
});

test('Nenhum erro no console ao abrir importação e configurações', { timeout: 10000 }, () => {
  assert.deepEqual(vault.consoleErrors, []);
});

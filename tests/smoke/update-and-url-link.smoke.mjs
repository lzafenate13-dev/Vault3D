// Teste de fumaça: link da URL de origem salvo no SQLite/localStorage ao importar +
// botão "Verificar Atualização" com status visual no aplicativo (sem reiniciar).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchVault3D, SAMPLE_FOLDER } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window } = vault;
after(() => vault.close());

const ORIGIN_URL = 'https://www.printables.com/model/12345-modelo-teste-vault3d';
const IMPORTED_NAME = 'modelo-url-vault3d.stl';

function cleanupImportedFixtures() {
  for (const file of fs.readdirSync(SAMPLE_FOLDER)) {
    if (/^modelo-url-vault3d(-\d+)?\.stl$/i.test(file)) fs.rmSync(path.join(SAMPLE_FOLDER, file), { force: true });
  }
}

test('Importação por URL grava o link de origem no SQLite e no localStorage', { timeout: 30000 }, async () => {
  cleanupImportedFixtures();
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await window.locator('#modelsGrid .model-card').first().waitFor({ state: 'visible' });

  const stl = Buffer.from('solid vault3d\nendsolid vault3d\n', 'utf8');
  await vault.app.evaluate((electron, { name, stlBytes }) => {
    const originalFetch = globalThis.fetch;
    const url = 'https://cdn.test.local/' + name;
    globalThis.fetch = (input, init) => {
      const target = String(input && input.url ? input.url : input);
      if (target === 'https://www.printables.com/') {
        return Promise.resolve({ ok: true, text: async () => '<html data-client-uid="test-uid"></html>' });
      }
      if (target === 'https://api.printables.com/graphql/') {
        const body = JSON.parse(String(init?.body || '{}'));
        const isDownload = String(body.query || '').includes('getDownloadLink');
        return Promise.resolve({
          ok: true,
          json: async () => isDownload
            ? { data: { getDownloadLink: { ok: true, output: { link: url } } } }
            : { data: { model: { stls: [{ id: '99', name, filePreviewPath: '' }] } } }
        });
      }
      if (target === url) {
        const bytes = Uint8Array.from(stlBytes);
        return Promise.resolve({ ok: true, arrayBuffer: async () => bytes.buffer });
      }
      return originalFetch(input, init);
    };
  }, { name: IMPORTED_NAME, stlBytes: Array.from(stl) });

  await window.locator('#btnImportUrl').click();
  await window.locator('#importUrlModal').waitFor({ state: 'visible' });
  await window.locator('#importUrlInput').fill(ORIGIN_URL);
  await window.locator('#btnFetchImportOptions').click();
  await window.locator('#importFilesList .import-file-row').first().waitFor({ state: 'visible' });
  await window.locator('#btnConfirmImportUrl').click();
  await window.locator('#importUrlStatus.ok', { hasText: 'Importado com sucesso' }).waitFor({ state: 'visible', timeout: 15000 });

  // SQLite: linha do modelo com custom_link = URL de origem
  const meta = await window.evaluate(() => window.electronAPI.dbGetModelMeta());
  const row = meta.find(m => m.name === IMPORTED_NAME);
  assert.ok(row, 'modelo importado deve estar no SQLite');
  assert.equal(row.customLink, ORIGIN_URL);

  // localStorage: mesmo link salvo pela edição de dados do modelo (após refreshLibrary)
  await window.waitForFunction((url) => Object.values(
    JSON.parse(localStorage.getItem('antigravity_3d_model_links') || '{}')
  ).includes(url), ORIGIN_URL, { timeout: 10000 });
  const links = await window.evaluate(() => JSON.parse(localStorage.getItem('antigravity_3d_model_links') || '{}'));
  assert.equal(Object.values(links).includes(ORIGIN_URL), true, 'link deve estar no localStorage');

  const importedPath = path.join(SAMPLE_FOLDER, IMPORTED_NAME);
  assert.ok(fs.existsSync(importedPath), 'arquivo deve existir na pasta de destino');
  assert.equal(fs.readFileSync(importedPath, 'utf8'), stl.toString('utf8'));
  cleanupImportedFixtures();
});

test('Botão Verificar Atualização aparece na sidebar e nas configurações e mostra o status', { timeout: 30000 }, async () => {
  await window.locator('#btnCheckUpdatesSidebar').waitFor({ state: 'visible' });
  assert.match(await window.locator('#btnCheckUpdatesSidebar').textContent(), /Verificar Atualiza/);

  await window.locator('#navSettings').click();
  await window.locator('#settingsUpdates').waitFor({ state: 'visible' });
  assert.match(await window.locator('#updateStatusBox').textContent(), /Versão instalada:/);
  assert.match(await window.locator('#btnCheckUpdates').textContent(), /Verificar Atualiza/);
  assert.doesNotMatch(await window.locator('#settingsUpdates').textContent(), /\uFFFD/);

  // Modo desenvolvimento: o IPC devolve devMode (não é erro de rede)
  await window.locator('#btnCheckUpdates').click();
  await window.locator('#updateStatusBox.update-status-info', { hasText: 'desenvolvimento local' }).waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await window.locator('#btnCheckUpdates').isEnabled(), true);
});

test('Verificação manual exibe "já está na versão mais recente" e eventos de download habilitam reinstalar', { timeout: 30000 }, async () => {
  const version = await window.evaluate(() => window.electronAPI.getAppVersion());
  await vault.app.evaluate(({ ipcMain }, v) => {
    ipcMain.removeHandler('check-for-updates');
    ipcMain.handle('check-for-updates', () => ({ success: true, available: false, currentVersion: v, availableVersion: v, message: 'Sem atualização' }));
  }, version);

  await window.locator('#btnCheckUpdates').click();
  await window.locator('#updateStatusBox.update-status-ok', { hasText: 'versão mais recente' }).waitFor({ state: 'visible', timeout: 10000 });

  await vault.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.webContents.send('update-status', { status: 'available', version: '9.9.9' });
    win.webContents.send('update-status', { status: 'downloading', percent: 42 });
  });
  await window.locator('#desktopUpdateBanner').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await window.locator('#desktopUpdateText').textContent(), /42%/);
  assert.match(await window.locator('#updateStatusBox').textContent(), /42%/);

  await vault.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('update-status', { status: 'downloaded', version: '9.9.9' });
  });
  await window.locator('#btnRestartUpdateSettings').waitFor({ state: 'visible', timeout: 5000 });
  assert.match(await window.locator('#desktopUpdateText').textContent(), /9\.9\.9/);

  await vault.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('update-status', { status: 'not-available', version: '9.9.9' });
  });
  await window.locator('#desktopUpdateBanner').waitFor({ state: 'hidden', timeout: 5000 });
  assert.equal(await window.locator('#btnRestartUpdateSettings').isVisible(), false);
});

test('Nenhum erro no console', { timeout: 10000 }, () => {
  assert.deepEqual(vault.consoleErrors, []);
});

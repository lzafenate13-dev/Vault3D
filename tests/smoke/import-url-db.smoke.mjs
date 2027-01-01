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
  assert.match(await window.locator('#importUrlHint').textContent(), /Entrar com conta Bambu Lab/);
  assert.match(await window.locator('#importUrlHint').textContent(), /Buscar arquivos não exige token/);
  assert.doesNotMatch(await window.locator('#importUrlModal').textContent(), /\uFFFD/);

  const destOptions = await window.locator('#importDestFolder option').allTextContents();
  assert.deepEqual(destOptions, [path.basename(SAMPLE_FOLDER)]);
  assert.doesNotMatch(destOptions.join(' '), /caminho não encontrado/i);
  const optTitle = await window.locator('#importDestFolder option').first().getAttribute('title');
  assert.ok(optTitle && optTitle.toLowerCase().includes(SAMPLE_FOLDER.toLowerCase().replace(/\\/g, '/').split('/').pop()));

  const dbFolders = await window.evaluate(() => window.electronAPI.dbListFolders());
  assert.equal(dbFolders.length, 1);
  assert.equal(dbFolders[0].diskPath, SAMPLE_FOLDER);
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
  // O token não sai do processo principal: a janela só sabe que existe um salvo
  assert.equal(saved.makerworld_token, undefined);
  assert.equal(saved.makerworld_token_set, true);

  await window.locator('#btnTestMakerworldToken').click();
  await window.locator('#settingsTokenHint.db-token-error').waitFor({ state: 'visible', timeout: 15000 });
  assert.match(await window.locator('#settingsTokenHint').textContent(), /Token recusado pela Bambu Lab/);
});

test('Download do MakerWorld sem token falha com instrução do login e, com token inválido, inclui diagnóstico por endpoint', { timeout: 30000 }, async () => {
  const folders = await window.evaluate(() => window.electronAPI.dbListFolders());
  assert.equal(folders.length, 1, 'pasta conectada deve estar no SQLite');
  const payload = {
    url: 'https://makerworld.com/pt/models/3554799-flexi-black-panther#profileId-4067386',
    folderId: folders[0].id,
    diskPath: folders[0].diskPath,
    files: [{ source: 'makerworld', id: '1123010422', instanceId: '4067386', parentId: 'USf4b0e523dd54a2', name: 'teste.3mf', typeName: '3mf' }]
  };
  await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', 'token-invalido-vault3d'));
  const invalid = await window.evaluate(p => window.electronAPI.importModelFromUrl(p), payload);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.imported.length, 0);
  assert.match(invalid.errors[0].message, /Token MakerWorld\/Bambu Cloud inválido ou expirado/);
  assert.match(invalid.errors[0].message, /\[.*HTTP 40[13]/, 'erro deve incluir diagnóstico dos endpoints tentados');

  await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', ''));
  const res = await window.evaluate(p => window.electronAPI.importModelFromUrl(p), payload);
  assert.equal(res.ok, false);
  assert.equal(res.imported.length, 0);
  assert.match(res.errors[0].message, /Entrar com conta Bambu Lab/);
});

test('Download de 3MF do MakerWorld conclui a importação sem erro e grava a URL de origem', { timeout: 30000 }, async () => {
  const folders = await window.evaluate(() => window.electronAPI.dbListFolders());
  const originUrl = 'https://makerworld.com/pt/models/3554799-flexi-black-panther#profileId-4067386';
  const name = 'modelo-url-3mf-vault3d.3mf';
  const signedUrl = 'https://cdn.test.local/' + name;
  const payload = {
    url: originUrl,
    folderId: folders[0].id,
    diskPath: folders[0].diskPath,
    files: [{ source: 'makerworld', id: '1123010422', instanceId: '4067386', parentId: 'USf4b0e523dd54a2', name, typeName: '3mf' }]
  };
  const bytes = Array.from(fs.readFileSync(path.join(SAMPLE_FOLDER, 'caixa_organizadora_fatiada.3mf')));
  await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', 'token-teste-vault3d'));
  await vault.app.evaluate((electron, { signed, data }) => {
    const originalFetch = globalThis.fetch;
    globalThis.__vault3dMockFetchOff = false;
    globalThis.fetch = (input, init) => {
      const target = String(input && input.url ? input.url : input);
      if (!globalThis.__vault3dMockFetchOff && target.includes('/v1/iot-service/api/user/profile/')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ url: signed }) });
      }
      if (!globalThis.__vault3dMockFetchOff && target === signed) {
        const buf = Uint8Array.from(data);
        return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => buf.buffer });
      }
      return originalFetch(input, init);
    };
  }, { signed: signedUrl, data: bytes });

  const dest = path.join(SAMPLE_FOLDER, name);
  try {
    const res = await window.evaluate(p => window.electronAPI.importModelFromUrl(p), payload);
    assert.equal(res.ok, true, 'importação não deve acusar erro após baixar o 3MF: ' + JSON.stringify(res.errors));
    assert.equal(res.errors.length, 0);
    assert.equal(res.imported.length, 1);
    assert.equal(res.imported[0].name, name);
    assert.equal(res.imported[0].fileName, name);
    assert.equal(res.imported[0].customLink, originUrl, 'o link salvo deve ser da página de origem, não do CDN');
    assert.ok(fs.existsSync(dest), 'o 3MF baixado deve existir na pasta de destino');
    assert.equal(fs.readFileSync(dest).length, bytes.length);

    const meta = await window.evaluate(() => window.electronAPI.dbGetModelMeta());
    const row = meta.find(m => m.name === name);
    assert.ok(row, 'modelo importado deve estar no SQLite');
    assert.equal(row.customLink, originUrl);
    const history = await window.evaluate(() => window.electronAPI.dbListImportHistory(5));
    const entry = history.find(h => h.model_name === name);
    assert.ok(entry && entry.status === 'ok', 'histórico deve registrar sucesso');
    assert.equal(entry.url, originUrl);
  } finally {
    await vault.app.evaluate(() => { globalThis.__vault3dMockFetchOff = true; });
    await window.evaluate(() => window.electronAPI.dbSetSetting('makerworld_token', ''));
    fs.rmSync(dest, { force: true });
  }
});

test('Login embutido na conta Bambu Lab apresenta erro sem gravar token inválido', { timeout: 30000 }, async () => {
  await window.locator('#bambuLoginBox').waitFor({ state: 'visible', timeout: 5000 });
  assert.equal(await window.locator('#bambuLoginCodeRow').isVisible(), false);
  await window.locator('#btnBambuLoginStart').click();
  assert.match(await window.locator('#bambuLoginHint').textContent(), /Informe o e-mail/);

  await window.locator('#bambuLoginEmail').fill('nao-existe-vault3d@example.invalid');
  await window.locator('#bambuLoginPassword').fill('senha-invalida-vault3d');
  await window.locator('#btnBambuLoginStart').click();
  await window.locator('#bambuLoginHint.db-token-error').waitFor({ state: 'visible', timeout: 15000 });
  assert.match(await window.locator('#bambuLoginHint').textContent(), /Bambu Lab recusou o login|Incorrect account or password/i);
  const settings = await window.evaluate(() => window.electronAPI.dbGetSettings());
  assert.equal(settings.makerworld_token_set, false);
});

test('Nenhum erro no console ao abrir importação e configurações', { timeout: 10000 }, () => {
  assert.deepEqual(vault.consoleErrors, []);
});

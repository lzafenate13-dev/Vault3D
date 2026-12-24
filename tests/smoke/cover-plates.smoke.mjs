import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchVault3D, SAMPLE_FOLDER } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window, consoleErrors } = vault;
after(() => vault.close());

const card = () => window.locator('#modelsGrid .model-card').filter({
  has: window.locator('.card-title[data-fullname="caixa_organizadora_fatiada.3mf"]')
});

test('Fotos das mesas aparecem na edição e podem ser escolhidas como capa', async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await card().locator('.card-title').waitFor({ state: 'visible' });
  await card().locator('.btn-card-rename').click();
  await window.locator('#editCardModal').waitFor({ state: 'visible' });
  const plate1 = window.locator('#editCardCoverGrid .edit-cover-option[data-source-id="plate:1"]');
  const plate2 = window.locator('#editCardCoverGrid .edit-cover-option[data-source-id="plate:2"]');
  await plate2.waitFor({ state: 'visible' });
  assert.equal(await plate1.count(), 1);
  assert.equal(await plate2.count(), 1);
  const plate2Src = await plate2.locator('img').getAttribute('src');
  await plate2.click();
  await window.locator('#btnConfirmEditCard').click();
  await window.locator('#editCardModal').waitFor({ state: 'hidden' });
  await window.waitForTimeout(300);
  assert.equal(await card().locator('.card-thumbnail').getAttribute('src'), plate2Src);

  // Persistência após recarregar a janela
  await window.reload();
  await vault.waitForLibrary();
  await card().locator('.card-thumbnail').waitFor({ state: 'visible' });
  assert.equal(await card().locator('.card-thumbnail').getAttribute('src'), plate2Src);
  await card().locator('.btn-card-rename').click();
  await window.locator('#editCardCoverGrid .edit-cover-option[data-source-id="plate:2"]').waitFor({ state: 'visible' });
  assert.equal(await window.locator('#editCardCoverGrid .edit-cover-option[data-source-id="plate:2"]').getAttribute('aria-selected'), 'true');
  assert.deepEqual(consoleErrors, []);
});

// Teste de fumaça: o filtro de origem do "Em Alta" (Todos, MakerWorld, MakerOnline)
// aparece só nessa seção e desaparece ao voltar para qualquer outro menu.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchVault3D } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window, consoleErrors } = vault;
after(() => vault.close());

const sourceGroup = window.locator('#trendingSourceGroup');

test('Filtro de origem aparece no Em Alta e some ao trocar de seção', async () => {
  await vault.waitForLibrary();

  await window.locator('#navTrending').click();
  await sourceGroup.waitFor({ state: 'visible' });
  assert.equal(await sourceGroup.isVisible(), true);

  for (const section of ['all', 'favorites', 'settings', 'filaments', 'calculator']) {
    await window.locator(`.sidebar-nav-item[data-section="${section}"]`).first().click();
    assert.equal(await sourceGroup.isVisible(), false, `filtro de origem ainda visível em ${section}`);
  }

  await window.locator('#navTrending').click();
  await sourceGroup.waitFor({ state: 'visible' });
  await window.locator('#navAllModels').click();
  assert.equal(await sourceGroup.isVisible(), false);
  assert.deepEqual(consoleErrors, []);
});

// Teste de fumaça: o item "Backups" da barra lateral precisa abrir a seção de backups.
// Bug relatado: o botão existia no HTML, mas não recebia o listener de clique.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { launchVault3D } from './vault3d-app.mjs';

const SAMPLE_FOLDER = fileURLToPath(new URL('./fixtures/pasta-exemplo', import.meta.url));

const vault = await launchVault3D();
const { window } = vault;
after(() => vault.close());

test('Conecta uma pasta com modelos de exemplo', async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await window.locator('#modelsGrid .model-card').first().waitFor({ state: 'visible' });
  assert.ok(await window.locator('#modelsGrid .model-card').count() > 0);
});

test('Clicar no menu Backups ativa a seção e mostra o estado vazio', async () => {
  await window.locator('#navBackups').click({ timeout: 5000 });

  assert.match(await window.locator('#navBackups').getAttribute('class'), /\bactive\b/);
  assert.equal(await window.locator('#shellTitle').textContent(), 'Backups');
  assert.match(await window.locator('#shellSubtitle').textContent(), /vault3d-backups/i);
  assert.equal(await window.locator('#sidebarBackupsCountBadge').textContent(), '0');
  await window.locator('#modelsGrid').getByText('Nenhum backup encontrado ainda.', { exact: false }).waitFor({ state: 'visible' });
});

test('Dá para sair de Backups e voltar para Todos os Modelos', async () => {
  await window.locator('#navAllModels').click({ timeout: 5000 });
  assert.match(await window.locator('#navAllModels').getAttribute('class'), /\bactive\b/);
  assert.equal(await window.locator('#shellTitle').textContent(), 'Todos os modelos');
  await window.locator('#modelsGrid .model-card').first().waitFor({ state: 'visible' });
});

test('Nenhum erro no console ao navegar', () => {
  assert.deepEqual(vault.consoleErrors, []);
});

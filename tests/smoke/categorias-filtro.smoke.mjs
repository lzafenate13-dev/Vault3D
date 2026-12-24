// Teste de fumaça: filtro de formato e categorias (pastas/subpastas) sobrevivem ao reabrir o app.
// Também cobre criar, renomear e remover categorias vazias direto pela barra lateral.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchVault3D, SAMPLE_FOLDER, SAMPLE_MODELS } from './vault3d-app.mjs';

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-categorias-'));
const libraryDir = path.join(base, 'Minha Biblioteca');
fs.cpSync(SAMPLE_FOLDER, libraryDir, { recursive: true });

const vault = await launchVault3D();
const { window, consoleErrors } = vault;
after(async () => {
  await vault.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const categoryItem = name => window.locator('#sidebarFoldersList .sidebar-folder-item.is-subfolder').filter({
  has: window.locator('.sidebar-folder-name', { hasText: name })
});
const formatBtn = filter => window.locator(`#formatFilterGroup [data-filter="${filter}"]`);
const cards = () => window.locator('#modelsGrid .model-card');

async function reopen() {
  await window.reload();
  await window.waitForLoadState('load');
  await vault.waitForLibrary();
}

async function createCategory(name) {
  await window.locator('#btnNewCategory').click();
  await window.locator('#categoryModal').waitFor({ state: 'visible' });
  await window.locator('#categoryNameInput').fill(name);
  await window.locator('#btnConfirmCategory').click();
  await window.locator('#categoryModal').waitFor({ state: 'hidden' });
  await categoryItem(name).waitFor({ state: 'visible' });
}

async function renameCategory(from, to) {
  await categoryItem(from).locator('.btn-category-action.is-rename').click();
  await window.locator('#categoryModal').waitFor({ state: 'visible' });
  assert.equal(await window.locator('#categoryNameInput').inputValue(), from);
  await window.locator('#categoryNameInput').fill(to);
  await window.locator('#btnConfirmCategory').click();
  await window.locator('#categoryModal').waitFor({ state: 'hidden' });
  await categoryItem(to).waitFor({ state: 'visible' });
}

test('Conecta a pasta e o filtro de formato persiste ao reabrir', async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(libraryDir);
  await window.waitForFunction(n => document.getElementById('sidebarAllCountBadge')?.textContent.trim() === n, String(SAMPLE_MODELS.length));

  await formatBtn('3mf').click();
  assert.match(await formatBtn('3mf').getAttribute('class'), /\bactive\b/);
  await cards().first().waitFor({ state: 'visible' });
  assert.equal(await cards().count(), 1);

  await reopen();
  assert.match(await formatBtn('3mf').getAttribute('class'), /\bactive\b/);
  assert.equal(await cards().count(), 1);
  await formatBtn('all').click();
});

test('Cria categoria vazia, seleciona e mantém após reabrir', async () => {
  await createCategory('Peças para venda');
  assert.equal(fs.existsSync(path.join(libraryDir, 'Peças para venda')), true);
  assert.match(await categoryItem('Peças para venda').getAttribute('class'), /\bactive\b/);
  assert.match(await window.locator('#shellTitle').textContent(), /Peças para venda/);

  await reopen();
  await categoryItem('Peças para venda').waitFor({ state: 'visible' });
  assert.match(await categoryItem('Peças para venda').getAttribute('class'), /\bactive\b/);
  assert.match(await window.locator('#shellTitle').textContent(), /Peças para venda/);
});

test('Renomeia categoria com modelo dentro e preserva caminho e filtros', async () => {
  await renameCategory('Peças para venda', 'Venda');
  assert.equal(fs.existsSync(path.join(libraryDir, 'Venda')), true);

  // Coloca um modelo na categoria pelo Explorer e atualiza a Biblioteca (F5)
  fs.renameSync(path.join(libraryDir, 'cubo_calibracao_20mm.stl'), path.join(libraryDir, 'Venda', 'cubo_calibracao_20mm.stl'));
  await window.keyboard.press('F5');
  await window.waitForFunction(() => document.querySelector('#sidebarFoldersList .sidebar-folder-item.is-subfolder.active .sidebar-folder-count')?.textContent.trim() === '(1)');

  await renameCategory('Venda', 'Vendidos');
  assert.equal(fs.existsSync(path.join(libraryDir, 'Vendidos', 'cubo_calibracao_20mm.stl')), true);
  await formatBtn('stl').click();
  assert.equal(await cards().count(), 1);

  await reopen();
  assert.match(await formatBtn('stl').getAttribute('class'), /\bactive\b/);
  assert.match(await categoryItem('Vendidos').getAttribute('class'), /\bactive\b/);
  assert.equal(await cards().count(), 1);
  assert.match(await cards().first().locator('.card-title').getAttribute('data-fullname'), /cubo_calibracao_20mm\.stl/);
});

test('Filtro de formato e categoria combinados persistem, e categoria vazia pode ser removida', async () => {
  await formatBtn('3mf').click();
  assert.match(await window.getByText(/Nenhum modelo encontrado na pasta/).textContent(), /Vendidos/);
  await reopen();
  assert.match(await formatBtn('3mf').getAttribute('class'), /\bactive\b/);
  assert.match(await categoryItem('Vendidos').getAttribute('class'), /\bactive\b/);

  await formatBtn('all').click();
  await createCategory('Rascunhos');
  await categoryItem('Rascunhos').locator('.btn-category-action.is-remove').click();
  await categoryItem('Rascunhos').waitFor({ state: 'detached' });
  assert.equal(fs.existsSync(path.join(libraryDir, 'Rascunhos')), false);

  await window.locator('#btnShowAllFolders').click();
  await reopen();
  assert.doesNotMatch(await categoryItem('Vendidos').getAttribute('class'), /\bactive\b/);
  assert.match(await window.locator('#shellTitle').textContent(), /Todos os modelos/);
  assert.deepEqual(consoleErrors, []);
});

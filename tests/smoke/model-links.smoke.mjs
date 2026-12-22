// Teste de fumaça: link personalizado do arquivo no modal "Editar", aplicável a 3MF, STL e SVG,
// preservado após "Atualizar lista" e aberto direto (sem busca) na tela de detalhes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchVault3D, SAMPLE_FOLDER } from './vault3d-app.mjs';

const vault = await launchVault3D();
const { window } = vault;
after(() => vault.close());

const TEST_LINK = 'https://makerworld.com/models/12345?profileId=7';
const cardOf = name => window.locator('#modelsGrid .model-card').filter({
  has: window.locator(`.card-title[data-fullname=${JSON.stringify(name)}]`)
});
const openViewer = window.locator('#viewerModal.active');

async function setLinkViaCard(name, url) {
  await cardOf(name).locator('.btn-card-rename').click();
  await window.locator('#editCardModal').waitFor({ state: 'visible' });
  await window.locator('#editCardLinkInput').fill(url);
  await window.locator('#btnConfirmEditCard').click();
  await window.locator('#editCardModal').waitFor({ state: 'hidden' });
}

async function openDetails(name) {
  await cardOf(name).locator('.card-title').click();
  await openViewer.waitFor({ state: 'visible' });
}

async function closeDetails() {
  await window.locator('#modalCloseBtn').click();
  await openViewer.waitFor({ state: 'hidden' });
}

test('Conecta a pasta de exemplo', async () => {
  await vault.waitForLibrary();
  await vault.connectFolder(SAMPLE_FOLDER);
  await cardOf('caixa_organizadora_fatiada.3mf').waitFor({ state: 'visible' });
});

for (const name of ['caixa_organizadora_fatiada.3mf', 'cubo_calibracao_20mm.stl', 'placa_porta_oficina.svg']) {
  test(`${name}: salva link, abre direto no detalhe e mantém após atualizar a lista`, async () => {
    await setLinkViaCard(name, TEST_LINK);

    await openDetails(name);
    const link = window.locator('#modalSourceLink');
    assert.equal(await link.getAttribute('href'), TEST_LINK);
    assert.match(await link.textContent(), /Abrir link do arquivo/);
    await closeDetails();

    await window.locator('#btnRefreshFolders').click();
    await window.locator('#btnRefreshFolders:not(.is-refreshing)').waitFor();
    await cardOf(name).waitFor({ state: 'visible' });

    await openDetails(name);
    assert.equal(await window.locator('#modalSourceLink').getAttribute('href'), TEST_LINK);
    assert.match(await window.locator('#modalSourceLink').textContent(), /Abrir link do arquivo/);
    await closeDetails();
  });
}

test('Limpar o link no modal restaura a origem automática', async () => {
  const name = 'caixa_organizadora_fatiada.3mf';
  await openDetails(name);
  await window.locator('#btnModalEdit').click();
  await window.locator('#editCardModal').waitFor({ state: 'visible' });
  assert.equal(await window.locator('#editCardLinkInput').inputValue(), TEST_LINK);
  await window.locator('#editCardLinkInput').fill('');
  await window.locator('#btnConfirmEditCard').click();
  await window.locator('#editCardModal').waitFor({ state: 'hidden' });

  await openDetails(name);
  assert.equal(await window.locator('#modalSourceRow').isVisible(), false);
  assert.equal(await window.locator('#modalSourceLink').getAttribute('href'), null);
  await closeDetails();
});

test('Sem erros de console', () => {
  assert.deepEqual(vault.consoleErrors, []);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// O retorno de um ipcMain.handle atravessa o structured clone: só dados simples são aceitos.
// O electron-updater devolve um UpdateCheckResult com um CancellationToken (que guarda uma
// Promise); devolvê-lo pelo IPC faz o invoke rejeitar com "An object could not be clone" —
// "An object could not be cloned." — enquanto a atualização continua baixando em segundo
// plano. Era o que acontecia ao clicar em Verificar Atualização.
const mainSrc = fs.readFileSync(new URL('../main.js', import.meta.url), 'utf8');
const appSrc = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('check-for-updates devolve apenas dados clonáveis pelo IPC', () => {
  const handler = mainSrc.match(/ipcMain\.handle\('check-for-updates'[\s\S]*?\n\}\);/);
  assert.ok(handler, 'handler check-for-updates presente no main.js');
  // Nenhuma propriedade solta "result" (o objeto bruto do electron-updater) no retorno
  assert.ok(
    !/^\s+result,?\s*$/m.test(handler[0]),
    'o retorno não pode levar o objeto bruto do electron-updater: ele não é clonável pelo IPC'
  );
});

test('verificação manual não reporta falha com o updater já trabalhando', () => {
  const fn = appSrc.match(/async function runManualUpdateCheck\(\)[\s\S]*?\n\}/);
  assert.ok(fn, 'função runManualUpdateCheck presente no app.js');
  assert.ok(
    fn[0].includes('updateFlowState'),
    'o tratamento de erro da verificação manual deve consultar o estado do updater antes de dizer que a verificação falhou'
  );
});

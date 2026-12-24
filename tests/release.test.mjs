import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bumpVersion, applyVersion, RELEASE_OWNER, RELEASE_REPO, RELEASE_URL } from '../scripts/release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8');

test('bumpVersion calcula patch, minor, major e versão explícita', () => {
  assert.equal(bumpVersion('1.7.4'), '1.7.5');
  assert.equal(bumpVersion('1.7.4', 'patch'), '1.7.5');
  assert.equal(bumpVersion('1.7.4', 'minor'), '1.8.0');
  assert.equal(bumpVersion('1.7.4', 'major'), '2.0.0');
  assert.equal(bumpVersion('1.7.4', '1.9.2'), '1.9.2');
  assert.throws(() => bumpVersion('abc', 'patch'), /inválida/);
  assert.throws(() => bumpVersion('1.7.4', 'beta'), /Bump inválido/);
});

test('applyVersion atualiza package.json, links e rótulo do index.html', () => {
  const result = applyVersion({
    pkgRaw: read('package.json'),
    indexRaw: read('index.html'),
    changelogRaw: read('changelog.js'),
    newVersion: '2.3.4',
    date: '2026-12-24',
    title: 'Teste',
    notes: 'Nota de teste'
  });
  assert.match(result['package.json'], /"version": "2\.3\.4"/);
  assert.equal(result['index.html'].includes('Vault3D-Setup-2.3.4.exe'), true);
  assert.equal(result['index.html'].includes('<span data-version>2.3.4</span>'), true);
  assert.equal(result.downloadsFound, 2);
  assert.equal(result['index.html'].includes('pvbsiqueira'), false);
});

test('applyVersion cria entrada nova no changelog sem duplicar a já existente', () => {
  const changelogRaw = read('changelog.js');
  const base = { pkgRaw: read('package.json'), indexRaw: read('index.html'), changelogRaw };

  const created = applyVersion({ ...base, newVersion: '9.0.0', date: '2026-12-24', title: 'Novo', notes: 'Texto' });
  assert.match(created['changelog.js'], /version: '9\.0\.0'/);
  assert.match(created['changelog.js'], /date: '2026-12-24'/);
  assert.ok(created['changelog.js'].indexOf("version: '9.0.0'") < created['changelog.js'].indexOf("version: '1.7.4'"));

  const topVersion = /export const CHANGELOG = \[\s*\{\s*version:\s*'([^']+)'/.exec(changelogRaw)[1];
  const kept = applyVersion({ ...base, newVersion: topVersion, date: '2026-12-24', title: 'X', notes: 'Y' });
  assert.equal(kept['changelog.js'], changelogRaw);
});

test('configuração de atualização aponta para o repositório do usuário', () => {
  assert.equal(RELEASE_OWNER, 'lzafenate13-dev');
  assert.equal(RELEASE_REPO, 'Vault3D');
  assert.equal(RELEASE_URL, 'https://github.com/lzafenate13-dev/Vault3D/releases');

  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.build.publish[0].owner, RELEASE_OWNER);
  assert.equal(pkg.build.publish[0].repo, RELEASE_REPO);
  assert.equal(pkg.build.nsis.artifactName, 'Vault3D-Setup-${version}.${ext}');

  const main = read('main.js');
  assert.match(main, /autoUpdater\.setFeedURL\(/);
  assert.match(main, /owner: 'lzafenate13-dev'/);
  assert.match(main, /repo: 'Vault3D'/);

  assert.match(read('landing.js'), /api\.github\.com\/repos\/lzafenate13-dev\/Vault3D\/releases\/latest/);
  assert.equal(read('index.html').includes('github.com/lzafenate13-dev/Vault3D/releases'), true);
});

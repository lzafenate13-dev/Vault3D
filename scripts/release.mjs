#!/usr/bin/env node
/**
 * Gera uma nova versão do Vault3D e publica no repositório lzafenate13-dev/Vault3D.
 *
 * O que faz:
 *   1. Calcula a versão (patch por padrão, minor, major ou uma versão explícita X.Y.Z).
 *   2. Atualiza package.json, index.html (links de download + rótulo) e changelog.js
 *      (cria a entrada da versão com a data de hoje, se ainda não existir).
 *   3. Roda os testes, cria commit e tag anotada vX.Y.Z e envia para origin.
 *   4. A tag dispara o workflow .github/workflows/build-release.yml, que compila o
 *      instalador e publica a release com Vault3D-Setup-X.Y.Z.exe + latest.yml em
 *      https://github.com/lzafenate13-dev/Vault3D/releases (usado pelo auto-updater).
 *
 * Uso:
 *   npm run release                       -> 1.7.4 para 1.7.5
 *   npm run release:minor                 -> 1.7.4 para 1.8.0
 *   npm run release:major                 -> 1.7.4 para 2.0.0
 *   node scripts/release.mjs 1.8.0 --title "Novo recurso" --notes "Descrição curta"
 *   node scripts/release.mjs --dry-run    -> mostra o que seria alterado, sem gravar
 *   node scripts/release.mjs --no-push    -> gera commit/tag só localmente
 *   node scripts/release.mjs --publish-local  -> compila e publica direto (exige GH_TOKEN)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const RELEASE_OWNER = 'lzafenate13-dev';
export const RELEASE_REPO = 'Vault3D';
export const RELEASE_URL = `https://github.com/${RELEASE_OWNER}/${RELEASE_REPO}/releases`;
const VERSION_FILES = ['package.json', 'index.html', 'changelog.js'];

/** Sobe patch/minor/major ou aceita uma versão explícita X.Y.Z. */
export function bumpVersion(current, bump = 'patch') {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(current || '').trim());
  if (!match) throw new Error(`Versão atual inválida em package.json: "${current}"`);
  const [major, minor, patch] = match.slice(1).map(Number);

  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  if (bump === 'major') return `${major + 1}.0.0`;
  if (/^\d+\.\d+\.\d+$/.test(bump)) return bump;
  throw new Error(`Bump inválido: "${bump}". Use patch, minor, major ou X.Y.Z.`);
}

function escapeJsString(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
}

function todayISO() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** Aplica a nova versão aos três arquivos que a compilação e o app usam. */
export function applyVersion({ pkgRaw, indexRaw, changelogRaw, newVersion, date, title, notes }) {
  // package.json: só a primeira ocorrência (campo "version" raiz)
  const pkgVersionRe = /("version"\s*:\s*")[^"]+(")/;
  if (!pkgVersionRe.test(pkgRaw)) throw new Error('Campo "version" não encontrado em package.json');
  if (!pkgRaw.includes(`"owner": "${RELEASE_OWNER}"`)) {
    throw new Error(`package.json não aponta build.publish.owner para "${RELEASE_OWNER}"`);
  }
  const packageJson = pkgRaw.replace(pkgVersionRe, `$1${newVersion}$2`);

  // index.html: links de download do instalador e rótulo da versão
  const downloadRe = new RegExp(
    `https://github\\.com/[^/"']+/${RELEASE_REPO}/releases/latest/download/Vault3D-Setup-[^"']+\\.exe`,
    'g'
  );
  const downloadUrl = `${RELEASE_URL}/latest/download/Vault3D-Setup-${newVersion}.exe`;
  const downloadsFound = (indexRaw.match(downloadRe) || []).length;
  if (downloadsFound < 1) throw new Error('Links de download não encontrados em index.html');
  let indexHtml = indexRaw.replace(downloadRe, downloadUrl);
  if (!/(<span data-version>)[^<]*(<\/span>)/.test(indexHtml)) {
    throw new Error('Rótulo <span data-version> não encontrado em index.html');
  }
  indexHtml = indexHtml.replace(/(<span data-version>)[^<]*(<\/span>)/, `$1${newVersion}$2`);

  // changelog.js: se a versão já estiver no topo, o texto foi escrito à mão — mantém
  let changelogJs = changelogRaw;
  const topRe = /export const CHANGELOG = \[\s*\{\s*version:\s*'([^']+)'/;
  const topMatch = topRe.exec(changelogRaw);
  if (!topMatch) throw new Error('Não foi possível ler a primeira entrada de changelog.js');
  if (topMatch[1] !== newVersion) {
    if (new RegExp(`version:\\s*'${newVersion.replace(/\./g, '\\.')}'`).test(changelogRaw)) {
      throw new Error(`A versão ${newVersion} já existe no changelog, mas não é a primeira entrada.`);
    }
    const eol = changelogRaw.includes('\r\n') ? '\r\n' : '\n';
    const safeTitle = escapeJsString(title || 'Atualização');
    const safeNotes = escapeJsString(notes || `Atualização para a versão ${newVersion}.`);
    const entry = [
      '  {',
      `    version: '${newVersion}',`,
      `    date: '${date}',`,
      `    title: '${safeTitle}',`,
      '    items: [',
      `      { icon: 'star', title: '${safeTitle}', text: '${safeNotes}' }`,
      '    ]',
      '  },'
    ].join(eol);
    const header = `export const CHANGELOG = [${eol}`;
    if (!changelogRaw.includes(header)) {
      throw new Error('Cabeçalho de CHANGELOG inesperado em changelog.js');
    }
    changelogJs = changelogRaw.replace(header, header + entry + eol);
  }

  return { 'package.json': packageJson, 'index.html': indexHtml, 'changelog.js': changelogJs, downloadsFound };
}

function parseArgs(argv) {
  const opts = { bump: 'patch', dryRun: false, noPush: false, skipTests: false, publishLocal: false, title: null, notes: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--no-push') opts.noPush = true;
    else if (arg === '--skip-tests') opts.skipTests = true;
    else if (arg === '--publish-local') opts.publishLocal = true;
    else if (arg === '--title' || arg === '--notes') {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Opção ${arg} precisa de um valor.`);
      opts[arg.slice(2)] = value;
    } else if (arg.startsWith('--title=')) opts.title = arg.slice('--title='.length);
    else if (arg.startsWith('--notes=')) opts.notes = arg.slice('--notes='.length);
    else if (!arg.startsWith('-') && !opts.versionArg) opts.versionArg = arg;
    else throw new Error(`Argumento desconhecido: ${arg}`);
  }
  if (opts.versionArg) opts.bump = opts.versionArg;
  return opts;
}

function printHelp() {
  console.log(`
Uso: node scripts/release.mjs [patch|minor|major|X.Y.Z] [opções]

  --title "Título"      Título da entrada no changelog (padrão: "Atualização")
  --notes "Texto"       Descrição da entrada no changelog
  --dry-run             Mostra o que seria alterado, sem gravar nem commits
  --no-push             Cria commit e tag só no repositório local
  --skip-tests          Pula "npm test" antes do commit
  --publish-local       Compila e publica a release localmente (exige GH_TOKEN)

Sem argumentos, sobe o patch (ex.: 1.7.4 -> 1.7.5). Por padrão, o push da tag
vX.Y.Z dispara o GitHub Actions para compilar e publicar em ${RELEASE_URL}.
`);
}

function run(cmd, args, env) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    env: env ? { ...process.env, ...env } : process.env
  });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`Comando falhou (${res.status}): ${cmd} ${args.join(' ')}`);
  return res;
}

function runNpm(args) {
  if (process.platform === 'win32') {
    return run('cmd.exe', ['/d', '/s', '/c', ['npm', ...args].join(' ')]);
  }
  return run('npm', args);
}

function git(args) {
  return run('git', args);
}

function assertRepoConfig() {
  const main = readFileSync(path.join(ROOT, 'main.js'), 'utf8');
  const landing = readFileSync(path.join(ROOT, 'landing.js'), 'utf8');
  if (!main.includes(`owner: '${RELEASE_OWNER}'`) || !main.includes(`repo: '${RELEASE_REPO}'`)) {
    throw new Error(`main.js não está configurado para ${RELEASE_OWNER}/${RELEASE_REPO}`);
  }
  if (!landing.includes(`api.github.com/repos/${RELEASE_OWNER}/${RELEASE_REPO}/releases/latest`)) {
    throw new Error(`landing.js não aponta para ${RELEASE_OWNER}/${RELEASE_REPO}`);
  }
}

function assertOriginRemote() {
  const res = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  const url = (res.stdout || '').trim();
  const expected = `${RELEASE_OWNER}/${RELEASE_REPO}`;
  if (res.status !== 0 || !url.toLowerCase().includes(expected.toLowerCase())) {
    throw new Error(`O remote "origin" (${url || 'ausente'}) não aponta para ${expected}. Ajuste antes de publicar.`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) return printHelp();

  assertRepoConfig();
  const pkgRaw = readFileSync(path.join(ROOT, 'package.json'), 'utf8');
  const oldVersion = JSON.parse(pkgRaw).version;
  const newVersion = bumpVersion(oldVersion, opts.bump);
  if (newVersion === oldVersion) throw new Error(`A versão atual já é ${oldVersion}.`);

  const tag = `v${newVersion}`;
  const existingTag = spawnSync('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: ROOT, windowsHide: true });
  if (existingTag.status === 0) throw new Error(`A tag ${tag} já existe.`);

  const updated = applyVersion({
    pkgRaw,
    indexRaw: readFileSync(path.join(ROOT, 'index.html'), 'utf8'),
    changelogRaw: readFileSync(path.join(ROOT, 'changelog.js'), 'utf8'),
    newVersion,
    date: todayISO(),
    title: opts.title,
    notes: opts.notes
  });

  console.log(`Versão: ${oldVersion} -> ${newVersion} (tag ${tag})`);
  console.log(`Links de download atualizados em index.html: ${updated.downloadsFound}`);

  if (opts.dryRun) {
    console.log('\n[dry-run] Arquivos que seriam gravados:');
    for (const file of VERSION_FILES) {
      console.log(`  - ${file} (${updated[file].length} bytes)`);
    }
    console.log('[dry-run] Nenhuma alteração gravada, nenhum commit ou push.');
    return;
  }

  for (const file of VERSION_FILES) {
    writeFileSync(path.join(ROOT, file), updated[file]);
  }

  // Atualiza o schema/arquivo template do SQLite antes do release
  run(process.execPath, ['scripts/db-init.mjs']);

  if (!opts.skipTests) runNpm(['test']);

  git(['add', ...VERSION_FILES]);
  git(['commit', '-m', `chore: release ${tag}`]);
  git(['tag', '-a', tag, '-m', tag]);

  if (!opts.noPush) assertOriginRemote();

  if (opts.publishLocal) {
    if (!process.env.GH_TOKEN) throw new Error('GH_TOKEN é obrigatório para --publish-local');
    run(process.execPath, ['node_modules/electron-builder/cli.js', '--win', '--publish', 'always']);
    if (!opts.noPush) git(['push', 'origin', 'HEAD', '--follow-tags']);
    console.log(`\nRelease publicada em ${RELEASE_URL}/tag/${tag}`);
    return;
  }

  if (opts.noPush) {
    console.log(`\nCommit e tag ${tag} criados localmente. Para publicar: git push origin HEAD --follow-tags`);
    return;
  }

  git(['push', 'origin', 'HEAD', '--follow-tags']);
  console.log(`\nTag ${tag} enviada. O GitHub Actions vai gerar o instalador e publicar a release em:`);
  console.log(`  ${RELEASE_URL}/tag/${tag}`);
  console.log('O auto-updater do app buscará latest.yml e o .exe nessa release.');
}

// Só executa a CLI quando chamada diretamente (não ao importar as funções nos testes).
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`\nErro: ${err.message}`);
    process.exitCode = 1;
  }
}

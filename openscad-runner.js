'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const activeRenders = new Map();

function existsFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

/** Localiza o executável do OpenSCAD: configuração do usuário, env, pastas padrão e PATH. */
function findOpenSCAD(explicitPath) {
  const candidates = [];
  if (explicitPath) candidates.push(String(explicitPath).trim());
  if (process.env.OPENSCAD_PATH) candidates.push(process.env.OPENSCAD_PATH.trim());
  if (process.platform === 'win32') {
    const programFiles = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)']
      .filter(Boolean);
    for (const root of programFiles) {
      candidates.push(path.join(root, 'OpenSCAD', 'openscad.com'));
      candidates.push(path.join(root, 'OpenSCAD', 'openscad.exe'));
    }
    if (process.env.LOCALAPPDATA) {
      // Instalação "só para este usuário" (a mais comum): também traz o executável de console
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenSCAD', 'openscad.com'));
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'OpenSCAD', 'openscad.exe'));
    }
    for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, 'openscad.com'));
      candidates.push(path.join(dir, 'openscad.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD');
    candidates.push('/usr/local/bin/openscad');
    candidates.push('/opt/homebrew/bin/openscad');
  } else {
    candidates.push('/usr/bin/openscad', '/usr/local/bin/openscad', '/snap/bin/openscad');
  }
  let exe = candidates.find(existsFile);
  // O executável gráfico (openscad.exe) não devolve a saída nem o motivo de um erro; o de console
  // (openscad.com), que vem na mesma pasta, devolve. Damos preferência a ele nos comandos.
  if (exe && /\.exe$/i.test(exe)) {
    const consoleExe = exe.replace(/\.exe$/i, '.com');
    if (existsFile(consoleExe)) exe = consoleExe;
  }
  return exe ? { exe, isConsole: /\.com$/i.test(exe) } : null;
}

async function getOpenSCADVersion(exe) {
  if (!existsFile(exe)) return '';
  try {
    const { stdout, stderr } = await new Promise((resolve, reject) => {
      execFile(exe, ['--version'], { windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
        if (err) reject(err);
        else resolve({ stdout: stdout || '', stderr: stderr || '' });
      });
    });
    const line = (stdout || stderr).split(/\r?\n/).find(l => /openscad/i.test(l));
    return line ? line.trim() : '';
  } catch (_) {
    return '';
  }
}

function copyCompanionFiles(srcDir, destDir, depth = 0) {
  if (!srcDir || srcDir === destDir || depth > 3) return;
  let entries;
  try { entries = fs.readdirSync(srcDir, { withFileTypes: true }); } catch (_) { return; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const from = path.join(srcDir, entry.name);
    const to = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      try { fs.mkdirSync(to, { recursive: true }); } catch (_) {}
      copyCompanionFiles(from, to, depth + 1);
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const st = fs.statSync(from);
      if (st.size > 25 * 1024 * 1024) continue;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    } catch (_) {}
  }
}

function cleanLog(log) {
  return String(log || '')
    .split(/\r?\n/)
    // "unrecognised option"/"unknown option" precisa entrar aqui: sem isso, a falha
    // mostrava duas linhas da ajuda do OpenSCAD em vez do motivo real (a opção rejeitada).
    .filter(l => /\bERROR\b|\bWARNING\b|WARNING|error|syntax|unrecogni[sz]ed option|unknown option/i.test(l))
    .slice(0, 12)
    .join('\n')
    .trim();
}

/** Últimas linhas do log bruto: quando não há linha de ERROR/WARNING, é o que explica a falha. */
function tailLog(log) {
  return String(log || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean)
    .slice(-8)
    .join('\n');
}

function abortRender(renderId) {
  const child = activeRenders.get(String(renderId || ''));
  if (child && !child.killed) {
    try { child.kill(); } catch (_) {}
  }
}

/** Converte linhas `nome = literal;` (geradas pelo parser) nos pares `-D nome=literal`. */
function parseOverrideLines(text) {
  const out = [];
  let quote = false;
  let depth = 0;
  let lineStart = 0;
  for (let i = 0; i <= text.length; i++) {
    const ch = i < text.length ? text[i] : '\n';
    if (ch === '\n' || ch === ';') {
      if (!quote && depth === 0 && ch === ';') {
        const line = text.slice(lineStart, i).trim();
        const eq = line.indexOf('=');
        if (eq > 0) {
          const name = line.slice(0, eq).trim();
          const expr = line.slice(eq + 1).trim();
          if (/^[A-Za-z_]\w*$/.test(name) && expr) out.push('-D', name + '=' + expr);
        }
        lineStart = i + 1;
      } else if (ch === '\n') {
        lineStart = i + 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth = Math.max(0, depth - 1);
  }
  return out.slice(0, 400);
}

/**
 * Argumentos do comando de renderização: apenas opções que qualquer OpenSCAD aceita.
 * As builds estáveis oficiais (2019.05, 2021.01) não têm a opção --enable (ela só é
 * compilada nas builds experimentais); ao receber uma opção desconhecida, o OpenSCAD
 * imprime a ajuda inteira e encerra com código 1, sem renderizar nada.
 */
function buildRenderArgs(tempOut, defineArgs) {
  return ['-o', tempOut, ...defineArgs, 'render.scad'];
}

/**
 * Compila um .scad com overrides de parâmetros usando o OpenSCAD instalado.
 * O result file é copiado para `outputPath`; o diretório temporário é removido.
 */
async function runOpenSCAD({ scadPath, overridesText, outputPath, format, timeoutMs, renderId, exePath }) {
  const found = findOpenSCAD(exePath);
  if (!found) {
    return { ok: false, error: 'OpenSCAD não encontrado. Instale o OpenSCAD (openscad.org) ou informe o caminho do executável em Configurações.' };
  }
  const source = path.resolve(String(scadPath || ''));
  if (!existsFile(source)) return { ok: false, error: 'Arquivo .scad não encontrado no disco.' };
  const ext = String(format || path.extname(outputPath || '') || '.stl').toLowerCase().replace('.', '');
  if (ext !== 'stl' && ext !== '3mf' && ext !== 'off' && ext !== 'obj' && ext !== 'amf') {
    return { ok: false, error: 'Formato de saída não suportado: ' + ext };
  }

  const id = String(renderId || Date.now() + '-' + Math.random().toString(36).slice(2));
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-scad-'));
  let child;
  try {
    copyCompanionFiles(path.dirname(source), tempDir);
    const localSource = path.join(tempDir, 'source.scad');
    fs.copyFileSync(source, localSource);

    const sourceText = fs.readFileSync(localSource, 'utf8');
    const extra = [];
    // Scripts do Parametric Model Maker definem mw_plate_1()/mw_assembly_view();
    // se o próprio arquivo já não chama o módulo, chamamos aqui para gerar geometria.
    if (/^\s*module\s+mw_plate_1\s*\(/m.test(sourceText) && !/^\s*mw_plate_1\s*\(\s*\)\s*;/m.test(sourceText)) {
      extra.push('mw_plate_1();');
    } else if (/^\s*module\s+mw_assembly_view\s*\(/m.test(sourceText) && !/^\s*mw_assembly_view\s*\(\s*\)\s*;/m.test(sourceText)) {
      extra.push('mw_assembly_view();');
    }
    const wrapper = [
      'include <source.scad>',
      ...extra,
      ''
    ].join('\n');
    const wrapperPath = path.join(tempDir, 'render.scad');
    fs.writeFileSync(wrapperPath, wrapper, { encoding: 'utf8' }); // sem BOM

    // -D define as variáveis antes do script inteiro, igual ao Customizer do OpenSCAD:
    // funciona tanto para arquivos com geometria no topo quanto para módulos PMM.
    const defineArgs = parseOverrideLines(String(overridesText || ''));
    const tempOut = path.join(tempDir, 'output.' + ext);
    child = execFile(found.exe, buildRenderArgs(tempOut, defineArgs), {
      cwd: tempDir,
      windowsHide: true,
      timeout: Number(timeoutMs) || 180000,
      maxBuffer: 8 * 1024 * 1024
    });
    activeRenders.set(id, child);

    const result = await new Promise(resolve => {
      let stdout = '';
      let stderr = '';
      child.stdout && child.stdout.on('data', d => { stdout += d.toString(); });
      child.stderr && child.stderr.on('data', d => { stderr += d.toString(); });
      child.on('error', err => resolve({ ok: false, error: 'Não foi possível executar o OpenSCAD: ' + err.message }));
      child.on('close', (code, signal) => {
        const log = [stdout, stderr].join('\n');
        if (signal === 'SIGTERM' || signal === 'SIGKILL') {
          resolve({ ok: false, canceled: true, error: 'Renderização cancelada.', log: cleanLog(log) });
        } else if (code !== 0) {
          const detail = cleanLog(log) || tailLog(log);
          resolve({
            ok: false,
            error: detail || ('OpenSCAD encerrou com código ' + code + ' sem informar o motivo (executável: ' + path.basename(found.exe) + ').'),
            log: cleanLog(log)
          });
        } else if (!existsFile(tempOut) || fs.statSync(tempOut).size === 0) {
          resolve({ ok: false, error: 'O OpenSCAD não gerou geometria para estes parâmetros.', log: cleanLog(log) });
        } else {
          resolve({ ok: true, tempOut, log: cleanLog(log) });
        }
      });
    });
    activeRenders.delete(id);
    if (!result.ok) return result;

    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.copyFileSync(result.tempOut, outputPath);
    return { ok: true, size: fs.statSync(outputPath).size, log: result.log, exe: found.exe };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  } finally {
    activeRenders.delete(id);
    try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch (_) {}
  }
}

/** Abre o arquivo .scad no aplicativo gráfico do OpenSCAD (fallback para edição de código). */
function openInOpenSCAD(scadPath, exePath) {
  const found = findOpenSCAD(exePath);
  if (!found) return false;
  try {
    const child = spawn(found.exe, [path.resolve(scadPath)], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return true;
  } catch (_) {
    return false;
  }
}

module.exports = { findOpenSCAD, getOpenSCADVersion, runOpenSCAD, abortRender, openInOpenSCAD, buildRenderArgs, cleanLog, parseOverrideLines };

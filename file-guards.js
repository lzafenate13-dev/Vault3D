// Regras de quais caminhos e nomes o processo principal aceita vindos da janela do app.
// O app só trabalha com Modelos (STL, 3MF, SVG e .scad): qualquer outro arquivo é recusado antes de ler, abrir ou renomear.
const path = require('path');

const MODEL_EXT_RE = /\.(stl|3mf|svg|scad)$/i;
const SCAD_EXT_RE = /\.scad$/i;
// Nomes reservados do Windows (CON, PRN, AUX, NUL, COM1..9, LPT1..9), com ou sem extensão
const RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024;

function isModelFilePath(p) {
  return typeof p === 'string'
    && p.length > 0
    && path.isAbsolute(p)
    && !p.includes('\0')
    && MODEL_EXT_RE.test(p);
}

function isScadFilePath(p) {
  return typeof p === 'string'
    && p.length > 0
    && path.isAbsolute(p)
    && !p.includes('\0')
    && SCAD_EXT_RE.test(p);
}

// Nome novo de um Modelo: só o nome (sem pasta), extensão .stl/.3mf/.svg/.scad e válido no Windows
function isValidModelFileName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed !== name || trimmed.length > 255) return false;
  if (/[\\/:*?"<>|\0]/.test(trimmed)) return false;
  if (trimmed === '.' || trimmed === '..' || /[. ]$/.test(trimmed)) return false;
  if (RESERVED_NAME_RE.test(trimmed)) return false;
  return MODEL_EXT_RE.test(trimmed);
}

// Categoria (subpasta no disco usada para organizar a Biblioteca): nome simples, sem separadores
function isValidCategoryName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed !== name || trimmed.length > 80) return false;
  if (/[\\/:*?"<>|\0]/.test(trimmed)) return false;
  if (/^[.]/.test(trimmed) || /[. ]$/.test(trimmed)) return false;
  if (RESERVED_NAME_RE.test(trimmed)) return false;
  return true;
}

// Caminho relativo de categoria: um ou mais nomes válidos separados por '/'
function isValidCategoryRelativePath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  const parts = relPath.split('/');
  return parts.length > 0 && parts.every(isValidCategoryName);
}

// Pedaço de arquivo pedido pela janela: números inteiros, sem negativo e com limite de tamanho
function isValidChunkRequest(start, length) {
  return Number.isSafeInteger(start) && start >= 0
    && Number.isSafeInteger(length) && length >= 0 && length <= MAX_CHUNK_BYTES;
}

// Só endereços da API pública do MakerOnline podem ser consultados pela janela
function isAllowedMakerOnlineUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'www.makeronline.com' && u.pathname.startsWith('/api/');
  } catch (_) {
    return false;
  }
}

// Verdade quando "candidate" fica dentro de "parent" (ou é o próprio caminho, com allowSame).
// No Windows a comparação de caminhos ignora maiúsculas/minúsculas, como o sistema de arquivos.
function isPathInside(parent, candidate, allowSame = false) {
  if (typeof parent !== 'string' || typeof candidate !== 'string' || !parent || !candidate) return false;
  try {
    if (!path.isAbsolute(parent) || !path.isAbsolute(candidate)) return false;
    const rel = path.relative(path.resolve(parent), path.resolve(candidate));
    if (rel === '') return allowSame;
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  } catch (_) {
    return false;
  }
}

function isPathInsideAny(parents, candidate, allowSame = false) {
  return (Array.isArray(parents) ? parents : []).some(p => isPathInside(p, candidate, allowSame));
}

// Mesmo caminho (tolerante a maiúsculas no Windows e a barras diferentes)
function isSamePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  try {
    const pa = path.resolve(a);
    const pb = path.resolve(b);
    return process.platform === 'win32' ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
  } catch (_) {
    return false;
  }
}

function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

module.exports = {
  MODEL_EXT_RE,
  SCAD_EXT_RE,
  MAX_CHUNK_BYTES,
  isModelFilePath,
  isScadFilePath,
  isValidModelFileName,
  isValidCategoryName,
  isValidCategoryRelativePath,
  isValidChunkRequest,
  isAllowedMakerOnlineUrl,
  isHttpUrl,
  isPathInside,
  isPathInsideAny,
  isSamePath
};

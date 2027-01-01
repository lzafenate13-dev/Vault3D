'use strict';

/**
 * Leitura dos parâmetros do Customizer do OpenSCAD (mesma sintaxe aceita pelo
 * Parametric Model Maker do MakerWorld) e geração dos valores de override que o
 * renderizador CLI passa ao OpenSCAD em -D (um argumento por parâmetro).
 */

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseLiteral(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  if (s === 'true') return { type: 'bool', value: true };
  if (s === 'false') return { type: 'bool', value: false };
  if (/^"(?:[^"\\]|\\.)*"$/.test(s)) {
    try {
      return { type: 'string', value: JSON.parse(s) };
    } catch (_) {
      return null;
    }
  }
  if (NUMBER_RE.test(s)) return { type: 'number', value: Number(s) };
  if (s.startsWith('[') && s.endsWith(']')) {
    const items = splitTopLevel(s.slice(1, -1), ',');
    if (!items.length) return null;
    const parsed = [];
    for (const item of items) {
      const lit = parseLiteral(item);
      if (!lit || lit.type === 'vector') return null;
      parsed.push(lit.value);
    }
    return { type: 'vector', value: parsed };
  }
  return null;
}

function splitTopLevel(text, sep) {
  const out = [];
  let start = 0;
  let depth = 0;
  let quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth--;
    else if (ch === sep && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map(s => s.trim());
}

/** Remove aspas de um valor de opção do dropdown: [foo:bar] ou ["foo":bar]. */
function unquoteOption(s) {
  const t = String(s || '').trim();
  if (/^"(?:[^"\\]|\\.)*"$/.test(t)) {
    try { return JSON.parse(t); } catch (_) { return t.slice(1, -1); }
  }
  return t;
}

function optionValue(raw) {
  const t = unquoteOption(raw);
  if (NUMBER_RE.test(String(t))) return Number(t);
  if (t === 'true') return true;
  if (t === 'false') return false;
  return String(t);
}

/** Interpreta o comentário de widget depois do `;` (`// [0:1:100]`, `// [S:M:L]`, `// color`). */
function parseWidgetAnnotation(comment) {
  const c = String(comment || '').trim();
  if (!c) return {};
  if (/^color$/i.test(c)) return { type: 'color' };
  if (/^font$/i.test(c)) return { type: 'font' };
  if (/^file$/i.test(c)) return { type: 'file' };
  const m = c.match(/^\[([^\]]+)\]$/);
  if (!m) return {};
  const inner = m[1].trim();
  const parts = splitTopLevel(inner, ':');
  if (parts.length === 2 || parts.length === 3) {
    if (parts.every(p => NUMBER_RE.test(p))) {
      if (parts.length === 2) {
        const min = Number(parts[0]);
        const max = Number(parts[1]);
        return { widget: 'slider', min, max, step: 1 };
      }
      return { widget: 'slider', min: Number(parts[0]), step: Number(parts[1]), max: Number(parts[2]) };
    }
  }
  const options = [];
  for (const part of splitTopLevel(inner, ',')) {
    if (!part) continue;
    const kv = splitTopLevel(part, ':');
    if (kv.length >= 2) {
      const value = optionValue(kv[0]);
      const label = unquoteOption(kv.slice(1).join(':'));
      options.push({ value, label });
    } else {
      const value = optionValue(part);
      options.push({ value, label: String(value) });
    }
  }
  return options.length ? { widget: 'select', options } : {};
}

/** Separa ` nome = expressão; // comentário` respeitando strings e colchetes. */
function splitAssignment(line, trailingComment) {
  let i = 0;
  while (i < line.length && /\s/.test(line[i])) i++;
  const nameStart = i;
  while (i < line.length && /[A-Za-z0-9_]/.test(line[i])) i++;
  const name = line.slice(nameStart, i);
  if (!IDENT_RE.test(name)) return null;
  while (i < line.length && /\s/.test(line[i])) i++;
  if (line[i] !== '=' || line[i + 1] === '=') return null;
  i++;
  const exprStart = i;
  let depth = 0;
  let quote = false;
  let semi = -1;
  for (; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '[' || ch === '(' || ch === '{') depth++;
    else if (ch === ']' || ch === ')' || ch === '}') depth--;
    else if (ch === ';' && depth === 0) { semi = i; break; }
  }
  if (semi === -1) return null;
  const expr = line.slice(exprStart, semi).trim();
  return { name, expr, trailing: trailingComment || '' };
}

function stripNonStringComments(line, state) {
  let out = '';
  let quote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (state.inBlock) {
      const end = line.indexOf('*/', i);
      if (end === -1) break;
      state.inBlock = false;
      i = end + 1;
      continue;
    }
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < line.length) { out += line[++i]; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; out += ch; continue; }
    if (ch === '/' && line[i + 1] === '*') { state.inBlock = true; i++; continue; }
    if (ch === '/' && line[i + 1] === '/') break;
    out += ch;
  }
  return out;
}

/** Índice do `//` que inicia comentário de linha fora de strings e blocos de comentário. */
function findLineComment(line) {
  let quote = false;
  let inBlock = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inBlock) {
      if (ch === '*' && line[i + 1] === '/') { inBlock = false; i++; }
      continue;
    }
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '/' && line[i + 1] === '*') { inBlock = true; i++; continue; }
    if (ch === '/' && line[i + 1] === '/') return i;
  }
  return -1;
}

function countBracesOutsideStrings(line) {
  let delta = 0;
  let quote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') quote = false;
      continue;
    }
    if (ch === '"') { quote = true; continue; }
    if (ch === '{') delta++;
    else if (ch === '}') delta--;
  }
  return delta;
}

/**
 * Extrai variáveis de topo do .scad que o Customizer do OpenSCAD/PMM exponha.
 * Ignora atribuições dentro de módulos/funções e expressões derivadas.
 */
export function parseScadParameters(source) {
  const text = String(source || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  const parameters = [];
  const seen = new Set();
  let section = 'Parâmetros';
  let depth = 0;
  let pendingDesc = [];
  const state = { inBlock: false };

  for (const raw of lines) {
    const sectionMatch = raw.match(/\/\*\s*\[([^\]]+)\]\s*\*\//);
    if (sectionMatch) {
      section = sectionMatch[1].trim() || 'Parâmetros';
    }
    const trimmed = raw.trim();
    if (depth === 0 && !state.inBlock && /^\/\//.test(trimmed)) {
      const desc = trimmed.replace(/^\/\/\s?/, '').trim();
      if (desc && !/^\[[^\]]+\]$/.test(desc) && !/^(color|font|file)$/i.test(desc)) {
        pendingDesc.push(desc);
      }
      continue;
    }

    const code = stripNonStringComments(raw, state);
    const trailingIdx = findLineComment(raw);
    const trailingComment = trailingIdx === -1 ? '' : raw.slice(trailingIdx + 2).trim();
    const assignment = depth === 0 && !state.inBlock ? splitAssignment(code, trailingComment) : null;
    if (assignment) {
      const lit = parseLiteral(assignment.expr);
      if (lit && !seen.has(assignment.name) && !/^(include|use)$/i.test(assignment.name)) {
        seen.add(assignment.name);
        const widget = parseWidgetAnnotation(assignment.trailing);
        let type = lit.type;
        let widgetKind = null;
        let min;
        let max;
        let step;
        let options;
        if (widget.type) {
          type = widget.type;
        } else if (widget.widget === 'select') {
          type = 'select';
          widgetKind = 'select';
          options = widget.options;
        } else if (widget.widget === 'slider' && lit.type === 'number') {
          widgetKind = 'slider';
          min = widget.min;
          max = widget.max;
          step = widget.step;
        } else if (lit.type === 'bool') {
          widgetKind = 'checkbox';
        } else if (lit.type === 'number') {
          widgetKind = 'number';
        } else if (lit.type === 'string') {
          widgetKind = 'text';
        } else {
          widgetKind = 'vector';
        }
        parameters.push({
          name: assignment.name,
          section,
          description: pendingDesc.join(' ').trim(),
          type,
          widget: widgetKind,
          value: lit.value,
          min,
          max,
          step,
          options,
          default: lit.value
        });
      }
      pendingDesc = [];
    } else if (trimmed && !state.inBlock && !/^\/\//.test(trimmed) && !sectionMatch && !/^\/\*/.test(trimmed)) {
      pendingDesc = [];
    }
    depth = Math.max(0, depth + countBracesOutsideStrings(code));
  }

  return { parameters };
}

export function formatScadLiteral(value) {
  if (value === true) return 'true';
  if (value === false) return 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0';
  if (typeof value === 'string') {
    return JSON.stringify(value.replace(/[\r\n]+/g, ' '));
  }
  if (Array.isArray(value)) {
    return '[' + value.map(formatScadLiteral).join(', ') + ']';
  }
  return '""';
}

/**
 * Gera as linhas de override para o wrapper `include <source.scad>`.
 * Só aceita identificadores e literais simples: nunca interpola código arbitrário.
 */
export function serializeScadOverrides(parameters, values) {
  const list = Array.isArray(parameters) ? parameters : [];
  const chosen = values && typeof values === 'object' ? values : {};
  const lines = [];
  for (const p of list) {
    if (!p || !IDENT_RE.test(String(p.name || ''))) continue;
    if (!Object.prototype.hasOwnProperty.call(chosen, p.name)) continue;
    const raw = chosen[p.name];
    let value = raw;
    if (p.type === 'number' || (p.widget === 'slider' && p.type !== 'select')) {
      const n = Number(raw);
      value = Number.isFinite(n) ? n : p.default;
    } else if (p.type === 'bool') {
      value = raw === true || raw === 'true' || raw === 1 || raw === '1';
    } else if (p.type === 'select' && Array.isArray(p.options)) {
      const match = p.options.find(o => String(o.value) === String(raw));
      value = match ? match.value : p.default;
    } else if (p.type === 'vector') {
      if (Array.isArray(raw)) value = raw;
      else if (typeof raw === 'string') {
        const parsed = parseLiteral('[' + raw + ']');
        value = parsed && parsed.type === 'vector' ? parsed.value : p.default;
      } else value = p.default;
    } else if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      value = p.default;
    }
    lines.push(`${p.name} = ${formatScadLiteral(value)};`);
  }
  return lines.join('\n');
}

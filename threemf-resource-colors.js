/**
 * Cores declaradas nos recursos 3D de um 3MF (<basematerials> e <m:colorgroup>),
 * usadas como fallback quando o arquivo não traz paleta de filamentos do fatiador
 * (3MF colorido fora do Bambu/Orca/Prusa).
 * Não depende do Three.js, para poder ser testado no Node.
 */
import { visibleColor } from './threemf-colors.js';

/** Converte "#RRGGBB" (ou "#RRGGBBAA") em "#rrggbb", clareando o quase preto. */
export function normalizeResourceColor(color) {
  if (!color) return null;
  const m = String(color).trim().match(/^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i);
  return m ? visibleColor(`#${m[1].toLowerCase()}`) : null;
}

const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i')) || [])[1];

/** Mapeia id do recurso de material -> índice -> "#rrggbb". */
export function collect3MFResourceColors(xmlText) {
  const byResource = new Map();
  if (!xmlText) return byResource;

  const add = (id, index, color) => {
    const hex = normalizeResourceColor(color);
    if (!id || !hex) return;
    if (!byResource.has(id)) byResource.set(id, new Map());
    byResource.get(id).set(String(index), hex);
  };

  // <basematerials id="..."><base ... displaycolor="#RRGGBB" /></basematerials>
  const baseMatRe = /<basematerials\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/basematerials>/gi;
  let bm;
  while ((bm = baseMatRe.exec(xmlText)) !== null) {
    const id = bm[1];
    const body = bm[2] || '';
    const baseRe = /<base\b([^>]*?)\/?>/gi;
    let b;
    let idx = 0;
    while ((b = baseRe.exec(body)) !== null) {
      add(id, idx++, attr(b[1], 'displaycolor'));
    }
  }

  // Materials extension: <m:colorgroup id="..."><m:color color="#RRGGBB"/></m:colorgroup>
  const colorGroupRe = /<(?:m:)?colorgroup\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/(?:m:)?colorgroup>/gi;
  let cg;
  while ((cg = colorGroupRe.exec(xmlText)) !== null) {
    const id = cg[1];
    const body = cg[2] || '';
    const colorRe = /<(?:m:)?color\b([^>]*?)\/?>/gi;
    let c;
    let idx = 0;
    while ((c = colorRe.exec(body)) !== null) {
      add(id, idx++, attr(c[1], 'color'));
    }
  }

  return byResource;
}

/** Cor de um objeto/triângulo pelos atributos pid/pindex (ou p1). */
export function resolve3MFColor(resourceColors, pid, pindex) {
  if (!pid) return null;
  const group = resourceColors.get(String(pid));
  if (!group) return null;
  const idx = pindex == null || pindex === '' ? '0' : String(pindex);
  return group.get(idx) || group.get('0') || null;
}

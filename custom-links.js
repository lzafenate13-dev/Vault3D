/**
 * Links personalizados dos arquivos da biblioteca (3MF, STL e SVG).
 * Usa a mesma chave estável dos favoritos ("file:pasta/sub/arquivo.stl"), independente de
 * tamanho, data de modificação ou cache de miniaturas: atualizar a lista da biblioteca,
 * renomear ou mover o arquivo mantém o link salvo.
 * Quando existe link para o arquivo, ele tem prioridade sobre a origem detectada de dentro
 * do 3MF (inclusive links de busca) e o botão da tela de detalhes abre o endereço direto.
 */
import { favoriteKeyOf } from './favorites.js';

export const MODEL_LINKS_STORAGE_KEY = 'antigravity_3d_model_links';

function legacyKeysOf(model) {
  return [model && model.name, model && model.path].filter(Boolean);
}

export function isValidModelLink(url) {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_) {
    return false;
  }
}

export function loadModelLinks() {
  try {
    const raw = localStorage.getItem(MODEL_LINKS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.warn('Erro ao carregar links dos modelos do localStorage:', err);
    return {};
  }
}

export function saveModelLinks(links) {
  try {
    localStorage.setItem(MODEL_LINKS_STORAGE_KEY, JSON.stringify(links || {}));
    return true;
  } catch (err) {
    console.warn('Erro ao salvar links dos modelos no localStorage:', err);
    return false;
  }
}

export function getModelLink(model, links = null) {
  if (!model) return null;
  const map = links || loadModelLinks();
  const url = map[favoriteKeyOf(model)] || legacyKeysOf(model).find(k => map[k]);
  return typeof url === 'string' && isValidModelLink(url) ? url : null;
}

/** Salva (ou remove, com url vazia) o link do arquivo. Devolve false se a URL for inválida. */
export function setModelLink(model, url) {
  if (!model) return false;
  const trimmed = typeof url === 'string' ? url.trim() : '';
  if (trimmed && !isValidModelLink(trimmed)) return false;

  const links = loadModelLinks();
  const key = favoriteKeyOf(model);
  if (!key) return false;

  legacyKeysOf(model).forEach(k => { delete links[k]; });
  if (trimmed) {
    links[key] = trimmed;
  } else {
    delete links[key];
  }
  return saveModelLinks(links);
}

/** Hidrata model.customLink em todos os modelos informados (mesmo padrão de applyFavorites). */
export function applyModelLinks(models, links = null) {
  const map = links || loadModelLinks();
  (models || []).forEach(model => {
    model.customLink = getModelLink(model, map);
  });
}

/** A pasta mudou de nome no disco: os links dela passam para o nome novo. */
export function renameFolderModelLinks(oldName, newName) {
  const links = loadModelLinks();
  const oldPrefix = `file:${String(oldName).toLowerCase()}/`;
  const newPrefix = `file:${String(newName).toLowerCase()}/`;
  let changed = false;
  Object.keys(links).forEach(key => {
    if (key.startsWith(oldPrefix)) {
      links[newPrefix + key.slice(oldPrefix.length)] = links[key];
      delete links[key];
      changed = true;
    }
  });
  if (changed) saveModelLinks(links);
  return changed;
}

/** Renomear/mover um arquivo: o link acompanha o novo caminho. */
export function retargetModelLink(oldRef, newModel) {
  const links = loadModelLinks();
  const url = getModelLink(oldRef, links);
  if (!url) return;
  legacyKeysOf(oldRef).forEach(k => { delete links[k]; });
  delete links[favoriteKeyOf(oldRef)];
  links[favoriteKeyOf(newModel)] = url;
  saveModelLinks(links);
  if (newModel) newModel.customLink = url;
}

/** Remove os links de arquivos que saíram da biblioteca, sem apagar chaves ainda usadas. */
export function removeModelLinksForModels(models, remainingModels = []) {
  const links = loadModelLinks();
  let changed = false;
  const stillMatches = (key) => (remainingModels || []).some(m =>
    m.name === key || m.path === key || (m.path && m.path.endsWith('/' + key))
  );
  (models || []).forEach(model => {
    const key = favoriteKeyOf(model);
    if (key && links[key]) {
      delete links[key];
      changed = true;
    }
    legacyKeysOf(model).forEach(k => {
      if (links[k] && !stillMatches(k)) {
        delete links[k];
        changed = true;
      }
    });
  });
  if (changed) saveModelLinks(links);
}

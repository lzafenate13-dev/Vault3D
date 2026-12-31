'use strict';

const JSZip = require('jszip');
const { extractDownloadUrl } = require('./makerworld-api');

/** Achata entradas de pasta (children) da lista de arquivos brutos do design. */
function flattenModelFiles(entries) {
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || typeof entry !== 'object') continue;
    out.push(entry);
    if (Array.isArray(entry.children)) out.push(...flattenModelFiles(entry.children));
  }
  return out;
}

/** Arquivos .scad anunciados no design (inclusive dentro de pastas). */
function findScadFiles(design) {
  const files = flattenModelFiles(design && design.designExtension && design.designExtension.model_files);
  return files.filter(f => {
    const name = String(f.modelName || f.modelFileName || '');
    return String(f.modelType || '').toLowerCase() === 'scad' || /\.scad$/i.test(name);
  }).map(f => ({
    name: String(f.modelName || f.modelFileName || 'model.scad'),
    modelType: String(f.modelType || 'scad'),
    unikey: String(f.unikey || ''),
    dirName: String(f.dirName || ''),
    modelUrl: String(f.modelUrl || ''),
    modelSize: Number(f.modelSize || 0),
    scadStatus: Number(f.scadStatus || 0),
    protected: f.protected === true,
    thumbnailUrl: String(f.thumbnailUrl || '')
  }));
}

function hostList(region) {
  return String(region) === 'china'
    ? ['https://api.bambulab.cn', 'https://api.bambulab.com']
    : ['https://api.bambulab.com', 'https://api.bambulab.cn'];
}

/** Ordem de tentativas: arquivo individual (o mesmo do botão Personalizar), depois pacote all.zip. */
function buildScadEndpoints(modelId, file, region) {
  const endpoints = [];
  const id = encodeURIComponent(String(modelId));
  const name = encodeURIComponent(file.name || '');
  const key = encodeURIComponent(file.unikey || '');
  const dirName = encodeURIComponent(file.dirName || '');
  for (const host of hostList(region)) {
    if (key) {
      endpoints.push(`${host}/v1/design-service/design/${id}/model?modelFileName=&modelType=scad&key=${key}&type=download&modelName=${name}&dirName=${dirName}`);
    }
    endpoints.push(`${host}/v1/design-service/design/${id}/model?modelFileName=${name}&modelType=scad&type=download&dirName=${dirName}`);
  }
  for (const host of hostList(region)) {
    endpoints.push(`${host}/v1/design-service/design/${id}/model?modelType=all&type=download`);
  }
  return endpoints;
}

function looksLikeScad(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) return false; // ZIP
  if (buffer.includes(0)) return false;
  const head = buffer.subarray(0, 64).toString('utf8').trimStart();
  if (/^<!doctype|^<html/i.test(head)) return false;
  const text = buffer.toString('utf8');
  return /(?:\bmodule\s+\w+\s*\(|\b(?:include|use)\s*<|^\s*[A-Za-z_]\w*\s*=\s*)/m.test(text);
}

async function readHttpBuffer(url, headers = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Vault3D', ...headers }, redirect: 'follow' });
  if (!res.ok) {
    const err = new Error('HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }
  return Buffer.from(await res.arrayBuffer());
}

function pickScadFromZip(zip, preferredName) {
  const names = Object.keys(zip.files).filter(n => /\.scad$/i.test(n) && !zip.files[n].dir);
  if (!names.length) return null;
  const target = String(preferredName || '').toLowerCase();
  const chosen = names.find(n => n.toLowerCase().endsWith('/' + target) || n.toLowerCase() === target)
    || names.sort((a, b) => a.length - b.length)[0];
  return chosen;
}

/**
 * Baixa o .scad de um design autenticado do MakerWorld.
 * Devolve o texto do script, o nome do arquivo e os arquivos auxiliares do ZIP (fontes/SVG/STL).
 */
async function downloadMakerworldScad({ modelId, file, token, region }) {
  if (!token) {
    const err = new Error('Baixar o arquivo .scad do MakerWorld exige o token da conta Bambu Lab. ' +
      'Entre em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".');
    err.auth = true;
    throw err;
  }
  const headers = { 'Authorization': 'Bearer ' + token, 'Accept': 'application/json, application/octet-stream' };
  const endpoints = buildScadEndpoints(modelId, file, region);
  const failures = [];
  let sawAuthError = false;

  for (const endpoint of endpoints) {
    let res;
    try {
      res = await fetch(endpoint, { headers, redirect: 'follow' });
    } catch (_) {
      failures.push(new URL(endpoint).host + ' erro de rede');
      continue;
    }
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        sawAuthError = true;
        failures.push('HTTP ' + res.status);
        continue;
      }
      failures.push('HTTP ' + res.status);
      continue;
    }
    let buffer;
    const contentType = String(res.headers.get('content-type') || '');
    if (/json/i.test(contentType)) {
      let data;
      try { data = await res.json(); } catch (_) { continue; }
      const signed = extractDownloadUrl(data);
      if (!signed) continue;
      try {
        buffer = await readHttpBuffer(signed);
      } catch (err) {
        failures.push('CDN ' + (err.status || 'erro'));
        continue;
      }
    } else {
      buffer = Buffer.from(await res.arrayBuffer());
    }

    if (looksLikeScad(buffer)) {
      return {
        scadText: buffer.toString('utf8'),
        fileName: file.name || 'model.scad',
        companionFiles: []
      };
    }
    if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
      let zip;
      try { zip = await JSZip.loadAsync(buffer); } catch (_) { continue; }
      const entryName = pickScadFromZip(zip, file.name);
      if (!entryName) {
        failures.push('ZIP sem arquivo .scad (arquivo protegido pelo autor)');
        continue;
      }
      const scadText = await zip.file(entryName).async('string');
      if (!looksLikeScad(Buffer.from(scadText, 'utf8'))) continue;
      const companionFiles = [];
      for (const name of Object.keys(zip.files)) {
        if (zip.files[name].dir || name === entryName) continue;
        if (name.includes('__MACOSX/') || /\/(?:\.)/.test(name)) continue;
        if (name.length > 180) continue;
        const data = await zip.file(name).async('nodebuffer');
        if (data.length > 20 * 1024 * 1024) continue;
        companionFiles.push({ name, data });
      }
      return {
        scadText,
        fileName: entryName.split('/').pop(),
        companionFiles
      };
    }
    failures.push('resposta sem código .scad');
  }

  const err = new Error(sawAuthError
    ? 'Token MakerWorld/Bambu inválido ou sem acesso ao arquivo .scad [' + failures.join(', ') + ']. ' +
      'Entre com sua conta em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".'
    : 'O autor protegeu este arquivo .scad e o MakerWorld não disponibilizou o código-fonte [' + failures.join(', ') + ']. ' +
      'Abra "Personalizar" no site do MakerWorld, faça o download do .scad lá e use "Abrir arquivo .scad" no Vault3D.');
  err.auth = sawAuthError;
  throw err;
}

module.exports = {
  flattenModelFiles,
  findScadFiles,
  buildScadEndpoints,
  looksLikeScad,
  downloadMakerworldScad
};

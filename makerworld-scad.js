'use strict';

const JSZip = require('jszip');
const { extractDownloadUrl } = require('./makerworld-api');
const { parseOverrideLines } = require('./openscad-runner');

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

/**
 * Hosts na ordem de tentativa: o gateway JSON que o próprio site do MakerWorld usa
 * (makerworld.com/api, sem desafio do Cloudflare), depois a API pública global e a da China.
 */
function hostList(region) {
  return String(region) === 'china'
    ? ['https://makerworld.com/api', 'https://api.bambulab.cn', 'https://api.bambulab.com']
    : ['https://makerworld.com/api', 'https://api.bambulab.com', 'https://api.bambulab.cn'];
}

/**
 * Pedido igual ao do navegador logado no site: o token vai também como cookie da sessão
 * e com os cabeçalhos de cliente que o gateway espera (X-BBL-*). Só com o Bearer, as rotas
 * de download respondem HTTP 400 nos modelos recentes.
 */
function browserLikeHeaders(token) {
  return {
    'Authorization': 'Bearer ' + token,
    'Cookie': 'token=' + token,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://makerworld.com/',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'X-BBL-Client-Type': 'web',
    'X-BBL-Client-Version': '00.00.00.01',
    'X-BBL-App-Source': 'makerworld',
    'X-BBL-Client-Name': 'MakerWorld'
  };
}

/** Mensagem de erro do corpo da resposta, quando existe (ex.: {"code":1,"error":"..."}) */
async function httpErrorDetail(res) {
  try {
    const text = (await res.text()).slice(0, 400);
    const m = /"error"\s*:\s*"([^"]+)"/.exec(text);
    return m ? ' (' + m[1].slice(0, 160) + ')' : '';
  } catch (_) {
    return '';
  }
}

/**
 * Ordem de tentativas: espelho da tela "Personalizar" do site do MakerWorld
 * (unikey + modelName + designId juntos), variantes do arquivo individual —
 * inclusive type=preview, que o customizer usa para carregar o código — e, por
 * último, o pacote all.zip. O marcador "protected" é o estado normal dos
 * arquivos do Parametric Model Maker e não bloqueia o download de uma conta
 * conectada: a própria URL do customizador no site carrega protected=true.
 */
function buildScadEndpoints(modelId, file, region) {
  const endpoints = [];
  const id = encodeURIComponent(String(modelId));
  const name = encodeURIComponent(file.name || '');
  const key = encodeURIComponent(file.unikey || '');
  const dirName = encodeURIComponent(file.dirName || '');
  const push = (query) => {
    for (const host of hostList(region)) {
      endpoints.push(`${host}/v1/design-service/design/${id}/model?${query}`);
    }
  };
  if (key) {
    // Primeiro o pedido na forma exata que o site faz (todos os parâmetros, nesta ordem)
    const siteQuery = new URLSearchParams({
      modelFileName: file.name || '',
      modelType: 'scad',
      key: file.unikey || '',
      type: 'download',
      modelName: file.name || '',
      dirName: file.dirName || ''
    }).toString();
    push(siteQuery);
    push(`modelFileName=${name}&modelType=scad&key=${key}&modelName=${name}&dirName=${dirName}&type=download`);
    push(`modelFileName=&modelType=scad&key=${key}&type=download&modelName=${name}&dirName=${dirName}`);
    push(`modelFileName=${name}&modelType=scad&key=${key}&modelName=${name}&dirName=${dirName}&type=preview`);
  }
  push(`modelFileName=${name}&modelType=scad&type=download&dirName=${dirName}`);
  push('modelType=all&type=download');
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
 * Marcador no próprio .scad: este arquivo veio de um modelo de código fechado do
 * MakerWorld e só traz os parâmetros (a geometria é renderizada no servidor deles).
 * Guarda designId e unikey para a renderização remota sem depender de outro dado.
 */
const CLOSED_SOURCE_RE = /\/\*\s*vault3d-makerworld-closed-source\s+designId=(\d+)\s+unikey=([A-Za-z0-9-]+)/;

function closedSourceMarker(designId, unikey) {
  return '/* vault3d-makerworld-closed-source designId=' + String(designId) + ' unikey=' + String(unikey) + ' */\n';
}

/** Lê o marcador de código fechado de um .scad (null quando é um arquivo normal). */
function parseClosedSourceMarker(scadText) {
  const m = CLOSED_SOURCE_RE.exec(String(scadText || ''));
  return m ? { designId: m[1], unikey: m[2] } : null;
}

/** Remove o marcador (o servidor do MakerWorld recebe só o código real). */
function stripClosedSourceMarker(scadText) {
  return String(scadText || '').replace(/\/\*\s*vault3d-makerworld-closed-source[^*]*\*\/\r?\n?/, '');
}

/** Hosts da API para chamadas POST (o gateway makerworld.com/api exige CSRF assinado). */
function apiHosts(region) {
  return String(region) === 'china'
    ? ['https://api.bambulab.cn', 'https://api.bambulab.com']
    : ['https://api.bambulab.com', 'https://api.bambulab.cn'];
}

/**
 * Bloco de parâmetros de um modelo de código fechado (o que a tela "Personalizar"
 * do site usa). É o único conteúdo de .scad que o MakerWorld entrega para esses
 * modelos — o botão de código do site exporta exatamente estes parâmetros.
 */
async function parseMakerworldScad({ designId, unikey, token, region }) {
  if (!token) {
    const err = new Error('Este modelo do MakerWorld exige o login da conta Bambu Lab. ' +
      'Entre em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".');
    err.auth = true;
    throw err;
  }
  if (!/^\d+$/.test(String(designId || ''))) {
    throw new Error('O id numérico do design é obrigatório para ler os parâmetros do modelo.');
  }
  const uniqueKey = String(unikey || '').trim();
  if (!uniqueKey) throw new Error('O unikey do arquivo .scad é obrigatório para ler os parâmetros do modelo.');
  const body = JSON.stringify({ designId: Number(designId), uniqueKey });
  const failures = [];
  for (const host of apiHosts(region)) {
    let res;
    try {
      res = await fetch(host + '/v1/creation-executor-service/scad/parse', {
        method: 'POST',
        headers: { ...browserLikeHeaders(token), 'Content-Type': 'application/json' },
        body
      });
    } catch (_) {
      failures.push(new URL(host).host + ' erro de rede');
      continue;
    }
    if (!res.ok) {
      failures.push('HTTP ' + res.status + await httpErrorDetail(res));
      continue;
    }
    let data;
    try { data = await res.json(); } catch (_) { failures.push('resposta inválida'); continue; }
    if (!data || typeof data.scadCode !== 'string' || !data.scadCode) {
      failures.push('resposta sem o código dos parâmetros');
      continue;
    }
    const scadText = Buffer.from(data.scadCode, 'base64').toString('utf8');
    if (!looksLikeScad(Buffer.from(scadText, 'utf8'))) {
      failures.push('bloco de parâmetros inválido');
      continue;
    }
    return { scadText };
  }
  throw new Error('Não foi possível ler os parâmetros do modelo no MakerWorld [' + failures.join(', ') + '].');
}

/**
 * Renderiza um modelo de código fechado no servidor do MakerWorld — o mesmo
 * caminho da tela "Personalizar" do site — e devolve o STL gerado.
 * `scadText` é o bloco de parâmetros; `overridesText`, as escolhas do usuário
 * no formato `nome = valor;` (convertidas em linhas -D, como o Customizer).
 */
const MW_RENDER_CONFIG = '--backend=manifold\n--enable=fast-csg\n--enable=textmetrics\n--enable=roof\n--colorscheme=AllWhite';

async function renderMakerworldScad({ designId, unikey, token, region, scadText, overridesText, onProgress }) {
  if (!token) {
    const err = new Error('Modelos de código fechado do MakerWorld são renderizados no servidor deles, com a sua conta. ' +
      'Entre em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".');
    err.auth = true;
    throw err;
  }
  const uniqueKey = String(unikey || '').trim();
  if (!/^\d+$/.test(String(designId || '')) || !uniqueKey) {
    throw new Error('Faltam o id do design ou o unikey para renderizar no MakerWorld.');
  }
  // Overrides "nome = valor;" viram as linhas -D que o servidor do MakerWorld espera
  const defineArgs = parseOverrideLines(String(overridesText || ''));
  const defineLines = [];
  for (let i = 0; i + 1 < defineArgs.length; i += 2) defineLines.push(defineArgs[i] + defineArgs[i + 1]);
  const paramsText = MW_RENDER_CONFIG + '\n' + defineLines.join('\n');
  const body = JSON.stringify({
    code: Buffer.from(String(scadText || '')).toString('base64'),
    params: Buffer.from(paramsText).toString('base64'),
    type: 'stl',
    color: '#ffffff',
    designId: Number(designId),
    isSplit: false,
    isSingle: false,
    plateModules: null,
    isClosedSource: true,
    uniqueKey
  });

  let job = null;
  const failures = [];
  for (const host of apiHosts(region)) {
    let res;
    try {
      res = await fetch(host + '/v1/creation-executor-service/scad/modelv2', {
        method: 'POST',
        headers: { ...browserLikeHeaders(token), 'Content-Type': 'application/json' },
        body
      });
    } catch (_) {
      failures.push(new URL(host).host + ' erro de rede');
      continue;
    }
    if (!res.ok) {
      failures.push('HTTP ' + res.status + await httpErrorDetail(res));
      continue;
    }
    try { job = await res.json(); } catch (_) { failures.push('resposta inválida'); continue; }
    break;
  }
  if (!job) {
    throw new Error('Não foi possível iniciar a renderização no MakerWorld [' + failures.join(', ') + '].');
  }

  // A resposta já pode vir pronta (status success + url) ou com um id para consultar
  let result = (job.status === 'success' && (job.stlUrl || job.objUrl)) ? job : null;
  let polls = 0;
  while (!result && polls < 40) {
    polls++;
    if (typeof onProgress === 'function') onProgress(polls);
    await new Promise(r => setTimeout(r, 2000));
    let poll = null;
    for (const host of apiHosts(region)) {
      try {
        const res = await fetch(host + '/v1/creation-executor-service/scad/modelv2?id=' + encodeURIComponent(job.id), {
          headers: browserLikeHeaders(token)
        });
        if (res.ok) { poll = await res.json(); break; }
      } catch (_) {}
    }
    if (!poll) continue;
    if (poll.status === 'failed') {
      throw new Error('O servidor do MakerWorld falhou ao renderizar este modelo' + (poll.errMsg ? ': ' + poll.errMsg : '.'));
    }
    if (poll.status === 'success' && (poll.stlUrl || poll.objUrl)) result = poll;
  }
  if (!result) throw new Error('O servidor do MakerWorld demorou demais para renderizar este modelo. Tente de novo.');

  const fileUrl = result.stlUrl || result.objUrl;
  const dl = await fetch(fileUrl);
  if (!dl.ok) throw new Error('Falha ao baixar o modelo renderizado (HTTP ' + dl.status + ').');
  const buffer = Buffer.from(await dl.arrayBuffer());
  if (!buffer.length) throw new Error('O MakerWorld devolveu um arquivo vazio para esta renderização.');
  return {
    buffer,
    log: 'Renderizado no servidor do MakerWorld (modelo de código fechado: o .scad local traz só os parâmetros; a geometria nunca é publicada).'
  };
}

/**
 * Baixa o arquivo .scad de um design do MakerWorld, incluindo modelos "protegidos"
 * (Parametric Model Maker de código fechado) e, quando o design é um pacote ZIP,
 * os arquivos auxiliares do ZIP (fontes/SVG/STL).
 */
async function downloadMakerworldScad({ modelId, designId, file, token, region }) {
  if (!token) {
    const err = new Error('Baixar o arquivo .scad do MakerWorld exige o token da conta Bambu Lab. ' +
      'Entre em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".');
    err.auth = true;
    throw err;
  }
  // A rota de download só aceita o id NUMÉRICO do design (ex.: 3473703 em
  // https://makerworld.com/pt/models/3473703-...). O "modelId" alfanumérico
  // (USd81f...) serve para o 3MF; aqui ele faz a API responder HTTP 400
  // "strconv.ParseInt", que antes era lido como "arquivo protegido".
  const trimmedModelId = String(modelId || '').trim();
  const numericId = String(designId || '').trim() || (/^\d+$/.test(trimmedModelId) ? trimmedModelId : '');
  if (!/^\d+$/.test(numericId)) {
    throw new Error('O download do .scad exige o id numérico do design do MakerWorld ' +
      '(o número que aparece em makerworld.com/pt/models/NNNNNN-...).');
  }
  const headers = browserLikeHeaders(token);
  const endpoints = buildScadEndpoints(numericId, file, region);
  const failures = [];
  let authFailures = 0;
  let otherFailures = 0;
  const fail = (msg, isAuth) => {
    failures.push(msg);
    if (isAuth) authFailures++; else otherFailures++;
  };

  for (const endpoint of endpoints) {
    let res;
    try {
      res = await fetch(endpoint, { headers, redirect: 'follow' });
    } catch (_) {
      fail(new URL(endpoint).host + ' erro de rede', false);
      continue;
    }
    if (!res.ok) {
      fail('HTTP ' + res.status + await httpErrorDetail(res), res.status === 401 || res.status === 403);
      continue;
    }
    let buffer;
    const contentType = String(res.headers.get('content-type') || '');
    if (/json/i.test(contentType)) {
      let data;
      try { data = await res.json(); } catch (_) { fail('resposta JSON inválida', false); continue; }
      const signed = extractDownloadUrl(data);
      if (!signed) { fail('resposta sem link de download', false); continue; }
      try {
        buffer = await readHttpBuffer(signed);
      } catch (err) {
        fail('CDN ' + (err.status || 'erro'), false);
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
      try { zip = await JSZip.loadAsync(buffer); } catch (_) { fail('ZIP corrompido', false); continue; }
      const entryName = pickScadFromZip(zip, file.name);
      if (!entryName) {
        fail('ZIP sem arquivo .scad', false);
        continue;
      }
      const scadText = await zip.file(entryName).async('string');
      if (!looksLikeScad(Buffer.from(scadText, 'utf8'))) { fail('ZIP com .scad inválido', false); continue; }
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
    fail('resposta sem código .scad', false);
  }

  // Modelos de código fechado (protected) do Parametric Model Maker não têm arquivo
  // para baixar por nenhuma rota /model — nem o site entrega: a tela "Personalizar"
  // trabalha com o bloco de PARÂMETROS e renderiza a geometria no servidor. É isso
  // que o /scad/parse devolve, e é o que salvamos (com um marcador para o app saber
  // que a renderização deste arquivo é remota).
  const uniqueKey = String((file && file.unikey) || '').trim();
  if (uniqueKey) {
    try {
      const parsed = await parseMakerworldScad({ designId: numericId, unikey: uniqueKey, token, region });
      return {
        scadText: closedSourceMarker(numericId, uniqueKey) + parsed.scadText,
        fileName: (file && file.name) || 'model.scad',
        companionFiles: [],
        closedSource: true
      };
    } catch (err) {
      failures.push('parâmetros: ' + (err && err.message ? err.message : String(err)));
    }
  }

  // Só culpamos o token quando TODAS as tentativas voltaram 401/403; um 403
  // isolado em uma variante (ex.: preview) não significa conta sem acesso.
  const sawAuthError = authFailures > 0 && otherFailures === 0;
  const err = new Error(sawAuthError
    ? 'Token MakerWorld/Bambu inválido ou sem acesso ao arquivo .scad [' + failures.join(', ') + ']. ' +
      'Entre com sua conta em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab".'
    : 'Não foi possível baixar o .scad do MakerWorld [' + failures.join(', ') + ']. ' +
      'Confirme o login da conta Bambu Lab em Configurações → Banco local (SQLite) e tente de novo. ' +
      'Se persistir, baixe o .scad na tela "Personalizar" do site do MakerWorld e use "Selecionar .scad baixado e vincular" no Vault3D.');
  err.auth = sawAuthError;
  throw err;
}

module.exports = {
  flattenModelFiles,
  findScadFiles,
  buildScadEndpoints,
  looksLikeScad,
  closedSourceMarker,
  parseClosedSourceMarker,
  stripClosedSourceMarker,
  parseMakerworldScad,
  renderMakerworldScad,
  downloadMakerworldScad
};

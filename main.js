const { app, BrowserWindow, ipcMain, shell, dialog, session, clipboard, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { autoUpdater } = require('electron-updater');
const slicers = require('./slicers');
const guards = require('./file-guards');
const { isTestModeEnabled, TEST_MODE_ARG } = require('./test-mode');
const vaultDb = require('./db');
const { extractDownloadUrl } = require('./makerworld-api');
const { findScadFiles, downloadMakerworldScad, closedSourceMarker, parseClosedSourceMarker, stripClosedSourceMarker, renderMakerworldScad } = require('./makerworld-scad');
const { findOpenSCAD, getOpenSCADVersion, runOpenSCAD, abortRender, openInOpenSCAD } = require('./openscad-runner');

app.name = 'Vault3D';

// Modo de teste (só pela pasta do projeto): dados de usuário numa pasta temporária própria,
// sem ler nem gravar a Biblioteca, o IndexedDB, o localStorage ou as preferências reais.
const testMode = isTestModeEnabled({ isPackaged: app.isPackaged, env: process.env });
if (testMode) {
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'vault3d-test-')));
}
slicers.init(app.getPath('userData'));

let dbReady = vaultDb.initDb(app.getPath('userData')).then((info) => {
  console.log('[DB] pronto:', info.path || info.reason || 'ok');
  return info;
}).catch((err) => {
  console.warn('[DB] falha ao iniciar:', err && err.message ? err.message : err);
  return { ok:false, reason: String(err) };
});

// As escritas no SQLite são agrupadas com 250 ms de espera: grava o que ficou pendente antes de sair
app.on('before-quit', () => { try { vaultDb.closeDb(); } catch (_) {} });

/** Remove sessões antigas do OpenSCAD e prévias já renderizadas (nada disso é usado depois de um dia) */
function cleanupOpenScadTemp() {
  try {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    for (const sub of ['sessions', 'renders']) {
      // openScadDir só é declarado mais abaixo; aqui o caminho é montado direto
      const dir = path.join(app.getPath('userData'), 'openscad', sub);
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        try {
          if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { recursive: true, force: true });
        } catch (_) {}
      }
    }
  } catch (_) {}
}
cleanupOpenScadTemp();

const PROTOCOL_PREFIX = 'vault3d';

// Registrar como handler padrão do protocolo vault3d:// (deep link). No modo de teste não mexe no Windows.
if (!testMode) {
  try {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(PROTOCOL_PREFIX, process.execPath, [path.resolve(process.argv[1])]);
      }
    } else {
      app.setAsDefaultProtocolClient(PROTOCOL_PREFIX);
    }
  } catch (err) {
    console.warn('Aviso ao registrar protocolo:', err);
  }
}

// Configurações do Auto-Updater
// Fonte das atualizações: releases de https://github.com/lzafenate13-dev/Vault3D/releases
// (o provider "github" consulta a API /repos/lzafenate13-dev/Vault3D/releases/latest
// e baixa o instalador e o latest.yml publicados nessa release).
autoUpdater.setFeedURL({
  provider: 'github',
  owner: 'lzafenate13-dev',
  repo: 'Vault3D',
  releaseType: 'release'
});
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowPrerelease = false;

let mainWindow = null;

function sendDeepLinkToWindow(url) {
  if (!url || !mainWindow) return;
  mainWindow.webContents.send('auth-deep-link', url);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1300,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0a0e17',
    show: true,
    title: 'Vault3D - Gerenciador 3D',
    icon: path.join(__dirname, 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      additionalArguments: testMode ? [TEST_MODE_ARG] : []
    }
  });

  // Ocultar barra de menu padrão do Windows para visual limpo estilo app moderno
  mainWindow.setMenuBarVisibility(false);

  // Só as permissões que o app usa (copiar texto e tela cheia do visualizador)
  const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);
  session.defaultSession.setPermissionCheckHandler((webContents, permission) => ALLOWED_PERMISSIONS.has(permission));
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)));

  // Escutar logs do console da janela para diagnóstico
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    console.log(`[Renderer]: ${message} (${sourceId}:${line})`);
  });

  mainWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Load Error ${errorCode}]: ${errorDescription} (${validatedURL})`);
  });

  // Banco corrompido recriado nesta execução: a janela avisa (os dados antigos ficaram numa cópia)
  mainWindow.webContents.on('did-finish-load', async () => {
    const info = await dbReady;
    if (mainWindow && !mainWindow.isDestroyed() && info && info.recovered) {
      mainWindow.webContents.send('db-recovered', { backupPath: info.corruptBackupPath || '' });
    }
  });

  // Carregar a aplicação local
  mainWindow.loadFile('app.html');

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();

    // Em ambiente de produção empacotado, verificar atualizações automaticamente na inicialização
    if (app.isPackaged) {
      setTimeout(() => {
        autoUpdater.checkForUpdatesAndNotify().catch((err) => {
          console.warn('Verificação de atualização silenciosa:', err ? err.message : err);
        });
      }, 3000); // 3 segundos após abrir para não disputar I/O de inicialização
    }

    // Se o aplicativo foi iniciado diretamente por um link vault3d:// (cold start)
    const initialDeepLink = process.argv.find(arg => arg.startsWith(`${PROTOCOL_PREFIX}://`));
    if (initialDeepLink) {
      setTimeout(() => {
        sendDeepLinkToWindow(initialDeepLink);
      }, 1000);
    }
  });

  // Garantir que a janela seja exibida mesmo em máquinas com renderização atrasada
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      mainWindow.show();
    }
  }, 1200);

  // Links externos abrem no navegador padrão do sistema. Dentro do app só abre janela para
  // PDFs anexados ao 3MF (endereços blob: gerados pelo próprio app), sem acesso às funções do app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (guards.isHttpUrl(url)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    if (url.startsWith('blob:file://') || url.startsWith('blob:null/')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { preload: undefined, nodeIntegration: false, contextIsolation: true, sandbox: true }
        }
      };
    }
    return { action: 'deny' };
  });

  // A janela principal nunca sai do app: links http(s) vão para o navegador, o resto é bloqueado
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url === mainWindow.webContents.getURL()) return;
    event.preventDefault();
    if (guards.isHttpUrl(url)) shell.openExternal(url);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ==========================================
// Eventos de Atualização Automática (electron-updater)
// ==========================================
function sendUpdateStatus(status, data = {}) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update-status', { status, ...data });
  }
}

autoUpdater.on('checking-for-update', () => {
  sendUpdateStatus('checking');
});

autoUpdater.on('update-available', (info) => {
  sendUpdateStatus('available', { 
    version: info.version, 
    releaseDate: info.releaseDate 
  });
});

autoUpdater.on('update-not-available', (info) => {
  sendUpdateStatus('not-available', { 
    version: info.version 
  });
});

autoUpdater.on('download-progress', (progressObj) => {
  sendUpdateStatus('downloading', {
    percent: Math.round(progressObj.percent || 0),
    transferred: progressObj.transferred,
    total: progressObj.total,
    bytesPerSecond: progressObj.bytesPerSecond
  });
});

autoUpdater.on('update-downloaded', (info) => {
  sendUpdateStatus('downloaded', { 
    version: info.version 
  });
});

autoUpdater.on('error', (err) => {
  sendUpdateStatus('error', { 
    message: err ? err.message : 'Falha ao verificar atualização.' 
  });
});

// ==========================================
// Handlers IPC (Comunicação com a Interface)
// ==========================================

// 1. Obter a versão do aplicativo

function sanitizeFileName(name) {
  return String(name || 'model').replace(/[\/:*?"<>|]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 180) || 'model';
}

async function downloadToFile(url, destPath, headers = {}) {
  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok) throw new Error('Download falhou: HTTP ' + res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
  await fs.promises.writeFile(destPath, buf);
  return { size: buf.length };
}

function decodeDataUrlBase64(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) return null;
  return { mime: m[1], buffer: Buffer.from(m[2], 'base64') };
}

function imageMimeFromName(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
}

/** Baixa a imagem de prévia do modelo e grava ao lado do arquivo como <arquivo>.thumb.jpg. */
async function downloadPreviewSidecar(url, destPath) {
  const src = String(url || '').trim();
  let buf = null;
  let mime = 'image/jpeg';
  if (/^data:image\//i.test(src)) {
    const decoded = decodeDataUrlBase64(src);
    if (decoded && decoded.buffer.length) { buf = decoded.buffer; mime = decoded.mime; }
  } else if (/^https?:\/\//i.test(src)) {
    const res = await fetch(src, { headers: { 'User-Agent': 'Vault3D' }, redirect: 'follow' });
    if (res.ok) {
      buf = Buffer.from(await res.arrayBuffer());
      const ct = String(res.headers.get('content-type') || '');
      if (/png/i.test(ct)) mime = 'image/png';
      else if (/webp/i.test(ct)) mime = 'image/webp';
    }
  }
  if (!buf || buf.length < 16) return null;
  const ext = mime === 'image/png' ? '.png' : mime === 'image/webp' ? '.webp' : '.jpg';
  const thumbPath = destPath + '.thumb' + ext;
  await fs.promises.writeFile(thumbPath, buf);
  return {
    thumbPath,
    dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64')
  };
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers: { 'Accept': 'application/json', ...headers }, redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ao consultar ' + url);
  return await res.json();
}

function extractMakerWorldModelId(url) {
  const m = String(url).match(/\/models\/(\d+)/);
  if (!m) throw new Error('Não foi possível identificar o ID do modelo MakerWorld na URL.');
  return m[1];
}
function extractMakerWorldProfileId(url) {
  const m = String(url).match(/profileId[-=](\d+)/);
  return m ? m[1] : null;
}

const MAKERWORLD_TOKEN_HINT = 'A forma mais confiável é entrar com sua conta em Configurações → Banco local (SQLite) → "Entrar com conta Bambu Lab" (e-mail + código). Se preferir o navegador, copie o cookie "token" de makerworld.com/bambulab.com ou o valor de "Bearer ..." no cabeçalho Authorization da aba Rede; os cookies __cf_bm, bbl_csrf_token, mall_token e TAconsentID não servem. Veja o README.';

function makerworldAuthError(res, details) {
  if (res.status === 401 || res.status === 403) {
    const suffix = res.status === 403 ? ' (a API exige login para baixar o 3MF)' : '';
    const diag = details ? ' [' + details + ']' : '';
    throw new Error('Token MakerWorld/Bambu Cloud inválido ou expirado' + suffix + diag + '. ' + MAKERWORLD_TOKEN_HINT);
  }
  throw new Error('MakerWorld/Bambu Cloud respondeu HTTP ' + res.status + ' ao buscar o link de download.');
}

async function makerworldGetOptions(url) {
  const modelId = extractMakerWorldModelId(url);
  const data = await fetchJson('https://api.bambulab.com/v1/design-service/design/' + modelId, { 'User-Agent': 'Vault3D' });
  const design = data.data || data;
  const title = design.title || design.name || ('MakerWorld ' + modelId);
  const requestedProfileId = extractMakerWorldProfileId(url);
  let instances = Array.isArray(design.instances) ? design.instances : [];
  if (requestedProfileId) {
    // O "#profileId-N" da URL do MakerWorld é o instance.id (ex.: 4067386), não o profileId interno (1123010422).
    const byInstanceId = instances.filter(inst => String(inst.id) === requestedProfileId);
    const filtered = byInstanceId.length
      ? byInstanceId
      : instances.filter(inst => String(inst.profileId) === requestedProfileId);
    if (filtered.length) instances = filtered;
    else instances = [{ id: requestedProfileId, profileId: requestedProfileId, title: title }];
  }
  if (!instances.length) instances = [{ id: modelId, profileId: modelId, title: title }];
  const alphanumericModelId = String(design.modelId || modelId);
  const scadFiles = findScadFiles(design);
  const coverUrl = String(design.coverUrl || design.cover || design.coverPortrait || design.coverLandscape || '');
  const scadPreviewUrl = String(scadFiles.find(f => f.thumbnailUrl)?.thumbnailUrl || coverUrl || '');
  const instanceCover = inst => String(inst.cover || inst.coverUrl || coverUrl || '');
  const mfFiles = instances.map(inst => {
    const instanceId = String(inst.id || inst.profileId || modelId);
    const profileId = String(inst.profileId || inst.id || modelId);
    const variant = inst.title || inst.name || '';
    let name = variant && variant.toLowerCase() !== title.toLowerCase() ? (title + ' - ' + variant) : title;
    if (!/\.3mf$/i.test(name)) name = name + '.3mf';
    return {
      source: 'makerworld',
      id: profileId,
      instanceId,
      parentId: alphanumericModelId,
      name,
      typeName: '3mf',
      previewUrl: instanceCover(inst),
      folder: 'MakerWorld'
    };
  });
  // Arquivos .scad do Parametric Model Maker também aparecem para importação,
  // com a imagem de prévia do design/arquivo para vincular ao Modelo.
  const scadImportFiles = scadFiles.slice(0, 8).map((sf, idx) => {
    const rawName = sanitizeFileName(sf.name || 'model.scad');
    const fileName = /\.scad$/i.test(rawName) ? rawName : rawName + '.scad';
    const prefixed = scadFiles.length > 1
      ? sanitizeFileName(title) + ' - ' + String(idx + 1) + '.scad'
      : (/^kit[-_\s]/i.test(fileName) || fileName.toLowerCase() === title.toLowerCase() + '.scad'
        ? sanitizeFileName(title) + '.scad'
        : sanitizeFileName(title) + ' - ' + fileName);
    return {
      source: 'makerworld',
      id: 'scad:' + idx,
      instanceId: '',
      parentId: alphanumericModelId,
      designId: modelId,
      name: prefixed,
      typeName: 'scad',
      previewUrl: String(sf.thumbnailUrl || scadPreviewUrl || ''),
      coverUrl,
      scadFile: sf,
      protected: sf.protected === true,
      folder: 'MakerWorld'
    };
  });
  return {
    source: 'makerworld',
    // designId (numérico) é o que a rota de download do .scad aceita; modelId (alfanumérico) serve para o 3MF
    designId: modelId,
    modelId: alphanumericModelId,
    title,
    scadFiles,
    parametric: scadFiles.length > 0,
    coverUrl,
    previewUrl: scadPreviewUrl,
    summary: String(design.summaryTranslated || design.summary || ''),
    files: [...mfFiles, ...scadImportFiles]
  };
}

async function makerworldDownloadUrl(modelId, profileId, instanceId) {
  const token = (vaultDb.getSetting('makerworld_token') || '').trim();
  if (!token) throw new Error('Baixar do MakerWorld exige o token da conta Bambu Lab (buscar arquivos funciona sem token). ' + MAKERWORLD_TOKEN_HINT);
  const headers = { 'Authorization': 'Bearer ' + token, 'User-Agent': 'Vault3D' };
  const region = vaultDb.getSetting('makerworld_region') || '';
  const hosts = region === 'china'
    ? ['https://api.bambulab.cn', 'https://api.bambulab.com']
    : ['https://api.bambulab.com', 'https://api.bambulab.cn'];

  // O link assinado do 3MF vem de /iot-service/api/user/profile/{profileId}?model_id={modelId}
  // (campo "url" no topo do JSON): é a rota confiável. A rota antiga /instance/{id}/f3mf
  // responde HTTP 400 nos modelos recentes e fica só como reserva.
  const endpoints = [];
  for (const host of hosts) endpoints.push(host + '/v1/iot-service/api/user/profile/' + encodeURIComponent(profileId) + '?model_id=' + encodeURIComponent(modelId));
  const instance = encodeURIComponent(String(instanceId || profileId || modelId));
  for (const host of hosts) endpoints.push(host + '/v1/design-service/instance/' + instance + '/f3mf?type=download');

  let authStatus = 0;
  let okButNoUrl = false;
  const failures = [];
  for (const endpoint of endpoints) {
    let res;
    try {
      res = await fetch(endpoint, { headers: { 'Accept': 'application/json', ...headers }, redirect: 'follow' });
    } catch (err) {
      failures.push(new URL(endpoint).host + ' erro de rede');
      continue;
    }
    if (!res.ok) {
      // Qualquer erro (inclusive o 400 da rota antiga) só passa para a próxima tentativa
      if (res.status === 401 || res.status === 403) authStatus = authStatus || res.status;
      failures.push(new URL(endpoint).host + ' HTTP ' + res.status);
      continue;
    }
    const data = await res.json();
    const direct = extractDownloadUrl(data);
    if (direct) return direct;
    okButNoUrl = true;
  }

  if (okButNoUrl) throw new Error('A MakerWorld/Bambu Cloud respondeu, mas não retornou URL de download para este perfil' + (failures.length ? ' [' + failures.join(', ') + ']' : '') + '. Verifique se o perfil escolhido está disponível para download.');
  makerworldAuthError({ status: authStatus || 401 }, failures.join(', '));
}

function extractPrintablesModelId(url) {
  const m = String(url).match(/model\/(\d+)/);
  if (!m) throw new Error('Não foi possível identificar o ID do modelo Printables na URL.');
  return m[1];
}

async function printablesGraphql(query, variables, clientUid) {
  const res = await fetch('https://api.printables.com/graphql/', {
    method: 'POST',
    headers: {
      'accept': 'application/graphql-response+json, application/graphql+json, application/json',
      'content-type': 'application/json',
      'client-uid': clientUid || '',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    },
    body: JSON.stringify({ query, variables })
  });
  if (!res.ok) throw new Error('Printables GraphQL falhou: HTTP ' + res.status);
  return await res.json();
}

async function printablesGetClientUid() {
  const res = await fetch('https://www.printables.com/', { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const html = await res.text();
  const m = html.match(/data-client-uid="(([a-z0-9-])+)/i);
  return m ? m[1] : '';
}

const PRINTABLES_MODEL_QUERY = `query ModelFiles($id: ID!) {
  model: print(id: $id) { id filesType stls { ...StlDetail __typename } __typename }
}
fragment StlDetail on STLType { id created name folder note fileSize filePreviewPath order __typename }`;

const PRINTABLES_FILE_QUERY = `mutation GetDownloadLink($id: ID!, $modelId: ID!, $fileType: DownloadFileTypeEnum!, $source: DownloadSourceEnum!) {
  getDownloadLink(id: $id, printId: $modelId, fileType: $fileType, source: $source) {
    ok errors { ...Error __typename }
    output { link count ttl __typename } __typename }
}
fragment Error on ErrorType { field messages __typename }`;

async function printablesGetOptions(url) {
  const modelId = extractPrintablesModelId(url);
  const clientUid = await printablesGetClientUid();
  const data = await printablesGraphql(PRINTABLES_MODEL_QUERY, { id: modelId }, clientUid);
  const stls = (((data || {}).data || {}).model || {}).stls || [];
  return {
    source: 'printables',
    modelId,
    title: 'Printables ' + modelId,
    files: stls.map(s => ({
      source: 'printables',
      id: String(s.id),
      parentId: String(modelId),
      name: s.name || ('model-' + s.id + '.stl'),
      typeName: (String(s.name || '').split('.').pop() || 'stl').toLowerCase(),
      previewUrl: s.filePreviewPath ? ('https://files.printables.com/' + String(s.filePreviewPath).replace(/^\/+/, '')) : '',
      folder: s.folder || 'Printables'
    }))
  };
}

async function printablesDownloadUrl(modelId, fileId) {
  const clientUid = await printablesGetClientUid();
  const data = await printablesGraphql(PRINTABLES_FILE_QUERY, { fileType: 'stl', id: String(fileId), modelId: String(modelId), source: 'model_detail' }, clientUid);
  const link = (((((data || {}).data || {}).getDownloadLink || {}).output || {}).link);
  if (!link) throw new Error('Printables não retornou link de download.');
  return link;
}

async function importModelFromUrl(payload) {
  const pageUrl = String(payload.url || '').trim();
  const targetFolderId = payload.folderId;
  // Id numérico do design MakerWorld (vazio para Printables): necessário para baixar o .scad
  let numericDesignId = '';
  try { numericDesignId = extractMakerWorldModelId(pageUrl); } catch (_) {}
  const selected = Array.isArray(payload.files) ? payload.files : [];
  if (!pageUrl) return { ok: false, message: 'URL vazia.' };
  if (!selected.length) return { ok: false, message: 'Nenhum arquivo selecionado.' };

  // Prioriza o caminho resolvido pelo renderizador (state.folderDiskPaths), depois o SQLite.
  let baseDir = String(payload.diskPath || '').trim();
  const folderRec = vaultDb.listFolders().find(f => f.id === targetFolderId);
  if (!baseDir && folderRec && folderRec.diskPath) baseDir = folderRec.diskPath;
  let isBaseDir = false;
  try { isBaseDir = !!baseDir && fs.statSync(baseDir).isDirectory(); } catch (_) { isBaseDir = false; }
  if (!isBaseDir) {
    return { ok: false, message: 'Pasta de destino não encontrada no disco. Reconecte a pasta na biblioteca e tente novamente.' };
  }
  if (!isConnectedFolderDir(baseDir, targetFolderId)) {
    return { ok: false, message: 'A pasta de destino precisa estar conectada ao Vault3D.' };
  }
  if (folderRec && folderRec.diskPath !== baseDir) {
    vaultDb.upsertFolder({ ...folderRec, diskPath: baseDir });
  }
  const sub = String(payload.subPath || '').replace(/^\/+|\/+$/g, '').replace(/\.\./g, '');
  const destDir = sub ? path.join(baseDir, sub) : baseDir;
  await fs.promises.mkdir(destDir, { recursive: true });

  const imported = [];
  const errors = [];
  for (const file of selected) {
    try {
      const name = sanitizeFileName(file.name || ('imported.' + (file.typeName || 'stl')));
      let destPath = path.join(destDir, name);
      if (fs.existsSync(destPath)) {
        const ext = path.extname(name);
        const stem = name.slice(0, name.length - ext.length);
        destPath = path.join(destDir, stem + '-' + Date.now() + ext);
      }
      let dl;
      let scadSession = null;
      let downloadUrl = '';
      let sourceFileName = name;
      if (file.typeName === 'scad') {
        const token = String(vaultDb.getSetting('makerworld_token') || '').trim();
        const region = vaultDb.getSetting('makerworld_region') || '';
        const result = await downloadMakerworldScad({
          modelId: file.parentId || payload.modelId,
          designId: file.designId || numericDesignId,
          file: file,
          token,
          region
        });
        await fs.promises.writeFile(destPath, Buffer.from(result.scadText, 'utf8'));
        dl = { size: Buffer.byteLength(result.scadText, 'utf8') };
        if (result.companionFiles && result.companionFiles.length) {
          scadSession = writeScadSession(result.scadText, path.basename(destPath), result.companionFiles, 'mw-import-' + Date.now());
        }
        sourceFileName = result.fileName || name;
        downloadUrl = result.sourceUrl || '';
      } else if (file.source === 'makerworld') {
        downloadUrl = await makerworldDownloadUrl(file.parentId, file.id, file.instanceId);
        dl = await downloadToFile(downloadUrl, destPath);
      } else {
        downloadUrl = await printablesDownloadUrl(file.parentId, file.id);
        dl = await downloadToFile(downloadUrl, destPath);
      }
      const st = fs.statSync(destPath);
      const ext = path.extname(name).toLowerCase().replace('.', '');
      const folderName = folderNameOf(baseDir);
      const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
      const lastModified = Math.round(st.mtimeMs);
      const metaKey = `${ext === '3mf' ? 's4:' : ''}${folderName}:${relPath}:${st.size}:${lastModified}`;
      vaultDb.upsertModel({ key: metaKey, folderName, relPath, name, ext, size: st.size, lastModified });
      // A URL salva como link do modelo é a da página de origem, não o link assinado do CDN
      vaultDb.setCustomLink(metaKey, pageUrl);
      // Baixa a imagem de prévia e grava ao lado do arquivo para vincular ao Modelo
      let thumbPath = null;
      let thumbnailDataUrl = null;
      const previewUrl = String(file.previewUrl || (file.typeName === 'scad' ? payload.previewDataUrl || payload.previewUrl : '') || '');
      if (previewUrl) {
        try {
          const preview = await downloadPreviewSidecar(previewUrl, destPath);
          if (preview) { thumbPath = preview.thumbPath; thumbnailDataUrl = preview.dataUrl; }
        } catch (_) {}
      }
      vaultDb.addImportHistory({ source: file.source, url: pageUrl, modelName: name, folderPath: destPath, status: 'ok', message: '' });
      imported.push({ name, path: destPath, size: dl.size, source: file.source, typeName: ext, thumbnailPath: thumbPath, thumbnailDataUrl, scadSession, customLink: pageUrl, metaKey, folderName, relPath, lastModified, fileName: sourceFileName });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const friendly = file.typeName === 'scad' && /Token MakerWorld\/Bambu inválido|exige o token da conta Bambu Lab/i.test(msg)
        ? msg + ' Use "Selecionar arquivo .scad baixado e vincular" para escolher o .scad baixado no site e ligá-lo à prévia do modelo.'
        : msg;
      vaultDb.addImportHistory({ source: file.source || '', url: pageUrl, modelName: file.name || '', folderPath: destDir, status: 'error', message: friendly });
      errors.push({ name: file.name, message: friendly });
    }
  }
  return { ok: errors.length === 0, imported, errors, destDir };
}

/** Valida o token bearer contra a conta Bambu Cloud (global ou China), sem gravar o token em logs. */
async function testMakerworldToken(candidate) {
  const token = String(candidate == null ? (vaultDb.getSetting('makerworld_token') || '') : candidate).trim();
  if (!token) return { ok: false, status: 0, message: 'Nenhum token informado ou salvo.' };
  const endpoint = '/v1/design-user-service/my/preference';
  let lastStatus = 0;
  for (const host of ['https://api.bambulab.com', 'https://api.bambulab.cn']) {
    try {
      const res = await fetch(host + endpoint, {
        headers: { 'Accept': 'application/json', 'Authorization': 'Bearer ' + token, 'User-Agent': 'Vault3D' },
        redirect: 'follow'
      });
      lastStatus = res.status;
      if (!res.ok) continue;
      const data = await res.json();
      const profile = data.data || data;
      return { ok: true, status: res.status, host, name: profile.name || '', uid: profile.uid || null };
    } catch (err) {
      lastStatus = lastStatus || 0;
    }
  }
  return {
    ok: false,
    status: lastStatus,
    message: 'Token recusado pela Bambu Lab (HTTP ' + (lastStatus || 'erro de rede') + '). ' + MAKERWORLD_TOKEN_HINT
  };
}

function bambuHost(region) {
  return String(region) === 'china' ? 'https://api.bambulab.cn' : 'https://api.bambulab.com';
}

async function bambuLoginRequest(host, endpoint, body) {
  const res = await fetch(host + endpoint, {
    method: 'POST',
    headers: { 'Accept': 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'Vault3D' },
    body: JSON.stringify(body),
    redirect: 'follow'
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 200) }; }
  return { status: res.status, ok: res.ok, data, headers: res.headers };
}

function extractBambuToken(data, headers) {
  if (data && data.accessToken) return String(data.accessToken).trim();
  if (data && data.token) return String(data.token).trim();
  const setCookies = headers && headers.getSetCookie ? headers.getSetCookie() : [];
  for (const c of setCookies) {
    const m = /^\s*token=([^;]+)/.exec(c);
    if (m) { try { return decodeURIComponent(m[1]).trim(); } catch { return m[1].trim(); } }
  }
  return '';
}

async function saveAndVerifyBambuToken(token, fallbackHost) {
  const validated = await testMakerworldToken(token);
  if (!validated.ok) return { ok: false, status: validated.status, message: validated.message };
  vaultDb.setSetting('makerworld_token', String(token).trim());
  vaultDb.setSetting('makerworld_region', validated.host === 'https://api.bambulab.cn' ? 'china' : 'global');
  return { ok: true, name: validated.name, uid: validated.uid, host: validated.host, region: validated.host === 'https://api.bambulab.cn' ? 'china' : 'global' };
}

/** Inicia o login na Bambu Cloud: devolve token direto ou solicita código por e-mail. */
async function bambuLoginStart(payload) {
  const email = String(payload && payload.email || '').trim();
  const password = String(payload && payload.password || '');
  if (!email) return { ok: false, message: 'Informe o e-mail da conta Bambu Lab.' };
  const host = bambuHost(payload && payload.region);
  const region = host === 'https://api.bambulab.cn' ? 'china' : 'global';
  try {
    let loginType = 'verifyCode';
    if (password) {
      const res = await bambuLoginRequest(host, '/v1/user-service/user/login', { account: email, password, apiError: '' });
      const token = extractBambuToken(res.data, res.headers);
      if (res.ok && token) return await saveAndVerifyBambuToken(token, host);
      loginType = res.data.loginType || (res.data.needs_verification ? 'verifyCode' : '');
      if (loginType !== 'verifyCode') {
        if (loginType === 'tfa') {
          return { ok: false, message: 'Sua conta usa verificação em duas etapas por aplicativo (TOTP). Nesse caso, copie o cookie "token" de makerworld.com após entrar e clique em "Testar token".' };
        }
        return { ok: false, message: res.data.error || res.data.message || ('A Bambu Lab recusou o login (HTTP ' + res.status + ').') };
      }
    }
    if (loginType === 'verifyCode') {
      const codeRes = await bambuLoginRequest(host, '/v1/user-service/user/sendemail/code', { email, type: 'codeLogin' });
      if (!codeRes.ok) return { ok: false, message: 'Não foi possível enviar o código de verificação (HTTP ' + codeRes.status + ').' };
      return { ok: true, needsCode: true, email, region, message: 'Código enviado para ' + email + '. Digite o código de 6 dígitos abaixo.' };
    }
    return { ok: false, message: 'Não foi possível iniciar o login na Bambu Lab.' };
  } catch (err) {
    return { ok: false, message: 'Não foi possível contatar a Bambu Lab: ' + (err && err.message ? err.message : String(err)) };
  }
}

/** Confirma o código de 6 dígitos enviado por e-mail e salva o token no SQLite. */
async function bambuLoginVerify(payload) {
  const email = String(payload && payload.email || '').trim();
  const code = String(payload && payload.code || '').trim();
  if (!email || !code) return { ok: false, message: 'Informe o e-mail e o código recebido.' };
  const host = bambuHost(payload && payload.region);
  try {
    const res = await bambuLoginRequest(host, '/v1/user-service/user/login', { account: email, code });
    const token = extractBambuToken(res.data, res.headers);
    if (!res.ok || !token) {
      return { ok: false, message: res.data.error || res.data.message || ('Código recusado pela Bambu Lab (HTTP ' + res.status + ').') };
    }
    return await saveAndVerifyBambuToken(token, host);
  } catch (err) {
    return { ok: false, message: 'Não foi possível contatar a Bambu Lab: ' + (err && err.message ? err.message : String(err)) };
  }
}

async function getImportOptions(url) {
  const u = String(url || '').trim();
  if (!u) throw new Error('Informe uma URL.');
  if (/makerworld\.com/i.test(u)) return await makerworldGetOptions(u);
  if (/printables\.com/i.test(u)) return await printablesGetOptions(u);
  // fallback: try printables pattern
  if (/model\/\d+/.test(u)) return await printablesGetOptions(u);
  throw new Error('URL não suportada. Use links do Printables ou MakerWorld.');
}
// ---- Vault3D SQLite (metadata) ----
ipcMain.handle('db-get-info', async () => { await dbReady; return vaultDb.getInfo(); });
ipcMain.handle('db-export-snapshot', async () => { await dbReady; return vaultDb.exportSnapshot(); });
ipcMain.handle('db-get-settings', async () => { await dbReady; return vaultDb.getPublicSettings(); });
// Única configuração que a janela pode gravar; região da conta e caminho do OpenSCAD ficam no processo principal
const RENDERER_SETTINGS = new Set(['makerworld_token']);
ipcMain.handle('db-set-setting', async (e, key, value) => {
  await dbReady;
  const name = String(key || '');
  if (!RENDERER_SETTINGS.has(name)) return false;
  vaultDb.setSetting(name, value == null ? '' : String(value));
  return true;
});
ipcMain.handle('db-list-folders', async () => { await dbReady; return vaultDb.listFolders(); });
ipcMain.handle('db-upsert-folder', async (e, folder) => { await dbReady; vaultDb.upsertFolder(folder || {}); return true; });
ipcMain.handle('db-delete-folder', async (e, id) => { await dbReady; vaultDb.deleteFolder(String(id||'')); return true; });
ipcMain.handle('db-rename-folder-meta', async (e, oldName, newName) => { await dbReady; vaultDb.renameFolderMeta(String(oldName||''), String(newName||'')); return true; });
ipcMain.handle('db-get-model-meta', async () => { await dbReady; return vaultDb.getAllModelMeta(); });
ipcMain.handle('db-upsert-model', async (e, model) => { await dbReady; vaultDb.upsertModel(model || {}); return true; });
ipcMain.handle('db-set-favorite', async (e, key, isFavorite) => { await dbReady; vaultDb.setFavorite(String(key||''), !!isFavorite); return true; });
ipcMain.handle('db-bulk-set-favorite', async (e, keys, isFavorite) => { await dbReady; return vaultDb.bulkSetFavorite(Array.isArray(keys)?keys:[], !!isFavorite); });
ipcMain.handle('db-set-custom-link', async (e, key, url) => { await dbReady; vaultDb.setCustomLink(String(key||''), url || ''); return true; });
ipcMain.handle('db-set-notes', async (e, key, notes) => { await dbReady; vaultDb.setNotes(String(key||''), notes || ''); return true; });
ipcMain.handle('db-delete-model-meta', async (e, key) => { await dbReady; vaultDb.deleteModelMeta(String(key||'')); return true; });
ipcMain.handle('db-import-legacy', async (e, payload) => { await dbReady; return vaultDb.importLegacy(payload || {}); });
ipcMain.handle('db-has-legacy-import', async () => { await dbReady; return vaultDb.hasLegacyImport(); });
ipcMain.handle('db-add-import-history', async (e, entry) => { await dbReady; vaultDb.addImportHistory(entry || {}); return true; });
ipcMain.handle('db-list-import-history', async (e, limit) => { await dbReady; return vaultDb.listImportHistory(limit || 50); });
ipcMain.handle('import-model-from-url', async (e, payload) => { await dbReady; return await importModelFromUrl(payload || {}); });
ipcMain.handle('import-get-options', async (e, url) => { await dbReady; return await getImportOptions(String(url||'')); });
ipcMain.handle('import-test-token', async (e, candidate) => { await dbReady; return await testMakerworldToken(candidate); });
ipcMain.handle('bambu-login-start', async (e, payload) => { await dbReady; return await bambuLoginStart(payload || {}); });
ipcMain.handle('bambu-login-verify', async (e, payload) => { await dbReady; return await bambuLoginVerify(payload || {}); });

// ---------- Personalização de modelos .scad (OpenSCAD / Parametric Model Maker) ----------
function scadSessionDir(key) {
  const dir = path.join(app.getPath('userData'), 'openscad', 'sessions', sanitizeFileName(key || 'design'));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeScadSession(scadText, fileName, companionFiles, key) {
  const dir = scadSessionDir(key);
  for (const entry of fs.readdirSync(dir)) {
    try { fs.rmSync(path.join(dir, entry), { recursive: true, force: true }); } catch (_) {}
  }
  const finalName = sanitizeFileName(fileName || 'model.scad').replace(/\.scad$/i, '') + '.scad';
  const scadPath = path.join(dir, finalName);
  fs.writeFileSync(scadPath, String(scadText || ''), { encoding: 'utf8' }); // sem BOM
  let companionCount = 0;
  for (const f of (Array.isArray(companionFiles) ? companionFiles : [])) {
    const rel = String(f.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel || rel.includes('..') || rel.includes('__MACOSX/') || rel.length > 200) continue;
    const dest = path.join(dir, rel);
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, f.data);
      companionCount++;
    } catch (_) {}
  }
  return { scadPath, fileName: finalName, companionCount };
}

function collectLocalScadCompanions(scadPath, maxFiles = 120) {
  const dir = path.dirname(scadPath);
  const base = path.basename(scadPath).toLowerCase();
  const files = [];
  function walk(folder, prefix, depth) {
    if (depth > 3 || files.length >= maxFiles) return;
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch (_) { return; }
    for (const entry of entries) {
      if (files.length >= maxFiles) return;
      if (entry.name.startsWith('.')) continue;
      const full = path.join(folder, entry.name);
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) { walk(full, rel, depth + 1); continue; }
      if (!entry.isFile() || rel.toLowerCase() === base) continue;
      if (!/\.(scad|stl|3mf|svg|png|jpg|jpeg|dxf|json|csv|txt|ttf|otf|font|amf|obj|off)$/i.test(entry.name)) continue;
      try {
        const st = fs.statSync(full);
        if (st.size > 25 * 1024 * 1024) continue;
        files.push({ name: rel, data: fs.readFileSync(full) });
      } catch (_) {}
    }
  }
  walk(dir, '', 0);
  return files;
}

/**
 * Executável do OpenSCAD configurado no banco, aceito só se existir e tiver o nome do programa.
 * Vazio faz o findOpenSCAD procurar em OPENSCAD_PATH, nas pastas padrão e no PATH.
 * A janela nunca escolhe o programa a executar.
 */
function resolveOpenScadExe() {
  const configured = String(vaultDb.getSetting('openscad_path') || '').trim();
  if (!configured) return '';
  if (!/^openscad(\.com|\.exe)?$/i.test(path.basename(configured))) return '';
  try { return fs.statSync(configured).isFile() ? configured : ''; } catch (_) { return ''; }
}

ipcMain.handle('openscad-read-scad', async (e, scadPath) => {
  // Modelos .scad de Pastas conectadas ou as cópias de sessão em userData
  if (!guards.isScadFilePath(scadPath) || !(isInsideConnectedFolder(scadPath) || guards.isPathInside(app.getPath('userData'), scadPath))) {
    return { ok: false, error: NOT_IN_LIBRARY };
  }
  try {
    const text = fs.readFileSync(scadPath, 'utf8');
    return { ok: true, text };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('openscad-detect', async (e) => {
  const found = findOpenSCAD(resolveOpenScadExe());
  if (!found) return { found: false, exe: '', version: '' };
  return { found: true, exe: found.exe, version: await getOpenSCADVersion(found.exe) };
});

ipcMain.handle('openscad-download-scad', async (e, payload) => {
  await dbReady;
  const p = payload || {};
  const url = String(p.url || '').trim();
  let modelId = String(p.modelId || '').trim();
  let file = p.file || {};
  // Id numérico do design: obrigatório para a rota de download do .scad
  let designId = String(p.designId || '').trim();
  if (!/^\d+$/.test(designId)) {
    designId = '';
    try { designId = extractMakerWorldModelId(url); } catch (_) {}
  }
  if (!modelId && designId) modelId = designId;
  if (!modelId && url) {
    try { modelId = extractMakerWorldModelId(url); } catch (_) {}
  }
  if (!modelId) return { ok: false, error: 'Não foi possível identificar o modelo MakerWorld.' };
  if (!file.name) file = (p.scadFiles && p.scadFiles[0]) || file;
  const token = String(p.token || (vaultDb.getSetting('makerworld_token') || '')).trim();
  const region = vaultDb.getSetting('makerworld_region') || '';
  const result = await downloadMakerworldScad({ modelId, designId, file, token, region });
  const session = writeScadSession(result.scadText, result.fileName, result.companionFiles, 'mw-' + (designId || modelId));
  return { ok: true, ...session, sourceUrl: url, closedSource: result.closedSource === true };
});

ipcMain.handle('openscad-import-local', async (e, payload) => {
  await dbReady;
  const explicit = payload && payload.scadPath;
  let scadPath = explicit;
  if (!scadPath) {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Abrir arquivo .scad (OpenSCAD)',
      filters: [{ name: 'OpenSCAD (*.scad)', extensions: ['scad'] }],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { canceled: true };
    scadPath = picked.filePaths[0];
  }
  // Caminho explícito (card da biblioteca) só vale para Modelo em Pasta conectada; o diálogo é a escolha do usuário
  if (!guards.isScadFilePath(scadPath) || (explicit && !testMode && !isInsideConnectedFolder(scadPath))) return { ok: false, error: NOT_IN_LIBRARY };
  try {
    const scadText = fs.readFileSync(scadPath, 'utf8');
    const companions = collectLocalScadCompanions(scadPath);
    const session = writeScadSession(scadText, path.basename(scadPath), companions, 'local-' + Date.now());
    return { ok: true, ...session };
  } catch (err) {
    return { ok: false, error: 'Não foi possível ler o arquivo .scad: ' + (err && err.message ? err.message : String(err)) };
  }
});

/**
 * Vincula um arquivo .scad baixado pelo usuário (por exemplo de um modelo protegido)
 * ao Modelo importado: copia o .scad para a Pasta conectada, baixa/anexa a imagem
 * de prévia ao lado dele e grava o link de origem no SQLite.
 */
ipcMain.handle('openscad-link-local', async (e, payload) => {
  await dbReady;
  const p = payload || {};
  let scadPath = String(p.scadPath || '').trim();
  if (!scadPath) {
    const picked = await dialog.showOpenDialog(mainWindow, {
      title: 'Selecionar arquivo .scad baixado para vincular',
      filters: [{ name: 'OpenSCAD (*.scad)', extensions: ['scad'] }],
      properties: ['openFile']
    });
    if (picked.canceled || !picked.filePaths || !picked.filePaths.length) return { canceled: true };
    scadPath = picked.filePaths[0];
  }
  if (!guards.isScadFilePath(scadPath) || (p.scadPath && !isInsideConnectedFolder(scadPath))) return { ok: false, error: NOT_IN_LIBRARY };

  let baseDir = String(p.diskPath || '').trim();
  const folderRec = vaultDb.listFolders().find(f => f.id === p.folderId);
  if (!baseDir && folderRec && folderRec.diskPath) baseDir = folderRec.diskPath;
  if (!isConnectedFolderDir(baseDir, p.folderId)) return { ok: false, error: 'A pasta de destino precisa estar conectada ao Vault3D.' };
  try {
    if (!baseDir || !fs.statSync(baseDir).isDirectory()) {
      return { ok: false, error: 'Pasta de destino não encontrada no disco. Reconecte a pasta e tente novamente.' };
    }
    const text = fs.readFileSync(scadPath, 'utf8');
    const sub = String(p.subPath || '').replace(/^\/+|\/+$/g, '').replace(/\.\./g, '');
    const destDir = sub ? path.join(baseDir, sub) : baseDir;
    await fs.promises.mkdir(destDir, { recursive: true });
    const wanted = sanitizeFileName(p.name || path.basename(scadPath));
    const name = /\.scad$/i.test(wanted) ? wanted : wanted + '.scad';
    let destPath = path.join(destDir, name);
    if (fs.existsSync(destPath)) {
      const ext = path.extname(name);
      const stem = name.slice(0, name.length - ext.length);
      destPath = path.join(destDir, stem + '-' + Date.now() + ext);
    }
    await fs.promises.writeFile(destPath, Buffer.from(text.replace(/^\uFEFF/, ''), 'utf8'));
    const finalName = path.basename(destPath);
    const st = fs.statSync(destPath);
    const folderName = folderNameOf(baseDir);
    const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
    const lastModified = Math.round(st.mtimeMs);
    const metaKey = `${folderName}:${relPath}:${st.size}:${lastModified}`;
    const url = String(p.url || '').trim();
    vaultDb.upsertModel({ key: metaKey, folderName, relPath, name: finalName, ext: 'scad', size: st.size, lastModified });
    if (url && /^https?:\/\//i.test(url)) vaultDb.setCustomLink(metaKey, url);

    let preview = null;
    try {
      preview = await downloadPreviewSidecar(String(p.previewDataUrl || p.previewUrl || ''), destPath);
    } catch (_) {}
    const companions = collectLocalScadCompanions(scadPath);
    const scadSession = writeScadSession(text.replace(/^\uFEFF/, ''), finalName, companions, 'link-' + Date.now());
    // .scad baixado do site de um modelo de código fechado vem sem marcador: resolve
    // designId/unikey pelo link e grava o marcador na sessão e no arquivo da biblioteca
    let closedSource = !!parseClosedSourceMarker(text);
    if (!closedSource && url) {
      const resolved = await resolveClosedSourceFromLink(url, finalName);
      if (resolved) {
        closedSource = true;
        try {
          const marked = closedSourceMarker(resolved.designId, resolved.unikey) + text.replace(/^\uFEFF/, '');
          await fs.promises.writeFile(scadSession.scadPath, marked, 'utf8');
          await fs.promises.writeFile(destPath, marked, 'utf8');
        } catch (_) {}
      }
    }
    const sessionOut = { ...scadSession, closedSource };
    vaultDb.addImportHistory({
      source: 'scad-link', url, modelName: finalName, folderPath: destPath, status: 'ok',
      message: preview ? 'Prévia vinculada ao .scad' : 'Arquivo .scad vinculado (sem prévia)'
    });
    return {
      ok: true,
      imported: [{
        name: finalName, path: destPath, size: st.size, source: 'scad-link', typeName: 'scad',
        thumbnailPath: preview ? preview.thumbPath : null,
        thumbnailDataUrl: preview ? preview.dataUrl : null,
        customLink: url, metaKey: metaKey, relPath: relPath, lastModified: lastModified,
        scadSession: sessionOut
      }],
      scadSession: sessionOut,
      sourceUrl: url
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    vaultDb.addImportHistory({ source: 'scad-link', url: String(p.url || ''), modelName: path.basename(scadPath), folderPath: destDir, status: 'error', message: msg });
    return { ok: false, error: 'Não foi possível vincular o arquivo .scad: ' + msg };
  }
});

/** Lê a imagem de prévia gravada ao lado de um Modelo (<arquivo>.thumb.jpg/png/webp). */
ipcMain.handle('read-model-thumbnail', async (e, payload) => {
  const p = payload || {};
  let thumbPath = String(p.thumbPath || '').trim();
  if (!thumbPath && p.modelPath) {
    const modelPath = String(p.modelPath);
    thumbPath = ['.thumb.jpg', '.thumb.png', '.thumb.webp']
      .map(ext => modelPath + ext)
      .find(candidate => fs.existsSync(candidate)) || '';
  }
  if (!thumbPath || !path.isAbsolute(thumbPath) || !/\.thumb\.(jpe?g|png|webp)$/i.test(thumbPath)) {
    return { ok: false };
  }
  const allowedDirs = [...vaultDb.listFolders().map(f => f.diskPath).filter(Boolean), app.getPath('userData')];
  const insideAllowed = allowedDirs.some(dir => {
    const rel = path.relative(path.resolve(dir), path.resolve(thumbPath));
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
  if (!insideAllowed) return { ok: false };
  try {
    const buf = await fs.promises.readFile(thumbPath);
    return { ok: true, dataUrl: 'data:' + imageMimeFromName(thumbPath) + ';base64,' + buf.toString('base64') };
  } catch (_) {
    return { ok: false };
  }
});

/**
 * Resolve designId/unikey de um modelo de código fechado a partir do link do
 * MakerWorld (para arquivos baixados do site, que vêm sem o marcador do Vault3D).
 * Grava o marcador na cópia de sessão para as próximas renderizações serem diretas.
 */
async function resolveClosedSourceFromLink(sourceUrl, fileName, allowUnprotected = false) {
  const url = String(sourceUrl || '');
  if (!/makerworld\.com/i.test(url)) return null;
  let numericId = '';
  try { numericId = extractMakerWorldModelId(url); } catch (_) {}
  if (!/^\d+$/.test(String(numericId || ''))) return null;
  let design;
  try {
    const data = await fetchJson('https://api.bambulab.com/v1/design-service/design/' + numericId, { 'User-Agent': 'Vault3D' });
    design = data.data || data;
  } catch (_) { return null; }
  const scadFiles = findScadFiles(design);
  if (!scadFiles.length) return null;
  const wanted = String(fileName || '').toLowerCase();
  const entry = scadFiles.find(f => String(f.name).toLowerCase() === wanted) || scadFiles[0];
  // No caminho normal só assume código fechado quando a API marca protected; no fallback
  // de "top level object is empty" qualquer .scad com unikey pode ser de código fechado.
  if (!entry || !entry.unikey || (!allowUnprotected && entry.protected !== true)) return null;
  return { designId: numericId, unikey: entry.unikey };
}

ipcMain.handle('openscad-render', async (e, payload) => {
  await dbReady;
  const p = payload || {};
  // Só renderiza as cópias de sessão que o próprio processo principal gravou em userData
  if (!guards.isScadFilePath(p.scadPath) || !guards.isPathInside(openScadDir('sessions'), p.scadPath)) return { ok: false, error: 'Caminho de arquivo .scad inválido.' };
  const renderId = sanitizeFileName(p.renderId || ('r-' + Date.now() + '-' + Math.random().toString(36).slice(2))).replace(/[^A-Za-z0-9_-]/g, '');
  const ext = String(p.format || '3mf').toLowerCase() === 'stl' ? 'stl' : '3mf';

  // Modelos de código fechado do MakerWorld: o .scad só traz parâmetros (nem o site
  // entrega a geometria). A renderização acontece no servidor do MakerWorld, igual
  // à tela "Personalizar" do site, e o resultado é sempre STL.
  let scadText = '';
  try { scadText = await fs.promises.readFile(p.scadPath, 'utf8'); } catch (_) {}
  let closed = scadText ? parseClosedSourceMarker(scadText) : null;
  if (!closed && p.sourceUrl) {
    closed = await resolveClosedSourceFromLink(p.sourceUrl, p.fileName);
    if (closed) {
      try { await fs.promises.writeFile(p.scadPath, closedSourceMarker(closed.designId, closed.unikey) + scadText, 'utf8'); } catch (_) {}
    }
  }
  if (closed) {
    const stlPath = path.join(app.getPath('userData'), 'openscad', 'renders', `${renderId}.stl`);
    try {
      const remote = await renderMakerworldScad({
        designId: closed.designId,
        unikey: closed.unikey,
        token: String(vaultDb.getSetting('makerworld_token') || '').trim(),
        region: vaultDb.getSetting('makerworld_region') || '',
        scadText: stripClosedSourceMarker(scadText),
        overridesText: p.overridesText
      });
      await fs.promises.mkdir(path.dirname(stlPath), { recursive: true });
      await fs.promises.writeFile(stlPath, remote.buffer);
      return { ok: true, outputPath: stlPath, size: remote.buffer.length, log: remote.log, renderId, remote: true, format: 'stl' };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  }

  const outputPath = path.join(app.getPath('userData'), 'openscad', 'renders', `${renderId}.${ext}`);
  let result = await runOpenSCAD({
    scadPath: p.scadPath,
    overridesText: p.overridesText,
    outputPath,
    format: ext,
    timeoutMs: p.timeoutMs,
    renderId,
    exePath: resolveOpenScadExe()
  });
  // Render local sem geometria (bloco só de parâmetros) + link do MakerWorld:
  // provavelmente é um modelo de código fechado baixado do site — tenta no servidor.
  if (!result.ok && p.sourceUrl && /top level object is empty|não gerou geometria/i.test(String(result.error || ''))) {
    const resolved = await resolveClosedSourceFromLink(p.sourceUrl, p.fileName, true);
    if (resolved) {
      try {
        await fs.promises.writeFile(p.scadPath, closedSourceMarker(resolved.designId, resolved.unikey) + stripClosedSourceMarker(scadText), 'utf8');
        const remote = await renderMakerworldScad({
          designId: resolved.designId,
          unikey: resolved.unikey,
          token: String(vaultDb.getSetting('makerworld_token') || '').trim(),
          region: vaultDb.getSetting('makerworld_region') || '',
          scadText: stripClosedSourceMarker(scadText),
          overridesText: p.overridesText
        });
        const stlPath = path.join(app.getPath('userData'), 'openscad', 'renders', `${renderId}.stl`);
        await fs.promises.mkdir(path.dirname(stlPath), { recursive: true });
        await fs.promises.writeFile(stlPath, remote.buffer);
        return { ok: true, outputPath: stlPath, size: remote.buffer.length, log: remote.log, renderId, remote: true, format: 'stl' };
      } catch (remoteErr) {
        // Mantém o erro local, mas informa por que a renderização remota não funcionou
        const remoteMsg = remoteErr && remoteErr.message ? remoteErr.message : String(remoteErr);
        return { ...result, error: result.error + '\nTentativa no servidor do MakerWorld: ' + remoteMsg };
      }
    }
  }
  if (!result.ok) {
    // .scad só com parâmetros (código fechado do MakerWorld) sem link/resolução disponível:
    // explica o motivo em vez de mostrar apenas as linhas de cache do OpenSCAD.
    if (/top level object is empty/i.test(String(result.error || ''))) {
      return {
        ...result,
        error: 'Este .scad não contém geometria (modelo de código fechado do MakerWorld: o arquivo traz só os parâmetros). ' +
          'Abra pelo botão "Personalizar (.scad)" na tela Importar URL com a conta Bambu Lab conectada, ou vincule o link da página do modelo. ' +
          'Detalhe do OpenSCAD: ' + result.error
      };
    }
    return result;
  }
  return { ok: true, outputPath, size: result.size, log: result.log, exe: result.exe, renderId };
});

ipcMain.handle('openscad-abort', async (e, renderId) => { abortRender(String(renderId || '')); return true; });

ipcMain.handle('openscad-open-editor', async (e, payload) => {
  const exePath = resolveOpenScadExe();
  const scadPath = (payload && payload.scadPath) || '';
  if (!guards.isScadFilePath(scadPath) || !guards.isPathInside(openScadDir('sessions'), scadPath)) return { ok: false, error: 'Arquivo .scad inválido.' };
  const ok = openInOpenSCAD(scadPath, exePath);
  return { ok, error: ok ? '' : 'OpenSCAD não encontrado para abrir o editor.' };
});

ipcMain.handle('openscad-save-model', async (e, payload) => {
  await dbReady;
  const p = payload || {};
  const renderPath = String(p.renderPath || '');
  // Só salva o que o próprio processo principal renderizou em userData/openscad/renders
  if (!guards.isModelFilePath(renderPath) || !guards.isPathInside(openScadDir('renders'), renderPath)) return { ok: false, message: 'Arquivo renderizado inválido.' };
  const name = String(p.fileName || '').trim();
  if (!guards.isValidModelFileName(name)) return { ok: false, message: 'Nome de arquivo inválido (use .stl ou .3mf).' };
  if (!/\.(stl|3mf)$/i.test(name)) return { ok: false, message: 'O arquivo salvo deve terminar em .stl ou .3mf.' };
  let baseDir = String(p.diskPath || '').trim();
  const folderRec = vaultDb.listFolders().find(f => f.id === p.folderId);
  if (!baseDir && folderRec && folderRec.diskPath) baseDir = folderRec.diskPath;
  let isBaseDir = false;
  try { isBaseDir = !!baseDir && fs.statSync(baseDir).isDirectory(); } catch (_) { isBaseDir = false; }
  if (!isBaseDir) return { ok: false, message: 'Pasta de destino não encontrada no disco. Reconecte a pasta na biblioteca.' };
  if (!isConnectedFolderDir(baseDir, p.folderId)) return { ok: false, message: 'A pasta de destino precisa estar conectada ao Vault3D.' };
  if (folderRec && folderRec.diskPath !== baseDir) vaultDb.upsertFolder({ ...folderRec, diskPath: baseDir });
  const sub = String(p.subPath || '').replace(/^\/+|\/+$/g, '').replace(/\.\./g, '');
  const destDir = sub ? path.join(baseDir, sub) : baseDir;
  try {
    await fs.promises.mkdir(destDir, { recursive: true });
    let destPath = path.join(destDir, name);
    if (fs.existsSync(destPath)) {
      const ext = path.extname(name);
      const stem = name.slice(0, name.length - ext.length);
      destPath = path.join(destDir, stem + '-' + Date.now() + ext);
    }
    await fs.promises.copyFile(renderPath, destPath);
    const finalName = path.basename(destPath);
    const st = fs.statSync(destPath);
    const ext = path.extname(finalName).toLowerCase().replace('.', '');
    const folderName = folderNameOf(baseDir);
    const relPath = path.relative(baseDir, destPath).replace(/\\/g, '/');
    const lastModified = Math.round(st.mtimeMs);
    const metaKey = `${ext === '3mf' ? 's4:' : ''}${folderName}:${relPath}:${st.size}:${lastModified}`;
    const url = String(p.customLink || '').trim();
    vaultDb.upsertModel({ key: metaKey, folderName, relPath, name: finalName, ext, size: st.size, lastModified });
    if (url && /^https?:\/\//i.test(url)) vaultDb.setCustomLink(metaKey, url);
    vaultDb.addImportHistory({ source: 'openscad', url, modelName: finalName, folderPath: destPath, status: 'ok', message: '' });
    return {
      ok: true,
      path: destPath,
      imported: [{ name: finalName, path: destPath, size: st.size, source: 'openscad', customLink: url, metaKey, folderName, relPath, lastModified }]
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    vaultDb.addImportHistory({ source: 'openscad', url: String(p.customLink || ''), modelName: name, folderPath: destDir, status: 'error', message: msg });
    return { ok: false, message: msg };
  }
});

/** Compara versões semver (1.7.9 < 1.7.10 < 1.8.0); true só quando "candidate" é mais nova */
function isNewerVersion(candidate, current) {
  const parse = (v) => String(v || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

// 2. Forçar verificação de atualizações (sem reiniciar o aplicativo)
let updateCheckPromise = null;
ipcMain.handle('check-for-updates', async () => {
  if (!app.isPackaged) {
    return { success: false, devMode: true, message: 'Auto-update desativado em ambiente de desenvolvimento local.' };
  }
  try {
    // Evita duas verificações simultâneas se o botão for clicado repetidamente
    if (!updateCheckPromise) updateCheckPromise = autoUpdater.checkForUpdates();
    const result = await updateCheckPromise;
    const availableVersion = result && result.updateInfo && result.updateInfo.version;
    const available = !!availableVersion && isNewerVersion(availableVersion, app.getVersion());
    // O retorno de um ipcMain.handle atravessa o structured clone: só dados simples
    // (string, número, booleano, objeto plano). O `result` do electron-updater traz um
    // CancellationToken com Promise dentro — não pode ser clonado, e devolvê-lo fazia o
    // invoke rejeitar com "An object could not be cloned" enquanto a atualização era
    // baixada em segundo plano. A tela não usa esse objeto; ele fica aqui no processo
    // principal, de onde nunca deveria ter saído.
    return {
      success: true,
      available,
      currentVersion: app.getVersion(),
      availableVersion: availableVersion || app.getVersion(),
      message: available
        ? `Nova versão ${availableVersion} encontrada! O download começou automaticamente.`
        : `Você já está na versão mais recente (${app.getVersion()}).`
    };
  } catch (err) {
    return { success: false, message: err && err.message ? err.message : 'Falha ao verificar atualização.' };
  } finally {
    updateCheckPromise = null;
  }
});

// 3. Reiniciar o app e aplicar a atualização baixada
ipcMain.handle('restart-and-install-update', () => {
  // Instalação silenciosa (sem o assistente do Windows) e reabre o app ao terminar
  autoUpdater.quitAndInstall(true, true);
});

// 4. Abrir no Windows Explorer
ipcMain.handle('open-in-explorer', async (event, targetPath) => {
  if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath)) return false;
  // Só pastas conectadas ou a pasta de dados do app (evita abrir caminhos arbitrários, inclusive de rede)
  if (!isInsideConnectedFolder(targetPath, true) && !guards.isPathInside(app.getPath('userData'), targetPath, true)) return false;
  try {
    if (fs.existsSync(targetPath)) {
      const stat = fs.statSync(targetPath);
      if (stat.isFile()) {
        shell.showItemInFolder(targetPath);
      } else {
        shell.openPath(targetPath);
      }
      return true;
    }
  } catch (e) {
    console.warn('Erro ao abrir no Explorer:', e);
  }
  return false;
});

/** Nome da pasta; na raiz de um disco (pendrive, HD externo) o nome é a própria letra, ex.: "E:" */
function folderNameOf(folderPath) {
  return path.basename(folderPath) || folderPath.replace(/[\\/]+$/, '');
}

// Registros antigos da biblioteca guardavam só o nome da pasta: procura nos lugares comuns
function findFolderByName(folderName) {
  const home = app.getPath('home');
  const candidateRoots = [
    path.join(home, 'Downloads', folderName),
    path.join(home, 'Desktop', folderName),
    path.join(home, 'Documents', folderName),
    path.join(home, '3D Objects', folderName),
    path.join(home, folderName),
    ...['C', 'D', 'E', 'F', 'G'].map(letter => `${letter}:\\${folderName}`)
  ];

  // Só aceita o palpite quando existe exatamente uma pasta com esse nome:
  // com duas pastas iguais em lugares diferentes não dá para saber qual é a certa.
  const matches = candidateRoots.filter(root => {
    try {
      return fs.statSync(root).isDirectory();
    } catch (_) {
      return false;
    }
  });
  return matches.length === 1 ? matches[0] : null;
}

// Varredura recursiva nativa ultrarrápida com Node.js fs
const MODEL_BACKUP_DIR = '.vault3d-backups';

function getModelBackupDir(modelPath) {
  return path.join(path.dirname(modelPath), MODEL_BACKUP_DIR);
}

function getModelBackupPath(modelPath) {
  return path.join(getModelBackupDir(modelPath), path.basename(modelPath));
}

async function statIfExists(filePath) {
  try { return await fs.promises.stat(filePath); } catch (_) { return null; }
}

async function getModelBackupInfo(modelPath) {
  if (!guards.isModelFilePath(modelPath)) return null;
  const backupPath = getModelBackupPath(modelPath);
  const st = await statIfExists(backupPath);
  if (!st || !st.isFile()) return { hasBackup: false, backupPath, backupSize: 0, backupLastModified: 0 };
  return { hasBackup: true, backupPath, backupSize: st.size, backupLastModified: Math.round(st.mtimeMs) };
}

async function moveBackupWithModel(oldModelPath, newModelPath) {
  if (!guards.isModelFilePath(oldModelPath) || !guards.isModelFilePath(newModelPath)) return { moved: false, reason: 'invalid-path' };
  const oldBackup = getModelBackupPath(oldModelPath);
  const oldStat = await statIfExists(oldBackup);
  if (!oldStat || !oldStat.isFile()) return { moved: false, reason: 'no-backup' };
  const newBackupDir = getModelBackupDir(newModelPath);
  const newBackup = getModelBackupPath(newModelPath);
  await fs.promises.mkdir(newBackupDir, { recursive: true });
  if (oldBackup.toLowerCase() === newBackup.toLowerCase()) return { moved: false, reason: 'same-path', backupPath: newBackup };
  if (fs.existsSync(newBackup)) return { moved: false, reason: 'dest-exists', backupPath: newBackup };
  try {
    await fs.promises.rename(oldBackup, newBackup);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await moveFileAcrossDrives(oldBackup, newBackup);
  }
  return { moved: true, backupPath: newBackup };
}

async function scanDirectoryDiskRecursive(dirPath, rootPath = dirPath) {
  let files = [];
  let dirs = [];
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        // Pastas internas/ocultas (incluindo .vault3d-backups) nunca aparecem como categorias
        if (entry.name.startsWith('.') || entry.name.toLowerCase() === MODEL_BACKUP_DIR.toLowerCase()) continue;
        dirs.push(path.relative(rootPath, fullPath).replace(/\\/g, '/'));
        const sub = await scanDirectoryDiskRecursive(fullPath, rootPath);
        files = files.concat(sub.files);
        dirs = dirs.concat(sub.dirs);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase().replace('.', '');
        if (ext === 'stl' || ext === '3mf' || ext === 'svg' || ext === 'scad') {
          const stats = await fs.promises.stat(fullPath);
          const relPath = path.relative(rootPath, fullPath).replace(/\\/g, '/');
          files.push({
            name: entry.name,
            path: relPath,
            size: stats.size,
            lastModified: Math.round(stats.mtimeMs),
            type: ext,
            fullDiskPath: fullPath
          });
        }
      }
    }
  } catch (err) {
    console.warn(`Erro ao ler pasta ${dirPath}:`, err);
  }
  return { files, dirs };
}

// 5.1. Varredura nativa completa de pasta no disco
ipcMain.handle('scan-folder-disk', async (event, targetPathOrName) => {
  if (!targetPathOrName) return { success: false, message: 'Caminho não fornecido' };

  let targetFolder = targetPathOrName;
  if (!path.isAbsolute(targetFolder)) {
    targetFolder = findFolderByName(targetPathOrName);
  }
  if (!targetFolder || !fs.existsSync(targetFolder)) {
    return { success: false, message: 'Pasta não encontrada no disco' };
  }

  try {
    const stat = await fs.promises.stat(targetFolder);
    if (!stat.isDirectory()) {
      return { success: false, notFolder: true, message: 'O caminho não é uma pasta' };
    }
    const { files, dirs } = await scanDirectoryDiskRecursive(targetFolder, targetFolder);
    return {
      success: true,
      folderPath: targetFolder,
      folderName: folderNameOf(targetFolder),
      files,
      dirs
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

// 5.2. Leitura nativa de arquivo no disco
ipcMain.handle('read-file', async (event, filePath) => {
  // Pastas conectadas e as prévias STL/3MF que o próprio personalizador renderizou em userData
  if (!guards.isModelFilePath(filePath) || !(isInsideConnectedFolder(filePath) || guards.isPathInside(openScadDir('renders'), filePath))) {
    throw new Error('Apenas arquivos STL, 3MF, SVG e SCAD podem ser lidos');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error('Arquivo não encontrado: ' + filePath);
  }
  return await fs.promises.readFile(filePath);
});

// 5.3. Leitura nativa de fatia/chunk de arquivo no disco
ipcMain.handle('read-file-chunk', async (event, { filePath, start, length } = {}) => {
  if (!guards.isModelFilePath(filePath) || !isInsideConnectedFolder(filePath) || !guards.isValidChunkRequest(start, length)) {
    throw new Error('Leitura de arquivo inválida');
  }
  if (!fs.existsSync(filePath)) {
    throw new Error('Arquivo não encontrado: ' + filePath);
  }
  let fileHandle = null;
  try {
    fileHandle = await fs.promises.open(filePath, 'r');
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await fileHandle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead);
  } finally {
    if (fileHandle) await fileHandle.close();
  }
});

// 5.4. Diálogo nativo do Windows para seleção de pasta
ipcMain.handle('select-folder-dialog', async (event, defaultPath) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Selecionar Pasta de Modelos 3D',
    defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined,
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { canceled: true };
  }
  return { canceled: false, folderPath: result.filePaths[0] };
});

// 6. Abrir arquivo 3D no Fatiador: o escolhido no menu do card ou o padrão do usuário.
// Sem fatiador escolhido, usa o programa associado pelo Windows (comportamento original).
ipcMain.handle('open-in-slicer', async (event, targetPath, slicerId) => {
  // Só arquivos 3D: assim o "abrir com o programa padrão" nunca executa outro tipo de arquivo
  if (!guards.isModelFilePath(targetPath)) return { success: false, message: 'Apenas arquivos STL, 3MF e SVG podem ser abertos no fatiador' };
  try {
    if (!fs.existsSync(targetPath)) {
      return { success: false, message: 'Arquivo não encontrado no disco local' };
    }
    const { slicer, reason } = await slicers.resolveSlicerFor(targetPath, slicerId);
    const isSvg = /\.svg$/i.test(targetPath);
    if (reason === 'no-svg-slicer') {
      return { success: false, reason, message: 'Nenhum fatiador instalado abre SVG' };
    }
    if (slicer && slicer.exePath) {
      try {
        const child = spawn(slicer.exePath, [targetPath], {
          detached: true,
          stdio: 'ignore',
          cwd: path.dirname(slicer.exePath),
          windowsHide: false
        });
        child.on('error', (err) => console.warn('Erro ao iniciar o fatiador:', err));
        child.unref();
        return { success: true, slicerId: slicer.id, slicerName: slicer.name, reason };
      } catch (err) {
        console.warn('Falha ao iniciar o fatiador escolhido, usando o padrão do Windows:', err);
      }
    }
    // O programa padrão do Windows para .svg é o navegador ou um editor, nunca um fatiador
    if (isSvg) return { success: false, message: 'Não foi possível abrir o SVG no fatiador' };
    const errorMsg = await shell.openPath(targetPath);
    if (errorMsg) {
      return { success: false, message: errorMsg };
    }
    return { success: true, slicerId: 'system', slicerName: null, reason: 'system' };
  } catch (e) {
    console.warn('Erro ao abrir no fatiador:', e);
    return { success: false, message: e.message };
  }
});

// 6b. Fatiadores instalados e fatiador padrão
// Cada fatiador vem com o ícone do próprio programa instalado, para o botão mostrar a marca.
const slicerIconCache = new Map();
async function getSlicerIcon(slicer) {
  const cacheKey = slicer.iconPath || slicer.exePath;
  if (!cacheKey) return null;
  if (slicerIconCache.has(cacheKey)) return slicerIconCache.get(cacheKey);
  let url = null;
  try {
    if (slicer.iconPath) {
      // Logo da marca guardado na pasta do fatiador (quando o .exe não tem ícone próprio)
      const img = nativeImage.createFromPath(slicer.iconPath);
      if (img && !img.isEmpty()) url = img.resize({ width: 32, height: 32, quality: 'best' }).toDataURL();
    }
    if (!url && slicer.exePath) {
      const img = await app.getFileIcon(slicer.exePath, { size: 'normal' });
      if (img && !img.isEmpty()) url = img.toDataURL();
    }
  } catch (e) {
    console.warn('Ícone do fatiador indisponível:', cacheKey, e.message);
  }
  slicerIconCache.set(cacheKey, url);
  return url;
}

async function listSlicersWithIcons(force) {
  const res = await slicers.listSlicers(Boolean(force));
  res.slicers = await Promise.all(res.slicers.map(async (s) => ({ ...s, iconUrl: await getSlicerIcon(s) })));
  return res;
}

ipcMain.handle('list-slicers', async (event, force) => {
  try {
    return { success: true, ...(await listSlicersWithIcons(force)) };
  } catch (e) {
    console.warn('Erro ao listar fatiadores:', e);
    return { success: false, message: e.message, slicers: [], defaultId: slicers.SYSTEM_ID };
  }
});

ipcMain.handle('set-slicer-prefs', async (event, prefs) => {
  slicers.setPrefs(prefs || {});
  return { success: true, ...(await listSlicersWithIcons()) };
});

ipcMain.handle('add-custom-slicer', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Escolha o programa do fatiador',
    properties: ['openFile'],
    filters: [{ name: 'Programas', extensions: ['exe'] }]
  });
  if (result.canceled || !result.filePaths || !result.filePaths[0]) {
    return { success: false, canceled: true };
  }
  const entry = slicers.addCustom(result.filePaths[0]);
  return { success: Boolean(entry), added: entry, ...(await listSlicersWithIcons()) };
});

ipcMain.handle('remove-custom-slicer', async (event, id) => {
  slicers.removeCustom(id);
  return { success: true, ...(await listSlicersWithIcons()) };
});

// 7. Renomear arquivo diretamente no disco (Windows)
ipcMain.handle('rename-file', async (event, { oldPath, newName } = {}) => {
  if (!guards.isModelFilePath(oldPath) || !guards.isValidModelFileName(newName)) {
    return { success: false, message: 'Nome inválido: use só letras, números e a extensão .stl, .3mf ou .svg' };
  }
  if (!isInsideConnectedFolder(oldPath)) return { success: false, message: NOT_IN_LIBRARY };
  if (!fs.existsSync(oldPath)) {
    return { success: false, message: 'Arquivo original não encontrado no disco' };
  }
  try {
    const dir = path.dirname(oldPath);
    const newPath = path.join(dir, newName);
    // Mudar só maiúsculas/minúsculas é permitido (no Windows o "existe" seria o próprio arquivo)
    if (fs.existsSync(newPath) && newPath.toLowerCase() !== oldPath.toLowerCase()) {
      return { success: false, message: 'Já existe um arquivo com esse nome nesta pasta' };
    }
    await fs.promises.rename(oldPath, newPath);
    let backupSync = null;
    try {
      backupSync = await moveBackupWithModel(oldPath, newPath);
    } catch (backupErr) {
      console.warn('Falha ao sincronizar backup ao renomear:', backupErr);
      backupSync = { moved: false, reason: 'error', message: backupErr.message };
    }
    return { success: true, newPath, backupSync };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

// 7.0 Categorias (subpastas no disco dentro de uma Pasta conectada)

/** Caminhos no disco das Pastas conectadas registradas no SQLite */
function connectedFolderPaths() {
  try { return vaultDb.listFolders().map(f => f.diskPath).filter(Boolean); } catch (_) { return []; }
}

// O app só lê, move, renomeia e apaga Modelos que estão dentro de uma Pasta conectada:
// a janela nunca recebe um caminho arbitrário do disco como permitido.
const NOT_IN_LIBRARY = 'Este arquivo não está em uma pasta conectada do Vault3D.';
function isInsideConnectedFolder(candidate, allowRoot = false) {
  return guards.isPathInsideAny(connectedFolderPaths(), candidate, allowRoot);
}

/** Pasta de destino de importação/salvamento: precisa ser a Pasta conectada com este id */
function isConnectedFolderDir(dir, folderId) {
  if (typeof dir !== 'string' || !dir) return false;
  try {
    const rec = vaultDb.listFolders().find(f => f.id === folderId);
    if (!rec) return false;
    // Registro antigo sem caminho no disco: o processo principal grava o caminho informado
    return !rec.diskPath || guards.isSamePath(rec.diskPath, dir);
  } catch (_) {
    return false;
  }
}

/** Pasta de trabalho do OpenSCAD dentro de userData (sessões .scad e prévias renderizadas) */
const openScadDir = (sub) => path.join(app.getPath('userData'), 'openscad', sub);

function resolveCategoryPath(rootPath, relativePath) {
  if (typeof rootPath !== 'string' || !path.isAbsolute(rootPath) || !guards.isValidCategoryRelativePath(relativePath)) {
    return null;
  }
  const root = path.resolve(rootPath);
  // Categorias só existem dentro de Pastas conectadas
  if (!guards.isPathInsideAny(connectedFolderPaths(), root, true)) return null;
  const target = path.resolve(root, relativePath);
  // Nunca deixa sair da Pasta conectada
  if (!target.toLowerCase().startsWith(root.toLowerCase() + path.sep)) return null;
  return { root, target };
}

ipcMain.handle('create-category', async (event, { rootPath, relativePath } = {}) => {
  const resolved = resolveCategoryPath(rootPath, relativePath);
  if (!resolved) return { success: false, message: 'Nome de categoria inválido' };
  const { root, target } = resolved;
  if (!fs.existsSync(root)) return { success: false, message: 'Pasta conectada não encontrada no disco' };
  if (fs.existsSync(target)) return { success: false, message: 'Já existe uma categoria com esse nome' };
  try {
    // Sem recursive: a categoria pai precisa existir
    await fs.promises.mkdir(target);
    return { success: true, path: target };
  } catch (err) {
    return { success: false, message: err.code === 'ENOENT' ? 'A categoria pai não existe no disco' : err.message };
  }
});

ipcMain.handle('rename-category', async (event, { rootPath, relativePath, newName } = {}) => {
  const resolved = resolveCategoryPath(rootPath, relativePath);
  if (!resolved || !guards.isValidCategoryName(newName)) {
    return { success: false, message: 'Nome de categoria inválido: use letras, números e espaços (sem \\ / : * ? " < > |)' };
  }
  const { target } = resolved;
  const newPath = path.join(path.dirname(target), newName);
  if (!fs.existsSync(target)) return { success: false, message: 'Categoria não encontrada no disco' };
  if (newPath.toLowerCase() !== target.toLowerCase() && fs.existsSync(newPath)) {
    return { success: false, message: 'Já existe uma categoria com esse nome' };
  }
  try {
    await fs.promises.rename(target, newPath);
    return { success: true, newPath };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

ipcMain.handle('remove-category', async (event, { rootPath, relativePath } = {}) => {
  const resolved = resolveCategoryPath(rootPath, relativePath);
  if (!resolved) return { success: false, message: 'Categoria inválida' };
  const { target } = resolved;
  if (!fs.existsSync(target)) return { success: false, message: 'Categoria não encontrada no disco' };
  try {
    // rmdir só remove pastas vazias: nenhum modelo é apagado
    await fs.promises.rmdir(target);
    return { success: true };
  } catch (err) {
    return { success: false, message: err.code === 'ENOTEMPTY' ? 'A categoria ainda contém arquivos ou subcategorias' : err.message };
  }
});

// 7.1 Hash SHA-256 do arquivo inteiro (confirma cópias idênticas antes de excluir duplicados)
ipcMain.handle('hash-file', async (event, filePath) => {
  if (!guards.isModelFilePath(filePath) || !isInsideConnectedFolder(filePath) || !fs.existsSync(filePath)) return null;
  return new Promise((resolve) => {
    const hash = require('crypto').createHash('sha256');
    fs.createReadStream(filePath)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', () => resolve(null));
  });
});

// 7.1 Mover arquivos 3D para a Lixeira do Windows (pode ser desfeito pela própria Lixeira)
ipcMain.handle('trash-files', async (event, filePaths) => {
  const list = Array.isArray(filePaths) ? filePaths : [];
  const results = [];
  for (const filePath of list) {
    if (!guards.isModelFilePath(filePath)) {
      results.push({ path: filePath, success: false, message: 'Apenas arquivos STL, 3MF e SVG podem ser excluídos' });
      continue;
    }
    if (!isInsideConnectedFolder(filePath)) {
      results.push({ path: filePath, success: false, message: NOT_IN_LIBRARY });
      continue;
    }
    if (!fs.existsSync(filePath)) {
      // Já não está no disco: tratamos como excluído para limpar a biblioteca
      results.push({ path: filePath, success: true, missing: true });
      continue;
    }
    try {
      await shell.trashItem(path.normalize(filePath));
      results.push({ path: filePath, success: true });
    } catch (err) {
      results.push({ path: filePath, success: false, message: err.message });
    }
  }
  return results;
});

// 7.2 Mover arquivos 3D entre as pastas conectadas (nunca sobrescreve um arquivo existente)
function nextFreeName(dir, fileName) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} (${n})${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
  return null;
}

async function moveFileAcrossDrives(from, to) {
  // Outra unidade: copia, confere o tamanho e só então apaga o original
  await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
  try {
    const [src, dst] = await Promise.all([fs.promises.stat(from), fs.promises.stat(to)]);
    if (src.size !== dst.size) throw new Error('A cópia ficou incompleta');
  } catch (err) {
    await fs.promises.unlink(to).catch(() => {});
    throw err;
  }
  await fs.promises.unlink(from);
}

ipcMain.handle('move-files', async (event, { items, onConflict } = {}) => {
  const list = Array.isArray(items) ? items : [];
  const results = [];
  for (const item of list) {
    const from = item && typeof item.from === 'string' ? path.normalize(item.from) : '';
    const toDir = item && typeof item.toDir === 'string' ? path.normalize(item.toDir) : '';
    const wanted = item && typeof item.newName === 'string' && item.newName ? item.newName : path.basename(from);
    const result = { from: item && item.from, success: false };
    results.push(result);

    if (!guards.isModelFilePath(from) || !guards.isValidModelFileName(wanted)) {
      result.message = 'Apenas arquivos STL, 3MF e SVG podem ser movidos';
      continue;
    }
    if (!isInsideConnectedFolder(from)) {
      result.message = NOT_IN_LIBRARY;
      continue;
    }
    if (!toDir || !path.isAbsolute(toDir)) {
      result.message = 'Pasta de destino inválida';
      continue;
    }
    if (!isInsideConnectedFolder(toDir, true)) {
      result.message = 'A pasta de destino precisa ser uma pasta conectada do Vault3D.';
      continue;
    }
    if (!fs.existsSync(from)) {
      result.message = 'Arquivo não encontrado no disco';
      continue;
    }
    try {
      await fs.promises.mkdir(toDir, { recursive: true });
      let newName = wanted;
      let to = path.join(toDir, newName);
      if (to.toLowerCase() === from.toLowerCase()) {
        result.message = 'O arquivo já está nessa pasta';
        continue;
      }
      if (fs.existsSync(to)) {
        if (onConflict !== 'rename') {
          result.skipped = true;
          result.message = 'Já existe um arquivo com esse nome no destino';
          continue;
        }
        newName = nextFreeName(toDir, wanted);
        if (!newName) {
          result.message = 'Não foi possível encontrar um nome livre no destino';
          continue;
        }
        to = path.join(toDir, newName);
      }
      try {
        await fs.promises.rename(from, to);
      } catch (err) {
        if (err.code !== 'EXDEV') throw err;
        await moveFileAcrossDrives(from, to);
      }
      const stats = await fs.promises.stat(to);
      let backupSync = null;
      try {
        backupSync = await moveBackupWithModel(from, to);
      } catch (backupErr) {
        console.warn('Falha ao sincronizar backup ao mover:', backupErr);
        backupSync = { moved: false, reason: 'error', message: backupErr.message };
      }
      Object.assign(result, {
        success: true,
        newPath: to,
        newName,
        size: stats.size,
        lastModified: Math.round(stats.mtimeMs),
        backupSync
      });
    } catch (err) {
      result.message = err.message;
    }
  }
  return results;
});

// 7.3 Backup local do modelo (mesmo diretório, pasta oculta .vault3d-backups)
ipcMain.handle('get-model-backup-statuses', async (event, filePaths) => {
  const list = Array.isArray(filePaths) ? filePaths : [];
  const map = {};
  for (const raw of list) {
    if (typeof raw !== 'string' || !guards.isModelFilePath(raw)) continue;
    const original = path.normalize(raw);
    try {
      const info = await getModelBackupInfo(original);
      map[original] = info || { hasBackup: false, backupPath: getModelBackupPath(original), backupSize: 0, backupLastModified: 0 };
    } catch (err) {
      map[original] = { hasBackup: false, backupPath: getModelBackupPath(original), backupSize: 0, backupLastModified: 0, error: err.message };
    }
  }
  return map;
});

ipcMain.handle('create-model-backup', async (event, { filePath, overwrite } = {}) => {
  if (!guards.isModelFilePath(filePath)) {
    return { success: false, message: 'Arquivo de modelo inválido.' };
  }
  if (!isInsideConnectedFolder(filePath)) return { success: false, message: NOT_IN_LIBRARY };
  const original = path.normalize(filePath);
  if (!fs.existsSync(original)) {
    return { success: false, message: 'Arquivo original não encontrado no disco.' };
  }
  try {
    const backupDir = getModelBackupDir(original);
    const backupPath = getModelBackupPath(original);
    await fs.promises.mkdir(backupDir, { recursive: true });
    const exists = fs.existsSync(backupPath);
    if (exists && !overwrite) {
      const info = await getModelBackupInfo(original);
      return { success: false, alreadyExists: true, message: 'Já existe um backup para este arquivo.', ...(info || {}) };
    }
    await fs.promises.copyFile(original, backupPath);
    const info = await getModelBackupInfo(original);
    return { success: true, created: !exists, updated: !!exists, ...(info || { backupPath }) };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

ipcMain.handle('restore-model-backup', async (event, { filePath } = {}) => {
  if (!guards.isModelFilePath(filePath)) {
    return { success: false, message: 'Arquivo de modelo inválido.' };
  }
  if (!isInsideConnectedFolder(filePath)) return { success: false, message: NOT_IN_LIBRARY };
  const original = path.normalize(filePath);
  const backupPath = getModelBackupPath(original);
  if (!fs.existsSync(backupPath)) {
    return { success: false, message: 'Backup não encontrado para este arquivo.' };
  }
  try {
    await fs.promises.mkdir(path.dirname(original), { recursive: true });
    await fs.promises.copyFile(backupPath, original);
    const st = await fs.promises.stat(original);
    const info = await getModelBackupInfo(original);
    return {
      success: true,
      restoredPath: original,
      backupPath,
      size: st.size,
      lastModified: Math.round(st.mtimeMs),
      ...(info || {})
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
});

// 8. Cópia direta para a Área de Transferência nativa do Windows
ipcMain.handle('copy-to-clipboard', (event, text) => {
  if (typeof text === 'string') {
    clipboard.writeText(text);
    return true;
  }
  return false;
});

// 8.1 Consulta à API pública do MakerOnline para os detalhes do 3MF (autor, licença, fotos).
// Feita aqui porque a janela não pode chamar outros sites direto (bloqueio de CORS).
ipcMain.handle('fetch-makeronline-json', async (event, url, options = {}) => {
  if (!guards.isAllowedMakerOnlineUrl(url)) return null;
  const method = options && options.method === 'POST' ? 'POST' : 'GET';
  const body = method === 'POST' && typeof options.body === 'string' ? options.body : undefined;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method,
      body,
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      signal: controller.signal
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
});

// 9. Busca dos modelos Em Alta (Top 30 em 48h, 7, 15 e 30 dias) no MakerWorld e MakerOnline
let trendingCache = null;
let trendingFetchPromise = null;
const TRENDING_CACHE_TTL = 15 * 60 * 1000; // 15 minutos

async function fetchMakerOnlineAllRanges() {
  const emptyRanges = { '48h': [], '7d': [], '15d': [], '30d': [] };
  try {
    const fetchPage = (page) =>
      fetch('https://www.makeronline.com/api/search/model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({
          page,
          page_size: 50,
          keyword: '',
          category_id: 0,
          print_type: 0,
          order: 'submit_at_desc'
        })
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => (j && j.data && Array.isArray(j.data.data) ? j.data.data : []))
        .catch(() => []);

    // Duas ondas paralelas de 35 páginas (3.500 modelos recentes cobrindo ~15 dias)
    const wave1 = await Promise.all(Array.from({ length: 35 }, (_, i) => fetchPage(i + 1)));
    const wave2 = await Promise.all(Array.from({ length: 35 }, (_, i) => fetchPage(i + 36)));
    const pages = [...wave1, ...wave2];

    const seen = new Set();
    const allRecent = [];
    for (const list of pages) {
      for (const item of list) {
        if (!item || !item.mold_id || item.is_adult_nsfw) continue;
        if (seen.has(item.mold_id)) continue;
        seen.add(item.mold_id);
        allRecent.push(item);
      }
    }

    const now = Date.now();
    const parseMoTime = (str) => {
      if (!str || typeof str !== 'string') return 0;
      const iso = str.includes('T') ? str : str.replace(' ', 'T') + '+08:00';
      const t = Date.parse(iso);
      return Number.isNaN(t) ? 0 : t;
    };

    const buildTopForHours = (hours) => {
      const cutoff = now - hours * 3600 * 1000;
      let pool = allRecent.filter((m) => {
        const t = parseMoTime(m.publish_time);
        return t > 0 ? t >= cutoff : true;
      });
      if (pool.length < 30) {
        pool = allRecent;
      }
      const sorted = pool.slice().sort((a, b) =>
        (Number(b.download_num) || 0) - (Number(a.download_num) || 0) ||
        (Number(b.like_num) || 0) - (Number(a.like_num) || 0)
      );
      return sorted.slice(0, 30).map((m, idx) => {
        const pubMs = parseMoTime(m.publish_time);
        const slug = String(m.title || 'model')
          .trim()
          .replace(/[^a-zA-Z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'model';
        return {
          rank: idx + 1,
          id: String(m.mold_id),
          site: 'makeronline',
          title: m.title || `Modelo #${m.mold_id}`,
          cover: m.mold_image || '',
          downloads: Number(m.download_num) || 0,
          likes: Number(m.like_num) || 0,
          prints: 0,
          author: m.user_display_name || m.user_name || 'MakerOnline',
          authorAvatar: m.user_avatar || '',
          publishedAt: pubMs ? new Date(pubMs).toISOString() : '',
          url: m.target_url || `https://www.makeronline.com/en/model/${slug}/${m.mold_id}.html`
        };
      });
    };

    return {
      '48h': buildTopForHours(48),
      '7d': buildTopForHours(7 * 24),
      '15d': buildTopForHours(15 * 24),
      '30d': buildTopForHours(30 * 24)
    };
  } catch (err) {
    console.warn('Erro ao buscar Em Alta do MakerOnline:', err);
    return emptyRanges;
  }
}

async function fetchMakerWorldAllRanges() {
  const emptyRanges = { '48h': [], '7d': [], '15d': [], '30d': [] };
  let win = null;
  try {
    win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 750,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true
      }
    });

    win.webContents.setAudioMuted(true);

    const domReadyPromise = new Promise((resolve) => {
      win.webContents.once('dom-ready', resolve);
    });

    const loadPromise = win.loadURL('https://makerworld.com/pt/3d-models', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    }).catch(() => {});

    await Promise.race([
      domReadyPromise,
      loadPromise,
      new Promise((resolve) => setTimeout(resolve, 7500))
    ]);

    // Pequena pausa para garantir que __NEXT_DATA__ esteja disponível no DOM
    await new Promise((r) => setTimeout(r, 700));

    const rawList = await Promise.race([
      win.webContents.executeJavaScript(`
        (async () => {
          const collected = [];
          try {
            const ndDesigns = window.__NEXT_DATA__?.props?.pageProps?.designs;
            if (Array.isArray(ndDesigns)) collected.push(...ndDesigns);
          } catch (_) {}
          const fetchPage = async (url) => {
            try {
              const ctrl = new AbortController();
              const timer = setTimeout(() => ctrl.abort(), 2800);
              const r = await fetch(url, { signal: ctrl.signal });
              clearTimeout(timer);
              if (!r.ok) return [];
              const j = await r.json();
              return Array.isArray(j?.hits) ? j.hits : [];
            } catch (_) {
              return [];
            }
          };
          const [hot0, hot1, new0, new1] = await Promise.all([
            fetchPage('/api/v1/search-service/select/design2?orderBy=hotScore&limit=100&offset=0'),
            fetchPage('/api/v1/search-service/select/design2?orderBy=hotScore&limit=100&offset=100'),
            fetchPage('/api/v1/search-service/select/design2?orderBy=newUploads&limit=100&offset=0'),
            fetchPage('/api/v1/search-service/select/design2?orderBy=newUploads&limit=100&offset=100')
          ]);
          collected.push(...hot0, ...hot1, ...new0, ...new1);
          return collected;
        })()
      `),
      new Promise((resolve) => setTimeout(() => resolve([]), 5000))
    ]);

    const seen = new Set();
    const items = [];
    for (const entry of Array.isArray(rawList) ? rawList : []) {
      const d = entry && entry.design ? entry.design : entry;
      if (!d || !d.id || d.nsfw) continue;
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      items.push(d);
    }

    const now = Date.now();
    const buildTopForHours = (hours) => {
      const cutoff = now - hours * 3600 * 1000;
      let pool = items.filter((d) => {
        const t = d.createTime ? Date.parse(d.createTime) : 0;
        return t > 0 && t >= cutoff;
      });
      if (pool.length < 30) {
        const fallbackCutoff = now - Math.max(hours * 2, 96) * 3600 * 1000;
        const poolFallback = items.filter((d) => {
          const t = d.createTime ? Date.parse(d.createTime) : 0;
          return t > 0 && t >= fallbackCutoff;
        });
        pool = poolFallback.length >= 30 ? poolFallback : items;
      }

      const sorted = pool.slice().sort((a, b) =>
        (Number(b.downloadCount) || 0) - (Number(a.downloadCount) || 0) ||
        (Number(b.likeCount) || 0) - (Number(a.likeCount) || 0)
      );

      return sorted.slice(0, 30).map((d, idx) => {
        const slugPart = d.slug ? `-${d.slug}` : '';
        return {
          rank: idx + 1,
          id: String(d.id),
          site: 'makerworld',
          title: d.titleTranslated || d.title || `Modelo #${d.id}`,
          originalTitle: d.title || '',
          cover: d.cover || d.coverPortrait || '',
          downloads: Number(d.downloadCount) || 0,
          likes: Number(d.likeCount) || 0,
          prints: Number(d.printCount) || 0,
          author: (d.designCreator && (d.designCreator.name || d.designCreator.handle)) || 'MakerWorld',
          authorAvatar: (d.designCreator && d.designCreator.avatar) || '',
          publishedAt: d.createTime || '',
          url: `https://makerworld.com/pt/models/${d.id}${slugPart}`
        };
      });
    };

    return {
      '48h': buildTopForHours(48),
      '7d': buildTopForHours(7 * 24),
      '15d': buildTopForHours(15 * 24),
      '30d': buildTopForHours(30 * 24)
    };
  } catch (err) {
    console.warn('Erro ao buscar Em Alta do MakerWorld:', err);
    return emptyRanges;
  } finally {
    if (win && !win.isDestroyed()) {
      win.destroy();
    }
  }
}

ipcMain.handle('fetch-trending-models', async (event, options = {}) => {
  const force = Boolean(options && options.force);
  const reqRange = ['48h', '7d', '15d', '30d'].includes(options?.range) ? options.range : '48h';

  if (!force && trendingCache && Date.now() - trendingCache.updatedAt < TRENDING_CACHE_TTL) {
    const rData = trendingCache.ranges?.[reqRange] || {
      makerWorld: trendingCache.makerWorld || [],
      makerOnline: trendingCache.makerOnline || []
    };
    return {
      ...trendingCache,
      makerWorld: rData.makerWorld,
      makerOnline: rData.makerOnline,
      makerworld: rData.makerWorld,
      makeronline: rData.makerOnline
    };
  }

  if (trendingFetchPromise) {
    return trendingFetchPromise;
  }

  trendingFetchPromise = (async () => {
    try {
      const [mwRanges, moRanges] = await Promise.all([
        fetchMakerWorldAllRanges(),
        fetchMakerOnlineAllRanges()
      ]);
      const ranges = {
        '48h': { makerWorld: mwRanges['48h'] || [], makerOnline: moRanges['48h'] || [] },
        '7d': { makerWorld: mwRanges['7d'] || [], makerOnline: moRanges['7d'] || [] },
        '15d': { makerWorld: mwRanges['15d'] || [], makerOnline: moRanges['15d'] || [] },
        '30d': { makerWorld: mwRanges['30d'] || [], makerOnline: moRanges['30d'] || [] }
      };
      const active = ranges[reqRange] || ranges['48h'];
      const result = {
        success: active.makerWorld.length > 0 || active.makerOnline.length > 0,
        ranges,
        makerWorld: active.makerWorld,
        makerOnline: active.makerOnline,
        makerworld: active.makerWorld,
        makeronline: active.makerOnline,
        updatedAt: Date.now()
      };
      if (result.success) {
        trendingCache = result;
      }
      return result;
    } finally {
      trendingFetchPromise = null;
    }
  })();

  return trendingFetchPromise;
});


// ==========================================
// Ciclo de Vida do Aplicativo e Instância Única
// ==========================================
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock && app.isPackaged) {
  // Em produção empacotada, encerra a duplicata
  app.quit();
} else {
  // Quando outra instância tenta rodar ou quando o usuário clica num deep link vault3d:// no navegador
  app.on('second-instance', (event, commandLine) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    const deepLinkUrl = commandLine.find(arg => arg.startsWith(`${PROTOCOL_PREFIX}://`));
    if (deepLinkUrl) {
      sendDeepLinkToWindow(deepLinkUrl);
    }
  });

  app.whenReady().then(createWindow);
}

// Handler de Deep Link no macOS
app.on('open-url', (event, url) => {
  event.preventDefault();
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  sendDeepLinkToWindow(url);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

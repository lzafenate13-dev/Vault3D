const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Expor API segura para a aplicação renderizada (app.js)
contextBridge.exposeInMainWorld('electronAPI', {
  // Modo de teste (teste de fumaça): o processo principal só passa este argumento fora do app instalado.
  // O preload roda em sandbox e não pode carregar test-mode.js, por isso o texto se repete aqui.
  isTestMode: process.argv.includes('--vault3d-test-mode'),

  // Versão do aplicativo
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),

  // Varredura nativa completa de pasta no disco
  scanFolderDisk: (folderPathOrName) => ipcRenderer.invoke('scan-folder-disk', folderPathOrName),

  // Caminho no disco de um arquivo ou pasta arrastados para a janela
  getPathForFile: (file) => webUtils.getPathForFile(file),

  // Leitura nativa de arquivo no disco
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),

  // Leitura nativa de fatia/chunk de arquivo no disco
  readFileChunk: (filePath, start, length) => ipcRenderer.invoke('read-file-chunk', { filePath, start, length }),

  // Diálogo nativo de seleção de pasta no Windows
  selectFolderDialog: (defaultPath) => ipcRenderer.invoke('select-folder-dialog', defaultPath),

  // Abrir pasta ou arquivo no Windows Explorer
  openInExplorer: (filePath) => ipcRenderer.invoke('open-in-explorer', filePath),

  // Banco SQLite (metadados da biblioteca)
  dbGetInfo: () => ipcRenderer.invoke('db-get-info'),
  dbExportSnapshot: () => ipcRenderer.invoke('db-export-snapshot'),
  dbGetSettings: () => ipcRenderer.invoke('db-get-settings'),
  dbSetSetting: (key, value) => ipcRenderer.invoke('db-set-setting', key, value),
  dbListFolders: () => ipcRenderer.invoke('db-list-folders'),
  dbUpsertFolder: (folder) => ipcRenderer.invoke('db-upsert-folder', folder),
  dbDeleteFolder: (id) => ipcRenderer.invoke('db-delete-folder', id),
  dbRenameFolderMeta: (oldName, newName) => ipcRenderer.invoke('db-rename-folder-meta', oldName, newName),
  dbGetModelMeta: () => ipcRenderer.invoke('db-get-model-meta'),
  dbUpsertModel: (model) => ipcRenderer.invoke('db-upsert-model', model),
  dbSetFavorite: (key, isFavorite) => ipcRenderer.invoke('db-set-favorite', key, isFavorite),
  dbBulkSetFavorite: (keys, isFavorite) => ipcRenderer.invoke('db-bulk-set-favorite', keys, isFavorite),
  dbSetCustomLink: (key, url) => ipcRenderer.invoke('db-set-custom-link', key, url),
  dbSetNotes: (key, notes) => ipcRenderer.invoke('db-set-notes', key, notes),
  dbDeleteModelMeta: (key) => ipcRenderer.invoke('db-delete-model-meta', key),
  dbImportLegacy: (payload) => ipcRenderer.invoke('db-import-legacy', payload),
  dbHasLegacyImport: () => ipcRenderer.invoke('db-has-legacy-import'),
  dbAddImportHistory: (entry) => ipcRenderer.invoke('db-add-import-history', entry),
  dbListImportHistory: (limit) => ipcRenderer.invoke('db-list-import-history', limit),

  // Vinca um arquivo .scad baixado pelo usuário a um modelo importado
  openscadLinkLocal: (payload) => ipcRenderer.invoke('openscad-link-local', payload),
  // Lê a imagem de prévia gravada ao lado de um Modelo
  readModelThumbnail: () => ipcRenderer.invoke('read-model-thumbnail', {}),

  // Importar modelo por URL (Printables / MakerWorld)
  importGetOptions: (url) => ipcRenderer.invoke('import-get-options', url),
  importModelFromUrl: (payload) => ipcRenderer.invoke('import-model-from-url', payload),
  importTestToken: (candidate) => ipcRenderer.invoke('import-test-token', candidate),
  bambuLoginStart: (payload) => ipcRenderer.invoke('bambu-login-start', payload),
  bambuLoginVerify: (payload) => ipcRenderer.invoke('bambu-login-verify', payload),

  // Personalização de parâmetros .scad com OpenSCAD local
  openscadDetect: () => ipcRenderer.invoke('openscad-detect'),
  openscadReadScad: (scadPath) => ipcRenderer.invoke('openscad-read-scad', scadPath),
  openscadDownloadScad: (payload) => ipcRenderer.invoke('openscad-download-scad', payload),
  openscadImportLocal: (payload) => ipcRenderer.invoke('openscad-import-local', payload),
  openscadRender: (payload) => ipcRenderer.invoke('openscad-render', payload),
  openscadAbort: (renderId) => ipcRenderer.invoke('openscad-abort', renderId),
  openscadOpenEditor: (payload) => ipcRenderer.invoke('openscad-open-editor', payload),
  openscadSaveModel: (payload) => ipcRenderer.invoke('openscad-save-model', payload),

  // Abrir arquivo 3D diretamente no Fatiador associado (Bambu Studio, OrcaSlicer, Cura, etc.)
  // slicerId opcional: fatiador escolhido no menu do card (sem ele, vale o padrão configurado)
  openInSlicer: (filePath, slicerId) => ipcRenderer.invoke('open-in-slicer', filePath, slicerId),

  // Fatiadores instalados e preferências de qual usar
  listSlicers: (force) => ipcRenderer.invoke('list-slicers', force),
  setSlicerPrefs: (prefs) => ipcRenderer.invoke('set-slicer-prefs', prefs),
  addCustomSlicer: () => ipcRenderer.invoke('add-custom-slicer'),
  removeCustomSlicer: (id) => ipcRenderer.invoke('remove-custom-slicer', id),

  // Renomear arquivo diretamente no disco (Windows)
  renameFile: (oldPath, newName) => ipcRenderer.invoke('rename-file', { oldPath, newName }),

  // Mover arquivos para a Lixeira do Windows
  trashFiles: (filePaths) => ipcRenderer.invoke('trash-files', filePaths),
  hashFile: (filePath) => ipcRenderer.invoke('hash-file', filePath),

  // Mover arquivos 3D entre as pastas conectadas
  moveFiles: (items, onConflict) => ipcRenderer.invoke('move-files', { items, onConflict }),

  // Categorias (subpastas no disco dentro de uma pasta conectada)
  createCategory: (rootPath, relativePath) => ipcRenderer.invoke('create-category', { rootPath, relativePath }),
  renameCategory: (rootPath, relativePath, newName) => ipcRenderer.invoke('rename-category', { rootPath, relativePath, newName }),
  removeCategory: (rootPath, relativePath) => ipcRenderer.invoke('remove-category', { rootPath, relativePath }),

  // Backup local do modelo (mesma pasta, subpasta oculta .vault3d-backups)
  getModelBackupStatuses: (filePaths) => ipcRenderer.invoke('get-model-backup-statuses', filePaths),
  createModelBackup: (filePath, options = {}) => ipcRenderer.invoke('create-model-backup', { filePath, overwrite: !!options.overwrite }),
  restoreModelBackup: (filePath) => ipcRenderer.invoke('restore-model-backup', { filePath }),

  // Cópia nativa direta para a Área de Transferência do Windows
  copyToClipboard: (text) => ipcRenderer.invoke('copy-to-clipboard', text),

  // Consulta à API pública do MakerOnline (detalhes do 3MF) feita pelo processo principal
  fetchMakerOnlineJson: (url, options) => ipcRenderer.invoke('fetch-makeronline-json', url, options),

  // Busca nativa dos modelos Em Alta (MakerWorld + MakerOnline)
  fetchTrendingModels: (options) => ipcRenderer.invoke('fetch-trending-models', options),

  // Gerenciamento de Atualização Automática
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  restartAndInstallUpdate: () => ipcRenderer.invoke('restart-and-install-update'),
  onUpdateStatus: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, data) => callback(data);
    ipcRenderer.on('update-status', listener);
    return () => ipcRenderer.removeListener('update-status', listener);
  },

  // Banco local corrompido recriado pelo processo principal
  onDbRecovered: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, info) => callback(info);
    ipcRenderer.on('db-recovered', listener);
    return () => ipcRenderer.removeListener('db-recovered', listener);
  },

  // Ouvinte de Deep Links para login automático (vault3d://)
  onAuthDeepLink: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (event, url) => callback(url);
    ipcRenderer.on('auth-deep-link', listener);
    return () => ipcRenderer.removeListener('auth-deep-link', listener);
  }
});

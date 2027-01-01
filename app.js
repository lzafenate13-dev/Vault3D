import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { generateSTLThumbnail, generateSVGThumbnail, generateScadThumbnail, loadSVGImage, extract3MFThumbnail, extract3MFCoverOptions, parse3MFGeometry, DEFAULT_MODEL_COLOR } from './thumbnail-generator.js';
import { readSVGText, parseSVGSize } from './svg-parser.js';
import { enrichFromMakerOnline, siteFromUrl } from './threemf-extras.js';
import JSZip from './vendor/jszip.js';
import { parseSTL } from './stl-parser.js';
import { initAuth, getAuthenticatedUser, isTestMode } from './auth.js';
import { startUsageTracking } from './usage-tracker.js';
import { openFoldersDB, getModelCacheKey, getCachedThumbnail, saveCachedThumbnail, clearThumbnailCache, pruneThumbnailCache, renameFolderInThumbnailCache, renameThumbnailCacheKey, saveFolderToDB, removeFolderFromDB, getAllFoldersFromDB } from './library-db.js';
import { loadFavorites, saveFavorites, applyFavorites, addFileFavorite, removeFileFavorite, renameFolderFavorites, favoriteKeyOf } from './favorites.js';
import { getModelLink, setModelLink, applyModelLinks, renameFolderModelLinks, retargetModelLink, removeModelLinksForModels, isValidModelLink } from './custom-links.js';
import { setupScadCustomizer, openScadCustomizerSession } from './app-scad-customizer.js';

// ---- SQLite metadata bridge (main process) ----
const dbApi = window.electronAPI || {};
const dbSync = {
  enabled: !!(dbApi.dbGetModelMeta && dbApi.dbSetFavorite),
  async getModelMeta() { if (!this.enabled) return []; try { return await dbApi.dbGetModelMeta(); } catch (e) { console.warn('[db] getModelMeta', e); return []; } },
  async upsertModel(model) { if (!this.enabled || !model) return; try { await dbApi.dbUpsertModel({ key: getModelCacheKey(model), folderName: model.folderName, relPath: model.path || model.name, name: model.name, ext: model.type, size: model.size, lastModified: model.file?.lastModified || 0 }); } catch (e) { console.warn('[db] upsertModel', e); } },
  async setFavorite(model, value) { if (!this.enabled || !model) return; try { await dbApi.dbSetFavorite(getModelCacheKey(model), !!value); } catch (e) { console.warn('[db] setFavorite', e); } },
  async bulkSetFavorite(models, value) { if (!this.enabled) return; try { const keys = models.map(m => getModelCacheKey(m)); await dbApi.dbBulkSetFavorite(keys, !!value); } catch (e) { console.warn('[db] bulkSetFavorite', e); } },
  async setCustomLink(model, url) { if (!this.enabled || !model) return; try { await dbApi.dbSetCustomLink(getModelCacheKey(model), url || ''); } catch (e) { console.warn('[db] setCustomLink', e); } },
  async deleteModelMeta(model) { if (!this.enabled || !model) return; try { await dbApi.dbDeleteModelMeta(getModelCacheKey(model)); } catch (e) { console.warn('[db] deleteModelMeta', e); } },
  async upsertFolder(folder) { if (!this.enabled || !folder) return; try { await dbApi.dbUpsertFolder({ id: folder.id, name: folder.name, diskPath: folder.diskPath || null, count: folder.count || 0, dirs: folder.dirs || [] }); } catch (e) { console.warn('[db] upsertFolder', e); } },
  async deleteFolder(id) { if (!this.enabled) return; try { await dbApi.dbDeleteFolder(id); } catch (e) { console.warn('[db] deleteFolder', e); } },
  async renameFolderMeta(oldName, newName) { if (!this.enabled) return; try { await dbApi.dbRenameFolderMeta(oldName, newName); } catch (e) { console.warn('[db] renameFolderMeta', e); } },
  async importLegacyIfNeeded() {
    if (!this.enabled || !dbApi.dbHasLegacyImport || !dbApi.dbImportLegacy) return;
    try {
      const done = await dbApi.dbHasLegacyImport();
      if (done) return;
      const favRaw = localStorage.getItem(FAVORITES_STORAGE_KEY);
      const linksRaw = localStorage.getItem(MODEL_LINKS_STORAGE_KEY);
      const payload = {
        favorites: favRaw ? JSON.parse(favRaw) : [],
        links: linksRaw ? JSON.parse(linksRaw) : {},
        folders: await getAllFoldersFromDB(),
        settings: {
          slicer_default: localStorage.getItem('antigravity_slicer_default') || '',
        }
      };
      const res = await dbApi.dbImportLegacy(payload);
      console.log('[db] legacy import:', res);
    } catch (e) { console.warn('[db] legacy import failed', e); }
  },
  async hydrateModels(models) {
    if (!this.enabled || !models.length) return;
    const meta = await this.getModelMeta();
    if (!meta.length) return;
    const byKey = new Map(meta.map(m => [m.key, m]));
    for (const model of models) {
      const m = byKey.get(getModelCacheKey(model));
      if (!m) continue;
      if (m.isFavorite) model.isFavorite = true;
      if (m.customLink) model.customLink = m.customLink;
      if (m.notes) model.notes = m.notes;
      if (Array.isArray(m.tags) && m.tags.length) model.tags = m.tags;
    }
  }
};
import { initWhatsNew } from './whats-new.js';
import { initFilamentStock, renderFilamentPage, setFilamentSearch, filamentStatusHtml, hasSpools } from './filament-stock.js';
import { initCalculator, showCalculator } from './calculator-page.js';
import { initSlicerPicker, slicerSplitHtml, openSlicerMenu, getDefaultSlicerName, getSlicerState, onSlicersChanged, getSlicerNames, getLastSlicer, setLastSlicer, slicerIconHtml, refreshSlicerSettings, pickSvgSlicerId } from './slicer-picker.js';

/** Salva a pasta no IndexedDB e mantém o SQLite (inclusive diskPath) em sincronia. */
async function saveFolderRecord(folderData) {
  const data = { ...(folderData || {}) };
  if (!data.diskPath) data.diskPath = state.folderDiskPaths[data.name] || getFolderRootPath(data) || null;
  const ok = await saveFolderToDB(data);
  if (data.id && data.diskPath) await dbSync.upsertFolder(data);
  return ok;
}

// Formatos de Modelo que o app lê das Pastas conectadas
const MODEL_TYPES = ['stl', '3mf', 'svg', 'scad'];
const isModelExt = (ext) => MODEL_TYPES.includes(ext);

// Chaves de preferências locais que sobrevivem ao fechar o app
const FORMAT_FILTER_STORAGE_KEY = 'vault3d_format_filter';
const ACTIVE_CATEGORY_STORAGE_KEY = 'vault3d_active_category';
const COLLAPSED_CATEGORIES_STORAGE_KEY = 'vault3d_collapsed_categories';

const readStoredJson = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
};

// Estado global da aplicação
const state = {
  models: [],
  folders: [], // Pastas conectadas: { id, name, count }
  folderDirs: {}, // Categorias (subpastas no disco) por folderId: array de caminhos relativos
  missingFolders: [], // Pastas salvas que não foram achadas no disco: { id, name, diskPath }
  activeFolderId: null, // ID da pasta conectada ativa para filtro ou null (todas)
  activeSubfolderPath: null, // Caminho relativo da subpasta ativa ou null (toda a pasta)
  collapsedFolders: new Set(readStoredJson(COLLAPSED_CATEGORIES_STORAGE_KEY, [])), // Chaves de categorias recolhidas
  activeFilter: (function() {
    try {
      const saved = localStorage.getItem(FORMAT_FILTER_STORAGE_KEY);
      return ['all', 'stl', '3mf', 'svg', 'scad'].includes(saved) ? saved : 'all';
    } catch (_) {
      return 'all';
    }
  })(), // 'all', 'stl', '3mf', 'svg', 'scad'
  activeSection: 'all', // 'all', 'favorites', 'duplicates', 'trending', 'filaments', 'calculator', 'settings'
  searchQuery: '',
  modalScene: null,
  modalCamera: null,
  modalRenderer: null,
  modalControls: null,
  modalMesh: null,
  modalAnimId: null,
  isAutoRotating: true,
  isWireframe: false,
  activeModel: null,
  activePlateId: 1,
  activePlate: null,
  currentViewerMode: '3d',
  isMeshLoaded: false,
  pageSize: (function() {
    try {
      const saved = parseInt(localStorage.getItem('antigravity_page_size'), 10);
      return [50, 100, 150].includes(saved) ? saved : 50;
    } catch (e) {
      return 50;
    }
  })(),
  currentPage: 1,
  filteredModelsCount: 0,
  currentPageModelIds: new Set(),
  folderDiskPaths: (() => {
    try {
      const saved = localStorage.getItem('vault3d_folder_disk_paths');
      return saved ? JSON.parse(saved) : {};
    } catch (_) {
      return {};
    }
  })(),
  isSelectionMode: false,
  selectedModelIds: new Set(),
  sortOrder: (function() {
    try {
      const saved = localStorage.getItem('antigravity_sort_order');
      const valid = ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'size_desc', 'size_asc'];
      return valid.includes(saved) ? saved : 'date_desc';
    } catch (e) {
      return 'date_desc';
    }
  })()
};

// Os Projetos (agrupar vários Modelos num card) foram removidos (docs/adr/0001-remover-projetos.md).
// Quem tinha Projetos salvos perde só o agrupamento: os arquivos no disco nunca foram tocados.
try {
  localStorage.removeItem('antigravity_custom_projects');
} catch (_) {
  // localStorage indisponível: não há o que apagar
}

// Elementos DOM da Sidebar & Dashboard
const appSidebar = document.getElementById('appSidebar');
const btnSidebarToggle = document.getElementById('btnSidebarToggle');
const btnSelectFolder = document.getElementById('btnSelectFolder');
const navAllModels = document.getElementById('navAllModels');
const navFavorites = document.getElementById('navFavorites');
const navTrending = document.getElementById('navTrending');
const navDuplicates = document.getElementById('navDuplicates');
const navBackups = document.getElementById('navBackups');
const navSettings = document.getElementById('navSettings');
const settingsContainer = document.getElementById('settingsContainer');
const navFilaments = document.getElementById('navFilaments');
const filamentsContainer = document.getElementById('filamentsContainer');
const navCalculator = document.getElementById('navCalculator');
const calculatorContainer = document.getElementById('calculatorContainer');
const sidebarAllCountBadge = document.getElementById('sidebarAllCountBadge');
const sidebarFavoritesCountBadge = document.getElementById('sidebarFavoritesCountBadge');
const sidebarDuplicatesCountBadge = document.getElementById('sidebarDuplicatesCountBadge');
const sidebarBackupsCountBadge = document.getElementById('sidebarBackupsCountBadge');
const sidebarFoldersList = document.getElementById('sidebarFoldersList');
const sidebarFoldersCountBadge = document.getElementById('sidebarFoldersCountBadge');
const sidebarFoldersEmpty = document.getElementById('sidebarFoldersEmpty');
const sidebarAllFoldersWrap = document.getElementById('sidebarAllFoldersWrap');
const btnShowAllFolders = document.getElementById('btnShowAllFolders');
const btnNewCategory = document.getElementById('btnNewCategory');
const allFoldersBadge = document.getElementById('allFoldersBadge');
const fileCountBadge = document.getElementById('fileCountBadge');
const sidebarStlCountBadge = document.getElementById('sidebarStlCountBadge');
const sidebar3mfCountBadge = document.getElementById('sidebar3mfCountBadge');
const sidebarSvgCountBadge = document.getElementById('sidebarSvgCountBadge');
const statsScopeLabel = document.getElementById('statsScopeLabel');
const statsDuplicatesCount = document.getElementById('statsDuplicatesCount');
const statsDuplicatesCell = document.getElementById('statsDuplicatesCell');
const btnStatsReviewDuplicates = document.getElementById('btnStatsReviewDuplicates');

// Elementos DOM do Topbar & Filtros
// O título/subtítulo visíveis são os do cabeçalho da página (shellTitle/shellSubtitle).
// IDs antigos (currentViewTitle/currentViewSub) não existem mais no HTML.
const currentViewTitle = document.getElementById('shellTitle');
const shellSubtitle = document.getElementById('shellSubtitle');
const searchInput = document.getElementById('searchInput');
const filterBtns = document.querySelectorAll('.sidebar-format-btn, .pill-btn');
const btnRefreshFolders = document.getElementById('btnRefreshFolders');
const btnRefreshTrending = document.getElementById('btnRefreshTrending');
const trendingRangeGroup = document.getElementById('trendingRangeGroup');
const trendingSourceGroup = document.getElementById('trendingSourceGroup');
const trendingUpdatedLabel = document.getElementById('trendingUpdatedLabel');
const sortControlWrap = document.getElementById('sortControlWrap');
const selectSortOrder = document.getElementById('selectSortOrder');

// Elementos DOM de Paginação
const paginationBar = document.getElementById('paginationBar');
const paginationInfo = document.getElementById('paginationInfo');
const paginationRange = document.getElementById('paginationRange');
const paginationTotal = document.getElementById('paginationTotal');
const paginationNav = document.getElementById('paginationNav');
const btnPagePrev = document.getElementById('btnPagePrev');
const btnPageNext = document.getElementById('btnPageNext');
const paginationNumbers = document.getElementById('paginationNumbers');
const topPageSizeWrap = document.getElementById('topPageSizeWrap');
const topPageSizeButtons = document.getElementById('topPageSizeButtons');
const bottomPageSizeButtons = document.getElementById('bottomPageSizeButtons');

// Elementos DOM da Galeria & Área Principal
const dropZone = document.getElementById('dropZone');
const btnEmptySelectFolder = document.getElementById('btnEmptySelectFolder');
const galleryContainer = document.getElementById('galleryContainer');
const trendingContainer = document.getElementById('trendingContainer');
const trendingUnifiedGrid = document.getElementById('trendingUnifiedGrid');
const trendingMakerWorldGrid = document.getElementById('trendingMakerWorldGrid');
const trendingMakerOnlineGrid = document.getElementById('trendingMakerOnlineGrid');
const favoritesSection = document.getElementById('favoritesSection');
const favoritesGrid = document.getElementById('favoritesGrid');
const favoritesCountBadge = document.getElementById('favoritesCountBadge');
const allSection = document.getElementById('allSection');
const allSectionHeader = document.getElementById('allSectionHeader');
const allCountBadge = document.getElementById('allCountBadge');
const modelsGrid = document.getElementById('modelsGrid');

// Modal DOM
const viewerModal = document.getElementById('viewerModal');
const modalCloseBtn = document.getElementById('modalCloseBtn');
const btnModalOpenSlicer = document.getElementById('btnModalOpenSlicer');
const modalFileName = document.getElementById('modalFileName');
const modalBadge = document.getElementById('modalBadge');
const modalDuplicateBadge = document.getElementById('modalDuplicateBadge');
const modalCanvas = document.getElementById('modalCanvas');
const btnResetView = document.getElementById('btnResetView');
const btnToggleRotate = document.getElementById('btnToggleRotate');
const btnToggleWireframe = document.getElementById('btnToggleWireframe');

// Elementos de Mesas de Impressão (Plates) e Modos de Visualização
const btnOpen3DView = document.getElementById('btnOpen3DView');
const btnBackToPlate = document.getElementById('btnBackToPlate');
const modalPlateImg = document.getElementById('modalPlateImg');
const viewerLoadingOverlay = document.getElementById('viewerLoadingOverlay');
const viewerLoadingText = document.getElementById('viewerLoadingText');
const viewerControlsBar = document.getElementById('viewerControlsBar');
const modalSvgView = document.getElementById('modalSvgView');
const modalSvgImg = document.getElementById('modalSvgImg');
const svgControlsBar = document.getElementById('svgControlsBar');
const btnSvgResetView = document.getElementById('btnSvgResetView');
const modalSidebar = document.getElementById('modalSidebar');
const platesSection = document.getElementById('platesSection');
const platesCount = document.getElementById('platesCount');
const platesList = document.getElementById('platesList');
const modalPathFolder = document.getElementById('modalPathFolder');
const modalPathName = document.getElementById('modalPathName');
const modalSidebarInfo = document.getElementById('modalSidebarInfo');
const modalInfoSize = document.getElementById('modalInfoSize');
const modalInfoDimensions = document.getElementById('modalInfoDimensions');
const modalInfoDimensionsWrap = document.getElementById('modalInfoDimensionsWrap');
const modalInfoTriangles = document.getElementById('modalInfoTriangles');
const modalInfoTrianglesWrap = document.getElementById('modalInfoTrianglesWrap');
const viewerModeSeg = document.getElementById('viewerModeSeg');
const viewerSegPhotoLabel = document.getElementById('viewerSegPhotoLabel');
const viewerPlateLabel = document.getElementById('viewerPlateLabel');
const platesHeading = document.getElementById('platesHeading');
const modalSlicedChip = document.getElementById('modalSlicedChip');
const btnModalFavorite = document.getElementById('btnModalFavorite');
const btnModalTrash = document.getElementById('btnModalTrash');
const btnTrashSelection = document.getElementById('btnTrashSelection');
const trashConfirmModal = document.getElementById('trashConfirmModal');
const trashConfirmDesc = document.getElementById('trashConfirmDesc');
const trashConfirmList = document.getElementById('trashConfirmList');
const btnConfirmTrash = document.getElementById('btnConfirmTrash');
const btnCancelTrash = document.getElementById('btnCancelTrash');

  const backupActionModal = document.getElementById('backupActionModal');
  const btnCancelBackupAction = document.getElementById('btnCancelBackupAction');
  const btnUpdateBackupAction = document.getElementById('btnUpdateBackupAction');
  const btnRestoreBackupAction = document.getElementById('btnRestoreBackupAction');
  if (btnCancelBackupAction) btnCancelBackupAction.addEventListener('click', closeBackupActionModal);
  if (backupActionModal) backupActionModal.addEventListener('click', (e) => { if (e.target === backupActionModal) closeBackupActionModal(); });
  if (btnUpdateBackupAction) btnUpdateBackupAction.addEventListener('click', async () => {
    const model = window.__backupActionModel;
    if (!model) return closeBackupActionModal();
    btnUpdateBackupAction.disabled = true;
    try {
      await createBackupForModel(model, { overwrite: !!model.hasBackup });
      closeBackupActionModal();
    } catch (err) {
      console.warn(err);
    } finally {
      btnUpdateBackupAction.disabled = false;
    }
  });
  if (btnRestoreBackupAction) btnRestoreBackupAction.addEventListener('click', async () => {
    const model = window.__backupActionModel;
    if (!model) return closeBackupActionModal();
    const ok = window.confirm('Restaurar o backup vai substituir o arquivo atual. Continuar?');
    if (!ok) return;
    btnRestoreBackupAction.disabled = true;
    try {
      const restored = await restoreBackupForModel(model);
      if (restored) closeBackupActionModal();
    } catch (err) {
      console.warn(err);
    } finally {
      btnRestoreBackupAction.disabled = false;
    }
  });
const trashConfirmBackdrop = document.getElementById('trashConfirmBackdrop');
const btnModalMove = document.getElementById('btnModalMove');
const btnMoveSelection = document.getElementById('btnMoveSelection');
const moveModal = document.getElementById('moveModal');
const moveConflictModal = document.getElementById('moveConflictModal');
const btnModalPrev = document.getElementById('btnModalPrev');
const btnModalNext = document.getElementById('btnModalNext');
const modalNavCounter = document.getElementById('modalNavCounter');
const btnCopyModalPath = document.getElementById('btnCopyModalPath');
const btnOpenModalSlicer = document.getElementById('btnOpenModalSlicer');

// Seleção Múltipla DOM
const btnToggleSelect = document.getElementById('btnToggleSelect');
const selectionActionBar = document.getElementById('selectionActionBar');
const selectionCountBadge = document.getElementById('selectionCountBadge');
const selectionCountText = document.getElementById('selectionCountText');
const btnSelectAllVisible = document.getElementById('btnSelectAllVisible');
const btnCancelSelection = document.getElementById('btnCancelSelection');

/**
 * Atualizações do app Desktop (Electron): verificação manual pelo botão + eventos em segundo plano.
 */
let currentAppVersion = '';
let manualUpdateCheckRunning = false;
// Em que ponto está o download da atualização: idle | downloading | downloaded
let updateFlowState = 'idle';

function setUpdatePanelStatus(message, kind = '') {
  const box = document.getElementById('updateStatusBox');
  if (!box) return;
  box.textContent = message;
  box.className = 'db-status-box update-status-box' + (kind ? ' update-status-' + kind : '');
}

function setUpdateBanner(show, icon, text, canInstall = false) {
  const banner = document.getElementById('desktopUpdateBanner');
  const updateText = document.getElementById('desktopUpdateText');
  const updateIcon = document.getElementById('desktopUpdateIcon');
  const btnRestart = document.getElementById('btnRestartUpdate');
  const btnRestartSettings = document.getElementById('btnRestartUpdateSettings');
  if (!banner || !updateText) return;
  banner.style.display = show ? 'flex' : 'none';
  if (icon && updateIcon) updateIcon.textContent = icon;
  if (text) updateText.textContent = text;
  if (btnRestart) btnRestart.style.display = canInstall ? 'inline-block' : 'none';
  if (btnRestartSettings) btnRestartSettings.style.display = canInstall ? 'inline-block' : 'none';
}

function restartAndInstallUpdate() {
  showUpdateInstallingOverlay();
  // Dá tempo do aviso aparecer antes do app fechar para instalar em segundo plano
  setTimeout(() => window.electronAPI.restartAndInstallUpdate(), 1200);
}

async function runManualUpdateCheck() {
  if (manualUpdateCheckRunning || !dbApi.checkForUpdates) return;
  manualUpdateCheckRunning = true;
  const btn = document.getElementById('btnCheckUpdates');
  const btnSidebar = document.getElementById('btnCheckUpdatesSidebar');
  const previousText = btn ? btn.textContent : '';
  if (btn) { btn.disabled = true; btn.textContent = 'Verificando...'; }
  if (btnSidebar) btnSidebar.disabled = true;
  setUpdatePanelStatus('Verificando se existe uma nova versão...', 'busy');

  try {
    const res = await dbApi.checkForUpdates();
    if (res && res.success) {
      const available = !!res.available;
      setUpdatePanelStatus(
        available
          ? `Nova versão ${res.availableVersion || ''} encontrada! O download começou automaticamente; não é preciso fechar o app.`
          : `Você já está na versão mais recente (${res.currentVersion || currentAppVersion}).`,
        available ? 'busy' : 'ok'
      );
      if (!available) setUpdateBanner(false);
      showToast(available ? `Atualização ${res.availableVersion} encontrada!` : 'Você já está na versão mais recente.', available ? 'success' : 'info');
    } else if (res && res.devMode) {
      setUpdatePanelStatus(res.message + '. No aplicativo instalado, use este botão para verificar e baixar novas versões.', 'info');
      showToast(res.message, 'info');
    } else {
      const msg = (res && res.message) || 'Não foi possível verificar atualizações.';
      setUpdatePanelStatus('Falha ao verificar atualização: ' + msg, 'error');
      showToast('Falha ao verificar atualização: ' + msg, 'error');
    }
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (updateFlowState !== 'idle') {
      // O updater já demonstrou estar trabalhando (achou ou já baixou a atualização).
      // A falha é do pedido em si, não da verificação: não é "falha ao verificar"
      // com o download em andamento.
      const where = updateFlowState === 'downloaded'
        ? 'A atualização já foi baixada e está pronta para instalar.'
        : 'O download continua em segundo plano.';
      setUpdatePanelStatus('Aviso do atualizador: ' + msg + ' ' + where, 'info');
      showToast('Aviso do atualizador: ' + msg, 'info');
    } else {
      setUpdatePanelStatus('Falha ao verificar atualização: ' + msg, 'error');
      showToast('Falha ao verificar atualização: ' + msg, 'error');
    }
  } finally {
    manualUpdateCheckRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = previousText || 'Verificar Atualização'; }
    if (btnSidebar) btnSidebar.disabled = false;
  }
}

function setupDesktopUpdater() {
  const banner = document.getElementById('desktopUpdateBanner');
  const btnClose = document.getElementById('btnCloseUpdateBanner');
  const btnRestart = document.getElementById('btnRestartUpdate');
  const btnRestartSettings = document.getElementById('btnRestartUpdateSettings');
  const btnCheck = document.getElementById('btnCheckUpdates');
  const btnCheckSidebar = document.getElementById('btnCheckUpdatesSidebar');

  if (dbApi.getAppVersion) {
    dbApi.getAppVersion().then(v => {
      currentAppVersion = v || '';
      setUpdatePanelStatus(`Versão instalada: ${currentAppVersion || '—'}. Clique em "Verificar Atualização" para checar novas versões sem fechar o app.`);
    }).catch(() => {});
  }

  if (btnClose && banner) {
    btnClose.addEventListener('click', () => {
      banner.style.display = 'none';
    });
  }

  if (btnRestart) btnRestart.addEventListener('click', restartAndInstallUpdate);
  if (btnRestartSettings) btnRestartSettings.addEventListener('click', restartAndInstallUpdate);
  if (btnCheck) btnCheck.addEventListener('click', runManualUpdateCheck);
  if (btnCheckSidebar) btnCheckSidebar.addEventListener('click', runManualUpdateCheck);

  if (window.electronAPI.onDbRecovered) {
    window.electronAPI.onDbRecovered((info) => {
      const where = info && info.backupPath ? ' Uma cópia do arquivo antigo ficou em: ' + info.backupPath : '';
      showToast('O banco local estava corrompido e foi recriado. Reconecte as pastas e reveja favoritos e links.' + where, 'warning');
    });
  }
  window.electronAPI.onUpdateStatus((data) => {
    if (!data || !data.status) return;
    if (data.status === 'checking') {
      updateFlowState = 'idle';
      setUpdatePanelStatus('Verificando se existe uma nova versão...', 'busy');
      if (banner) banner.style.display = 'none';
    } else if (data.status === 'available') {
      updateFlowState = 'downloading';
      setUpdateBanner(true, '📥', `Nova versão ${data.version || ''} encontrada! Baixando atualização...`, false);
      setUpdatePanelStatus(`Nova versão ${data.version || ''} encontrada! Baixando automaticamente...`, 'busy');
    } else if (data.status === 'downloading') {
      setUpdateBanner(true, '⏳', `Baixando atualização: ${data.percent || 0}% concluído...`, false);
      setUpdatePanelStatus(`Baixando atualização: ${data.percent || 0}% concluído...`, 'busy');
    } else if (data.status === 'downloaded') {
      updateFlowState = 'downloaded';
      setUpdateBanner(true, '🚀', `Versão ${data.version || ''} pronta para instalar!`, true);
      setUpdatePanelStatus(`Versão ${data.version || ''} baixada e pronta para instalar. Clique em "Reiniciar e Instalar" quando quiser.`, 'ok');
    } else if (data.status === 'not-available') {
      updateFlowState = 'idle';
      setUpdateBanner(false);
      setUpdatePanelStatus(`Você já está na versão mais recente (${data.version || currentAppVersion}).`, 'ok');
    } else if (data.status === 'error') {
      console.warn('Auto-updater desktop:', data.message);
      if (updateFlowState === 'downloading' || updateFlowState === 'downloaded') {
        // Aviso do atualizador no meio do download (por exemplo, quando o download diferencial falha e
        // ele passa a baixar o arquivo inteiro): a atualização continua, não é falha da verificação.
        const where = updateFlowState === 'downloaded'
          ? 'A atualização já foi baixada e está pronta para instalar.'
          : 'O download continua em segundo plano.';
        setUpdatePanelStatus('Aviso do atualizador: ' + (data.message || 'erro desconhecido') + ' ' + where, 'info');
        return;
      }
      updateFlowState = 'idle';
      setUpdateBanner(false);
      setUpdatePanelStatus('Falha ao verificar atualização: ' + (data.message || 'erro desconhecido'), 'error');
    }
  });
}

function showUpdateInstallingOverlay() {
  if (document.getElementById('updateInstallingOverlay')) return;
  const overlay = document.createElement('div');
  overlay.id = 'updateInstallingOverlay';
  overlay.className = 'update-installing';
  overlay.innerHTML = `
    <div class="update-installing-card">
      <span class="update-installing-title">Atualizando o Vault3D</span>
      <div class="update-installing-bar"><span></span></div>
      <span class="update-installing-sub">O app vai fechar e reabrir sozinho em alguns segundos.</span>
    </div>`;
  document.body.appendChild(overlay);
}

// Inicialização de Eventos
function init() {
  // Monitorar atualizações automáticas
  setupDesktopUpdater();

  // Exclusão de arquivos (Lixeira do Windows)
  setupTrashFeature();

  // Mover arquivos entre as pastas conectadas
  setupImportUrlFeature();
  setupMoveFeature();

  // Edição de nome e foto de capa dos arquivos
  setupEditCardFeature();

  if (btnSelectFolder) btnSelectFolder.addEventListener('click', handleChooseFolder);
  if (btnEmptySelectFolder) btnEmptySelectFolder.addEventListener('click', handleChooseFolder);
  if (btnRefreshFolders) {
    btnRefreshFolders.addEventListener('click', () => {
      refreshConnectedFolders();
    });
  }
  if (btnRefreshTrending) {
    btnRefreshTrending.addEventListener('click', () => {
      loadAndRenderTrending(true);
    });
  }
  if (trendingRangeGroup) {
    trendingRangeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.trending-range-btn');
      if (!btn || !btn.dataset.range) return;
      setTrendingRange(btn.dataset.range);
    });
  }
  if (trendingSourceGroup) {
    trendingSourceGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.trending-range-btn');
      if (!btn || !btn.dataset.source) return;
      setTrendingSource(btn.dataset.source);
    });
  }
  window.addEventListener('keydown', (e) => {
    const importModal = document.getElementById('importUrlModal');
    if (importModal && importModal.style.display !== 'none') {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeImportUrlModal(); }
      return;
    }
    if (e.key === 'F5' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (state.activeSection === 'trending') {
        e.preventDefault();
        loadAndRenderTrending(true);
      } else if (state.folders.length > 0 || state.missingFolders.length > 0) {
        e.preventDefault();
        refreshConnectedFolders();
      }
    }
  });

  // Navegação da Barra Lateral (Todos / Favoritos / Em Alta / Duplicados / Backups / Filamentos / Calculadora / Configurações)
  [navAllModels, navFavorites, navTrending, navDuplicates, navBackups, navFilaments, navCalculator, navSettings].forEach(navBtn => {
    if (!navBtn) return;
    navBtn.addEventListener('click', () => {
      const section = navBtn.dataset.section || 'all';
      setNavSection(section);
    });
  });

  // Chamada secundária: Exibir todas as pastas conectadas
  if (btnShowAllFolders) {
    btnShowAllFolders.addEventListener('click', () => {
      resetFolderFilter();
    });
  }

  // Criar/renomear/remover categorias (subpastas no disco)
  setupCategoryFeature();

  // Busca e Filtros
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.toLowerCase().trim();
      state.currentPage = 1;
      if (state.activeSection === 'filaments') {
        setFilamentSearch(state.searchQuery);
        renderFilamentPage();
        return;
      }
      renderGallery();
    });
  }

  filterBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      setFormatFilter(btn.dataset.filter || 'all');
    });
  });
  syncFormatFilterUI();

  // Controles de Tamanho de Página (50, 100, 150)
  [topPageSizeButtons, bottomPageSizeButtons].forEach(container => {
    if (!container) return;
    container.addEventListener('click', (e) => {
      const btn = e.target.closest('.page-size-btn');
      if (!btn) return;
      const newSize = parseInt(btn.dataset.size, 10);
      if ([50, 100, 150].includes(newSize)) {
        setPageSize(newSize);
      }
    });
  });

  // Seletor de Ordenação (Data, Nome, Tamanho)
  if (selectSortOrder) {
    selectSortOrder.value = state.sortOrder;
    selectSortOrder.addEventListener('change', (e) => {
      setSortOrder(e.target.value);
    });
  }


  if (btnSelectAllVisible) {
    btnSelectAllVisible.addEventListener('click', toggleSelectAllVisible);
  }

  if (btnCancelSelection) {
    btnCancelSelection.addEventListener('click', clearSelection);
  }

  // Navegação de Páginas
  if (btnPagePrev) {
    btnPagePrev.addEventListener('click', () => {
      if (state.currentPage > 1) {
        goToPage(state.currentPage - 1);
      }
    });
  }

  if (btnPageNext) {
    btnPageNext.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(state.filteredModelsCount / state.pageSize));
      if (state.currentPage < totalPages) {
        goToPage(state.currentPage + 1);
      }
    });
  }

  if (paginationNumbers) {
    paginationNumbers.addEventListener('click', (e) => {
      const btn = e.target.closest('.page-num-btn:not(.ellipsis)');
      if (!btn) return;
      const page = parseInt(btn.dataset.page, 10);
      if (page && page !== state.currentPage) {
        goToPage(page);
      }
    });
  }

  updatePageSizeButtonsUI();

  // Drag & Drop na Dropzone e na página
  setupDragAndDrop();

  // Modal Controls
  modalCloseBtn.addEventListener('click', closeViewerModal);
  if (btnModalOpenSlicer) {
    // Rótulo do botão principal: o fatiador em que o arquivo vai abrir
    const footerCfg = getSlicerButtonConfig();
    btnModalOpenSlicer.title = footerCfg.title;
    btnModalOpenSlicer.innerHTML = `${footerCfg.icon}<span>${escapeHtml(footerCfg.text)}</span>`;

    setupModelDraggable(btnModalOpenSlicer, getModalSlicerTarget);

    btnModalOpenSlicer.addEventListener('click', () => {
      const modelToOpen = getModalSlicerTarget();
      if (!modelToOpen) return;
      if (isScadModel(modelToOpen)) {
        openModelInScadCustomizer(modelToOpen, btnModalOpenSlicer);
        return;
      }
      openModelInSlicer(modelToOpen, btnModalOpenSlicer);
    });

    // Setinha ao lado do botão para abrir em outro fatiador
    const split = document.createElement('div');
    split.className = 'slicer-split slicer-split-modal';
    btnModalOpenSlicer.parentNode.insertBefore(split, btnModalOpenSlicer);
    split.appendChild(btnModalOpenSlicer);
    split.insertAdjacentHTML('beforeend', `<button class="btn-slicer-caret" type="button" title="Abrir em outro fatiador" aria-label="Abrir em outro fatiador" aria-haspopup="menu"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg></button>`);
    wireSlicerCaret(split.querySelector('.btn-slicer-caret'), getModalSlicerTarget, btnModalOpenSlicer);
  }
  initSlicerPicker();
  initFilamentStock({
    container: filamentsContainer,
    navBadge: document.getElementById('sidebarFilamentsCountBadge'),
    // O processo principal abre os links no navegador padrão do Windows
    openExternal: (url) => window.open(url, '_blank', 'noopener')
  });
  initCalculator({ container: calculatorContainer });
  // "Configurar fatiadores…" no menu da setinha abre a página Configurações
  document.addEventListener('vault3d:open-settings', () => {
    if (typeof closeViewerModal === 'function' && viewerModal && viewerModal.classList.contains('active')) closeViewerModal();
    setNavSection('settings');
  });
  // Novidades da versão: botão ao lado de Cards e abertura automática depois de atualizar
  initWhatsNew({
    button: document.getElementById('btnWhatsNew'),
    isAppVisible: () => {
      const dash = document.getElementById('dashboardLayout');
      return !!dash && dash.style.display !== 'none' && dash.offsetParent !== null;
    }
  });
  document.addEventListener('vault3d:navigate', (e) => {
    const section = e.detail && e.detail.section;
    if (section) setNavSection(section);
  });

  // Dica no modal do 3MF leva para a página Filamentos
  const modalFilamentList = document.getElementById('modalFilamentList');
  if (modalFilamentList) {
    modalFilamentList.addEventListener('click', (e) => {
      if (!e.target.closest('[data-open-filaments]')) return;
      if (typeof closeViewerModal === 'function' && viewerModal && viewerModal.classList.contains('active')) closeViewerModal();
      setNavSection('filaments');
    });
  }
  // Os botões mostram o último fatiador usado em cada arquivo (ou o padrão escolhido)
  onSlicersChanged(() => refreshSlicerLabels());
  if (modalPlateImg) {
    setupModelDraggable(modalPlateImg, getModalSlicerTarget);
  }
  viewerModal.addEventListener('click', (e) => {
    if (e.target === viewerModal) closeViewerModal();
  });
  window.addEventListener('keydown', (e) => {
    if (!viewerModal.classList.contains('active')) return;
    if (e.key === 'Escape') {
      closeViewerModal();
      return;
    }
    // Setas trocam de modelo, exceto quando o foco está num campo de texto
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const t = e.target;
      const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      if (typing) return;
      e.preventDefault();
      navigateViewerModal(e.key === 'ArrowLeft' ? -1 : 1);
    }
  });
  if (modalPathFolder) {
    new MutationObserver(syncModalPathShort).observe(modalPathFolder, { childList: true, characterData: true, subtree: true });
  }
  const btnPlatesPrev = document.getElementById('btnPlatesPrev');
  const btnPlatesNext = document.getElementById('btnPlatesNext');
  if (btnPlatesPrev) btnPlatesPrev.addEventListener('click', () => scrollPlates(-1));
  if (btnPlatesNext) btnPlatesNext.addEventListener('click', () => scrollPlates(1));
  if (platesList) {
    platesList.addEventListener('scroll', updatePlatesNav, { passive: true });
    // Roda do mouse sobre a faixa também passa as mesas
    platesList.addEventListener('wheel', (e) => {
      if (platesList.scrollWidth <= platesList.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        platesList.scrollBy({ left: e.deltaY });
      }
    }, { passive: false });
    if (window.ResizeObserver) new ResizeObserver(updatePlatesNav).observe(platesList);
  }
  if (btnModalPrev) btnModalPrev.addEventListener('click', () => navigateViewerModal(-1));
  if (btnModalNext) btnModalNext.addEventListener('click', () => navigateViewerModal(1));
  if (btnModalFavorite) {
    btnModalFavorite.addEventListener('click', () => {
      const item = state.modalItem;
      if (!item) return;
      toggleFavorite(item);
      updateModalHeaderExtras();
    });
  }

  btnResetView.addEventListener('click', resetModalCamera);
  btnToggleRotate.addEventListener('click', () => {
    state.isAutoRotating = !state.isAutoRotating;
    btnToggleRotate.style.color = state.isAutoRotating ? '#38bdf8' : 'var(--text-secondary)';
  });
  setupSvgViewControls();
  btnToggleWireframe.addEventListener('click', () => {
    if (state.modalMesh) {
      state.isWireframe = !state.isWireframe;
      state.modalMesh.material.wireframe = state.isWireframe;
      btnToggleWireframe.style.color = state.isWireframe ? '#38bdf8' : 'var(--text-secondary)';
    }
  });

  // Botões flutuantes: Abrir 3D e Retornar à foto da mesa
  if (btnOpen3DView) {
    btnOpen3DView.addEventListener('click', () => setViewerMode('3d'));
  }
  if (btnBackToPlate) {
    btnBackToPlate.addEventListener('click', () => setViewerMode('plate'));
  }
  if (modalPlateImg) {
    modalPlateImg.addEventListener('error', () => {
      const currentSrc = modalPlateImg.getAttribute('src');
      if (!currentSrc || currentSrc === '') return;
      if (state.activeModel && state.activeModel.thumbnailUrl && modalPlateImg.src !== state.activeModel.thumbnailUrl) {
        modalPlateImg.src = state.activeModel.thumbnailUrl;
      } else {
        modalPlateImg.style.display = 'none';
      }
    });
  }

  // Copiar caminho completo do arquivo ao clicar no botão ou no título
  if (btnCopyModalPath) {
    btnCopyModalPath.addEventListener('click', (e) => {
      e.stopPropagation();
      copyModalFullPath();
    });
  }

  // Abrir no Fatiador diretamente a partir do Modal 3D
  if (btnOpenModalSlicer) {
    btnOpenModalSlicer.style.display = 'inline-flex';
    btnOpenModalSlicer.addEventListener('click', (e) => {
      e.stopPropagation();
      const currentModel = state.activeModel;
      if (currentModel) {
        openModelInSlicer(currentModel, btnOpenModalSlicer);
      }
    });
  }


  // Inicializar Autenticação com Supabase / Magic Link
  initAuth((user) => {
    // Restaurar biblioteca salva apenas quando usuário estiver autenticado
    restoreSavedFolders();

    // No modo de teste (teste de fumaça) nada fala com a internet ao abrir
    if (!isTestMode()) {
      // Estatísticas de uso: só abertura/fechamento do app, nenhum dado de arquivo
      startUsageTracking(user);

      // Pré-aquecer silenciosamente o cache da seção Em Alta em background
      setTimeout(() => {
        prefetchTrendingSilent();
      }, 3500);
    }
  });

  // Resetar estado e visualização da biblioteca ao desconectar
  window.addEventListener('app:reset-library', () => {
    state.models = [];
    state.folders = [];
    state.missingFolders = [];
    state.currentPage = 1;
    state.activeSection = 'all';
    if (trendingContainer) trendingContainer.style.display = 'none';
    if (trendingRangeGroup) trendingRangeGroup.style.display = 'none';
    if (trendingSourceGroup) trendingSourceGroup.style.display = 'none';
    if (btnRefreshTrending) btnRefreshTrending.style.display = 'none';
    if (trendingUpdatedLabel) trendingUpdatedLabel.style.display = 'none';
    if (dropZone) dropZone.style.display = 'block';
    if (galleryContainer) galleryContainer.style.display = 'none';
    if (topPageSizeWrap) topPageSizeWrap.style.display = 'none';
    if (sortControlWrap) sortControlWrap.style.display = 'none';
    if (favoritesGrid) favoritesGrid.innerHTML = '';
    if (modelsGrid) modelsGrid.innerHTML = '';
    renderFolderChips();
    updateStatsBadge();
    updateDuplicatesFilterButton(0);
  });
}

/**
 * Copia o caminho completo do arquivo no disco para a área de transferência
 */
function copyModalFullPath() {
  if (!state.activeModel) return;
  const folderText = modalPathFolder ? modalPathFolder.textContent : '';
  const nameText = modalPathName ? modalPathName.textContent : state.activeModel.name;
  const fullPath = state.activeModel.fullDiskPath || `${folderText}${nameText}`;
  if (fullPath) {
    navigator.clipboard.writeText(fullPath).then(() => {
      showToast('Caminho copiado para a área de transferência! 📋', 'success');
    }).catch(() => {
      showToast(fullPath, 'info');
    });
  }
}

/** Em Alta, Filamentos, Calculadora e Configurações ocupam a área da biblioteca: a galeria fica escondida */
function isOffLibrarySection() {
  return state.activeSection === 'trending' || state.activeSection === 'settings' || state.activeSection === 'filaments' || state.activeSection === 'calculator';
}

/**
 * Alterna a seção ativa da biblioteca (Todos os Modelos, Favoritos, Em Alta, Duplicados)
 */
function setNavSection(section) {
  state.activeSection = section;
  state.currentPage = 1;

  [navAllModels, navFavorites, navTrending, navDuplicates, navBackups, navFilaments, navCalculator, navSettings].forEach(btn => {
    if (btn) btn.classList.toggle('active', btn.dataset.section === section);
  });
  updateCategoryHeaderLabel();

  // Páginas Configurações, Filamentos e Calculadora: escondem a biblioteca
  const isSettings = section === 'settings';
  const isFilaments = section === 'filaments';
  const isCalculator = section === 'calculator';
  if (settingsContainer) settingsContainer.style.display = isSettings ? 'flex' : 'none';
  if (filamentsContainer) filamentsContainer.style.display = isFilaments ? 'flex' : 'none';
  if (calculatorContainer) calculatorContainer.style.display = isCalculator ? 'flex' : 'none';
  document.body.classList.toggle('is-settings-page', isSettings);
  document.body.classList.toggle('is-filaments-page', isFilaments);
  document.body.classList.toggle('is-calculator-page', isCalculator);
  document.body.classList.toggle('is-trending-page', section === 'trending');
  if (searchInput) {
    if (!searchInput.dataset.libraryPlaceholder) searchInput.dataset.libraryPlaceholder = searchInput.placeholder;
    searchInput.placeholder = isFilaments ? 'Buscar carretel' : searchInput.dataset.libraryPlaceholder;
  }
  if (isSettings || isFilaments || isCalculator) {
    if (dropZone) dropZone.style.display = 'none';
    if (galleryContainer) galleryContainer.style.display = 'none';
    if (trendingContainer) trendingContainer.style.display = 'none';
    if (trendingRangeGroup) trendingRangeGroup.style.display = 'none';
    if (trendingSourceGroup) trendingSourceGroup.style.display = 'none';
    if (btnRefreshTrending) btnRefreshTrending.style.display = 'none';
    if (trendingUpdatedLabel) trendingUpdatedLabel.style.display = 'none';
    if (sortControlWrap) sortControlWrap.style.display = 'none';
    if (topPageSizeWrap) topPageSizeWrap.style.display = 'none';
    if (btnRefreshFolders) btnRefreshFolders.style.display = 'none';
    const _bimp = document.getElementById('btnImportUrl'); if (_bimp) _bimp.style.display = 'none';
    if (selectionActionBar) selectionActionBar.style.display = 'none';
    if (isFilaments) {
      if (currentViewTitle) currentViewTitle.textContent = 'Filamentos';
      if (shellSubtitle) shellSubtitle.textContent = 'Seus carretéis: marca, material, cor e quanto resta.';
      setFilamentSearch(searchInput ? searchInput.value : '');
      renderFilamentPage();
      return;
    }
    if (isCalculator) {
      if (currentViewTitle) currentViewTitle.textContent = 'Calculadora';
      if (shellSubtitle) shellSubtitle.textContent = 'Custo e preço de venda de uma peça.';
      showCalculator();
      return;
    }
    if (currentViewTitle) currentViewTitle.textContent = 'Configurações';
    if (shellSubtitle) shellSubtitle.textContent = 'Ajustes do Vault3D neste computador.';
    refreshSlicerSettings();
    refreshDatabaseSettings();
    return;
  }

  if (section === 'trending') {
    if (currentViewTitle) currentViewTitle.textContent = 'Em Alta';
    updateTrendingRangeUI();
    if (dropZone) dropZone.style.display = 'none';
    if (galleryContainer) galleryContainer.style.display = 'none';
    if (sortControlWrap) sortControlWrap.style.display = 'none';
    if (topPageSizeWrap) topPageSizeWrap.style.display = 'none';
    if (btnRefreshFolders) btnRefreshFolders.style.display = 'none';
    if (selectionActionBar) selectionActionBar.style.display = 'none';
    if (trendingContainer) trendingContainer.style.display = 'flex';
    if (trendingRangeGroup) trendingRangeGroup.style.display = 'inline-flex';
    if (trendingSourceGroup) trendingSourceGroup.style.display = 'inline-flex';
    if (btnRefreshTrending) btnRefreshTrending.style.display = 'inline-flex';
    loadAndRenderTrending(false);
    return;
  }

  if (trendingContainer) trendingContainer.style.display = 'none';
  if (trendingRangeGroup) trendingRangeGroup.style.display = 'none';
  if (trendingSourceGroup) trendingSourceGroup.style.display = 'none';
  if (btnRefreshTrending) btnRefreshTrending.style.display = 'none';
  if (trendingUpdatedLabel) trendingUpdatedLabel.style.display = 'none';
  if (shellSubtitle) {
    shellSubtitle.textContent = 'Seus arquivos STL, 3MF e SVG, lidos direto do seu computador.';
  }
  if (btnRefreshFolders) {
    btnRefreshFolders.style.display = state.folders.length > 0 ? 'inline-flex' : 'none';
  }
  const _bi = document.getElementById('btnImportUrl');
  if (_bi) _bi.style.display = 'inline-flex';
  if (state.models.length === 0) {
    if (dropZone) dropZone.style.display = 'block';
    if (galleryContainer) galleryContainer.style.display = 'none';
  } else {
    if (dropZone) dropZone.style.display = 'none';
    if (galleryContainer) galleryContainer.style.display = 'block';
  }

  if (currentViewTitle) {
    if (section === 'favorites') {
      currentViewTitle.textContent = 'Favoritos';
      if (shellSubtitle) shellSubtitle.textContent = 'Modelos marcados com estrela';
    } else if (section === 'duplicates') {
      currentViewTitle.textContent = 'Arquivos Duplicados';
      if (shellSubtitle) shellSubtitle.textContent = 'Modelos com conteúdo idêntico na biblioteca';
    } else if (section === 'backups') {
      currentViewTitle.textContent = 'Backups';
      if (shellSubtitle) shellSubtitle.textContent = 'Modelos com cópia de segurança local na pasta .vault3d-backups (mesmo diretório do arquivo).';
    } else {
      currentViewTitle.textContent = 'Todos os modelos';
    }
  }

  renderGallery();
}

/**
 * "Adicionar pasta": abre o seletor de pasta do Windows
 */
async function handleChooseFolder() {
  try {
    const res = await window.electronAPI.selectFolderDialog();
    if (!res.canceled && res.folderPath) await connectFolder(res.folderPath);
  } catch (err) {
    console.warn('Erro ao selecionar a pasta:', err);
    showToast('Não foi possível abrir o seletor de pasta.', 'error');
  }
}

const isSameFolderName = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

function hasConnectedFolder(name) {
  return state.folders.some(f => isSameFolderName(f.name, name));
}

/** Arquivos devolvidos pela varredura do disco, prontos para entrar na Biblioteca */
function toLibraryFiles(scan) {
  return scan.files.map(item => ({
    file: createDesktopFileProxy(item.fullDiskPath, item.name, item.size, item.lastModified),
    name: item.name,
    size: item.size,
    lastModified: item.lastModified,
    type: item.type,
    path: item.path,
    fullDiskPath: item.fullDiskPath
  }));
}

/**
 * Conecta uma pasta do disco, escolhida no seletor ou arrastada para a janela.
 * Devolve false quando o caminho não é uma pasta.
 */
async function connectFolder(folderPath) {
  const scan = await window.electronAPI.scanFolderDisk(folderPath);
  if (!scan.success) {
    if (scan.notFolder) return false;
    showToast(`Não foi possível ler a pasta: ${scan.message}`, 'error');
    return true;
  }
  if (hasConnectedFolder(scan.folderName)) {
    showToast(`A pasta "${scan.folderName}" já está na biblioteca.`, 'warning');
    return true;
  }
  if (scan.files.length === 0) {
    showToast(`Nenhum arquivo (.STL, .3MF ou .SVG) foi encontrado em "${scan.folderName}".`, 'warning');
    return true;
  }
  state.folderDiskPaths[scan.folderName] = scan.folderPath;
  saveFolderDiskPaths();
  await addFilesToLibrary(toLibraryFiles(scan), scan.folderName, { dirs: scan.dirs || [] });
  showToast(`Pasta "${scan.folderName}" adicionada com ${scan.files.length} modelo(s)!`, 'success');
  return true;
}

/**
 * Arrastar uma pasta do Windows para a janela conecta a pasta pelo caminho dela no disco
 */
function setupDragAndDrop() {
  ['dragenter', 'dragover'].forEach(name => {
    window.addEventListener(name, (e) => {
      // Card arrastado para mover: só as pastas da barra lateral aceitam
      if (moveDrag) return;
      e.preventDefault();
      dropZone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach(name => {
    window.addEventListener(name, (e) => {
      e.preventDefault();
      dropZone.classList.remove('drag-over');
    });
  });

  window.addEventListener('drop', async (e) => {
    if (moveDrag) { e.preventDefault(); return; }
    if (moveDrag || !e.dataTransfer) return;
    // Os caminhos são lidos antes de qualquer espera: depois do evento a lista fica vazia
    const paths = Array.from(e.dataTransfer.files)
      .map(file => window.electronAPI.getPathForFile(file))
      .filter(Boolean);
    if (paths.length === 0) return;

    let folders = 0;
    for (const droppedPath of paths) {
      try {
        if (await connectFolder(droppedPath)) folders++;
      } catch (err) {
        console.warn('Erro ao adicionar a pasta arrastada:', droppedPath, err);
        showToast('Não foi possível adicionar a pasta arrastada.', 'error');
      }
    }
    if (folders === 0) {
      showToast('Arraste a pasta inteira: arquivos soltos não entram na biblioteca.', 'warning');
    }
  });
}

/**
 * Determina o grupo de ordenação de um nome de arquivo:
 * Grupo 0: Alfabeto padrão ocidental/latino (A-Z, números 0-9, caracteres acentuados usuais pt/en/fr/es)
 * Grupo 1: Escritas e alfabetos não-padrão (Kanji, ideogramas chineses, hiragana, katakana, hangul, etc.)
 */
function getSortGroup(filename) {
  const dotIdx = filename.lastIndexOf('.');
  const baseName = dotIdx !== -1 ? filename.substring(0, dotIdx) : filename;

  // Busca a primeira letra ou caractere alfabético no nome do arquivo
  const match = baseName.match(/\p{L}/u);
  if (match) {
    const firstLetter = match[0];
    // Se pertencer ao alfabeto latino (A-Z, a-z, acentuações como á, é, ç, etc.)
    if (/\p{Script=Latin}/u.test(firstLetter)) {
      return 0; // Padrão ocidental
    }
    // Caso seja Kanji, Chinês, Japonês, Coreano, etc.
    return 1; // Fim da lista
  }

  // Se não contiver letras (ex: apenas números '009', '1126' ou símbolos)
  // Verifica se há caracteres CJK ou ideogramas presentes
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(baseName)) {
    return 1;
  }

  // Números e símbolos convencionais pertencem ao grupo padrão
  return 0;
}

/**
 * Comparador alfabético: coloca alfabetos ocidentais (A-Z, números) primeiro
 * e alfabetos com kanjis, ideogramas e desenhos no final da lista.
 */
function compareModelNames(nameA, nameB) {
  const groupA = getSortGroup(nameA);
  const groupB = getSortGroup(nameB);

  // Se estiverem em grupos diferentes, o grupo 0 (padrão) vem antes do 1 (não-padrão)
  if (groupA !== groupB) {
    return groupA - groupB;
  }

  // Dentro do mesmo grupo, aplica ordenação alfabética natural (sensível a números e case-insensitive)
  return nameA.localeCompare(nameB, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Altera o critério de ordenação da galeria, atualiza o select e persiste no localStorage
 */
function setSortOrder(newOrder) {
  const valid = ['date_desc', 'date_asc', 'name_asc', 'name_desc', 'size_desc', 'size_asc'];
  if (!valid.includes(newOrder)) return;

  state.sortOrder = newOrder;
  try {
    localStorage.setItem('antigravity_sort_order', newOrder);
  } catch (e) {}

  if (selectSortOrder && selectSortOrder.value !== newOrder) {
    selectSortOrder.value = newOrder;
  }

  state.currentPage = 1;
  renderGallery();

  const labels = {
    date_desc: 'Mais recentes primeiro 📅',
    date_asc: 'Mais antigos primeiro 📅',
    name_asc: 'Nome (A → Z) 🔤',
    name_desc: 'Nome (Z → A) 🔤',
    size_desc: 'Maior tamanho primeiro 📦',
    size_asc: 'Menor tamanho primeiro 📦'
  };
  showToast(`Ordenado por: ${labels[newOrder] || newOrder}`, 'info');
}

/**
 * Altera o filtro de formato (Todos, STL, 3MF, SVG, SCAD) e guarda a escolha para a próxima abertura
 */
function setFormatFilter(filter) {
  const valid = ['all', 'stl', '3mf', 'svg', 'scad'];
  if (!valid.includes(filter)) return;
  state.activeFilter = filter;
  state.currentPage = 1;
  try {
    localStorage.setItem(FORMAT_FILTER_STORAGE_KEY, filter);
  } catch (_) {}
  syncFormatFilterUI();
  renderGallery();
}

/** Aplica o destaque do filtro de formato salvo ao abrir o app */
function syncFormatFilterUI() {
  filterBtns.forEach(btn => {
    btn.classList.toggle('active', (btn.dataset.filter || 'all') === state.activeFilter);
  });
}

/**
 * Ordena a lista de modelos de acordo com o critério ativo no state.sortOrder
 */
function sortModels(items, sortOrder = state.sortOrder) {
  return items.slice().sort((a, b) => {
    switch (sortOrder) {
      case 'date_asc': { // Mais antigos primeiro
        const dateA = a.lastModified || (a.file && a.file.lastModified) || 0;
        const dateB = b.lastModified || (b.file && b.file.lastModified) || 0;
        if (dateA !== dateB) return dateA - dateB;
        return compareModelNames(a.name, b.name);
      }
      case 'date_desc': { // Mais recentes primeiro (Padrão)
        const dateA = a.lastModified || (a.file && a.file.lastModified) || 0;
        const dateB = b.lastModified || (b.file && b.file.lastModified) || 0;
        if (dateA !== dateB) return dateB - dateA;
        return compareModelNames(a.name, b.name);
      }
      case 'name_desc': { // Z -> A
        return compareModelNames(b.name, a.name);
      }
      case 'size_desc': { // Maior tamanho primeiro
        const sizeA = a.size || 0;
        const sizeB = b.size || 0;
        if (sizeA !== sizeB) return sizeB - sizeA;
        return compareModelNames(a.name, b.name);
      }
      case 'size_asc': { // Menor tamanho primeiro
        const sizeA = a.size || 0;
        const sizeB = b.size || 0;
        if (sizeA !== sizeB) return sizeA - sizeB;
        return compareModelNames(a.name, b.name);
      }
      case 'name_asc': // A -> Z
      default:
        return compareModelNames(a.name, b.name);
    }
  });
}

/**
 * Salva o mapa de caminhos de pastas do disco no localStorage
 */
function saveFolderDiskPaths() {
  try {
    localStorage.setItem('vault3d_folder_disk_paths', JSON.stringify(state.folderDiskPaths || {}));
  } catch (e) {
    console.warn('Erro ao salvar caminhos de pasta no localStorage:', e);
  }
}

/** Guarda a categoria (pasta/subpasta) ativa para reabrir exatamente onde o usuário estava */
function saveActiveCategory() {
  try {
    if (!state.activeFolderId) {
      localStorage.removeItem(ACTIVE_CATEGORY_STORAGE_KEY);
      return;
    }
    const folder = state.folders.find(f => f.id === state.activeFolderId);
    localStorage.setItem(ACTIVE_CATEGORY_STORAGE_KEY, JSON.stringify({
      folderId: state.activeFolderId,
      folderName: folder ? folder.name : null,
      subfolderPath: state.activeSubfolderPath || null
    }));
  } catch (_) {}
}

/** Guarda quais categorias estavam recolhidas na barra lateral */
function saveCollapsedFolders() {
  try {
    localStorage.setItem(COLLAPSED_CATEGORIES_STORAGE_KEY, JSON.stringify(Array.from(state.collapsedFolders)));
  } catch (_) {}
}

/** Nome amigável da categoria ativa, para o cabeçalho da página */
function getActiveCategoryLabel() {
  if (!state.activeFolderId || !['all', 'favorites', 'duplicates', 'backups'].includes(state.activeSection)) return '';
  const folder = state.folders.find(f => f.id === state.activeFolderId);
  if (!folder) return '';
  return state.activeSubfolderPath ? `${folder.name} / ${state.activeSubfolderPath}` : folder.name;
}

function updateCategoryHeaderLabel() {
  window.dispatchEvent(new CustomEvent('vault3d:category-label', { detail: getActiveCategoryLabel() }));
}

/** Restaura a categoria ativa depois que as Pastas conectadas voltam do IndexedDB */
function restoreActiveCategory() {
  const saved = readStoredJson(ACTIVE_CATEGORY_STORAGE_KEY, null);
  if (!saved || !saved.folderId) return;
  const folder = state.folders.find(f => f.id === saved.folderId)
    || state.folders.find(f => isSameFolderName(f.name, saved.folderName));
  if (!folder) return;
  const subPath = saved.subfolderPath || null;
  if (subPath) {
    const known = (state.folderDirs[folder.id] || []);
    const fromModels = extractFolderTree(folder, state.models).some(s => s.path === subPath);
    if (!known.includes(subPath) && !fromModels) return;
  }
  selectFolder(folder.id, subPath);
}

/**
 * Alterna o estado de favorito de um modelo
 */
function toggleFavorite(model) {
  const favs = loadFavorites();
  if (model.isFavorite) {
    removeFileFavorite(favs, model);
    model.isFavorite = false;
    showToast(`"${model.name}" removido dos favoritos.`);
  } else {
    addFileFavorite(favs, model);
    model.isFavorite = true;
    showToast(`"${model.name}" adicionado aos favoritos! ⭐`, 'success');
  }
  saveFavorites(favs);
  renderGallery();
}

/**
 * Gera uma impressão digital única (fingerprint SHA-256) do arquivo.
 * Para arquivos pequenos (<= 2MB), processa o buffer completo.
 * Para arquivos grandes (> 2MB), usa amostragem ultra-rápida: tamanho + 64KB início + 64KB meio + 64KB fim.
 */
async function computeFileFingerprint(file) {
  if (!file) return null;
  try {
    const CHUNK_SIZE = 64 * 1024; // 64 KB
    let bufferToHash;

    if (file.size <= 2 * 1024 * 1024) {
      bufferToHash = await file.arrayBuffer();
    } else {
      const slice1 = file.slice(0, CHUNK_SIZE);
      const mid = Math.floor(file.size / 2);
      const slice2 = file.slice(mid, mid + CHUNK_SIZE);
      const slice3 = file.slice(file.size - CHUNK_SIZE, file.size);

      const [buf1, buf2, buf3] = await Promise.all([
        slice1.arrayBuffer(),
        slice2.arrayBuffer(),
        slice3.arrayBuffer()
      ]);

      const sizeBuf = new ArrayBuffer(8);
      new DataView(sizeBuf).setBigUint64(0, BigInt(file.size), false);

      const totalLen = 8 + buf1.byteLength + buf2.byteLength + buf3.byteLength;
      const combined = new Uint8Array(totalLen);
      combined.set(new Uint8Array(sizeBuf), 0);
      combined.set(new Uint8Array(buf1), 8);
      combined.set(new Uint8Array(buf2), 8 + buf1.byteLength);
      combined.set(new Uint8Array(buf3), 8 + buf1.byteLength + buf2.byteLength);

      bufferToHash = combined.buffer;
    }

    const hashBuffer = await crypto.subtle.digest('SHA-256', bufferToHash);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  } catch (err) {
    console.warn('Erro ao calcular fingerprint do arquivo:', file.name, err);
    return null; // sem o hash o arquivo simplesmente não entra na comparação de duplicados
  }
}

/**
 * Atualiza o status de arquivos duplicados em toda a coleção
 */
async function updateDuplicatesState() {
  const hashMap = new Map();

  // 1. Garantir que todos os modelos tenham seu fingerprint calculado
  for (const model of state.models) {
    if (!model.fingerprint && model.file) {
      model.fingerprint = await computeFileFingerprint(model.file);
    }
    if (model.fingerprint) {
      if (!hashMap.has(model.fingerprint)) {
        hashMap.set(model.fingerprint, []);
      }
      hashMap.get(model.fingerprint).push(model);
    }
  }

  // 2. Marcar quais modelos são cópias duplicadas
  let totalDuplicatesCount = 0;
  for (const model of state.models) {
    const list = model.fingerprint ? hashMap.get(model.fingerprint) : [];
    if (list && list.length > 1) {
      model.isDuplicate = true;
      const others = list.filter(m => m.id !== model.id);
      model.duplicatesCount = others.length;
      model.duplicateOrigins = others.map(m => `${m.folderName} / ${m.name}`).join(', ');
      totalDuplicatesCount++;
    } else {
      model.isDuplicate = false;
      model.duplicatesCount = 0;
      model.duplicateOrigins = '';
    }
  }

  // 3. Atualizar botão do filtro de duplicados na barra de ferramentas
  updateDuplicatesFilterButton(totalDuplicatesCount);

  // 4. Re-renderizar galeria para refletir selos e filtros
  renderGallery();
}

/**
 * Atualiza a visibilidade e o contador de duplicados na navegação da sidebar
 */
function updateBackupsNavUI() {
  const backupCount = state.models.filter(m => !!m.hasBackup).length;
  if (sidebarBackupsCountBadge) sidebarBackupsCountBadge.textContent = backupCount;
  if (navBackups) {
    navBackups.style.display = 'flex';
  }
}

function normalizeDiskPathKey(p) {
  return String(p || '').trim().replace(/\\/g, '/').toLowerCase();
}

async function refreshBackupStatusesForModels(models) {
  const api = window.electronAPI;
  const list = (models || []).filter(m => m && getModelDiskPath(m));
  if (!api || typeof api.getModelBackupStatuses !== 'function' || list.length === 0) {
    if (!api || typeof api.getModelBackupStatuses !== 'function') {
      list.forEach(m => { m.hasBackup = false; m.backupInfo = null; });
    }
    updateBackupsNavUI();
    if (sidebarBackupsCountBadge) sidebarBackupsCountBadge.textContent = state.models.filter(m => !!m.hasBackup).length;
    return;
  }
  const paths = [...new Set(list.map(m => getModelDiskPath(m)))];
  let statusMap = {};
  try {
    statusMap = await api.getModelBackupStatuses(paths);
  } catch (err) {
    console.warn('Falha ao consultar status de backups:', err);
    return;
  }
  const byKey = new Map();
  Object.keys(statusMap || {}).forEach(k => byKey.set(normalizeDiskPathKey(k), statusMap[k]));
  list.forEach(model => {
    const info = byKey.get(normalizeDiskPathKey(getModelDiskPath(model)));
    model.hasBackup = !!(info && info.hasBackup);
    model.backupInfo = info || null;
  });
  updateBackupsNavUI();
  if (sidebarBackupsCountBadge) sidebarBackupsCountBadge.textContent = state.models.filter(m => !!m.hasBackup).length;
  if (state.activeModel) {
    const active = state.models.find(m => m.id === state.activeModel.id);
    if (active) { state.activeModel.hasBackup = !!active.hasBackup; state.activeModel.backupInfo = active.backupInfo || null; updateModalBackupButton(active); }
  }
  renderGallery();
}

function formatBackupMeta(info) {
  if (!info || !info.hasBackup) return 'Sem backup local.';
  const when = info.backupLastModified ? new Date(info.backupLastModified).toLocaleString('pt-BR') : 'data desconhecida';
  const size = typeof info.backupSize === 'number' ? formatBytes(info.backupSize) : '';
  return 'Backup salvo em ' + when + (size ? ' · ' + size : '');
}

function updateModalBackupButton(model) {
  const btn = document.getElementById('btnModalBackup');
  if (!btn) return;
  const has = !!(model && model.hasBackup);
  btn.classList.toggle('has-backup', has);
  btn.setAttribute('aria-pressed', has ? 'true' : 'false');
  btn.title = has ? 'Backup disponível (clique para restaurar/atualizar)' : 'Criar backup local';
}

function closeBackupActionModal() {
  const modal = document.getElementById('backupActionModal');
  if (modal) modal.style.display = 'none';
  window.__backupActionModel = null;
}

function openBackupActionModal(model) {
  if (!model) return;
  const modal = document.getElementById('backupActionModal');
  if (!modal) return;
  window.__backupActionModel = model;
  const title = document.getElementById('backupActionTitle');
  const desc = document.getElementById('backupActionDesc');
  const meta = document.getElementById('backupActionMeta');
  if (title) title.textContent = model.hasBackup ? 'Backup do modelo' : 'Criar backup';
  if (desc) desc.textContent = model.hasBackup
    ? '"' + model.name + '" já possui um backup local. Você pode restaurar o backup (substitui o arquivo atual) ou atualizar o backup com a versão atual.'
    : 'Criar uma cópia de segurança de "' + model.name + '" na pasta .vault3d-backups (mesmo diretório do arquivo)?';
  if (meta) meta.textContent = formatBackupMeta(model.backupInfo);
  const btnRestore = document.getElementById('btnRestoreBackupAction');
  const btnUpdate = document.getElementById('btnUpdateBackupAction');
  if (btnRestore) {
    btnRestore.textContent = 'Restaurar backup';
    btnRestore.style.display = model.hasBackup ? '' : 'none';
  }
  if (btnUpdate) {
    btnUpdate.textContent = model.hasBackup ? 'Atualizar backup' : 'Criar backup';
  }
  modal.style.display = 'flex';
}

async function createBackupForModel(model, { overwrite = false, silent = false } = {}) {
  if (!model) return false;
  const api = window.electronAPI;
  const fullPath = getModelDiskPath(model);
  if (!api || typeof api.createModelBackup !== 'function' || !fullPath) {
    showToast('Backup disponível apenas no app desktop.', 'warning');
    return false;
  }
  try {
    const res = await api.createModelBackup(fullPath, { overwrite });
    if (res && res.success) {
      model.hasBackup = true;
      model.backupInfo = res;
      updateBackupsNavUI();
      updateStatsBadge();
      refreshCardBackupUI(model);
      if (state.activeModel && state.activeModel.id === model.id) updateModalBackupButton(model);
      if (!silent) showToast(overwrite ? 'Backup atualizado.' : 'Backup criado com sucesso.', 'success');
      return true;
    }
    if (res && res.alreadyExists) {
      model.hasBackup = true;
      model.backupInfo = res;
      refreshCardBackupUI(model);
      openBackupActionModal(model);
      return false;
    }
    showToast((res && res.message) || 'Não foi possível criar o backup.', 'error');
    return false;
  } catch (err) {
    showToast('Erro ao criar backup: ' + err.message, 'error');
    return false;
  }
}

async function restoreBackupForModel(model) {
  if (!model) return false;
  const api = window.electronAPI;
  const fullPath = getModelDiskPath(model);
  if (!api || typeof api.restoreModelBackup !== 'function' || !fullPath) {
    showToast('Restauração disponível apenas no app desktop.', 'warning');
    return false;
  }
  try {
    const res = await api.restoreModelBackup(fullPath);
    if (!res || !res.success) {
      showToast((res && res.message) || 'Não foi possível restaurar o backup.', 'error');
      return false;
    }
    model.size = typeof res.size === 'number' ? res.size : model.size;
    model.lastModified = typeof res.lastModified === 'number' ? res.lastModified : Date.now();
    model.fullDiskPath = res.restoredPath || fullPath;
    model.file = createDesktopFileProxy(model.fullDiskPath, model.name, model.size, model.lastModified);
    model.thumbnailUrl = null;
    model.defaultThumbnailUrl = null;
    model.metadata = null;
    model.slicerData = null;
    model.plates = [];
    model.extras = undefined;
    model.fingerprint = null;
    model.isDuplicate = false;
    model.duplicatesCount = 0;
    model.duplicateOrigins = '';
    model.hasBackup = true;
    model.backupInfo = { hasBackup: true, backupPath: res.backupPath, backupSize: res.backupSize, backupLastModified: res.backupLastModified };

    refreshCardBackupUI(model);
    updateCardThumbnail(model);
    if (state.activeModel && state.activeModel.id === model.id) {
      fillModalDetails(model);
      updateModalFilePath(model);
      updateModalBackupButton(model);
      const img = document.getElementById('modalPlateImg');
      if (img) img.removeAttribute('src');
    }
    updateBackupsNavUI();
    updateStatsBadge();
    renderGallery();
    await updateDuplicatesState();
    await refreshBackupStatusesForModels([model]);
    showToast('Backup restaurado. O arquivo atual foi substituído pela cópia de segurança.', 'success');
    return true;
  } catch (err) {
    showToast('Erro ao restaurar backup: ' + err.message, 'error');
    return false;
  }
}

function refreshCardBackupUI(model) {
  const card = document.querySelector('.model-card[data-id="' + CSS.escape(String(model.id)) + '"]');
  if (!card) {
    // fallback: rerender
    renderGallery();
    return;
  }
  card.classList.toggle('has-backup', !!model.hasBackup);
  const btn = card.querySelector('.btn-card-backup');
  if (btn) {
    btn.classList.toggle('has-backup', !!model.hasBackup);
    btn.title = model.hasBackup ? 'Backup disponível (clique para restaurar/atualizar)' : 'Criar backup local';
    btn.setAttribute('aria-label', btn.title);
  }
  let badge = card.querySelector('.badge-backup-card');
  const thumb = card.querySelector('.card-thumbnail-wrapper');
  if (model.hasBackup) {
    if (!badge && thumb) {
      badge = document.createElement('span');
      badge.className = 'badge-backup-card';
      badge.textContent = 'Backup';
      thumb.appendChild(badge);
    }
  } else if (badge) {
    badge.remove();
  }
}

function updateDuplicatesFilterButton(duplicatesCount) {
  if (sidebarDuplicatesCountBadge) sidebarDuplicatesCountBadge.textContent = duplicatesCount;
  if (navDuplicates) {
    navDuplicates.style.display = duplicatesCount > 0 ? 'flex' : 'none';
  }
  if (duplicatesCount === 0 && state.activeSection === 'duplicates') {
    setNavSection('all');
  }
  updateBackupsNavUI();
  // Mantém o bloco de duplicados da faixa de resumo em dia após a varredura
  updateStatsBadge();
}

/**
 * Depois de carregar ou atualizar a biblioteca, apaga do cache as miniaturas de arquivos que não existem mais
 */
let thumbnailPruneTimer = null;
function scheduleThumbnailCachePrune() {
  clearTimeout(thumbnailPruneTimer);
  thumbnailPruneTimer = setTimeout(async () => {
    const keys = state.models.map(getModelCacheKey);
    const removed = await pruneThumbnailCache(keys, state.folders.map(f => f.name));
    if (removed > 0) console.log(`Cache de miniaturas: ${removed} entrada(s) antiga(s) removida(s).`);
  }, 8000);
}

/**
 * Arquivo do disco com a mesma interface de um File, lido sob demanda pelo processo principal
 * (sem carregar gigabytes de arquivos na memória).
 */
function createDesktopFileProxy(fullDiskPath, name, size, lastModified) {
  // O IPC entrega um Buffer: copia só o trecho dele para um ArrayBuffer próprio
  const toArrayBuffer = raw => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return {
    name,
    size: size || 0,
    lastModified: lastModified || Date.now(),
    fullDiskPath,
    async arrayBuffer() {
      return toArrayBuffer(await window.electronAPI.readFile(fullDiskPath));
    },
    slice(start = 0, end = size) {
      const targetStart = Math.max(0, start);
      const targetEnd = Math.min(size, end !== undefined ? end : size);
      const chunkLength = Math.max(0, targetEnd - targetStart);
      return {
        size: chunkLength,
        async arrayBuffer() {
          return toArrayBuffer(await window.electronAPI.readFileChunk(fullDiskPath, targetStart, chunkLength));
        }
      };
    }
  };
}

let isRestoringSavedFolders = false;

/**
 * Ao abrir o app, conecta de novo as pastas salvas. A que não for achada no disco fica
 * na barra lateral como "não encontrada", para o usuário localizar ou remover.
 */
async function restoreSavedFolders() {
  if (isRestoringSavedFolders) return;
  isRestoringSavedFolders = true;

  try {
    const missing = [];
    let restored = 0;
    for (const saved of await getAllFoldersFromDB()) {
      if (Array.isArray(saved.dirs)) state.folderDirs[saved.id] = saved.dirs;
      if (hasConnectedFolder(saved.name)) continue;
      // Os antigos Modelos de Exemplo não são uma pasta do disco: o registro sai
      if (saved.isSample) {
        await removeFolderFromDB(saved.id);
      } else if (await restoreFolder(saved)) {
        restored++;
      } else {
        missing.push(saved);
      }
    }
    state.missingFolders = missing;
    renderFolderChips();
    restoreActiveCategory();
    updateCategoryHeaderLabel();

    if (restored > 0) {
      showToast(`Biblioteca restaurada com ${state.folders.length} pasta(s) salva(s)! 📂`, 'success');
      scheduleThumbnailCachePrune();
    }
    if (missing.length > 0) {
      showToast(
        missing.length === 1
          ? `A pasta "${missing[0].name}" não foi encontrada. Veja na barra lateral.`
          : `${missing.length} pastas salvas não foram encontradas. Veja na barra lateral.`,
        'warning'
      );
    }
    if (state.models.length > 0) refreshBackupStatusesForModels(state.models).catch(console.warn);
  } finally {
    isRestoringSavedFolders = false;
  }
}

/** Conecta uma pasta salva. Devolve false quando ela não é achada no disco. */
async function restoreFolder(saved) {
  // Registros antigos podem estar sem o caminho: vale o guardado à parte ou o nome da pasta
  const candidate = saved.diskPath || state.folderDiskPaths[saved.name] || saved.name;
  try {
    const scan = await window.electronAPI.scanFolderDisk(candidate);
    if (!scan.success) return false;
    state.folderDiskPaths[saved.name] = scan.folderPath;
    saveFolderDiskPaths();
    await addFilesToLibrary(toLibraryFiles(scan), saved.name, {
      folderId: saved.id,
      dirs: scan.dirs || saved.dirs || [],
      persist: saved.diskPath !== scan.folderPath || Array.isArray(saved.dirs)
    });
    return true;
  } catch (err) {
    console.warn('Falha ao restaurar a pasta salva:', saved.name, err);
    return false;
  }
}

/**
 * Pasta não encontrada: o usuário aponta onde ela está agora. Se o nome mudou,
 * os favoritos e as capas acompanham o nome novo.
 */
async function locateMissingFolder(missing) {
  const res = await window.electronAPI.selectFolderDialog();
  if (res.canceled || !res.folderPath) return;

  const scan = await window.electronAPI.scanFolderDisk(res.folderPath);
  if (!scan.success) {
    showToast(`Não foi possível ler a pasta: ${scan.message}`, 'error');
    return;
  }
  if (hasConnectedFolder(scan.folderName)) {
    showToast(`A pasta "${scan.folderName}" já está na biblioteca.`, 'warning');
    return;
  }
  if (scan.files.length === 0) {
    showToast(`Nenhum arquivo (.STL, .3MF ou .SVG) foi encontrado em "${scan.folderName}".`, 'warning');
    return;
  }

  if (!isSameFolderName(missing.name, scan.folderName)) {
    const favs = loadFavorites();
    if (renameFolderFavorites(favs, missing.name, scan.folderName)) saveFavorites(favs);
    renameFolderModelLinks(missing.name, scan.folderName);
    await renameFolderInThumbnailCache(missing.name, scan.folderName);
    delete state.folderDiskPaths[missing.name];
  }
  state.missingFolders = state.missingFolders.filter(f => f.id !== missing.id);
  state.folderDiskPaths[scan.folderName] = scan.folderPath;
  saveFolderDiskPaths();
  await addFilesToLibrary(toLibraryFiles(scan), scan.folderName, { folderId: missing.id, dirs: scan.dirs || [] });
  showToast(`Pasta "${scan.folderName}" localizada! 📂`, 'success');
}

/** Tira da biblioteca uma pasta que não foi encontrada. Os favoritos continuam guardados. */
async function removeMissingFolder(missing) {
  state.missingFolders = state.missingFolders.filter(f => f.id !== missing.id);
  await removeFolderFromDB(missing.id);
  await dbSync.deleteFolder(missing.id);
  renderFolderChips();
  showToast(`Pasta "${missing.name}" removida da biblioteca.`);
}

/**
 * Adiciona uma pasta e seus arquivos 3D à biblioteca existente (suporte a múltiplas pastas)
 */
async function addFilesToLibrary(files, folderName, { persist = true, folderId: existingFolderId = null, dirs = [] } = {}) {
  const folderId = existingFolderId || ('folder-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5));
  const savedFavs = loadFavorites();

  const newModels = files.map((item, index) => ({
    id: `model-${folderId}-${index}-${Date.now()}`,
    folderId,
    folderName,
    file: item.file,
    name: item.name,
    size: item.size,
    lastModified: item.lastModified || (item.file && item.file.lastModified) || Date.now(),
    type: item.type,
    path: item.path,
    fullDiskPath: item.fullDiskPath,
    fullFolderDirectory: dirOfDiskPath(item.fullDiskPath),
    isFavorite: false,
    thumbnailUrl: null,
    metadata: null,
    slicerData: null,
    plates: [],
    loadingThumbnail: false,
    fingerprint: null,
    isDuplicate: false,
    duplicatesCount: 0,
    duplicateOrigins: ''
  }));
  if (applyFavorites(savedFavs, newModels)) saveFavorites(savedFavs);
  applyModelLinks(newModels);

  // Evitar duplicar pasta se já existir com o mesmo nome ou ID
  const existingFolderIndex = state.folders.findIndex(f => 
    (existingFolderId && f.id === existingFolderId) || 
    (f.name && f.name.toLowerCase() === folderName.toLowerCase())
  );

  if (existingFolderIndex !== -1) {
    const existing = state.folders[existingFolderIndex];
    // Limpar modelos antigos dessa pasta para evitar duplicatas em memória
    state.models = state.models.filter(m => m.folderId !== existing.id);
    state.folders.splice(existingFolderIndex, 1);
  }

  // Registrar a pasta e suas categorias (subpastas) no estado
  state.folders.push({
    id: folderId,
    name: folderName,
    count: newModels.length,
    diskPath: state.folderDiskPaths[folderName] || null
  });
  state.folderDirs[folderId] = Array.from(new Set(dirs.map(d => String(d).replace(/\\/g, '/')))).sort();
  state.missingFolders = state.missingFolders.filter(f => !isSameFolderName(f.name, folderName));

  if (persist) {
    await saveFolderRecord({
      id: folderId,
      name: folderName,
      count: newModels.length,
      diskPath: state.folderDiskPaths[folderName] || null,
      dirs: state.folderDirs[folderId]
    });
  }

  // Acrescentar modelos ao acervo global
  state.models.push(...newModels);

  // Ordenar todos os modelos alfabeticamente (A-Z ocidentais primeiro, Kanjis/CJK ao final)
  state.models.sort((a, b) => compareModelNames(a.name, b.name));

  // Atualizar visualização para exibir a galeria (exceto se o usuário estiver na aba Em Alta)
  if (!isOffLibrarySection() && state.models.length > 0) {
    dropZone.style.display = 'none';
    galleryContainer.style.display = 'block';
  }

  renderFolderChips();
  updateStatsBadge();
  if (!isOffLibrarySection()) {
    renderGallery();
  }

  // Calcular impressões digitais e detectar duplicatas em background
  updateDuplicatesState();
  refreshBackupStatusesForModels(newModels).catch(console.warn);
}

let isRefreshingFolders = false;

/**
 * Re-escaneia incrementalmente todas as pastas conectadas para detectar novos arquivos
 * ou arquivos removidos/atualizados sem perder miniaturas já carregadas nem filtros ativos.
 */
async function refreshLibrary() { return refreshConnectedFolders(); }

async function refreshConnectedFolders() {
  if (isRefreshingFolders) return;
  if (state.folders.length === 0 && state.missingFolders.length === 0) {
    showToast('Nenhuma pasta conectada para atualizar.', 'info');
    return;
  }

  isRefreshingFolders = true;
  const labelSpan = btnRefreshFolders ? btnRefreshFolders.querySelector('span') : null;
  if (btnRefreshFolders) {
    btnRefreshFolders.disabled = true;
    btnRefreshFolders.classList.add('is-refreshing');
  }
  if (labelSpan) labelSpan.textContent = 'Atualizando...';

  const normRelKey = (p, fName) => {
    let rel = (p || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (fName && rel.toLowerCase().startsWith(fName.toLowerCase() + '/')) {
      rel = rel.substring(fName.length + 1);
    }
    return rel.toLowerCase();
  };

  try {
    // Pastas que não tinham sido encontradas podem ter voltado (HD externo, nuvem)
    let totalAdded = 0;
    for (const missing of [...state.missingFolders]) {
      if (await restoreFolder(missing)) {
        totalAdded += state.folders.find(f => f.id === missing.id)?.count || 0;
      }
    }

    const savedFolders = await getAllFoldersFromDB();
    const savedFavs = loadFavorites();

    let totalRemoved = 0;
    let totalUpdated = 0;

    for (const folder of [...state.folders]) {
      const savedEntry = savedFolders.find(
        sf => sf.id === folder.id || isSameFolderName(sf.name, folder.name)
      );
      const diskPathCandidate = getFolderRootPath(folder) || savedEntry?.diskPath || folder.name;

      let scan = null;
      try {
        scan = await window.electronAPI.scanFolderDisk(diskPathCandidate);
      } catch (errScan) {
        console.warn('Falha ao atualizar pasta no disco:', folder.name, errScan);
      }
      // Indisponível agora: os modelos já carregados continuam na tela
      if (!scan || !scan.success) continue;

      const rootPath = scan.folderPath;
      state.folderDiskPaths[folder.name] = rootPath;
      saveFolderDiskPaths();
      state.folderDirs[folder.id] = Array.from(new Set((scan.dirs || []).map(d => String(d).replace(/\\/g, '/')))).sort();
      const scannedFiles = toLibraryFiles(scan);

      const existingModels = state.models.filter(m => m.folderId === folder.id);
      const existingByKey = new Map();
      existingModels.forEach(m => {
        existingByKey.set(normRelKey(m.path || m.name, folder.name), m);
      });

      const seenKeys = new Set();

      scannedFiles.forEach((item, index) => {
        const key = normRelKey(item.path || item.name, folder.name);
        seenKeys.add(key);
        const existing = existingByKey.get(key);

        if (existing) {
          const itemLastMod = item.lastModified || (item.file && item.file.lastModified) || 0;
          const sizeChanged = typeof item.size === 'number' && existing.size !== item.size;
          const timeChanged = itemLastMod > 0 && existing.lastModified > 0 && existing.lastModified !== itemLastMod;

          if (sizeChanged || timeChanged) {
            existing.size = item.size;
            existing.lastModified = itemLastMod || existing.lastModified;
            existing.file = item.file;
            existing.thumbnailUrl = null;
            existing.defaultThumbnailUrl = null;
            existing.metadata = null;
            existing.slicerData = null;
            existing.plates = [];
            existing.extras = undefined;
            existing.fingerprint = null;
            totalUpdated++;
          }
        } else {
          const newModel = {
            id: `model-${folder.id}-sync-${Date.now()}-${index}-${Math.random().toString(36).substr(2, 4)}`,
            folderId: folder.id,
            folderName: folder.name,
            file: item.file,
            name: item.name,
            size: item.size,
            lastModified: item.lastModified || (item.file && item.file.lastModified) || Date.now(),
            type: item.type,
            path: item.path,
            isFavorite: false,
            thumbnailUrl: null,
            metadata: null,
            slicerData: null,
            plates: [],
            loadingThumbnail: false,
            fingerprint: null,
            isDuplicate: false,
            duplicatesCount: 0,
            duplicateOrigins: '',
            fullDiskPath: item.fullDiskPath,
            fullFolderDirectory: dirOfDiskPath(item.fullDiskPath)
          };
          if (applyFavorites(savedFavs, [newModel])) saveFavorites(savedFavs);
          state.models.push(newModel);
          totalAdded++;
        }
      });

      // Remover modelos que foram deletados ou movidos para fora da pasta pelo Explorer
      const removedIds = new Set();
      existingByKey.forEach((model, key) => {
        if (!seenKeys.has(key)) {
          removedIds.add(model.id);
          state.selectedModelIds.delete(model.id);
          if (state.activeModel && state.activeModel.id === model.id) {
            closeViewerModal();
          }
          totalRemoved++;
        }
      });

      if (removedIds.size > 0) {
        state.models = state.models.filter(m => !removedIds.has(m.id));
      }

      folder.count = state.models.filter(m => m.folderId === folder.id).length;
      await saveFolderRecord({
        id: folder.id,
        name: folder.name,
        count: folder.count,
        diskPath: rootPath,
        dirs: state.folderDirs[folder.id]
      });
    }

    applyModelLinks(state.models);
  await dbSync.importLegacyIfNeeded();
  await dbSync.hydrateModels(state.models);

    if (totalAdded > 0 || totalRemoved > 0 || totalUpdated > 0) {
      state.models.sort((a, b) => compareModelNames(a.name, b.name));
      renderFolderChips();
      updateStatsBadge();
      renderGallery();
      updateDuplicatesState();
      refreshBackupStatusesForModels(state.models).catch(console.warn);

      if (totalAdded > 0 && totalRemoved === 0) {
        showToast(
          totalAdded === 1
            ? '✨ 1 novo arquivo encontrado e adicionado à galeria!'
            : `✨ ${totalAdded} novos arquivos encontrados e adicionados à galeria!`,
          'success'
        );
      } else if (totalAdded === 0 && totalRemoved > 0) {
        showToast(
          totalRemoved === 1
            ? '1 arquivo que não está mais na pasta foi removido da galeria.'
            : `${totalRemoved} arquivos que não estão mais na pasta foram removidos da galeria.`,
          'info'
        );
      } else if (totalAdded > 0 && totalRemoved > 0) {
        showToast(`✨ Biblioteca atualizada: +${totalAdded} novo(s), -${totalRemoved} removido(s).`, 'success');
      } else {
        showToast(`🔄 ${totalUpdated} arquivo(s) modificado(s) atualizado(s)!`, 'success');
      }
    } else {
      renderFolderChips();
      updateStatsBadge();
      refreshBackupStatusesForModels(state.models).catch(console.warn);
      showToast('Tudo em dia! Nenhum arquivo novo encontrado nas pastas.', 'info');
    }
    scheduleThumbnailCachePrune();
  } catch (err) {
    console.error('Erro ao atualizar pastas conectadas:', err);
    showToast('Erro ao atualizar pastas: ' + err.message, 'error');
  } finally {
    isRefreshingFolders = false;
    if (btnRefreshFolders) {
      btnRefreshFolders.disabled = false;
      btnRefreshFolders.classList.remove('is-refreshing');
    }
    if (labelSpan) labelSpan.textContent = 'Atualizar';
  }
}

/**
 * Remove uma pasta específica e todos os seus modelos associados da biblioteca
 */
async function removeFolder(folderId) {
  const folderIndex = state.folders.findIndex(f => f.id === folderId);
  if (folderIndex === -1) return;

  const folderName = state.folders[folderIndex].name;

  // Revogar URLs de miniaturas criadas para os modelos dessa pasta
  const modelsToRemove = state.models.filter(m => m.folderId === folderId);
  modelsToRemove.forEach(m => {
    if (m.thumbnailUrl && m.thumbnailUrl.startsWith('blob:')) {
      URL.revokeObjectURL(m.thumbnailUrl);
    }
  });

  // Remover pasta, categorias e modelos do estado
  state.folders.splice(folderIndex, 1);
  delete state.folderDirs[folderId];
  state.models = state.models.filter(m => m.folderId !== folderId);

  // Se a pasta ativa ou suas subpastas pertenciam a essa pasta, resetar filtro
  if (state.activeFolderId === folderId) {
    state.activeFolderId = null;
    state.activeSubfolderPath = null;
    saveActiveCategory();
    updateCategoryHeaderLabel();
  }
  // Limpar chaves dessa pasta das pastas recolhidas
  for (const key of Array.from(state.collapsedFolders)) {
    if (key === folderId || key.startsWith(`${folderId}::`)) {
      state.collapsedFolders.delete(key);
    }
  }
  saveCollapsedFolders();

  // Remover do IndexedDB
  await removeFolderFromDB(folderId);
  dbSync.deleteFolder(folderId);

  // Se o modelo ativo no modal pertencia a essa pasta, fechar modal
  if (state.activeModel && state.activeModel.folderId === folderId) {
    closeViewerModal();
  }

  showToast(`Pasta "${folderName}" removida da biblioteca.`);

  // Se não houver mais pastas conectadas, volta para a tela inicial vazia
  if (state.folders.length === 0) {
    state.activeFolderId = null;
    state.activeSubfolderPath = null;
    saveActiveCategory();
    state.collapsedFolders.clear();
    saveCollapsedFolders();
    updateCategoryHeaderLabel();
    dropZone.style.display = 'block';
    galleryContainer.style.display = 'none';
    if (topPageSizeWrap) topPageSizeWrap.style.display = 'none';
    if (sortControlWrap) sortControlWrap.style.display = 'none';
    favoritesGrid.innerHTML = '';
    modelsGrid.innerHTML = '';
    renderFolderChips();
    updateStatsBadge();
    updateDuplicatesFilterButton(0);

    return;
  }

  renderFolderChips();
  updateStatsBadge();
  renderGallery();
  updateDuplicatesState();
}

/**
 * Normaliza o caminho relativo de um modelo excluindo o prefixo do nome da pasta raiz (se houver)
 */
function getModelRelativePath(model, folderName) {
  let p = (model.path || model.name || '').replace(/\\/g, '/');
  if (folderName) {
    const fn = folderName.replace(/\\/g, '/');
    if (p.toLowerCase().startsWith(fn.toLowerCase() + '/')) {
      p = p.substring(fn.length + 1);
    }
  }
  return p;
}

/**
 * Extrai recursivamente a árvore de subpastas de uma pasta conectada
 */
function extractFolderTree(folder, models) {
  const folderModels = models.filter(m => m.folderId === folder.id);
  const subfolderMap = new Map(); // path -> { path, name, level, parentPath, count }

  // Categorias vazias também aparecem na árvore (foram criadas no disco e ainda não têm modelos)
  for (const rawPath of (state.folderDirs[folder.id] || [])) {
    const parts = String(rawPath).replace(/\\/g, '/').split('/').filter(Boolean);
    let currentPath = '';
    let parentPath = null;
    parts.forEach((seg, i) => {
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      if (!subfolderMap.has(currentPath)) {
        subfolderMap.set(currentPath, { path: currentPath, name: seg, level: i + 1, parentPath, count: 0 });
      }
      parentPath = currentPath;
    });
  }

  folderModels.forEach(m => {
    const relPath = getModelRelativePath(m, folder.name);
    const parts = relPath.split('/').filter(Boolean);

    if (parts.length > 1) {
      const dirParts = parts.slice(0, -1);
      let currentPath = '';
      let parentPath = null;

      for (let i = 0; i < dirParts.length; i++) {
        const seg = dirParts[i];
        currentPath = currentPath ? `${currentPath}/${seg}` : seg;
        const level = i + 1;

        if (!subfolderMap.has(currentPath)) {
          subfolderMap.set(currentPath, {
            path: currentPath,
            name: seg,
            level: level,
            parentPath: parentPath,
            count: 0
          });
        }
        subfolderMap.get(currentPath).count++;
        parentPath = currentPath;
      }
    }
  });

  return Array.from(subfolderMap.values()).sort((a, b) => {
    return a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' });
  });
}

/**
 * Verifica se um modelo pertence ao filtro de pasta/subpasta ativo
 */
function isModelInFolderFilter(model, folderId, subfolderPath) {
  if (!folderId) return true;
  if (model.folderId !== folderId) return false;
  if (!subfolderPath) return true; // Pasta raiz completa

  const relPath = getModelRelativePath(model, model.folderName);
  const normalizedSubfolder = subfolderPath.replace(/\\/g, '/').toLowerCase();
  const normalizedRel = relPath.toLowerCase();

  return normalizedRel.startsWith(normalizedSubfolder + '/');
}

/**
 * Define o filtro de pasta/subpasta ativa e atualiza a galeria
 */
function selectFolder(folderId, subfolderPath = null) {
  state.activeFolderId = folderId;
  state.activeSubfolderPath = subfolderPath;
  state.currentPage = 1;
  saveActiveCategory();
  updateFolderSelectionUI();
  updateCategoryHeaderLabel();
  updateStatsBadge();
  if (isOffLibrarySection()) {
    setNavSection('all');
    return;
  }
  renderGallery();
}

/**
 * Reseta o filtro de pastas exibindo modelos de todas as pastas conectadas
 */
function resetFolderFilter() {
  state.activeFolderId = null;
  state.activeSubfolderPath = null;
  state.currentPage = 1;
  saveActiveCategory();
  updateFolderSelectionUI();
  updateCategoryHeaderLabel();
  updateStatsBadge();
  if (isOffLibrarySection()) {
    setNavSection('all');
    return;
  }
  renderGallery();
}

/**
 * Atualiza o destaque visual ativo dos itens de pastas e botão 'Exibir todas as pastas'
 */
function updateFolderSelectionUI() {
  if (btnShowAllFolders) {
    btnShowAllFolders.classList.toggle('active', !state.activeFolderId);
  }
  if (!sidebarFoldersList) return;
  const items = sidebarFoldersList.querySelectorAll('.sidebar-folder-item');
  items.forEach(el => {
    const fId = el.dataset.folderId;
    const sPath = el.dataset.subfolderPath || null;
    const isActive = (state.activeFolderId === fId && (state.activeSubfolderPath || null) === sPath);
    el.classList.toggle('active', isActive);
  });
}

/**
 * Renderiza a lista de pastas conectadas na barra lateral com suporte a subpastas hierárquicas e expansão
 */
function renderFolderChips() {
  if (!sidebarFoldersList) return;
  sidebarFoldersList.innerHTML = '';

  const totalFolders = state.folders.length;
  if (sidebarFoldersCountBadge) {
    sidebarFoldersCountBadge.textContent = totalFolders;
  }

  if (sidebarAllFoldersWrap) {
    sidebarAllFoldersWrap.style.display = totalFolders > 0 ? 'block' : 'none';
  }

  if (allFoldersBadge) {
    allFoldersBadge.textContent = totalFolders > 0 ? `(${state.models.length})` : '';
  }

  if (btnShowAllFolders) {
    btnShowAllFolders.classList.toggle('active', !state.activeFolderId);
  }

  if (totalFolders === 0 && state.missingFolders.length === 0) {
    sidebarFoldersList.innerHTML = '<div class="sidebar-folders-empty" id="sidebarFoldersEmpty">Nenhuma pasta conectada</div>';
    return;
  }

  state.folders.forEach(folder => {
    const subfolders = extractFolderTree(folder, state.models);
    const hasSubfolders = subfolders.length > 0;
    const isRootCollapsed = state.collapsedFolders.has(folder.id);
    const isRootActive = state.activeFolderId === folder.id && !state.activeSubfolderPath;

    // Elemento da pasta raiz conectada
    const item = document.createElement('div');
    item.className = `sidebar-folder-item ${isRootActive ? 'active' : ''}`;
    item.dataset.folderId = folder.id;
    item.dataset.subfolderPath = '';
    item.title = `${folder.name} (${folder.count} arquivos)`;

    const chevronHtml = hasSubfolders
      ? `<button class="btn-folder-toggle ${isRootCollapsed ? 'collapsed' : ''}" type="button" title="${isRootCollapsed ? 'Expandir subpastas' : 'Recolher subpastas'}" aria-label="Expandir ou recolher subpastas">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="6 9 12 15 18 9"></polyline>
          </svg>
        </button>`
      : `<span class="btn-folder-toggle-spacer"></span>`;

    item.innerHTML = `
      <div class="sidebar-folder-left">
        ${chevronHtml}
        <span class="folder-item-icon">📁</span>
        <span class="sidebar-folder-name">${escapeHtml(folder.name)}</span>
      </div>
      <div style="display: flex; align-items: center; gap: 6px; flex-shrink: 0;">
        <span class="sidebar-folder-count">(${folder.count})</span>
        <button class="btn-remove-sidebar-folder" title="Remover pasta '${escapeHtml(folder.name)}' da biblioteca" aria-label="Remover pasta">
          &times;
        </button>
      </div>
    `;

    // Toggle expandir / recolher
    if (hasSubfolders) {
      const btnToggle = item.querySelector('.btn-folder-toggle');
      if (btnToggle) {
        btnToggle.addEventListener('click', (e) => {
          e.stopPropagation();
          if (state.collapsedFolders.has(folder.id)) {
            state.collapsedFolders.delete(folder.id);
          } else {
            state.collapsedFolders.add(folder.id);
          }
          saveCollapsedFolders();
          renderFolderChips();
        });
      }
    }

    // Clique no item para filtrar
    item.addEventListener('click', () => {
      selectFolder(folder.id, null);
    });
    setupFolderDropTarget(item, folder.id, '');

    // Botão remover pasta
    const btnRemove = item.querySelector('.btn-remove-sidebar-folder');
    if (btnRemove) {
      btnRemove.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFolder(folder.id);
      });
    }

    sidebarFoldersList.appendChild(item);

    // Se a pasta raiz não estiver recolhida, renderiza subpastas
    if (!isRootCollapsed && hasSubfolders) {
      subfolders.forEach(sub => {
        // Verificar se algum ancestral direto está recolhido
        const pathSegments = sub.path.split('/');
        let ancestorCollapsed = false;
        let runningPath = '';
        for (let s = 0; s < pathSegments.length - 1; s++) {
          runningPath = runningPath ? `${runningPath}/${pathSegments[s]}` : pathSegments[s];
          if (state.collapsedFolders.has(`${folder.id}::${runningPath}`)) {
            ancestorCollapsed = true;
            break;
          }
        }
        if (ancestorCollapsed) return;

        const hasSubChildren = subfolders.some(s => s.parentPath === sub.path);
        const subKey = `${folder.id}::${sub.path}`;
        const isSubCollapsed = state.collapsedFolders.has(subKey);
        const isSubActive = (state.activeFolderId === folder.id && state.activeSubfolderPath === sub.path);

        const subItem = document.createElement('div');
        subItem.className = `sidebar-folder-item is-subfolder ${isSubActive ? 'active' : ''}`;
        subItem.style.setProperty('--subfolder-level', sub.level);
        subItem.dataset.folderId = folder.id;
        subItem.dataset.subfolderPath = sub.path;
        subItem.title = `${sub.path} (${sub.count} arquivo${sub.count === 1 ? '' : 's'})`;

        const subChevronHtml = hasSubChildren
          ? `<button class="btn-folder-toggle ${isSubCollapsed ? 'collapsed' : ''}" type="button" title="${isSubCollapsed ? 'Expandir subpastas' : 'Recolher subpastas'}" aria-label="Expandir ou recolher subpastas">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>`
          : `<span class="btn-folder-toggle-spacer"></span>`;

        subItem.innerHTML = `
          <div class="sidebar-folder-left">
            <span class="subfolder-tree-guide">└</span>
            ${subChevronHtml}
            <span class="folder-item-icon">📁</span>
            <span class="sidebar-folder-name">${escapeHtml(sub.name)}</span>
          </div>
          <div style="display: flex; align-items: center; gap: 4px; flex-shrink: 0;">
            <span class="sidebar-folder-count">(${sub.count})</span>
            <button class="btn-category-action is-rename" type="button" title="Renomear categoria '${escapeHtml(sub.name)}'" aria-label="Renomear categoria">✎</button>
            ${sub.count === 0 && !subfolders.some(s => s.parentPath === sub.path)
              ? `<button class="btn-category-action is-remove" type="button" title="Remover categoria vazia '${escapeHtml(sub.name)}'" aria-label="Remover categoria">&times;</button>`
              : ''}
          </div>
        `;

        const btnRenameCategory = subItem.querySelector('.btn-category-action.is-rename');
        if (btnRenameCategory) {
          btnRenameCategory.addEventListener('click', (e) => {
            e.stopPropagation();
            openCategoryModal({ mode: 'rename', folderId: folder.id, subPath: sub.path, currentName: sub.name });
          });
        }
        const btnRemoveCategory = subItem.querySelector('.btn-category-action.is-remove');
        if (btnRemoveCategory) {
          btnRemoveCategory.addEventListener('click', (e) => {
            e.stopPropagation();
            removeCategory(folder.id, sub.path);
          });
        }

        if (hasSubChildren) {
          const btnSubToggle = subItem.querySelector('.btn-folder-toggle');
          if (btnSubToggle) {
            btnSubToggle.addEventListener('click', (e) => {
              e.stopPropagation();
              if (state.collapsedFolders.has(subKey)) {
                state.collapsedFolders.delete(subKey);
              } else {
                state.collapsedFolders.add(subKey);
              }
              saveCollapsedFolders();
              renderFolderChips();
            });
          }
        }

        subItem.addEventListener('click', () => {
          selectFolder(folder.id, sub.path);
        });
        setupFolderDropTarget(subItem, folder.id, sub.path);

        sidebarFoldersList.appendChild(subItem);
      });
    }
  });

  state.missingFolders.forEach(renderMissingFolder);
}

/** Pasta salva que não está no disco: fica à vista, com as opções de localizar ou remover */
function renderMissingFolder(missing) {
  const item = document.createElement('div');
  item.className = 'sidebar-folder-item is-missing';
  item.title = `Pasta não encontrada${missing.diskPath ? `: ${missing.diskPath}` : ''}`;
  item.innerHTML = `
    <div class="sidebar-folder-left">
      <span class="btn-folder-toggle-spacer"></span>
      <span class="folder-item-icon">⚠️</span>
      <span class="sidebar-folder-missing-text">
        <span class="sidebar-folder-name">${escapeHtml(missing.name)}</span>
        <span class="sidebar-folder-missing-label">Não encontrada</span>
      </span>
    </div>
    <div class="sidebar-folder-missing-actions">
      <button class="btn-locate-folder" type="button" title="Escolher onde esta pasta está agora">Localizar</button>
      <button class="btn-remove-sidebar-folder" type="button" title="Remover pasta '${escapeHtml(missing.name)}' da biblioteca" aria-label="Remover pasta">&times;</button>
    </div>
  `;
  item.querySelector('.btn-locate-folder').addEventListener('click', () => locateMissingFolder(missing));
  item.querySelector('.btn-remove-sidebar-folder').addEventListener('click', () => removeMissingFolder(missing));
  sidebarFoldersList.appendChild(item);
}

/**
 * Atualiza todos os contadores e estatísticas da barra lateral e rodapé
 */
function updateStatsBadge() {
  const totalItems = state.models.length;
  const favCount = state.models.filter(m => m.isFavorite).length;
  const dupCount = state.models.filter(m => m.isDuplicate).length;
  const backupCount = state.models.filter(m => !!m.hasBackup).length;
  const foldersCount = state.folders.length;

  if (sidebarAllCountBadge) sidebarAllCountBadge.textContent = totalItems;
  if (sidebarFavoritesCountBadge) sidebarFavoritesCountBadge.textContent = favCount;
  if (sidebarDuplicatesCountBadge) sidebarDuplicatesCountBadge.textContent = dupCount;
  if (sidebarBackupsCountBadge) sidebarBackupsCountBadge.textContent = backupCount;

  if (navDuplicates) {
    navDuplicates.style.display = dupCount > 0 ? 'flex' : 'none';
  }

  // Faixa de resumo: conta apenas a pasta/subpasta selecionada (ou tudo, se nenhuma)
  const hasFolderScope = Boolean(state.activeFolderId);
  const scopedModels = hasFolderScope
    ? state.models.filter(m => isModelInFolderFilter(m, state.activeFolderId, state.activeSubfolderPath))
    : state.models;
  const scopedFiles = scopedModels.length;

  if (statsScopeLabel) {
    if (hasFolderScope) {
      const activeFolder = state.folders.find(f => f.id === state.activeFolderId);
      const scopeName = state.activeSubfolderPath
        ? state.activeSubfolderPath.split('/').pop()
        : (activeFolder ? activeFolder.name : 'Pasta');
      statsScopeLabel.textContent = `Categoria: ${scopeName}`;
      statsScopeLabel.title = state.activeSubfolderPath
        ? `${activeFolder ? activeFolder.name + '/' : ''}${state.activeSubfolderPath}`
        : scopeName;
    } else {
      statsScopeLabel.textContent = 'Coleção';
      statsScopeLabel.title = '';
    }
  }

  if (fileCountBadge) {
    fileCountBadge.textContent = `${scopedFiles} modelo${scopedFiles === 1 ? '' : 's'}`;
  }

  if (sidebarStlCountBadge) {
    sidebarStlCountBadge.textContent = `${scopedModels.filter(m => m.type === 'stl').length}.STL`;
  }
  if (sidebar3mfCountBadge) {
    sidebar3mfCountBadge.textContent = `${scopedModels.filter(m => m.type === '3mf').length}.3MF`;
  }
  if (sidebarSvgCountBadge) {
    sidebarSvgCountBadge.textContent = `${scopedModels.filter(m => m.type === 'svg').length}.SVG`;
  }

  const scopedDupCount = scopedModels.filter(m => m.isDuplicate).length;
  if (statsDuplicatesCount) statsDuplicatesCount.textContent = scopedDupCount;
  if (statsDuplicatesCell) statsDuplicatesCell.classList.toggle('has-duplicates', scopedDupCount > 0);
  if (btnStatsReviewDuplicates) btnStatsReviewDuplicates.hidden = scopedDupCount === 0;
  if (sidebarFoldersCountBadge) {
    sidebarFoldersCountBadge.textContent = foldersCount;
  }
  if (allFoldersBadge) {
    allFoldersBadge.textContent = foldersCount > 0 ? `(${totalItems})` : '';
  }
  if (sidebarAllFoldersWrap) {
    sidebarAllFoldersWrap.style.display = foldersCount > 0 ? 'block' : 'none';
  }
  if (btnRefreshFolders) {
    btnRefreshFolders.style.display = (foldersCount > 0 && !isOffLibrarySection()) ? 'inline-flex' : 'none';
  }
  const _bi2 = document.getElementById('btnImportUrl');
  if (_bi2) _bi2.style.display = !isOffLibrarySection() ? 'inline-flex' : 'none';
  if (btnNewCategory) {
    btnNewCategory.style.display = (foldersCount > 0 && !isOffLibrarySection()) ? 'inline-flex' : 'none';
  }
}

/**
 * Notificação visual Toast flutuante
 */
function showToast(message, type = 'info') {
  let toastContainer = document.getElementById('toastContainer');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toastContainer';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type}`;

  let icon = 'ℹ️';
  if (type === 'success') icon = '✅';
  if (type === 'error') icon = '⚠️';
  if (type === 'warning') icon = '🔔';

  toast.innerHTML = `
    <span class="toast-icon">${icon}</span>
    <span class="toast-text">${escapeHtml(message)}</span>
  `;

  toastContainer.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add('visible');
  });

  setTimeout(() => {
    toast.classList.remove('visible');
    setTimeout(() => {
      if (toast.parentNode) toast.parentNode.removeChild(toast);
    }, 300);
  }, 3500);
}

/**
 * Renomeia o arquivo do modelo tanto no disco (via File System Access API) quanto no estado da aplicação.
 * A extensão é fixada e preservada automaticamente.
 */
async function renameModelFile(model, newBaseName) {
  let cleanBase = (newBaseName || '').trim();

  if (!cleanBase) {
    showToast('O nome do arquivo não pode ficar vazio.', 'error');
    return false;
  }

  // Caracteres proibidos no Windows / macOS / Linux: \ / : * ? " < > |
  if (/[\\/:*?"<>|]/.test(cleanBase)) {
    showToast('O nome não pode conter nenhum dos caracteres: \\ / : * ? " < > |', 'error');
    return false;
  }

  const dotIdx = model.name.lastIndexOf('.');
  const ext = dotIdx !== -1 ? model.name.substring(dotIdx) : `.${model.type}`;
  const oldBaseName = dotIdx !== -1 ? model.name.substring(0, dotIdx) : model.name;

  // Se o usuário digitou acidentalmente a extensão no final, removemos para não duplicar (.3mf.3mf)
  if (cleanBase.toLowerCase().endsWith(ext.toLowerCase())) {
    cleanBase = cleanBase.substring(0, cleanBase.length - ext.length).trim();
  }

  if (!cleanBase) {
    showToast('O nome do arquivo não pode ficar vazio.', 'error');
    return false;
  }

  if (cleanBase === oldBaseName) {
    return true; // Sem alterações
  }

  const newFullName = `${cleanBase}${ext}`;

  // Verificar duplicidade só na mesma pasta do arquivo (outras pastas podem ter o mesmo nome)
  const modelDir = getModelRelativeDir(model).toLowerCase();
  const exists = state.models.some(m =>
    m.id !== model.id &&
    m.folderId === model.folderId &&
    getModelRelativeDir(m).toLowerCase() === modelDir &&
    m.name.toLowerCase() === newFullName.toLowerCase()
  );
  if (exists) {
    showToast(`Já existe um arquivo chamado "${newFullName}" nesta pasta.`, 'error');
    return false;
  }

  let newDiskPath;
  try {
    const res = await window.electronAPI.renameFile(model.fullDiskPath, newFullName);
    if (!res.success) {
      showToast(`Erro ao renomear arquivo: ${res.message}`, 'error');
      return false;
    }
    newDiskPath = res.newPath;
  } catch (e) {
    showToast(`Erro ao renomear arquivo: ${e.message}`, 'error');
    return false;
  }

  const oldFavRef = { folderName: model.folderName, path: model.path, name: model.name };

  // Atualizar dados em memória
  model.name = newFullName;
  if (model.path) {
    model.path = model.path.includes('/')
      ? model.path.substring(0, model.path.lastIndexOf('/') + 1) + newFullName
      : newFullName;
  }
  model.fullDiskPath = newDiskPath;
  model.fullFolderDirectory = dirOfDiskPath(newDiskPath);
  // O leitor do arquivo guarda o caminho antigo: trocar pelo novo
  model.file = createDesktopFileProxy(newDiskPath, newFullName, model.size, model.lastModified);
  showToast(`Arquivo renomeado para "${newFullName}" no disco! ✏️`, 'success');

  // Se o modelo era favorito, o favorito acompanha o novo nome
  if (model.isFavorite) {
    const favs = loadFavorites();
    removeFileFavorite(favs, oldFavRef);
    addFileFavorite(favs, model);
    saveFavorites(favs);
  }
  // O link personalizado acompanha o novo nome (mesmo padrão dos favoritos)
  retargetModelLink(oldFavRef, model);

  // Migrar miniatura e capa escolhida para a nova chave no IndexedDB
  if (model.thumbnailUrl) {
    dbSync.upsertModel(model);
    saveCachedThumbnail(getModelCacheKey(model), {
      thumbnailUrl: model.thumbnailUrl,
      defaultThumbnailUrl: model.defaultThumbnailUrl || model.thumbnailUrl,
      coverSource: model.coverSource || 'auto',
      customCoverUrl: model.customCoverUrl || null,
      metadata: model.metadata,
      slicerData: model.slicerData,
      plates: model.plates,
      extras: model.extras || null
    });
  }

  // Se o modal estiver aberto exibindo este mesmo modelo, atualizar o título do modal
  if (state.activeModel && state.activeModel.id === model.id) {
    if (modalPathName) {
      modalPathName.textContent = newFullName;
    } else if (modalFileName) {
      modalFileName.textContent = newFullName;
    }
    if (modalFileName && model.fullDiskPath) {
      modalFileName.title = `${model.fullDiskPath}`;
    }
    updateModalBackupButton(model);
  }

  // Reordenar a lista global após renomear
  state.models.sort((a, b) => compareModelNames(a.name, b.name));
  refreshBackupStatusesForModels([model]).catch(console.warn);

  return true;
}

// ==========================================
// Modal de Edição de Card (Nome + Foto de Capa)
// ==========================================

let editCardState = null;

/** Algum diálogo de formulário aberto (edição, importação, customizador .scad, categoria, backup, logout) */
function isBlockingDialogOpen() {
  return ['editCardModal', 'importUrlModal', 'scadCustomizerModal', 'categoryModal', 'backupActionModal', 'logoutConfirmModal']
    .some((id) => {
      const modal = document.getElementById(id);
      return !!(modal && modal.style.display !== 'none');
    });
}

function isEditCardModalOpen() {
  const modal = document.getElementById('editCardModal');
  return !!(modal && modal.style.display !== 'none' && editCardState);
}

/**
 * Redimensiona/comprime uma imagem enviada do PC para caber com folga no cache (IndexedDB / localStorage)
 */
function compactCoverDataUrl(rawDataUrl, maxSide = 720, quality = 0.86) {
  return new Promise((resolve) => {
    if (!rawDataUrl || typeof rawDataUrl !== 'string') {
      resolve(rawDataUrl);
      return;
    }
    const img = new Image();
    if (/^https?:\/\//i.test(rawDataUrl)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width || maxSide;
        let h = img.naturalHeight || img.height || maxSide;
        if (w > maxSide || h > maxSide) {
          if (w >= h) {
            h = Math.max(1, Math.round((h * maxSide) / w));
            w = maxSide;
          } else {
            w = Math.max(1, Math.round((w * maxSide) / h));
            h = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const out = canvas.toDataURL('image/webp', quality);
        resolve(out && out.startsWith('data:image/') ? out : rawDataUrl);
      } catch (_) {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}

/**
 * Renderiza a grade de opções de foto de capa dentro do modal #editCardModal
 */
function renderEditCardCoverGrid() {
  const grid = document.getElementById('editCardCoverGrid');
  const hint = document.getElementById('editCardCoverHint');
  if (!grid || !editCardState) return;

  grid.innerHTML = '';
  const options = editCardState.options || [];

  if (hint) {
    if (editCardState.loadingOptions) {
      hint.textContent = 'Lendo imagens internas do arquivo...';
    } else if (options.length > 1) {
      hint.textContent = `${options.length} opções disponíveis`;
    } else if (options.length === 1) {
      hint.textContent = '1 opção (ou envie uma foto do PC)';
    } else {
      hint.textContent = 'Envie uma foto do computador';
    }
  }

  if (options.length === 0) {
    grid.innerHTML = `
      <div class="edit-cover-empty">
        ${editCardState.loadingOptions ? 'Carregando miniaturas disponíveis...' : 'Nenhuma miniatura pronta ainda. Você pode enviar uma foto do PC.'}
      </div>
    `;
    return;
  }

  options.forEach((opt) => {
    const imgSrc = opt.dataUrl || opt.imageUrl || '';
    if (!imgSrc) return;
    opt.dataUrl = imgSrc;
    const subText = opt.sublabel || opt.title || '';
    const btn = document.createElement('button');
    const isSel = editCardState.selectedSource === opt.id;
    btn.type = 'button';
    btn.className = `edit-cover-option ${isSel ? 'is-selected' : ''}`;
    btn.dataset.sourceId = opt.id;
    btn.dataset.kind = opt.kind || 'default';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', isSel ? 'true' : 'false');
    btn.title = `${opt.label}${subText ? ' — ' + subText : ''}`;

    btn.innerHTML = `
      <div class="edit-cover-thumb">
        <img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(opt.label)}" loading="lazy">
      </div>
      <span class="edit-cover-check" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      </span>
      <div class="edit-cover-meta">
        <span class="edit-cover-label">${escapeHtml(opt.label)}</span>
        <span class="edit-cover-sub">${escapeHtml(subText)}</span>
      </div>
    `;

    btn.addEventListener('click', () => {
      if (!editCardState) return;
      editCardState.selectedSource = opt.id;
      grid.querySelectorAll('.edit-cover-option').forEach((el) => {
        const active = el.dataset.sourceId === opt.id;
        el.classList.toggle('is-selected', active);
        el.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    });

    grid.appendChild(btn);
  });
}

/**
 * Abre o modal de edição de card de um arquivo .3MF/.STL (nome e foto de capa)
 */
async function openEditCardModal(item) {
  if (!item) return;

  const modal = document.getElementById('editCardModal');
  const titleEl = document.getElementById('editCardModalTitle');
  const subEl = document.getElementById('editCardModalSub');
  const nameLabel = document.getElementById('editCardNameLabel');
  const nameInput = document.getElementById('editCardNameInput');
  const extBadge = document.getElementById('editCardExtBadge');
  const linkInput = document.getElementById('editCardLinkInput');
  const linkHint = document.getElementById('editCardLinkHint');
  const fileInput = document.getElementById('editCardCustomCoverInput');
  const btnConfirm = document.getElementById('btnConfirmEditCard');

  if (!modal || !nameInput) return;
  if (fileInput) fileInput.value = '';
  if (btnConfirm) btnConfirm.disabled = false;

  const token = Date.now() + Math.random();

  const dotIdx = item.name.lastIndexOf('.');
  const ext = dotIdx !== -1 ? item.name.substring(dotIdx) : `.${item.type}`;
  const baseName = dotIdx !== -1 ? item.name.substring(0, dotIdx) : item.name;

  // Garantir leitura do cache caso ainda não tenha sido hidratado em memória
  if (!item.defaultThumbnailUrl && !item.coverSource) {
    try {
      const cached = await getCachedThumbnail(getModelCacheKey(item));
      if (cached) {
        if (cached.defaultThumbnailUrl) item.defaultThumbnailUrl = cached.defaultThumbnailUrl;
        if (cached.coverSource) item.coverSource = cached.coverSource;
        if (cached.customCoverUrl) item.customCoverUrl = cached.customCoverUrl;
      }
    } catch (_) {}
  }

  const initialOptions = [];
  const defaultThumb = item.defaultThumbnailUrl || (item.coverSource !== 'custom' ? item.thumbnailUrl : null);

  if (item.customCoverUrl) {
    initialOptions.push({
      id: 'custom',
      kind: 'custom',
      label: 'Foto enviada',
      sublabel: 'Computador',
      dataUrl: item.customCoverUrl
    });
  }

  if (defaultThumb) {
    initialOptions.push({
      id: 'auto',
      kind: 'default',
      label: item.type === '3mf' ? 'Capa padrão' : item.type === 'svg' ? 'Desenho' : 'Miniatura 3D',
      sublabel: item.type === '3mf' ? 'Miniatura do 3MF' : `Gerada do ${item.type.toUpperCase()}`,
      dataUrl: defaultThumb
    });
  }

  const currentSource = item.coverSource || 'auto';

  const initialLink = getModelLink(item) || '';

  editCardState = {
    token,
    item,
    initialBaseName: baseName,
    ext,
    initialLink,
    options: initialOptions,
    selectedSource: currentSource,
    initialSource: currentSource,
    customCoverUrl: item.customCoverUrl || null,
    initialCustomCoverUrl: item.customCoverUrl || null,
    loadingOptions: item.type === '3mf' || !defaultThumb,
    saving: false
  };

  if (titleEl) titleEl.textContent = 'Editar arquivo';
  if (subEl) {
    subEl.textContent = item.type === '3mf'
      ? 'Altere o nome, o link da página ou escolha entre as fotos das mesas, as fotos internas do 3MF e do computador'
      : `Altere o nome, o link da página ou escolha uma foto personalizada para este ${item.type.toUpperCase()}`;
  }
  if (nameLabel) nameLabel.textContent = 'Nome do arquivo';
  if (extBadge) {
    extBadge.textContent = ext.toLowerCase();
    extBadge.hidden = false;
  }
  nameInput.value = baseName;
  if (linkInput) linkInput.value = initialLink;
  if (linkHint) {
    const autoSrc = item.extras && item.extras.source;
    if (initialLink) {
      linkHint.textContent = 'Link salvo: a tela de detalhes abre direto neste endereço. Limpe o campo para voltar ao automático.';
    } else if (autoSrc && autoSrc.url) {
      const site = SOURCE_SITES[autoSrc.site] || SOURCE_SITES.web;
      linkHint.textContent = autoSrc.search
        ? `Sem link salvo: hoje a tela de detalhes faz uma busca no ${site.name}.`
        : `Sem link salvo: origem detectada ${autoSrc.url}`;
    } else {
      linkHint.textContent = 'Cole o endereço da página do modelo para abrir direto na tela de detalhes, sem pesquisa.';
    }
  }

  renderEditCardCoverGrid();
  modal.style.display = 'flex';
  requestAnimationFrame(() => {
    nameInput.focus();
    nameInput.select();
  });

  // Carregar todas as opções de capa do arquivo em segundo plano sem travar a digitação
  (async () => {
    try {
      if (item.type === '3mf') {
        if (item.file) {
          if (needsMakerOnlineCheck(item)) {
            await ensureMakerOnlineEnriched(item);
          }
          const buffer = await item.file.arrayBuffer();
          const extracted = await extract3MFCoverOptions(buffer, item);
          if (!editCardState || editCardState.token !== token) return;

          const autoOpt = extracted.find(o => o.id === 'auto');
          if (autoOpt && autoOpt.dataUrl) {
            item.defaultThumbnailUrl = autoOpt.dataUrl;
          }

          const merged = [];
          if (editCardState.customCoverUrl) {
            merged.push({
              id: 'custom',
              kind: 'custom',
              label: 'Foto enviada',
              sublabel: 'Computador',
              dataUrl: editCardState.customCoverUrl
            });
          }
          extracted.forEach(opt => merged.push(opt));

          editCardState.options = merged;
          // Se a fonte salva não existir mais na lista, selecionar a primeira correspondente
          if (!merged.some(o => o.id === editCardState.selectedSource)) {
            const matchByUrl = merged.find(o => o.dataUrl === item.thumbnailUrl);
            editCardState.selectedSource = matchByUrl ? matchByUrl.id : (merged[0] ? merged[0].id : 'auto');
          }
        }
      } else if (!defaultThumb) {
        const loaded = await loadModelOnDemand(item);
        if (!editCardState || editCardState.token !== token) return;
        const stlThumb = (loaded && (loaded.defaultThumbnailUrl || loaded.thumbnailUrl)) || item.thumbnailUrl;
        if (stlThumb && !editCardState.options.some(o => o.id === 'auto')) {
          editCardState.options.push({
            id: 'auto',
            kind: 'default',
            label: item.type === 'svg' ? 'Desenho' : 'Miniatura 3D',
            sublabel: `Gerada do ${item.type.toUpperCase()}`,
            dataUrl: stlThumb
          });
        }
      }
    } catch (err) {
      console.warn('Erro ao listar opções de capa do arquivo:', err);
    } finally {
      if (editCardState && editCardState.token === token) {
        editCardState.loadingOptions = false;
        renderEditCardCoverGrid();
      }
    }
  })();
}

function closeEditCardModal() {
  const modal = document.getElementById('editCardModal');
  if (modal) modal.style.display = 'none';
  editCardState = null;
}

async function confirmEditCardModal() {
  if (!editCardState || editCardState.saving) return;

  const nameInput = document.getElementById('editCardNameInput');
  const linkInput = document.getElementById('editCardLinkInput');
  const btnConfirm = document.getElementById('btnConfirmEditCard');
  const rawName = nameInput ? nameInput.value.trim() : '';
  const rawLink = linkInput ? linkInput.value.trim() : (editCardState.initialLink || '');

  const { item } = editCardState;

  if (!rawName) {
    showToast('O nome do arquivo não pode ficar vazio.', 'error');
    if (nameInput) nameInput.focus();
    return;
  }

  if (rawLink && !isValidModelLink(rawLink)) {
    showToast('Informe um link válido começando com https:// (ou http://).', 'error');
    if (linkInput) linkInput.focus();
    return;
  }

  editCardState.saving = true;
  if (btnConfirm) btnConfirm.disabled = true;

  try {
    let cleanBase = rawName;
    if (editCardState.ext && cleanBase.toLowerCase().endsWith(editCardState.ext.toLowerCase())) {
      cleanBase = cleanBase.substring(0, cleanBase.length - editCardState.ext.length).trim();
    }

    const nameChanged = cleanBase !== editCardState.initialBaseName;
    if (nameChanged) {
      const renamed = await renameModelFile(item, cleanBase);
      if (!renamed) {
        editCardState.saving = false;
        if (btnConfirm) btnConfirm.disabled = false;
        if (nameInput) nameInput.focus();
        return;
      }
    }

    const linkChanged = rawLink !== (editCardState.initialLink || '');
    if (linkChanged) {
      if (!setModelLink(item, rawLink)) {
        showToast('Não foi possível salvar o link do arquivo.', 'error');
        editCardState.saving = false;
        if (btnConfirm) btnConfirm.disabled = false;
        return;
      }
      await dbSync.setCustomLink(item, rawLink);
      item.customLink = rawLink || null;
      if (state.modalItem && state.modalItem.id === item.id) {
        fillModalExtras(state.modalItem);
      }
    }

    const selectedOpt = (editCardState.options || []).find(o => o.id === editCardState.selectedSource);
    const coverChanged = Boolean(
      selectedOpt && (
        editCardState.selectedSource !== editCardState.initialSource ||
        (editCardState.selectedSource === 'custom' && editCardState.customCoverUrl !== editCardState.initialCustomCoverUrl) ||
        selectedOpt.dataUrl !== item.thumbnailUrl
      )
    );

    if (selectedOpt && selectedOpt.dataUrl) {
      const finalCoverUrl = /^https?:\/\//i.test(selectedOpt.dataUrl)
        ? await compactCoverDataUrl(selectedOpt.dataUrl)
        : selectedOpt.dataUrl;
      item.coverSource = selectedOpt.id;
      item.thumbnailUrl = finalCoverUrl;
      item.customCoverUrl = selectedOpt.id === 'custom' ? finalCoverUrl : (editCardState.customCoverUrl || null);

      const defaultOpt = (editCardState.options || []).find(o => o.id === 'auto');
      if (defaultOpt && defaultOpt.dataUrl) {
        item.defaultThumbnailUrl = defaultOpt.dataUrl;
      }

      await saveCachedThumbnail(getModelCacheKey(item), {
        thumbnailUrl: item.thumbnailUrl,
        defaultThumbnailUrl: item.defaultThumbnailUrl || item.thumbnailUrl,
        coverSource: item.coverSource,
        customCoverUrl: item.customCoverUrl,
        metadata: item.metadata,
        slicerData: item.slicerData,
        plates: item.plates,
        extras: item.extras || null
      });

      updateCardThumbnail(item);

      // Se o visualizador 3D estiver exibindo este arquivo na foto da capa, atualizar
      if (state.activeModel && state.activeModel.id === item.id && modalPlateImg && (!state.activePlate || state.activePlate.id === 1)) {
        if (item.type !== '3mf' || !item.plates || item.plates.length === 0) {
          modalPlateImg.src = item.thumbnailUrl;
        }
      }
    }

    closeEditCardModal();

    if (nameChanged) {
      renderGallery();
      updateStatsBadge();
    } else if (linkChanged) {
      showToast(rawLink ? 'Link do arquivo salvo! Agora o detalhe abre direto nessa página.' : 'Link do arquivo removido.', 'success');
    } else if (coverChanged) {
      showToast('Foto de capa atualizada!', 'success');
    }
  } finally {
    if (editCardState) editCardState.saving = false;
    if (btnConfirm) btnConfirm.disabled = false;
  }
}

function setupEditCardFeature() {
  const on = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };

  on('editCardModalBackdrop', closeEditCardModal);
  on('btnCloseEditCardModal', closeEditCardModal);
  on('btnCancelEditCard', closeEditCardModal);
  on('btnConfirmEditCard', confirmEditCardModal);
  on('btnModalEdit', () => {
    const target = state.modalItem || state.activeModel;
    if (!target) return;
    // Evita a tela de edição abrir por trás do modal de detalhamento
    if (typeof closeViewerModal === 'function') closeViewerModal();
    openEditCardModal(target);
  });
  on('btnModalBackup', async () => {
    const model = state.activeModel || state.modalItem;
    if (!model) return;
    if (model.hasBackup) openBackupActionModal(model);
    else await createBackupForModel(model);
  });

  const btnUpload = document.getElementById('btnEditUploadCover');
  const fileInput = document.getElementById('editCardCustomCoverInput');
  if (btnUpload && fileInput) {
    btnUpload.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file || !editCardState) return;
      const token = editCardState.token;
      const reader = new FileReader();
      reader.onload = async (ev) => {
        const rawUrl = ev.target && ev.target.result;
        if (!rawUrl || !editCardState || editCardState.token !== token) return;
        const compactUrl = await compactCoverDataUrl(rawUrl);
        if (!editCardState || editCardState.token !== token) return;

        const customId = 'custom';
        editCardState.customCoverUrl = compactUrl;
        editCardState.selectedSource = customId;

        const existingIdx = editCardState.options.findIndex(o => o.id === customId);
        const customOpt = {
          id: customId,
          kind: 'custom',
          label: 'Foto enviada',
          sublabel: file.name || 'Computador',
          dataUrl: compactUrl
        };
        if (existingIdx !== -1) {
          editCardState.options[existingIdx] = customOpt;
        } else {
          editCardState.options.unshift(customOpt);
        }
        renderEditCardCoverGrid();
      };
      reader.readAsDataURL(file);
    });
  }

  // Captura de teclado: com o modal de edição aberto, Enter salva e Esc fecha sem afetar o fundo
  window.addEventListener('keydown', (e) => {
    if (!isEditCardModalOpen()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeEditCardModal();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopImmediatePropagation();
      confirmEditCardModal();
    } else {
      e.stopImmediatePropagation();
    }
  }, true);
}

// ==========================================
// Exclusão de arquivos (Lixeira do Windows)
// ==========================================

/**
 * Caminho real do arquivo no disco (o da varredura tem prioridade sobre o estimado)
 */
function getModelDiskPath(model) {
  return (model && model.file && model.file.fullDiskPath) || (model && model.fullDiskPath) || null;
}

let trashConfirmResolver = null;

/**
 * Mostra a confirmação de envio para a Lixeira com os nomes dos arquivos.
 * Resolve true quando a pessoa confirma.
 */
function askTrashConfirmation(models, { title, description, confirmLabel } = {}) {
  if (!trashConfirmModal) return Promise.resolve(window.confirm(description || 'Mover para a Lixeira?'));

  const count = models.length;
  const titleEl = document.getElementById('trashConfirmTitle');
  if (titleEl) titleEl.textContent = title || (count === 1 ? 'Mover arquivo para a Lixeira?' : `Mover ${count} arquivos para a Lixeira?`);
  if (trashConfirmDesc) {
    trashConfirmDesc.textContent = description || (count === 1
      ? 'O arquivo sai da pasta e vai para a Lixeira do Windows. Dá para restaurar por lá se precisar.'
      : 'Os arquivos saem da pasta e vão para a Lixeira do Windows. Dá para restaurar por lá se precisar.');
  }

  // Lista curta, sem rolagem: até 4 nomes e um resumo do restante
  const MAX_NAMES = 4;
  const shown = count > MAX_NAMES + 1 ? models.slice(0, MAX_NAMES) : models;
  if (trashConfirmList) {
    trashConfirmList.innerHTML = shown.map(m => {
      const folder = getModelParentFolderInfo(m);
      return `<li><span class="trash-name" title="${escapeHtml(getModelDiskPath(m) || m.name)}">${escapeHtml(m.name)}</span><span class="trash-folder">${escapeHtml(folder.name || '')}</span></li>`;
    }).join('') + (count > shown.length ? `<li><span class="trash-more">e mais ${count - shown.length} arquivos</span></li>` : '');
  }
  if (btnConfirmTrash) {
    btnConfirmTrash.textContent = confirmLabel || 'Mover para a Lixeira';
    btnConfirmTrash.disabled = false;
  }
  if (btnCancelTrash) btnCancelTrash.disabled = false;

  trashConfirmModal.style.display = 'flex';
  setTimeout(() => btnConfirmTrash && btnConfirmTrash.focus(), 30);

  return new Promise(resolve => {
    trashConfirmResolver = resolve;
  });
}

function closeTrashConfirmation(confirmed) {
  if (trashConfirmModal) trashConfirmModal.style.display = 'none';
  const resolve = trashConfirmResolver;
  trashConfirmResolver = null;
  if (resolve) resolve(!!confirmed);
}

function isTrashConfirmOpen() {
  return !!(trashConfirmModal && trashConfirmModal.style.display !== 'none' && trashConfirmResolver);
}

/**
 * Confirma e manda os modelos para a Lixeira, depois tira da biblioteca
 * os que saíram do disco. Retorna a lista de modelos excluídos.
 */
async function trashModels(models, confirmOptions = {}) {
  const list = (models || []).filter(Boolean);
  if (list.length === 0) return [];

  const withPath = list.filter(m => getModelDiskPath(m));
  if (withPath.length === 0) {
    showToast('Não foi possível localizar esses arquivos no disco.', 'error');
    return [];
  }

  const confirmed = await askTrashConfirmation(withPath, confirmOptions);
  if (!confirmed) return [];

  let results = [];
  try {
    results = await window.electronAPI.trashFiles(withPath.map(getModelDiskPath));
  } catch (err) {
    showToast(`Erro ao mover para a Lixeira: ${err.message}`, 'error');
    return [];
  }

  const okPaths = new Set((results || []).filter(r => r && r.success).map(r => r.path));
  const removed = withPath.filter(m => okPaths.has(getModelDiskPath(m)));
  const failed = (results || []).filter(r => r && !r.success);

  if (removed.length > 0) {
    await removeModelsFromLibrary(removed);
    showToast(removed.length === 1
      ? `"${removed[0].name}" foi para a Lixeira.`
      : `${removed.length} arquivos foram para a Lixeira.`, 'success');
  }
  if (failed.length > 0) {
    const first = failed[0];
    const name = (first.path || '').split(/[\\/]/).pop();
    showToast(failed.length === 1
      ? `Não foi possível excluir "${name}": ${first.message || 'erro desconhecido'}`
      : `${failed.length} arquivos não puderam ser excluídos. Verifique se estão abertos em outro programa.`, 'error');
  }
  return removed;
}

/**
 * Tira da biblioteca os modelos que saíram do disco: galeria, seleção,
 * favoritos, contadores das pastas e duplicados.
 */
async function removeModelsFromLibrary(removed) {
  const removedIds = new Set(removed.map(m => m.id));

  // Se o visualizador mostra um dos excluídos, guardar o vizinho para continuar navegando
  let nextModalId = null;
  const modalOpen = viewerModal && viewerModal.classList.contains('active');
  if (modalOpen && state.modalItem && removedIds.has(state.modalItem.id)) {
    const items = state.currentDisplayItems || [];
    const idx = getViewerNavIndex();
    const after = items.slice(idx + 1).find(it => !removedIds.has(it.id));
    const before = items.slice(0, Math.max(0, idx)).reverse().find(it => !removedIds.has(it.id));
    nextModalId = (after || before || {}).id || null;
  }

  removed.forEach(m => {
    if (m.thumbnailUrl && m.thumbnailUrl.startsWith('blob:')) {
      try { URL.revokeObjectURL(m.thumbnailUrl); } catch (_) {}
    }
    state.selectedModelIds.delete(m.id);
  });
  state.models = state.models.filter(m => !removedIds.has(m.id));

  // Favoritos antigos são guardados pelo nome: só limpar se nenhum outro arquivo usa o mesmo nome
  const stillMatches = (key) => state.models.some(m =>
    m.name === key || m.path === key || (m.path && m.path.endsWith('/' + key))
  );
  const favs = loadFavorites();
  let favsChanged = false;
  removed.forEach(m => {
    if (m.isFavorite) {
      // A chave do próprio arquivo sai; as antigas (só o nome) só se ninguém mais usa
      favs.delete(favoriteKeyOf(m));
      favsChanged = true;
    }
    [m.name, m.path].forEach(key => {
      if (key && favs.has(key) && !stillMatches(key)) {
        favs.delete(key);
        favsChanged = true;
      }
    });
  });
  if (favsChanged) saveFavorites(favs);
  removeModelLinksForModels(removed, state.models);

  // Contadores das pastas conectadas
  state.folders.forEach(folder => {
    folder.count = state.models.filter(m => m.folderId === folder.id).length;
  });

  if (state.selectedModelIds.size === 0 && state.isSelectionMode) {
    setSelectionMode(false);
  }

  renderFolderChips();
  updateStatsBadge();
  await updateDuplicatesState();

  if (modalOpen && state.modalItem && removedIds.has(state.modalItem.id)) {
    const next = nextModalId && (state.currentDisplayItems || []).find(it => it.id === nextModalId);
    if (next) openViewerModal(next);
    else closeViewerModal();
  }
}

/**
 * Duplicados: mantém este arquivo e manda as outras cópias idênticas para a Lixeira
 */
async function keepOnlyThisCopy(model) {
  if (!model || !model.fingerprint) return;
  let others = state.models.filter(m => m.id !== model.id && m.fingerprint === model.fingerprint);
  if (others.length === 0) return;

  // O selo de duplicado usa uma amostra do arquivo: antes de apagar, conferir o conteúdo inteiro
  const keepHash = await window.electronAPI.hashFile(getModelDiskPath(model));
  if (!keepHash) {
    showToast('Não foi possível ler este arquivo para comparar as cópias.', 'error');
    return;
  }
  const hashes = await Promise.all(others.map(m => window.electronAPI.hashFile(getModelDiskPath(m))));
  const differing = others.filter((m, i) => hashes[i] !== keepHash);
  others = others.filter((m, i) => hashes[i] === keepHash);
  if (differing.length > 0) {
    showToast(differing.length === 1
      ? `"${differing[0].name}" não é idêntico e foi mantido.`
      : `${differing.length} arquivos não são idênticos e foram mantidos.`, 'warning');
  }
  if (others.length === 0) return;

  const folder = getModelParentFolderInfo(model);
  await trashModels(others, {
    title: others.length === 1 ? 'Apagar a outra cópia?' : `Apagar as outras ${others.length} cópias?`,
    description: `"${model.name}"${folder.name ? ` em ${folder.name}` : ''} fica onde está. ${others.length === 1 ? 'A cópia abaixo vai' : 'As cópias abaixo vão'} para a Lixeira do Windows.`,
    confirmLabel: others.length === 1 ? 'Apagar cópia' : 'Apagar cópias'
  });
}

/**
 * Exclui o arquivo aberto no visualizador
 */
function trashModalItem() {
  const item = state.modalItem;
  if (!item) return;
  trashModels([item]);
}

/**
 * Exclui os arquivos marcados na seleção múltipla
 */
function trashSelectedModels() {
  const selected = state.models.filter(m => state.selectedModelIds.has(m.id));
  if (selected.length === 0) return;
  trashModels(selected);
}

function setupTrashFeature() {
  document.body.classList.add('can-trash');

  if (btnModalTrash) btnModalTrash.addEventListener('click', trashModalItem);
  if (btnTrashSelection) btnTrashSelection.addEventListener('click', trashSelectedModels);
  if (btnConfirmTrash) btnConfirmTrash.addEventListener('click', () => closeTrashConfirmation(true));
  if (btnCancelTrash) btnCancelTrash.addEventListener('click', () => closeTrashConfirmation(false));
  if (trashConfirmBackdrop) trashConfirmBackdrop.addEventListener('click', () => closeTrashConfirmation(false));

  // Captura: com a confirmação aberta, Esc/Enter valem só para ela
  window.addEventListener('keydown', (e) => {
    if (isTrashConfirmOpen()) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeTrashConfirmation(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeTrashConfirmation(true);
      }
      return;
    }

    // Tecla Delete: exclui o arquivo aberto ou os selecionados
    if (isMovePickerOpen() || isMoveConflictOpen() || isEditCardModalOpen() || isBlockingDialogOpen()) return;
    if (e.key !== 'Delete' || e.altKey || e.ctrlKey || e.metaKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (viewerModal && viewerModal.classList.contains('active')) {
      e.preventDefault();
      trashModalItem();
    } else if (state.selectedModelIds.size > 0) {
      e.preventDefault();
      trashSelectedModels();
    }
  }, true);
}

// ==========================================
// Categorias: pastas/subpastas no disco usadas para organizar a Biblioteca
// ==========================================

let categoryModalState = null; // { mode: 'create'|'rename', folderId, subPath, currentName }

/** Todas as pastas e categorias existentes no disco, para o seletor de "Dentro de" */
function getCategoryParentOptions() {
  const options = [];
  state.folders.forEach(folder => {
    if (!getFolderRootPath(folder)) return;
    options.push({ key: `${folder.id}::`, folderId: folder.id, subPath: '', label: folder.name });
    extractFolderTree(folder, state.models).forEach(sub => {
      options.push({ key: `${folder.id}::${sub.path}`, folderId: folder.id, subPath: sub.path, label: `${folder.name}/${sub.path}` });
    });
  });
  return options;
}

/** Mesma validação de file-guards.js, aplicada antes de habilitar o botão */
function getCategoryModalName() {
  const input = document.getElementById('categoryNameInput');
  const name = input ? input.value.trim() : '';
  if (!name || name.length > 80) return '';
  if (/[\\/:*?"<>|\0]/.test(name) || /^[.]/.test(name) || /[. ]$/.test(name)) return '';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) return '';
  return name;
}

function validateCategoryModal() {
  const name = getCategoryModalName();
  const confirmBtn = document.getElementById('btnConfirmCategory');
  const errorEl = document.getElementById('categoryModalError');
  const input = document.getElementById('categoryNameInput');
  const invalid = input && input.value.trim() && !name;
  if (errorEl) {
    errorEl.textContent = invalid
      ? 'Use até 80 caracteres, sem começar com ponto nem conter \\ / : * ? " < > |'
      : '';
  }
  if (confirmBtn) confirmBtn.disabled = !name;
}

function setupCategoryFeature() {
  if (btnNewCategory) {
    btnNewCategory.addEventListener('click', () => openCategoryModal());
  }
  const modal = document.getElementById('categoryModal');
  if (!modal) return;
  const close = () => closeCategoryModal();
  document.getElementById('categoryModalBackdrop')?.addEventListener('click', close);
  document.getElementById('btnCancelCategory')?.addEventListener('click', close);
  document.getElementById('btnConfirmCategory')?.addEventListener('click', confirmCategoryModal);
  document.getElementById('categoryNameInput')?.addEventListener('input', validateCategoryModal);
  document.getElementById('categoryNameInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmCategoryModal();
    }
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display === 'flex') close();
  });
}

function openCategoryModal(opts = {}) {
  const modal = document.getElementById('categoryModal');
  if (!modal || state.folders.length === 0) return;
  const mode = opts.mode === 'rename' ? 'rename' : 'create';
  const folderId = opts.folderId || (state.activeFolderId && getFolderRootPath(state.folders.find(f => f.id === state.activeFolderId)) ? state.activeFolderId : state.folders[0].id);
  const folder = state.folders.find(f => f.id === folderId);
  if (!folder || !getFolderRootPath(folder)) return;
  const subPath = opts.subPath !== undefined
    ? opts.subPath
    : (state.activeFolderId === folderId ? (state.activeSubfolderPath || '') : '');

  categoryModalState = { mode, folderId, subPath, currentName: opts.currentName || null };

  const titleEl = document.getElementById('categoryModalTitle');
  const subEl = document.getElementById('categoryModalSub');
  const parentField = document.getElementById('categoryParentField');
  const parentSelect = document.getElementById('categoryParentSelect');
  const nameInput = document.getElementById('categoryNameInput');
  const errorEl = document.getElementById('categoryModalError');
  const confirmBtn = document.getElementById('btnConfirmCategory');

  if (titleEl) titleEl.textContent = mode === 'rename' ? 'Renomear categoria' : 'Nova categoria';
  if (subEl) subEl.textContent = mode === 'rename'
    ? 'Renomeia a subpasta no disco; os modelos dentro dela acompanham a mudança.'
    : 'Cria uma subpasta no disco para organizar seus modelos como categoria.';
  if (parentField) parentField.style.display = mode === 'rename' ? 'none' : '';
  if (parentSelect && mode === 'create') {
    parentSelect.innerHTML = '';
    getCategoryParentOptions().forEach(opt => {
      const el = document.createElement('option');
      el.value = opt.key;
      el.textContent = opt.label;
      parentSelect.appendChild(el);
    });
    parentSelect.value = `${folderId}::${subPath}`;
  }
  if (nameInput) nameInput.value = mode === 'rename' ? (opts.currentName || '') : '';
  if (errorEl) errorEl.textContent = '';
  if (confirmBtn) confirmBtn.textContent = mode === 'rename' ? 'Salvar nome' : 'Criar categoria';
  validateCategoryModal();
  modal.style.display = 'flex';
  setTimeout(() => nameInput?.focus(), 30);
}

function closeCategoryModal() {
  const modal = document.getElementById('categoryModal');
  if (modal) modal.style.display = 'none';
  categoryModalState = null;
}

async function persistFolderDirs(folder) {
  state.folderDirs[folder.id] = Array.from(new Set(state.folderDirs[folder.id] || [])).sort();
  await saveFolderRecord({
    id: folder.id,
    name: folder.name,
    count: folder.count,
    diskPath: getFolderRootPath(folder),
    dirs: state.folderDirs[folder.id]
  });
}

/** Abre a árvore até a categoria escolhida ficar visível na barra lateral */
function expandCategoryPath(folderId, subPath) {
  state.collapsedFolders.delete(folderId);
  const parts = String(subPath || '').split('/').filter(Boolean);
  let current = '';
  for (const seg of parts) {
    current = current ? `${current}/${seg}` : seg;
    state.collapsedFolders.delete(`${folderId}::${current}`);
  }
  saveCollapsedFolders();
}

async function confirmCategoryModal() {
  if (!categoryModalState) return;
  const name = getCategoryModalName();
  if (!name) return;
  const { mode, folderId, subPath } = categoryModalState;
  const errorEl = document.getElementById('categoryModalError');
  const confirmBtn = document.getElementById('btnConfirmCategory');
  if (confirmBtn) confirmBtn.disabled = true;

  try {
    if (mode === 'create') {
      const parentKey = document.getElementById('categoryParentSelect')?.value || `${folderId}::`;
      const [parentFolderId, parentSubPath = ''] = parentKey.split('::');
      const parentFolder = state.folders.find(f => f.id === parentFolderId);
      const parentRoot = getFolderRootPath(parentFolder);
      if (!parentFolder || !parentRoot) throw new Error('Pasta conectada não encontrada no disco');
      const newRel = parentSubPath ? `${parentSubPath}/${name}` : name;
      const res = await window.electronAPI.createCategory(parentRoot, newRel);
      if (!res.success) throw new Error(res.message || 'Não foi possível criar a categoria');
      state.folderDirs[parentFolder.id] = [...(state.folderDirs[parentFolder.id] || []), newRel];
      await persistFolderDirs(parentFolder);
      expandCategoryPath(parentFolder.id, parentSubPath);
      closeCategoryModal();
      renderFolderChips();
      selectFolder(parentFolder.id, newRel);
      showToast(`Categoria "${name}" criada!`, 'success');
    } else {
      const folder = state.folders.find(f => f.id === folderId);
      const root = getFolderRootPath(folder);
      if (!folder || !root) throw new Error('Pasta conectada não encontrada no disco');
      const parent = subPath.includes('/') ? subPath.substring(0, subPath.lastIndexOf('/')) : '';
      const newSubPath = parent ? `${parent}/${name}` : name;
      const res = await window.electronAPI.renameCategory(root, subPath, name);
      if (!res.success) throw new Error(res.message || 'Não foi possível renomear a categoria');
      await applyCategoryRename(folder, subPath, newSubPath);
      closeCategoryModal();
      showToast(`Categoria renomeada para "${name}".`, 'success');
    }
  } catch (err) {
    if (errorEl) errorEl.textContent = err.message;
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

/** Atualiza estado, caminhos dos modelos, cache e filtros após renomear uma categoria no disco */
async function applyCategoryRename(folder, oldSubPath, newSubPath) {
  const oldPrefix = oldSubPath.toLowerCase() + '/';
  const replaceSubPath = (p) => {
    const norm = String(p || '').replace(/\\/g, '/');
    if (norm.toLowerCase() === oldSubPath.toLowerCase()) return newSubPath;
    if (norm.toLowerCase().startsWith(oldPrefix)) return newSubPath + norm.slice(oldSubPath.length);
    return null;
  };

  const dirs = (state.folderDirs[folder.id] || []).map(replaceSubPath).filter(Boolean);
  state.folderDirs[folder.id] = Array.from(new Set(dirs));

  const collapsed = Array.from(state.collapsedFolders).map(key => {
    if (!key.startsWith(`${folder.id}::`)) return key;
    const replaced = replaceSubPath(key.slice(folder.id.length + 2));
    return replaced ? `${folder.id}::${replaced}` : key;
  });
  state.collapsedFolders = new Set(collapsed);
  saveCollapsedFolders();

  if (state.activeFolderId === folder.id) {
    const nextActive = replaceSubPath(state.activeSubfolderPath || '');
    if (nextActive) {
      state.activeSubfolderPath = nextActive;
      saveActiveCategory();
    }
  }

  // Também atualiza a seleção do modal de mover, se estiver aberto
  if (movePicker && movePicker.selectedKey && movePicker.selectedKey.startsWith(`${folder.id}::`)) {
    const movedTarget = replaceSubPath(movePicker.selectedKey.slice(folder.id.length + 2));
    if (movedTarget) movePicker.selectedKey = moveTargetKey(folder.id, movedTarget);
  }
  if (movePicker && movePicker.currentKey && movePicker.currentKey.startsWith(`${folder.id}::`)) {
    const movedCurrent = replaceSubPath(movePicker.currentKey.slice(folder.id.length + 2));
    if (movedCurrent) movePicker.currentKey = moveTargetKey(folder.id, movedCurrent);
  }

  const root = getFolderRootPath(folder);
  for (const model of state.models) {
    if (model.folderId !== folder.id) continue;
    const updated = replaceSubPath(getModelRelativePath(model, folder.name));
    if (!updated) continue;
    const oldCacheKey = getModelCacheKey(model);
    const prefix = folder.name + '/';
    model.path = (model.path || '').replace(/\\/g, '/').toLowerCase().startsWith(prefix.toLowerCase())
      ? `${folder.name}/${updated}`
      : updated;
    if (root) {
      model.fullDiskPath = joinDiskPath(root, updated);
      model.fullFolderDirectory = dirOfDiskPath(model.fullDiskPath);
      model.file = createDesktopFileProxy(model.fullDiskPath, model.name, model.size, model.lastModified);
    }
    await renameThumbnailCacheKey(oldCacheKey, getModelCacheKey(model));
  }

  await persistFolderDirs(folder);
  renderFolderChips();
  updateCategoryHeaderLabel();
  renderGallery();
}

/** Remove uma categoria vazia do disco (nunca apaga modelos) */
async function removeCategory(folderId, subPath) {
  const folder = state.folders.find(f => f.id === folderId);
  const root = getFolderRootPath(folder);
  if (!folder || !root) return;
  const res = await window.electronAPI.removeCategory(root, subPath);
  if (!res.success) {
    showToast(res.message || 'Não foi possível remover a categoria.', 'warning');
    return;
  }
  state.folderDirs[folder.id] = (state.folderDirs[folder.id] || []).filter(d => {
    const norm = d.replace(/\\/g, '/').toLowerCase();
    return norm !== subPath.toLowerCase() && !norm.startsWith(subPath.toLowerCase() + '/');
  });
  for (const key of Array.from(state.collapsedFolders)) {
    if (key === `${folder.id}::${subPath}` || key.startsWith(`${folder.id}::${subPath}/`)) {
      state.collapsedFolders.delete(key);
    }
  }
  saveCollapsedFolders();
  if (state.activeFolderId === folderId && (state.activeSubfolderPath || '').toLowerCase() === subPath.toLowerCase()) {
    state.activeSubfolderPath = null;
    saveActiveCategory();
    updateCategoryHeaderLabel();
  }
  await persistFolderDirs(folder);
  renderFolderChips();
  renderGallery();
  showToast(`Categoria "${subPath.split('/').pop()}" removida.`, 'success');
}

// Mover arquivos entre as pastas conectadas
// ==========================================

function getFolderRootPath(folder) {
  return (folder && state.folderDiskPaths && state.folderDiskPaths[folder.name]) || null;
}

/** Caminho real de uma pasta conectada (estado em memória é a fonte mais confiável). */
function getFolderDiskPath(folder) {
  if (!folder) return '';
  return folder.diskPath || state.folderDiskPaths[folder.name] || getFolderRootPath(folder) || '';
}

/**
 * Subpasta do modelo dentro da pasta conectada ('' quando está na raiz)
 */
function getModelRelativeDir(model) {
  const rel = getModelRelativePath(model, model.folderName);
  const i = rel.lastIndexOf('/');
  return i === -1 ? '' : rel.substring(0, i);
}

/**
 * Pasta (com a barra no fim) de um caminho completo do Windows
 */
function dirOfDiskPath(fullPath) {
  const p = String(fullPath || '');
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i === -1 ? '' : fullPath.substring(0, i + 1);
}

function joinDiskPath(root, subPath) {
  const base = root.replace(/[\\/]+$/, '');
  return subPath ? `${base}\\${subPath.replace(/\//g, '\\')}` : base;
}

function describeMoveTarget(folderId, subPath) {
  const folder = state.folders.find(f => f.id === folderId);
  if (!folder) return '';
  return subPath ? `${folder.name}/${subPath}` : folder.name;
}

function isModelInMoveTarget(model, folderId, subPath) {
  return model.folderId === folderId &&
    getModelRelativeDir(model).toLowerCase() === (subPath || '').toLowerCase();
}

/**
 * Itens da galeria que vão ser movidos, sem repetir o mesmo arquivo
 */
function resolveMoveModels(items) {
  const seen = new Set();
  const out = [];
  (items || []).forEach(m => {
    if (m && !seen.has(m.id)) {
      seen.add(m.id);
      out.push(m);
    }
  });
  return out;
}

/**
 * Atualiza o modelo em memória depois que o arquivo mudou de lugar no disco
 */
function applyModelMove(model, folder, subPath, res) {
  const oldFavRef = { folderName: model.folderName, path: model.path, name: model.name };
  const newName = res.newName || model.name;

  model.folderId = folder.id;
  model.folderName = folder.name;
  model.name = newName;
  model.path = subPath ? `${subPath}/${newName}` : newName;
  model.fullDiskPath = res.newPath;
  model.fullFolderDirectory = res.newPath.substring(0, res.newPath.lastIndexOf('\\') + 1);
  if (res.size) model.size = res.size;
  if (res.lastModified) model.lastModified = res.lastModified;
  // O proxy de leitura guarda o caminho antigo: trocar pelo novo
  model.file = createDesktopFileProxy(res.newPath, newName, model.size, model.lastModified);

  // O favorito acompanha o arquivo na pasta nova
  if (model.isFavorite) {
    const favs = loadFavorites();
    removeFileFavorite(favs, oldFavRef);
    addFileFavorite(favs, model);
    saveFavorites(favs);
  }
  // O link personalizado acompanha o arquivo na pasta nova
  retargetModelLink(oldFavRef, model);

  if (model.thumbnailUrl) {
    saveCachedThumbnail(getModelCacheKey(model), {
      thumbnailUrl: model.thumbnailUrl,
      defaultThumbnailUrl: model.defaultThumbnailUrl || model.thumbnailUrl,
      coverSource: model.coverSource || 'auto',
      customCoverUrl: model.customCoverUrl || null,
      metadata: model.metadata,
      slicerData: model.slicerData,
      plates: model.plates,
      extras: model.extras || null
    });
  }
}

/**
 * Envia os pedidos ao disco e aplica na biblioteca os que deram certo
 */
async function runMoveRequests(requests, onConflict) {
  let results = [];
  try {
    results = await window.electronAPI.moveFiles(
      requests.map(r => ({ from: r.from, toDir: r.toDir, newName: r.newName })),
      onConflict
    );
  } catch (err) {
    showToast(`Erro ao mover arquivos: ${err.message}`, 'error');
    return { moved: [], skipped: [], failed: requests.map(r => ({ model: r.model, message: err.message })) };
  }

  const moved = [];
  const skipped = [];
  const failed = [];
  requests.forEach((req, i) => {
    const res = (results || [])[i];
    if (res && res.success) {
      const origin = { folderId: req.model.folderId, subPath: getModelRelativeDir(req.model), name: req.model.name };
      applyModelMove(req.model, req.folder, req.subPath, res);
      moved.push({ model: req.model, origin });
    } else if (res && res.skipped) {
      skipped.push(req.model);
    } else {
      failed.push({ model: req.model, message: (res && res.message) || 'erro desconhecido' });
    }
  });
  return { moved, skipped, failed };
}

/**
 * Atualiza contadores, barra lateral, galeria e o visualizador depois de mover
 */
async function refreshAfterMove(movedModels) {
  state.folders.forEach(folder => {
    folder.count = state.models.filter(m => m.folderId === folder.id).length;
  });
  state.models.sort((a, b) => compareModelNames(a.name, b.name));

  renderFolderChips();
  updateStatsBadge();
  renderGallery();

  const movedIds = new Set(movedModels.map(m => m.id));
  if (state.activeModel && movedIds.has(state.activeModel.id)) {
    updateModalFilePath(state.activeModel);
    updateModalBackupButton(state.activeModel);
  }
  await updateDuplicatesState();
  await refreshBackupStatusesForModels(movedModels);
}

function reportMoveFailures(skipped, failed) {
  if (skipped.length > 0) {
    showToast(skipped.length === 1
      ? `"${skipped[0].name}" foi pulado: já existe um arquivo com esse nome no destino.`
      : `${skipped.length} arquivos foram pulados porque já existem no destino.`, 'warning');
  }
  if (failed.length > 0) {
    showToast(failed.length === 1
      ? `Não foi possível mover "${failed[0].model.name}": ${failed[0].message}`
      : `${failed.length} arquivos não puderam ser movidos. Verifique se estão abertos em outro programa.`, 'error');
  }
}

/**
 * Move os arquivos para uma pasta conectada ou subpasta dela.
 * Nada é sobrescrito: com nome repetido, a pessoa escolhe entre manter os dois ou pular.
 */
async function moveModels(items, folderId, subPath = '') {
  const folder = state.folders.find(f => f.id === folderId);
  const root = getFolderRootPath(folder);
  if (!folder || !root) {
    showToast('Não foi possível localizar essa pasta no disco.', 'error');
    return [];
  }

  const all = resolveMoveModels(items);
  const list = all.filter(m => getModelDiskPath(m) && !isModelInMoveTarget(m, folderId, subPath));
  if (list.length === 0) {
    showToast(all.length > 0 && all.every(m => isModelInMoveTarget(m, folderId, subPath))
      ? 'Os arquivos já estão nessa pasta.'
      : 'Não foi possível localizar esses arquivos no disco.', 'info');
    return [];
  }

  const targetLabel = describeMoveTarget(folderId, subPath);

  // Nomes que já existem no destino (ou que se repetem entre os próprios arquivos movidos)
  const movingIds = new Set(list.map(m => m.id));
  const taken = new Set(state.models
    .filter(m => !movingIds.has(m.id) && isModelInMoveTarget(m, folderId, subPath))
    .map(m => m.name.toLowerCase()));
  const conflicts = [];
  list.forEach(m => {
    const key = m.name.toLowerCase();
    if (taken.has(key)) conflicts.push(m);
    else taken.add(key);
  });

  let onConflict = 'skip';
  if (conflicts.length > 0) {
    const choice = await askMoveConflict(conflicts, targetLabel);
    if (!choice) return [];
    onConflict = choice;
  }

  const toDir = joinDiskPath(root, subPath);
  const { moved, skipped, failed } = await runMoveRequests(
    list.map(m => ({ model: m, from: getModelDiskPath(m), toDir, folder, subPath })),
    onConflict
  );

  if (moved.length > 0) {
    await refreshAfterMove(moved.map(x => x.model));
    const message = moved.length === 1
      ? `"${moved[0].model.name}" foi movido para ${targetLabel}.`
      : `${moved.length} arquivos movidos para ${targetLabel}.`;
    showActionToast(message, 'Desfazer', () => undoMove(moved));
  }
  reportMoveFailures(skipped, failed);
  return moved.map(x => x.model);
}

/**
 * Desfazer: devolve cada arquivo para a pasta e o nome que tinha antes
 */
async function undoMove(moved) {
  const requests = [];
  let lost = 0;
  moved.forEach(({ model, origin }) => {
    const folder = state.folders.find(f => f.id === origin.folderId);
    const root = getFolderRootPath(folder);
    if (!folder || !root || !state.models.includes(model)) {
      lost++;
      return;
    }
    requests.push({
      model,
      from: getModelDiskPath(model),
      toDir: joinDiskPath(root, origin.subPath),
      newName: origin.name,
      folder,
      subPath: origin.subPath
    });
  });

  if (requests.length > 0) {
    const { moved: back, skipped, failed } = await runMoveRequests(requests, 'skip');
    if (back.length > 0) {
      await refreshAfterMove(back.map(x => x.model));
      showToast(back.length === 1
        ? `"${back[0].model.name}" voltou para onde estava.`
        : `${back.length} arquivos voltaram para onde estavam.`, 'success');
    }
    reportMoveFailures(skipped, failed);
  }
  if (lost > 0) {
    showToast(lost === 1
      ? 'Um arquivo não pôde voltar porque a pasta de origem saiu da biblioteca.'
      : `${lost} arquivos não puderam voltar porque a pasta de origem saiu da biblioteca.`, 'warning');
  }
}

/**
 * Aviso com um botão de ação (ex.: Desfazer), visível por mais tempo que o aviso comum
 */
function showActionToast(message, actionLabel, onAction, type = 'success') {
  let toastContainer = document.getElementById('toastContainer');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toastContainer';
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `toast-item toast-${type} has-action`;
  toast.innerHTML = `
    <span class="toast-icon">${type === 'success' ? '✅' : 'ℹ️'}</span>
    <span class="toast-text">${escapeHtml(message)}</span>
    <button type="button" class="toast-action">${escapeHtml(actionLabel)}</button>
  `;
  toastContainer.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('visible'));

  const dismiss = () => {
    toast.classList.remove('visible');
    setTimeout(() => { if (toast.parentNode) toast.parentNode.removeChild(toast); }, 300);
  };
  const timer = setTimeout(dismiss, 8000);
  toast.querySelector('.toast-action').addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
    onAction();
  }, { once: true });
}

// ---------- Nome repetido no destino ----------

let moveConflictResolver = null;

function askMoveConflict(conflicts, targetLabel) {
  if (!moveConflictModal) return Promise.resolve('skip');
  const count = conflicts.length;
  const titleEl = document.getElementById('moveConflictTitle');
  const descEl = document.getElementById('moveConflictDesc');
  const listEl = document.getElementById('moveConflictList');
  if (titleEl) titleEl.textContent = count === 1 ? 'Esse nome já existe no destino' : `${count} nomes já existem no destino`;
  if (descEl) {
    descEl.textContent = `${count === 1 ? 'Este nome já está' : 'Estes nomes já estão'} em ${targetLabel}. ` +
      'Manter os dois põe um número no nome do arquivo que chega. Nada é sobrescrito.';
  }
  const MAX_NAMES = 4;
  const shown = count > MAX_NAMES + 1 ? conflicts.slice(0, MAX_NAMES) : conflicts;
  if (listEl) {
    listEl.innerHTML = shown.map(m => `<li><span class="trash-name">${escapeHtml(m.name)}</span></li>`).join('') +
      (count > shown.length ? `<li><span class="trash-more">e mais ${count - shown.length} arquivos</span></li>` : '');
  }
  moveConflictModal.style.display = 'flex';
  const btnKeep = document.getElementById('btnMoveConflictKeep');
  setTimeout(() => btnKeep && btnKeep.focus(), 30);
  return new Promise(resolve => { moveConflictResolver = resolve; });
}

function closeMoveConflict(choice) {
  if (moveConflictModal) moveConflictModal.style.display = 'none';
  const resolve = moveConflictResolver;
  moveConflictResolver = null;
  if (resolve) resolve(choice);
}

function isMoveConflictOpen() {
  return !!(moveConflictModal && moveConflictModal.style.display !== 'none' && moveConflictResolver);
}

// ---------- Seletor "Mover para…" ----------

let movePicker = null; // { items, models, expanded, selectedKey, currentKey, query, creating }

function moveTargetKey(folderId, subPath) {
  return `${folderId}::${subPath || ''}`;
}

function getMoveTargets() {
  const targets = [];
  state.folders.forEach(folder => {
    if (!getFolderRootPath(folder)) return;
    const subs = extractFolderTree(folder, state.models);
    targets.push({ folderId: folder.id, subPath: '', name: folder.name, label: folder.name, level: 0, parentPath: null, hasChildren: subs.some(s => s.level === 1) });
    subs.forEach(sub => {
      targets.push({
        folderId: folder.id, subPath: sub.path, name: sub.name, label: `${folder.name}/${sub.path}`, level: sub.level,
        parentPath: sub.parentPath || '', hasChildren: subs.some(s => s.parentPath === sub.path)
      });
    });
  });
  return targets;
}

function getFilteredMoveTargets() {
  const all = getMoveTargets();
  const q = (movePicker && movePicker.query || '').trim().toLowerCase();
  if (q) {
    // Na busca, a lista fica plana com o caminho completo
    return all.filter(t => t.label.toLowerCase().includes(q)).map(t => ({ ...t, level: 0, name: t.label, hasChildren: false }));
  }
  // Árvore: começa recolhida e só mostra as subpastas de quem a pessoa expandiu
  return all.filter(t => {
    if (t.parentPath === null) return true;
    const segs = t.subPath.split('/');
    for (let i = 0; i < segs.length; i++) {
      const ancestor = segs.slice(0, i).join('/');
      if (!movePicker.expanded.has(moveTargetKey(t.folderId, ancestor))) return false;
    }
    return true;
  });
}

function openMovePicker(items) {
  if (!moveModal) return;
  const models = resolveMoveModels(items).filter(m => getModelDiskPath(m));
  if (models.length === 0) {
    showToast('Não foi possível localizar esses arquivos no disco.', 'error');
    return;
  }
  // Se todos estão na mesma pasta, ela aparece marcada como "pasta atual"
  const dirs = new Set(models.map(m => moveTargetKey(m.folderId, getModelRelativeDir(m))));
  const currentKey = dirs.size === 1 ? Array.from(dirs)[0] : null;

  movePicker = { items, models, expanded: new Set(), selectedKey: null, currentKey, query: '', creating: false };

  const titleEl = document.getElementById('moveModalTitle');
  const subEl = document.getElementById('moveModalSub');
  if (titleEl) {
    titleEl.textContent = models.length === 1 ? 'Mover arquivo para…' : `Mover ${models.length} arquivos para…`;
  }
  if (subEl) {
    subEl.textContent = models.length === 1 ? models[0].name : `${models[0].name} e mais ${models.length - 1}`;
  }

  const search = document.getElementById('moveSearchInput');
  if (search) search.value = '';
  if (search) search.style.display = getMoveTargets().length > 8 ? '' : 'none';

  setMoveCreating(false);
  renderMovePicker();
  moveModal.style.display = 'flex';
  setTimeout(() => {
    if (search && search.style.display !== 'none') search.focus();
  }, 30);
}

function closeMovePicker() {
  if (moveModal) moveModal.style.display = 'none';
  movePicker = null;
}

function isMovePickerOpen() {
  return !!(moveModal && moveModal.style.display !== 'none' && movePicker);
}

function renderMovePicker() {
  if (!movePicker) return;
  const listEl = document.getElementById('moveTreeList');
  const btnConfirm = document.getElementById('btnConfirmMove');

  const targets = getFilteredMoveTargets();
  const pageItems = targets;
  const scrollTop = listEl ? listEl.scrollTop : 0;

  if (listEl) {
    listEl.innerHTML = '';
    if (pageItems.length === 0) {
      listEl.innerHTML = '<li class="move-tree-empty">Nenhuma pasta encontrada</li>';
    }
    pageItems.forEach(t => {
      const key = moveTargetKey(t.folderId, t.subPath);
      const isCurrent = key === movePicker.currentKey;
      const li = document.createElement('li');
      li.className = `move-tree-item${isCurrent ? ' is-current' : ''}${key === movePicker.selectedKey ? ' is-selected' : ''}`;
      li.style.setProperty('--move-level', t.level);
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', key === movePicker.selectedKey ? 'true' : 'false');
      li.title = t.label;
      const isOpen = movePicker.expanded.has(key);
      li.innerHTML = `
        ${t.hasChildren
          ? `<button type="button" class="move-tree-toggle${isOpen ? ' is-open' : ''}" title="${isOpen ? 'Recolher' : 'Expandir'}" aria-label="${isOpen ? 'Recolher subpastas' : 'Expandir subpastas'}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 6 15 12 9 18"></polyline></svg>
            </button>`
          : '<span class="move-tree-toggle-spacer"></span>'}
        <span class="folder-item-icon">📁</span>
        <span class="move-tree-name">${escapeHtml(t.name)}</span>
        ${isCurrent ? '<span class="move-tree-tag">pasta atual</span>' : ''}
      `;
      const toggle = li.querySelector('.move-tree-toggle');
      if (toggle) {
        toggle.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isOpen) movePicker.expanded.delete(key);
          else movePicker.expanded.add(key);
          renderMovePicker();
        });
        toggle.addEventListener('dblclick', (e) => e.stopPropagation());
      }
      li.addEventListener('click', () => {
        if (isCurrent && !movePicker.creating) return;
        movePicker.selectedKey = key;
        renderMovePicker();
      });
      li.addEventListener('dblclick', () => {
        if (isCurrent || movePicker.creating) return;
        movePicker.selectedKey = key;
        confirmMovePicker();
      });
      listEl.appendChild(li);
    });
  }

  if (listEl) listEl.scrollTop = scrollTop;

  updateMoveNewFolderPrefix();
  if (btnConfirm) {
    const nameOk = !movePicker.creating || !!getNewSubfolderName();
    btnConfirm.disabled = !movePicker.selectedKey || !nameOk ||
      (!movePicker.creating && movePicker.selectedKey === movePicker.currentKey);
    btnConfirm.textContent = movePicker.creating ? 'Criar e mover' : 'Mover aqui';
  }
}

function getSelectedMoveTarget() {
  if (!movePicker || !movePicker.selectedKey) return null;
  return getMoveTargets().find(t => moveTargetKey(t.folderId, t.subPath) === movePicker.selectedKey) || null;
}

/**
 * Nome válido para uma nova subpasta no Windows (ou '' se inválido)
 */
function getNewSubfolderName() {
  const input = document.getElementById('moveNewFolderInput');
  const name = (input && input.value || '').trim().replace(/[. ]+$/, '');
  if (!name || /[\\/:*?"<>|]/.test(name) || /^\.+$/.test(name)) return '';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return '';
  return name;
}

function updateMoveNewFolderPrefix() {
  const prefix = document.getElementById('moveNewFolderPrefix');
  if (!prefix || !movePicker) return;
  const target = getSelectedMoveTarget();
  prefix.textContent = target ? `${target.label}/` : 'Escolha a pasta acima';
  prefix.title = target ? target.label : '';
}

function setMoveCreating(on) {
  if (!movePicker) return;
  movePicker.creating = on;
  const row = document.getElementById('moveNewFolderRow');
  const input = document.getElementById('moveNewFolderInput');
  const btnNew = document.getElementById('btnMoveNewFolder');
  if (row) row.style.display = on ? 'flex' : 'none';
  if (btnNew) btnNew.textContent = on ? 'Cancelar subpasta' : '+ Nova subpasta';
  if (on) {
    // Sem pasta escolhida, sugere a pasta atual como base
    if (!movePicker.selectedKey) {
      movePicker.selectedKey = movePicker.currentKey || (getMoveTargets()[0] && moveTargetKey(getMoveTargets()[0].folderId, getMoveTargets()[0].subPath)) || null;
    }
    if (input) {
      input.value = '';
      setTimeout(() => input.focus(), 30);
    }
  } else if (movePicker.selectedKey === movePicker.currentKey) {
    movePicker.selectedKey = null;
  }
  renderMovePicker();
}

async function confirmMovePicker() {
  if (!movePicker) return;
  const target = getSelectedMoveTarget();
  if (!target) return;
  let subPath = target.subPath;
  if (movePicker.creating) {
    const name = getNewSubfolderName();
    if (!name) {
      showToast('Escolha um nome de subpasta sem os caracteres \\ / : * ? " < > |', 'warning');
      return;
    }
    subPath = subPath ? `${subPath}/${name}` : name;
  } else if (moveTargetKey(target.folderId, subPath) === movePicker.currentKey) {
    return;
  }
  const { items } = movePicker;
  closeMovePicker();
  const moved = await moveModels(items, target.folderId, subPath);
  if (moved.length > 0 && state.isSelectionMode && moved.some(m => state.selectedModelIds.has(m.id))) {
    setSelectionMode(false);
  }
}

// ---------- Arrastar card até uma pasta da barra lateral ----------

let moveDrag = null; // { items } enquanto um card está sendo arrastado

function startMoveDrag(model) {
  if (!model) return;
  const items = (state.isSelectionMode && state.selectedModelIds.has(model.id))
    ? state.models.filter(m => state.selectedModelIds.has(m.id))
    : [model];
  const models = resolveMoveModels(items);
  moveDrag = { items };
  document.body.classList.add('is-moving-files');
  // Esmaecer a pasta de origem quando todos saem do mesmo lugar
  const dirs = new Set(models.map(m => moveTargetKey(m.folderId, getModelRelativeDir(m))));
  if (dirs.size === 1 && sidebarFoldersList) {
    const [key] = dirs;
    sidebarFoldersList.querySelectorAll('.sidebar-folder-item').forEach(el => {
      el.classList.toggle('is-move-source', moveTargetKey(el.dataset.folderId, el.dataset.subfolderPath) === key);
    });
  }
}

function endMoveDrag() {
  moveDrag = null;
  document.body.classList.remove('is-moving-files');
  document.querySelectorAll('.sidebar-folder-item.is-drop-target, .sidebar-folder-item.is-move-source').forEach(el => {
    el.classList.remove('is-drop-target', 'is-move-source');
  });
}

function setupFolderDropTarget(element, folderId, subPath) {
  element.addEventListener('dragover', (e) => {
    if (!moveDrag) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    element.classList.add('is-drop-target');
  });
  element.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && element.contains(e.relatedTarget)) return;
    element.classList.remove('is-drop-target');
  });
  element.addEventListener('drop', (e) => {
    if (!moveDrag) return;
    e.preventDefault();
    e.stopPropagation();
    const { items } = moveDrag;
    endMoveDrag();
    moveModels(items, folderId, subPath || '').then(moved => {
      if (moved.length > 0 && state.isSelectionMode && moved.some(m => state.selectedModelIds.has(m.id))) {
        setSelectionMode(false);
      }
    });
  });
}

function moveModalItem() {
  if (state.modalItem) openMovePicker([state.modalItem]);
}

function moveSelectedModels() {
  const selected = state.models.filter(m => state.selectedModelIds.has(m.id));
  if (selected.length > 0) openMovePicker(selected);
}


// ---------- Importar por URL (Printables / MakerWorld) ----------
const importUrlState = { options: null, selected: new Set(), loading: false };

function getImportEls() {
  return {
    modal: document.getElementById('importUrlModal'),
    input: document.getElementById('importUrlInput'),
    btnFetch: document.getElementById('btnFetchImportOptions'),
    btnClose: document.getElementById('btnCloseImportUrlModal'),
    btnCancel: document.getElementById('btnCancelImportUrl'),
    btnConfirm: document.getElementById('btnConfirmImportUrl'),
    backdrop: document.getElementById('importUrlModalBackdrop'),
    list: document.getElementById('importFilesList'),
    label: document.getElementById('importFilesLabel'),
    meta: document.getElementById('importUrlMeta'),
    status: document.getElementById('importUrlStatus'),
    dest: document.getElementById('importDestFolder'),
    sub: document.getElementById('importDestSub'),
    token: document.getElementById('makerworldTokenInput'),
  };
}

function setImportStatus(msg, type) {
  const { status } = getImportEls();
  if (!status) return;
  status.textContent = msg || '';
  status.className = 'import-url-status ' + (type || '');
}

function openImportUrlModal() {
  const el = getImportEls();
  if (!el.modal) return;
  importUrlState.options = null;
  importUrlState.selected = new Set();
  if (el.input) el.input.value = '';
  if (el.list) { el.list.innerHTML = ''; el.list.style.display = 'none'; }
  if (el.label) el.label.style.display = 'none';
  if (el.meta) { el.meta.style.display = 'none'; el.meta.textContent = ''; }
  if (el.sub) el.sub.value = '';
  if (el.btnConfirm) el.btnConfirm.disabled = true;
  const btnCustomize = document.getElementById('btnCustomizeScad');
  if (btnCustomize) btnCustomize.style.display = 'none';
  const scadHint = document.getElementById('scadEntryHint');
  if (scadHint) scadHint.textContent = 'Modelos criados no Parametric Model Maker podem ser ajustados aqui com visualização 3D e salvos diretamente como 3MF/STL. Também é possível abrir um arquivo .scad do computador.';
  const scadStatus = document.getElementById('scadEntryStatus');
  if (scadStatus) { scadStatus.textContent = ''; scadStatus.className = 'import-url-status'; }
  setImportStatus('', '');
  // populate folders
  if (el.dest) {
    el.dest.innerHTML = '';
    const folders = state.folders || [];
    if (!folders.length) {
      const opt = document.createElement('option');
      opt.value = ''; opt.textContent = 'Nenhuma pasta conectada  conecte uma pasta primeiro';
      el.dest.appendChild(opt);
    } else {
      for (const f of folders) {
        const diskPath = getFolderDiskPath(f);
        const opt = document.createElement('option');
        opt.value = f.id;
        opt.title = diskPath || 'Caminho não encontrado';
        opt.textContent = f.name + (diskPath ? '' : ' (caminho não encontrado)');
        if (state.activeFolderId && f.id === state.activeFolderId) opt.selected = true;
        el.dest.appendChild(opt);
      }
    }
  }
  // load saved token hint
  if (el.token && dbApi.dbGetSettings) {
    dbApi.dbGetSettings().then((settings) => {
      if (settings && settings.makerworld_token_set) el.token.placeholder = 'Token salvo (deixe vazio para manter)';
    }).catch(() => {});
  }
  el.modal.style.display = 'flex';
  el.input?.focus();
}

function closeImportUrlModal() {
  const { modal } = getImportEls();
  if (modal) modal.style.display = 'none';
}

function renderImportOptions() {
  const { list, label, meta, btnConfirm } = getImportEls();
  const opts = importUrlState.options;
  if (!list || !opts) return;
  list.innerHTML = '';
  const files = opts.files || [];
  if (label) label.style.display = files.length ? 'block' : 'none';
  list.style.display = files.length ? 'block' : 'none';
  if (meta) {
    meta.style.display = 'block';
    meta.textContent = (opts.source || 'fonte') + ' · ' + (opts.title || '') + ' · ' + files.length + ' arquivo(s)';
  }
  const btnCustomize = document.getElementById('btnCustomizeScad');
  const scadHint = document.getElementById('scadEntryHint');
  const scadFiles = opts.scadFiles || [];
  if (btnCustomize) btnCustomize.style.display = scadFiles.length ? '' : 'none';
  if (scadHint) {
    const protectedOnly = scadFiles.length > 0 && scadFiles.every(f => f.protected === true);
    scadHint.textContent = protectedOnly
      ? 'Este modelo tem ' + scadFiles.length + ' arquivo(s) .scad do Parametric Model Maker. O marcador "protegido" é o estado normal desses arquivos e não bloqueia o download: o Vault3D baixa com a sua conta Bambu Lab (marque o arquivo para importar ou clique em "Personalizar (.scad)"). Se o download falhar, baixe o .scad na tela "Personalizar" do site do MakerWorld e use "Selecionar .scad baixado e vincular".'
      : scadFiles.length
        ? 'Este modelo expõe ' + scadFiles.length + ' arquivo(s) .scad para personalização com o OpenSCAD instalado. Ajuste os parâmetros, veja a prévia 3D e salve o 3MF/STL direto na biblioteca.'
        : 'Modelos criados no Parametric Model Maker podem ser ajustados aqui com visualização 3D e salvos diretamente como 3MF/STL. Também é possível abrir um arquivo .scad do computador.';
  }
  files.forEach((file, idx) => {
    const row = document.createElement('div');
    row.className = 'import-file-row';
    const checked = importUrlState.selected.has(String(file.id));
    const safeName = escapeHtml(file.name || 'arquivo');
    const safeType = escapeHtml(file.typeName || '');
    const preview = file.previewUrl ? '<img class="import-file-preview" src="' + escapeHtml(file.previewUrl) + '" alt="" loading="lazy">' : '<div class="import-file-preview"></div>';
    row.innerHTML = '<label>' +
      '<input type="checkbox" class="import-file-check" data-idx="' + idx + '" ' + (checked ? 'checked' : '') + '>' +
      preview +
      '<span class="import-file-name" title="' + safeName + '">' + safeName + '</span>' +
      '<span class="import-file-tag">' + safeType + '</span>' +
    '</label>';
    row.querySelector('input').addEventListener('change', (e) => {
      const id = String(files[idx].id);
      if (e.target.checked) importUrlState.selected.add(id);
      else importUrlState.selected.delete(id);
      if (btnConfirm) btnConfirm.disabled = importUrlState.selected.size === 0;
    });
    list.appendChild(row);
  });
  if (btnConfirm) btnConfirm.disabled = importUrlState.selected.size === 0;
}

async function fetchImportOptions() {
  const { input, btnFetch, token } = getImportEls();
  const url = (input?.value || '').trim();
  if (!url) { setImportStatus('Cole uma URL do Printables ou MakerWorld.', 'error'); return; }
  // save token if provided
  const tokenVal = (token?.value || '').trim();
  if (tokenVal && dbApi.dbSetSetting) {
    await dbApi.dbSetSetting('makerworld_token', tokenVal);
    setImportStatus('Token MakerWorld salvo. Buscando arquivos...', '');
  } else {
    setImportStatus('Buscando arquivos...', '');
  }
  if (btnFetch) { btnFetch.disabled = true; btnFetch.textContent = 'Buscando...'; }
  try {
    const opts = await dbApi.importGetOptions(url);
    importUrlState.options = opts;
    importUrlState.selected = new Set((opts.files || []).map(f => String(f.id)));
    renderImportOptions();
    setImportStatus('Selecione os arquivos para importar.', 'ok');
  } catch (err) {
    console.error('Import options error:', err);
    setImportStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btnFetch) { btnFetch.disabled = false; btnFetch.textContent = 'Buscar arquivos'; }
  }
}

/** Salva a URL de origem como link do modelo (localStorage + SQLite), igual à edição de dados. */
async function applyImportedUrlLinks(imported) {
  const list = (imported || []).filter(i => i && i.customLink && isValidModelLink(i.customLink));
  if (!list.length) return;
  for (const info of list) {
    const model = state.models.find(m => m.fullDiskPath && info.path
      && String(m.fullDiskPath).toLowerCase() === String(info.path).toLowerCase())
      || state.models.find(m => isSameFolderName(m.folderName, info.folderName)
        && String(m.path || m.name) === String(info.relPath || info.name));
    if (!model) continue;
    setModelLink(model, info.customLink);
    await dbSync.setCustomLink(model, info.customLink);
    model.customLink = info.customLink;
  }
}

async function confirmImportUrl() {
  const { btnConfirm, dest, sub, input } = getImportEls();
  const opts = importUrlState.options;
  if (!opts) { setImportStatus('Busque os arquivos primeiro.', 'error'); return; }
  const folderId = dest?.value;
  if (!folderId) { setImportStatus('Escolha uma pasta de destino conectada.', 'error'); return; }
  const files = (opts.files || []).filter(f => importUrlState.selected.has(String(f.id)));
  if (!files.length) { setImportStatus('Selecione ao menos um arquivo.', 'error'); return; }
  if (btnConfirm) { btnConfirm.disabled = true; btnConfirm.textContent = 'Importando...'; }
  setImportStatus('Baixando ' + files.length + ' arquivo(s)...', '');
  try {
    const selectedFolder = (state.folders || []).find(f => f.id === folderId);
    const res = await dbApi.importModelFromUrl({
      url: (input?.value || '').trim(),
      folderId,
      diskPath: getFolderDiskPath(selectedFolder),
      subPath: (sub?.value || '').trim(),
      files
    });
    if (res && res.ok) {
      setImportStatus('Importado com sucesso: ' + (res.imported || []).map(f => f.name).join(', '), 'ok');
      showToast((res.imported || []).length + ' arquivo(s) importado(s). Atualizando biblioteca...', 'success');
      await refreshLibrary();
      await applyImportedUrlLinks(res.imported);
      setTimeout(closeImportUrlModal, 800);
    } else {
      const errs = (res && res.errors) || [];
      const okCount = (res && res.imported || []).length;
      const msg = (okCount ? okCount + ' importado(s). ' : '') + (errs.length ? 'Falhas: ' + errs.map(e => e.name + ': ' + e.message).join('; ') : (res && res.message) || 'Falha na importação.');
      setImportStatus(msg, errs.length ? 'error' : 'ok');
      if (okCount) {
        await refreshLibrary();
        await applyImportedUrlLinks(res.imported);
      }
    }
  } catch (err) {
    console.error('Import error:', err);
    setImportStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btnConfirm) { btnConfirm.disabled = false; btnConfirm.textContent = 'Importar selecionados'; }
  }
}

function setScadEntryStatus(msg, type) {
  const node = document.getElementById('scadEntryStatus');
  if (!node) return;
  node.textContent = msg || '';
  node.className = 'import-url-status ' + (type || '');
}

async function startScadFromMakerWorld() {
  const opts = importUrlState.options;
  const scadFiles = (opts && opts.scadFiles) || [];
  if (!opts || opts.source !== 'makerworld' || !scadFiles.length) {
    setScadEntryStatus('Busque primeiro um modelo MakerWorld com arquivo .scad.', 'error');
    return;
  }
  const btn = document.getElementById('btnCustomizeScad');
  if (btn) { btn.disabled = true; btn.textContent = 'Baixando .scad...'; }
  setScadEntryStatus('Baixando o arquivo .scad do MakerWorld...', '');
  try {
    const res = await dbApi.openscadDownloadScad({
      url: (getImportEls().input?.value || '').trim(),
      modelId: opts.modelId,
      designId: opts.designId,
      file: scadFiles[0],
      scadFiles
    });
    if (!res || !res.ok) {
      setScadEntryStatus('Falha: ' + ((res && res.error) || 'erro desconhecido'), 'error');
      return;
    }
    setScadEntryStatus('', '');
    closeImportUrlModal();
    openScadCustomizerSession({ scadPath: res.scadPath, fileName: res.fileName, sourceUrl: res.sourceUrl, closedSource: res.closedSource === true });
  } catch (err) {
    setScadEntryStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Personalizar (.scad)'; }
  }
}

async function startScadFromLocal() {
  const btn = document.getElementById('btnOpenLocalScad');
  if (btn) { btn.disabled = true; btn.textContent = 'Abrindo...'; }
  setScadEntryStatus('', '');
  try {
    const res = await dbApi.openscadImportLocal({});
    if (!res || res.canceled) return;
    if (!res.ok) { setScadEntryStatus('Erro: ' + (res.error || 'falha ao abrir .scad'), 'error'); return; }
    closeImportUrlModal();
    openScadCustomizerSession({ scadPath: res.scadPath, fileName: res.fileName });
  } catch (err) {
    setScadEntryStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Abrir arquivo .scad local'; }
  }
}

/**
 * "Selecionar .scad baixado e vincular": para modelos com o código protegido no MakerWorld.
 * O usuário escolhe o .scad que baixou no site; o app copia para a pasta de destino,
 * vincula a prévia e o link de origem e abre a personalização.
 */
async function linkLocalScadToModel() {
  const btn = document.getElementById('btnLinkLocalScad');
  const { dest, sub, input } = getImportEls();
  const opts = importUrlState.options;
  const folderId = dest?.value;
  if (!opts || !folderId) {
    setScadEntryStatus('Busque o modelo e escolha a pasta de destino antes de vincular o .scad.', 'error');
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Vinculando...'; }
  setScadEntryStatus('Escolha o arquivo .scad baixado do MakerWorld...', '');
  try {
    const selectedFolder = (state.folders || []).find(f => f.id === folderId);
    const scadFile = (opts.scadFiles && opts.scadFiles[0]) || {};
    const res = await dbApi.openscadLinkLocal({
      url: (input?.value || '').trim(),
      name: opts.title || scadFile.name || '',
      folderId,
      diskPath: selectedFolder ? getFolderDiskPath(selectedFolder) : '',
      subPath: (sub?.value || '').trim(),
      previewUrl: String(scadFile.thumbnailUrl || opts.previewUrl || '')
    });
    if (!res || res.canceled) return;
    if (!res.ok) {
      setScadEntryStatus('Falha: ' + ((res && res.error) || 'erro desconhecido'), 'error');
      return;
    }
    setScadEntryStatus('', '');
    closeImportUrlModal();
    showToast('.scad vinculado ao modelo. Atualizando biblioteca...', 'success');
    await refreshLibrary();
    await applyImportedUrlLinks(res.imported);
    const session = res.scadSession || {};
    openScadCustomizerSession({ scadPath: session.scadPath, fileName: session.fileName, sourceUrl: res.sourceUrl, closedSource: session.closedSource === true });
  } catch (err) {
    setScadEntryStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Selecionar .scad baixado e vincular'; }
  }
}

function setupImportUrlFeature() {
  const { btnFetch, btnClose, btnCancel, btnConfirm, backdrop, input } = getImportEls();
  const btnOpen = document.getElementById('btnImportUrl');
  if (btnOpen) btnOpen.addEventListener('click', openImportUrlModal);
  document.getElementById('btnCustomizeScad')?.addEventListener('click', startScadFromMakerWorld);
  document.getElementById('btnOpenLocalScad')?.addEventListener('click', startScadFromLocal);
  document.getElementById('btnLinkLocalScad')?.addEventListener('click', linkLocalScadToModel);
  setupScadCustomizer({
    getFolders: () => state.folders,
    getFolderDiskPath,
    getActiveFolderId: () => state.activeFolderId,
    onSaved: async (imported) => {
      showToast('Modelo personalizado salvo na biblioteca. Atualizando...', 'success');
      await refreshLibrary();
      await applyImportedUrlLinks(imported);
    }
  });
  if (btnFetch) btnFetch.addEventListener('click', fetchImportOptions);
  if (btnClose) btnClose.addEventListener('click', closeImportUrlModal);
  if (btnCancel) btnCancel.addEventListener('click', closeImportUrlModal);
  if (backdrop) backdrop.addEventListener('click', closeImportUrlModal);
  if (btnConfirm) btnConfirm.addEventListener('click', confirmImportUrl);
  if (input) input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); fetchImportOptions(); } });

  const btnOpenFromSettings = document.getElementById('btnOpenImportUrlFromSettings');
  if (btnOpenFromSettings) btnOpenFromSettings.addEventListener('click', openImportUrlModal);
  const btnSaveToken = document.getElementById('btnSaveMakerworldToken');
  if (btnSaveToken) btnSaveToken.addEventListener('click', saveSettingsMakerworldToken);
  const btnTestToken = document.getElementById('btnTestMakerworldToken');
  if (btnTestToken) btnTestToken.addEventListener('click', testSettingsMakerworldToken);
  const btnBambuLoginStart = document.getElementById('btnBambuLoginStart');
  if (btnBambuLoginStart) btnBambuLoginStart.addEventListener('click', bambuLoginStart);
  const btnBambuLoginVerify = document.getElementById('btnBambuLoginVerify');
  if (btnBambuLoginVerify) btnBambuLoginVerify.addEventListener('click', bambuLoginVerify);
  const btnOpenDbFolder = document.getElementById('btnOpenDbFolder');
  if (btnOpenDbFolder) btnOpenDbFolder.addEventListener('click', openDatabaseFolder);
  const btnExportDb = document.getElementById('btnExportDbSnapshot');
  if (btnExportDb) btnExportDb.addEventListener('click', exportDatabaseSnapshot);
}

async function refreshDatabaseSettings() {
  const box = document.getElementById('dbStatusBox');
  const tokenInput = document.getElementById('settingsMakerworldToken');
  const tokenHint = document.getElementById('settingsTokenHint');
  if (!dbApi.dbGetInfo) {
    if (box) box.textContent = 'Banco SQLite indisponível nesta execução.';
    return;
  }
  try {
    const info = await dbApi.dbGetInfo();
    const settings = dbApi.dbGetSettings ? await dbApi.dbGetSettings() : {};
    if (box) {
      if (info && info.ok) {
        const histCount = dbApi.dbListImportHistory ? (await dbApi.dbListImportHistory(200)).length : 0;
        box.innerHTML = '<strong>SQLite ativo</strong> · schema v' + escapeHtml(String(info.schemaVersion ?? '?'))
          + ' · ' + escapeHtml(String(info.modelCount ?? 0)) + ' modelo(s), '
          + escapeHtml(String(info.folderCount ?? 0)) + ' pasta(s), '
          + escapeHtml(String(histCount)) + ' importação(ões)<br>'
          + '<span class="db-path">' + escapeHtml(info.path || '') + '</span>';
      } else {
        box.textContent = 'Banco SQLite não iniciou: ' + ((info && info.reason) || 'erro desconhecido');
      }
    }
    if (tokenHint) {
      tokenHint.className = 'edit-card-hint';
      tokenHint.textContent = settings && settings.makerworld_token_set
        ? 'Token MakerWorld salvo no SQLite. Use "Testar token" para confirmar se a Bambu Lab ainda aceita. Deixe o campo vazio para manter o atual.'
        : 'Nenhum token salvo. Necessário apenas para baixar modelos do MakerWorld.';
    }
    if (tokenInput) tokenInput.value = '';
  } catch (err) {
    if (box) box.textContent = 'Erro ao consultar banco SQLite: ' + (err && err.message ? err.message : String(err));
  }
}

async function saveSettingsMakerworldToken() {
  const input = document.getElementById('settingsMakerworldToken');
  const hint = document.getElementById('settingsTokenHint');
  const value = (input?.value || '').trim();
  if (!value) {
    if (hint) hint.textContent = 'Informe um token para salvar ou deixe vazio para manter o atual.';
    return;
  }
  try {
    await dbApi.dbSetSetting('makerworld_token', value);
    if (input) input.value = '';
    showToast('Token MakerWorld salvo no SQLite.', 'success');
    await refreshDatabaseSettings();
    await testSettingsMakerworldToken(value);
  } catch (err) {
    if (hint) hint.textContent = 'Erro ao salvar token: ' + (err && err.message ? err.message : String(err));
  }
}

async function testSettingsMakerworldToken(candidate) {
  const hint = document.getElementById('settingsTokenHint');
  const value = candidate === undefined ? (document.getElementById('settingsMakerworldToken')?.value || '').trim() : String(candidate || '').trim();
  if (!dbApi.importTestToken) {
    if (hint) hint.textContent = 'Validação de token indisponível nesta execução.';
    return null;
  }
  if (hint) { hint.className = 'edit-card-hint'; hint.textContent = 'Consultando a Bambu Lab...'; }
  try {
    const res = await dbApi.importTestToken(value || undefined);
    if (res && res.ok) {
      if (hint) {
        hint.className = 'edit-card-hint db-token-ok';
        hint.textContent = 'Token válido na conta Bambu Lab' + (res.name ? ' (' + res.name + ')' : '') + ' — downloads do MakerWorld liberados.';
      }
      showToast('Token MakerWorld válido!', 'success');
    } else {
      if (hint) {
        hint.className = 'edit-card-hint db-token-error';
        hint.textContent = (res && res.message) || 'Token recusado pela Bambu Lab.';
      }
      showToast('Token recusado pela Bambu Lab.', 'error');
    }
    return res;
  } catch (err) {
    if (hint) {
      hint.className = 'edit-card-hint db-token-error';
      hint.textContent = 'Erro ao testar token: ' + (err && err.message ? err.message : String(err));
    }
    return null;
  }
}

function setBambuLoginHint(text, kind) {
  const hint = document.getElementById('bambuLoginHint');
  if (!hint) return;
  hint.className = 'edit-card-hint' + (kind ? ' db-token-' + kind : '');
  hint.textContent = text || '';
}

function getBambuLoginPayload() {
  return {
    email: (document.getElementById('bambuLoginEmail')?.value || '').trim(),
    password: document.getElementById('bambuLoginPassword')?.value || '',
    region: document.getElementById('bambuLoginRegion')?.value || 'global'
  };
}

async function bambuLoginStart() {
  const payload = getBambuLoginPayload();
  const codeRow = document.getElementById('bambuLoginCodeRow');
  const btn = document.getElementById('btnBambuLoginStart');
  if (!dbApi.bambuLoginStart) { setBambuLoginHint('Login indisponível nesta execução.', 'error'); return; }
  if (!payload.email) { setBambuLoginHint('Informe o e-mail da conta Bambu Lab.', 'error'); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Enviando...'; }
  setBambuLoginHint('Consultando a Bambu Lab...');
  try {
    const res = await dbApi.bambuLoginStart(payload);
    if (res && res.ok && res.needsCode) {
      if (codeRow) codeRow.style.display = 'flex';
      setBambuLoginHint(res.message || 'Código enviado por e-mail.', 'ok');
      document.getElementById('bambuLoginCode')?.focus();
    } else if (res && res.ok) {
      if (codeRow) codeRow.style.display = 'none';
      if (document.getElementById('bambuLoginPassword')) document.getElementById('bambuLoginPassword').value = '';
      setBambuLoginHint('Token válido salvo no SQLite' + (res.name ? ' (' + res.name + ')' : '') + ' — downloads do MakerWorld liberados.', 'ok');
      showToast('Login Bambu Lab concluído!', 'success');
      await refreshDatabaseSettings();
    } else {
      if (codeRow) codeRow.style.display = 'none';
      setBambuLoginHint((res && res.message) || 'Não foi possível entrar na conta Bambu Lab.', 'error');
    }
  } catch (err) {
    setBambuLoginHint('Erro ao entrar: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Enviar código / Entrar'; }
  }
}

async function bambuLoginVerify() {
  const payload = getBambuLoginPayload();
  const code = (document.getElementById('bambuLoginCode')?.value || '').trim();
  const btn = document.getElementById('btnBambuLoginVerify');
  if (!dbApi.bambuLoginVerify) { setBambuLoginHint('Login indisponível nesta execução.', 'error'); return; }
  if (!code) { setBambuLoginHint('Digite o código de 6 dígitos enviado por e-mail.', 'error'); return; }
  if (btn) { btn.disabled = true; btn.textContent = 'Confirmando...'; }
  setBambuLoginHint('Validando código e token na Bambu Lab...');
  try {
    const res = await dbApi.bambuLoginVerify({ email: payload.email, code, region: payload.region });
    if (res && res.ok) {
      if (document.getElementById('bambuLoginCode')) document.getElementById('bambuLoginCode').value = '';
      if (document.getElementById('bambuLoginPassword')) document.getElementById('bambuLoginPassword').value = '';
      const codeRow = document.getElementById('bambuLoginCodeRow');
      if (codeRow) codeRow.style.display = 'none';
      setBambuLoginHint('Token válido salvo no SQLite' + (res.name ? ' (' + res.name + ')' : '') + ' — downloads do MakerWorld liberados.', 'ok');
      showToast('Login Bambu Lab concluído!', 'success');
      await refreshDatabaseSettings();
    } else {
      setBambuLoginHint((res && res.message) || 'Código recusado pela Bambu Lab.', 'error');
    }
  } catch (err) {
    setBambuLoginHint('Erro ao confirmar código: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Confirmar código'; }
  }
}

async function openDatabaseFolder() {
  try {
    const info = await dbApi.dbGetInfo?.();
    const dir = info?.path ? info.path.replace(/[\\/][^\\/]+$/, '') : null;
    if (!dir || !dbApi.openInExplorer) { showToast('Não foi possível localizar a pasta do banco.', 'error'); return; }
    await dbApi.openInExplorer(dir);
  } catch (err) {
    showToast('Erro ao abrir pasta do banco: ' + (err && err.message ? err.message : String(err)), 'error');
  }
}

async function exportDatabaseSnapshot() {
  try {
    const snap = await dbApi.dbExportSnapshot?.();
    if (!snap) { showToast('Não foi possível exportar o banco.', 'error'); return; }
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vault3d-db-snapshot.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Cópia do banco exportada em JSON.', 'success');
  } catch (err) {
    showToast('Erro ao exportar banco: ' + (err && err.message ? err.message : String(err)), 'error');
  }
}

window.refreshDatabaseSettings = refreshDatabaseSettings;
function setupMoveFeature() {
  document.body.classList.add('can-move');

  if (btnModalMove) btnModalMove.addEventListener('click', moveModalItem);
  if (btnMoveSelection) btnMoveSelection.addEventListener('click', moveSelectedModels);

  const on = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };
  on('moveModalBackdrop', closeMovePicker);
  on('btnCancelMove', closeMovePicker);
  on('btnConfirmMove', confirmMovePicker);
  on('btnMoveNewFolder', () => setMoveCreating(!(movePicker && movePicker.creating)));
  on('moveConflictBackdrop', () => closeMoveConflict(null));
  on('btnMoveConflictCancel', () => closeMoveConflict(null));
  on('btnMoveConflictSkip', () => closeMoveConflict('skip'));
  on('btnMoveConflictKeep', () => closeMoveConflict('rename'));

  const search = document.getElementById('moveSearchInput');
  if (search) {
    search.addEventListener('input', () => {
      if (!movePicker) return;
      movePicker.query = search.value;
      const listEl = document.getElementById('moveTreeList');
      if (listEl) listEl.scrollTop = 0;
      renderMovePicker();
    });
  }
  const newInput = document.getElementById('moveNewFolderInput');
  if (newInput) newInput.addEventListener('input', renderMovePicker);

  // Captura: com o seletor ou a pergunta de conflito abertos, Esc/Enter valem só para eles
  window.addEventListener('keydown', (e) => {
    if (isMoveConflictOpen()) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeMoveConflict(null);
      }
      return;
    }
    if (!isMovePickerOpen()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (movePicker.creating) setMoveCreating(false);
      else closeMovePicker();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!movePicker.selectedKey && movePicker.query) {
        // Busca com um único resultado: Enter escolhe essa pasta
        const found = getFilteredMoveTargets().filter(t => moveTargetKey(t.folderId, t.subPath) !== movePicker.currentKey);
        if (found.length === 1) movePicker.selectedKey = moveTargetKey(found[0].folderId, found[0].subPath);
      }
      confirmMovePicker();
    } else {
      // Teclas de atalho da galeria/visualizador não devem disparar por trás do seletor
      e.stopImmediatePropagation();
    }
  }, true);

  window.addEventListener('dragend', endMoveDrag);
}

/**
 * Configura o comportamento nativo de Arrastar e Soltar (Drag & Drop)
 * permitindo arrastar o arquivo 3D para a janela do fatiador ou Windows Explorer
 */
function setupModelDraggable(element, getModelFn) {
  if (!element) return;
  element.setAttribute('draggable', 'true');

  element.addEventListener('dragstart', (e) => {
    const model = typeof getModelFn === 'function' ? getModelFn() : getModelFn;
    if (!model) return;

    element.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'copyMove';

    // Soltar numa pasta da barra lateral move o arquivo para ela
    startMoveDrag(model);

    e.dataTransfer.setData('text/plain', model.fullDiskPath);
  });

  element.addEventListener('dragend', () => {
    element.classList.remove('is-dragging');
  });
}

/**
 * Copia texto para a área de transferência do Windows.
 */
async function copyTextToClipboard(text) {
  try {
    return await window.electronAPI.copyToClipboard(text);
  } catch (_) {
    return false;
  }
}

const SCAD_BUTTON_ICON = `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 21v-7"></path><path d="M4 10V3"></path>
        <path d="M12 21v-9"></path><path d="M12 8V3"></path>
        <path d="M20 21v-5"></path><path d="M20 12V3"></path>
        <path d="M2 14h4"></path><path d="M10 8h4"></path><path d="M18 16h4"></path>
      </svg>`;

/** Modelo .scad (código do OpenSCAD): o botão abre a personalização de parâmetros, não o fatiador */
function isScadModel(model) {
  return Boolean(model && (model.type === 'scad' || /\.scad$/i.test(model.name || '')));
}

function scadCustomizeButtonHtml() {
  return `
    <div class="slicer-split">
      <button class="btn-open-slicer btn-customize-scad" title="Personalizar parâmetros (.scad) com o OpenSCAD" type="button">
        ${SCAD_BUTTON_ICON}
        <span>Personalizar</span>
      </button>
    </div>`;
}

/**
 * Abre a personalização (parâmetros do Customizer + prévia 3D) de um Modelo .scad da biblioteca.
 */
async function openModelInScadCustomizer(model, buttonEl) {
  if (!model) return;
  const fullPath = model.fullDiskPath || getModelDiskPath(model);
  if (!fullPath) {
    showToast('Não foi possível localizar o arquivo .scad no disco.', 'error');
    return;
  }
  const origHtml = buttonEl ? buttonEl.innerHTML : '';
  if (buttonEl) { buttonEl.disabled = true; buttonEl.innerHTML = '<span>Abrindo...</span>'; }
  try {
    const res = await dbApi.openscadImportLocal({ scadPath: fullPath });
    if (!res || res.canceled) return;
    if (!res.ok) {
      showToast('Não foi possível abrir o .scad: ' + ((res && res.error) || 'erro desconhecido'), 'error');
      return;
    }
    // O 3MF/STL gerado já nasce na pasta conectada deste modelo
    const folder = (state.folders || []).find(f => isSameFolderName(f.name, model.folderName));
    closeViewerModal();
    openScadCustomizerSession({ scadPath: res.scadPath, fileName: res.fileName, folderId: folder ? folder.id : '', sourceUrl: model.customLink || '' });
  } catch (err) {
    showToast('Erro ao abrir o .scad: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    if (buttonEl) {
      buttonEl.disabled = false;
      if (buttonEl.isConnected) buttonEl.innerHTML = origHtml;
    }
  }
}

/**
 * Retorna o texto, a dica e o ícone do botão do Fatiador
 */
function getSlicerButtonConfig(model = null) {
  if (isSvgModel(model)) return getSvgSlicerButtonConfig(model);
  const defaultName = getDefaultSlicerName();
  const fileKey = model ? getSlicerFileKey(model) : '';
  // Último fatiador escolhido para este arquivo: o botão passa a mostrar o nome e o ícone dele
  const last = fileKey ? getSlicerNames(getLastSlicer(fileKey)) : null;
  // Sem histórico, o arquivo abre no padrão escolhido em "Fatiadores"
  const known = last || (fileKey ? getSlicerNames(getSlicerState().defaultId) : null);
  return {
    text: known ? `Abrir no ${known.short}` : 'Abrir no Fatiador',
    // No card o espaço é curto: ícone + nome do fatiador já dizem o que o botão faz
    cardText: known ? known.short : 'Abrir no Fatiador',
    title: last
      ? `Abrir no ${last.full} (último usado neste arquivo; a setinha troca o fatiador)`
      : defaultName
      ? `Abrir no ${defaultName}`
      : 'Abrir arquivo diretamente no seu Fatiador 3D padrão (Bambu Studio, OrcaSlicer, etc.)',
    icon: known ? slicerIconHtml(known.iconUrl, 16) : `
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
        <polyline points="15 3 21 3 21 9"></polyline>
        <line x1="10" y1="14" x2="21" y2="3"></line>
      </svg>
    `
  };
}

/** O botão dos cards só conhece a chave do arquivo, que termina na extensão */
function isSvgModel(model) {
  return Boolean(model && (model.type === 'svg' || /\.svg$/i.test(model.slicerKey || '')));
}

/** Botão de um SVG: só fatiadores que importam SVG; sem nenhum instalado, fica desativado com o motivo */
function getSvgSlicerButtonConfig(model) {
  const fileKey = getSlicerFileKey(model);
  const names = getSlicerNames(pickSvgSlicerId(getLastSlicer(fileKey)));
  if (!names) {
    return {
      disabled: true,
      text: 'Abrir no Fatiador',
      cardText: 'Abrir no Fatiador',
      title: 'Nenhum fatiador instalado abre SVG',
      icon: slicerIconHtml(null, 16)
    };
  }
  return {
    text: `Abrir no ${names.short}`,
    cardText: names.short,
    title: `Abrir no ${names.full}`,
    icon: slicerIconHtml(names.iconUrl, 16)
  };
}

/** Chave estável do arquivo para lembrar o último fatiador usado nele */
function getSlicerFileKey(model) {
  if (!model) return '';
  if (model.slicerKey) return model.slicerKey;
  return `${model.folderName || ''}/${(model.path || model.name || '').replace(/\\/g, '/')}`.toLowerCase();
}

/** Arquivo que está aberto no visualizador */
function getModalSlicerTarget() {
  return state.activeModel;
}

/** Atualiza o nome do fatiador nos botões dos cards e do visualizador */
function refreshSlicerLabels() {
  const apply = (btn, model, compact) => {
    if (!btn || isScadModel(model)) return; // .scad: o botão personaliza, não abre fatiador
    const cfg = getSlicerButtonConfig(model);
    const html = `${cfg.icon}<span>${escapeHtml(compact ? cfg.cardText : cfg.text)}</span>`;
    btn.title = cfg.title;
    btn.disabled = Boolean(cfg.disabled);
    const caret = btn.parentElement && btn.parentElement.querySelector('.btn-slicer-caret');
    if (caret) caret.disabled = Boolean(cfg.disabled);
    // Durante o "Fatiador aberto!" só troca o que volta depois
    if (btn.classList.contains('btn-copied')) btn.dataset.origHtml = html;
    else btn.innerHTML = html;
  };
  document.querySelectorAll('.btn-open-slicer[data-slicer-key]').forEach((btn) => {
    apply(btn, { slicerKey: btn.dataset.slicerKey }, true);
  });
  const modalBtn = document.getElementById('btnModalOpenSlicer');
  if (modalBtn) apply(modalBtn, getModalSlicerTarget());
}

/**
 * Liga a setinha ▾ ao menu de fatiadores (abre o arquivo no fatiador escolhido)
 */
function wireSlicerCaret(caretEl, getModel, mainBtn) {
  if (!caretEl) return;
  caretEl.addEventListener('mousedown', (e) => e.stopPropagation());
  caretEl.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    openSlicerMenu(caretEl, {
      svgOnly: isSvgModel(getModel()),
      onPick: (slicerId) => {
        const m = getModel();
        if (m) openModelInSlicer(m, mainBtn, slicerId);
      }
    });
  });
}

/**
 * Abre o arquivo 3D no Fatiador; se não der, copia o caminho do arquivo.
 * slicerId (opcional) vem do menu da setinha; sem ele vale o padrão configurado em "Fatiadores".
 */
async function openModelInSlicer(model, buttonEl, slicerId) {
  if (!model) return;
  if (!getAuthenticatedUser()) {
    showToast('Acesso restrito: faça login com Magic Link para copiar o caminho do modelo.', 'warning');
    return;
  }

  try {
    const fullPath = model.fullDiskPath;
    const modelDisplayName = model.name || model.path || 'modelo 3D';
    const fileKey = getSlicerFileKey(model);
    // Clique normal: reabre no último fatiador usado neste arquivo (escolhido pela setinha ou não)
    const chosenSlicerId = slicerId || getLastSlicer(fileKey) || undefined;

    if (fullPath) {
      // Também copia para a área de transferência silenciosamente como conveniência
      copyTextToClipboard(fullPath).catch(() => {});

      const res = await window.electronAPI.openInSlicer(fullPath, chosenSlicerId);
      if (res && res.reason === 'no-svg-slicer') {
        showToast('Nenhum fatiador instalado abre SVG. Instale o Bambu Studio, o OrcaSlicer ou o PrusaSlicer.', 'warning');
        return;
      }
      if (res && res.success) {
        if (res.slicerId) setLastSlicer(fileKey, res.slicerId);
        if (buttonEl) {
          if (!buttonEl.dataset.origHtml) {
            buttonEl.dataset.origHtml = buttonEl.innerHTML;
          }
          buttonEl.classList.add('btn-copied');
          buttonEl.innerHTML = `
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
            <span>Fatiador aberto!</span>
          `;
          setTimeout(() => {
            buttonEl.classList.remove('btn-copied');
            if (buttonEl.dataset.origHtml) {
              buttonEl.innerHTML = buttonEl.dataset.origHtml;
              delete buttonEl.dataset.origHtml;
            }
          }, 2200);
        }
        // O nome do fatiador usado passa a aparecer nos botões deste arquivo
        refreshSlicerLabels();

        showToast(`🚀 Abrindo ${modelDisplayName} no ${res.slicerName || 'seu fatiador'}!`, 'success');
        return;
      } else {
        console.warn('openInSlicer retornou aviso/erro, usando fallback de cópia:', res?.message);
      }
    }

    // Não abriu: o caminho fica copiado para colar no fatiador
    const textToCopy = fullPath || model.name;
    const copied = await copyTextToClipboard(textToCopy);
    if (!copied) {
      throw new Error('Não foi possível acessar a área de transferência.');
    }

    if (buttonEl) {
      if (!buttonEl.dataset.origHtml) {
        buttonEl.dataset.origHtml = buttonEl.innerHTML;
      }
      buttonEl.classList.add('btn-copied');
      buttonEl.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
        <span>Caminho copiado!</span>
      `;
      setTimeout(() => {
        buttonEl.classList.remove('btn-copied');
        if (buttonEl.dataset.origHtml) {
          buttonEl.innerHTML = buttonEl.dataset.origHtml;
          delete buttonEl.dataset.origHtml;
        }
      }, 2200);
    }

    showToast(`📋 Caminho copiado! Pressione Ctrl+V no seu fatiador ou Windows Explorer.`, 'success');

  } catch (err) {
    console.error('Erro ao abrir ou copiar modelo:', err);
    showToast(`Não foi possível abrir o modelo: ${err.message}`, 'error');
  }
}

/**
 * Ativa ou desativa o modo de seleção múltipla na galeria
 */
function setSelectionMode(active) {
  state.isSelectionMode = active;
  document.body.classList.toggle('selection-mode-active', active);

  if (btnToggleSelect) {
    btnToggleSelect.classList.toggle('active', active);
    const span = btnToggleSelect.querySelector('span');
    if (span) span.textContent = active ? 'Concluir' : 'Selecionar';
  }

  if (!active) {
    state.selectedModelIds.clear();
  }

  updateSelectionBarUI();

  // Atualizar visual dos cards
  document.querySelectorAll('.model-card').forEach(card => {
    const isSel = state.selectedModelIds.has(card.dataset.id);
    card.classList.toggle('is-selected', isSel);
    const chk = card.querySelector('.card-select-checkbox');
    if (chk) chk.classList.toggle('checked', isSel);
  });
}

/**
 * Alterna a seleção de um modelo individual
 */
function toggleModelSelection(modelId) {
  if (state.selectedModelIds.has(modelId)) {
    state.selectedModelIds.delete(modelId);
  } else {
    state.selectedModelIds.add(modelId);
  }

  if (!state.isSelectionMode && state.selectedModelIds.size > 0) {
    setSelectionMode(true);
  } else if (state.isSelectionMode && state.selectedModelIds.size === 0) {
    // Desmarcou tudo: sai do modo de seleção e os cards voltam a abrir com um clique
    setSelectionMode(false);
  } else {
    updateSelectionBarUI();
    const card = document.querySelector(`.model-card[data-id="${modelId}"]`);
    if (card) {
      const isSel = state.selectedModelIds.has(modelId);
      card.classList.toggle('is-selected', isSel);
      const chk = card.querySelector('.card-select-checkbox');
      if (chk) chk.classList.toggle('checked', isSel);
    }
  }
}

/**
 * Verifica se todos os modelos visíveis já estão selecionados
 */
function areAllVisibleSelected() {
  if (!state.currentDisplayItems || state.currentDisplayItems.length === 0) return false;
  return state.currentDisplayItems.every(item => state.selectedModelIds.has(item.id));
}

/**
 * Alterna entre selecionar todos os visíveis ou desselecionar todos os visíveis
 */
function toggleSelectAllVisible() {
  if (!state.currentDisplayItems || state.currentDisplayItems.length === 0) return;
  const selectable = state.currentDisplayItems;

  if (areAllVisibleSelected()) {
    // Desselecionar todos os visíveis
    selectable.forEach(item => {
      state.selectedModelIds.delete(item.id);
    });
    showToast('Arquivos visíveis desmarcados.', 'info');
  } else {
    // Selecionar todos os visíveis
    selectable.forEach(item => {
      state.selectedModelIds.add(item.id);
    });
    showToast(`${state.selectedModelIds.size} arquivos selecionados!`, 'info');
  }

  if (state.selectedModelIds.size === 0) {
    setSelectionMode(false);
  } else {
    if (!state.isSelectionMode) {
      state.isSelectionMode = true;
      document.body.classList.add('selection-mode-active');
      if (btnToggleSelect) {
        btnToggleSelect.classList.add('active');
        const span = btnToggleSelect.querySelector('span');
        if (span) span.textContent = 'Concluir';
      }
    }
    updateSelectionBarUI();
    document.querySelectorAll('.model-card').forEach(card => {
      const isSel = state.selectedModelIds.has(card.dataset.id);
      card.classList.toggle('is-selected', isSel);
      const chk = card.querySelector('.card-select-checkbox');
      if (chk) chk.classList.toggle('checked', isSel);
    });
  }
}

/**
 * Seleciona todos os modelos atualmente visíveis na galeria filtrada (compatibilidade)
 */
function selectAllVisible() {
  toggleSelectAllVisible();
}

/**
 * Limpa toda a seleção e oculta a barra flutuante
 */
function clearSelection() {
  state.selectedModelIds.clear();
  setSelectionMode(false);
}

/**
 * Atualiza o badge e visibilidade da barra de ação flutuante
 */
function updateSelectionBarUI() {
  const count = state.selectedModelIds.size;
  if (count > 0) {
    if (selectionActionBar) selectionActionBar.style.display = 'flex';
    if (selectionCountBadge) selectionCountBadge.textContent = count;
    if (selectionCountText) {
      selectionCountText.textContent = count === 1 ? 'arquivo selecionado' : 'arquivos selecionados';
    }
  } else {
    if (selectionActionBar) selectionActionBar.style.display = 'none';
  }

  // Atualiza o botão Selecionar / Desselecionar visíveis dinamicamente
  if (btnSelectAllVisible) {
    const allSelected = areAllVisibleSelected();
    const span = btnSelectAllVisible.querySelector('span');
    if (span) {
      span.textContent = allSelected ? 'Desselecionar visíveis' : 'Selecionar visíveis';
    }
    btnSelectAllVisible.title = allSelected 
      ? 'Desmarcar todos os modelos visíveis na página' 
      : 'Selecionar todos os modelos visíveis na página/busca';
    btnSelectAllVisible.classList.toggle('is-deselect', allSelected);
  }
}

/**
 * Retorna o nome da pasta pai imediata e o caminho da pasta para exibição no card
 */
function getModelParentFolderInfo(model) {
  if (!model) return { name: '', full: '' };

  const folderName = (model.folderName || '').trim().replace(/[\\/]+$/, '');
  let relPath = (model.path || model.name || '').replace(/\\/g, '/').trim();

  if (folderName) {
    const fn = folderName.replace(/\\/g, '/');
    if (relPath.toLowerCase().startsWith(fn.toLowerCase() + '/')) {
      relPath = relPath.substring(fn.length + 1);
    }
  }

  const parts = relPath.split('/').filter(Boolean);
  if (parts.length > 1) {
    const parentName = parts[parts.length - 2];
    const fullSubfolder = parts.slice(0, -1).join('/');
    const fullDisplay = folderName ? `${folderName}/${fullSubfolder}` : fullSubfolder;
    return { name: parentName, full: fullDisplay };
  }

  return { name: folderName || 'Biblioteca', full: folderName || 'Biblioteca' };
}

/** Medidas do Modelo para o card e o modal: o SVG é 2D (largura × altura), STL e 3MF têm também a altura z */
function formatDimensions(dims, sep = '×') {
  const parts = [dims.x, dims.y, dims.z].filter(v => typeof v === 'number').map(v => Math.round(v));
  return `${parts.join(sep)} mm`;
}

/**
 * Cria e configura um elemento de card para um modelo 3D
 */
function createModelCard(model) {
  const card = document.createElement('div');
  card.className = 'model-card';
  card.dataset.id = model.id;

  const slicerBtn = getSlicerButtonConfig(model);
  const slicerKey = getSlicerFileKey(model);

  const formattedSize = formatBytes(model.size);
  const badgeClass = `${model.type} format-${model.type}`;
  const isSliced = model.slicerData && model.slicerData.isSliced;
  const isSelected = state.selectedModelIds.has(model.id);
  const folderInfo = getModelParentFolderInfo(model);

  if (isSelected) {
    card.classList.add('is-selected');
  }

  const dotIdx = model.name.lastIndexOf('.');
  const ext = dotIdx !== -1 ? model.name.substring(dotIdx) : `.${model.type}`;
  const baseName = dotIdx !== -1 ? model.name.substring(0, dotIdx) : model.name;
  const showKeepOnly = model.isDuplicate && state.activeSection === 'duplicates';

  card.innerHTML = `
    <div class="card-thumbnail-wrapper">
      <div class="card-select-checkbox ${isSelected ? 'checked' : ''}" title="Selecionar arquivo">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="20 6 9 17 4 12"></polyline>
        </svg>
      </div>
      <span class="badge-format ${badgeClass}">.${model.type.toUpperCase()}</span>
      ${isSliced ? `<span class="badge-sliced-card">Fatiado</span>` : ''}
      ${model.hasBackup ? `<span class="badge-backup-card" title="Backup local disponível">Backup</span>` : ''}
      ${model.isDuplicate ? `
        <span class="badge-duplicate" title="Arquivo idêntico encontrado em: ${escapeHtml(model.duplicateOrigins)}">
          ⚠️ Duplicado
        </span>
      ` : ''}
      <div class="card-top-actions">
        <button class="btn-favorite ${model.isFavorite ? 'active' : ''}" title="${model.isFavorite ? 'Remover dos favoritos' : 'Favoritar modelo'}" aria-label="Favoritar modelo" type="button">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="${model.isFavorite ? '#fbbf24' : 'none'}" stroke="${model.isFavorite ? '#fbbf24' : 'currentColor'}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
          </svg>
        </button>
        <button class="btn-card-rename" title="Editar nome, foto de capa e link do arquivo" aria-label="Editar nome, foto de capa e link do arquivo" type="button">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
          </svg>
        </button>
        <button class="btn-card-backup ${model.hasBackup ? 'has-backup' : ''}" title="${model.hasBackup ? 'Backup disponível (clique para restaurar/atualizar)' : 'Criar backup local'}" aria-label="${model.hasBackup ? 'Backup disponível' : 'Criar backup local'}" type="button">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 22s8-4 8-10V7l-8-4-8 4v5c0 6 8 10 8 10z"></path>
            <path d="${model.hasBackup ? 'm9 12 2 2 4-4' : 'M12 8v8M8 12h8'}"></path>
          </svg>
        </button>
        <button class="btn-card-trash trash-only" title="Mover para a Lixeira" aria-label="Mover para a Lixeira" type="button">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 6h18"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          </svg>
        </button>
      </div>
      ${model.thumbnailUrl 
        ? `<img class="card-thumbnail" src="${escapeHtml(model.thumbnailUrl)}" alt="${escapeHtml(model.name)}" loading="lazy">` 
        : `
          <div class="thumb-loader">
            <div class="spinner"></div>
            <span>Gerando miniatura...</span>
          </div>
        `
      }
    </div>
    <div class="card-body">
      <div class="card-title-row">
        <div class="card-title" title="${escapeHtml(model.name)}" data-fullname="${escapeHtml(model.name)}">
          <span class="card-title-base">${escapeHtml(baseName)}</span><span class="card-title-ext">${escapeHtml(ext)}</span>
        </div>
      </div>
      ${isSliced ? `
        <div class="card-slicer-info">
          ${model.slicerData.printTimeFormatted ? `<span>⏱️ ${escapeHtml(model.slicerData.printTimeFormatted)}</span>` : ''}
          ${model.slicerData.filamentGrams ? `<span>🧵 ${escapeHtml(model.slicerData.filamentGrams)}g ${escapeHtml(model.slicerData.filamentType || '')}</span>` : ''}
        </div>
      ` : ''}
      <div class="card-meta">
        <span>${formattedSize}</span>
        ${model.metadata?.dimensions ? `
          <span class="card-dimensions">${formatDimensions(model.metadata.dimensions)}</span>
        ` : ''}
      </div>
      ${model.isDuplicate ? `
        <div class="card-duplicate-info ${showKeepOnly ? 'has-keep' : ''}" title="Cópia de: ${escapeHtml(model.duplicateOrigins)}">
          <span class="card-duplicate-icon">⚠️</span>
          <span class="card-duplicate-text">Cópia de: <strong>${escapeHtml(model.duplicateOrigins)}</strong></span>
          ${showKeepOnly ? `<button class="btn-keep-only" type="button" title="Manter este arquivo e mover as outras cópias para a Lixeira">Manter só este</button>` : ''}
        </div>
      ` : ''}
      <div class="card-footer-actions">
        <div class="card-folder-info" title="Pasta: ${escapeHtml(folderInfo.full)}">
          <span class="card-folder-icon">📁</span>
          <span class="card-folder-name">${escapeHtml(folderInfo.name)}</span>
        </div>
        ${isScadModel(model) ? scadCustomizeButtonHtml() : slicerSplitHtml(slicerBtn, '', slicerKey)}
      </div>
    </div>
  `;

  setupModelDraggable(card, () => model);

  // Evento de Abrir no Fatiador / Arrastar
  const btnOpenSlicer = card.querySelector('.btn-open-slicer');
  if (btnOpenSlicer) {
    setupModelDraggable(btnOpenSlicer, () => model);
    btnOpenSlicer.addEventListener('click', (e) => {
      e.stopPropagation();
      if (isScadModel(model)) {
        openModelInScadCustomizer(model, btnOpenSlicer);
        return;
      }
      openModelInSlicer(model, btnOpenSlicer);
    });
    wireSlicerCaret(card.querySelector('.btn-slicer-caret'), () => model, btnOpenSlicer);
  }

  // Evento de Favoritar
  const btnFav = card.querySelector('.btn-favorite');
  if (btnFav) {
    btnFav.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(model);
    });
  }

  // Duplicados: manter este arquivo e mandar as outras cópias para a Lixeira
  const btnKeepOnly = card.querySelector('.btn-keep-only');
  if (btnKeepOnly) {
    btnKeepOnly.addEventListener('click', (e) => {
      e.stopPropagation();
      keepOnlyThisCopy(model);
    });
  }

  // Eventos de Editar Card (Nome + Foto de Capa) e Lixeira
  const titleRow = card.querySelector('.card-title-row');
  const btnRename = card.querySelector('.btn-card-rename');
  const btnBackup = card.querySelector('.btn-card-backup');
  const btnTrash = card.querySelector('.btn-card-trash');
  const titleEl = titleRow ? titleRow.querySelector('.card-title') : null;

  if (btnRename) {
    btnRename.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditCardModal(model);
    });
  }

  if (btnBackup) {
    btnBackup.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (model.hasBackup) openBackupActionModal(model);
      else await createBackupForModel(model);
    });
  }
  if (btnTrash) {
    btnTrash.addEventListener('click', (e) => {
      e.stopPropagation();
      trashModels([model]);
    });
  }

  if (titleEl) {
    titleEl.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      openEditCardModal(model);
    });
  }

  card.addEventListener('click', (e) => {
    if (e.target.closest('.card-rename-box') || e.target.closest('.btn-card-rename') || e.target.closest('.btn-card-backup') || e.target.closest('.btn-favorite') || e.target.closest('.btn-open-slicer') || e.target.closest('.btn-keep-only') || e.target.closest('.btn-card-trash')) {
      return;
    }
    if (e.target.closest('.card-select-checkbox') || state.isSelectionMode) {
      toggleModelSelection(model.id);
      return;
    }
    openViewerModal(model);
  });

  return card;
}

/**
 * Altera o limite de cards por página e salva preferência
 */
function setPageSize(newSize) {
  state.pageSize = newSize;
  state.currentPage = 1;
  try {
    localStorage.setItem('antigravity_page_size', String(newSize));
  } catch (e) {}
  updatePageSizeButtonsUI();
  renderGallery();
}

/**
 * Navega para uma página específica
 */
function goToPage(page) {
  state.currentPage = page;
  renderGallery();

  const target = (allSectionHeader && allSectionHeader.style.display !== 'none')
    ? allSectionHeader
    : modelsGrid;
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

/**
 * Atualiza o estado ativo de todos os botões de tamanho de página
 */
function updatePageSizeButtonsUI() {
  document.querySelectorAll('.page-size-btn').forEach(btn => {
    const s = parseInt(btn.dataset.size, 10);
    if (s === state.pageSize) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  });
}

/**
 * Calcula lista de números de páginas com janelamento inteligente (1, 2 ... 7)
 */
function getPaginationPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  const pages = [];
  pages.push(1);

  let start = Math.max(2, current - 1);
  let end = Math.min(total - 1, current + 1);

  if (current <= 3) {
    end = 4;
  }
  if (current >= total - 2) {
    start = total - 3;
  }

  if (start > 2) {
    pages.push('...');
  }

  for (let i = start; i <= end; i++) {
    pages.push(i);
  }

  if (end < total - 1) {
    pages.push('...');
  }

  pages.push(total);
  return pages;
}

/**
 * Atualiza os controles visuais da barra de paginação
 */
function updatePaginationUI(total, totalPages, startIdx, endIdx) {
  updatePageSizeButtonsUI();

  if (topPageSizeWrap) {
    topPageSizeWrap.style.display = total > 0 ? 'flex' : 'none';
  }
  if (sortControlWrap) {
    sortControlWrap.style.display = total > 0 ? 'flex' : 'none';
  }

  if (!paginationBar) return;

  if (total === 0) {
    paginationBar.style.display = 'none';
    return;
  }

  paginationBar.style.display = 'flex';

  if (paginationRange) {
    paginationRange.textContent = total > 0 ? `${startIdx + 1}–${endIdx}` : '0–0';
  }
  if (paginationTotal) {
    paginationTotal.textContent = total;
  }

  if (btnPagePrev) {
    btnPagePrev.disabled = state.currentPage <= 1;
  }
  if (btnPageNext) {
    btnPageNext.disabled = state.currentPage >= totalPages;
  }

  if (paginationNumbers) {
    paginationNumbers.innerHTML = '';
    const pages = getPaginationPageNumbers(state.currentPage, totalPages);
    pages.forEach(p => {
      const btn = document.createElement('button');
      if (p === '...') {
        btn.className = 'page-num-btn ellipsis';
        btn.textContent = '…';
        btn.disabled = true;
      } else {
        btn.className = `page-num-btn ${p === state.currentPage ? 'active' : ''}`;
        btn.textContent = p;
        btn.dataset.page = p;
        btn.title = `Página ${p}`;
        btn.setAttribute('aria-label', `Ir para página ${p}`);
      }
      paginationNumbers.appendChild(btn);
    });
  }
}

/**
 * Renderiza a galeria com paginação (50, 100, 150), filtros por formato
 * e carregamento estritamente sob demanda para cards em tela
 */
function renderGallery() {
  if (state.activeSection === 'settings' || state.activeSection === 'filaments' || state.activeSection === 'calculator') return;
  if (state.activeSection === 'trending') {
    if (trendingState.data) {
      renderTrendingSection(trendingState.data);
    }
    return;
  }

  const filteredUnsorted = state.models
    .filter(item => {
      // 1. Seção da Barra Lateral (Todos, Favoritos, Duplicados)
      if (state.activeSection === 'favorites' && !item.isFavorite) {
        return false;
      }
      if (state.activeSection === 'duplicates' && !item.isDuplicate) {
        return false;
      }
      if (state.activeSection === 'backups' && !item.hasBackup) {
        return false;
      }

      // 1.5 Filtro de Pasta Conectada / Subpasta
      if (state.activeFolderId && !isModelInFolderFilter(item, state.activeFolderId, state.activeSubfolderPath)) {
        return false;
      }

      // 2. Filtro de Formatos (.STL / .3MF)
      if (state.activeFilter !== 'all' && item.type !== state.activeFilter) {
        return false;
      }

      // 3. Busca por Nome
      if (state.searchQuery && !item.name.toLowerCase().includes(state.searchQuery)) {
        return false;
      }

      return true;
    });

  let filtered = sortModels(filteredUnsorted, state.sortOrder);
  if (state.activeSection === 'duplicates') {
    // Cópias idênticas lado a lado, na ordem em que o primeiro arquivo de cada grupo aparece
    const groupOrder = new Map();
    filtered.forEach((item, i) => {
      const key = item.fingerprint || item.id;
      if (!groupOrder.has(key)) groupOrder.set(key, i);
    });
    filtered = filtered
      .map((item, i) => ({ item, i, g: groupOrder.get(item.fingerprint || item.id) }))
      .sort((a, b) => a.g - b.g || a.i - b.i)
      .map(x => x.item);
  }
  state.currentDisplayItems = filtered;

  favoritesGrid.innerHTML = '';
  modelsGrid.innerHTML = '';
  setupCardObserver();

  state.filteredModelsCount = filtered.length;

  if (filtered.length === 0) {
    favoritesSection.style.display = 'none';
    allSectionHeader.style.display = 'none';
    if (topPageSizeWrap) topPageSizeWrap.style.display = 'none';
    // O Ordenar fica: os filtros de formato aparecem junto com ele (ui-shell.js), e escondê-los
    // aqui prenderia o usuário num filtro sem resultado (ex.: 3MF numa pasta só de STL)
    if (paginationBar) paginationBar.style.display = 'none';

    let emptyMessage = 'Nenhum arquivo corresponde aos filtros aplicados.';
    if (state.activeSection === 'backups' && !state.searchQuery && state.activeFilter === 'all' && !state.activeFolderId) {
      emptyMessage = 'Nenhum backup encontrado ainda. Crie um backup no card de um modelo.';
    }
    if (state.activeFolderId) {
      const activeFolder = state.folders.find(f => f.id === state.activeFolderId);
      const folderDisplayName = state.activeSubfolderPath
        ? `${activeFolder ? activeFolder.name + '/' : ''}${state.activeSubfolderPath}`
        : (activeFolder ? activeFolder.name : 'pasta selecionada');
      emptyMessage = `Nenhum modelo encontrado na pasta "${escapeHtml(folderDisplayName)}".`;
    } else if (state.activeSection === 'favorites') {
      emptyMessage = 'Nenhum modelo favoritado ainda. Clique na estrela ⭐ de qualquer modelo para favoritá-lo!';
    } else if (state.activeSection === 'duplicates') {
      emptyMessage = 'Nenhum arquivo duplicado encontrado na sua biblioteca! 🎉';
    }

    modelsGrid.innerHTML = `
      <div style="grid-column: 1/-1; text-align: center; padding: 4rem 1rem; color: var(--text-muted); font-size: 0.95rem;">
        ${emptyMessage}
      </div>
    `;
    return;
  }

  // Se estiver na seção "all" e houver favoritos sem busca ativa, exibir faixa de favoritos no topo
  const favorites = filtered.filter(m => m.isFavorite);
  if (state.activeSection === 'all' && favorites.length > 0 && !state.searchQuery && state.activeFilter === 'all' && !state.activeFolderId) {
    favoritesSection.style.display = 'block';
    favoritesCountBadge.textContent = favorites.length;
    favorites.forEach(model => {
      const card = createModelCard(model);
      favoritesGrid.appendChild(card);
      if (!model.thumbnailUrl) {
        if (cardObserver) cardObserver.observe(card);
        else loadModelOnDemand(model);
      }
    });

    allSectionHeader.style.display = 'flex';
    allCountBadge.textContent = filtered.length;
  } else {
    favoritesSection.style.display = 'none';
    allSectionHeader.style.display = 'none';
  }

  // Paginação da seção principal
  const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  if (state.currentPage > totalPages) {
    state.currentPage = totalPages;
  }
  if (state.currentPage < 1) {
    state.currentPage = 1;
  }

  const startIdx = (state.currentPage - 1) * state.pageSize;
  const endIdx = Math.min(startIdx + state.pageSize, filtered.length);
  const pageModels = filtered.slice(startIdx, endIdx);

  // Mapear IDs dos modelos visíveis na página ativa
  state.currentPageModelIds = new Set(pageModels.map(m => m.id));

  // Renderizar somente os cards da fatia paginada no DOM
  pageModels.forEach(model => {
    const card = createModelCard(model);
    modelsGrid.appendChild(card);
    if (!model.thumbnailUrl) {
      if (cardObserver) cardObserver.observe(card);
      else loadModelOnDemand(model);
    }
  });

  // Atualizar barra de navegação de páginas
  updatePaginationUI(filtered.length, totalPages, startIdx, endIdx);

  // Atualizar barra de seleção e status do botão Selecionar/Desselecionar
  updateSelectionBarUI();
}

// ==========================================
// Carregamento Sob Demanda (On-Demand / Lazy Loading)
// ==========================================
let cardObserver = null;
let activeThumbJobs = 0;
const thumbQueue = [];

/**
 * Cria ou reseta o IntersectionObserver que dispara o carregamento
 * somente quando o card entra ou se aproxima do campo de visão da tela
 */
function setupCardObserver() {
  if (cardObserver) {
    cardObserver.disconnect();
  }

  if (!('IntersectionObserver' in window)) {
    return null;
  }

  cardObserver = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        const card = entry.target;
        cardObserver.unobserve(card);
        const modelId = card.dataset.id;
        let model = null;
        if (state.currentDisplayItems) {
          model = state.currentDisplayItems.find(m => m.id === modelId);
        }
        if (!model) {
          model = state.models.find(m => m.id === modelId);
        }
        if (model && !model.thumbnailUrl && !model.loadingThumbnail) {
          loadModelOnDemand(model);
        }
      }
    });
  }, {
    root: null, // viewport da janela
    rootMargin: '200px 0px', // Inicia carregamento 200px antes de entrar na tela para suavidade
    threshold: 0.01
  });

  return cardObserver;
}

/**
 * Carrega a miniatura e metadados de um modelo estritamente sob demanda,
 * verificando primeiramente se já existem persistidos no cache do IndexedDB.
 */
async function loadModelOnDemand(model) {
  if (model.thumbnailUrl) {
    updateCardThumbnail(model);
    return model;
  }

  if (model.loadingThumbnail) {
    return model;
  }

  // 1. Tentar recuperar instantaneamente do cache do IndexedDB
  const cacheKey = getModelCacheKey(model);
  try {
    const cached = await getCachedThumbnail(cacheKey);
    if (cached && cached.thumbnailUrl) {
      model.thumbnailUrl = cached.thumbnailUrl;
      model.defaultThumbnailUrl = cached.defaultThumbnailUrl || cached.thumbnailUrl;
      model.coverSource = cached.coverSource || 'auto';
      model.customCoverUrl = cached.customCoverUrl || null;
      model.metadata = cached.metadata || null;
      model.slicerData = cached.slicerData || null;
      model.plates = cached.plates || [];
      model.extras = cached.extras || null;
      updateCardThumbnail(model);
      if (needsMakerOnlineCheck(model)) {
        ensureMakerOnlineEnriched(model);
      }
      return model;
    }
  } catch (err) {
    console.warn('Erro ao consultar cache do IndexedDB:', err);
  }

  // 2. Se não estiver em cache, entra na fila de extração assíncrona
  model.loadingThumbnail = true;

  return new Promise((resolve) => {
    thumbQueue.push({ model, resolve });
    drainThumbQueue();
  });
}

/**
 * Verifica se um arquivo 3MF ainda precisa checar/enriquecer dados do MakerOnline
 * (cobre tanto modelos cacheados antes desta versão quanto modelos cujo moFileId ainda não foi resolvido).
 */
function needsMakerOnlineCheck(model) {
  if (!model || model.type !== '3mf') return false;
  if (!model.extras) return true;
  if (model.extras.moFileId && !model.extras.moResolved) return true;
  if (!model.extras.moChecked && !model.extras.designer && !model.extras.source) return true;
  return false;
}

/**
 * Enriquece em segundo plano arquivos 3MF do MakerOnline (incluindo os que já estavam no cache do IndexedDB),
 * salvando o resultado no cache e atualizando card + modal aberto automaticamente.
 */
async function ensureMakerOnlineEnriched(model) {
  if (!model || model.type !== '3mf') return false;
  if (model._moEnrichPromise) return model._moEnrichPromise;

  model._moEnrichPromise = (async () => {
    try {
      let changed = false;
      if (model.extras && model.extras.moFileId && !model.extras.moResolved) {
        if (!model.slicerData) model.slicerData = { isSliced: false };
        changed = await enrichFromMakerOnline(model.extras, model.plates || [], model.slicerData, model.name);
      } else if (!model.extras || (!model.extras.moChecked && !model.extras.designer && !model.extras.source)) {
        if (model.file) {
          const buffer = await model.file.arrayBuffer();
          const res = await extract3MFThumbnail(buffer, model.name);
          if (res) {
            model.slicerData = res.slicerData || model.slicerData;
            model.plates = res.plates || model.plates || [];
            model.extras = res.extras || model.extras || null;
            changed = true;
          }
        }
      }

      if (model.thumbnailUrl && (changed || (model.extras && model.extras.moChecked))) {
        await saveCachedThumbnail(getModelCacheKey(model), {
          thumbnailUrl: model.thumbnailUrl,
          defaultThumbnailUrl: model.defaultThumbnailUrl || model.thumbnailUrl,
          coverSource: model.coverSource || 'auto',
          customCoverUrl: model.customCoverUrl || null,
          metadata: model.metadata,
          slicerData: model.slicerData,
          plates: model.plates,
          extras: model.extras || null
        });
      }

      if (changed) {
        updateCardThumbnail(model);
        if (state.activeModel && state.activeModel.id === model.id) {
          if (model.plates && model.plates.length > 0) {
            if (platesSection) platesSection.style.display = 'flex';
            renderPlatesList(model.plates);
            const same = model.plates.find(p => p.id === state.activePlateId);
            if (same) state.activePlate = same;
          }
          fillModalDetails(model);
          updateModalHeaderExtras();
          updateViewerModeSeg();
          if (state.activePlate) updateViewerPlateLabel(state.activePlate);
        }
      }
      return changed;
    } catch (e) {
      console.warn('Falha ao enriquecer metadados do MakerOnline:', e);
      return false;
    } finally {
      model._moEnrichPromise = null;
    }
  })();

  return model._moEnrichPromise;
}

/**
 * Processador da fila sob demanda com controle de concorrência (máximo 2 simultâneos)
 */
async function drainThumbQueue() {
  const MAX_CONCURRENT_THUMBS = 2;

  while (activeThumbJobs < MAX_CONCURRENT_THUMBS && thumbQueue.length > 0) {
    // Priorizar itens da página visível no momento
    if (state.currentPageModelIds && state.currentPageModelIds.size > 0) {
      thumbQueue.sort((a, b) => {
        const aVis = state.currentPageModelIds.has(a.model.id) ? 1 : 0;
        const bVis = state.currentPageModelIds.has(b.model.id) ? 1 : 0;
        return bVis - aVis;
      });
    }

    const job = thumbQueue.shift();
    if (!job) break;

    if (job.model.thumbnailUrl) {
      job.model.loadingThumbnail = false;
      updateCardThumbnail(job.model);
      job.resolve(job.model);
      continue;
    }

    activeThumbJobs++;

    (async () => {
      try {
        await extractModelThumbnailAndMeta(job.model);
      } catch (err) {
        console.warn(`Erro ao carregar miniatura sob demanda para ${job.model.name}:`, err);
        job.model.thumbnailUrl = generatePlaceholderThumb(job.model.name, job.model.type);
      } finally {
        job.model.loadingThumbnail = false;
        activeThumbJobs--;
        updateCardThumbnail(job.model);
        job.resolve(job.model);
        drainThumbQueue();
      }
    })();
  }
}

/**
 * Extrai o buffer do arquivo e gera a miniatura Three.js/3MF e metadados,
 * persistindo o resultado no cache do IndexedDB para as próximas sessões.
 */
async function extractModelThumbnailAndMeta(model, forceExtractPlates = false) {
  if (model.thumbnailUrl && !forceExtractPlates) return;

  const cacheKey = getModelCacheKey(model);

  // Checagem rápida antes de processar buffer pesado
  try {
    const cached = await getCachedThumbnail(cacheKey);
    if (cached && cached.thumbnailUrl) {
      if (!model.coverSource && cached.coverSource) model.coverSource = cached.coverSource;
      if (!model.customCoverUrl && cached.customCoverUrl) model.customCoverUrl = cached.customCoverUrl;
      if (!model.defaultThumbnailUrl && cached.defaultThumbnailUrl) model.defaultThumbnailUrl = cached.defaultThumbnailUrl;
      if (!forceExtractPlates) {
        model.thumbnailUrl = cached.thumbnailUrl;
        model.defaultThumbnailUrl = cached.defaultThumbnailUrl || cached.thumbnailUrl;
        model.coverSource = cached.coverSource || 'auto';
        model.customCoverUrl = cached.customCoverUrl || null;
        model.metadata = cached.metadata || null;
        model.slicerData = cached.slicerData || null;
        model.plates = cached.plates || [];
        model.extras = cached.extras || null;
        if (needsMakerOnlineCheck(model)) {
          ensureMakerOnlineEnriched(model);
        }
        return;
      }
    }
  } catch (_) {}

  if (!model.file) {
    throw new Error('Arquivo não disponível');
  }

  const buffer = await model.file.arrayBuffer();
  const hasUserChosenCover = model.coverSource && model.coverSource !== 'auto' && model.thumbnailUrl;

  if (model.type === 'stl') {
    const res = await generateSTLThumbnail(buffer);
    model.defaultThumbnailUrl = res.thumbnailUrl || model.defaultThumbnailUrl || model.thumbnailUrl;
    if (!hasUserChosenCover) {
      model.thumbnailUrl = res.thumbnailUrl;
    }
    model.metadata = res.metadata;
  } else if (model.type === 'svg') {
    const res = await generateSVGThumbnail(buffer);
    model.defaultThumbnailUrl = res.thumbnailUrl || model.defaultThumbnailUrl || model.thumbnailUrl;
    if (!hasUserChosenCover) {
      model.thumbnailUrl = res.thumbnailUrl;
    }
    model.metadata = res.metadata;
  } else if (model.type === '3mf') {
    const res = await extract3MFThumbnail(buffer, model.name);
    model.defaultThumbnailUrl = res.thumbnailUrl || model.defaultThumbnailUrl || model.thumbnailUrl;
    if (!hasUserChosenCover) {
      model.thumbnailUrl = res.thumbnailUrl || model.thumbnailUrl;
    }
    model.metadata = res.metadata;
    model.slicerData = res.slicerData;
    model.plates = res.plates || [];
    model.extras = res.extras || null;
  } else if (model.type === 'scad') {
    const res = await generateScadThumbnail(buffer, model.name);
    model.defaultThumbnailUrl = res.thumbnailUrl || model.defaultThumbnailUrl || model.thumbnailUrl;
    if (!hasUserChosenCover) {
      model.thumbnailUrl = res.thumbnailUrl;
    }
    model.metadata = res.metadata;
    model.slicerData = res.slicerData;
    model.plates = res.plates || [];
    model.extras = res.extras || null;
  }

  // Salvar no cache persistente do IndexedDB
  if (model.thumbnailUrl) {
    saveCachedThumbnail(cacheKey, {
      thumbnailUrl: model.thumbnailUrl,
      defaultThumbnailUrl: model.defaultThumbnailUrl || model.thumbnailUrl,
      coverSource: model.coverSource || 'auto',
      customCoverUrl: model.customCoverUrl || null,
      metadata: model.metadata,
      slicerData: model.slicerData,
      plates: model.plates,
      extras: model.extras || null
    });
  }
}

/**
 * Atualiza todas as instâncias do card com a miniatura gerada sem recriar todo o DOM
 */
function updateCardThumbnail(model) {
  const cards = document.querySelectorAll(`.model-card[data-id="${model.id}"]`);
  if (!cards || cards.length === 0) {
    return;
  }

  cards.forEach(card => {
    const wrapper = card.querySelector('.card-thumbnail-wrapper');
    if (!wrapper) return;

    const existingThumb = wrapper.querySelector('.card-thumbnail');
    if (existingThumb) {
      existingThumb.src = model.thumbnailUrl;
    } else {
      const loader = wrapper.querySelector('.thumb-loader');
      if (loader) loader.remove();

      const img = document.createElement('img');
      img.className = 'card-thumbnail';
      img.src = model.thumbnailUrl;
      img.alt = model.name;
      img.loading = 'lazy';
      wrapper.appendChild(img);
    }

    // Atualizar dados de fatiamento se existirem
    if (model.slicerData && model.slicerData.isSliced) {
      if (!wrapper.querySelector('.badge-sliced-card')) {
        const slicedBadge = document.createElement('span');
        slicedBadge.className = 'badge-sliced-card';
        slicedBadge.textContent = 'Fatiado';
        wrapper.appendChild(slicedBadge);
      }
      const cardBody = card.querySelector('.card-body');
      if (cardBody) {
        let slicerDiv = cardBody.querySelector('.card-slicer-info');
        const slicerHtml = `
          ${model.slicerData.printTimeFormatted ? `<span>⏱️ ${escapeHtml(model.slicerData.printTimeFormatted)}</span>` : ''}
          ${model.slicerData.filamentGrams ? `<span>🧵 ${escapeHtml(model.slicerData.filamentGrams)}g ${escapeHtml(model.slicerData.filamentType || '')}</span>` : ''}
        `;
        if (!slicerDiv) {
          slicerDiv = document.createElement('div');
          slicerDiv.className = 'card-slicer-info';
          slicerDiv.innerHTML = slicerHtml;
          const meta = cardBody.querySelector('.card-meta');
          if (meta) {
            cardBody.insertBefore(slicerDiv, meta);
          } else {
            cardBody.appendChild(slicerDiv);
          }
        } else {
          slicerDiv.innerHTML = slicerHtml;
        }
      }
    }

    // Atualizar dimensões se calculadas
    if (model.metadata?.dimensions) {
      const metaDiv = card.querySelector('.card-meta');
      if (metaDiv && !card.querySelector('.card-dimensions')) {
        const span = document.createElement('span');
        span.className = 'card-dimensions';
        span.textContent = formatDimensions(model.metadata.dimensions);
        metaDiv.appendChild(span);
      }
    }
  });
}

function generatePlaceholderThumb(name, type) {
  const canvas = document.createElement('canvas');
  canvas.width = 200;
  canvas.height = 200;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 0, 200, 200);
  ctx.fillStyle = '#64748b';
  ctx.font = 'bold 24px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(type.toUpperCase(), 100, 100);
  ctx.font = '12px sans-serif';
  ctx.fillText('Prévia indisponível', 100, 130);
  return canvas.toDataURL();
}

/**
 * Seletor Foto/3D do visualizador: aparece quando existe foto da mesa ou miniatura
 */
function updateViewerModeSeg() {
  if (!viewerModeSeg) return;
  const hasPlates = !!(state.activeModel && state.activeModel.plates && state.activeModel.plates.length > 0);
  const hasPhoto = hasPlates || !!(state.activeModel && state.activeModel.thumbnailUrl);
  viewerModeSeg.hidden = !hasPhoto;
  if (viewerSegPhotoLabel) {
    viewerSegPhotoLabel.textContent = hasPlates ? 'Foto da mesa' : 'Miniatura';
  }
  const is3d = state.currentViewerMode === '3d';
  if (btnBackToPlate) btnBackToPlate.setAttribute('aria-pressed', String(!is3d));
  if (btnOpen3DView) btnOpen3DView.setAttribute('aria-pressed', String(is3d));
}

/**
 * Faixa das mesas: as setas passam uma "página" de mesas, sem barra de rolagem
 */
function updatePlatesNav() {
  const prev = document.getElementById('btnPlatesPrev');
  const next = document.getElementById('btnPlatesNext');
  if (!platesList || !prev || !next) return;
  const overflow = platesList.scrollWidth - platesList.clientWidth > 2;
  prev.hidden = !overflow;
  next.hidden = !overflow;
  prev.disabled = platesList.scrollLeft <= 2;
  next.disabled = platesList.scrollLeft >= platesList.scrollWidth - platesList.clientWidth - 2;
}

function scrollPlates(direction) {
  if (!platesList) return;
  const card = platesList.querySelector('.plate-square-card');
  const step = card ? card.getBoundingClientRect().width + 6 : 110;
  const visible = Math.max(1, Math.floor(platesList.clientWidth / step));
  platesList.scrollBy({ left: direction * step * visible, behavior: 'smooth' });
}

function revealActivePlate() {
  if (!platesList) return;
  const active = platesList.querySelector('.plate-square-card.active');
  if (!active) return;
  const left = active.offsetLeft - platesList.offsetLeft;
  const right = left + active.offsetWidth;
  if (left < platesList.scrollLeft) platesList.scrollTo({ left, behavior: 'smooth' });
  else if (right > platesList.scrollLeft + platesList.clientWidth) platesList.scrollTo({ left: right - platesList.clientWidth, behavior: 'smooth' });
}

/**
 * Rótulo no canto do visualizador com a mesa ativa (nome e tempo de impressão)
 */
function updateViewerPlateLabel(plate) {
  if (!viewerPlateLabel) return;
  if (!plate) {
    viewerPlateLabel.hidden = true;
    viewerPlateLabel.textContent = '';
    return;
  }
  const name = `Mesa ${plate.id}`;
  const bits = [name];
  if (plate.objectCount) bits.push(`${plate.objectCount} ${plate.objectCount === 1 ? 'peça' : 'peças'}`);
  if (plate.printTimeFormatted) bits.push(plate.printTimeFormatted);
  viewerPlateLabel.innerHTML = `<span>${escapeHtml(bits.join(' · '))}</span>${colorDotsHtml(plate.colors, 6)}`;
  viewerPlateLabel.hidden = !name;
}

/**
 * Posição do item aberto na lista atual da galeria (respeita busca, filtros e ordenação)
 */
function getViewerNavIndex() {
  const items = state.currentDisplayItems || [];
  const current = state.modalItem;
  if (!current) return -1;
  let idx = items.indexOf(current);
  if (idx === -1 && current.id != null) idx = items.findIndex(it => it && it.id === current.id);
  return idx;
}

/**
 * Cabeçalho do visualizador: favorito, selo Fatiado e navegação anterior/próximo
 */
function updateModalHeaderExtras() {
  const item = state.modalItem;
  if (!item) return;

  if (btnModalFavorite) {
    const fav = !!item.isFavorite;
    btnModalFavorite.setAttribute('aria-pressed', String(fav));
    btnModalFavorite.title = fav ? 'Remover dos favoritos' : 'Favoritar';
  }

  if (modalSlicedChip) {
    modalSlicedChip.hidden = !(item.slicerData && item.slicerData.isSliced);
  }

  // Rodapé do visualizador: em um .scad o botão personaliza parâmetros e a setinha de fatiadores some
  const scadFooter = isScadModel(item);
  const modalCaret = document.querySelector('.slicer-split-modal .btn-slicer-caret');
  if (modalCaret) modalCaret.style.display = scadFooter ? 'none' : '';
  if (btnModalOpenSlicer) {
    if (scadFooter) {
      btnModalOpenSlicer.title = 'Personalizar parâmetros (.scad) com o OpenSCAD';
      btnModalOpenSlicer.innerHTML = `${SCAD_BUTTON_ICON}<span>Personalizar</span>`;
    } else {
      refreshSlicerLabels();
    }
  }

  const items = state.currentDisplayItems || [];
  const idx = getViewerNavIndex();
  if (modalNavCounter) {
    modalNavCounter.textContent = idx >= 0 ? `${idx + 1} / ${items.length}` : '';
  }
  if (btnModalPrev) btnModalPrev.disabled = idx <= 0;
  if (btnModalNext) btnModalNext.disabled = idx === -1 || idx >= items.length - 1;
}

/**
 * Abre o modelo anterior (-1) ou o próximo (+1) da galeria sem fechar o visualizador
 */
function navigateViewerModal(delta) {
  const items = state.currentDisplayItems || [];
  const idx = getViewerNavIndex();
  if (idx === -1) return;
  const next = items[idx + delta];
  if (!next) return;
  openViewerModal(next);
}

/**
 * Bloco "Detalhes" do painel lateral. Linhas sem dado ficam ocultas.
 */
function fillModalDetails(model) {
  if (!modalSidebarInfo || !model) return;

  const setRow = (key, value) => {
    const wrap = document.getElementById(`modalInfo${key}Wrap`);
    const val = document.getElementById(`modalInfo${key}`);
    if (!wrap || !val) return;
    const has = value !== null && value !== undefined && value !== '';
    wrap.style.display = has ? '' : 'none';
    if (has) {
      val.textContent = value;
      val.title = value;
    }
  };

  const meta = model.metadata;
  const dims = meta && meta.dimensions;
  setRow('Dimensions', dims && (dims.x || dims.y || dims.z) ? formatDimensions(dims, ' × ') : '');
  setRow('Triangles', meta && meta.triangleCount ? meta.triangleCount.toLocaleString('pt-BR') : '');

  // Tempo e filamento só aparecem aqui quando não há a seção Filamentos
  const slicer = model.slicerData;
  const hasFilamentSection = !!(model.extras && model.extras.filaments && model.extras.filaments.length);
  setRow('PrintTime', !hasFilamentSection && slicer && slicer.printTimeFormatted ? slicer.printTimeFormatted : '');
  setRow('Filament', !hasFilamentSection && slicer && slicer.filamentGrams
    ? `${slicer.filamentGrams} g${slicer.filamentType ? ' ' + slicer.filamentType : ''}` : '');

  // Tamanho e data ficam na linha do caminho, no cabeçalho
  const metaSize = document.getElementById('modalMetaSize');
  const metaDate = document.getElementById('modalMetaDate');
  if (metaSize) metaSize.textContent = model.size ? formatBytes(model.size) : '';
  const mod = model.lastModified || (model.file && model.file.lastModified) || 0;
  if (metaDate) metaDate.textContent = mod ? `modificado ${new Date(mod).toLocaleDateString('pt-BR')}` : '';

  const anyRow = Array.from(modalSidebarInfo.querySelectorAll('.modal-spec')).some(el => el.style.display !== 'none');
  modalSidebarInfo.style.display = anyRow ? 'block' : 'none';
  fillModalExtras(model);
}

/**
 * Pasta resumida (as duas últimas pastas) na linha abaixo do nome; o caminho completo fica no título
 */
function syncModalPathShort() {
  const full = (modalPathFolder && modalPathFolder.textContent) || '';
  const shortEl = document.getElementById('modalPathShort');
  const line = document.getElementById('modalPathLine');
  if (!shortEl) return;
  const parts = full.split(/[\\/]+/).filter(Boolean);
  shortEl.textContent = parts.slice(-2).join(' › ');
  if (line) line.title = full + ((modalPathName && modalPathName.textContent) || '');
}

const SOURCE_SITES = {
  makerworld: { name: 'MakerWorld', short: 'MW', bg: '#00ae42', fg: '#ffffff' },
  makeronline: { name: 'MakerOnline', short: 'MO', bg: '#2563eb', fg: '#ffffff' },
  printables: { name: 'Printables', short: 'P', bg: '#fa6831', fg: '#ffffff' },
  thingiverse: { name: 'Thingiverse', short: 'T', bg: '#248bfb', fg: '#ffffff' },
  cults3d: { name: 'Cults3D', short: 'C', bg: '#822ef5', fg: '#ffffff' },
  myminifactory: { name: 'MyMiniFactory', short: 'M', bg: '#ff5a5f', fg: '#ffffff' },
  thangs: { name: 'Thangs', short: 'Th', bg: '#2b2d42', fg: '#ffffff' },
  web: { name: 'Página do modelo', short: 'www', bg: '#1f2a37', fg: '#eef3f8' }
};

function colorDotsHtml(colors, max = 6) {
  const list = (colors || []).filter(Boolean).slice(0, max);
  if (!list.length) return '';
  return `<span class="color-stack">${list.map(c => `<i style="background:${escapeHtml(c)}"></i>`).join('')}</span>`;
}

function getModelExtras(model) {
  return (model && model.extras) || null;
}

/** Origem efetiva do modelo: o link salvo pelo usuário tem prioridade sobre a detectada no arquivo */
function getEffectiveSource(model) {
  const customUrl = model ? getModelLink(model) : null;
  if (customUrl && isValidModelLink(customUrl)) {
    return { site: siteFromUrl(customUrl) || 'web', url: customUrl, custom: true };
  }
  return (model && model.extras && model.extras.source) || null;
}

/**
 * Painel lateral: Autor e origem, Impressão, Filamentos e Anexos (dados de dentro do 3MF)
 */
function fillModalExtras(model) {
  const extras = getModelExtras(model);
  const source = getEffectiveSource(model);
  const show =(id, visible) => { const el = document.getElementById(id); if (el) el.hidden = !visible; };

  // Autor e origem
  const hasAuthor = !!(source || (extras && (extras.designer || extras.description || extras.license)));
  show('modalAuthorSection', hasAuthor);
  if (!hasAuthor) {
    show('modalSourceRow', false);
    const link = document.getElementById('modalSourceLink');
    if (link) {
      link.removeAttribute('href');
      link.firstChild.textContent = 'Abrir página ';
    }
  }
  if (hasAuthor) {
    const name = (extras && extras.designer) || 'Autor não informado';
    const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
    document.getElementById('modalAuthorAvatar').textContent = initials;
    document.getElementById('modalAuthorName').textContent = name;
    let sub = '';
    if (extras && extras.created) {
      const d = new Date(extras.created);
      sub = isNaN(d) ? extras.created : `criado em ${d.toLocaleDateString('pt-BR')}`;
    }
    if (extras && extras.title && extras.title !== name) sub = sub ? `${extras.title} · ${sub}` : extras.title;
    document.getElementById('modalAuthorSub').textContent = sub;

    // A descrição fica de fora para o painel caber sem rolagem; só a licença aparece
    document.getElementById('modalAuthorDesc').hidden = true;

    const pills = document.getElementById('modalAuthorPills');
    const pillHtml = [];
    if (extras && extras.license) {
      const nc = /\bNC\b|non.?commercial|não.?comercial/i.test(extras.license);
      pillHtml.push(`<span class="modal-pill${nc ? ' warn' : ''}" title="${nc ? 'Uso não comercial' : 'Licença'}">${escapeHtml(extras.license)}</span>`);
    }
    // Miniaturas antigas no cache podem ter o JSON do MakerWorld no lugar do texto
    if (extras && extras.copyright && extras.copyright !== extras.designer && !/^\s*[\[{]/.test(extras.copyright)) {
      pillHtml.push(`<span class="modal-pill" title="Direitos autorais">© ${escapeHtml(extras.copyright)}</span>`);
    }
    pills.innerHTML = pillHtml.join('');
    pills.hidden = pillHtml.length === 0;

    const src = source;
    const site = src ? (SOURCE_SITES[src.site] || SOURCE_SITES.web) : null;
    show('modalSourceRow', !!site);
    if (site) {
      const logo = document.getElementById('modalSourceLogo');
      logo.textContent = site.short;
      logo.style.background = site.bg;
      logo.style.color = site.fg;
      document.getElementById('modalSourceName').textContent = site.name;
      const link = document.getElementById('modalSourceLink');
      link.hidden = !src.url;
      if (src.url) {
        link.href = src.url;
        link.title = src.search ? `Buscar "${extras && extras.title ? extras.title : ''}" no ${site.name}` : src.url;
        link.firstChild.textContent = src.custom ? 'Abrir link do arquivo ' : src.search ? 'Buscar no site ' : 'Abrir página ';
      }
    } else {
      const link = document.getElementById('modalSourceLink');
      if (link) {
        link.removeAttribute('href');
        link.firstChild.textContent = 'Abrir página ';
      }
    }
  }

  // Impressão
  const grid = document.getElementById('modalPrintGrid');
  const specs = extras ? [
    ['Impressora', extras.printer, extras.printerFull],
    ['Bico', extras.nozzle],
    ['Camada', extras.layerHeight],
    ['Preenchimento', extras.infill],
    ['Suporte', extras.support],
    ['Peças', extras.pieces ? String(extras.pieces) : null]
  ].filter(s => s[1]) : [];
  show('modalPrintSection', specs.length > 0);
  if (grid) {
    grid.innerHTML = specs.map(([label, value, full]) =>
      `<div class="modal-spec"><dt>${label}</dt><dd title="${escapeHtml(full || value)}">${escapeHtml(value)}</dd></div>`).join('');
    if (extras && extras.profile) grid.title = `Perfil: ${extras.profile}`;
  }

  // Filamentos
  const filaments = (extras && extras.filaments) || [];
  show('modalFilamentSection', filaments.length > 0);
  const list = document.getElementById('modalFilamentList');
  if (list && filaments.length) {
    const totalGrams = filaments.reduce((sum, f) => sum + (f.grams || 0), 0);
    list.classList.toggle('is-compact', filaments.length > 4);
    // Com carretéis cadastrados, cada filamento mostra se a pessoa tem o material e a cor
    const withStock = hasSpools();
    list.innerHTML = filaments.map(f => {
      const title = f.name || f.type || 'Filamento';
      const sub = f.name && f.type && !f.name.toUpperCase().includes(f.type.toUpperCase()) ? f.type : '';
      return `<div class="modal-fil${withStock ? ' has-stock' : ''}">
        <span class="modal-fil-swatch" style="background:${escapeHtml(f.color || '#5b6878')}" title="${escapeHtml(f.color || '')}"></span>
        <div class="modal-fil-name"><b>${escapeHtml(title)}</b>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</div>
        <span class="modal-fil-grams">${f.grams ? `${f.grams.toLocaleString('pt-BR')} g` : ''}</span>
        ${withStock ? filamentStatusHtml(f) : ''}
      </div>`;
    }).join('') + (totalGrams > 0 && filaments.length > 1
      ? `<div class="modal-fil-bar">${filaments.map(f => `<i style="width:${(100 * (f.grams || 0) / totalGrams).toFixed(1)}%;background:${escapeHtml(f.color || '#5b6878')}"></i>`).join('')}</div>`
      : '') + (withStock ? '' : '<button type="button" class="modal-fil-stock-hint" data-open-filaments>Cadastre seus carretéis em <b>Filamentos</b> para ver se você tem essas cores.</button>');
    const slicer = model && model.slicerData;
    const parts = [];
    if (slicer && slicer.printTimeFormatted) parts.push(slicer.printTimeFormatted);
    if (totalGrams > 0) parts.push(`${Math.round(totalGrams).toLocaleString('pt-BR')} g`);
    else if (slicer && slicer.filamentGrams) parts.push(`${slicer.filamentGrams} g`);
    document.getElementById('modalFilamentTotal').textContent = parts.join(' · ');
  }

  // Selo Multicor no cabeçalho
  const multi = document.getElementById('modalMultiChip');
  if (multi) {
    const colors = Array.from(new Set(filaments.map(f => f.color).filter(Boolean)));
    multi.hidden = colors.length < 2;
    if (colors.length >= 2) multi.innerHTML = `${colorDotsHtml(colors)}Multicor · ${colors.length}`;
  }

  renderModalAttachments(model, extras);
}

/**
 * Anexos do autor: fotos viram miniaturas (abrem no visualizador), PDFs e outros abrem à parte
 */
function renderModalAttachments(model, extras) {
  const section = document.getElementById('modalAttachSection');
  const gridEl = document.getElementById('modalAttachGrid');
  const items = (extras && extras.attachments) || [];
  if (!section || !gridEl) return;
  section.hidden = items.length === 0;
  gridEl.innerHTML = '';
  if (!items.length) return;
  document.getElementById('modalAttachCount').textContent = items.length;

  const maxTiles = 10;
  items.slice(0, maxTiles).forEach((item, i) => {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `modal-attach modal-attach-${item.kind}`;
    const isMoPrivateDoc = Boolean(item.externalPageUrl || /acop-prod-private\.s3/i.test(item.path || '') || /acop-prod-private\.s3/i.test(item.remoteUrl || ''));
    tile.title = `${item.name}${item.size ? ' · ' + formatBytes(item.size) : ''}${isMoPrivateDoc ? ' · Baixar na página do MakerOnline' : ''}`;
    if (i === maxTiles - 1 && items.length > maxTiles) {
      tile.innerHTML = `<span class="modal-attach-more">+${items.length - maxTiles + 1}</span>`;
      tile.title = `${items.length - maxTiles + 1} anexos a mais: ${items.slice(maxTiles - 1).map(x => x.name).join(', ')}`;
      tile.disabled = true;
    } else if (item.kind === 'image') {
      tile.innerHTML = '<span class="modal-attach-loading"></span>';
    } else {
      tile.innerHTML = `<span class="modal-attach-ext">${escapeHtml((item.ext || 'arq').toUpperCase().slice(0, 4))}</span><small>${item.size ? formatBytes(item.size) : ''}</small>`;
    }
    tile.dataset.index = String(i);
    tile.addEventListener('click', () => openModalAttachment(model, item));
    gridEl.appendChild(tile);
  });

  // Carrega as fotos sob demanda (só enquanto este modelo estiver aberto)
  const images = items.slice(0, maxTiles).filter(x => x.kind === 'image');
  if (images.length) {
    loadAttachmentUrls(model, images).then(urls => {
      if (state.modalItem !== model) return;
      gridEl.querySelectorAll('.modal-attach-image').forEach(tile => {
        const item = items[parseInt(tile.dataset.index, 10)];
        const url = item && (item.thumbnailUrl || urls[item.path]);
        if (url) tile.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(item.name)}" loading="lazy">`;
        else tile.innerHTML = `<span class="modal-attach-ext">IMG</span>`;
      });
    });
  }
}

/** Lê os anexos pedidos de dentro do 3MF (ou URLs remotas do MakerOnline) e devolve URLs reaproveitadas pelo modelo */
async function loadAttachmentUrls(model, items) {
  if (!model) return {};
  model._attachmentUrls = model._attachmentUrls || {};
  for (const it of items) {
    if (!it) continue;
    const remote = it.remoteUrl || (/^https?:\/\//i.test(it.path) ? it.path : null);
    if (remote && !model._attachmentUrls[it.path]) {
      model._attachmentUrls[it.path] = remote;
    }
  }
  const missing = items.filter(it => it && !model._attachmentUrls[it.path]);
  if (missing.length) {
    try {
      if (!model.file) return model._attachmentUrls;
      const zip = await JSZip.loadAsync(await model.file.arrayBuffer());
      for (const it of missing) {
        const entry = zip.file(it.path);
        if (!entry) continue;
        const blob = await entry.async('blob');
        const mime = it.kind === 'pdf' ? 'application/pdf'
          : it.kind === 'image' ? `image/${it.ext === 'jpg' ? 'jpeg' : it.ext}` : 'application/octet-stream';
        model._attachmentUrls[it.path] = URL.createObjectURL(new Blob([blob], { type: mime }));
      }
    } catch (err) {
      console.warn('Erro ao ler anexos do 3MF:', err);
    }
  }
  return model._attachmentUrls;
}

async function openModalAttachment(model, item) {
  // Os PDFs do MakerOnline ficam num bucket privado (acop-prod-private) que exige login e captcha na página do modelo
  if (item && (item.externalPageUrl || /acop-prod-private\.s3/i.test(item.path || '') || /acop-prod-private\.s3/i.test(item.remoteUrl || ''))) {
    const effectiveSource = getEffectiveSource(model);
    const pageUrl = item.externalPageUrl || (effectiveSource && effectiveSource.url) || 'https://www.makeronline.com';
    showToast(`O MakerOnline exige login no site para baixar "${item.name}". Abrindo a página do modelo (seção Documentation)!`, 'info');
    openExternalPage(pageUrl);
    return;
  }

  const urls = await loadAttachmentUrls(model, [item]);
  const url = urls[item.path];
  if (!url) {
    showToast(`Não foi possível abrir "${item.name}".`, 'warning');
    return;
  }
  if (item.kind === 'image') {
    // Mostra a foto do autor no visualizador, no lugar da foto da mesa
    setViewerMode('plate');
    modalPlateImg.src = url;
    if (viewerPlateLabel) {
      viewerPlateLabel.textContent = item.name;
      viewerPlateLabel.hidden = false;
    }
    document.querySelectorAll('.plate-square-card.active').forEach(c => c.classList.remove('active'));
    return;
  }
  if (item.kind === 'pdf') {
    openExternalPage(url);
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = item.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * Alterna entre a visualização 2D da Mesa de Impressão e o Visualizador 3D
 */
function setViewerMode(mode) {
  state.currentViewerMode = mode;
  if (modalCanvas && modalCanvas.parentElement) modalCanvas.parentElement.classList.toggle('is-3d', mode === '3d');

  const hasPlates = !!(state.activeModel && state.activeModel.plates && state.activeModel.plates.length > 0);
  const isSvg = mode === 'svg';
  if (modalSvgView) modalSvgView.hidden = !isSvg;
  if (svgControlsBar) svgControlsBar.hidden = !isSvg;
  if (!isSvg) clearSvgView();

  if (isSvg) {
    // SVG é 2D: sem seletor Foto/3D, sem malha e sem controles de câmera
    modalPlateImg.style.display = 'none';
    modalCanvas.style.display = 'none';
    viewerControlsBar.style.display = 'none';
    if (viewerModeSeg) viewerModeSeg.hidden = true;
    if (state.activeModel) loadSvgIntoModal(state.activeModel);
  } else if (mode === 'plate') {
    // Modelo sem mesas: a "foto" é a miniatura do próprio arquivo
    if (!hasPlates && state.activeModel && state.activeModel.thumbnailUrl) {
      modalPlateImg.src = state.activeModel.thumbnailUrl;
    }
    modalPlateImg.style.display = 'block';
    modalCanvas.style.display = 'none';
    viewerControlsBar.style.display = 'none';
    updateViewerModeSeg();
  } else {
    modalPlateImg.style.display = 'none';
    modalCanvas.style.display = 'block';
    viewerControlsBar.style.display = 'flex';
    updateViewerModeSeg();

    initModalThree();
    onModalResize();

    // Carregar a malha 3D da mesa atualmente selecionada
    if (state.activeModel) {
      loadModelIntoModal(state.activeModel, state.activePlateId || 1);
    }
  }
}

/**
 * Renderiza os seletores de mesas de impressão em grade 3 por linha
 */
function renderPlatesList(plates) {
  platesList.innerHTML = '';
  if (!plates || plates.length === 0) {
    if (platesSection) platesSection.style.display = 'none';
    return;
  }

  if (modalSidebar) modalSidebar.style.display = 'flex';
  if (platesSection) platesSection.style.display = 'flex';
  if (platesCount) {
    const label = plates.length === 1 ? 'mesa' : 'mesas';
    const totalSeconds = plates.reduce((sum, p) => sum + (p.printTimeSeconds || 0), 0);
    platesCount.textContent = `${plates.length} ${label}${totalSeconds ? ' · ' + formatDurationShort(totalSeconds) : ''}`;
  }

  plates.forEach(plate => {
    const card = document.createElement('div');
    card.className = `plate-square-card ${plate.id === state.activePlateId ? 'active' : ''}`;
    card.dataset.plateId = plate.id;
    card.title = `${plate.fullName || plate.name}${plate.printTimeFormatted ? ' (' + plate.printTimeFormatted + ')' : ''}`;

    const currentImg = plate.imageUrl || '';

    card.innerHTML = `
      <span class="plate-square-num">${escapeHtml(plate.id)}</span>
      ${currentImg 
        ? `<img class="plate-square-img" src="${escapeHtml(currentImg)}" alt="${escapeHtml(plate.name)}">`
        : `<div class="plate-square-placeholder"><span style="font-size: 1.4rem;">🖨️</span></div>`
      }
      <span class="plate-square-label" title="${escapeHtml(plate.fullName || plate.name)}"><span class="plate-square-text">${escapeHtml(plate.printTimeFormatted || plate.name)}</span>${colorDotsHtml(plate.colors, 4)}</span>
    `;

    card.addEventListener('click', () => {
      selectPlate(plate);
    });

    platesList.appendChild(card);
    requestAnimationFrame(updatePlatesNav);
  });
}

/**
 * Extrai a imagem da mesa sob demanda diretamente do arquivo .3MF se não estiver em cache
 */
async function extractPlateImageOnDemand(model, plateId) {
  try {
    if (!model.file) return null;

    const buffer = await model.file.arrayBuffer();
    const zip = await JSZip.loadAsync(buffer);

    let imgFile = zip.file(`Metadata/plate_${plateId}.png`) ||
                  zip.file(new RegExp(`(^|[\\\/])Metadata[\\\/]plate_${plateId}\\.png$`, 'i'))?.[0];

    if (!imgFile) {
      imgFile = zip.file(`Metadata/top_${plateId}.png`) ||
                zip.file(new RegExp(`(^|[\\\/])Metadata[\\\/]top_${plateId}\\.png$`, 'i'))?.[0];
    }
    if (!imgFile) {
      imgFile = zip.file(`Metadata/pick_${plateId}.png`) ||
                zip.file(new RegExp(`(^|[\\\/])Metadata[\\\/]pick_${plateId}\\.png$`, 'i'))?.[0];
    }
    if (!imgFile) {
      imgFile = zip.file(`Metadata/plate_no_light_${plateId}.png`) ||
                zip.file(new RegExp(`(^|[\\\/])Metadata[\\\/]plate_no_light_${plateId}\\.png$`, 'i'))?.[0];
    }

    if (imgFile) {
      const b64 = await imgFile.async('base64');
      return `data:image/png;base64,${b64}`;
    }
  } catch (err) {
    console.warn(`Erro ao extrair imagem da mesa ${plateId} sob demanda:`, err);
  }
  return null;
}

async function selectPlate(plate) {
  state.activePlateId = plate.id;
  state.activePlate = plate;
  updateViewerPlateLabel(plate);

  // Atualizar estilo ativo nos cards quadrados
  document.querySelectorAll('.plate-square-card').forEach(c => {
    c.classList.toggle('active', parseInt(c.dataset.plateId, 10) === plate.id);
  });
  revealActivePlate();

  // Modelo 3MF com múltiplas mesas (ex: Bambu / OrcaSlicer)
  let imgToUse = plate.imageUrl;

  // Se a mesa ainda não possui imagem, extrair sob demanda do arquivo 3MF
  if (!imgToUse && state.activeModel) {
    imgToUse = await extractPlateImageOnDemand(state.activeModel, plate.id);
    if (imgToUse) {
      plate.imageUrl = imgToUse;
      const cardEl = document.querySelector(`.plate-square-card[data-plate-id="${plate.id}"]`);
      if (cardEl) {
        const placeholder = cardEl.querySelector('.plate-square-placeholder');
        if (placeholder) {
          const newImg = document.createElement('img');
          newImg.className = 'plate-square-img';
          newImg.src = imgToUse;
          newImg.alt = plate.name;
          placeholder.replaceWith(newImg);
        }
      }
    }
  }

  // Fallback seguro para a miniatura geral do modelo
  if (!imgToUse && state.activeModel) {
    imgToUse = state.activeModel.thumbnailUrl || '';
  }

  if (imgToUse) {
    modalPlateImg.src = imgToUse;
  }

  // Se já estiver visualizando em 3D, carrega a malha 3D da nova mesa selecionada
  if (state.currentViewerMode === '3d') {
    loadModelIntoModal(state.activeModel, plate.id);
  } else {
    setViewerMode('plate');
  }
}

/**
 * Formata e exibe o caminho completo do arquivo desde o drive C:\
 */
async function updateModalFilePath(model) {
  if (!model) return;

  if (modalPathFolder) modalPathFolder.textContent = model.fullFolderDirectory;
  if (modalPathName) modalPathName.textContent = model.name;
  if (modalFileName) modalFileName.title = model.fullDiskPath;
}

/**
 * Modal Interativo (Three.js + Visualizador de Mesas)
 */
async function openViewerModal(model) {
  if (!getAuthenticatedUser()) {
    showToast('Acesso restrito: faça login com Magic Link para visualizar modelos 3D.', 'warning');
    return;
  }

  // 1. Vincular modelo ativo no estado
  state.modalItem = model;
  state.activeModel = model;
  state.activePlate = null;
  state.activePlateId = 1;
  state.isMeshLoaded = false;
  refreshSlicerLabels();
  updateViewerPlateLabel(null);
  if (modalPlateImg) modalPlateImg.removeAttribute('src');

  if (state.modalMesh) {
    if (state.modalScene) state.modalScene.remove(state.modalMesh);
    disposeModalMesh(state.modalMesh);
    state.modalMesh = null;
  }

  // 2. Atualizar cabeçalho do modal imediatamente
  if (modalPathName) modalPathName.textContent = model.name || '';
  if (modalPathFolder) modalPathFolder.textContent = '';
  updateModalFilePath(model);

  if (modalDuplicateBadge) {
    if (model.isDuplicate) {
      modalDuplicateBadge.style.display = 'inline-flex';
      modalDuplicateBadge.title = `Arquivo idêntico encontrado em: ${model.duplicateOrigins}`;
      modalDuplicateBadge.textContent = `Duplicado · ${model.duplicatesCount}`;
    } else {
      modalDuplicateBadge.style.display = 'none';
    }
  }

  if (modalBadge) {
    const badgeType = (model.type || '3mf').toUpperCase();
    modalBadge.textContent = badgeType;
    modalBadge.className = `badge-format ${model.type || '3mf'} format-${model.type || '3mf'}`;
  }

  if (modalSidebar) modalSidebar.style.display = 'flex';
  if (platesHeading) platesHeading.textContent = 'Mesas de impressão';
  fillModalDetails(model);
  updateModalHeaderExtras();
  updateModalBackupButton(model);

  // 3. Exibição imediata: se já possui mesas ou se é modelo convencional
  const hasPlates = model.plates && model.plates.length > 0;

  if (model.type === 'svg') {
    if (platesSection) platesSection.style.display = 'none';
  } else if (hasPlates) {
    if (platesSection) platesSection.style.display = 'flex';
    state.activePlateId = model.plates[0].id;
    state.currentViewerMode = 'plate';
    renderPlatesList(model.plates);
    selectPlate(model.plates[0]);
    setViewerMode('plate');
  } else {
    // Modelo comum (sem mesas ou STL)
    if (platesSection) platesSection.style.display = 'none';

    // Se já tiver miniatura oficial de capa, exibe de imediato enquanto prepara 3D
    if (model.thumbnailUrl) {
      setViewerMode('plate');
    } else {
      setViewerMode('3d');
    }
  }

  // Abre o modal na tela de imediato com dados e layout 100% visíveis
  if (viewerModal) {
    viewerModal.style.removeProperty('display');
    viewerModal.classList.add('active');
  }
  // O SVG é encaixado pelo tamanho da área, que só existe com o modal já na tela
  if (model.type === 'svg') setViewerMode('svg');

  // 4. Se o arquivo for 3MF e não tiver mesas ou se faltar foto em alguma mesa, extrair mesas sob demanda em background
  const needsPlateExtraction = model.type === '3mf' && (
    !model.plates || 
    model.plates.length === 0 || 
    model.plates.some(p => !p.imageUrl)
  );

  // 3MF lido antes desta versão ainda não tem autor/impressora/anexos: lê de novo em segundo plano
  // O mesmo vale para quem foi lido sem as cores pintadas (com gramas, a lista já veio completa do fatiamento)
  const needsExtras = model.type === '3mf' && (
    model.extras === undefined ||
    Boolean(model.extras && !model.extras.paintRead && !(model.extras.filaments || []).some(f => f.grams))
  );

  if (!model.thumbnailUrl || needsPlateExtraction || needsExtras) {
    (async () => {
      try {
        await extractModelThumbnailAndMeta(model, needsPlateExtraction || needsExtras);
        updateCardThumbnail(model);

        // Se este mesmo modelo ainda estiver ativo no modal, atualiza os dados na tela
        if (state.activeModel && state.activeModel.id === model.id) {
          if (model.plates && model.plates.length > 0) {
            if (platesSection) platesSection.style.display = 'flex';
            renderPlatesList(model.plates);
            if (!state.activePlate) {
              selectPlate(model.plates[0]);
            } else {
              // A releitura cria novos objetos de mesa: mantém a mesma mesa selecionada
              const same = model.plates.find(p => p.id === state.activePlateId);
              if (same) state.activePlate = same;
            }
          }
          fillModalDetails(model);
          updateModalHeaderExtras();
          updateViewerModeSeg();
          if (state.activePlate) updateViewerPlateLabel(state.activePlate);
        }
      } catch (e) {
        console.warn('Erro ao extrair metadados e mesas do modelo em background:', e);
      }
    })();
  } else if (needsMakerOnlineCheck(model)) {
    ensureMakerOnlineEnriched(model);
  }
}

function initModalThree() {
  if (state.modalRenderer) return;

  const width = modalCanvas.parentElement.clientWidth || 600;
  const height = modalCanvas.parentElement.clientHeight || 500;

  state.modalRenderer = new THREE.WebGLRenderer({
    canvas: modalCanvas,
    antialias: true,
    alpha: true
  });
  state.modalRenderer.setSize(width, height);
  state.modalRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  state.modalRenderer.toneMapping = THREE.ACESFilmicToneMapping;
  state.modalRenderer.toneMappingExposure = 1.2;

  state.modalScene = new THREE.Scene();

  // Grid e Piso de referência
  const gridHelper = new THREE.GridHelper(200, 20, 0x334155, 0x1e293b);
  gridHelper.position.y = 0;
  state.modalScene.add(gridHelper);

  // Iluminação
  const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
  state.modalScene.add(ambientLight);

  const keyLight = new THREE.DirectionalLight(0xffffff, 1.5);
  keyLight.position.set(100, 150, 100);
  state.modalScene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x67e8f9, 0.8);
  fillLight.position.set(-100, 50, -100);
  state.modalScene.add(fillLight);
  state.modalFillLight = fillLight;

  state.modalCamera = new THREE.PerspectiveCamera(45, width / height, 0.1, 2000);

  state.modalControls = new OrbitControls(state.modalCamera, state.modalRenderer.domElement);
  state.modalControls.enableDamping = true;
  state.modalControls.dampingFactor = 0.05;

  // Animação contínua
  function animate() {
    state.modalAnimId = requestAnimationFrame(animate);
    // Com o visualizador fechado não há nada para desenhar
    if (!viewerModal || !viewerModal.classList.contains('active')) return;
    if (state.isAutoRotating && state.modalMesh && state.currentViewerMode === '3d') {
      state.modalMesh.rotation.y += 0.005;
    }
    if (state.currentViewerMode === '3d') {
      state.modalControls.update();
      state.modalRenderer.render(state.modalScene, state.modalCamera);
    }
  }
  animate();

  window.addEventListener('resize', onModalResize);
}

function onModalResize() {
  if (!state.modalRenderer || !viewerModal.classList.contains('active')) return;
  const container = modalCanvas.parentElement;
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w > 0 && h > 0) {
    state.modalCamera.aspect = w / h;
    state.modalCamera.updateProjectionMatrix();
    state.modalRenderer.setSize(w, h);
  }
}

/** Arquivo do Modelo para o visualizador */
async function ensureModelFile(model) {
  if (!model.file) {
    throw new Error('Arquivo não disponível');
  }
  return model.file;
}

/**
 * Visualização 2D do SVG: o desenho com as cores originais sobre uma folha clara,
 * com zoom pela roda do mouse (em torno do cursor) e arraste para mover.
 */
const svgView = { url: null, scale: 1, x: 0, y: 0, ratio: 1, drag: null };

function applySvgViewTransform() {
  if (modalSvgImg) modalSvgImg.style.transform = `translate(${svgView.x}px, ${svgView.y}px) scale(${svgView.scale})`;
}

/** Encaixa o desenho na área do visualizador, com margem, e volta o zoom ao normal */
function resetSvgView() {
  if (!modalSvgView || !modalSvgImg) return;
  const boxW = modalSvgView.clientWidth * 0.8;
  const boxH = modalSvgView.clientHeight * 0.8;
  if (boxW <= 0 || boxH <= 0) return;
  const wide = svgView.ratio > boxW / boxH;
  modalSvgImg.style.width = `${wide ? boxW : boxH * svgView.ratio}px`;
  modalSvgImg.style.height = `${wide ? boxW / svgView.ratio : boxH}px`;
  svgView.scale = 1;
  svgView.x = 0;
  svgView.y = 0;
  applySvgViewTransform();
}

function clearSvgView() {
  if (modalSvgImg) modalSvgImg.removeAttribute('src');
  if (svgView.url) URL.revokeObjectURL(svgView.url);
  svgView.url = null;
}

async function loadSvgIntoModal(model) {
  const loadToken = (state.modalLoadToken = (state.modalLoadToken || 0) + 1);
  clearSvgView();
  viewerLoadingOverlay.style.display = 'flex';
  viewerLoadingText.textContent = `Carregando desenho de ${model.name}...`;
  try {
    const buffer = await (await ensureModelFile(model)).arrayBuffer();
    const size = parseSVGSize(readSVGText(buffer));
    const { img, url } = await loadSVGImage(buffer);
    if (loadToken !== state.modalLoadToken) {
      URL.revokeObjectURL(url);
      return;
    }
    svgView.url = url;
    svgView.ratio = size ? size.x / size.y : (img.naturalWidth || 4) / (img.naturalHeight || 3);
    modalSvgImg.src = url;
    resetSvgView();
  } catch (err) {
    console.warn('Erro ao abrir o SVG no visualizador:', err);
    if (loadToken === state.modalLoadToken) showToast('Não foi possível mostrar este SVG.', 'warning');
  } finally {
    if (loadToken === state.modalLoadToken) viewerLoadingOverlay.style.display = 'none';
  }
}

function setupSvgViewControls() {
  if (!modalSvgView) return;
  modalSvgView.addEventListener('wheel', (e) => {
    if (!svgView.url) return;
    e.preventDefault();
    const rect = modalSvgView.getBoundingClientRect();
    // Ponto do cursor em relação ao centro, onde o desenho está encaixado
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const next = Math.min(20, Math.max(0.2, svgView.scale * Math.exp(-e.deltaY * 0.0015)));
    const k = next / svgView.scale;
    svgView.x = cx - (cx - svgView.x) * k;
    svgView.y = cy - (cy - svgView.y) * k;
    svgView.scale = next;
    applySvgViewTransform();
  }, { passive: false });

  modalSvgView.addEventListener('pointerdown', (e) => {
    if (!svgView.url || e.button !== 0) return;
    svgView.drag = { px: e.clientX, py: e.clientY, x: svgView.x, y: svgView.y };
    modalSvgView.setPointerCapture(e.pointerId);
    modalSvgView.classList.add('is-dragging');
  });
  modalSvgView.addEventListener('pointermove', (e) => {
    if (!svgView.drag) return;
    svgView.x = svgView.drag.x + e.clientX - svgView.drag.px;
    svgView.y = svgView.drag.y + e.clientY - svgView.drag.py;
    applySvgViewTransform();
  });
  const endDrag = () => {
    svgView.drag = null;
    modalSvgView.classList.remove('is-dragging');
  };
  modalSvgView.addEventListener('pointerup', endDrag);
  modalSvgView.addEventListener('pointercancel', endDrag);
  modalSvgView.addEventListener('dblclick', resetSvgView);
  if (btnSvgResetView) btnSvgResetView.addEventListener('click', resetSvgView);
  window.addEventListener('resize', () => {
    if (state.currentViewerMode === 'svg' && svgView.url) resetSvgView();
  });
}

async function loadModelIntoModal(model, plateId = null) {
  const loadToken = (state.modalLoadToken = (state.modalLoadToken || 0) + 1);
  const currentPlate = plateId || state.activePlateId || 1;

  // Limpar malha anterior
  if (state.modalMesh) {
    state.modalScene.remove(state.modalMesh);
    disposeModalMesh(state.modalMesh);
    state.modalMesh = null;
  }

  const plateLabel = (model.plates && model.plates.length > 0) ? ` (Mesa ${currentPlate})` : '';
  viewerLoadingOverlay.style.display = 'flex';
  viewerLoadingText.textContent = `Carregando malha 3D de ${model.name}${plateLabel}...`;

  try {
    const buffer = await (await ensureModelFile(model)).arrayBuffer();
    let geometry = null;
    let dimensions = { x: 0, y: 0, z: 0 };
    let volumeCm3 = 0;
    let triangleCount = 0;

    if (model.type === 'stl') {
      const parsed = parseSTL(buffer);
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
      if (parsed.normals.length === parsed.positions.length) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(parsed.normals, 3));
      } else {
        geometry.computeVertexNormals();
      }
      dimensions = parsed.bounds.size;
      volumeCm3 = parsed.volumeCm3;
      triangleCount = parsed.triangleCount;
    } else if (model.type === '3mf') {
      // Cache de malhas por mesa para alternância instantânea
      if (!model._geometryCache) model._geometryCache = {};

      if (model._geometryCache[currentPlate]) {
        const cached = model._geometryCache[currentPlate];
        geometry = cached.geometry;
        dimensions = cached.dimensions;
        volumeCm3 = cached.volumeCm3;
        triangleCount = cached.triangleCount;
      } else {
        try {
          const parsed3MF = await parse3MFGeometry(buffer, currentPlate);
          geometry = parsed3MF.geometry;
          dimensions = parsed3MF.dimensions;
          volumeCm3 = parsed3MF.volumeCm3;
          triangleCount = parsed3MF.triangleCount;
          model._geometryCache[currentPlate] = parsed3MF;
        } catch (e3d) {
          console.warn('Erro ao extrair malha 3D do 3MF para a mesa:', currentPlate, e3d);
        }
      }
    }

    // Usuário já trocou de modelo/mesa enquanto esta malha carregava
    if (loadToken !== state.modalLoadToken) return;

    if (!geometry) {
      console.warn('Geometria não pôde ser gerada para este modelo');
      return;
    }

    // Centralizar e apoiar no chão da grade (Y = 0)
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    geometry.center();
    geometry.computeBoundingBox();
    const yOffset = (geometry.boundingBox.max.y - geometry.boundingBox.min.y) / 2;

    // Com cores originais, elas vêm no próprio modelo; sem elas, a cor padrão do app
    const hasOwnColors = Boolean(geometry.getAttribute('color'));
    // Luz neutra para não tingir as cores originais
    if (state.modalFillLight) state.modalFillLight.color.set(hasOwnColors ? 0xffffff : 0x67e8f9);
    const material = new THREE.MeshStandardMaterial({
      color: hasOwnColors ? 0xffffff : DEFAULT_MODEL_COLOR,
      vertexColors: hasOwnColors,
      roughness: 0.35,
      metalness: 0.15,
      wireframe: state.isWireframe
    });

    state.modalMesh = new THREE.Mesh(geometry, material);
    state.modalMesh.position.y = yOffset;
    state.modalScene.add(state.modalMesh);

    // Ajustar câmera
    geometry.computeBoundingSphere();
    const radius = geometry.boundingSphere ? geometry.boundingSphere.radius : 25;
    const dist = (radius / Math.sin((45 * Math.PI) / 360)) * 1.5;
    state.modalCamera.near = Math.max(0.1, radius / 100);
    state.modalCamera.far = Math.max(2000, dist * 10);
    state.modalCamera.updateProjectionMatrix();

    state.modalCamera.position.set(dist * 0.8, dist * 0.7, dist * 0.9);
    state.modalControls.target.set(0, yOffset, 0);
    state.modalControls.update();

    state.isMeshLoaded = true;

  } catch (err) {
    console.error('Erro ao carregar modelo no visualizador:', err);
  } finally {
    if (loadToken === state.modalLoadToken) viewerLoadingOverlay.style.display = 'none';
  }
}

function resetModalCamera() {
  if (!state.modalMesh) return;
  const geometry = state.modalMesh.geometry;
  geometry.computeBoundingSphere();
  const radius = geometry.boundingSphere ? geometry.boundingSphere.radius : 25;
  const dist = (radius / Math.sin((45 * Math.PI) / 360)) * 1.5;
  const yOffset = state.modalMesh.position.y;

  state.modalCamera.near = Math.max(0.1, radius / 100);
  state.modalCamera.far = Math.max(2000, dist * 10);
  state.modalCamera.updateProjectionMatrix();

  state.modalCamera.position.set(dist * 0.8, dist * 0.7, dist * 0.9);
  state.modalControls.target.set(0, yOffset, 0);
  state.modalMesh.rotation.set(0, 0, 0);
  state.modalControls.update();
}

/** Libera a geometria, as texturas e os materiais da malha do visualizador */
function disposeModalMesh(mesh) {
  if (!mesh) return;
  if (mesh.geometry) mesh.geometry.dispose();
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const material of materials) {
    if (!material) continue;
    for (const slot of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap']) {
      const texture = material[slot];
      if (texture && typeof texture.dispose === 'function') texture.dispose();
    }
    if (typeof material.dispose === 'function') material.dispose();
  }
}

function closeViewerModal() {
  if (viewerModal) {
    viewerModal.classList.remove('active');
    viewerModal.style.removeProperty('display');
  }
  state.activePlate = null;
  state.activeModel = null;
  state.activePlateId = 1;

  if (state.modalMesh) {
    if (state.modalScene) state.modalScene.remove(state.modalMesh);
    disposeModalMesh(state.modalMesh);
    state.modalMesh = null;
  }

  // Limpar a imagem com segurança sem disparar evento de erro por src vazio
  if (modalPlateImg) {
    modalPlateImg.removeAttribute('src');
    modalPlateImg.style.display = 'none';
  }
  if (modalCanvas) modalCanvas.style.display = 'none';
  if (viewerModeSeg) viewerModeSeg.hidden = true;
  clearSvgView();
  if (modalSvgView) modalSvgView.hidden = true;
  if (svgControlsBar) svgControlsBar.hidden = true;
  updateViewerPlateLabel(null);
  state.modalItem = null;
  state.modalLoadToken = (state.modalLoadToken || 0) + 1;
  if (viewerControlsBar) viewerControlsBar.style.display = 'none';
  if (viewerLoadingOverlay) viewerLoadingOverlay.style.display = 'none';
}

// Utilitários
function formatDurationShort(totalSeconds) {
  const totalMinutes = Math.round(Number(totalSeconds || 0) / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0) return m > 0 ? `${h}h ${m}min` : `${h}h`;
  return `${Math.max(1, m)} min`;
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Como Promise.all(items.map(fn)), mas com no máximo "limit" tarefas ao mesmo tempo */
async function mapLimit(items, limit, fn) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const index = next++;
      results[index] = await fn(list[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, list.length)) }, worker));
  return results;
}

/** Abre uma página fora do app só quando o endereço é http(s); devolve null caso contrário */
function openExternalPage(url) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) return null;
  return window.open(target, '_blank', 'noopener,noreferrer');
}

// ==========================================
// Seção "Em Alta" (Top 30 mais baixados - Ranking unificado 48h/7d/15d/30d - MakerWorld & MakerOnline)
// ==========================================
const TRENDING_STORAGE_KEY = 'vault3d_trending_cache_v5';
const TRENDING_RANGE_STORAGE_KEY = 'vault3d_trending_range';
const TRENDING_SOURCE_STORAGE_KEY = 'vault3d_trending_source';
const TRENDING_LOCAL_TTL = 15 * 60 * 1000; // 15 minutos
const TRENDING_TOP_LIMIT = 30;

const TRENDING_RANGE_META = {
  '48h': {
    key: '48h',
    hours: 48,
    label: 'Últimas 48h',
    pillLabel: 'Top 30 · Últimas 48h',
    subLabel: 'nas últimas 48 horas',
    shortSubLabel: 'nas últimas 48h',
    fallbackRel: 'últimas 48h'
  },
  '7d': {
    key: '7d',
    hours: 7 * 24,
    label: 'Últimos 7 dias',
    pillLabel: 'Top 30 · Últimos 7 dias',
    subLabel: 'nos últimos 7 dias',
    shortSubLabel: 'nos últimos 7 dias',
    fallbackRel: 'últimos 7 dias'
  },
  '15d': {
    key: '15d',
    hours: 15 * 24,
    label: 'Últimos 15 dias',
    pillLabel: 'Top 30 · Últimos 15 dias',
    subLabel: 'nos últimos 15 dias',
    shortSubLabel: 'nos últimos 15 dias',
    fallbackRel: 'últimos 15 dias'
  },
  '30d': {
    key: '30d',
    hours: 30 * 24,
    label: 'Últimos 30 dias',
    pillLabel: 'Top 30 · Últimos 30 dias',
    subLabel: 'nos últimos 30 dias',
    shortSubLabel: 'nos últimos 30 dias',
    fallbackRel: 'últimos 30 dias'
  }
};

const TRENDING_SOURCE_META = {
  all: { key: 'all', label: 'MakerWorld e MakerOnline', sub: 'combinando MakerWorld e MakerOnline' },
  makerworld: { key: 'makerworld', label: 'MakerWorld', sub: 'apenas no MakerWorld' },
  makeronline: { key: 'makeronline', label: 'MakerOnline', sub: 'apenas no MakerOnline' }
};

function getInitialTrendingRange() {
  try {
    const saved = localStorage.getItem(TRENDING_RANGE_STORAGE_KEY);
    if (saved && TRENDING_RANGE_META[saved]) return saved;
  } catch (_) {}
  return '48h';
}

function getInitialTrendingSource() {
  try {
    const saved = localStorage.getItem(TRENDING_SOURCE_STORAGE_KEY);
    if (saved && TRENDING_SOURCE_META[saved]) return saved;
  } catch (_) {}
  return 'all';
}

const trendingState = {
  loading: false,
  range: getInitialTrendingRange(),
  source: getInitialTrendingSource(),
  data: null
};

function getCurrentTrendingRangeMeta() {
  return TRENDING_RANGE_META[trendingState.range] || TRENDING_RANGE_META['48h'];
}

function getCurrentTrendingSourceMeta() {
  return TRENDING_SOURCE_META[trendingState.source] || TRENDING_SOURCE_META.all;
}

function getTrendingPillLabel() {
  const meta = getCurrentTrendingRangeMeta();
  const src = getCurrentTrendingSourceMeta();
  const rangeLabel = meta.label || meta.shortSubLabel || 'Últimas 48h';
  return src.key === 'all'
    ? `Top ${TRENDING_TOP_LIMIT} · ${rangeLabel}`
    : `Top ${TRENDING_TOP_LIMIT} · ${src.label} · ${rangeLabel}`;
}

function getTrendingSubLabel() {
  const meta = getCurrentTrendingRangeMeta();
  const src = getCurrentTrendingSourceMeta();
  return `Os ${TRENDING_TOP_LIMIT} modelos mais baixados ${meta.subLabel} ${src.sub}.`;
}

function updateTrendingRangeUI() {
  const meta = getCurrentTrendingRangeMeta();
  const src = getCurrentTrendingSourceMeta();

  if (trendingRangeGroup) {
    trendingRangeGroup.querySelectorAll('.trending-range-btn').forEach((btn) => {
      const isActive = btn.dataset.range === meta.key;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }
  if (trendingSourceGroup) {
    trendingSourceGroup.querySelectorAll('.trending-range-btn').forEach((btn) => {
      const isActive = btn.dataset.source === src.key;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });
  }

  document.querySelectorAll('[data-trending-vendor]').forEach((el) => {
    const vendor = el.dataset.trendingVendor;
    el.style.display = (src.key === 'all' || src.key === vendor) ? '' : 'none';
  });

  const pillLabel = getTrendingPillLabel();
  document.querySelectorAll('[data-trending-window-pill]').forEach((pill) => {
    pill.textContent = pillLabel;
  });
  const sub = document.getElementById('trendingPlatformSub');
  if (sub) sub.textContent = getTrendingSubLabel();

  if (state.activeSection === 'trending' && shellSubtitle) {
    shellSubtitle.textContent = getTrendingSubLabel();
  }
}

function setTrendingRange(rangeKey) {
  if (!TRENDING_RANGE_META[rangeKey]) return;
  trendingState.range = rangeKey;
  try {
    localStorage.setItem(TRENDING_RANGE_STORAGE_KEY, rangeKey);
  } catch (_) {}
  updateTrendingRangeUI();

  if (trendingState.data) {
    renderTrendingSection(trendingState.data);
  } else {
    loadAndRenderTrending(false);
  }
}

function setTrendingSource(sourceKey) {
  if (!TRENDING_SOURCE_META[sourceKey]) return;
  trendingState.source = sourceKey;
  try {
    localStorage.setItem(TRENDING_SOURCE_STORAGE_KEY, sourceKey);
  } catch (_) {}
  updateTrendingRangeUI();
  if (trendingState.data) {
    renderTrendingSection(trendingState.data);
  }
}

function normalizeTrendingPayload(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pickArr = (obj, k1, k2) => {
    if (!obj || typeof obj !== 'object') return [];
    if (Array.isArray(obj[k1])) return obj[k1];
    if (Array.isArray(obj[k2])) return obj[k2];
    return [];
  };

  const baseMw = pickArr(raw, 'makerWorld', 'makerworld');
  const baseMo = pickArr(raw, 'makerOnline', 'makeronline');
  const rawRanges = (raw.ranges && typeof raw.ranges === 'object') ? raw.ranges : {};

  const ranges = {};
  ['48h', '7d', '15d', '30d'].forEach((rk) => {
    const rObj = rawRanges[rk];
    const mwList = pickArr(rObj, 'makerWorld', 'makerworld');
    const moList = pickArr(rObj, 'makerOnline', 'makeronline');
    ranges[rk] = {
      makerWorld: mwList.length > 0 ? mwList : baseMw,
      makerOnline: moList.length > 0 ? moList : (rk === '48h' ? baseMo : [])
    };
  });

  const activeRange = ranges[trendingState.range] || ranges['48h'];
  const hasAny = ['48h', '7d', '15d', '30d'].some(
    (rk) => ranges[rk].makerWorld.length > 0 || ranges[rk].makerOnline.length > 0
  );

  return {
    success: hasAny,
    ranges,
    makerWorld: activeRange.makerWorld,
    makerOnline: activeRange.makerOnline,
    updatedAt: raw.updatedAt || Date.now()
  };
}

function getListsForCurrentRange(payload) {
  if (!payload) return { makerWorld: [], makerOnline: [] };
  const rk = trendingState.range || '48h';
  const fromRange = payload.ranges && payload.ranges[rk];
  return {
    makerWorld: (fromRange && Array.isArray(fromRange.makerWorld) && fromRange.makerWorld.length > 0)
      ? fromRange.makerWorld
      : (Array.isArray(payload.makerWorld) ? payload.makerWorld : []),
    makerOnline: (fromRange && Array.isArray(fromRange.makerOnline) && fromRange.makerOnline.length > 0)
      ? fromRange.makerOnline
      : (Array.isArray(payload.makerOnline) ? payload.makerOnline : [])
  };
}

function buildUnifiedTop25(mwList, moList) {
  const combined = [];
  const seen = new Set();
  const source = (trendingState && trendingState.source) || 'all';

  const pushUnique = (arr, defaultSite) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item) continue;
      const site = item.site || defaultSite;
      const key = `${site}:${item.id || item.url || item.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push({ ...item, site });
    }
  };

  if (source === 'all' || source === 'makerworld') pushUnique(mwList, 'makerworld');
  if (source === 'all' || source === 'makeronline') pushUnique(moList, 'makeronline');

  combined.sort(
    (a, b) =>
      (Number(b.downloads) || 0) - (Number(a.downloads) || 0) ||
      (Number(b.likes) || 0) - (Number(a.likes) || 0)
  );

  return combined.slice(0, TRENDING_TOP_LIMIT).map((item, idx) => ({
    ...item,
    rank: idx + 1
  }));
}

function loadTrendingFromLocalCache() {
  try {
    const raw = localStorage.getItem(TRENDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = normalizeTrendingPayload(JSON.parse(raw));
    if (!parsed || !parsed.success) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

function saveTrendingToLocalCache(payload) {
  try {
    const norm = normalizeTrendingPayload(payload);
    if (norm && norm.success) {
      localStorage.setItem(TRENDING_STORAGE_KEY, JSON.stringify(norm));
    }
  } catch (_) {}
}

/**
 * Fallback client-side para buscar Top 5 do MakerOnline nas 3 janelas (48h, 7d, 15d)
 * caso o app esteja rodando fora do Electron ou como complemento.
 */
async function fetchMakerOnlineAllRangesClient() {
  try {
    const fetchPageBatch = (pageNumbers) =>
      mapLimit(pageNumbers, 6, (page) =>
        fetch('https://www.makeronline.com/api/search/model', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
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
          .catch(() => [])
      );

    const wave1Pages = Array.from({ length: 35 }, (_, i) => i + 1);
    const wave2Pages = Array.from({ length: 35 }, (_, i) => i + 36);
    const wave1 = await fetchPageBatch(wave1Pages);
    const wave2 = await fetchPageBatch(wave2Pages);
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
      if (pool.length < TRENDING_TOP_LIMIT) {
        pool = [...allRecent];
      }
      pool.sort(
        (a, b) =>
          (Number(b.download_num) || 0) - (Number(a.download_num) || 0) ||
          (Number(b.like_num) || 0) - (Number(a.like_num) || 0)
      );
      return pool.slice(0, TRENDING_TOP_LIMIT).map((m, idx) => {
        const pubMs = parseMoTime(m.publish_time);
        const slug =
          String(m.title || 'model')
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
    console.warn('Erro no fallback MakerOnline:', err);
    return { '48h': [], '7d': [], '15d': [], '30d': [] };
  }
}

/**
 * Pré-aquece os dados da aba Em Alta silenciosamente após iniciar o app
 */
async function prefetchTrendingSilent() {
  updateTrendingRangeUI();
  if (trendingState.loading) return;
  const cached = loadTrendingFromLocalCache();
  if (cached && cached.updatedAt && (Date.now() - cached.updatedAt < TRENDING_LOCAL_TTL) &&
      cached.ranges?.['7d']?.makerOnline?.length >= 15 &&
      cached.ranges?.['48h']?.makerWorld?.length > 0) {
    trendingState.data = cached;
    return;
  }

  try {
    const rawRes = await window.electronAPI.fetchTrendingModels({ force: false, range: trendingState.range });
    const res = normalizeTrendingPayload(rawRes);
    if (res && (!res.ranges?.['7d']?.makerOnline || res.ranges['7d'].makerOnline.length < 15)) {
      const moByRange = await fetchMakerOnlineAllRangesClient().catch(() => null);
      if (moByRange) {
        ['48h', '7d', '15d', '30d'].forEach((rk) => {
          if (moByRange[rk]?.length) res.ranges[rk].makerOnline = moByRange[rk];
        });
      }
    }
    if (res && res.success) {
      trendingState.data = res;
      saveTrendingToLocalCache(res);
      if (state.activeSection === 'trending') {
        renderTrendingSection(res);
      }
    }
  } catch (_) {}
}

/**
 * Carrega e renderiza os modelos Em Alta (MakerWorld + MakerOnline unificados por período/fonte)
 */
async function loadAndRenderTrending(force = false) {
  if (!trendingContainer) return;
  updateTrendingRangeUI();

  const targetGrid = trendingUnifiedGrid || trendingMakerWorldGrid;
  const cached = trendingState.data || loadTrendingFromLocalCache();
  const hasFullMoRanges = cached?.ranges?.['48h']?.makerOnline?.length >= 15 &&
    cached?.ranges?.['7d']?.makerOnline?.length >= 15 &&
    cached?.ranges?.['15d']?.makerOnline?.length >= 15 &&
    cached?.ranges?.['30d']?.makerOnline?.length >= 15;
  const isCacheFresh = cached && cached.updatedAt && (Date.now() - cached.updatedAt < TRENDING_LOCAL_TTL) &&
    cached?.ranges?.['48h']?.makerWorld?.length > 0 &&
    hasFullMoRanges;

  if (!force && isCacheFresh) {
    trendingState.data = cached;
    renderTrendingSection(cached);
    return;
  }

  const currentLists = getListsForCurrentRange(cached);
  const currentMerged = buildUnifiedTop25(currentLists.makerWorld, currentLists.makerOnline);

  // Se já temos cache anterior mas expirado, exibe imediatamente enquanto atualiza
  if (cached && !force && currentMerged.length >= 10) {
    trendingState.data = cached;
    renderTrendingSection(cached);
  } else if (targetGrid) {
    renderTrendingSkeletons(targetGrid, `Buscando os ${TRENDING_TOP_LIMIT} modelos em alta no MakerWorld e MakerOnline...`);
  }

  if (trendingState.loading) return;
  trendingState.loading = true;

  if (btnRefreshTrending) {
    btnRefreshTrending.disabled = true;
    btnRefreshTrending.classList.add('is-refreshing');
    const span = btnRefreshTrending.querySelector('span');
    if (span) span.textContent = 'Atualizando...';
  }

  try {
    const rawRes = await window.electronAPI.fetchTrendingModels({ force, range: trendingState.range });
    let payload = normalizeTrendingPayload(rawRes);

    // Se MakerOnline vier com menos de 15 itens por faixa, completa por aqui
    const missingMoRanges = !payload ||
      (payload.ranges?.['48h']?.makerOnline?.length || 0) < 15 ||
      (payload.ranges?.['7d']?.makerOnline?.length || 0) < 15 ||
      (payload.ranges?.['15d']?.makerOnline?.length || 0) < 15 ||
      (payload.ranges?.['30d']?.makerOnline?.length || 0) < 15;

    if (missingMoRanges) {
      const moByRange = await fetchMakerOnlineAllRangesClient().catch(() => ({ '48h': [], '7d': [], '15d': [], '30d': [] }));
      if (!payload) {
        payload = normalizeTrendingPayload({
          ranges: {
            '48h': { makerWorld: cached?.ranges?.['48h']?.makerWorld || [], makerOnline: moByRange['48h'] || [] },
            '7d': { makerWorld: cached?.ranges?.['7d']?.makerWorld || [], makerOnline: moByRange['7d'] || [] },
            '15d': { makerWorld: cached?.ranges?.['15d']?.makerWorld || [], makerOnline: moByRange['15d'] || [] },
            '30d': { makerWorld: cached?.ranges?.['30d']?.makerWorld || [], makerOnline: moByRange['30d'] || [] }
          },
          updatedAt: Date.now()
        });
      } else {
        ['48h', '7d', '15d', '30d'].forEach((rk) => {
          if (moByRange[rk] && moByRange[rk].length > 0) {
            payload.ranges[rk].makerOnline = moByRange[rk];
          }
        });
        payload.makerOnline = payload.ranges[trendingState.range]?.makerOnline || moByRange['48h'] || [];
        payload.success = true;
      }
    }

    // Preservar cache anterior de uma plataforma caso uma requisição pontual tenha falhado por rede
    if (cached && cached.ranges) {
      ['48h', '7d', '15d', '30d'].forEach((rk) => {
        if ((!payload.ranges[rk].makerWorld || payload.ranges[rk].makerWorld.length === 0) &&
            cached.ranges[rk]?.makerWorld?.length) {
          payload.ranges[rk].makerWorld = cached.ranges[rk].makerWorld;
        }
        if ((!payload.ranges[rk].makerOnline || payload.ranges[rk].makerOnline.length === 0) &&
            cached.ranges[rk]?.makerOnline?.length) {
          payload.ranges[rk].makerOnline = cached.ranges[rk].makerOnline;
        }
      });
    }

    trendingState.data = payload;
    saveTrendingToLocalCache(payload);
    renderTrendingSection(payload);

    if (force) {
      showToast(`Ranking Top ${TRENDING_TOP_LIMIT} Em Alta atualizado com sucesso!`, 'success');
    }
  } catch (err) {
    console.warn('Erro ao buscar modelos Em Alta:', err);
    if (cached && cached.success) {
      renderTrendingSection(cached);
    } else if (targetGrid) {
      renderTrendingEmptyOrError(targetGrid, 'MakerWorld e MakerOnline', 'https://makerworld.com/pt/3d-models');
    }
    if (force) {
      showToast('Não foi possível atualizar alguns rankings agora.', 'warning');
    }
  } finally {
    trendingState.loading = false;
    if (btnRefreshTrending) {
      btnRefreshTrending.disabled = false;
      btnRefreshTrending.classList.remove('is-refreshing');
      const span = btnRefreshTrending.querySelector('span');
      if (span) span.textContent = 'Atualizar Em Alta';
    }
  }
}

function renderTrendingSkeletons(gridEl, message) {
  if (!gridEl) return;
  gridEl.innerHTML = '';
  for (let i = 1; i <= 10; i++) {
    const skel = document.createElement('div');
    skel.className = 'trending-card is-skeleton';
    skel.innerHTML = `
      <div class="trending-card-thumb-wrap">
        <span class="trending-rank-badge rank-${i}">#${i}</span>
        <div class="thumb-loader">
          <div class="spinner"></div>
          <span>${escapeHtml(i === 1 ? message : 'Carregando...')}</span>
        </div>
      </div>
      <div class="trending-card-body">
        <div class="trending-skel-line title"></div>
        <div class="trending-skel-line author"></div>
        <div class="trending-skel-line stats"></div>
      </div>
    `;
    gridEl.appendChild(skel);
  }
}

function renderTrendingEmptyOrError(gridEl, platformName, platformUrl) {
  if (!gridEl) return;
  gridEl.innerHTML = `
    <div class="trending-empty-box">
      <p>Não foi possível carregar o Top ${TRENDING_TOP_LIMIT} de <strong>${escapeHtml(platformName)}</strong> neste momento.</p>
      <div class="trending-empty-actions">
        <button type="button" class="btn-secondary btn-retry-trending">Tentar novamente</button>
        <a href="${escapeHtml(platformUrl)}" target="_blank" rel="noopener noreferrer" class="btn-secondary trending-ext-fallback">Abrir ${escapeHtml(platformName)} ↗</a>
      </div>
    </div>
  `;
  const btnRetry = gridEl.querySelector('.btn-retry-trending');
  if (btnRetry) {
    btnRetry.addEventListener('click', () => loadAndRenderTrending(true));
  }
}

function formatTrendingNumber(n) {
  const num = Number(n) || 0;
  return num.toLocaleString('pt-BR');
}

function formatTrendingRelativeTime(timestampInput) {
  const meta = getCurrentTrendingRangeMeta();
  if (!timestampInput) return meta.fallbackRel;
  const ts = typeof timestampInput === 'number'
    ? timestampInput
    : Date.parse(String(timestampInput));
  if (!ts || Number.isNaN(ts)) return meta.fallbackRel;
  const diffMs = Math.max(0, Date.now() - ts);
  const hours = Math.floor(diffMs / (3600 * 1000));
  if (hours < 1) {
    const mins = Math.max(1, Math.floor(diffMs / 60000));
    return `há ${mins} min`;
  }
  if (hours < 48) {
    return `há ${hours}h`;
  }
  const days = Math.floor(hours / 24);
  return `há ${days}d`;
}

function formatUpdatedClock(timestampMs) {
  if (!timestampMs) return '';
  try {
    const d = new Date(timestampMs);
    return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return '';
  }
}

function createTrendingCard(item) {
  const card = document.createElement('article');
  const isMakerWorld = item.site === 'makerworld';
  const siteClass = isMakerWorld ? 'is-makerworld' : 'is-makeronline';
  const openBtnLabel = isMakerWorld ? 'Abrir no Maker World' : 'Abrir no Maker Online';
  const rank = Number(item.rank) || 1;
  const meta = getCurrentTrendingRangeMeta();
  card.className = `trending-card ${siteClass} rank-card-${rank}`;
  card.tabIndex = 0;
  card.setAttribute('role', 'link');
  card.title = `${openBtnLabel}: "${item.title}"`;

  const relTime = formatTrendingRelativeTime(item.publishedAt);
  const downloadsFmt = formatTrendingNumber(item.downloads);
  const likesFmt = formatTrendingNumber(item.likes);
  const printsFmt = formatTrendingNumber(item.prints);
  const authorInitial = ((item.author || 'M').trim()[0] || 'M').toUpperCase();

  card.innerHTML = `
    <div class="trending-card-thumb-wrap">
      <span class="trending-rank-badge rank-${rank}" title="${rank}º mais baixado ${escapeHtml(meta.shortSubLabel)}">#${rank}</span>
      <span class="trending-time-badge" title="Publicado ${escapeHtml(relTime)}">${escapeHtml(relTime)}</span>
      ${item.cover
        ? `<img class="trending-card-thumb" src="${escapeHtml(item.cover)}" alt="${escapeHtml(item.title)}" loading="lazy" referrerpolicy="no-referrer">`
        : `<div class="thumb-loader"><span>Sem capa</span></div>`
      }
    </div>
    <div class="trending-card-body">
      <h4 class="trending-card-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</h4>
      <div class="trending-card-author">
        ${item.authorAvatar
          ? `<img class="trending-author-avatar" src="${escapeHtml(item.authorAvatar)}" alt="${escapeHtml(item.author)}" loading="lazy" referrerpolicy="no-referrer">`
          : `<span class="trending-author-avatar fallback">${escapeHtml(authorInitial)}</span>`
        }
        <span class="trending-author-name" title="Autor: ${escapeHtml(item.author)}">${escapeHtml(item.author)}</span>
      </div>
      <button type="button" class="trending-open-btn ${siteClass}" title="${escapeHtml(openBtnLabel)}">
        <span>${escapeHtml(openBtnLabel)}</span>
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
          <polyline points="15 3 21 3 21 9"></polyline>
          <line x1="10" y1="14" x2="21" y2="3"></line>
        </svg>
      </button>
      <div class="trending-card-metrics">
        <div class="trending-metric primary" title="${downloadsFmt} downloads ${escapeHtml(meta.shortSubLabel)}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
            <polyline points="7 10 12 15 17 10"></polyline>
            <line x1="12" y1="15" x2="12" y2="3"></line>
          </svg>
          <strong>${downloadsFmt}</strong>
          <span class="trending-metric-unit">downloads</span>
        </div>
        <div class="trending-metrics-secondary">
          <span class="trending-metric-mini" title="${likesFmt} curtidas">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true">
              <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/>
            </svg>
            ${likesFmt}
          </span>
          ${item.prints > 0 ? `
            <span class="trending-metric-mini" title="${printsFmt} impressões / perfis">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 6 2 18 2 18 9"></polyline>
                <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                <rect x="6" y="14" width="12" height="8"></rect>
              </svg>
              ${printsFmt}
            </span>
          ` : ''}
        </div>
      </div>
    </div>
  `;

  // Fallback seguro caso o avatar falhe ao carregar
  const avatarImg = card.querySelector('img.trending-author-avatar');
  if (avatarImg) {
    avatarImg.addEventListener('error', () => {
      const span = document.createElement('span');
      span.className = 'trending-author-avatar fallback';
      span.textContent = authorInitial;
      avatarImg.replaceWith(span);
    });
  }

  const openModelPage = (e) => {
    if (e) e.stopPropagation();
    if (!item.url) return;
    openExternalPage(item.url);
  };

  const openBtn = card.querySelector('.trending-open-btn');
  if (openBtn) {
    openBtn.addEventListener('click', openModelPage);
  }

  card.addEventListener('click', openModelPage);
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openModelPage();
    }
  });

  return card;
}

function renderTrendingSection(payload) {
  if (!payload) return;
  updateTrendingRangeUI();

  if (trendingUpdatedLabel && state.activeSection === 'trending') {
    const timeStr = formatUpdatedClock(payload.updatedAt);
    if (timeStr) {
      trendingUpdatedLabel.textContent = `Atualizado às ${timeStr}`;
      trendingUpdatedLabel.style.display = 'inline-flex';
    }
  }

  const { makerWorld: mwList, makerOnline: moList } = getListsForCurrentRange(payload);
  const unifiedTop = buildUnifiedTop25(mwList, moList);
  const src = getCurrentTrendingSourceMeta();

  const query = (state.searchQuery || '').toLowerCase().trim();
  const filteredItems = !query
    ? unifiedTop
    : unifiedTop.filter(it =>
        (it.title && it.title.toLowerCase().includes(query)) ||
        (it.originalTitle && it.originalTitle.toLowerCase().includes(query)) ||
        (it.author && it.author.toLowerCase().includes(query))
      );

  const targetGrid = trendingUnifiedGrid || trendingMakerWorldGrid;
  if (targetGrid) {
    if (unifiedTop.length > 0) {
      targetGrid.innerHTML = '';
      if (filteredItems.length === 0) {
        targetGrid.innerHTML = `<div class="trending-empty-box"><p>Nenhum modelo do Top ${TRENDING_TOP_LIMIT} Em Alta corresponde à busca "${escapeHtml(state.searchQuery)}".</p></div>`;
      } else {
        filteredItems.forEach(item => targetGrid.appendChild(createTrendingCard(item)));
      }
    } else {
      const fallbackUrl = src.key === 'makeronline' ? 'https://www.makeronline.com' : 'https://makerworld.com/pt/3d-models';
      renderTrendingEmptyOrError(targetGrid, src.label, fallbackUrl);
    }
  }
}

// Inicializar aplicação
window.addEventListener('DOMContentLoaded', init);

// Exposição para testes e interoperabilidade
window.appState = state;
window.state = state;
window.setPageSize = setPageSize;
window.goToPage = goToPage;
window.renderGallery = renderGallery;
window.renderFolderChips = renderFolderChips;
window.updateStatsBadge = updateStatsBadge;
window.setNavSection = setNavSection;
window.setTrendingRange = setTrendingRange;
window.setTrendingSource = setTrendingSource;
window.loadAndRenderTrending = loadAndRenderTrending;
window.getModelCacheKey = getModelCacheKey;
window.getCachedThumbnail = getCachedThumbnail;
window.saveCachedThumbnail = saveCachedThumbnail;
window.clearThumbnailCache = clearThumbnailCache;
window.openFoldersDB = openFoldersDB;
window.loadModelOnDemand = loadModelOnDemand;
window.openModelInSlicer = openModelInSlicer;
window.setSelectionMode = setSelectionMode;
window.toggleModelSelection = toggleModelSelection;
window.selectAllVisible = selectAllVisible;
window.toggleSelectAllVisible = toggleSelectAllVisible;
window.clearSelection = clearSelection;
window.setSortOrder = setSortOrder;
window.sortModels = sortModels;
window.openViewerModal = openViewerModal;
window.closeViewerModal = closeViewerModal;
window.openEditCardModal = openEditCardModal;
window.closeEditCardModal = closeEditCardModal;
window.openScadCustomizerSession = openScadCustomizerSession;
window.showToast = showToast;



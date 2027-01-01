// Interface de personalização de parâmetros .scad (OpenSCAD / Parametric Model Maker).
// Roda no renderizador: monta os controles do Customizer, pede a prévia 3D ao OpenSCAD
// local pelo IPC e salva o 3MF/STL gerado na pasta conectada da biblioteca.

import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/OrbitControls.js';
import { parseSTL } from './stl-parser.js';
import { parse3MFGeometry } from './thumbnail-generator.js';
import { parseScadParameters, serializeScadOverrides } from './openscad-parser.js';

const state = {
  session: null,
  sessionFolderId: '',
  parameters: [],
  values: {},
  detected: null,
  renderSeq: 0,
  renderId: '',
  renderTimer: null,
  closedSource: false,
  lastPreviewPath: '',
  lastPreviewFormat: '',
  previewBusy: false,
  scene: null,
  camera: null,
  renderer: null,
  controls: null,
  mesh: null,
  grid: null,
  animId: null,
  getFolders: () => [],
  getFolderDiskPath: () => '',
  getActiveFolderId: () => '',
  onSaved: null
};

function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setStatus(msg, type) {
  const node = el('scadCustomizerStatus');
  if (!node) return;
  node.textContent = msg || '';
  node.className = 'import-url-status ' + (type || '');
}

function setOverlay(msg) {
  const node = el('scadPreviewOverlay');
  if (!node) return;
  if (!msg) { node.hidden = true; node.textContent = ''; }
  else { node.hidden = false; node.textContent = msg; }
}

function setPreviewLog(msg) {
  const node = el('scadPreviewLog');
  if (!node) return;
  if (!msg) { node.hidden = true; node.textContent = ''; }
  else { node.hidden = false; node.textContent = msg; }
}

function initThree() {
  if (state.renderer) return true;
  const canvas = el('scadPreviewCanvas');
  if (!canvas || !window.THREE && !THREE) return false;
  try {
    state.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    state.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    state.renderer.toneMappingExposure = 1.2;
    state.scene = new THREE.Scene();
    state.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(100, 120, 160);
    state.scene.add(key);
    const fill = new THREE.DirectionalLight(0x67e8f9, 0.7);
    fill.position.set(-120, -80, 60);
    state.scene.add(fill);
    state.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    state.camera.up.set(0, 0, 1);
    state.grid = new THREE.GridHelper(200, 20, 0x475569, 0x1e293b);
    state.grid.rotation.x = Math.PI / 2;
    state.scene.add(state.grid);
    state.controls = new OrbitControls(state.camera, canvas);
    state.controls.enableDamping = true;
    state.controls.dampingFactor = 0.08;
    state.controls.autoRotate = true;
    state.controls.autoRotateSpeed = 1.2;
    resizeThree();
    if (typeof ResizeObserver !== 'undefined') {
      const stage = canvas && canvas.parentElement;
      if (stage) {
        state.resizeObserver = new ResizeObserver(() => resizeThree());
        state.resizeObserver.observe(stage);
      }
    }
    const animate = () => {
      state.animId = requestAnimationFrame(animate);
      if (state.controls) state.controls.update();
      if (state.renderer && state.scene && state.camera) state.renderer.render(state.scene, state.camera);
    };
    animate();
    return true;
  } catch (err) {
    setPreviewLog('Pré-visualização WebGL indisponível: ' + (err && err.message ? err.message : String(err)));
    return false;
  }
}

function resizeThree() {
  if (!state.renderer || !state.camera) return;
  const canvas = el('scadPreviewCanvas');
  const stage = canvas && canvas.parentElement;
  if (!stage) return;
  const w = Math.max(1, stage.clientWidth);
  const h = Math.max(1, stage.clientHeight);
  state.renderer.setSize(w, h, false);
  state.camera.aspect = w / h;
  state.camera.updateProjectionMatrix();
}

function clearMesh() {
  if (state.mesh) {
    state.scene && state.scene.remove(state.mesh);
    state.mesh.geometry && state.mesh.geometry.dispose();
    state.mesh.material && state.mesh.material.dispose();
    state.mesh = null;
  }
}

function showGeometry(geometry, metaText) {
  if (!initThree()) return;
  clearMesh();
  geometry.center();
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const hasColors = !!geometry.attributes.color;
  const material = new THREE.MeshStandardMaterial({
    color: hasColors ? 0xffffff : 0x1fb6cc,
    vertexColors: hasColors,
    roughness: 0.35,
    metalness: 0.12
  });
  state.mesh = new THREE.Mesh(geometry, material);
  state.scene.add(state.mesh);
  const radius = Math.max(1, geometry.boundingSphere ? geometry.boundingSphere.radius : 10);
  const dist = (radius / Math.sin(45 * Math.PI / 360)) * 1.6;
  state.camera.near = Math.max(0.05, radius / 200);
  state.camera.far = Math.max(2000, dist * 12);
  state.camera.updateProjectionMatrix();
  state.camera.position.set(dist * 0.75, -dist * 0.7, dist * 0.65);
  state.controls.target.set(0, 0, 0);
  state.controls.update();
  if (state.grid) {
    const s = Math.max(1, Math.round(radius / 50) * 2);
    state.grid.scale.set(s, s, s);
  }
  const meta = el('scadPreviewMeta');
  if (meta) meta.textContent = metaText || '';
}

async function loadGeometryFromPath(filePath, ext) {
  const api = window.electronAPI;
  if (!api || !api.readFile) throw new Error('Leitura de arquivo indisponível.');
  const raw = await api.readFile(filePath);
  const buf = raw instanceof ArrayBuffer ? raw : raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  if (String(ext).toLowerCase() === 'stl') {
    const parsed = parseSTL(buf);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(parsed.positions, 3));
    if (parsed.normals && parsed.normals.length === parsed.positions.length) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(parsed.normals, 3));
    }
    const size = parsed.bounds && parsed.bounds.size;
    const dims = size ? `${Number(size.x.toFixed(1))} × ${Number(size.y.toFixed(1))} × ${Number(size.z.toFixed(1))} mm` : '';
    return { geometry, meta: dims + (parsed.triangleCount ? ' · ' + parsed.triangleCount + ' triângulos' : '') };
  }
  const parsed = await parse3MFGeometry(buf, 1);
  const d = parsed.dimensions || {};
  const dims = [d.x, d.y, d.z].every(Number.isFinite)
    ? `${Number(d.x.toFixed(1))} × ${Number(d.y.toFixed(1))} × ${Number(d.z.toFixed(1))} mm` : '';
  return { geometry: parsed.geometry, meta: dims + (parsed.triangleCount ? ' · ' + parsed.triangleCount + ' triângulos' : '') };
}

async function detectOpenSCAD() {
  const bar = el('scadEnvBar');
  const api = window.electronAPI;
  if (!api || !api.openscadDetect) {
    if (bar) { bar.className = 'scad-env-bar error'; bar.textContent = 'Ponte OpenSCAD indisponível nesta execução.'; }
    return null;
  }
  if (bar) bar.textContent = 'Localizando o OpenSCAD instalado...';
  try {
    const info = await api.openscadDetect();
    state.detected = info;
    if (bar) {
      if (info && info.found) {
        bar.className = 'scad-env-bar ok';
        bar.textContent = 'OpenSCAD detectado: ' + (info.version || info.exe);
      } else {
        bar.className = 'scad-env-bar error';
        bar.textContent = 'OpenSCAD não encontrado. Instale o OpenSCAD (openscad.org) para personalizar e gerar o 3MF.';
      }
    }
  } catch (err) {
    state.detected = { found: false };
    if (bar) { bar.className = 'scad-env-bar error'; bar.textContent = 'Erro ao detectar OpenSCAD: ' + (err && err.message ? err.message : String(err)); }
  }
  const saveBtn = el('btnSaveScadModel');
  if (saveBtn) saveBtn.disabled = !(state.detected && state.detected.found && state.lastPreviewPath);
  return state.detected;
}

function formatParamValue(p, v) {
  if (p.type === 'bool') return v ? 'true' : 'false';
  if (Array.isArray(v)) return v.join(', ');
  return String(v == null ? '' : v);
}

function buildParamInput(p) {
  const wrap = document.createElement('div');
  wrap.className = 'scad-param-row';
  const labelRow = document.createElement('div');
  labelRow.className = 'scad-param-label';
  labelRow.innerHTML = '<span>' + esc(p.description || p.name) + '</span><code>' + esc(p.name) + '</code>';
  wrap.appendChild(labelRow);

  let input;
  let display;
  const commit = (value) => {
    state.values[p.name] = value;
    if (display) display.textContent = formatParamValue(p, value);
    schedulePreview();
  };

  if (p.type === 'bool') {
    const lab = document.createElement('label');
    lab.className = 'scad-param-check';
    input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!state.values[p.name];
    input.addEventListener('change', () => commit(input.checked));
    lab.appendChild(input);
    lab.appendChild(document.createTextNode(p.description || p.name));
    wrap.innerHTML = '<div class="scad-param-label"><span>' + esc(p.section || 'Parâmetros') + '</span><code>' + esc(p.name) + '</code></div>';
    wrap.appendChild(lab);
    return wrap;
  }

  if (p.type === 'select' && Array.isArray(p.options) && p.options.length) {
    input = document.createElement('select');
    input.className = 'scad-param-input';
    for (const opt of p.options) {
      const o = document.createElement('option');
      o.value = String(opt.value);
      o.textContent = String(opt.label);
      input.appendChild(o);
    }
    input.value = String(state.values[p.name]);
    input.addEventListener('change', () => {
      const found = p.options.find(o => String(o.value) === input.value);
      commit(found ? found.value : p.default);
    });
    wrap.appendChild(input);
    return wrap;
  }

  if (p.widget === 'slider' && Number.isFinite(p.min) && Number.isFinite(p.max)) {
    const row = document.createElement('div');
    row.className = 'scad-param-slider-head';
    const range = document.createElement('input');
    range.type = 'range';
    range.min = String(p.min);
    range.max = String(p.max);
    range.step = String(p.step || 1);
    range.value = String(state.values[p.name]);
    display = document.createElement('span');
    display.className = 'scad-param-range-val';
    display.textContent = formatParamValue(p, state.values[p.name]);
    const num = document.createElement('input');
    num.type = 'number';
    num.min = String(p.min);
    num.max = String(p.max);
    num.step = String(p.step || 1);
    num.value = String(state.values[p.name]);
    const apply = (raw) => {
      let v = Number(raw);
      if (!Number.isFinite(v)) v = Number(p.default) || p.min;
      v = Math.min(p.max, Math.max(p.min, v));
      range.value = String(v);
      num.value = String(v);
      commit(v);
    };
    range.addEventListener('input', () => apply(range.value));
    num.addEventListener('change', () => apply(num.value));
    row.appendChild(range);
    row.appendChild(num);
    wrap.appendChild(row);
    return wrap;
  }

  input = document.createElement('input');
  input.className = 'scad-param-input';
  if (p.type === 'number') {
    input.type = 'number';
    input.step = 'any';
    input.value = String(state.values[p.name]);
    input.addEventListener('change', () => {
      const v = Number(input.value);
      commit(Number.isFinite(v) ? v : p.default);
    });
  } else if (p.type === 'vector') {
    input.type = 'text';
    input.value = Array.isArray(state.values[p.name]) ? state.values[p.name].join(', ') : String(state.values[p.name] || '');
    input.addEventListener('change', () => {
      const parts = input.value.split(',').map(s => s.trim()).filter(Boolean);
      const nums = parts.map(Number);
      commit(nums.length && nums.every(Number.isFinite) ? nums : p.default);
    });
  } else if (p.type === 'color') {
    input.type = 'color';
    input.value = /^#[0-9a-f]{6}$/i.test(String(state.values[p.name])) ? state.values[p.name] : '#ffffff';
    input.addEventListener('input', () => commit(input.value));
  } else {
    input.type = 'text';
    input.value = String(state.values[p.name] == null ? '' : state.values[p.name]);
    input.addEventListener('change', () => commit(input.value));
  }
  wrap.appendChild(input);
  return wrap;
}

function renderParams() {
  const list = el('scadParamsList');
  if (!list) return;
  list.innerHTML = '';
  const params = state.parameters || [];
  if (!params.length) {
    const empty = document.createElement('p');
    empty.className = 'scad-no-params';
    empty.textContent = 'Este arquivo não expõe parâmetros no formato do Customizer do OpenSCAD. Você ainda pode visualizar a geometria e salvar o resultado.';
    list.appendChild(empty);
    return;
  }
  let currentSection = null;
  for (const p of params) {
    if (p.section !== currentSection) {
      currentSection = p.section;
      const h = document.createElement('div');
      h.className = 'scad-param-section';
      h.textContent = currentSection || 'Parâmetros';
      list.appendChild(h);
    }
    list.appendChild(buildParamInput(p));
  }
}

function schedulePreview() {
  state.renderTimer = clearTimeout(state.renderTimer);
  state.renderTimer = setTimeout(() => { requestPreview(); }, 450);
}

/** Modelo de código fechado: só STL (o servidor do MakerWorld devolve STL). */
function applyClosedSourceFormat() {
  const fmtEl = el('scadSaveFormat');
  if (!fmtEl) return;
  const opt3mf = fmtEl.querySelector('option[value="3mf"]');
  if (opt3mf) {
    opt3mf.disabled = state.closedSource === true;
    opt3mf.textContent = state.closedSource ? '3MF (indisponível para modelos de código fechado)' : '3MF (recomendado)';
  }
  if (state.closedSource) fmtEl.value = 'stl';
  refreshSaveName();
}

function updateSaveButton() {
  const saveBtn = el('btnSaveScadModel');
  if (!saveBtn) return;
  const fmt = (el('scadSaveFormat') && el('scadSaveFormat').value) || '3mf';
  saveBtn.textContent = 'Salvar ' + fmt.toUpperCase() + ' no Vault3D';
  saveBtn.disabled = !(state.detected && state.detected.found && state.session && state.lastPreviewPath);
}

async function requestPreview() {
  const api = window.electronAPI;
  if (!api || !api.openscadRender || !state.session) return;
  // Modelos de código fechado são renderizados no servidor do MakerWorld, sem OpenSCAD local
  if (!state.closedSource && state.detected && state.detected.found === false) {
    setOverlay('OpenSCAD não encontrado.');
    return;
  }
  if (state.previewBusy) {
    schedulePreview();
    return;
  }
  const seq = ++state.renderSeq;
  const renderId = 'preview-' + Date.now() + '-' + seq;
  state.renderId = renderId;
  state.previewBusy = true;
  setOverlay('Renderizando com OpenSCAD...');
  setPreviewLog('');
  const overrides = serializeScadOverrides(state.parameters, state.values);
  try {
    const res = await api.openscadRender({
      scadPath: state.session.scadPath,
      overridesText: overrides,
      format: 'stl',
      renderId,
      sourceUrl: (state.session && state.session.sourceUrl) || '',
      fileName: (state.session && state.session.fileName) || ''
    });
    if (seq !== state.renderSeq) return;
    if (res && res.canceled) return;
    if (!res || !res.ok) {
      setOverlay('Falha ao renderizar. Veja o detalhe do OpenSCAD abaixo.');
      setPreviewLog((res && (res.error || res.log)) || 'Erro desconhecido ao executar o OpenSCAD.');
      state.lastPreviewPath = '';
      updateSaveButton();
      return;
    }
    const loaded = await loadGeometryFromPath(res.outputPath, 'stl');
    if (seq !== state.renderSeq) return;
    showGeometry(loaded.geometry, loaded.meta);
    state.lastPreviewPath = res.outputPath;
    state.lastPreviewFormat = 'stl';
    setOverlay('');
    setPreviewLog(res.log || '');
    // Não reescreve o nome do arquivo aqui: o usuário pode ter editado o nome
    // enquanto uma prévia agendada terminava (isso sobrescrevia o nome ao salvar).
    updateSaveButton();
  } catch (err) {
    if (seq === state.renderSeq) {
      setOverlay('Erro ao carregar prévia 3D.');
      setPreviewLog(err && err.message ? err.message : String(err));
    }
  } finally {
    state.previewBusy = false;
  }
}

function refreshSaveName() {
  const nameEl = el('scadSaveName');
  const fmtEl = el('scadSaveFormat');
  if (!nameEl || !fmtEl || !state.session) return;
  const ext = fmtEl.value === 'stl' ? 'stl' : '3mf';
  const base = String(state.session.fileName || 'modelo').replace(/\.scad$/i, '').replace(/[^\p{L}\p{N}_\- ]/gu, '_').trim() || 'modelo';
  nameEl.value = base + '.' + ext;
}

function populateSaveFolders() {
  const sel = el('scadSaveFolder');
  if (!sel) return;
  sel.innerHTML = '';
  const folders = state.getFolders() || [];
  if (!folders.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhuma pasta conectada — conecte uma pasta primeiro';
    sel.appendChild(opt);
    return;
  }
  const activeFolderId = state.sessionFolderId || state.getActiveFolderId();
  for (const f of folders) {
    const diskPath = state.getFolderDiskPath(f);
    const opt = document.createElement('option');
    opt.value = f.id;
    opt.title = diskPath || 'Caminho não encontrado';
    opt.textContent = f.name + (diskPath ? '' : ' (caminho não encontrado)');
    if (activeFolderId && f.id === activeFolderId) opt.selected = true;
    sel.appendChild(opt);
  }
}

export function openScadCustomizerSession(session) {
  if (!session || !session.scadPath) return;
  state.session = session;
  state.sessionFolderId = session.folderId || '';
  // Modelo de código fechado do MakerWorld: a geometria só sai do servidor deles, em STL
  state.closedSource = session.closedSource === true;
  applyClosedSourceFormat();
  state.parameters = [];
  state.values = {};
  state.renderSeq++;
  state.previewBusy = false;
  state.lastPreviewPath = '';
  const title = el('scadCustomizerTitle');
  if (title) title.textContent = 'Personalizar: ' + (session.fileName || 'modelo.scad');
  setStatus('', '');
  setPreviewLog('');
  setOverlay('Lendo parâmetros do .scad...');
  populateSaveFolders();
  refreshSaveName();
  updateSaveButton();

  const modal = el('scadCustomizerModal');
  if (modal) modal.style.display = 'flex';
  requestAnimationFrame(resizeThree);
  initThree();

  const api = window.electronAPI;
  if (!api || !api.openscadReadScad) {
    setStatus('Leitura de arquivo indisponível.', 'error');
    setOverlay('Leitura de arquivo indisponível.');
    return;
  }
  api.openscadReadScad(session.scadPath).then(res => {
    if (!res || !res.ok) throw new Error((res && res.error) || 'Não foi possível ler o .scad.');
    const text = String(res.text || '').replace(/^\uFEFF/, '');
    const parsed = parseScadParameters(text);
    state.parameters = parsed.parameters || [];
    state.values = {};
    for (const p of state.parameters) state.values[p.name] = p.default;
    renderParams();
    return detectOpenSCAD();
  }).then(() => {
    requestPreview();
  }).catch(err => {
    setStatus('Erro ao ler o .scad: ' + (err && err.message ? err.message : String(err)), 'error');
    setOverlay('Erro ao ler o .scad.');
  });
}

export function closeScadCustomizer() {
  const modal = el('scadCustomizerModal');
  if (modal) modal.style.display = 'none';
  if (state.renderId && window.electronAPI && window.electronAPI.openscadAbort) {
    window.electronAPI.openscadAbort(state.renderId);
  }
  state.previewBusy = false;
  state.renderSeq++;
  state.session = null;
}

async function saveScadModel() {
  const api = window.electronAPI;
  if (!api || !api.openscadSaveModel) return;
  const folderId = el('scadSaveFolder') && el('scadSaveFolder').value;
  if (!folderId) { setStatus('Escolha uma pasta de destino conectada.', 'error'); return; }
  const fileName = ((el('scadSaveName') && el('scadSaveName').value) || '').trim();
  const fmt = (el('scadSaveFormat') && el('scadSaveFormat').value) || '3mf';
  if (!/\.(stl|3mf)$/i.test(fileName)) { setStatus('O nome do arquivo deve terminar em .3mf ou .stl.', 'error'); return; }
  const folder = (state.getFolders() || []).find(f => f.id === folderId);
  const btn = el('btnSaveScadModel');
  if (btn) { btn.disabled = true; btn.textContent = 'Gerando ' + fmt.toUpperCase() + '...'; }
  setStatus('Compilando ' + fmt.toUpperCase() + ' com o OpenSCAD...', '');
  try {
    const renderId = 'save-' + Date.now();
    const overrides = serializeScadOverrides(state.parameters, state.values);
    const rendered = await api.openscadRender({
      scadPath: state.session.scadPath,
      overridesText: overrides,
      format: fmt,
      renderId,
      sourceUrl: (state.session && state.session.sourceUrl) || '',
      fileName: (state.session && state.session.fileName) || ''
    });
    if (!rendered || !rendered.ok) {
      setStatus('Falha ao gerar o arquivo: ' + ((rendered && (rendered.error || rendered.log)) || 'erro desconhecido'), 'error');
      return;
    }
    // Modelo de código fechado: a renderização remota devolve STL; salva com o nome certo
    let saveName = fileName;
    if (rendered.remote && rendered.format === 'stl' && /\.3mf$/i.test(saveName)) {
      saveName = saveName.replace(/\.3mf$/i, '.stl');
      setStatus('Modelos de código fechado do MakerWorld são salvos em STL.', '');
    }
    const res = await api.openscadSaveModel({
      renderPath: rendered.outputPath,
      folderId,
      diskPath: state.getFolderDiskPath(folder),
      subPath: ((el('scadSaveSub') && el('scadSaveSub').value) || '').trim(),
      fileName: saveName,
      customLink: (state.session && state.session.sourceUrl) || ''
    });
    if (!res || !res.ok) {
      setStatus('Falha ao salvar: ' + ((res && res.message) || 'erro desconhecido'), 'error');
      return;
    }
    setStatus('Salvo: ' + res.path, 'ok');
    if (typeof state.onSaved === 'function') await state.onSaved(res.imported || []);
    closeScadCustomizer();
  } catch (err) {
    setStatus('Erro: ' + (err && err.message ? err.message : String(err)), 'error');
  } finally {
    updateSaveButton();
  }
}

export function setupScadCustomizer({ getFolders, getFolderDiskPath, getActiveFolderId, onSaved }) {
  state.getFolders = getFolders || (() => []);
  state.getFolderDiskPath = getFolderDiskPath || (() => '');
  state.getActiveFolderId = getActiveFolderId || (() => '');
  state.onSaved = onSaved || null;

  const onClose = () => closeScadCustomizer();
  el('btnCloseScadCustomizer')?.addEventListener('click', onClose);
  el('btnCancelScadCustomizer')?.addEventListener('click', onClose);
  el('scadCustomizerBackdrop')?.addEventListener('click', onClose);
  el('btnScadRender')?.addEventListener('click', () => requestPreview());
  el('btnScadResetDefaults')?.addEventListener('click', () => {
    for (const p of state.parameters) state.values[p.name] = p.default;
    renderParams();
    requestPreview();
  });
  el('btnScadOpenEditor')?.addEventListener('click', async () => {
    if (!state.session) return;
    const res = await window.electronAPI?.openscadOpenEditor({ scadPath: state.session.scadPath });
    if (res && !res.ok) setStatus(res.error || 'Não foi possível abrir o OpenSCAD.', 'error');
  });
  el('scadSaveFormat')?.addEventListener('change', () => {
    const nameEl = el('scadSaveName');
    if (nameEl && nameEl.value) nameEl.value = nameEl.value.replace(/\.(stl|3mf)$/i, '.' + (el('scadSaveFormat').value === 'stl' ? 'stl' : '3mf'));
    updateSaveButton();
  });
  el('btnSaveScadModel')?.addEventListener('click', () => saveScadModel());
  window.addEventListener('resize', resizeThree);
  window.addEventListener('keydown', (e) => {
    const modal = el('scadCustomizerModal');
    if (e.key === 'Escape' && modal && modal.style.display === 'flex') onClose();
  });
}

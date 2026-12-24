import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import * as THREE from '../vendor/three.module.js';
import { parse3MFGeometry, DEFAULT_MODEL_COLOR } from '../thumbnail-generator.js';

const vertices = '<vertices><vertex x="0" y="0" z="0"/><vertex x="10" y="0" z="0"/><vertex x="0" y="10" z="0"/></vertices>';
const tri = (attrs = '') => `<triangle v1="0" v2="1" v3="2"${attrs ? ' ' + attrs : ''}/>`;
const model = (resources) => `<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"><resources>${resources}</resources><build><item objectid="1"/></build></model>`;

async function packed(zip) {
  return JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }));
}

function firstColor(geometry) {
  const attr = geometry.getAttribute('color');
  return attr ? [attr.getX(0), attr.getY(0), attr.getZ(0)] : null;
}

test('3MF colorido sem fatiador usa basematerials/colorgroup (fallback do fork)', async () => {
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', model(
    '<basematerials id="2"><base name="Vermelho" displaycolor="#FF0000"/><base name="Azul" displaycolor="#0000FF"/></basematerials>' +
    `<object id="1" pid="2" pindex="0" type="model"><mesh>${vertices}<triangles>${tri()}${tri('pid="2" p1="1"')}</triangles></mesh></object>`
  ));
  const { geometry } = await parse3MFGeometry(await packed(zip));
  const attr = geometry.getAttribute('color');
  assert.ok(attr, 'deve gerar vertex colors');
  assert.deepEqual([attr.getX(0), attr.getY(0), attr.getZ(0)], [1, 0, 0]);
  assert.deepEqual([attr.getX(3), attr.getY(3), attr.getZ(3)], [0, 0, 1]);
});

test('3MF do fatiador usa paleta de filamentos e pintura por triângulo', async () => {
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', model(
    `<object id="1" type="model"><mesh>${vertices}<triangles>${tri()}${tri('paint_color="8"')}</triangles></mesh></object>`
  ));
  zip.file('Metadata/project_settings.config', JSON.stringify({ filament_colour: ['#FFFFFF', '#DE4343'] }));
  zip.file('Metadata/model_settings.config', '<object id="1"><metadata key="extruder" value="1"/></object>');
  const { geometry } = await parse3MFGeometry(await packed(zip));
  const attr = geometry.getAttribute('color');
  assert.ok(attr, 'deve gerar vertex colors');
  assert.equal(attr.count, 6);
  assert.deepEqual([attr.getX(0), attr.getY(0), attr.getZ(0)], [1, 1, 1]);
  const expected = new THREE.Color('#de4343');
  assert.ok(Math.abs(attr.getX(3) - expected.r) < 0.001);
  assert.ok(Math.abs(attr.getY(3) - expected.g) < 0.001);
  assert.ok(Math.abs(attr.getZ(3) - expected.b) < 0.001);
});

test('3MF e STL sem cores não geram vertex colors (cor padrão do app)', async () => {
  const zip = new JSZip();
  zip.file('3D/3dmodel.model', model(
    `<object id="1" type="model"><mesh>${vertices}<triangles>${tri()}</triangles></mesh></object>`
  ));
  const { geometry } = await parse3MFGeometry(await packed(zip));
  assert.equal(firstColor(geometry), null);
  assert.equal(DEFAULT_MODEL_COLOR, 0x1fb6cc);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSTL } from '../stl-parser.js';

const toArrayBuffer = (buf) => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

// Cubo de 20 mm com 12 triângulos (as 6 faces), orientado para fora
function cubeTriangles(s = 20) {
  const v = [[0,0,0],[s,0,0],[s,s,0],[0,s,0],[0,0,s],[s,0,s],[s,s,s],[0,s,s]];
  const faces = [[0,2,1],[0,3,2],[4,5,6],[4,6,7],[0,1,5],[0,5,4],[1,2,6],[1,6,5],[2,3,7],[2,7,6],[3,0,4],[3,4,7]];
  return faces.map(f => f.map(i => v[i]));
}

function binarySTL(tris) {
  const buf = Buffer.alloc(84 + tris.length * 50);
  buf.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    const o = 84 + i * 50 + 12;
    t.forEach((p, j) => p.forEach((c, k) => buf.writeFloatLE(c, o + j * 12 + k * 4)));
  });
  return toArrayBuffer(buf);
}

function asciiSTL(tris) {
  const body = tris.map(t => `facet normal 0 0 0\n outer loop\n${t.map(p => `  vertex ${p.join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n');
  return toArrayBuffer(Buffer.from(`solid cubo\n${body}\nendsolid cubo\n`, 'utf8'));
}

// STL ASCII com cabeçalho de 80 bytes não textual e padding nulo — o formato que o
// servidor do MakerWorld devolve ao renderizar modelos de código fechado ("MW 1.0 ...").
function mwHeaderAsciiSTL(tris) {
  const body = tris.map(t => `facet normal 0 0 0\n outer loop\n${t.map(p => `  vertex ${p.join(' ')}`).join('\n')}\n endloop\nendfacet`).join('\n');
  const header = Buffer.alloc(80);
  header.write('MW 1.0 3473703 US&ML US OSCAD 17988155429746320846645689 -4.03 0', 0, 'latin1');
  return toArrayBuffer(Buffer.concat([header, Buffer.from(`\n${body}\nendsolid OpenSCAD_Model\n`, 'utf8')]));
}

test('STL do servidor do MakerWorld: cabeçalho de 80 bytes com nulos e corpo ASCII', () => {
  // O render remoto devolve "MW 1.0 ..." + padding nulo nos 80 bytes de cabeçalho.
  // Os bytes nulos não podem fazer o parser escolher o modo binário (lia lixo:
  // triângulos a mais e dimensões na casa de 1e+34).
  const g = parseSTL(mwHeaderAsciiSTL(cubeTriangles(20)));
  assert.equal(g.triangleCount, 12);
  assert.equal(g.bounds.size.x.toFixed(0), '20');
  assert.equal(g.bounds.size.y.toFixed(0), '20');
  assert.equal(g.bounds.size.z.toFixed(0), '20');
});

test('STL binário: medidas, volume e triângulos de um cubo de 20 mm', () => {
  const r = parseSTL(binarySTL(cubeTriangles()));
  assert.equal(r.triangleCount, 12);
  assert.deepEqual(r.bounds.size, { x: 20, y: 20, z: 20 });
  assert.ok(Math.abs(r.volumeCm3 - 8) < 1e-6);
});

test('STL ASCII: mesmo cubo dá o mesmo resultado', () => {
  const r = parseSTL(asciiSTL(cubeTriangles()));
  assert.equal(r.triangleCount, 12);
  assert.deepEqual(r.bounds.size, { x: 20, y: 20, z: 20 });
  assert.ok(Math.abs(r.volumeCm3 - 8) < 1e-6);
});

test('STL binário truncado: só as faces que existem no arquivo, sem estourar memória', () => {
  // Cabeçalho dizendo 2 milhões de faces, mas só 12 presentes
  const faces = cubeTriangles();
  const buf = Buffer.alloc(84 + faces.length * 50);
  buf.writeUInt32LE(2000000, 80);
  faces.forEach((tri, i) => {
    const off = 84 + i * 50;
    for (let v = 0; v < 3; v++) {
      tri[v].forEach((c, k) => buf.writeFloatLE(c, off + 12 + v * 12 + k * 4));
    }
  });
  const r = parseSTL(toArrayBuffer(buf));
  assert.equal(r.triangleCount, 12);
  assert.ok(Math.abs(r.bounds.size.x - 20) < 0.01);
  // Arquivo cortado pela metade: conta só as faces completas
  const half = buf.subarray(0, 84 + 5 * 50 + 20);
  assert.equal(parseSTL(toArrayBuffer(half)).triangleCount, 5);
});

test('STL ASCII com PALAVRAS-CHAVE em maiúsculas também é lido', () => {
  const v = [[0,0,0],[20,0,0],[0,20,0]];
  const text = ['SOLID cube', 'FACET NORMAL 0 0 1', 'OUTER LOOP',
    ...v.map(p => `VERTEX ${p[0]} ${p[1]} ${p[2]}`), 'ENDLOOP', 'ENDFACET', 'ENDSOLID cube'].join('\n');
  const r = parseSTL(toArrayBuffer(Buffer.from(text)));
  assert.equal(r.triangleCount, 1);
  assert.ok(Math.abs(r.bounds.size.x - 20) < 0.01);
});

test('Arquivo de exemplo do app (cubo de calibração) é lido', () => {
  const r = parseSTL(toArrayBuffer(readFileSync(new URL('./smoke/fixtures/pasta-exemplo/cubo_calibracao_20mm.stl', import.meta.url))));
  assert.ok(r.triangleCount > 0);
  assert.ok(Math.abs(r.bounds.size.x - 20) < 0.01);
});

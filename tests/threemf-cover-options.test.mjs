import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { extract3MFCoverOptions, extract3MFPlates } from '../thumbnail-generator.js';

const fakePng = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(`imagem-${tag}-`.repeat(12))]);
const dataUrlOf = (buf) => `data:image/png;base64,${buf.toString('base64')}`;

async function packed(zip) {
  return JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }));
}

test('Fotos das mesas aparecem como opções de capa, iguais às da tela de detalhamento', async () => {
  const zip = new JSZip();
  const cover = fakePng('capa');
  const mesa1 = fakePng('mesa1');
  const mesa2 = fakePng('mesa2');
  zip.file('_rels/.rels', '<Relationships><Relationship Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail" Target="/Metadata/thumbnail.png"/></Relationships>');
  zip.file('Metadata/thumbnail.png', cover);
  zip.file('Metadata/plate_1.png', mesa1);
  zip.file('Metadata/plate_1.json', JSON.stringify({ name: 'Primeira mesa' }));
  zip.file('Metadata/plate_2.png', mesa2);
  zip.file('Auxiliaries/Model Pictures/foto.jpg', fakePng('autor'));

  const buffer = await zip.generateAsync({ type: 'uint8array' });
  const options = await extract3MFCoverOptions(buffer);
  const plates = await extract3MFPlates(await packed(zip));

  assert.equal(options[0].id, 'auto');
  assert.equal(options[0].dataUrl, dataUrlOf(cover));
  const plateOpts = options.filter(o => o.kind === 'plate');
  assert.deepEqual(plateOpts.map(o => o.id), ['plate:1', 'plate:2']);
  assert.equal(plateOpts[0].label, 'Mesa 1');
  assert.equal(plateOpts[0].sublabel, 'Foto da mesa');
  assert.equal(plateOpts[0].title, 'Primeira mesa');
  assert.equal(plateOpts[0].dataUrl, plates[0].imageUrl);
  assert.equal(plateOpts[1].dataUrl, plates[1].imageUrl);
  assert.ok(options.some(o => o.kind === 'photo' && o.id.includes('foto.jpg')));
  // Nenhuma foto de mesa duplicada como "Foto N" vinda do Auxiliaries/zip
  assert.equal(options.filter(o => o.id.startsWith('zip:Metadata/plate_')).length, 0);
});

test('Foto de mesa igual à capa padrão não é duplicada na grade', async () => {
  const zip = new JSZip();
  const cover = fakePng('mesa1');
  zip.file('Metadata/thumbnail.png', cover);
  zip.file('Metadata/plate_1.png', cover);
  zip.file('Metadata/plate_1.json', JSON.stringify({}));
  const options = await extract3MFCoverOptions(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(options.map(o => o.id), ['auto']);
});

test('Reconhece plate_no_light_N.png como foto da mesa', async () => {
  const zip = new JSZip();
  zip.file('Metadata/plate_no_light_1.png', fakePng('sem-luz'));
  zip.file('Metadata/plate_1.json', JSON.stringify({}));
  const options = await extract3MFCoverOptions(await zip.generateAsync({ type: 'uint8array' }));
  assert.deepEqual(options.map(o => o.id), ['plate:1']);
});

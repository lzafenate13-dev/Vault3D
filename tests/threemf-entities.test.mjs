import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities } from '../threemf-extras.js';

test('decodeEntities decodifica as entidades comuns do XML do 3MF', () => {
  assert.equal(decodeEntities('Caixa &amp; Tampa &lt;v2&gt; &quot;x&quot; &#39;y&#39; &apos;z&apos;'), 'Caixa & Tampa <v2> "x" \'y\' \'z\'');
  assert.equal(decodeEntities('A&#231;&#227;o &#x1F600;'), 'Ação 😀');
  assert.equal(decodeEntities(''), '');
  assert.equal(decodeEntities(null), '');
});

test('decodeEntities ignora entidade numérica fora do intervalo Unicode', () => {
  // Antes: String.fromCodePoint lançava RangeError e descartava todos os metadados do modelo
  assert.equal(decodeEntities('Autor &#99999999999; nome'), 'Autor  nome');
  assert.equal(decodeEntities('T&#x110000;tulo'), 'Ttulo');
});

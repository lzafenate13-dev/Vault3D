import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScadParameters, serializeScadOverrides, formatScadLiteral } from '../openscad-parser.js';

const SAMPLE = `// Largura da caixa em mm
/* [Dimensões] */
largura = 80; // [30:5:150]
altura = 40; // [10:100]
// Nome gravado na tampa
nome = "Heloísa";
com_tampa = true;
tamanho = "M"; // [P:Compacto, M:Médio, G:Grande]
cores = [1, 0.5, 0.2];
cor = "FF8800"; // color

module auxiliar() {
  interno = 99; // variável local, não é parâmetro
  cube([interno, 1, 1]);
}

/* [Saída] */
// Quantidade de peças
pecas = 3;
`;

test('extrai parâmetros de topo com abas, descrições e widgets do Customizer', () => {
  const { parameters } = parseScadParameters(SAMPLE);
  const byName = Object.fromEntries(parameters.map(p => [p.name, p]));
  assert.deepEqual(parameters.map(p => p.name), [
    'largura', 'altura', 'nome', 'com_tampa', 'tamanho', 'cores', 'cor', 'pecas'
  ]);
  assert.equal(byName.largura.section, 'Dimensões');
  assert.equal(byName.largura.description, 'Largura da caixa em mm');
  assert.equal(byName.largura.widget, 'slider');
  assert.equal(byName.largura.min, 30);
  assert.equal(byName.largura.step, 5);
  assert.equal(byName.largura.max, 150);
  assert.equal(byName.altura.step, 1);
  assert.equal(byName.nome.value, 'Heloísa');
  assert.equal(byName.nome.type, 'string');
  assert.equal(byName.com_tampa.widget, 'checkbox');
  assert.equal(byName.tamanho.type, 'select');
  assert.deepEqual(byName.tamanho.options, [
    { value: 'P', label: 'Compacto' },
    { value: 'M', label: 'Médio' },
    { value: 'G', label: 'Grande' }
  ]);
  assert.equal(byName.cor.type, 'color');
  assert.deepEqual(byName.cores.value, [1, 0.5, 0.2]);
  assert.equal(byName.pecas.section, 'Saída');
  assert.equal(byName.pecas.description, 'Quantidade de peças');
  assert.equal(byName.interno, undefined);
});

test('não confunde strings com comentários nem inclui atribuições de módulos', () => {
  const src = `texto = "http://exemplo.com/a; // não comentário"; // [a, b, c]
module m() { x = 1; }
y = 2;
`;
  const { parameters } = parseScadParameters(src);
  assert.equal(parameters.length, 2);
  assert.equal(parameters[0].value, 'http://exemplo.com/a; // não comentário');
  assert.equal(parameters[0].type, 'select');
  assert.equal(parameters[1].name, 'y');
});

test('serializa overrides apenas com identificadores e literais seguros', () => {
  const { parameters } = parseScadParameters(SAMPLE);
  const text = serializeScadOverrides(parameters, {
    largura: 100,
    nome: 'João "J"',
    com_tampa: false,
    tamanho: 'G',
    cores: [0.2, 0.4, 0.6],
    'injecao; cube(10);': 1
  });
  assert.match(text, /largura = 100;/);
  assert.match(text, /nome = "João \\"J\\"";/);
  assert.match(text, /com_tampa = false;/);
  assert.match(text, /tamanho = "G";/);
  assert.match(text, /cores = \[0\.2, 0\.4, 0\.6\];/);
  assert.doesNotMatch(text, /injecao/);
});

test('valores inválidos caem no padrão e literais são formatados', () => {
  assert.equal(formatScadLiteral('a\nb'), '"a b"');
  assert.equal(formatScadLiteral(true), 'true');
  assert.equal(formatScadLiteral([1, 'x']), '[1, "x"]');
  const { parameters } = parseScadParameters('n = 10;');
  assert.equal(serializeScadOverrides(parameters, { n: 'não-número' }), 'n = 10;');
});

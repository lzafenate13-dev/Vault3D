/* [Dimensões] */
// Largura da caixa em mm
largura = 60; // [30:5:120]
// Altura da caixa em mm
altura = 25; // [10:60]

/* [Detalhes] */
// Nome gravado
nome = "Vault3D";
// Incluir base reforçada
com_base = true;

cube([largura, 40, altura]);
if (com_base) translate([0, 0, -2]) cube([largura + 4, 44, 2]);

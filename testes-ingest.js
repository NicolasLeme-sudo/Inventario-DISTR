'use strict';
// Testes da regra do inventário. Rode com: node testes-ingest.js
const assert = require('assert');
const I = require('./ingest');

const PK = [
  'VULSP - ENDERECOS DE PICKING DO EXTRE/AC190||por:X|',
  'CONCAT|Fam|artigo|descricao|cor|tam|EAN|endereco|qtde_disponivel|qtde_cativado|',
  'A1-PT-40|102|A1|TENIS A1|PT|40|1| 1,01,001|    10|     0|',   // livre
  'A1-PT-41|102|A1|TENIS A1|PT|41|1| 1,01,002|     0|     0|',   // sem picking (tem pulmão)
  'A2-BC-40|102|A2|TENIS A2|BC|40|1| 2,01,001|     5|     0|',   // artigo com outra cor negativa
  'A2-BC-41|102|A2|TENIS A2|BC|41|1| 2,01,002|    -3|     0|',   // negativo -> bloqueia A2
  'A3-AZ-40|102|A3|TENIS A3|AZ|40|1| 3,01,001|     7|     0|',   // está no analítico
  'A4-VD-40|102|A4|TENIS A4|VD|40|1|20,01,027|     9|     0|',   // rua 20 = pulmão
  'A5-VD-40|102|A5|TENIS A5|VD|40|1|20,01,028|     0|     0|',   // rua 20 zerada -> some
  'A6-RS-40|102|A6|TENIS A6|RS|40|1| 4,01,001|     0|     0|',   // sem saldo
  'A7-PR-40|102|A7|TENIS A7|PR|40|1|70,01,001|    -2|     0|',   // negativo em rua de pulmão -> bloqueia
].join('\n');
const PUL = [
  'ARMAZEM|SUB.ARMAZEM|RUA|NIVEL|BOX|ARTIGO|COR|TAMANHO|DESCRICAO|UN.MEDIDA|FAMILIA|EM LINHA|STOCK MINIMO|QTD. STOCK|PRECO MEDIO|VALOR STOCK|VOLUME|DT. CRI.|TS|QTD. VOLUME|CODBAR',
  'EXTRE|AC190|  1|  8|  1|A1    |PT|41    |TENIS A1|PAR|102|S|0,000|  99,000|1|1|V1|23-09-26|D|  12,000|1',
  'EXTRE|AC190|  1|  8|  1|A1    |PT|41    |TENIS A1|PAR|102|S|0,000|  99,000|1|1|V2|23-09-26|D|   6,000|1',
  'EXTRE|AC190|  1|  8|  1|A1    |PT|41    |TENIS A1|PAR|102|S|0,000|  99,000|1|1|V2|23-09-26|D|   6,000|1', // volume repetido
].join('\n');
const ANA = [
  'EMPRESA;ESTABELECIMENTO;TIPCLI;CODCLI;SCDCLI;RAZAO_SOCIAL;PFA;SERIE;SUBSER;NOTA;DATA_NOTA;OPERACAO;SEQ_VOLUME;VOLUME;FAMILIA;DESC_FAMILIA;ARTIGO;DESC_ARTIGO;COR;TAMANHO;QTDE;CODBAR',
  'VULSP;DISTR;CL;1;1;CLIENTE;9001;1;1;0;;;1;V9;102;TENIS;A3;TENIS A3;AZ;41;2,0;1',
].join('\n');

assert.strictEqual(I.tipoDoTexto(PK), 'picking');
assert.strictEqual(I.tipoDoTexto(PUL), 'pulmao');
assert.strictEqual(I.tipoDoTexto(ANA), 'analitico');
assert.strictEqual(I.num('5.214,395'), 5214.395);

const r = I.calcular(I.lerPicking(PK), I.lerPulmao(PUL), I.lerAnalitico(ANA));
const s = (a, c, t) => r.skus.find((x) => x.artigo === a && x.cor === c && x.tam === t);

assert.strictEqual(s('A1', 'PT', '40').status, 'Livre');
assert.strictEqual(s('A1', 'PT', '41').status, 'Sem Picking');
assert.strictEqual(s('A1', 'PT', '41').pul, 18, 'pulmão soma QTD.VOLUME e ignora volume repetido');
assert.strictEqual(s('A2', 'BC', '40').status, 'Cativado', 'outra cor negativa bloqueia o artigo inteiro');
assert.strictEqual(s('A2', 'BC', '40').motivo, 'Outra cor/tam negativa');
assert.strictEqual(s('A2', 'BC', '41').motivo, 'Saldo negativo');
assert.strictEqual(s('A3', 'AZ', '40').status, 'Cativado', 'artigo do analítico');
assert.ok(/Analítico/.test(s('A3', 'AZ', '40').motivo));
assert.strictEqual(s('A4', 'VD', '40').status, 'Sem Picking', 'rua 20 conta como pulmão');
assert.strictEqual(s('A4', 'VD', '40').pk, 0);
assert.strictEqual(s('A4', 'VD', '40').pul, 9);
assert.strictEqual(s('A5', 'VD', '40'), undefined, 'linha zerada só em rua de pulmão sai da lista');
assert.strictEqual(s('A6', 'RS', '40').status, 'Sem saldo');
assert.strictEqual(s('A7', 'PR', '40').status, 'Cativado', 'negativo em rua de pulmão bloqueia');

const snap = I.montarSnapshot(r, {});
assert.strictEqual(snap.skus.length, r.skus.length);
assert.strictEqual(snap.colunas.length, snap.skus[0].length);
console.log('OK: todos os testes passaram (' + r.skus.length + ' cores/tam no exemplo)');

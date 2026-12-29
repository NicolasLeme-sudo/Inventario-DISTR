'use strict';
/* ============================================================================
   INVENTÁRIO DISTR — ingest.js
   ----------------------------------------------------------------------------
   ÚNICO lugar com regra de negócio. Lê os 3 relatórios que o robô GCI baixa na
   pasta Queries (picking, pulmão e analítico), calcula o status de cada
   artigo/cor/tamanho e grava a foto pronta no Supabase (tabela distr_snapshot).
   O index.html só lê e formata.

   REGRAS (validadas com a operação em 23/12/2026)
   1. Picking: uma linha por SKU + endereço.
        CONCAT|Fam|artigo|descricao|cor|tam|EAN|endereco|qtde_disponivel|qtde_cativado
        endereco = "rua,nivel,box".
   2. Pulmão: uma linha por VOLUME. Soma QTD.VOLUME (coluna 20).
        NUNCA somar QTD.STOCK: ela repete o total do lote em cada volume.
   3. Ruas 20, 21, 70, 80, 81 e 102 aparecem no relatório de picking, mas são
      PULMÃO: o saldo delas soma no pulmão e não conta como endereço de picking.
   4. Analítico (volume pendente de leitura) = artigo cativado pelo comercial.
   5. Artigo BLOQUEADO se está no analítico OU se qualquer cor/tamanho tem saldo
      negativo (picking, pulmão ou ruas da regra 3). Bloqueado => todas as
      cores/tamanhos dele ficam "Cativado".
   6. Não bloqueado: picking > 0 = Livre · picking 0 e pulmão > 0 = Sem Picking ·
      picking 0 e pulmão 0 = Sem saldo.
   7. Cor/tamanho sem endereço de picking e sem saldo nenhum sai da lista.

   USO
     node ingest.js --picking <arq> --pulmao <arq> [--analitico <arq>] [--pasta <Queries>] [--gravar]
       Sem --analitico, procura o mais novo "*volume_pendente_leitura_analitico*" na pasta.
       Sem --gravar é teste: só mostra o resumo. --saida <arq.json> salva a foto para testar a tela local.
     Variáveis para gravar: INVENTARIO_URL, INVENTARIO_CHAVE, INVENTARIO_EMAIL, INVENTARIO_SENHA
   ============================================================================ */
const fs = require('fs');
const path = require('path');

const RUAS_PULMAO_NO_PICKING = ['020', '021', '070', '080', '081', '102'];
const STATUS = ['Livre', 'Sem Picking', 'Sem saldo', 'Cativado'];

/* ---------- utilitários ---------- */
function num(s) {
  s = String(s == null ? '' : s).trim();
  if (!s) return 0;
  if (s.indexOf(',') >= 0) s = s.replace(/\./g, '').replace(',', '.');
  const n = Number(s);
  return isFinite(n) ? n : 0;
}
function pad(s, n) { s = String(s).trim(); const i = parseInt(s, 10); return isNaN(i) ? s : String(i).padStart(n, '0'); }
const txt = (s) => String(s == null ? '' : s).trim();
const chave = (a, c, t) => a + '|' + c + '|' + t;

function tipoDoTexto(t) {
  const ini = t.slice(0, 600);
  if (/ENDERECOS DE PICKING/i.test(ini) || /^CONCAT\s*\|/im.test(ini)) return 'picking';
  if (/^ARMAZEM\|SUB\.ARMAZEM\|RUA\|NIVEL\|BOX\|ARTIGO/i.test(ini)) return 'pulmao';
  if (/^EMPRESA\s*;.*ARTIGO/i.test(ini)) return 'analitico';
  return null;
}

/* ---------- leitura dos relatórios ---------- */
function lerPicking(t) {
  const out = [];
  let comecou = false;
  for (const l of t.split(/\r?\n/)) {
    if (!comecou) { if (/^CONCAT\s*\|/i.test(l)) comecou = true; continue; }
    const p = l.split('|');
    if (p.length < 10) continue;
    const e = txt(p[7]).split(',');
    if (e.length !== 3) continue;
    out.push({ fam: txt(p[1]), artigo: txt(p[2]), desc: txt(p[3]), cor: txt(p[4]), tam: txt(p[5]),
      rua: pad(e[0], 3), nivel: pad(e[1], 2), box: pad(e[2], 3), disp: num(p[8]) });
  }
  return out;
}

function lerPulmao(t) {
  const out = [];
  const vistos = new Set();
  let comecou = false;
  for (const l of t.split(/\r?\n/)) {
    if (!comecou) { if (/^ARMAZEM\s*\|/i.test(l)) comecou = true; continue; }
    const p = l.split('|');
    if (p.length < 21) continue;
    const vol = txt(p[16]);
    if (vol) { if (vistos.has(vol)) continue; vistos.add(vol); }   // volume repetido por engano
    out.push({ fam: txt(p[10]), artigo: txt(p[5]), cor: txt(p[6]), tam: txt(p[7]), desc: txt(p[8]),
      rua: pad(p[2], 3), nivel: pad(p[3], 2), box: pad(p[4], 3), qtd: num(p[19]) });
  }
  return out;
}

function lerAnalitico(t) {
  const artigos = new Map();   // artigo -> { pfas:Set, pecas }
  for (const l of t.split(/\r?\n/)) {
    if (!l.trim() || /^EMPRESA\s*;/i.test(l)) continue;
    const p = l.split(';');
    if (p.length < 21) continue;
    const a = txt(p[16]);
    if (!a) continue;
    const r = artigos.get(a) || { pfas: new Set(), pecas: 0 };
    r.pfas.add(txt(p[6])); r.pecas += num(p[20]);
    artigos.set(a, r);
  }
  return artigos;
}

/* ---------- cálculo ---------- */
function calcular(pk, pul, ana) {
  const skus = new Map();
  const sku = (r) => {
    const k = chave(r.artigo, r.cor, r.tam);
    let s = skus.get(k);
    if (!s) { s = { artigo: r.artigo, cor: r.cor, tam: r.tam, desc: '', fam: '', pk: 0, pul: 0, end: [], endPul: new Set(), negRegra3: false }; skus.set(k, s); }
    if (!s.desc && r.desc) s.desc = r.desc;
    if (!s.fam && r.fam) s.fam = r.fam;
    return s;
  };
  pk.forEach((r) => {
    const s = sku(r);
    if (RUAS_PULMAO_NO_PICKING.includes(r.rua)) {          // regra 3
      s.pul += r.disp;
      if (r.disp < 0) s.negRegra3 = true;
      if (r.disp > 0) s.endPul.add(r.rua + '.' + r.nivel + '.' + r.box);
      return;
    }
    s.pk += r.disp;
    s.end.push({ rua: r.rua, nivel: r.nivel, box: r.box, disp: r.disp });
  });
  pul.forEach((r) => {
    const s = sku(r);
    s.pul += r.qtd;
    if (r.qtd > 0) s.endPul.add(r.rua + '.' + r.nivel + '.' + r.box);
  });

  const bloq = new Map();   // artigo -> motivo
  ana.forEach((v, a) => bloq.set(a, 'Analítico (' + v.pfas.size + ' PFA' + (v.pfas.size > 1 ? 's' : '') + ')'));
  skus.forEach((s) => {
    s.neg = s.end.some((e) => e.disp < 0) || s.pul < 0 || s.negRegra3;
    if (s.neg && !bloq.has(s.artigo)) bloq.set(s.artigo, 'Saldo negativo');
  });

  const lista = [];
  skus.forEach((s) => {
    if (!s.end.length && s.pul === 0 && !s.neg) return;    // regra 7
    let status, motivo = '';
    if (bloq.has(s.artigo)) {
      status = 'Cativado';
      motivo = s.neg ? 'Saldo negativo' + (ana.has(s.artigo) ? ' + analítico' : '')
        : ana.has(s.artigo) ? bloq.get(s.artigo) : 'Outra cor/tam negativa';
    } else if (s.pk > 0) status = 'Livre';
    else if (s.pul > 0) status = 'Sem Picking';
    else status = 'Sem saldo';
    const e0 = s.end[0];
    lista.push({
      artigo: s.artigo, cor: s.cor, tam: s.tam, desc: s.desc, fam: s.fam,
      pul: s.pul, pk: s.pk, status, motivo, apto: !bloq.has(s.artigo),
      enderecos: s.end.map((e) => e.rua + '.' + e.nivel + '.' + e.box),
      rua: e0 ? e0.rua : '', ruaNivel: e0 ? e0.rua + '.' + e0.nivel : '', box: e0 ? e0.box : '',
      pulmaoEnd: Array.from(s.endPul),
    });
  });
  lista.sort((a, b) => (a.enderecos[0] || 'zzz').localeCompare(b.enderecos[0] || 'zzz')
    || a.artigo.localeCompare(b.artigo) || a.cor.localeCompare(b.cor) || a.tam.localeCompare(b.tam));
  return { skus: lista, bloqueados: bloq };
}

/* ---------- foto para a tela ----------
   Compacta: cada SKU vira um array (colunas em `colunas`) para a foto ficar pequena. */
function montarSnapshot(res, fontes) {
  const cont = {}; STATUS.forEach((s) => { cont[s] = 0; });
  res.skus.forEach((s) => { cont[s.status]++; });
  const artigos = new Set(res.skus.map((s) => s.artigo));
  const aptosPk = new Set(res.skus.filter((s) => s.apto && s.status === 'Livre').map((s) => s.artigo));
  const endAptos = new Set();
  res.skus.forEach((s) => { if (s.apto) s.enderecos.forEach((e) => endAptos.add(e)); });
  const colunas = ['artigo', 'cor', 'tam', 'desc', 'fam', 'pul', 'pk', 'status', 'motivo', 'apto', 'enderecos', 'ruaNivel', 'box', 'pulmaoEnd'];
  return {
    gerado_em: new Date().toISOString(),
    fontes,                                   // { picking:{arquivo,em}, pulmao:{...}, analitico:{...} }
    totais: {
      artigos: artigos.size, artigos_aptos_picking: aptosPk.size, artigos_bloqueados: res.bloqueados.size,
      enderecos_aptos: endAptos.size, skus: res.skus.length, por_status: cont,
    },
    colunas,
    skus: res.skus.map((s) => [s.artigo, s.cor, s.tam, s.desc, s.fam, s.pul, s.pk, STATUS.indexOf(s.status), s.motivo,
      s.apto ? 1 : 0, s.enderecos.join(','), s.ruaNivel, s.box, s.pulmaoEnd.join(',')]),
  };
}

/* ---------- arquivos (.txt, .csv ou .zip) ---------- */
function lerArquivo(caminho) {
  let buf = fs.readFileSync(caminho);
  if (/\.zip$/i.test(caminho)) {
    const AdmZip = require('adm-zip');
    const e = new AdmZip(buf).getEntries().find((x) => !x.isDirectory && /\.(txt|csv)$/i.test(x.entryName));
    if (!e) throw new Error('nenhum .txt/.csv dentro de ' + caminho);
    buf = e.getData();
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { return new TextDecoder('windows-1252').decode(buf); }
}
function quandoDoArquivo(caminho) {
  const m = /(\d{4})-(\d\d)-(\d\d)\.(\d\d)(\d\d)(\d\d)/.exec(path.basename(caminho));
  if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toISOString();
  return new Date(fs.statSync(caminho).mtimeMs).toISOString();
}
function analiticoMaisNovo(pasta) {
  const cands = fs.readdirSync(pasta).filter((n) => /volume_pendente_leitura_analitico.*\.(csv|zip)$/i.test(n))
    .map((n) => ({ n, m: fs.statSync(path.join(pasta, n)).mtimeMs })).sort((a, b) => b.m - a.m);
  return cands.length ? path.join(pasta, cands[0].n) : null;
}

/* ---------- Supabase (REST, sem biblioteca) ---------- */
async function gravar(snapshot, env) {
  const url = env.INVENTARIO_URL, chaveApi = env.INVENTARIO_CHAVE;
  if (!url || !chaveApi || !env.INVENTARIO_EMAIL || !env.INVENTARIO_SENHA) throw new Error('faltam INVENTARIO_URL/CHAVE/EMAIL/SENHA no .env do robô');
  const login = await fetch(url + '/auth/v1/token?grant_type=password', {
    method: 'POST', headers: { apikey: chaveApi, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.INVENTARIO_EMAIL, password: env.INVENTARIO_SENHA }),
  });
  if (!login.ok) throw new Error('login no Supabase falhou: ' + login.status);
  const token = (await login.json()).access_token;
  const cab = { apikey: chaveApi, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' };
  // 1) foto atual (sempre a linha id = 1)
  let r = await fetch(url + '/rest/v1/distr_snapshot?on_conflict=id', { method: 'POST', headers: cab, body: JSON.stringify([{ id: 1, dados: snapshot, atualizado_em: snapshot.gerado_em }]) });
  if (!r.ok) throw new Error('gravar distr_snapshot: ' + r.status + ' ' + (await r.text()).slice(0, 300));
  // 2) histórico diário (só totais; a última rodada do dia fica)
  const dia = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  r = await fetch(url + '/rest/v1/distr_historico?on_conflict=dia', { method: 'POST', headers: cab, body: JSON.stringify([{ dia, totais: snapshot.totais, atualizado_em: snapshot.gerado_em }]) });
  if (!r.ok) throw new Error('gravar distr_historico: ' + r.status + ' ' + (await r.text()).slice(0, 300));
}

/* ---------- linha de comando ---------- */
async function principal() {
  const arg = (n) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : null; };
  const pasta = arg('pasta') || process.env.PASTA_QUERIES || '';
  const naPasta = (a) => (a && !/[\\/]/.test(a) && pasta ? path.join(pasta, a) : a);
  const arqPk = naPasta(arg('picking')), arqPul = naPasta(arg('pulmao'));
  const arqAna = naPasta(arg('analitico')) || (pasta ? analiticoMaisNovo(pasta) : null);
  if (!arqPk || !arqPul) throw new Error('informe --picking e --pulmao');

  const tPk = lerArquivo(arqPk), tPul = lerArquivo(arqPul), tAna = arqAna ? lerArquivo(arqAna) : '';
  if (tipoDoTexto(tPk) !== 'picking') throw new Error(path.basename(arqPk) + ' não é o relatório de picking');
  if (tipoDoTexto(tPul) !== 'pulmao') throw new Error(path.basename(arqPul) + ' não é o relatório de pulmão');
  if (arqAna && tipoDoTexto(tAna) !== 'analitico') throw new Error(path.basename(arqAna) + ' não é o analítico');

  const pk = lerPicking(tPk), pul = lerPulmao(tPul), ana = arqAna ? lerAnalitico(tAna) : new Map();
  if (pk.length < 100 || pul.length < 100) throw new Error(`arquivo curto demais (picking ${pk.length}, pulmão ${pul.length} linhas): não gravado`);
  const res = calcular(pk, pul, ana);
  const fonte = (a) => (a ? { arquivo: path.basename(a), em: quandoDoArquivo(a) } : null);
  const snap = montarSnapshot(res, { picking: fonte(arqPk), pulmao: fonte(arqPul), analitico: fonte(arqAna) });

  const t = snap.totais;
  console.log(`inventario: ${t.skus} cores/tam · ${t.artigos_aptos_picking} artigos aptos · ${t.artigos_bloqueados} bloqueados · ` +
    STATUS.map((s) => `${s} ${t.por_status[s]}`).join(' · ') + (arqAna ? '' : ' · SEM ANALÍTICO'));
  if (arg('saida')) { fs.writeFileSync(arg('saida'), JSON.stringify(snap)); console.log('foto salva em ' + arg('saida')); }
  if (process.argv.includes('--gravar')) {
    await gravar(snap, process.env);
    console.log('GRAVADO inventario DISTR (' + (JSON.stringify(snap).length / 1e6).toFixed(1) + ' MB)');
  } else console.log('TESTE: nada gravado (use --gravar)');
}

module.exports = { num, tipoDoTexto, lerPicking, lerPulmao, lerAnalitico, calcular, montarSnapshot, RUAS_PULMAO_NO_PICKING, STATUS };

if (require.main === module) principal().catch((e) => { console.log('ERRO: ' + e.message); process.exitCode = 1; });

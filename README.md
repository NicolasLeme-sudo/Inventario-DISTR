# Inventário DISTR

Diz quais artigos do picking da DISTR (EXTRE/AC190) podem ser inventariados agora.
Documentação completa: em preparação (vai substituir este arquivo).

## Fluxo
```
Robô GCI (PC do Nicolas, ciclo a cada 30 min: pulmão → picking → analítico)
  └─ node ingest.js --gravar            ← única regra de negócio
       └─ Supabase hfqkzhunflxjvuxrslcv · distr_snapshot (foto atual) + distr_historico (totais/dia)
```

## Arquivos
| Arquivo | Para quê |
|---|---|
| `ingest.js` | Lê os 3 relatórios, aplica as regras e grava a foto. Regras no topo do arquivo |
| `testes-ingest.js` | Testes da regra: `node testes-ingest.js` (rodar antes de cada push) |
| `esquema.sql` | Tabelas e RLS do Supabase (leitura: logados · escrita: só o robô) |
| `img/` | Logos Vulcabras para a tela (fase do site) |

## Rodar local (sem gravar)
```
npm install
node ingest.js --pasta "\\va\rede\Grupos\Jundiai\Departamental\INTERFAC\REC-GCI\Queries" --picking <arquivo> --pulmao <arquivo>
```
O robô faz `git pull` deste repositório antes de cada ciclo: o que entra na `main` vale no ciclo seguinte.

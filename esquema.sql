-- ============================================================================
-- Inventário DISTR · projeto próprio no Supabase: hfqkzhunflxjvuxrslcv
--   (organização "Inventário E-comm e DISTR", região ca-central-1, criado em 29/12/2026)
-- Prefixo distr_ mantido para deixar claro de onde vem cada tabela.
-- Leitura: qualquer usuário logado (@vulcabras.com).
-- Escrita: só o usuário do robô (robo.inventario@vulcabras.com).
-- ============================================================================

-- Foto atual: sempre uma linha (id = 1), substituída a cada ciclo do robô (30 min).
create table if not exists public.distr_snapshot (
  id            int primary key default 1 check (id = 1),
  dados         jsonb not null,
  atualizado_em timestamptz not null default now()
);

-- Histórico diário: só os totais (a última rodada do dia fica).
create table if not exists public.distr_historico (
  dia           date primary key,
  totais        jsonb not null,
  atualizado_em timestamptz not null default now()
);

alter table public.distr_snapshot  enable row level security;
alter table public.distr_historico enable row level security;

drop policy if exists "distr ler"           on public.distr_snapshot;
drop policy if exists "distr robo grava"    on public.distr_snapshot;
drop policy if exists "distr robo atualiza" on public.distr_snapshot;
create policy "distr ler"           on public.distr_snapshot for select to authenticated using (true);
create policy "distr robo grava"    on public.distr_snapshot for insert to authenticated with check ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com');
create policy "distr robo atualiza" on public.distr_snapshot for update to authenticated using ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com') with check ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com');

drop policy if exists "distr ler"           on public.distr_historico;
drop policy if exists "distr robo grava"    on public.distr_historico;
drop policy if exists "distr robo atualiza" on public.distr_historico;
create policy "distr ler"           on public.distr_historico for select to authenticated using (true);
create policy "distr robo grava"    on public.distr_historico for insert to authenticated with check ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com');
create policy "distr robo atualiza" on public.distr_historico for update to authenticated using ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com') with check ((auth.jwt() ->> 'email') = 'robo.inventario@vulcabras.com');

-- Fase 2 (ciclos de contagem) entra aqui quando for desenhada.

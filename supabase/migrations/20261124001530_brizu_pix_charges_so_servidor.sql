-- pix_charges: só o servidor escreve (falha crítica de cobrança).
--
-- Antes: a policy pix_charges_member_insert deixava QUALQUER membro da loja
-- inserir pela API pública (PostgREST) uma linha com status 'paid'. A criação de
-- Pix (createPixCharge -> retomarPixPagoSemAtivacao -> ativarPixPago) ativa o
-- plano a partir de um Pix pago ainda sem ativação, e brizu_pix_cobre_hoje conta
-- essas linhas: plano liberado sem pagamento. Provado no banco local com a conta
-- de teste (insert aceito com 201; linha apagada em seguida).
--
-- Todo o código que grava pix_charges usa o service_role (supabaseAdmin):
-- createPixCharge, webhook da Woovi, reconciliação. O painel só LÊ (assinaturas).
-- A leitura por membro (pix_charges_member_read) continua.

-- Migração inteira num ÚNICO comando (bloco DO): qualquer falha desfaz tudo,
-- com ou sem transação em volta (psql em autocommit incluído).
--
-- 1) Corte atômico, no mesmo comando (vale com ou sem transação em volta): trava
--    a tabela contra escritas (leitura segue), fecha a escrita pública e põe em
--    quarentena os Pix pagos ainda não ativados. Uma escrita em andamento termina
--    antes da trava (e a quarentena a vê) ou espera o fim deste comando e então
--    já esbarra no REVOKE. Nada escapa da varredura.
DO $migracao$
DECLARE
  _col text;
  _quem text;
BEGIN
  LOCK TABLE public.pix_charges IN SHARE ROW EXCLUSIVE MODE;

  DROP POLICY IF EXISTS pix_charges_member_insert ON public.pix_charges;
  REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.pix_charges FROM PUBLIC, anon, authenticated;

  -- REVOKE de tabela não remove permissão por COLUNA: revoga coluna a coluna.
  FOR _col IN
    SELECT attname FROM pg_attribute
     WHERE attrelid = 'public.pix_charges'::regclass AND attnum > 0 AND NOT attisdropped
  LOOP
    EXECUTE format(
      'REVOKE INSERT (%1$I), UPDATE (%1$I) ON public.pix_charges FROM PUBLIC, anon, authenticated',
      _col);
  END LOOP;

  -- Nenhum outro papel fora do servidor pode escrever, contando privilégio
  -- EFETIVO (herança de papéis, permissão por coluna, dono da tabela), não só a
  -- ACL explícita. Está NESTE bloco de propósito: a exceção desfaz o corte
  -- inteiro (nada fica aplicado pela metade, mesmo com o psql em autocommit).
  -- SET ROLE fica de fora: no Supabase, só papéis de infraestrutura
  -- (authenticator, supabase_storage_admin, supabase_realtime_admin; conferido no
  -- banco local) podem assumir service_role, e o authenticator só o faz com um
  -- JWT assinado como service_role — é o desenho da plataforma, não uma brecha.
  SELECT string_agg(x, ', ') INTO _quem FROM (
    select r.rolname || ':' || p.priv
      from pg_roles r
      cross join unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
     where r.rolname !~ '^pg_'
       and not r.rolsuper
       and r.rolname not in ('postgres', 'service_role', 'supabase_admin')
       and (has_table_privilege(r.oid, 'public.pix_charges', p.priv)
            or (p.priv in ('INSERT', 'UPDATE')
                and has_any_column_privilege(r.oid, 'public.pix_charges', p.priv)))
  ) AS t(x);
  IF _quem IS NOT NULL THEN
    RAISE EXCEPTION 'pix_charges ainda tem escrita fora do servidor: %', _quem;
  END IF;

  -- Quarentena: Pix "pago" ainda não ativado pode ter sido forjado. A
  -- reconciliação ativaria sozinha qualquer paid com ativado_em nulo, seja qual
  -- for o resultado gravado; e o servidor só grava ativacao_resultado junto com
  -- ativado_em (marcarAtivacao) ou em linha já ativada, então resultado preenchido
  -- com ativado_em nulo é sinal de forja. Vão para a fila manual já existente
  -- (conferir_manual), sem conceder nada. Depois de conferir na Woovi
  -- (docs/deploy/pre-voo.md, passo 1d), o Pix verdadeiro volta para a ativação
  -- automática limpando os dois campos:
  --   update public.pix_charges set ativado_em = null, ativacao_resultado = null,
  --          ativa_ate = null
  --    where id = '<id conferido>' and ativacao_resultado = 'conferir_manual';
  UPDATE public.pix_charges
     SET ativado_em = now(),
         ativacao_resultado = 'conferir_manual',
         updated_at = now()
   WHERE status = 'paid'
     AND ativado_em IS NULL;

  -- RLS ligada continua sendo a barreira (idempotente).
  ALTER TABLE public.pix_charges ENABLE ROW LEVEL SECURITY;

  -- 2) Por que a linha forjada, sozinha, não dá acesso: o acesso ao plano vem só de
  --    shops (private.brizu_plano_acesso não lê pix_charges; as colunas de plano de
  --    shops só mudam pelo servidor, gatilho trg_shops_privileged_columns). A única
  --    ponte de pix_charges para shops é ativarPixPago, que só roda com ativado_em
  --    nulo (agora em quarentena). Uma linha já ativada de fato antes desta migração
  --    aparece no passo 1d do pré-voo para conferência na Woovi.
  --
  --    "Pix em dia" (bloqueia a compra por cartão) só conta Pix cuja ativação o
  --    servidor decidiu por conta dele: as filas manuais (quarentena, estorno,
  --    vencido, plano inválido) não cobrem nada — um Pix forjado não trava o cartão.
  --    Não exige paid_at_confirmado: Pix legítimos antigos ficaram com false (padrão
  --    da 001400) e deixariam de cobrir. Uma linha forjada marcada como "aplicada"
  --    também não trava nada sozinha: pixEmDiaAte só consulta esta função quando
  --    shops já mostra plano ativo de origem Pix, e shops só o servidor altera.
  EXECUTE $ddl$
    CREATE OR REPLACE FUNCTION public.brizu_pix_cobre_hoje(_shop_id uuid)
     RETURNS boolean
     LANGUAGE sql
     STABLE SECURITY DEFINER
     SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $function$
      SELECT EXISTS (
        SELECT 1 FROM public.pix_charges pc
         WHERE pc.shop_id = _shop_id AND pc.status = 'paid'
           AND coalesce(pc.ativacao_resultado, '') NOT IN
                 ('conferir_manual', 'duplicado_manual', 'vencido_manual', 'plano_invalido_manual')
           AND coalesce(pc.paid_at, pc.updated_at) + CASE
                 WHEN pc.plan_code LIKE '%yearly' THEN interval '366 days'
                 WHEN pc.plan_code LIKE '%sixMonth' THEN interval '183 days'
                 WHEN pc.plan_code LIKE '%monthly' THEN interval '31 days'
               END > now()
      );
    $function$
  $ddl$;
END
$migracao$;

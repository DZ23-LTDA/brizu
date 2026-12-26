-- Desfaz a 20261124003272: devolve o montador e as funções da conta da 20261124003270 e tira o gatilho
-- (os agendado_por já preenchidos por ele ficam: são verdadeiros).
-- Volte o app ANTES (ele lê o formato novo {"comprovantes": [...]}).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_comprovante_pela_equipe(uuid);

CREATE OR REPLACE FUNCTION private.brizu_montar_comprovante(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a record;
  p record;
  v_loja text;
  v_servico text;
  v_cnpj text;
  v_razao text;
  v_fuso text;
BEGIN
  SELECT ap.id, ap.shop_id, ap.starts_at, ap.service_id
    INTO a
    FROM public.appointments ap
   WHERE ap.id = _appointment_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  -- o pagamento que recebeu dinheiro; entre vários, o MESMO critério do painel da loja
  -- (escolherPagamento, src/lib/financeiro/pagamento-agendamento.ts): recebido (pago, estornado em
  -- parte, contestado) antes de estornado; depois o criado por último; id para o desempate ser fixo
  SELECT cp.id, cp.amount_cents, cp.deposit_amount_cents, cp.method, cp.status, cp.paid_at,
         cp.created_at, cp.refunded_cents, cp.currency, cp.service_name
    INTO p
    FROM public.customer_payments cp
   WHERE cp.appointment_id = a.id
     AND cp.shop_id = a.shop_id
     AND cp.provider = 'STRIPE'
     AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
   ORDER BY (CASE WHEN cp.status = 'REFUNDED' THEN 1 ELSE 0 END),
            cp.created_at DESC,
            cp.id DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT s.name, s.cnpj, s.legal_name, s.timezone INTO v_loja, v_cnpj, v_razao, v_fuso FROM public.shops s WHERE s.id = a.shop_id;
  -- CNPJ: só o que parece CNPJ (14 caracteres, números ou letras), sem máscara
  v_cnpj := upper(regexp_replace(COALESCE(v_cnpj, ''), '[^0-9A-Za-z]', '', 'g'));
  IF v_cnpj !~ '^[0-9A-Z]{12}[0-9]{2}$' THEN
    v_cnpj := NULL;
  END IF;
  -- razão social e nome: sem CPF (MEI antigo); nome com CPF no meio vira o genérico
  v_razao := private.brizu_sem_cpf(v_razao);
  v_loja := COALESCE(private.brizu_sem_cpf(v_loja), 'Estabelecimento');
  -- fuso: só um nome que o banco conhece; senão São Paulo (o único que a loja aceita hoje)
  IF v_fuso IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = v_fuso) THEN
    v_fuso := 'America/Sao_Paulo';
  END IF;
  SELECT sv.name INTO v_servico FROM public.services sv WHERE sv.id = a.service_id;
  RETURN jsonb_strip_nulls(jsonb_build_object(
    'numero', upper(left(replace(p.id::text, '-', ''), 8)),
    'pago_em', COALESCE(p.paid_at, p.created_at),
    'valor_centavos', p.amount_cents,
    'tipo', CASE WHEN p.deposit_amount_cents IS NOT NULL THEN 'sinal' ELSE 'pagamento' END,
    'estornado_centavos', p.refunded_cents,
    'estado', CASE p.status
                WHEN 'PAID' THEN 'pago'
                WHEN 'PARTIALLY_REFUNDED' THEN 'estornado_em_parte'
                WHEN 'REFUNDED' THEN 'estornado'
                ELSE 'contestado'
              END,
    'metodo', p.method,
    'moeda', p.currency,
    'estabelecimento', v_loja,
    'servico', COALESCE(NULLIF(p.service_name, ''), v_servico),
    'horario', a.starts_at,
    'fuso', v_fuso,
    'cnpj', v_cnpj,
    'razao_social', v_razao
  ));
END;
$$;
CREATE OR REPLACE FUNCTION public.brizu_comprovante_do_sinal(_appointment_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a record;
BEGIN
  IF auth.uid() IS NULL OR _appointment_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT ap.client_id, ap.agendado_por
    INTO a
    FROM public.appointments ap
   WHERE ap.id = _appointment_id;
  IF NOT FOUND OR NOT public.eh_agendamento_do_usuario(a.client_id, a.agendado_por) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_montar_comprovante(_appointment_id);
END;
$$;
CREATE OR REPLACE FUNCTION public.brizu_agendamentos_com_comprovante(_ids uuid[])
RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(array_agg(DISTINCT ap.id), ARRAY[]::uuid[])
    FROM public.appointments ap
   WHERE auth.uid() IS NOT NULL
     AND ap.id = ANY (_ids[1:100])
     AND public.eh_agendamento_do_usuario(ap.client_id, ap.agendado_por)
     AND EXISTS (
       SELECT 1
         FROM public.customer_payments cp
        WHERE cp.appointment_id = ap.id
          AND cp.shop_id = ap.shop_id
          AND cp.provider = 'STRIPE'
          AND cp.status IN ('PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK')
     );
$$;

DROP FUNCTION IF EXISTS private.brizu_comprovantes_do_atendimento(uuid);
DROP TRIGGER IF EXISTS a1_brizu_agendado_por_da_conta ON public.appointments;
DROP FUNCTION IF EXISTS private.brizu_agendado_por_da_conta();

NOTIFY pgrst, 'reload schema';
COMMENT ON FUNCTION public.brizu_comprovante_do_sinal(uuid) IS
  'Comprovante do pagamento do sinal de UM agendamento da conta logada (posse por eh_agendamento_do_usuario), sem ids do provedor; NULL para inexistente, de outra conta ou sem pagamento (20261124003270).';

COMMIT;

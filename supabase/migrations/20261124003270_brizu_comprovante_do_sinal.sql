-- Comprovante do sinal pago, para a conta do cliente (R62, cliente final).
--
-- O cliente pagava o sinal e não tinha nada para guardar: a tela de retorno dizia "pago" e só.
-- customer_payments só é legível pela dona do estabelecimento (política "primary owner read"),
-- então o comprovante nasce de duas leituras por função, nunca por tabela aberta:
--   1. public.brizu_comprovante_do_sinal(_appointment_id) devolve o comprovante de UM agendamento
--      da conta logada, ou NULL. A posse é o predicado único eh_agendamento_do_usuario (ficha da
--      conta OU agendamento feito logado), conferido ANTES de qualquer leitura do pagamento.
--      NULL para "não existe", "não é seu" e "não tem pagamento": a mesma resposta, sem dizer qual.
--      Só devolve pagamento que recebeu dinheiro (PAID, PARTIALLY_REFUNDED, REFUNDED, CHARGEBACK);
--      o estorno aparece (valor e estado). NUNCA devolve ids do provedor (payment, charge, sessão,
--      link de pagamento) nem a taxa da plataforma;
--   2. public.brizu_agendamentos_com_comprovante(_ids uuid[]) diz quais, entre até 100 agendamentos
--      da conta, têm comprovante (para as listas mostrarem o botão sem uma leitura por cartão).
-- O número do comprovante é o início do identificador do pagamento (8 caracteres, maiúsculas):
-- não revela nada e o suporte acha o pagamento por ele.
-- Dados do estabelecimento: só o nome vem sempre; CNPJ (normalizado, 14 caracteres, pode ter letras) e
-- razão social (shops.legal_name) vêm só quando cadastrados, SEM linha vazia. A razão social de MEI
-- antiga traz o CPF da pessoa no fim ("MARIA DA SILVA 12345678901"): o banco tira o CPF do final (com ou
-- sem pontuação) antes de devolver; se sobrar CPF em qualquer outro lugar do nome, a razão social não sai.
-- A frase "não é nota fiscal" mora no app (src/lib/cliente/comprovante.ts), num lugar só.
-- Só authenticated executa (anon e PUBLIC não). Leitura: não grava nada.
-- Desfazer: docs/deploy/rollback/20261124003270-desfaz-comprovante-do-sinal.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Tira o CPF do FIM de um nome (a razão social de MEI antiga traz "NOME 12345678901"), com qualquer
-- pontuação ou espaço entre os grupos ("123.456.789-01", "123-456-789-01", "123/456/789-01",
-- "123 456 789 01"); se sobrar CPF em qualquer outro ponto do texto, devolve NULL (melhor não mostrar o
-- nome do que mostrar o CPF). Só espaço e pontuação ASCII são engolidos antes do CPF: letras com
-- acento ("JOSÉ") nunca são tocadas.
CREATE OR REPLACE FUNCTION private.brizu_sem_cpf(_texto text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN limpo ~ '[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{2}'
             THEN NULL
           ELSE NULLIF(btrim(limpo), '')
         END
    FROM (
      SELECT regexp_replace(COALESCE(_texto, ''),
               '[[:space:][:punct:]]*[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{3}[[:space:][:punct:]]{0,3}[0-9]{2}[[:space:][:punct:]]*$',
               '') AS limpo
    ) t
$$;
REVOKE ALL ON FUNCTION private.brizu_sem_cpf(text) FROM PUBLIC, anon, authenticated;

-- O MONTADOR: lê o pagamento e o estabelecimento de UM agendamento e devolve o comprovante. NÃO confere
-- posse: quem chama (a função da conta, aqui, ou a do convidado por token, em outra migração) prova antes.
-- Fica em private: nenhum papel do navegador executa.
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
REVOKE ALL ON FUNCTION private.brizu_montar_comprovante(uuid) FROM PUBLIC, anon, authenticated;

-- A função da CONTA: posse pelo predicado único, depois o montador.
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
COMMENT ON FUNCTION public.brizu_comprovante_do_sinal(uuid) IS
  'Comprovante do pagamento do sinal de UM agendamento da conta logada (posse por eh_agendamento_do_usuario), sem ids do provedor; NULL para inexistente, de outra conta ou sem pagamento (20261124003270).';
REVOKE ALL ON FUNCTION public.brizu_comprovante_do_sinal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_comprovante_do_sinal(uuid) TO authenticated;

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
COMMENT ON FUNCTION public.brizu_agendamentos_com_comprovante(uuid[]) IS
  'Quais, entre até 100 agendamentos da conta logada, têm comprovante de pagamento (20261124003270).';
REVOKE ALL ON FUNCTION public.brizu_agendamentos_com_comprovante(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_agendamentos_com_comprovante(uuid[]) TO authenticated;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_agendamentos_com_comprovante(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_comprovante_do_sinal(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_agendamentos_com_comprovante(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas nas funções do comprovante';
  END IF;
END $$;

COMMIT;

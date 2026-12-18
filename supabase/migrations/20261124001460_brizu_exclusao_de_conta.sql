-- Exclusão de conta pelo próprio app (Apple 5.1.1(v), Google Play "Account
-- deletion", LGPD art. 18 VI).
--
-- Fluxo (src/lib/exclusao-de-conta.functions.ts):
--  * conta de CLIENTE sem vínculos: apagada na hora (auth.admin.deleteUser). As
--    chaves para auth.users são CASCADE (perfil, papéis, push, passkeys) ou SET
--    NULL (o estabelecimento mantém o registro, sem o vínculo com a conta).
--  * conta com vínculo (dona de loja, equipe, profissional, assinatura, papel
--    de equipe/plataforma, concessão de assinatura): pedido PENDENTE,
--    concluído pela equipe em até 15 dias (prazo da LGPD). A conta segue ativa
--    no prazo (carência): o Auth não tem escrita condicional, e bloquear
--    automaticamente abria corridas entre o pedido e o ban.
--
-- Cada pedido fica registrado aqui — prova de que foi atendido. Só o servidor
-- (service_role) lê e grava; não há política para anon/authenticated.
-- O e-mail e o motivo só são guardados enquanto o pedido está aberto.

CREATE TABLE IF NOT EXISTS public.account_deletion_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- sem chave estrangeira: a conta deixa de existir quando o pedido é atendido
  user_id uuid NOT NULL,
  email text,
  tipo text NOT NULL CHECK (tipo IN ('imediata', 'pendente')),
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'concluida', 'cancelada')),
  motivo text,
  -- referência da desistência por escrito, gravada na mesma escrita que cancela
  desistencia text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CONSTRAINT account_deletion_requests_concluida_tem_data
    CHECK (status <> 'concluida' OR completed_at IS NOT NULL),
  CONSTRAINT account_deletion_requests_motivo_curto
    CHECK (motivo IS NULL OR length(motivo) <= 500),
  CONSTRAINT account_deletion_requests_desistencia_curta
    CHECK (desistencia IS NULL OR length(desistencia) <= 300),
  CONSTRAINT account_deletion_requests_cancelada_tem_desistencia
    CHECK (status <> 'cancelada' OR desistencia IS NOT NULL)
);

-- no máximo um pedido aberto por conta (repetir o pedido não duplica)
CREATE UNIQUE INDEX IF NOT EXISTS account_deletion_requests_um_pendente
  ON public.account_deletion_requests (user_id)
  WHERE status = 'pendente';

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.account_deletion_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.account_deletion_requests TO service_role;

COMMENT ON TABLE public.account_deletion_requests IS
  'Pedidos de exclusão de conta feitos no app (Apple 5.1.1(v), Google Play, LGPD art. 18). Só service_role.';

-- Registros da equipe (comanda aberta, campanha, movimento de caixa e de
-- estoque) apontavam para auth.users sem regra de exclusão (NO ACTION): apagar
-- a conta de quem já foi da equipe falhava. O registro é do estabelecimento e
-- fica (obrigação fiscal); só perde o vínculo com a pessoa (SET NULL).
-- As chaves são achadas pelo catálogo (não por nome presumido): toda chave da
-- coluna para auth.users é trocada. A migração PARA se a coluna não aceitar
-- nulo (SET NULL falharia na exclusão). NOT VALID + VALIDATE: troca sem varrer
-- a tabela sob trava forte (os dados já são válidos).
-- subscription_overrides.granted_by é NOT NULL (concessão feita por admin da
-- plataforma): continua NO ACTION e é vínculo que adia a exclusão no código.
DO $fks$
DECLARE
  _alvo record;
  _fk record;
  _nome text;
  _orfaos bigint;
BEGIN
  FOR _alvo IN
    SELECT * FROM (VALUES
      ('comandas', 'opened_by'),
      ('campaigns', 'created_by'),
      ('cash_movements', 'created_by'),
      ('stock_movements', 'created_by')
    ) AS v(tabela, coluna)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = format('public.%I', _alvo.tabela)::regclass
        AND attname = _alvo.coluna AND attnotnull
    ) THEN
      RAISE EXCEPTION 'exclusao_de_conta: %.% é NOT NULL; SET NULL falharia', _alvo.tabela, _alvo.coluna;
    END IF;

    FOR _fk IN
      SELECT c.conname
      FROM pg_constraint c
      JOIN pg_attribute a
        ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
      WHERE c.contype = 'f'
        AND c.conrelid = format('public.%I', _alvo.tabela)::regclass
        AND c.confrelid = 'auth.users'::regclass
        AND a.attname = _alvo.coluna
        -- só chave de UMA coluna (uma composta não é trocada em silêncio)
        AND array_length(c.conkey, 1) = 1
    LOOP
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', _alvo.tabela, _fk.conname);
    END LOOP;

    -- linha que aponta para usuário inexistente faria o VALIDATE falhar no meio:
    -- para antes, com a contagem
    EXECUTE format(
      'SELECT count(*) FROM public.%I t WHERE t.%I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = t.%I)',
      _alvo.tabela, _alvo.coluna, _alvo.coluna
    ) INTO _orfaos;
    IF _orfaos > 0 THEN
      RAISE EXCEPTION 'exclusao_de_conta: %.% tem % linha(s) apontando para usuário inexistente', _alvo.tabela, _alvo.coluna, _orfaos;
    END IF;

    -- nome próprio: não colide com outra chave da coluna (para outra tabela)
    _nome := format('%s_%s_auth_users_fkey', _alvo.tabela, _alvo.coluna);
    EXECUTE format(
      'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES auth.users(id) ON DELETE SET NULL NOT VALID',
      _alvo.tabela, _nome, _alvo.coluna
    );
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', _alvo.tabela, _nome);
  END LOOP;
END $fks$;

-- ---------------------------------------------------------------------------
-- Exclusão ATÔMICA: decidir e apagar na mesma transação.
-- Ordem de travas IGUAL nas duas funções (sem deadlock): primeiro o pedido,
-- depois a linha do usuário em auth.users (FOR UPDATE). Qualquer INSERT que
-- aponte para o usuário (shop_members, shops, professionals, assinaturas...)
-- precisa de FOR KEY SHARE nessa linha: ou terminou antes (e a checagem vê o
-- vínculo), ou espera e falha depois da exclusão. Não há janela entre
-- "conferir vínculos" e "apagar". Apagar a linha de auth.users leva junto, em
-- cascata, sessões, refresh tokens, perfil, papéis, equipe e passkeys.

-- Cliente sem vínculo: apaga a conta e fecha o pedido.
--   'excluida'  apagou (ou já estava apagada) e fechou o pedido;
--   'vinculo'   tem vínculo: nada apagado, pedido segue pendente;
--   outro       o pedido não está pendente (cancelado/concluído): nada apagado.
CREATE OR REPLACE FUNCTION public.excluir_conta_de_cliente(_user_id uuid, _pedido_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _status text;
BEGIN
  SELECT status INTO _status
    FROM public.account_deletion_requests
   WHERE id = _pedido_id AND user_id = _user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF _status <> 'pendente' THEN
    RETURN _status;
  END IF;

  PERFORM 1 FROM auth.users WHERE id = _user_id FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shops WHERE owner_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.shop_members WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.professionals WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.stripe_subscriptions WHERE user_id = _user_id)
       OR EXISTS (SELECT 1 FROM public.subscription_overrides WHERE granted_by = _user_id)
       OR EXISTS (
         SELECT 1 FROM public.user_roles
         WHERE user_id = _user_id AND role::text NOT IN ('customer', 'user')
       )
    THEN
      RETURN 'vinculo';
    END IF;
    DELETE FROM auth.users WHERE id = _user_id;
  END IF;

  -- conta apagada (agora ou antes): fecha o pedido sem dado pessoal
  UPDATE public.account_deletion_requests
     SET status = 'concluida', completed_at = now(), email = NULL, motivo = NULL
   WHERE id = _pedido_id;
  RETURN 'excluida';
END;
$function$;

-- Conclusão pela equipe (/platform/exclusoes): a própria função apaga a conta,
-- com as pré-condições do roteiro verificadas no banco, e grava a auditoria
-- NA MESMA TRANSAÇÃO (não há exclusão sem registro de quem a fez):
--   'loja'        ainda é dona de loja (transferir ou encerrar antes; as
--                 cobranças Pix/Woovi são por loja e saem com ela);
--   'assinatura'  alguma assinatura Stripe que NÃO está em estado final
--                 (canceled / incomplete_expired). Só o estado final, que vem
--                 do webhook do próprio Stripe e não volta atrás, libera: o
--                 espelho local de assinatura encerrada pode sair em cascata
--                 sem deixar cobrança órfã. 'Cancelar no fim do período' não
--                 basta (o espelho pode estar atrasado ou o cancelamento ser
--                 revertido no portal);
--   'concessao'   concedeu assinatura como admin (coluna obrigatória);
--   'concluida'   apagou (ou já estava apagada), fechou o pedido e auditou;
--   outro status  o pedido já não estava pendente (nada mudou).
CREATE OR REPLACE FUNCTION public.concluir_pedido_de_exclusao(
  _pedido_id uuid,
  _ator uuid,
  _ator_email text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _user uuid;
  _status text;
BEGIN
  SELECT user_id, status INTO _user, _status
    FROM public.account_deletion_requests WHERE id = _pedido_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF _status <> 'pendente' THEN
    RETURN _status;
  END IF;

  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM public.shops WHERE owner_id = _user) THEN
      RETURN 'loja';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.stripe_subscriptions
      WHERE user_id = _user
        AND status NOT IN ('canceled', 'incomplete_expired')
    ) THEN
      RETURN 'assinatura';
    END IF;
    IF EXISTS (SELECT 1 FROM public.subscription_overrides WHERE granted_by = _user) THEN
      RETURN 'concessao';
    END IF;
    DELETE FROM auth.users WHERE id = _user;
  END IF;

  UPDATE public.account_deletion_requests
     SET status = 'concluida', completed_at = now(), email = NULL, motivo = NULL
   WHERE id = _pedido_id;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, target_user_id, metadata)
  VALUES (
    'account_deletion.completed', _ator, _ator_email, _user,
    jsonb_build_object('pedido_id', _pedido_id)
  );
  RETURN 'concluida';
END;
$function$;

-- versão anterior (sem o ator), criada antes nesta mesma migração em bancos de teste
DROP FUNCTION IF EXISTS public.concluir_pedido_de_exclusao(uuid);

REVOKE ALL ON FUNCTION public.excluir_conta_de_cliente(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.excluir_conta_de_cliente(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text) TO service_role;

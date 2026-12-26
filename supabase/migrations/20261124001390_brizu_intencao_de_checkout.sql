-- Intenção de checkout: no máximo UMA sessão da Stripe por loja e ambiente — a
-- mesma para o checkout da tela e o da API, para qualquer plano (dois checkouts
-- simultâneos da loja disputam a mesma chave de idempotência; trocar de plano
-- expira a sessão aberta). Usuário, preço e caminho ficam os do PRIMEIRO pedido (o upsert ignora duplicados);
-- o plano/usuário de cada sessão fica nos metadados da própria sessão Stripe.
--
-- Por quê (auditorias Codex/Qwen, 2026-11-25): o checkout passou a ser só pela
-- Stripe (cartão + Pix Automático). Se a resposta da Stripe se perde e o
-- cliente tenta de novo, a nova tentativa precisa devolver a MESMA sessão — senão
-- o cliente pode concluir duas assinaturas. Procurar "sessões abertas" na conta
-- inteira não é confiável; aqui a sessão fica registrada por intenção.
--
-- Uso (src/lib/billing/pix-automatico.ts): reservar a intenção (devolve id e a
-- sessão já gravada, se houver); a chave de idempotência da Stripe é derivada do
-- id + rodada da intenção (estável entre tentativas); depois de criada, a sessão
-- é gravada. Sessão concluída/expirada: nova rodada (nova chave).
CREATE TABLE IF NOT EXISTS public.brizu_checkout_intencoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  price_id text NOT NULL,
  caminho text NOT NULL CHECK (caminho IN ('app', 'api')),
  -- ambiente da Stripe (sessão de um ambiente não existe no outro)
  ambiente text NOT NULL DEFAULT 'live' CHECK (ambiente IN ('live', 'sandbox')),
  rodada integer NOT NULL DEFAULT 1,
  session_id text,
  session_url text,
  -- trava curta de criação: só uma requisição por loja chama a Stripe por vez
  criando_ate timestamptz,
  -- quem segura a trava (cada requisição tem o seu): só ele solta ou avança
  criando_dono uuid,
  criada_em timestamptz NOT NULL DEFAULT now(),
  atualizada_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, ambiente)
);
COMMENT ON TABLE public.brizu_checkout_intencoes IS
  'No máximo uma sessão de checkout da Stripe por loja e ambiente (tela e API compartilham): nova tentativa reaproveita a mesma sessão. Só o servidor.';
ALTER TABLE public.brizu_checkout_intencoes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.brizu_checkout_intencoes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brizu_checkout_intencoes TO service_role;

-- Toma a criação da sessão desta rodada: só passa se ninguém estiver criando
-- (ou a trava de outro venceu) e se a rodada ainda não tem sessão gravada.
-- Serializa as requisições concorrentes da mesma loja: duas nunca chamam a
-- Stripe ao mesmo tempo com a mesma chave.
CREATE OR REPLACE FUNCTION public.brizu_tomar_criacao_checkout(
  _id uuid,
  _rodada integer,
  _dono uuid
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  WITH t AS (
    UPDATE public.brizu_checkout_intencoes
       -- 5 min cobre duas chamadas à Stripe com as retentativas do SDK
       SET criando_ate = now() + interval '5 minutes',
           criando_dono = _dono
     WHERE id = _id
       AND rodada = _rodada
       AND session_id IS NULL
       AND (criando_ate IS NULL OR criando_ate < now())
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM t);
$$;
REVOKE ALL ON FUNCTION public.brizu_tomar_criacao_checkout(uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_tomar_criacao_checkout(uuid, integer, uuid) TO service_role;

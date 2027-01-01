-- Reserva de idempotência das rotas /api: DONO estável e RELÓGIO DO BANCO.
--
-- O app reserva a chave com um INSERT na PK de idempotency_keys, gravando em
-- reserva_dono um identificador aleatório que é a posse da reserva (não muda
-- enquanto o mesmo processo é o dono). created_at (DEFAULT now()) passa a ser só
-- a hora da última renovação. Separar posse de tempo importa: se a resposta de
-- uma renovação se perder, a próxima renovação ainda acha o dono (antes, a posse
-- era o próprio created_at e uma resposta perdida fazia o dono vivo "sumir").
--
-- Duas funções, cada uma num comando só e com o relógio do banco (nunca o do
-- servidor do app, que pode divergir entre instâncias):
--   * renovar: o dono, ainda executando, empurra created_at para agora;
--   * retomar: outra requisição assume (novo dono) uma reserva SEM resposta
--     cujo dono parou de renovar há mais que o prazo (processo morreu).
-- Só o servidor (service_role) chama: o app usa o cliente admin.

ALTER TABLE public.idempotency_keys ADD COLUMN IF NOT EXISTS reserva_dono uuid;

COMMENT ON COLUMN public.idempotency_keys.reserva_dono IS
  'Posse da reserva de idempotência (rotas /api): só o dono renova, grava a resposta ou solta a reserva. NULL em linhas de outros usos (deduplicação de webhooks).';

DROP FUNCTION IF EXISTS public.brizu_idempotencia_renovar(text, timestamptz);
DROP FUNCTION IF EXISTS public.brizu_idempotencia_retomar(text, integer);

CREATE OR REPLACE FUNCTION public.brizu_idempotencia_renovar(_key text, _dono uuid)
RETURNS timestamptz
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  UPDATE public.idempotency_keys
     SET created_at = clock_timestamp()
   WHERE key = _key
     AND reserva_dono = _dono
     AND response_status IS NULL
  RETURNING created_at;
$$;

CREATE OR REPLACE FUNCTION public.brizu_idempotencia_retomar(
  _key text,
  _novo_dono uuid,
  _prazo_segundos integer
)
RETURNS timestamptz
LANGUAGE sql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  UPDATE public.idempotency_keys
     SET reserva_dono = _novo_dono,
         created_at = clock_timestamp()
   WHERE key = _key
     AND response_status IS NULL
     AND _novo_dono IS NOT NULL
     AND _prazo_segundos > 0
     AND created_at < clock_timestamp() - make_interval(secs => _prazo_segundos)
  RETURNING created_at;
$$;

REVOKE ALL ON FUNCTION public.brizu_idempotencia_renovar(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_idempotencia_retomar(text, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_idempotencia_renovar(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_idempotencia_retomar(text, uuid, integer) TO service_role;

COMMENT ON FUNCTION public.brizu_idempotencia_renovar(text, uuid) IS
  'Renova (relógio do banco) a reserva de idempotência do dono; NULL se a reserva não é mais dele ou já tem resposta.';
COMMENT ON FUNCTION public.brizu_idempotencia_retomar(text, uuid, integer) IS
  'Passa a um novo dono uma reserva de idempotência sem resposta e sem renovação há mais que o prazo; NULL se ainda está viva ou já respondida.';

-- Rollback da 20261124003152 (busca de conta por e-mail).
-- Ordem: primeiro volte o app para uma versão que varre o Auth com listUsers (acesso à loja,
-- recuperação do dono, reivindicação e acesso do profissional); senão esses quatro caminhos dão erro
-- enquanto a função não existe. Nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP FUNCTION IF EXISTS public.brizu_conta_por_email(text);

COMMIT;

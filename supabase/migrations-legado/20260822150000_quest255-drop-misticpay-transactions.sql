-- quest255 — remoção definitiva do MisticPay (schema)
--
-- O MisticPay saiu do projeto (PIX=Woovi/OpenPix, Cartão=Stripe). A quest239 já
-- travou a tabela `misticpay_transactions` contra escrita e removeu o código do
-- provedor, mas a TABELA continuava existindo (aparece nos tipos gerados do
-- Supabase de Barber e Beleza). Em produção ela está com 0 linhas.
--
-- Este passo dropa a tabela para que "MisticPay removido" seja verdade também no
-- schema. Guardado: só dropa se estiver vazia — se alguém a tiver repovoado, a
-- migration FALHA em vez de destruir dado (regra: nunca perder dado real).

DO $$
DECLARE _n bigint;
BEGIN
  IF to_regclass('public.misticpay_transactions') IS NULL THEN
    RAISE NOTICE 'misticpay_transactions já não existe — nada a fazer';
    RETURN;
  END IF;

  EXECUTE 'SELECT count(*) FROM public.misticpay_transactions' INTO _n;
  IF _n <> 0 THEN
    RAISE EXCEPTION 'misticpay_transactions tem % linha(s) — abortando o DROP para não perder dado', _n;
  END IF;

  DROP TABLE public.misticpay_transactions CASCADE;
  RAISE NOTICE 'misticpay_transactions removida (estava vazia)';
END $$;

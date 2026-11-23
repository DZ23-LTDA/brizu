-- Migration 239: MisticPay aposentado.
--
-- Arquitetura oficial: PIX = Woovi/OpenPix, cartao = Stripe, MisticPay REMOVIDO.
-- O codigo do provider saiu nesta mesma entrega (cliente HTTP, webhook publico,
-- ferramenta da Sofia, checkout e reconciliacao).
--
-- A TABELA FICA. Registro historico nao se destroi por conveniencia — e ela
-- esta vazia hoje (0 linhas), entao manter nao custa nada. O que aposenta de
-- verdade e tirar a escrita: sem INSERT/UPDATE/DELETE nenhum caminho novo
-- consegue voltar a alimenta-la, e tudo que ja existisse continua legivel.
--
-- As tres migracoes que criaram/alteraram a tabela ficam intactas: sao
-- historico ja aplicado, e reescrever migracao aplicada quebra a paridade com
-- o banco implantado.

COMMENT ON TABLE public.misticpay_transactions IS
  'DESATIVADA em 2026-08: MisticPay foi aposentado. Mantida somente para leitura/auditoria. PIX agora e Woovi (public.pix_charges).';

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.misticpay_transactions
  FROM anon, authenticated, service_role;

-- Leitura permanece para quem ja tinha, junto com a RLS e os indices.
GRANT SELECT ON public.misticpay_transactions TO authenticated, service_role;

-- Volta a leitura da tabela inteira. ATENÇÃO: o cliente volta a ler pela API a anotação interna do horário.
BEGIN;

-- tira os GRANTs por coluna antes, para não sobrar permissão repetida
REVOKE SELECT ON TABLE public.appointments FROM authenticated;
GRANT SELECT ON TABLE public.appointments TO authenticated;

COMMIT;

-- O CNPJ do estabelecimento é conferido também no banco (R66).
--
-- As telas e o servidor já conferem (src/lib/comum/cnpj.ts), mas quem gerencia o estabelecimento podia gravar
-- shops.cnpj torto direto pela API, e ele sairia no cupom e na nota.
--
--  - a mesma regra da tela, inclusive o CNPJ novo, com letras. As duas passam pela mesma lista de casos
--    (tests/fixtures/cnpjs.json);
--  - vazio continua valendo como "sem CNPJ";
--  - só confere quando o CNPJ muda: cadastro antigo inválido não trava outra edição. Pôr ou tirar a máscara não é mudar.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- Os dígitos são conferidos por private.brizu_documento_do_responsavel (20261124003340), que ignora qualquer outro
-- caractere. Aqui, só os da máscara passam: "11.222.333/0001-81!" é erro de digitação. Os espaços são os do \s da tela,
-- um a um, e a ordem é "C": o [:space:] e os intervalos daqui mudam com o idioma do servidor, e o CNPJ colado de um PDF traz o U+00A0.
CREATE FUNCTION private.brizu_cnpj_valido(_cnpj text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path TO 'pg_catalog'
  AS $$
  SELECT coalesce(_cnpj COLLATE "C" ~ '^[0-9A-Za-z./ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff-]*$'
                  AND private.brizu_documento_do_responsavel(_cnpj COLLATE "C") LIKE 'cnpj:%', false);
$$;
REVOKE ALL ON FUNCTION private.brizu_cnpj_valido(text) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_shops_confere_cnpj() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_novo text := regexp_replace(upper(coalesce(NEW.cnpj, '') COLLATE "C"), '[^0-9A-Z]', '', 'g');
BEGIN
  IF coalesce(NEW.cnpj, '') COLLATE "C" ~ '^[ \t\n\v\f\r\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*$'
     OR private.brizu_cnpj_valido(NEW.cnpj) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- o app antigo regrava o CNPJ, já sem a máscara, junto com os outros campos
    IF NEW.cnpj IS NOT DISTINCT FROM OLD.cnpj
       OR (v_novo <> '' AND NEW.cnpj = v_novo AND v_novo = regexp_replace(upper(OLD.cnpj COLLATE "C"), '[^0-9A-Z]', '', 'g')) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'CNPJ inválido. Confira os 14 caracteres (números, ou letras e números no CNPJ novo).'
    USING ERRCODE = '23514';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_shops_confere_cnpj() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER brizu_shops_cnpj_valido BEFORE INSERT OR UPDATE OF cnpj ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_shops_confere_cnpj();
COMMIT;

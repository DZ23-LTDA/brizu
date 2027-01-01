-- Desfaz a 20261124003383: "baixar meus dados" perde só os trechos que ela pôs, e a função das oito
-- fontes sai. REABRE a falha: o arquivo deixa de trazer faltas, comandas, cupons, prêmios, indicações,
-- interesses pela vitrine, campanhas e comprovantes, sem avisar. Nenhum dado é apagado.
--
-- Como rodar: psql -v ON_ERROR_STOP=1 -f <este arquivo>, como postgres.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TEMP TABLE trechos (n integer, de text, para text) ON COMMIT DROP;
INSERT INTO trechos VALUES
  (1, $t$        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))
      || (SELECT pg_catalog.jsonb_object_agg(x.secao, pg_catalog.jsonb_array_length(x.linhas)) FROM pg_catalog.jsonb_each(v_oito) AS x (secao, linhas))),$t$,
   $t$        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),$t$),
  (2, $t$    'pedidos_lgpd', v_pedidos_lgpd) || v_oito;$t$,
   $t$    'pedidos_lgpd', v_pedidos_lgpd);$t$),
  (3, $t$          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Anotações da equipe nas faltas, nas comandas e nos resgates',
          'motivo', 'O que a equipe escreveu para uso interno sobre uma falta (inclusive o motivo de registrar ou desfazer), uma comanda ou um prêmio.',
          'como_pedir', 'Peça ao estabelecimento, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'A outra pessoa de cada indicação',
          'motivo', 'Quem você indicou e quem indicou você: é dado de outra pessoa.'),
        pg_catalog.jsonb_build_object('categoria', 'Dados técnicos do interesse pela vitrine e dos envios',
          'motivo', 'O endereço de campanha e os códigos da visita guardados com o interesse pela vitrine, e a mensagem de erro de um envio que falhou. O e-mail de outra pessoa que pagou por você também não aparece.',
          'como_pedir', 'Peça ao Brizu, pelo contato em "contato_brizu".'),$t$,
   $t$          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),$t$),
  (4, $t$        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.',
        'faltas', 'Horários em que o estabelecimento registrou que você não foi: valor cobrado, se houve contestação ou devolução e se a falta foi desfeita.',
        'comandas', 'O que foi consumido e pago em cada atendimento: itens, desconto, total, forma de pagamento e datas. O horário pode ser de alguém que você agenda pela sua ficha.',
        'cupons', 'Cupons de desconto que você usou, com o valor descontado.',
        'premios_resgatados', 'Prêmios que você trocou por pontos ou por dinheiro de volta (cashback).',
        'indicacoes', 'Indicações que você fez ("voce_indicou"), com o seu código e a recompensa, e as que trouxeram você ("voce_foi_indicado").',
        'interesses_pela_vitrine', 'Quando você demonstrou interesse por um estabelecimento na busca do Brizu: cidade, serviço e situação. "pontuacao" é uma nota calculada pelo sistema que estima a chance de você agendar.',
        'campanhas_recebidas', 'Mensagens de divulgação enviadas a você pelos estabelecimentos: o texto, a data e se chegou.',
        'comprovantes_por_email', 'Comprovantes de pagamento enviados por e-mail: valor, situação e datas.'
        /* [encaixe:explicacao] */),$t$,
   $t$        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'),$t$),
  (5, $t$   WHERE p.user_id = _user_id;

  v_oito := private.brizu_exportar_oito_fontes(_user_id, v_fichas);
  /* [encaixe:secao] */
$t$,
   $t$   WHERE p.user_id = _user_id;
$t$),
  (6, $t$  v_arquivo jsonb;
  v_oito jsonb;$t$,
   $t$  v_arquivo jsonb;$t$);
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.exportar_dados_do_titular(uuid,text,text)'::regprocedure);
  t record;
BEGIN
  FOR t IN SELECT * FROM trechos ORDER BY n LOOP
    IF (length(v_def) - length(replace(v_def, t.de, ''))) / length(t.de) <> 1 THEN
      RAISE EXCEPTION 'volta da 3383: o trecho % não está uma única vez em exportar_dados_do_titular', t.n;
    END IF;
    v_def := replace(v_def, t.de, t.para);
  END LOOP;
  EXECUTE v_def;
END $$;

DROP FUNCTION private.brizu_exportar_oito_fontes(uuid, uuid[]);

NOTIFY pgrst, 'reload schema';
COMMIT;

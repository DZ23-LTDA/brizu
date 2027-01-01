/**
 * A lista fechada de roteiros .sh que o scripts/test-db-local.mjs roda, cada um
 * com a LINHA FINAL DE SUCESSO que ele imprime quando termina de verdade.
 *
 * O código de saída sozinho não prova que o roteiro chegou ao fim: no Git Bash,
 * um sh que morre por falha fatal do cygwin ("couldn't create signal pipe",
 * "child_copy ... failed") pode devolver 0 no meio da prova. Por isso um .sh
 * só passa com saída 0 E com a sua linha final na saída (stdout ou stderr; a
 * linha pode vir de um RAISE NOTICE do psql, com o prefixo "NOTICE:").
 *
 * Roteiro novo: entra aqui (revisado), com o começo exato da linha que ele
 * imprime por último quando tudo deu certo, sem a parte variável (contagens e
 * tempos). tests/unit/roteiros-sh.test.ts confere que a lista bate com os .sh
 * de tests/sql e que cada linha está, literal, no próprio roteiro.
 */
export const SH_PERMITIDOS = new Map([
  ["tests/sql/acl-corte-espelha-migracoes.sh", "OK: roteiro de corte espelha as migrações"],
  ["tests/sql/alvo-do-banco-recusas.sh", "ok: alvo do banco recusa o que não é descartável"],
  ["tests/sql/assistente-publicar-concorrencia.sh", "ok: assistente publicar concorrência"],
  // folga semanal: lançamentos iguais juntos e reserva em andamento (20261124003180)
  ["tests/sql/bloqueio-semanal-concorrencia.sh", "ok: bloqueio semanal concorrência"],
  ["tests/sql/brizu-feriados-concorrencia.sh", "ok: feriados concorrência"],
  ["tests/sql/cadastro-marca-concorrencia.sh", "ok: marca de cadastro concorrência"],
  // sangria e fechamento do caixa ao mesmo tempo (20261124003372)
  ["tests/sql/caixa-concorrencia.sh", "ok: caixa concorrência"],
  // dois estabelecimentos na última vaga do destaque (20261124003640)
  ["tests/sql/destaque-vaga-concorrencia.sh", "ok: destaque vaga concorrência"],
  // o desfazer do destaque é tudo ou nada
  ["tests/sql/destaque-desfazer-atomico.sh", "ok: destaque desfazer atômico"],
  ["tests/sql/checkin-janela-concorrencia.sh", "ok: check-in janela concorrência"],
  // duas respostas do cadastro ao mesmo tempo (20261124003770)
  ["tests/sql/primeiras-respostas-concorrencia.sh", "ok: primeiras respostas concorrência"],
  // dois códigos de quem indicou ao mesmo tempo (20261124003760)
  [
    "tests/sql/indicacao-entre-estabelecimentos-concorrencia.sh",
    "ok: indicação entre estabelecimentos concorrência",
  ],
  // dois pedidos juntos na lista de espera (20261124003590)
  ["tests/sql/cliente-na-fila-concorrencia.sh", "ok: cliente na fila concorrência"],
  ["tests/sql/cliente-remarca-concorrencia.sh", "ok: remarca concorrência"],
  ["tests/sql/conciliacao-das-fichas-trava.sh", "OK: conciliação das fichas sob concorrência"],
  // a sessão de checkout sendo gravada durante a troca de dona (20261124003327)
  [
    "tests/sql/cobranca-da-dona-anterior-concorrencia.sh",
    "ok: cobrança da dona anterior concorrência",
  ],
  // duas conclusões do mesmo pacote; pagar e desfazer juntos (20261124003179)
  // criar a comissão pedida enquanto o atendimento é desfeito, e dois cliques (20261124003516)
  [
    "tests/sql/atendimento-sem-comissao-concorrencia.sh",
    "ok: atendimento sem comissão concorrência",
  ],
  // desfazer a conclusão contra pagar e contra corrigir (20261124003532)
  [
    "tests/sql/comissao-de-atendimento-desfeito-concorrencia.sh",
    "ok: comissão de atendimento desfeito concorrência",
  ],
  // questionar, responder e corrigir a comissão contra anonimizar a ficha (20261124003589)
  ["tests/sql/texto-da-comissao-some-concorrencia.sh", "ok: texto da comissão some concorrência"],
  // desfazer a conclusão pelo botão contra fechar comanda, pagar comissão, gastar pontos e dois toques (20261124003540)
  ["tests/sql/desfazer-conclusao-concorrencia.sh", "ok: desfazer conclusão concorrência"],
  // fechar e marcar juntos, dois fechamentos, dois "dizer quem fez" (20261124003558)
  ["tests/sql/quem-fez-concorrencia.sh", "ok: quem fez concorrência"],
  ["tests/sql/comissao-de-pacote-concorrencia.sh", "ok: comissão de pacote concorrência"],
  ["tests/sql/comissoes-pagar-concorrencia.sh", "ok: comissões concorrência"],
  // dois toques e duas abas devolvendo a mesma mensalidade (20261124003470)
  [
    "tests/sql/devolucao-de-mensalidade-concorrencia.sh",
    "ok: devolução de mensalidade concorrência",
  ],
  // devolver no balcão, desfazer, fechar o caixa e reabrir a comanda ao mesmo tempo (20261124003161)
  ["tests/sql/devolver-no-balcao-concorrencia.sh", "ok: devolver no balcão concorrência"],
  // o teto de cinco por hora com pedidos simultâneos (20261124003598)
  [
    "tests/sql/exportar-para-o-contador-concorrencia.sh",
    "ok: exportar para o contador concorrência",
  ],
  // a mesma planilha duas vezes, e desfazer com horário, análise ou contato nascendo (20261124003597 e 003530)
  ["tests/sql/importar-clientes-concorrencia.sh", "ok: importar clientes concorrência"],
  // dois pedidos, duas rotinas e a resposta atrasada da mesma nota fiscal, o mesmo no cancelamento, e a marca "resolvi fora"
  // contra o pedido e a rotina (20261124003601, 20261124003604 e 20261124003606, R66)
  ["tests/sql/nota-da-comanda-concorrencia.sh", "ok: nota da comanda concorrência"],
  ["tests/sql/entrega-da-nota-conexoes.sh", "ok: entrega da nota, conexões"],
  // dois resgates e uma revogação ao mesmo tempo na mesma loja (20261124003321, R64-A)
  ["tests/sql/convite-de-posse-concorrencia.sh", "ok: convite de posse concorrência"],
  // a marca do gancho não passa de um pedido para o outro na mesma conexão (20261124003453)
  [
    "tests/sql/marca-do-suporte-entre-pedidos.sh",
    "ok: a marca do suporte vale só no pedido em que o gancho conferiu",
  ],
  // papel ganho no meio do login por código do WhatsApp (20261124003377)
  [
    "tests/sql/papel-durante-o-login-concorrencia.sh",
    "ok: papel ganho durante o login é visto, e o login recusa",
  ],
  // dois códigos do mesmo número parado ao mesmo tempo (20261124003378)
  [
    "tests/sql/conta-parada-concorrencia.sh",
    "ok: dois códigos ao mesmo tempo guardam a conta parada uma vez só",
  ],
  // duas remoções de chave ao mesmo tempo, sem outro meio de entrar (20261124003414)
  [
    "tests/sql/ultima-chave-concorrencia.sh",
    "ok: duas remoções ao mesmo tempo deixam a última chave de acesso",
  ],
  // "não fui eu" no mesmo instante da troca do e-mail (20261124003445)
  [
    "tests/sql/resgate-concorrencia.sh",
    "ok: cancelar e trocar nunca passam os dois; duas confirmações juntas valem uma",
  ],
  // a senha do invasor que já estava no Auth quando o e-mail novo entrou (20261124003572)
  [
    "tests/sql/conclusao-do-email-concorrencia.sh",
    "ok: a senha que já estava em andamento é recusada depois do primeiro e-mail e do resgate",
  ],
  // a entrada com a senha roubada no instante em que a dona abre o link do e-mail (20261124003577)
  [
    "tests/sql/recuperacao-pelo-email-concorrencia.sh",
    "ok: a entrada com a senha no instante do link do e-mail não fica na conta, nas duas ordens",
  ],
  // o pedido para entrar sem o aplicativo, e a senha, o e-mail ou o telefone no mesmo instante (20261124003538)
  [
    "tests/sql/saida-do-fator-concorrencia.sh",
    "ok: nada muda na conta no instante do pedido, e concluir e cancelar juntos valem um só",
  ],
  // dois "este e-mail não é meu", e a entrada no mesmo instante (20261124003447)
  [
    "tests/sql/segunda-barreira-concorrencia.sh",
    "ok: o número sai uma vez só, e a entrada ao mesmo tempo abre a conta vazia",
  ],
  // a troca de fuso com reserva, lista de espera e outra troca ao mesmo tempo (20261124003548)
  ["tests/sql/troca-de-fuso-concorrencia.sh", "ok: troca de fuso concorrência"],

  // o cartão do cliente pedido por cada papel, cada pedido numa conexão nova (20261124003582)
  [
    "tests/sql/cartao-do-cliente-conexao-nova.sh",
    "ok: ninguém lê o cartão do cliente pela API em conexão nova",
  ],
  // a cobrança do plano pedida por cada papel, cada um numa conexão nova (20261124003584)
  [
    "tests/sql/cobranca-do-plano-conexao-nova.sh",
    "ok: a cobrança do plano só abre para dona e sócia, e nenhum código sai pela API",
  ],
  // só o suporte deixa rastro, cada papel numa conexão nova; sem rastro ele não grava (20261124003596)
  [
    "tests/sql/rastro-do-suporte-conexao-nova.sh",
    "ok: só o suporte deixa rastro, e sem rastro ele não grava",
  ],
  // o estabelecimento lido por cada papel, cada um numa conexão nova (20261124003595)
  [
    "tests/sql/dados-internos-conexao-nova.sh",
    "ok: a equipe lê o estabelecimento, e o dado interno não sai pela API",
  ],
  // dois "Começar a conta nova", e dois horários da conta nova no mesmo instante (20261124003565)
  [
    "tests/sql/comecar-conta-nova-concorrencia.sh",
    "ok: dois cliques tiram o número uma vez só, e dois horários ao mesmo tempo abrem uma ficha só",
  ],
  // a auditoria da equipe não trava com a exclusão da conta de quem fez (20261124003515)
  [
    "tests/sql/auditoria-da-equipe-concorrencia.sh",
    "ok: mudança na equipe e exclusão de conta ao mesmo tempo terminam as duas",
  ],
  // a gestão volta a ter acesso enquanto a plataforma responde o Pedido LGPD (20261124003480)
  [
    "tests/sql/lgpd-plataforma-atende-concorrencia.sh",
    "ok: gestão que volta a ter acesso e plataforma que responde esperam uma pela outra",
  ],
  ["tests/sql/convite-pre-cadastro-concorrencia.sh", "ok: convite concorrência"],
  ["tests/sql/convite-reemissao-concorrencia.sh", "ok: reemissão concorrência"],
  [
    "tests/sql/ficha-gravar-anonimizar-concorrencia.sh",
    "ok: ficha gravar e anonimizar concorrência",
  ],
  ["tests/sql/profissional-conta-concorrencia.sh", "ok: conta do profissional concorrência"],
  // o clube de assinatura com duas pessoas ao mesmo tempo (20261124003486)
  ["tests/sql/clube-com-beneficios-concorrencia.sh", "ok: clube com benefícios concorrência"],
  // devolver o valor de um pacote junto com quem o usa (20261124003519)
  ["tests/sql/devolver-o-pacote-concorrencia.sh", "ok: devolver o pacote concorrência"],
  // dois processadores da fila no mesmo evento, e a reserva solta enquanto a fila a trata (20261124003536)
  ["tests/sql/avisos-uma-vez-concorrencia.sh", "ok: avisos uma vez concorrência"],
  ["tests/sql/estou-atrasado-concorrencia.sh", "ok: estou atrasado concorrência"],
  // concluir a exclusão de quem atendia junto com a agenda (20261124003521)
  ["tests/sql/dados-de-quem-saiu-concorrencia.sh", "ok: dados de quem saiu concorrência"],
  // a mesma mensagem duas vezes ao mesmo tempo: a regra ou a Sofia, nunca as duas (20261124003645)
  ["tests/sql/resposta-automatica-concorrencia.sh", "ok: resposta automática concorrência"],
  ["tests/sql/filas-prazo-concorrencia.sh", "ok: a fila anda durante o descarte"],
  // duas ativações com uma vaga só no plano (20261124003335)
  ["tests/sql/teto-de-profissionais-concorrencia.sh", "ok: teto de profissionais concorrência"],
  ["tests/sql/teste-gratis-concorrencia.sh", "ok: teste grátis concorrência"],
  // "a combinar" não guarda valor próprio, com a mudança do tipo e a gravação do preço juntas (20261124003200)
  ["tests/sql/preco-a-combinar-concorrencia.sh", "ok: preço a combinar concorrência"],
  // salvar o horário do profissional com uma reserva esperando, nos dois sentidos (20261124003700)
  ["tests/sql/horario-do-profissional-concorrencia.sh", "ok: horário do profissional concorrência"],
  ["tests/sql/horario-especial-concorrencia.sh", "ok: horário especial concorrência"],
  // fechar a comanda e concluir o mesmo atendimento ao mesmo tempo (20261124003148)
  ["tests/sql/receita-do-atendimento-concorrencia.sh", "ok: receita do atendimento concorrência"],
  ["tests/sql/registrar-token-concorrencia.sh", "ok: token concorrência"],
  ["tests/sql/token-aparelho-vinculo-concorrencia.sh", "ok: token vínculo concorrência"],
  // campanha e convite de retorno para a mesma pessoa no mesmo instante (20261124003484)
  ["tests/sql/divulgacao-concorrencia.sh", "ok: divulgação concorrência"],
  // duas reservas com a mesma confirmação de número (20261124003448)
  ["tests/sql/prova-do-numero-concorrencia.sh", "ok: prova do número concorrência"],
  ["tests/sql/exclusao-de-conta-concorrencia.sh", "ok: exclusão de conta concorrência"],
  [
    "tests/sql/foto-exclusao-corrida.sh",
    "OK: exclusão durante a primeira reserva esperou a reserva e registrou a limpeza com a pasta criada",
  ],
  // a gerente que saiu da equipe durante a espera, e a trava que a inclusão direta divide (20261124003388)
  ["tests/sql/gerencia-ativa-concorrencia.sh", "ok: gerente ativa profissional concorrência"],
  // o retorno do Google chegando junto com a saída da equipe (20261124003390)
  ["tests/sql/saida-corta-google-concorrencia.sh", "ok: saída corta o Google concorrência"],
  ["tests/sql/google-bloqueio-concorrencia.sh", "ok: google bloqueio concorrência"],
  ["tests/sql/google-contatos-concorrencia.sh", "ok: contatos concorrência"],
  // dois super_admins tiram o papel um do outro ao mesmo tempo (20261124003380)
  ["tests/sql/papeis-pela-plataforma-concorrencia.sh", "ok: papéis pela plataforma concorrência"],
  ["tests/sql/pedido-humano-concorrencia.sh", "ok: pedido humano concorrência"],
  [
    "tests/sql/pre-checagens-somente-leitura.sh",
    "ok: depois do arquivo a sessão aceita escrita (não fica marcada)",
  ],
  [
    "tests/sql/pre-voo-passo-8.sh",
    "OK: passo 8 do pré-voo conta igual às funções da forma canônica",
  ],
  [
    "tests/sql/pre-voo-passo-40.sh",
    "OK: passo 40 do pré-voo aponta só os estabelecimentos sem lastro",
  ],
  [
    "tests/sql/rate-limit-concorrencia.sh",
    "OK: rate_limit_check autoriza exatamente o limite sob concorrência",
  ],
  // logout com o Realtime travado e os rollbacks do R094 (3080 e 3085)
  [
    "tests/sql/sessao-revogada-realtime-trava.sh",
    "ok: sessão revogada no Realtime, trava e rollback",
  ],
  // o portão do deploy que reprova super_admin sem segundo fator (R64-A)
  ["tests/sql/super-admin-sem-fator.sh", "ok: super admin sem segundo fator reprova o deploy"],
  ["tests/sql/sofia-acao-concorrencia.sh", "ok: ações da Sofia concorrência"],
  // dois "sim" do cliente ao mesmo tempo (20261124003350)
  [
    "tests/sql/sofia-confirmacao-no-whatsapp-concorrencia.sh",
    "ok: confirmação no WhatsApp concorrência",
  ],
  ["tests/sql/sofia-confirmacao-concorrencia.sh", "ok: confirmação da Sofia concorrência"],
  ["tests/sql/sofia-reserva-concorrencia.sh", "ok: reserva da Sofia concorrência"],
  // dois toques em "Tentar novamente" ao mesmo tempo (20261124003386)
  ["tests/sql/resposta-do-atendimento-concorrencia.sh", "ok: resposta do atendimento concorrência"],
  // o cliente escreve enquanto o apagamento por prazo roda (20261124003367)
  ["tests/sql/retencao-das-conversas-concorrencia.sh", "ok: retenção das conversas concorrência"],
  // os 14 prazos de retenção da Sofia, o passo 29 do pré-voo e o roteiro em lotes (R50 lote 4)
  [
    "tests/sql/retencao-da-sofia-ligada.sh",
    "ok: retenção da Sofia ligada (prazos, passo 29, limpeza diária e roteiro em lotes)",
  ],
  // a 3010 tira as exceções de agenda mortas, o rollback as recria e o passo 30 reprova com linha (R52)
  [
    "tests/sql/excecoes-de-agenda-removidas.sh",
    "ok: exceções de agenda removidas (migração, rollback e passo 30 do pré-voo)",
  ],
  // o mesmo para a tabela de pedidos de demonstração (20261124003384, passo 118)
  [
    "tests/sql/pedidos-de-demonstracao-removidos.sh",
    "ok: pedidos de demonstração removidos (migração, rollback e passo 118 do pré-voo)",
  ],
  ["tests/sql/whatsapp-reserva-concorrencia.sh", "ok: reserva WhatsApp concorrência"],
  ["tests/sql/whatsapp-fila-de-midia-concorrencia.sh", "ok: fila de mídia concorrência"],
  [
    "tests/sql/troca-de-telefone-concorrencia.sh",
    "ok: com a tabela travada, aplicar devolve pendente em",
  ],
  // troca de número e entrada com o antigo no mesmo instante (20261124003513)
  [
    "tests/sql/endereco-segue-o-numero-concorrencia.sh",
    "ok: entrada com o número antigo e troca ao mesmo tempo",
  ],
  // anonimização da ficha e cadastro de quem ela agenda, nas duas ordens (20261124003165)
  [
    "tests/sql/atendido-anonimizacao-concorrencia.sh",
    "ok: atendido e anonimização em concorrência, nas duas ordens",
  ],
  // duas reservas simultâneas da mesma entrega do hook de SMS
  ["tests/sql/auth-sms-entregas-concorrencia.sh", "ok: duas reservas simultâneas da mesma entrega"],
  // N pedidos simultâneos nunca passam do teto global de SMS
  [
    "tests/sql/auth-sms-teto-global-concorrencia.sh",
    "ok: pedidos simultâneos, pode enviar exatamente",
  ],
  ["tests/sql/indicacao-de-salao-concorrencia.sh", "ok: indicação de salão concorrência"],
  ["tests/sql/remocao-do-catalogo-concorrencia.sh", "ok: remoção do catálogo concorrência"],
  ["tests/sql/agenda-caminhos-concorrencia.sh", "ok: caminhos da agenda concorrência"],
  // trocar o serviço junto com outra troca, o fechamento da comanda e uma reserva no horário seguinte (20261124003549)
  ["tests/sql/trocar-servico-concorrencia.sh", "ok: trocar o serviço concorrência"],
  ["tests/sql/trava-do-banco.sh", "ok: trava do banco"],
  // duas sessões na mesma loja: a prontidão gravada final é a da função (20261124003150)
  [
    "tests/sql/prontidao-gravada-concorrencia.sh",
    "ok: duas sessões na mesma loja, a prontidão final é a da função",
  ],
  // a trava do remover das capturas: só a loja desta execução (slug e source_url)
  [
    "tests/sql/remover-homologacao-capturas.sh",
    "ok: remover das capturas só apaga a loja desta execução",
  ],
  // a mesma trava no remover da D8 (loja vazia): slug e source_url
  [
    "tests/sql/remover-homologacao-experiencia.sh",
    "ok: remover da D8 só apaga a loja vazia desta execução",
  ],
]);

/**
 * A saída do roteiro tem a linha final de sucesso dele? Uma linha conta se,
 * tirado o prefixo de aviso do psql ANCORADO no começo dela ("NOTICE:  " ou
 * "psql:<stdin>:12: NOTICE:  "), ela COMEÇA com o texto esperado. Um texto que
 * só cita a linha (num erro, depois de outro texto) não conta. Roteiro fora da
 * lista: false.
 *
 * Basta a presença: todo roteiro da lista imprime a linha como ÚLTIMA ação (a
 * última instrução, ou no trap de saída depois da limpeza conferida, seguida só
 * do exit). Exigir que ela seja a última linha da saída juntada (stdout e
 * stderr) reprovaria rodada boa com ruído no stderr.
 */
const PREFIXO_NOTICE = /^(?:psql:.+?:\d+: )?NOTICE:\s+/;
export function temLinhaFinal(arquivo, saida) {
  const esperado = SH_PERMITIDOS.get(arquivo);
  if (!esperado) return false;
  return String(saida ?? "")
    .split(/\r?\n/)
    .some((linha) => linha.replace(PREFIXO_NOTICE, "").startsWith(esperado));
}

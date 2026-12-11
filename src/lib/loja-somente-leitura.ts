// Loja com plano vencido fica em modo leitura (public.dz23_can_write). As funções do
// banco que mudam status e registram chegada recusam com LOJA_SOMENTE_LEITURA
// (migração 20261124001920); o servidor devolve isso à tela como READ_ONLY.
export const MENSAGEM_LOJA_SOMENTE_LEITURA =
  "A loja está em modo leitura (plano vencido). Regularize a assinatura para alterar atendimentos.";

// Cliente com chegada registrada (check-in) não vira falta nem volta a pendente: o banco
// recusa JA_CHEGOU (mesma migração) e o servidor devolve ARRIVED.
export const MENSAGEM_CLIENTE_JA_CHEGOU =
  "O cliente já chegou: este atendimento não pode virar falta nem voltar a pendente. Conclua ou cancele.";

/**
 * Prazos de retenção da Sofia (R50 lote 4, migração 20261124002990): o que a
 * limpeza diária apaga, e depois de quantos dias. Decisão da dona de
 * 21/12/2026. A tabela do banco (private.brizu_retencao_sofia) é a que vale;
 * esta lista é a cópia que a Política de Privacidade e a página de saúde
 * mostram, e tests/unit/prazos-da-sofia.test.ts confere que as duas não
 * divergem. Mudar um prazo é decisão da dona: migração, esta lista e a página
 * no mesmo lote.
 */

export type ItemDaRetencaoDaSofia =
  | "fila_payload"
  | "confirmacoes"
  | "quality_events"
  | "audit_log"
  | "action_recommendations"
  | "opportunities"
  | "relationship_hint_events"
  | "customer_profiles"
  | "manager_snapshots"
  | "relationship_health"
  | "return_drift_snapshots"
  | "return_predictions"
  | "threads_equipe"
  | "sofia_actions";

export type PrazoDaSofia = {
  item: ItemDaRetencaoDaSofia;
  dias: number;
  /** Como a página de saúde nomeia o item (para a dona e a equipe). */
  nome: string;
  /** O que é, em linguagem de cliente da barbearia (Política de Privacidade). */
  paraOCliente: string;
};

export const PRAZOS_DA_SOFIA: readonly PrazoDaSofia[] = [
  {
    item: "fila_payload",
    dias: 7,
    nome: "Cópia da mensagem na fila",
    paraOCliente:
      "a cópia da mensagem que você mandou, usada só para a Sofia responder (a conversa continua no atendimento da loja)",
  },
  {
    item: "confirmacoes",
    dias: 30,
    nome: "Confirmações usadas ou vencidas",
    paraOCliente:
      "os pedidos de confirmação, como “posso marcar às 15h?”, depois de usados ou vencidos",
  },
  {
    item: "quality_events",
    dias: 90,
    nome: "Eventos de qualidade",
    paraOCliente: "os registros de qualidade das respostas da Sofia",
  },
  {
    item: "audit_log",
    dias: 180,
    nome: "Registro de auditoria",
    paraOCliente: "o registro de segurança do que a Sofia fez",
  },
  {
    item: "action_recommendations",
    dias: 180,
    nome: "Recomendações de ação",
    paraOCliente: "as sugestões que a Sofia deu à loja",
  },
  {
    item: "opportunities",
    dias: 180,
    nome: "Oportunidades (fora as convertidas)",
    paraOCliente: "as oportunidades de serviço que ela percebeu e não viraram atendimento",
  },
  {
    item: "relationship_hint_events",
    dias: 180,
    nome: "Dicas de relacionamento",
    paraOCliente: "as dicas de atendimento que ela deu à loja sobre você",
  },
  {
    item: "customer_profiles",
    dias: 365,
    nome: "Perfis de cliente",
    paraOCliente: "o perfil que a Sofia monta sobre você (contado da última atualização dele)",
  },
  {
    item: "manager_snapshots",
    dias: 365,
    nome: "Resumos da gerência",
    paraOCliente: "os resumos de desempenho da loja",
  },
  {
    item: "relationship_health",
    dias: 365,
    nome: "Saúde do relacionamento",
    paraOCliente: "a avaliação do seu relacionamento com a loja (contada da última atualização)",
  },
  {
    item: "return_drift_snapshots",
    dias: 365,
    nome: "Medições do retorno",
    paraOCliente: "as medições de acerto das previsões de retorno",
  },
  {
    item: "return_predictions",
    dias: 365,
    nome: "Previsões de retorno",
    paraOCliente: "a previsão de quando você deve voltar",
  },
  {
    item: "threads_equipe",
    dias: 365,
    nome: "Conversas da equipe com a Sofia (sem mensagem nova)",
    paraOCliente: "as conversas da equipe da loja com a Sofia, depois de um ano sem mensagem nova",
  },
  {
    item: "sofia_actions",
    dias: 365,
    nome: "Ações terminadas",
    paraOCliente:
      "o histórico do que a Sofia fez, como agendar ou cancelar, contado de quando terminou",
  },
];

/** "7 dias", "30 dias", "3 meses", "6 meses", "1 ano": como a política fala. */
export function prazoEmPalavras(dias: number): string {
  if (dias === 365) return "1 ano";
  if (dias >= 90 && dias % 30 === 0) return `${dias / 30} meses`;
  return dias === 1 ? "1 dia" : `${dias} dias`;
}

/** Os prazos agrupados, do menor para o maior: uma linha da política por prazo. */
export function prazosAgrupados(): { dias: number; itens: PrazoDaSofia[] }[] {
  const grupos = new Map<number, PrazoDaSofia[]>();
  for (const p of PRAZOS_DA_SOFIA) grupos.set(p.dias, [...(grupos.get(p.dias) ?? []), p]);
  return [...grupos.entries()].sort(([a], [b]) => a - b).map(([dias, itens]) => ({ dias, itens }));
}

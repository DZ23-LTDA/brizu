/**
 * O que uma resposta de disponibilidade quer dizer, decidido num lugar só (o
 * servidor devolve, a tela confere):
 *  - com_horarios: há o que escolher;
 *  - sem_horarios: vazio de VERDADE (lotado, fechado, fora da janela): é a
 *    resposta do banco, serve de verdade e pode ser reaproveitada;
 *  - falha: vazio por erro (dependência fora, loja não confirmada, dado
 *    inválido). Nunca é "sem horários": quem recebe consulta de novo.
 */
export type EstadoDaDisponibilidade = "com_horarios" | "sem_horarios" | "falha";

/** A consulta passou do limite de pedidos: a tela pede para aguardar. */
export const NOTA_DE_LIMITE = "too_many_requests";
/** Alguma leitura necessária não respondeu. */
export const NOTA_DE_DEPENDENCIA = "availability_dependency_error";

/** Notas que o motor dá quando o dia está mesmo sem horário (nada deu errado). */
export const NOTAS_DE_DIA_SEM_HORARIO: ReadonlySet<string> = new Set([
  "fully_booked",
  "shop_closed_this_weekday",
  "shop_closed_holiday",
  "business_hours_not_configured",
  "booking_date_in_past",
  "booking_too_far_ahead",
]);

/**
 * Notas que NÃO provam dia sem horário: erro, dado inválido, loja não confirmada
 * ou a escolha (profissional) que deixou de valer entre as consultas. Quem
 * recebe consulta de novo. O teste confere que toda nota do motor está em uma
 * das duas listas, para uma nota nova não ser classificada por engano.
 */
export const NOTAS_DE_FALHA: ReadonlySet<string> = new Set([
  NOTA_DE_DEPENDENCIA,
  "shop_not_available",
  "shop_timezone_invalid",
  "invalid_date",
  "no_active_professionals",
  "professional_not_found",
  NOTA_DE_LIMITE,
]);

export function estadoDaDisponibilidade(resposta: {
  slots: readonly unknown[];
  notes: readonly string[];
}): EstadoDaDisponibilidade {
  if (resposta.slots.length > 0) return "com_horarios";
  // vazio sem nenhuma nota conhecida, ou com qualquer outra, não prova nada
  return resposta.notes.length > 0 && resposta.notes.every((n) => NOTAS_DE_DIA_SEM_HORARIO.has(n))
    ? "sem_horarios"
    : "falha";
}

/**
 * Reserva da Sofia (WhatsApp) com marcador por mensagem.
 *
 * A fila sofia_dispatch_outbox entrega "pelo menos uma vez": se o despacho cai
 * depois de a Sofia reservar e antes de o item ser concluído, o item volta e o
 * modelo roda de novo sobre a MESMA mensagem. A RPC sofia_reservar_por_mensagem
 * (migração 20261124001770) decide, numa transação só e sob trava da mensagem:
 *   - nova: reservou agora, debitou o pacote que cobre o serviço (preço zerado)
 *     e gravou o marcador — tudo junto;
 *   - ja_processada: este pedido já foi atendido numa execução anterior —
 *     devolve a reserva feita, o status dela e o resultado do pacote, SEM
 *     reservar nem debitar de novo (mesmo cancelada/apagada);
 *   - pedido_diferente: a mensagem já foi atendida numa execução anterior e este
 *     pedido é outro — não reserva sem o cliente confirmar; devolve o que já foi
 *     atendido.
 */
import { parseBookRpcResponse, type BookRpcOutcome } from "@/lib/booking-rpc-result";
import { liberaHorario } from "@/lib/estados-agendamento";

type SupabaseAdmin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;
type RpcSemTipo = (
  nome: string,
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;

export type PedidoDaSofia = {
  /** whatsapp_messages.id da mensagem de entrada que a Sofia está respondendo */
  mensagemId: string;
  /** id desta execução da Sofia (um por resposta) */
  execucao: string;
  shopId: string;
  /** null = qualquer profissional livre */
  professionalId: string | null;
  serviceId: string;
  /** null só na consulta (soConsultar), que nunca reserva */
  clientId: string | null;
  startsAt: string;
  endsAt: string;
  price: number;
  notes: string;
  /**
   * Outra pessoa no MESMO pedido da mesma mensagem ("eu e meu filho"). Sem ela,
   * um pedido igual a outro já atendido nesta execução é repetição da ferramenta
   * e devolve a reserva feita, sem reservar de novo.
   */
  outraPessoa?: string | null;
  /**
   * Só consulta o marcador (o horário foi visto ocupado): devolve a reserva já
   * feita desta mensagem ou "sem_marcador" — nunca reserva.
   */
  soConsultar?: boolean;
};

/** Débito do pacote feito NA transação da reserva (repetido no retry, sem debitar). */
type PacoteDaReserva = {
  consumido: boolean;
  sessoesRestantes: number | null;
  erro: string | null;
};

type PedidoAtendido = {
  serviceId: string;
  startsAt: string;
  professionalId: string | null;
  appointmentId: string;
  status: string;
};

type ReservaDaSofia =
  | {
      situacao: "nova";
      appointmentId: string;
      professionalId: string | null;
      pacote: PacoteDaReserva;
    }
  | {
      situacao: "ja_processada";
      appointmentId: string;
      professionalId: string | null;
      /** a reserva continua valendo (não cancelada, sem falta, não apagada) */
      viva: boolean;
      /**
       * true = o MESMO pedido repetido nesta execução (laço do modelo): não
       * houve reserva nova. Se era para outra pessoa, falta dizer quem.
       */
      repeticao: boolean;
      status: string;
      pacote: PacoteDaReserva;
    }
  | { situacao: "pedido_diferente"; atendidos: PedidoAtendido[] }
  /** consulta sem marcador desta mensagem: nada foi reservado */
  | { situacao: "sem_marcador" }
  | { situacao: "falhou"; outcome: Extract<BookRpcOutcome, { ok: false }> };

type Linha = {
  ok: boolean;
  reserva_id: string | null;
  profissional_id: string | null;
  erro: string | null;
  situacao: string | null;
  status_reserva: string | null;
  pacote_consumido: boolean | null;
  sessoes_restantes: number | null;
  pacote_erro: string | null;
  atendidos: unknown;
};

function falhou(data: unknown, erro: { message?: string; code?: string } | null): ReservaDaSofia {
  const outcome = parseBookRpcResponse(data, erro);
  // uma linha "ok" sem reserva não acontece; se acontecer, é falha
  if (outcome.ok) {
    return {
      situacao: "falhou",
      outcome: { ok: false, error: "book_failed", rawError: "resposta_inesperada" },
    };
  }
  return { situacao: "falhou", outcome };
}

function pacote(linha: Linha): PacoteDaReserva {
  return {
    consumido: linha.pacote_consumido === true,
    sessoesRestantes: linha.sessoes_restantes ?? null,
    erro: linha.pacote_erro ?? null,
  };
}

function atendidos(valor: unknown): PedidoAtendido[] {
  if (!Array.isArray(valor)) return [];
  return valor.map((v) => {
    const a = v as Record<string, unknown>;
    return {
      serviceId: String(a.service_id),
      startsAt: String(a.starts_at),
      professionalId: typeof a.professional_id === "string" ? a.professional_id : null,
      appointmentId: String(a.appointment_id),
      status: String(a.status ?? "apagada"),
    };
  });
}

export async function reservarPelaSofia(
  sb: SupabaseAdmin,
  p: PedidoDaSofia,
): Promise<ReservaDaSofia> {
  const rpc = sb.rpc as unknown as RpcSemTipo;
  const { data, error } = await rpc.call(sb, "sofia_reservar_por_mensagem", {
    _message_id: p.mensagemId,
    _execucao: p.execucao,
    _shop_id: p.shopId,
    _professional_id: p.professionalId,
    _service_id: p.serviceId,
    _client_id: p.clientId,
    _starts_at: p.startsAt,
    _ends_at: p.endsAt,
    _price: p.price,
    _notes: p.notes,
    _pessoa: p.outraPessoa?.trim() || null,
    _so_consultar: p.soConsultar === true,
  });
  return traduzir(data, error);
}

/**
 * Marca o item `posicao` da proposta que o cliente confirmou (R64, 20261124003350). O banco
 * usa o pedido GRAVADO e, na mesma transação da reserva, confere que a conversa ainda é da
 * Sofia e que o cliente não mandou outra mensagem depois.
 */
export async function reservarPelaProposta(
  sb: SupabaseAdmin,
  p: Pick<PedidoDaSofia, "mensagemId" | "execucao" | "shopId" | "notes" | "outraPessoa"> & {
    conversaId: string;
    posicao: number;
  },
): Promise<ReservaDaSofia> {
  const rpc = sb.rpc as unknown as RpcSemTipo;
  const { data, error } = await rpc.call(sb, "brizu_sofia_proposta_reservar", {
    _shop_id: p.shopId,
    _conversation_id: p.conversaId,
    _mensagem_id: p.mensagemId,
    _posicao: p.posicao,
    _execucao: p.execucao,
    _notes: p.notes,
    _pessoa: p.outraPessoa?.trim() || null,
  });
  return traduzir(data, error);
}

function traduzir(
  data: unknown,
  error: { message?: string; code?: string } | null,
): ReservaDaSofia {
  if (error) return falhou(null, error);
  const linha = (Array.isArray(data) ? data[0] : data) as Linha | undefined;
  if (!linha) return falhou(null, null);

  if (linha.situacao === "sem_marcador") return { situacao: "sem_marcador" };
  if (linha.situacao === "pedido_diferente") {
    return { situacao: "pedido_diferente", atendidos: atendidos(linha.atendidos) };
  }
  if (linha.situacao === "ja_processada" && linha.ok && linha.reserva_id) {
    const status = linha.status_reserva ?? "apagada";
    return {
      situacao: "ja_processada",
      appointmentId: linha.reserva_id,
      professionalId: linha.profissional_id,
      viva: status !== "apagada" && !liberaHorario(status),
      repeticao: linha.erro === "repeticao",
      status,
      pacote: pacote(linha),
    };
  }
  if (linha.situacao === "nova" && linha.ok && linha.reserva_id) {
    return {
      situacao: "nova",
      appointmentId: linha.reserva_id,
      professionalId: linha.profissional_id,
      pacote: pacote(linha),
    };
  }
  // recusa da reserva (slot_taken, blocked…) ou mensagem inválida: o mesmo
  // formato das RPCs de reserva, para quem chama tratar como antes
  return falhou([{ ok: false, appointment_id: null, error: linha.erro ?? "book_failed" }], null);
}

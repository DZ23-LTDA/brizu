/**
 * A decisão de "Vou comparecer" pela conta do cliente, sem rede: as fontes vêm
 * por parâmetro e os testes exercitam cada pessoa (dono da ficha, quem agendou,
 * equipe, outro cliente, anônimo) e cada estado do horário.
 *
 * Posse = o predicado ÚNICO do banco (eh_agendamento_do_usuario, chamado com a
 * sessão do próprio usuário): ficha da conta OU agendamento feito logado. A RLS
 * de appointments sozinha NÃO prova posse: a equipe da loja também lê.
 */
export type LinhaDePresenca = {
  id: string;
  status: string;
  starts_at: string;
  client_confirmed_at: string | null;
  client_id: string | null;
  agendado_por: string | null;
};

export type RespostaDaPresenca =
  | { ok: true }
  | { ok: false; motivo: "nao_encontrado" | "encerrado" };

export type FontesDaPresenca = {
  /** false = limite por usuário estourado */
  limitar: () => Promise<boolean>;
  /** o agendamento como a RLS do usuário o enxerga; null = não enxerga */
  ler: (id: string) => Promise<LinhaDePresenca | null>;
  /** o predicado do banco, com a sessão do usuário */
  ehMeu: (linha: LinhaDePresenca) => Promise<boolean>;
  /** cria o link descartável e confirma pela regra do link; false = não confirmou */
  confirmar: (id: string) => Promise<boolean>;
};

export async function confirmarPresenca(
  appointmentId: string,
  userId: string | null | undefined,
  fontes: FontesDaPresenca,
  agora: Date = new Date(),
): Promise<RespostaDaPresenca> {
  // anônimo: o middleware já recusa; aqui é a segunda trava
  if (!userId) throw new Error("nao_autenticado");
  if (!(await fontes.limitar())) throw new Error("rate_limit_exceeded");
  const linha = await fontes.ler(appointmentId);
  // inexistente, de outra pessoa ou fora do alcance da RLS: a mesma resposta
  if (!linha || !(await fontes.ehMeu(linha))) return { ok: false, motivo: "nao_encontrado" };
  if (!["pending", "confirmed"].includes(linha.status) || new Date(linha.starts_at) <= agora) {
    return { ok: false, motivo: "encerrado" };
  }
  // já confirmado: nada a fazer, e nenhum link novo (idempotente)
  if (linha.client_confirmed_at) return { ok: true };
  return (await fontes.confirmar(appointmentId))
    ? { ok: true }
    : { ok: false, motivo: "encerrado" };
}

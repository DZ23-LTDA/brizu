import { addDays, format } from "date-fns";
import { hojeNoFuso } from "@/lib/datetime";

/**
 * Horários do primeiro dia aberto, pedidos enquanto a pessoa ainda olha a lista
 * de datas (G6 item 9). A resposta só serve ao mesmo pedido (loja, dia,
 * profissional, serviço e duração), uma vez e por pouco tempo; fora disso a
 * etapa consulta como sempre. Quem segura o horário continua sendo o servidor.
 */
export type PedidoDeHorarios = {
  shopId: string;
  dateISO: string;
  professionalId: string;
  serviceId: string;
  durationMinutes: number;
};

export const VALIDADE_DOS_HORARIOS_MS = 30_000;

/** Quanto a etapa espera um pedido adiantado ainda em voo antes de consultar. */
export const PRAZO_DA_ESPERA_MS = 1_500;

/** Acima disto ("sem preferência" em equipe grande) a tela não adianta nada. */
export const MAXIMO_DE_PROFISSIONAIS_ADIANTADOS = 6;

const chave = (p: PedidoDeHorarios) =>
  [p.shopId, p.dateISO, p.professionalId, p.serviceId, p.durationMinutes].join("|");

export function criarHorariosAdiantados<R>() {
  const guardados = new Map<string, { em: number; resposta: Promise<R> }>();
  return {
    adiantar(pedido: PedidoDeHorarios, buscar: () => Promise<R>): void {
      for (const [k, v] of guardados) {
        if (Date.now() - v.em > VALIDADE_DOS_HORARIOS_MS) guardados.delete(k);
      }
      if (guardados.has(chave(pedido))) return;
      const resposta = Promise.resolve().then(buscar);
      // a falha é tratada por quem consumir; sem consumo, não vira rejeição solta
      resposta.catch(() => {});
      guardados.set(chave(pedido), { em: Date.now(), resposta });
    },
    /**
     * A resposta adiantada, ou null se não há o que usar: outro pedido, vencido,
     * rejeitado, ainda em voo depois do prazo, ou resolvido depois de vencer.
     * Quem recebe null consulta como sempre. Serve uma vez.
     */
    async consumir(
      pedido: PedidoDeHorarios,
      prazoMs: number = PRAZO_DA_ESPERA_MS,
    ): Promise<R | null> {
      const atual = guardados.get(chave(pedido));
      guardados.delete(chave(pedido));
      if (!atual || Date.now() - atual.em > VALIDADE_DOS_HORARIOS_MS) return null;
      let relogio: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          atual.resposta.then(
            (r) => (Date.now() - atual.em <= VALIDADE_DOS_HORARIOS_MS ? r : null),
            () => null,
          ),
          new Promise<null>((ok) => {
            relogio = setTimeout(() => ok(null), prazoMs);
          }),
        ]);
      } finally {
        clearTimeout(relogio);
      }
    },
  };
}

export type HorariosAdiantados<R> = ReturnType<typeof criarHorariosAdiantados<R>>;

/**
 * Os 14 dias que a etapa de data oferece, a partir do "hoje" da loja (meio-dia no
 * relógio do navegador, como em hojeNoFuso). A etapa e o adiantamento usam esta.
 */
export function diasOferecidos(hojeDaLoja: string): Date[] {
  const [ano, mes, dia] = hojeDaLoja.split("-").map(Number);
  const base = new Date(ano!, mes! - 1, dia!, 12);
  return Array.from({ length: 14 }, (_, i) => addDays(base, i));
}

/** O primeiro dia que a etapa de data deixa tocar. */
export function primeiroDiaAberto(
  fuso: string,
  diasFechados: readonly number[],
  agora: Date = new Date(),
): string | null {
  const hoje = format(hojeNoFuso(fuso, agora), "yyyy-MM-dd");
  const dia = diasOferecidos(hoje).find((d) => !diasFechados.includes(d.getDay()));
  return dia ? format(dia, "yyyy-MM-dd") : null;
}

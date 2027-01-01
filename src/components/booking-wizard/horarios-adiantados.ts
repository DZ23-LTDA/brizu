import { addDays, format } from "date-fns";
import { hojeNoFuso } from "@/lib/comum/datetime";
import { lojaNaoAbre } from "@/lib/comum/data-do-rascunho";
import { DIAS_NA_ETAPA_DE_DATA } from "@/lib/link-de-agendamento";

/**
 * Horários do primeiro dia aberto, pedidos enquanto a pessoa ainda olha a lista
 * de datas (G6 item 9). A resposta só serve ao mesmo pedido (loja, dia,
 * profissional, serviço e duração), uma vez e por pouco tempo; fora disso a
 * etapa consulta como sempre. Quem segura o horário continua sendo o servidor.
 */
type PedidoDeHorarios = {
  shopId: string;
  dateISO: string;
  professionalId: string;
  serviceId: string;
  durationMinutes: number;
};

export const VALIDADE_DOS_HORARIOS_MS = 30_000;

/** Quanto a etapa espera um pedido adiantado ainda em voo antes de consultar. */
const PRAZO_DA_ESPERA_MS = 1_500;

/** Dias adiantados: o primeiro e o seguinte (o primeiro pode estar sem horário). */
const DIAS_ADIANTADOS = 2;

/** Pedidos por abertura da tela da data: acima disto o dia seguinte não é adiantado. */
export const MAXIMO_DE_PEDIDOS_ADIANTADOS = 6;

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
  return Array.from({ length: DIAS_NA_ETAPA_DE_DATA }, (_, i) => addDays(base, i));
}

/**
 * O que adiantar em cada tela (G0 hidratação, fatia 4):
 * - na do profissional, o primeiro dia aberto de cada profissional do serviço, para
 *   a escolha (qualquer uma, inclusive "sem preferência") já achar a resposta em voo;
 * - na da data, o primeiro dia e, se couber, o seguinte, só de quem foi escolhido.
 * Acima de MAXIMO_DE_PEDIDOS_ADIANTADOS nada é pedido (loja com muitos profissionais
 * consulta como sempre). Pedidos repetidos são descartados por `adiantar`.
 */
export function pedidosAdiantados(entrada: {
  tela: "profissional" | "data";
  service: { id: string; shop_id: string; duration_minutes: number };
  professional: { id: string } | null;
  professionals: readonly { id: string }[];
  fuso: string;
  diasFechados: readonly number[];
  datasAbertas?: readonly string[];
  agora?: Date;
}): PedidoDeHorarios[] {
  const { tela, service, professional, professionals, fuso, diasFechados, datasAbertas, agora } =
    entrada;
  const quem = tela === "data" && professional ? [professional] : professionals;
  if (quem.length === 0) return [];
  const quantosDias = tela === "profissional" ? 1 : DIAS_ADIANTADOS;
  // o primeiro dia sempre (até o limite de pedidos); o seguinte só se couber
  const dias = primeirosDiasAbertos(fuso, diasFechados, quantosDias, agora, datasAbertas).filter(
    (_, i) => (i + 1) * quem.length <= MAXIMO_DE_PEDIDOS_ADIANTADOS,
  );
  return dias.flatMap((dateISO) =>
    quem.map((p) => ({
      shopId: service.shop_id,
      dateISO,
      professionalId: p.id,
      serviceId: service.id,
      durationMinutes: service.duration_minutes,
    })),
  );
}

/** Os primeiros dias que a etapa de data deixa tocar (o dia vazio pode ser pulado). */
export function primeirosDiasAbertos(
  fuso: string,
  diasFechados: readonly number[],
  quantos: number,
  agora: Date = new Date(),
  datasAbertas: readonly string[] = [],
): string[] {
  const hoje = format(hojeNoFuso(fuso, agora), "yyyy-MM-dd");
  return diasOferecidos(hoje)
    .filter((d) => !lojaNaoAbre(d, diasFechados, datasAbertas))
    .slice(0, quantos)
    .map((d) => format(d, "yyyy-MM-dd"));
}

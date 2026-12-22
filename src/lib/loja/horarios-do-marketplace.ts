import { z } from "zod";

import { horarioDoDiaValido } from "@/lib/agenda/expediente/horario-valido";

/**
 * Os dias de horário de funcionamento que vêm do marketplace (importação) viram linhas de `business_hours`.
 * Passam pela regra única do horário (F20): o dia aberto com abertura IGUAL ao fechamento não diz quando fecha e é
 * IGNORADO (a importação segue com os outros dias e o resumo conta o que ficou de fora); fechar depois da
 * meia-noite (18:00 às 02:00) vale.
 */
const HoursSchema = z.object({
  weekday: z.union([z.number(), z.string()]),
  opens_at: z.string().optional().nullable(),
  closes_at: z.string().optional().nullable(),
  closed: z.boolean().optional(),
});

export type LinhaDeHorario = {
  shop_id: string;
  weekday: number;
  opens_at: string | null;
  closes_at: string | null;
  closed: boolean;
};

export function montarLinhasDeHorario(
  shopId: string,
  parsed: readonly unknown[],
): { rows: LinhaDeHorario[]; erros: string[] } {
  const rows: LinhaDeHorario[] = [];
  const erros: string[] = [];
  for (let i = 0; i < parsed.length; i++) {
    try {
      const h = HoursSchema.parse(parsed[i]);
      const wd = Number(h.weekday);
      if (!Number.isInteger(wd) || wd < 0 || wd > 6) {
        erros.push(`hours[${i}]: weekday inválido (${h.weekday})`);
        continue;
      }
      const closed = h.closed === true;
      const linha: LinhaDeHorario = {
        shop_id: shopId,
        weekday: wd,
        opens_at: closed ? null : (h.opens_at ?? null),
        closes_at: closed ? null : (h.closes_at ?? null),
        closed,
      };
      if (!horarioDoDiaValido(linha)) {
        erros.push(
          `hours[${i}]: dia ${wd} ignorado: a abertura é igual ao fechamento (${linha.opens_at})`,
        );
        continue;
      }
      rows.push(linha);
    } catch (e) {
      erros.push(`hours[${i}]: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { rows, erros };
}

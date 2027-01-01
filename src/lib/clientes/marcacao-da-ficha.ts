/**
 * Quem ainda marca sozinho neste estabelecimento (3467): faltas do número, "cancelar todos", "marcar de novo" e a regra de
 * faltas. O banco decide o que cada papel recebe: a recepção não recebe horários, volta nem registro.
 */
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import type { MotivoDoBloqueio } from "@/lib/clientes/bloqueio-da-ficha";

export const LIMITES_DE_FALTAS = [1, 2, 3, 4, 5] as const;

const forma = z.object({
  faltas: z.number(),
  faltou_em: z.array(z.string()).nullish(),
  barrada: z.boolean(),
  pode_mudar: z.boolean(),
  horarios: z
    .array(
      z.object({
        id: z.string(),
        inicio: z.string(),
        servico: z.string().nullable(),
        profissional: z.string().nullable(),
        /** pago, ou com cobrança que ainda pode entrar: não sai junto */
        pagamento: z.boolean(),
        /** de quem é, quando outra ficha usa o mesmo telefone */
        de: z.string().nullish(),
      }),
    )
    .default([]),
  volta: z.object({ lote: z.string(), quantos: z.number(), ate: z.string() }).nullish(),
  volta_encerrada_pelo_fuso: z.boolean().optional(),
  registro: z
    .array(
      z.object({
        acao: z.enum([
          "bloqueou",
          "renovou",
          "desbloqueou",
          "liberou_faltas",
          "cancelou_todos",
          "marcou_de_novo",
        ]),
        quantos: z.number().nullable(),
        em: z.string(),
        quem: z.string(),
      }),
    )
    .default([]),
});
export type MarcacaoDaFicha = z.infer<typeof forma>;
export type HorarioDoNumero = MarcacaoDaFicha["horarios"][number];

export const chaveDaMarcacao = (fichaId: string) => ["marcacao-da-ficha", fichaId];

/** NULL = quem pergunta não edita a ficha (a tela não mostra nada). */
export async function marcacaoDaFicha(fichaId: string): Promise<MarcacaoDaFicha | null> {
  const { data, error } = await supabase.rpc("brizu_marcacao_da_ficha", { _client: fichaId });
  if (error) throw error;
  return data === null ? null : forma.parse(data);
}

export async function liberarFaltas(fichaId: string): Promise<MarcacaoDaFicha> {
  const { data, error } = await supabase.rpc("brizu_liberar_faltas", { _client: fichaId });
  if (error) throw error;
  return forma.parse(data);
}

const resultadoDoCancelamento = z.union([
  z.object({ ok: z.literal(true), cancelados: z.number() }),
  z.object({ ok: z.literal(false), code: z.literal("lista_mudou") }),
]);

/** `horarios` é a lista que a pessoa viu: se ela mudou no meio, o banco não cancela nada. */
export async function cancelarDoNumero(
  fichaId: string,
  horarios: string[],
  avisar: boolean,
  bloquear: MotivoDoBloqueio | null,
) {
  const { data, error } = await supabase.rpc("brizu_cancelar_do_numero", {
    _client: fichaId,
    _horarios: horarios,
    _avisar: avisar,
    ...(bloquear ? { _motivo_do_bloqueio: bloquear } : {}),
  });
  if (error) throw error;
  return resultadoDoCancelamento.parse(data);
}

const resultadoDaVolta = z.object({
  marcados: z.number(),
  falhas: z.array(
    z.object({ inicio: z.string(), servico: z.string().nullable(), ocupado: z.boolean() }),
  ),
});
export type ResultadoDaVolta = z.infer<typeof resultadoDaVolta>;

export async function marcarDeNovo(fichaId: string, lote: string): Promise<ResultadoDaVolta> {
  const { data, error } = await supabase.rpc("brizu_marcar_de_novo", {
    _client: fichaId,
    _lote: lote,
  });
  if (error) throw error;
  return resultadoDaVolta.parse(data);
}

const formaDaRegra = z.object({
  ligada: z.boolean(),
  limite: z.number(),
  pode_mudar: z.boolean(),
});
export type RegraDeFaltas = z.infer<typeof formaDaRegra>;

export async function regraDeFaltas(shopId: string): Promise<RegraDeFaltas | null> {
  const { data, error } = await supabase.rpc("brizu_regra_de_faltas", { _shop_id: shopId });
  if (error) throw error;
  return data === null ? null : formaDaRegra.parse(data);
}

export async function mudarRegraDeFaltas(
  shopId: string,
  regra: Pick<RegraDeFaltas, "ligada" | "limite">,
): Promise<RegraDeFaltas> {
  const { data, error } = await supabase.rpc("brizu_mudar_regra_de_faltas", {
    _shop_id: shopId,
    _ligada: regra.ligada,
    _limite: regra.limite,
  });
  if (error) throw error;
  return formaDaRegra.parse(data);
}

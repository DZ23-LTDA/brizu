/**
 * Pedir, acompanhar e cancelar a nota fiscal de uma comanda (R66, migrações 20261124003601 e 20261124003604).
 *
 * Quem pode: dona, sócia, administração, gerência e recepção. Decide o banco, com a conta da sessão; o valor e o texto
 * da nota também saem de lá. O navegador diz só a comanda e, se o cliente quiser, o nome e o CPF ou CNPJ.
 * Cancelar é só da dona e da sócia, na própria sessão e com a confirmação extra.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  documentoDaNota,
  EXPLICACAO,
  MOTIVOS_DA_NOTA,
  MOTIVOS_DO_CANCELAMENTO,
  RAZOES_DO_CANCELAMENTO,
  RECUSAS_DA_NOTA,
  RECUSAS_DO_CANCELAMENTO,
  temDocumentoOuTelefone,
  type EstadoDaNota,
  type EstadoDoCancelamento,
  type MotivoDaNota,
  type NotaNaTela,
  type RazaoDoCancelamento,
  type RecusaDaNota,
  type RecusaDoCancelamento,
} from "@/lib/fiscal/nota";
import { logger } from "@/lib/infra/logger";

const PEDIDOS_POR_HORA = 60;
const CANCELAMENTOS_POR_HORA = 20;
const uuid = z.string().uuid();
const comanda = { shopId: uuid, comandaId: uuid };

function falhaDoBanco(onde: string, codigo: string | undefined): Error {
  logger.error(`[nota-fiscal] ${onde}`, { codigo });
  return new Error("Não foi possível concluir. Tente de novo em instantes.");
}

const conhecida = <T extends string>(lista: Record<T, string>, valor: unknown): T | null =>
  typeof valor === "string" && Object.hasOwn(lista, valor) ? (valor as T) : null;

type Linha = {
  usa_emissor: boolean;
  recusa: string | null;
  valor_centavos: number;
  pode_cancelar: boolean;
  dinheiro_voltou: boolean;
  canceladas: Array<{ id: string; numero: string | null; tem_xml: boolean; tem_pdf: boolean }>;
  nota: null | {
    estado: EstadoDaNota;
    motivo: string | null;
    detalhe: string | null;
    de_teste: boolean;
    valor_centavos: number;
    mudou_em: string;
    id: string;
    numero: string | null;
    tem_xml: boolean;
    tem_pdf: boolean;
    cancelamento: null | {
      estado: EstadoDoCancelamento;
      motivo: string | null;
      detalhe?: string | null;
    };
  };
};

/** null: comanda que não existe para esta pessoa. */
export const verNotaDaComanda = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; comandaId: string }) => z.object(comanda).parse(d))
  .handler(async ({ data, context }): Promise<NotaNaTela | null> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: lido, error } = await supabaseAdmin.rpc("brizu_nota_ver", {
      _shop_id: data.shopId,
      _comanda_id: data.comandaId,
      _quem: context.userId,
    });
    if (error) throw falhaDoBanco("não leu a nota", error.code);
    if (!lido) return null;
    const l = lido as unknown as Linha;
    const { motorAberto } = await import("@/lib/fiscal/guarda-da-nota.server");
    const k = l.nota?.cancelamento;
    return {
      usaEmissor: l.usa_emissor,
      // recusa que a tela ainda não conhece não vira "pode pedir"
      recusa: l.recusa === null ? null : (conhecida(RECUSAS_DA_NOTA, l.recusa) ?? "nao_encontrada"),
      valorCentavos: l.valor_centavos,
      podeCancelar: l.pode_cancelar,
      dinheiroVoltou: l.dinheiro_voltou,
      cancelamentoAberto: l.pode_cancelar && (await motorAberto()) !== null,
      canceladas: l.canceladas.map((c) => ({
        id: c.id,
        numero: c.numero,
        temXml: c.tem_xml,
        temPdf: c.tem_pdf,
      })),
      nota: l.nota && {
        estado: l.nota.estado,
        motivo: conhecida<MotivoDaNota>(MOTIVOS_DA_NOTA, l.nota.motivo),
        detalhe: l.nota.detalhe,
        deTeste: l.nota.de_teste,
        valorCentavos: l.nota.valor_centavos,
        mudouEm: l.nota.mudou_em,
        id: l.nota.id,
        numero: l.nota.numero,
        temXml: l.nota.tem_xml,
        temPdf: l.nota.tem_pdf,
        cancelamento: k
          ? {
              estado: k.estado,
              motivo: conhecida(MOTIVOS_DO_CANCELAMENTO, k.motivo),
              detalhe: k.detalhe ?? null,
            }
          : null,
      },
    };
  });

export const pedirNotaDaComanda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      comandaId: string;
      cliente: { nome: string; documento: string } | null;
    }) =>
      z
        .object({
          ...comanda,
          cliente: z
            .object({
              nome: z.string().trim().min(2).max(150),
              documento: z
                .string()
                .max(30)
                .transform((v, ctx) => {
                  const doc = documentoDaNota(v);
                  if (doc) return doc;
                  ctx.addIssue({ code: "custom", message: "CPF ou CNPJ inválido." });
                  return z.NEVER;
                }),
            })
            .nullable(),
        })
        .parse(d),
  )
  .handler(
    async ({ data, context }): Promise<{ ok: true } | { ok: false; porque: RecusaDaNota }> => {
      const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
      const limite = await checkRateLimit(`nota:pedir:${context.userId}`, PEDIDOS_POR_HORA, 3600);
      if (!limite.allowed) return { ok: false, porque: "muitas_tentativas" };
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: r, error } = await supabaseAdmin.rpc("brizu_nota_pedir", {
        _shop_id: data.shopId,
        _comanda_id: data.comandaId,
        _quem: context.userId,
        _nome: data.cliente?.nome ?? null,
        _documento: data.cliente?.documento ?? null,
      });
      if (error) throw falhaDoBanco("não pediu a nota", error.code);
      if (r === "ok") return { ok: true };
      return { ok: false, porque: conhecida(RECUSAS_DA_NOTA, r) ?? "nao_encontrada" };
    },
  );

/** Pede o cancelamento. pedido nulo: confere de novo o que ficou sem definição, sem mudar nada nele. */
export const cancelarNota = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      notaId: string;
      pedido: { razao: RazaoDoCancelamento; explicacao: string } | null;
    }) =>
      z
        .object({
          shopId: uuid,
          notaId: uuid,
          pedido: z
            .object({
              razao: z.enum(
                Object.keys(RAZOES_DO_CANCELAMENTO) as [
                  RazaoDoCancelamento,
                  ...RazaoDoCancelamento[],
                ],
              ),
              explicacao: z.string().trim().min(EXPLICACAO.min).max(EXPLICACAO.max),
            })
            .nullable(),
        })
        .parse(d),
  )
  .handler(
    async ({
      data,
      context,
    }): Promise<{ ok: true } | { ok: false; porque: RecusaDoCancelamento }> => {
      if (data.pedido && temDocumentoOuTelefone(data.pedido.explicacao))
        return { ok: false, porque: "explicacao_com_dado" };
      const { acaoRecusada, motorAberto } = await import("@/lib/fiscal/guarda-da-nota.server");
      const barrado = await acaoRecusada(context, {
        nome: "cancelar",
        porHora: CANCELAMENTOS_POR_HORA,
      });
      if (barrado)
        return { ok: false, porque: conhecida(RECUSAS_DO_CANCELAMENTO, barrado) ?? "indisponivel" };
      if (!(await motorAberto())) return { ok: false, porque: "indisponivel" };
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: r, error } = await supabaseAdmin.rpc("brizu_cancelamento_pedir", {
        _shop_id: data.shopId,
        _nota_id: data.notaId,
        _quem: context.userId,
        _razao: data.pedido?.razao ?? null,
        _explicacao: data.pedido?.explicacao ?? null,
      });
      if (error) throw falhaDoBanco("não pediu o cancelamento", error.code);
      if (r === "ok") return { ok: true };
      return { ok: false, porque: conhecida(RECUSAS_DO_CANCELAMENTO, r) ?? "nao_encontrada" };
    },
  );

/**
 * Notas do mês: ler a lista, marcar o que foi resolvido fora do Brizu e guardar o dia combinado com o contador (R66, migração
 * 20261124003606). Quem pode é a dona, a sócia e a administração, e quem decide é o banco, com a conta da sessão. O suporte
 * não vê nem muda nada daqui. Nada aqui fala com o emissor.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Recusa } from "@/lib/fiscal/emissor";
import {
  MOTIVOS_DA_NOTA,
  RECUSAS_DA_NOTA,
  type EstadoDaNota,
  type EstadoDoCancelamento,
  type SituacaoDaNota,
} from "@/lib/fiscal/nota";
import {
  JEITOS_DE_RESOLVER,
  ORDEM_DOS_GRUPOS,
  RECUSAS_DA_MARCA,
  type Grupo,
  type JeitoDeResolver,
  type NotasDoMes,
  type RecusaDaMarca,
} from "@/lib/fiscal/notas-do-mes";
import { logger } from "@/lib/infra/logger";
import { dataValida } from "@/lib/shop-clock";

/** Quem emite por outro sistema marca o mês inteiro de uma vez. */
const MARCAS_POR_HORA = 600;
const uuid = z.string().uuid();
const guarda = () => import("@/lib/fiscal/guarda-da-nota.server");
const doBanco = async () => (await import("@/integrations/supabase/client.server")).supabaseAdmin;

type Recusado = { ok: false; porque: Recusa };
type RespostaDaMarca = { ok: true } | { ok: false; porque: Recusa | RecusaDaMarca };

function falhaDoBanco(onde: string, codigo: string | undefined): Error {
  logger.error(`[nota-fiscal] ${onde}`, { codigo });
  return new Error("Não foi possível concluir. Tente de novo em instantes.");
}

const conhecida = <T extends string>(lista: Record<T, string>, valor: string | null): T | null =>
  valor !== null && Object.hasOwn(lista, valor) ? (valor as T) : null;

type Lido = {
  mes: string;
  hoje: string;
  dia_do_contador: number | null;
  situacao: SituacaoDaNota | null;
  usa_emissor: boolean;
  grupo: Grupo;
  contagens: Partial<NotasDoMes["contagens"]>;
  tem_mais: boolean;
  linhas: Array<{
    comanda_id: string;
    fechada_em: string;
    valor_centavos: number;
    recusa: string | null;
    nota_id: string | null;
    estado: EstadoDaNota | null;
    motivo: string | null;
    numero: string | null;
    tem_xml: boolean;
    tem_pdf: boolean;
    cancelamento: EstadoDoCancelamento | null;
    dinheiro_voltou: boolean;
    dinheiro: { pago: number; voltou: number } | null;
    canceladas: string[];
    so_teste: boolean;
    fora: NotasDoMes["linhas"][number]["fora"];
  }>;
};

export const verNotasDoMes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      shopId: string;
      /** primeiro dia do mês; nulo deixa o banco escolher */
      mes: string | null;
      grupo: Grupo | null;
      antes: { fechadaEm: string; comandaId: string } | null;
    }) =>
      z
        .object({
          shopId: uuid,
          mes: z
            .string()
            .regex(/^20\d\d-\d\d-01$/)
            .refine(dataValida)
            .nullable(),
          grupo: z.enum(ORDEM_DOS_GRUPOS).nullable(),
          antes: z
            .object({ fechadaEm: z.string().datetime({ offset: true }), comandaId: uuid })
            .nullable(),
        })
        .parse(d),
  )
  .handler(async ({ data, context }): Promise<NotasDoMes | Recusado> => {
    const { sessaoRecusada, motorAberto } = await guarda();
    const sessao = await sessaoRecusada(context.supabase);
    if (sessao) return { ok: false, porque: sessao };
    const { data: lido, error } = await (
      await doBanco()
    ).rpc("brizu_notas_do_mes", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _mes: data.mes,
      _grupo: data.grupo,
      _antes_de: data.antes?.fechadaEm ?? null,
      _antes_id: data.antes?.comandaId ?? null,
    });
    if (error) throw falhaDoBanco("não leu as notas do mês", error.code);
    if (!lido) return { ok: false, porque: "sem_permissao" };
    const l = lido as unknown as Lido;
    return {
      ok: true,
      mes: l.mes,
      hoje: l.hoje,
      diaDoContador: l.dia_do_contador,
      situacao: l.situacao,
      usaEmissor: l.usa_emissor,
      aberto: (await motorAberto()) !== null,
      grupo: l.grupo,
      contagens: {
        atencao: 0,
        sem_nota: 0,
        a_caminho: 0,
        emitida: 0,
        fora: 0,
        cancelada: 0,
        sem_valor: 0,
        ...l.contagens,
      },
      temMais: l.tem_mais,
      linhas: l.linhas.map((n) => ({
        comandaId: n.comanda_id,
        fechadaEm: n.fechada_em,
        valorCentavos: n.valor_centavos,
        // recusa que a tela ainda não conhece não vira "pode pedir"
        recusa:
          n.recusa === null ? null : (conhecida(RECUSAS_DA_NOTA, n.recusa) ?? "nao_encontrada"),
        notaId: n.nota_id,
        estado: n.estado,
        motivo: conhecida(MOTIVOS_DA_NOTA, n.motivo),
        numero: n.numero,
        temXml: n.tem_xml,
        temPdf: n.tem_pdf,
        cancelamento: n.cancelamento,
        dinheiroVoltou: n.dinheiro_voltou,
        dinheiro: n.dinheiro,
        canceladas: n.canceladas,
        soTeste: n.so_teste,
        fora: n.fora,
      })),
    };
  });

/** Suporte, sessão que caiu e pedidos demais param antes do banco. */
async function barrado(context: {
  userId: string;
  supabase: Parameters<Awaited<ReturnType<typeof guarda>>["sessaoRecusada"]>[0];
}): Promise<Recusa | null> {
  const sessao = await (await guarda()).sessaoRecusada(context.supabase);
  if (sessao) return sessao;
  const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
  const limite = await checkRateLimit(`nota:mes:${context.userId}`, MARCAS_POR_HORA, 3600);
  return limite.allowed ? null : "muitas_tentativas";
}

const respostaDaMarca = (r: string | null): RespostaDaMarca =>
  r === "ok"
    ? { ok: true }
    : { ok: false, porque: conhecida(RECUSAS_DA_MARCA, r) ?? "nao_encontrada" };

export const resolverForaDoBrizu = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: { shopId: string; comandaId: string; como: JeitoDeResolver; numero: string | null }) =>
      z
        .object({
          shopId: uuid,
          comandaId: uuid,
          como: z.enum(Object.keys(JEITOS_DE_RESOLVER) as [JeitoDeResolver, ...JeitoDeResolver[]]),
          numero: z
            .string()
            .regex(/^\d{1,15}$/)
            .nullable(),
        })
        .refine((p) => p.numero === null || p.como === "direto_no_emissor")
        .parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDaMarca> => {
    const porque = await barrado(context);
    if (porque) return { ok: false, porque };
    const { data: r, error } = await (
      await doBanco()
    ).rpc("brizu_nota_resolver_fora", {
      _shop_id: data.shopId,
      _comanda_id: data.comandaId,
      _quem: context.userId,
      _como: data.como,
      _numero: data.numero,
    });
    if (error) throw falhaDoBanco("não marcou a comanda", error.code);
    return respostaDaMarca(r);
  });

export const desfazerResolvidaFora = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; id: string }) => z.object({ shopId: uuid, id: uuid }).parse(d))
  .handler(async ({ data, context }): Promise<RespostaDaMarca> => {
    const porque = await barrado(context);
    if (porque) return { ok: false, porque };
    const { data: r, error } = await (
      await doBanco()
    ).rpc("brizu_nota_resolver_fora_desfazer", {
      _shop_id: data.shopId,
      _id: data.id,
      _quem: context.userId,
    });
    if (error) throw falhaDoBanco("não desfez a marca", error.code);
    return respostaDaMarca(r);
  });

/** Nulo tira o dia: a tela volta a não falar em prazo. */
export const gravarDiaDoContador = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; dia: number | null }) =>
    z.object({ shopId: uuid, dia: z.number().int().min(1).max(28).nullable() }).parse(d),
  )
  .handler(async ({ data, context }): Promise<{ ok: true } | Recusado> => {
    const porque = await barrado(context);
    if (porque) return { ok: false, porque };
    const { data: r, error } = await (
      await doBanco()
    ).rpc("brizu_nota_dia_do_contador_gravar", {
      _shop_id: data.shopId,
      _quem: context.userId,
      _dia: data.dia,
    });
    if (error) throw falhaDoBanco("não gravou o dia do contador", error.code);
    return r === true ? { ok: true } : { ok: false, porque: "sem_permissao" };
  });

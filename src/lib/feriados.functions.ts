import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  dataDaMarca,
  hojeNoFuso,
  marcaFeriado,
  type FeriadoDaLoja,
  type RespostaFeriados,
} from "./feriados-agenda";

type Contexto = {
  supabase: import("@supabase/supabase-js").SupabaseClient;
  userId: string;
};

/** Só a dona/o dono da loja mexe nos feriados (mesma regra do RLS de bloqueios). */
async function lojaDoDono(ctx: Contexto, shopId: string): Promise<{ timeZone: string }> {
  const { data: dono, error: erroDono } = await ctx.supabase.rpc("is_shop_owner", {
    _shop_id: shopId,
    _user_id: ctx.userId,
  });
  if (erroDono || dono !== true) throw new Error("Só a dona ou o dono da loja pode fazer isso.");
  const { data: loja, error } = await ctx.supabase
    .from("shops")
    .select("timezone")
    .eq("id", shopId)
    .maybeSingle();
  const timeZone = (loja as { timezone?: string | null } | null)?.timezone?.trim() || "";
  if (error || !timeZone) throw new Error("Configure o fuso horário da loja primeiro.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
  } catch {
    throw new Error("Configure o fuso horário da loja primeiro.");
  }
  return { timeZone };
}

/** Ano atual e o seguinte, no fuso da LOJA (não do navegador). */
function anosDaLoja(timeZone: string): [number, number] {
  const atual = Number(hojeNoFuso(timeZone).slice(0, 4));
  return [atual, atual + 1];
}

function conferirAno(ano: number, timeZone: string): void {
  if (!anosDaLoja(timeZone).includes(ano)) throw new Error("Escolha o ano atual ou o próximo.");
}

/** Início e fim (ISO UTC) do dia local da loja. */
async function diaLocal(data: string, timeZone: string): Promise<[string, string]> {
  const { addLocalDays, zonedLocalEpoch } = await import("./availability.server");
  const ini = zonedLocalEpoch(data, "00:00", timeZone);
  const fim = zonedLocalEpoch(addLocalDays(data, 1), "00:00", timeZone);
  if (ini === null || fim === null || fim <= ini) throw new Error("Data fora do fuso da loja.");
  return [new Date(ini).toISOString(), new Date(fim).toISOString()];
}

/**
 * Feriados que o banco reconhece (public.brizu_feriados_nacionais): a RPC de
 * fechamento só aceita estes. A tela só oferece ação para datas que estão nas
 * duas fontes, para nunca mostrar um fechamento impossível (Revisão do Codex).
 */
async function feriadosDoBanco(ctx: Contexto, ano: number): Promise<Set<string>> {
  const rpc = ctx.supabase.rpc as unknown as (
    fn: "brizu_feriados_nacionais",
    args: { _ano: number },
  ) => PromiseLike<{ data: string[] | null; error: { message: string } | null }>;
  const { data, error } = await rpc.call(ctx.supabase, "brizu_feriados_nacionais", { _ano: ano });
  if (error) throw new Error("Não foi possível conferir os feriados agora.");
  return new Set((data ?? []).map((d) => String(d).slice(0, 10)));
}

async function feriadosDoAno(ano: number) {
  const { buscarFeriados } = await import("./feriados.server");
  return buscarFeriados(ano);
}

const entradaLista = z.object({
  shopId: z.string().uuid(),
  /** Omitido = ano atual no fuso da loja. */
  ano: z.number().int().min(2000).max(2100).optional(),
});

/** Feriados nacionais do ano com a situação da loja em cada um. */
export const listarFeriadosDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: z.infer<typeof entradaLista>) => entradaLista.parse(d))
  .handler(async ({ data, context }): Promise<RespostaFeriados> => {
    const ctx = context as unknown as Contexto;
    const { timeZone } = await lojaDoDono(ctx, data.shopId);
    const anos = anosDaLoja(timeZone);
    const ano = data.ano ?? anos[0];
    conferirAno(ano, timeZone);
    const feriados = await feriadosDoAno(ano);
    if (!feriados) return { ano, anos, disponivel: false, feriados: [] };

    const { data: blocos, error } = await ctx.supabase
      .from("barber_schedule_blocks")
      .select("reason")
      .eq("shop_id", data.shopId)
      .is("professional_id", null)
      .in(
        "reason",
        feriados.map((f) => marcaFeriado(f.data)),
      );
    if (error) throw new Error("Não foi possível ler os bloqueios da agenda.");
    const fechados = new Set(
      (blocos ?? []).map((b) => dataDaMarca((b as { reason: string | null }).reason)),
    );

    const hoje = hojeNoFuso(timeZone);
    const doBanco = await feriadosDoBanco(ctx, ano);
    const lista: FeriadoDaLoja[] = await Promise.all(
      feriados.map(async (f) => {
        const passado = f.data < hoje;
        let agendamentos = 0;
        if (!passado) {
          const [ini, fim] = await diaLocal(f.data, timeZone);
          const { count, error: erroAg } = await ctx.supabase
            .from("appointments")
            .select("id", { count: "exact", head: true })
            .eq("shop_id", data.shopId)
            .gte("starts_at", ini)
            .lt("starts_at", fim)
            .not("status", "in", FILTRO_LIBERA_HORARIO);
          if (erroAg) throw new Error("Não foi possível ler os agendamentos.");
          agendamentos = count ?? 0;
        }
        return {
          data: f.data,
          nome: f.nome,
          passado,
          podeFechar: !passado && doBanco.has(f.data),
          fechado: fechados.has(f.data),
          agendamentos,
        };
      }),
    );
    return { ano, anos, disponivel: true, feriados: lista };
  });

const entradaDefinir = z.object({
  shopId: z.string().uuid(),
  ano: z.number().int().min(2000).max(2100),
  datas: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
    .min(1)
    .max(40),
  fechado: z.boolean(),
});

/**
 * Fecha (cria o bloqueio do dia inteiro) ou reabre (apaga o bloqueio) a loja nos
 * feriados escolhidos. Só aceita feriados oficiais do ano que ainda não passaram.
 * Idempotente e atômico: uma transação com trava por loja (RPC na migração).
 */
export const definirFeriadosFechados = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: z.infer<typeof entradaDefinir>) => entradaDefinir.parse(d))
  .handler(async ({ data, context }): Promise<{ ok: true; alterados: number }> => {
    const ctx = context as unknown as Contexto;
    const { timeZone } = await lojaDoDono(ctx, data.shopId);
    conferirAno(data.ano, timeZone);
    const feriados = await feriadosDoAno(data.ano);
    if (!feriados) throw new Error("A lista de feriados está fora do ar. Tente daqui a pouco.");

    const hoje = hojeNoFuso(timeZone);
    const porData = new Map(feriados.map((f) => [f.data, f]));
    const datas = [...new Set(data.datas)];
    const doBanco = await feriadosDoBanco(ctx, data.ano);
    for (const d of datas) {
      const f = porData.get(d);
      if (!f || !doBanco.has(d)) throw new Error("Data não é feriado nacional deste ano.");
      if (d < hoje) throw new Error("Esse feriado já passou.");
    }
    // Tudo numa transação só, com trava por loja (migração 20261124000800):
    // nada de estado parcial, e duas abas não se atropelam.
    const itens = await Promise.all(
      datas.map(async (d) => {
        if (!data.fechado) return { reason: marcaFeriado(d) };
        const [ini, fim] = await diaLocal(d, timeZone);
        return {
          reason: marcaFeriado(d),
          title: `Feriado: ${porData.get(d)!.nome}`.slice(0, 100),
          starts_at: ini,
          ends_at: fim,
        };
      }),
    );
    const rpc = ctx.supabase.rpc as unknown as (
      fn: "brizu_definir_feriados_fechados",
      args: { _shop_id: string; _fechado: boolean; _itens: typeof itens },
    ) => PromiseLike<{ data: number | null; error: { message: string } | null }>;
    const { data: alterados, error } = await rpc.call(
      ctx.supabase,
      "brizu_definir_feriados_fechados",
      { _shop_id: data.shopId, _fechado: data.fechado, _itens: itens },
    );
    if (error) {
      throw new Error(
        data.fechado
          ? "Não foi possível fechar a agenda nesses dias."
          : "Não foi possível reabrir a agenda nesses dias.",
      );
    }
    return { ok: true, alterados: alterados ?? 0 };
  });

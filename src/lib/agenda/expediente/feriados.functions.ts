import { FILTRO_LIBERA_HORARIO } from "@/lib/estados-agendamento";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import {
  requireSupabaseAuth,
  requireSupabaseAuthOuSuporte,
} from "@/integrations/supabase/auth-middleware";
import {
  dataDaMarca,
  dataDaMarcaDiaFechado,
  dataDaMarcaRegional,
  hojeNoFuso,
  juntarRegionaisPorData,
  marcaDiaFechado,
  marcaFeriado,
  marcaRegional,
  type DiaFechadoDaLoja,
  type FeriadoDaLoja,
  type FeriadoRegionalDaLoja,
  type RespostaFeriados,
  type RespostaFeriadosRegionais,
} from "./feriados-agenda";

type Contexto = {
  supabase: import("@supabase/supabase-js").SupabaseClient;
  userId: string;
};

type LojaDaEquipe = { timeZone: string; podeEditar: boolean };

/**
 * Feriados da loja: a equipe (dona, gerente, recepção) lê; só a GESTÃO (dona,
 * admin, gerente) fecha e reabre (decisão do orquestrador, 16/12; o banco
 * confere de novo em brizu_definir_dias_fechados, migração 20261124002750).
 */
async function lojaDaEquipe(ctx: Contexto, shopId: string): Promise<LojaDaEquipe> {
  const papel = async (fn: "is_shop_staff" | "is_shop_manager") => {
    const { data, error } = await ctx.supabase.rpc(fn, { _shop_id: shopId, _user_id: ctx.userId });
    if (error) throw new Error("Não foi possível conferir seu acesso a este estabelecimento.");
    return data === true;
  };
  if (!(await papel("is_shop_staff")))
    throw new Error("Você não tem acesso aos feriados deste estabelecimento.");
  const podeEditar = await papel("is_shop_manager");
  const { data: loja, error } = await ctx.supabase
    .from("shops")
    .select("timezone")
    .eq("id", shopId)
    .maybeSingle();
  const timeZone = (loja as { timezone?: string | null } | null)?.timezone?.trim() || "";
  if (error || !timeZone) throw new Error("Configure o fuso horário do estabelecimento primeiro.");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
  } catch {
    throw new Error("Configure o fuso horário do estabelecimento primeiro.");
  }
  return { timeZone, podeEditar };
}

async function lojaDaGestao(ctx: Contexto, shopId: string): Promise<LojaDaEquipe> {
  const loja = await lojaDaEquipe(ctx, shopId);
  if (!loja.podeEditar) throw new Error("Só a gestão do estabelecimento pode mudar os feriados.");
  return loja;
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
  const { addLocalDays, zonedLocalEpoch } = await import("../../availability.server");
  const ini = zonedLocalEpoch(data, "00:00", timeZone);
  const fim = zonedLocalEpoch(addLocalDays(data, 1), "00:00", timeZone);
  if (ini === null || fim === null || fim <= ini)
    throw new Error("Data fora do fuso do estabelecimento.");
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

/** Agendamentos ativos já marcados no dia local da loja (fechar não os cancela). */
async function agendamentosNoDia(
  ctx: Contexto,
  shopId: string,
  data: string,
  timeZone: string,
): Promise<number> {
  const [ini, fim] = await diaLocal(data, timeZone);
  const { count, error } = await ctx.supabase
    .from("appointments")
    .select("id", { count: "exact", head: true })
    .eq("shop_id", shopId)
    .gte("starts_at", ini)
    .lt("starts_at", fim)
    .not("status", "in", FILTRO_LIBERA_HORARIO);
  if (error) throw new Error("Não foi possível ler os agendamentos.");
  return count ?? 0;
}

/** Fecha ou reabre os dias pela função única do banco (gestão; migração 20261124002750). */
async function gravarDiasFechados(
  ctx: Contexto,
  shopId: string,
  fechado: boolean,
  itens: Array<{ reason: string; title?: string; starts_at?: string; ends_at?: string }>,
): Promise<number> {
  const rpc = ctx.supabase.rpc as unknown as (
    fn: "brizu_definir_dias_fechados",
    args: { _shop_id: string; _fechado: boolean; _itens: typeof itens },
  ) => PromiseLike<{ data: number | null; error: { message: string } | null }>;
  const { data, error } = await rpc.call(ctx.supabase, "brizu_definir_dias_fechados", {
    _shop_id: shopId,
    _fechado: fechado,
    _itens: itens,
  });
  if (error) {
    throw new Error(
      error.message.includes("shop_read_only")
        ? "Sua conta está em modo de leitura: escolha um plano para mudar a agenda."
        : error.message.includes("day_already_closed")
          ? "O estabelecimento já está fechado nesse dia (feriado ou outro dia fechado)."
          : fechado
            ? "Não foi possível fechar a agenda nesses dias."
            : "Não foi possível reabrir a agenda nesses dias.",
    );
  }
  return data ?? 0;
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

async function feriadosFechados(ctx: Contexto, loja: string, datas: string[]) {
  const { data, error } = await ctx.supabase
    .from("barber_schedule_blocks")
    .select("reason")
    .eq("shop_id", loja)
    .is("professional_id", null)
    .in("reason", datas.map(marcaFeriado));
  if (error) throw new Error("Não foi possível ler os bloqueios da agenda.");
  return new Set((data ?? []).map((b) => dataDaMarca((b as { reason: string | null }).reason)));
}

/** O suporte não lê a tabela: a função do banco reconhece a marca e devolve só a data oficial (20261124003578). */
async function feriadosFechadosParaOSuporte(ctx: Contexto, loja: string, datas: string[]) {
  const { data, error } = await ctx.supabase
    .rpc("brizu_bloqueios_para_o_suporte", { _shop_id: loja })
    .select("feriado")
    .in("feriado", datas);
  if (error) throw new Error("Não foi possível ler os bloqueios da agenda.");
  return new Set(((data ?? []) as { feriado: string | null }[]).map((b) => b.feriado));
}

/** Feriados nacionais do ano com a situação da loja em cada um. */
export const listarFeriadosDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((d: z.infer<typeof entradaLista>) => entradaLista.parse(d))
  .handler(async ({ data, context }): Promise<RespostaFeriados> => {
    const ctx = context as unknown as Contexto;
    const { timeZone, podeEditar } = await lojaDaEquipe(ctx, data.shopId);
    const anos = anosDaLoja(timeZone);
    const ano = data.ano ?? anos[0];
    conferirAno(ano, timeZone);
    const feriados = await feriadosDoAno(ano);
    if (!feriados) return { ano, anos, podeEditar, disponivel: false, feriados: [] };

    const datas = feriados.map((f) => f.data);
    const fechados = context.emSuporte
      ? await feriadosFechadosParaOSuporte(ctx, data.shopId, datas)
      : await feriadosFechados(ctx, data.shopId, datas);

    const hoje = hojeNoFuso(timeZone);
    const doBanco = await feriadosDoBanco(ctx, ano);
    const lista: FeriadoDaLoja[] = await Promise.all(
      feriados.map(async (f) => {
        const passado = f.data < hoje;
        return {
          data: f.data,
          nome: f.nome,
          passado,
          podeFechar: !passado && doBanco.has(f.data),
          fechado: fechados.has(f.data),
          agendamentos: passado ? 0 : await agendamentosNoDia(ctx, data.shopId, f.data, timeZone),
        };
      }),
    );
    return { ano, anos, podeEditar, disponivel: true, feriados: lista };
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
    const { timeZone } = await lojaDaGestao(ctx, data.shopId);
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
    // Tudo numa transação só, com trava por loja (migrações 20261124000800 e 2750):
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
    const alterados = await gravarDiasFechados(ctx, data.shopId, data.fechado, itens);
    return { ok: true, alterados };
  });

// ---------------------------------------------------------------------------
// Feriados da cidade e do estado (conjunto aberto feriados-brasil, migrações
// 20261124002730/2740/2750) e "Outro dia fechado". Só sugestão: nada fecha
// sem a gestão escolher.
// ---------------------------------------------------------------------------

/** Feriados regionais do ano para o município e a UF da loja. */
async function regionaisDaLoja(
  ctx: Contexto,
  ano: number,
  municipio: { codigo: number; uf: string },
): Promise<Array<{ data: string; nome: string; tipo: "estadual" | "municipal" }>> {
  if (!Number.isInteger(municipio.codigo) || !/^[A-Z]{2}$/.test(municipio.uf)) return [];
  const { data, error } = await ctx.supabase
    .from("brizu_feriados_regionais")
    .select("data, nome, tipo")
    .eq("ano", ano)
    .or(`codigo_ibge.eq.${municipio.codigo},and(tipo.eq.estadual,uf.eq.${municipio.uf})`)
    .order("data", { ascending: true });
  if (error) throw new Error("Não foi possível ler os feriados da sua região.");
  return juntarRegionaisPorData(data ?? []);
}

async function municipioDaLoja(
  ctx: Contexto,
  shopId: string,
): Promise<{ codigo: number; nome: string; uf: string } | null> {
  const { data: loja, error } = await ctx.supabase
    .from("shops")
    .select("codigo_ibge")
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new Error("Não foi possível ler o município do estabelecimento.");
  const codigo = (loja as { codigo_ibge?: number | null } | null)?.codigo_ibge ?? null;
  if (!codigo) return null;
  const { data: m, error: erroM } = await ctx.supabase
    .from("brizu_municipios")
    .select("codigo_ibge, nome, uf")
    .eq("codigo_ibge", codigo)
    .maybeSingle();
  if (erroM) throw new Error("Não foi possível ler o município do estabelecimento.");
  return m ? { codigo: m.codigo_ibge, nome: m.nome, uf: m.uf } : null;
}

export const listarFeriadosRegionaisDaLoja = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: z.infer<typeof entradaLista>) => entradaLista.parse(d))
  .handler(async ({ data, context }): Promise<RespostaFeriadosRegionais> => {
    const ctx = context as unknown as Contexto;
    const { timeZone, podeEditar } = await lojaDaEquipe(ctx, data.shopId);
    const anos = anosDaLoja(timeZone);
    const ano = data.ano ?? anos[0];
    conferirAno(ano, timeZone);
    const hoje = hojeNoFuso(timeZone);
    const municipio = await municipioDaLoja(ctx, data.shopId);

    const { data: carga, error: erroCarga } = await ctx.supabase
      .from("brizu_feriados_regionais_cargas")
      .select("ano")
      .eq("ano", ano)
      .maybeSingle();
    if (erroCarga) throw new Error("Não foi possível ler os feriados da sua região.");
    const regionais = municipio && carga ? await regionaisDaLoja(ctx, ano, municipio) : [];

    // bloqueios da loja inteira deste ano com as marcas regional e dia fechado
    const { data: blocos, error } = await ctx.supabase
      .from("barber_schedule_blocks")
      .select("reason, title")
      .eq("shop_id", data.shopId)
      .is("professional_id", null)
      .or(`reason.like.feriado_regional:${ano}-%,reason.like.dia_fechado:${ano}-%`);
    if (error) throw new Error("Não foi possível ler os bloqueios da agenda.");
    const regionaisFechados = new Map<string, string>();
    const proprios: Array<{ data: string; nome: string }> = [];
    for (const b of (blocos ?? []) as Array<{ reason: string | null; title: string | null }>) {
      const r = dataDaMarcaRegional(b.reason);
      if (r)
        regionaisFechados.set(r, (b.title ?? "").replace(/^Feriado: /, "") || "Feriado regional");
      const p = dataDaMarcaDiaFechado(b.reason);
      if (p)
        proprios.push({
          data: p,
          nome: (b.title ?? "").replace(/^Fechado: /, "") || "Dia fechado",
        });
    }

    const feriados: FeriadoRegionalDaLoja[] = await Promise.all(
      regionais.map(async (f) => {
        const passado = f.data < hoje;
        const fechado = regionaisFechados.has(f.data);
        return {
          ...f,
          passado,
          podeFechar: !passado,
          fechado,
          agendamentos:
            passado || !fechado ? 0 : await agendamentosNoDia(ctx, data.shopId, f.data, timeZone),
        };
      }),
    );
    const naLista = new Set(regionais.map((f) => f.data));
    const foraDaLista: DiaFechadoDaLoja[] = await Promise.all(
      [...regionaisFechados]
        .filter(([dia]) => !naLista.has(dia))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(async ([dia, nome]) => {
          const passado = dia < hoje;
          return {
            data: dia,
            nome,
            passado,
            agendamentos: passado ? 0 : await agendamentosNoDia(ctx, data.shopId, dia, timeZone),
          };
        }),
    );
    const diasFechados: DiaFechadoDaLoja[] = await Promise.all(
      proprios
        .sort((a, b) => a.data.localeCompare(b.data))
        .map(async (d) => {
          const passado = d.data < hoje;
          return {
            ...d,
            passado,
            agendamentos: passado ? 0 : await agendamentosNoDia(ctx, data.shopId, d.data, timeZone),
          };
        }),
    );
    return {
      ano,
      anos,
      podeEditar,
      municipio,
      carregado: Boolean(carga),
      feriados,
      foraDaLista,
      diasFechados,
    };
  });

const entradaDias = z.discriminatedUnion("tipo", [
  z.object({
    tipo: z.literal("regional"),
    shopId: z.string().uuid(),
    ano: z.number().int().min(2000).max(2100),
    datas: z
      .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
      .min(1)
      .max(40),
    fechado: z.boolean(),
  }),
  z.object({
    tipo: z.literal("proprio"),
    shopId: z.string().uuid(),
    ano: z.number().int().min(2000).max(2100),
    data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Obrigatório para fechar; ignorado ao reabrir. */
    nome: z.string().trim().max(80).optional(),
    fechado: z.boolean(),
  }),
]);

/**
 * Fecha ou reabre a loja num feriado da cidade/estado (tipo "regional") ou num
 * dia escolhido com nome (tipo "proprio", "Outro dia fechado"). Só a gestão.
 */
export const definirDiasFechados = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: z.infer<typeof entradaDias>) => entradaDias.parse(d))
  .handler(async ({ data, context }): Promise<{ ok: true; alterados: number }> => {
    const ctx = context as unknown as Contexto;
    const { timeZone } = await lojaDaGestao(ctx, data.shopId);
    conferirAno(data.ano, timeZone);
    const hoje = hojeNoFuso(timeZone);

    let itens: Array<{ data: string; reason: string; title: string }>;
    if (data.tipo === "regional" && !data.fechado) {
      // Reabrir não depende da lista atual (o município pode ter mudado ou a fonte
      // corrigido a data): o banco só apaga a marca feriado_regional da loja inteira.
      itens = [...new Set(data.datas)].map((d) => {
        if (!d.startsWith(`${data.ano}-`)) throw new Error("A data é de outro ano.");
        return { data: d, reason: marcaRegional(d), title: "" };
      });
    } else if (data.tipo === "regional") {
      const municipio = await municipioDaLoja(ctx, data.shopId);
      if (!municipio)
        throw new Error("Escolha o município do estabelecimento em Configurações primeiro.");
      const porData = new Map(
        (await regionaisDaLoja(ctx, data.ano, municipio)).map((f) => [f.data, f]),
      );
      itens = [...new Set(data.datas)].map((d) => {
        const f = porData.get(d);
        if (!f)
          throw new Error(
            "Data não é feriado da cidade ou do estado do estabelecimento neste ano.",
          );
        return { data: d, reason: marcaRegional(d), title: `Feriado: ${f.nome}`.slice(0, 100) };
      });
    } else {
      const nome = data.nome?.trim() ?? "";
      if (data.fechado && !nome) throw new Error("Dê um nome ao dia fechado (ex.: Padroeiro).");
      if (!data.data.startsWith(`${data.ano}-`)) throw new Error("A data é de outro ano.");
      itens = [{ data: data.data, reason: marcaDiaFechado(data.data), title: `Fechado: ${nome}` }];
    }
    for (const i of itens) {
      if (i.data < hoje) throw new Error("Esse dia já passou.");
    }
    const corpo = await Promise.all(
      itens.map(async (i) => {
        if (!data.fechado) return { reason: i.reason };
        const [ini, fim] = await diaLocal(i.data, timeZone);
        return { reason: i.reason, title: i.title, starts_at: ini, ends_at: fim };
      }),
    );
    const alterados = await gravarDiasFechados(ctx, data.shopId, data.fechado, corpo);
    return { ok: true, alterados };
  });

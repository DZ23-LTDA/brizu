import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
// Sprint 3 — Agenda V2: blocks, recurrence, check-in, conflict checking.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  requireSupabaseAuth,
  requireSupabaseAuthOuSuporte,
} from "@/integrations/supabase/auth-middleware";
import {
  ERRO_DURACAO,
  ERRO_HORA_FINAL,
  ERRO_PASSADO,
  ERRO_SEM_DATA_NO_PERIODO,
  LIMITE_DO_DETALHE,
  LIMITE_DO_TITULO,
  MOTIVOS_DE_BLOQUEIO,
  ROTULO_DO_MOTIVO,
  duracaoLonga,
  erroDoTexto,
  type MotivoDeBloqueio,
  type Repeticao,
} from "@/lib/agenda/bloqueio";
import type { RespostaDesfazerChegada } from "@/lib/agenda-acoes";
import { MOTIVO_OCULTO } from "@/lib/conta/aba-do-suporte";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import type { Database } from "@/integrations/supabase/types";

// ---------------- Conflict check ----------------

// ---------------- Schedule blocks ----------------

/**
 * O PostgREST corta cada resposta em 1.000 linhas: a lista é lida em páginas, do
 * mais novo para o mais antigo. No teto (20 mil), o que fica de fora é o passado
 * mais distante, nunca as férias que vêm aí.
 */
const PAGINA_DE_BLOQUEIOS = 1000;
const MAXIMO_DE_PAGINAS = 20;

type BloqueioDoSuporte =
  Database["public"]["Functions"]["brizu_bloqueios_para_o_suporte"]["Returns"][number];

/** O bloqueio que o suporte lê, na forma da lista da equipe. */
function bloqueioSemTexto(b: BloqueioDoSuporte) {
  return {
    id: b.id,
    professional_id: b.professional_id,
    starts_at: b.starts_at,
    ends_at: b.ends_at,
    title: MOTIVO_OCULTO,
    reason: null,
    // brizu_bloqueios_para_o_suporte não devolve quem lançou nem se a repetição foi encerrada
    pelo_profissional: false,
    serie_id: b.serie_id,
    professional: b.profissional === null ? null : { name: b.profissional },
    serie:
      b.dia_da_semana === null
        ? null
        : {
            dia_da_semana: b.dia_da_semana,
            inicio: b.inicio,
            fim: b.fim,
            vale_ate: b.vale_ate,
            encerrada_em: null,
          },
  };
}

export const listScheduleBlocks = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuthOuSuporte])
  .validator((d: { shopId: string }) => z.object({ shopId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    // a tabela não chega ao suporte: a função entrega os períodos sem o que a equipe escreveu (20261124003578)
    const paginaDoSuporte = async (n: number) => {
      const { data: linhas, error } = await context.supabase
        .rpc("brizu_bloqueios_para_o_suporte", { _shop_id: data.shopId })
        .order("starts_at", { ascending: false })
        .order("id", { ascending: true })
        .range(n * PAGINA_DE_BLOQUEIOS, (n + 1) * PAGINA_DE_BLOQUEIOS - 1);
      if (error) throw error;
      return linhas.map(bloqueioSemTexto);
    };
    const paginaDaEquipe = async (n: number) => {
      const { data: linhas, error } = await context.supabase
        .from("barber_schedule_blocks")
        .select(
          "id, professional_id, starts_at, ends_at, title, reason, serie_id, pelo_profissional, professional:professionals(name), serie:brizu_bloqueios_semanais(dia_da_semana, inicio, fim, vale_ate, encerrada_em)",
        )
        .eq("shop_id", data.shopId)
        .order("starts_at", { ascending: false })
        .order("id", { ascending: true })
        .range(n * PAGINA_DE_BLOQUEIOS, (n + 1) * PAGINA_DE_BLOQUEIOS - 1);
      if (error) throw error;
      return linhas;
    };
    const pagina = context.emSuporte ? paginaDoSuporte : paginaDaEquipe;
    const lidos: Awaited<ReturnType<typeof paginaDaEquipe>> = [];
    for (let n = 0; n < MAXIMO_DE_PAGINAS; n += 1) {
      const linhas = await pagina(n);
      lidos.push(...linhas);
      if (linhas.length < PAGINA_DE_BLOQUEIOS) break;
    }
    return lidos.reverse();
  });

const PERIODO_DO_BLOQUEIO = {
  shopId: z.string().uuid(),
  professionalId: z.string().uuid().optional(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
};

type EntradaDoPeriodo = {
  shopId: string;
  professionalId?: string;
  startsAt: string;
  endsAt: string;
};

function exigirPeriodo(data: { startsAt: string; endsAt: string }): void {
  const inicio = new Date(data.startsAt);
  const fim = new Date(data.endsAt);
  if (fim <= inicio) throw new Error(ERRO_HORA_FINAL);
  if (duracaoLonga(inicio, fim)) throw new Error(ERRO_DURACAO);
}

/** Quantos atendimentos o aviso lista por nome; o total vem à parte. */
const MARCADOS_NA_LISTA = 50;

/**
 * Atendimentos em aberto que o período pega. Bloquear não mexe neles: a tela
 * mostra a lista antes, para a loja remarcar ou cancelar um a um.
 */
export const atendimentosNoBloqueio = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: EntradaDoPeriodo) => z.object(PERIODO_DO_BLOQUEIO).parse(d))
  .handler(async ({ data, context }) => {
    exigirPeriodo(data);
    let q = context.supabase
      .from("appointments")
      .select(
        "id, starts_at, client:clients(name), service:services(name), professional:professionals(name)",
        { count: "exact" },
      )
      .eq("shop_id", data.shopId)
      .in("status", [...EM_ABERTO])
      .gt("ends_at", data.startsAt)
      .lt("starts_at", data.endsAt);
    if (data.professionalId) q = q.eq("professional_id", data.professionalId);
    const {
      data: linhas,
      count,
      error,
    } = await q.order("starts_at", { ascending: true }).limit(MARCADOS_NA_LISTA);
    if (error) throw error;
    const atendimentos = (linhas ?? []).map((a) => ({
      id: a.id,
      starts_at: a.starts_at,
      cliente: a.client?.name ?? "Cliente",
      servico: a.service?.name ?? null,
      profissional: a.professional?.name ?? null,
    }));
    return { total: count ?? atendimentos.length, atendimentos };
  });

const TEXTO_DO_BLOQUEIO = {
  motivo: z.enum(MOTIVOS_DE_BLOQUEIO),
  qual: z.string().max(LIMITE_DO_TITULO).optional(),
  detalhe: z.string().max(LIMITE_DO_DETALHE).optional(),
};

const tituloDoBloqueio = (motivo: MotivoDeBloqueio, qual?: string) =>
  motivo === "outro" ? (qual ?? "").trim() : ROTULO_DO_MOTIVO[motivo];

const RECUSA_DO_BLOQUEIO: Record<string, string> = {
  SEM_PERMISSAO: "Você não tem permissão para lançar bloqueios neste estabelecimento.",
  SOMENTE_LEITURA: "O estabelecimento está em modo de leitura. Nada foi bloqueado.",
  PROFISSIONAL: "Esse profissional não é deste estabelecimento.",
  TEXTO: "Confira o motivo e o detalhe.",
};

type Marcados = {
  total: number;
  atendimentos: Array<{
    id: string;
    starts_at: string;
    cliente: string;
    servico: string | null;
    profissional: string | null;
  }>;
};

/** O banco devolve o cliente sem nome como nulo. */
function lerMarcados(raw: unknown): Marcados {
  const r = raw as {
    total: number;
    atendimentos: Array<
      Omit<Marcados["atendimentos"][number], "cliente"> & { cliente: string | null }
    >;
  };
  return {
    total: r.total,
    atendimentos: r.atendimentos.map((a) => ({ ...a, cliente: a.cliente ?? "Cliente" })),
  };
}

/** Lançado: quem ficou embaixo do bloqueio, lido com a trava das reservas. Recusado: a frase para a tela. */
function marcadosDaResposta(raw: unknown, recusas: Record<string, string>): Marcados {
  const r = raw as { ok: boolean; code?: string; marcados?: unknown };
  if (!r.ok) throw new Error(recusas[r.code ?? ""] ?? "Não deu para bloquear.");
  return lerMarcados(r.marcados);
}

export const createScheduleBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: EntradaDoPeriodo & { motivo: MotivoDeBloqueio; qual?: string; detalhe?: string }) =>
      z.object({ ...PERIODO_DO_BLOQUEIO, ...TEXTO_DO_BLOQUEIO }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const erro = erroDoTexto(data.motivo, data.qual ?? "", data.detalhe ?? "");
    if (erro) throw new Error(erro);
    exigirPeriodo(data);
    const { data: raw, error } = await context.supabase.rpc("brizu_criar_bloqueio", {
      _shop_id: data.shopId,
      _professional_id: data.professionalId,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _titulo: tituloDoBloqueio(data.motivo, data.qual),
      _detalhe: data.detalhe?.trim() || undefined,
    });
    if (error) throw error;
    return marcadosDaResposta(raw, {
      ...RECUSA_DO_BLOQUEIO,
      PERIODO: ERRO_PASSADO,
      JA_EXISTE: "Esse bloqueio já existe.",
    });
  });

export const deleteScheduleBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: apagados, error } = await context.supabase
      .from("barber_schedule_blocks")
      .delete()
      .eq("id", data.id)
      .select("id");
    if (error) throw error;
    // a política recusa em silêncio (nenhuma linha): não dizer que removeu
    if (!apagados || apagados.length === 0) {
      throw new Error("Este bloqueio já não existe ou você não tem permissão para remover.");
    }
    return { ok: true };
  });

// ---------------- O profissional bloqueia a própria agenda ----------------

const MEU_PERIODO = {
  professionalId: z.string().uuid(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
};
type MeuPeriodo = { professionalId: string; startsAt: string; endsAt: string };

/** Quem já está marcado na agenda do próprio profissional (o banco recusa a de colega). */
export const meusMarcadosNoPeriodo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: MeuPeriodo) => z.object(MEU_PERIODO).parse(d))
  .handler(async ({ data, context }) => {
    exigirPeriodo(data);
    const { data: raw, error } = await context.supabase.rpc("brizu_meus_marcados_no_periodo", {
      _professional_id: data.professionalId,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
    });
    if (error) throw error;
    return lerMarcados(raw);
  });

export const bloquearMinhaAgenda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: MeuPeriodo & { motivo: MotivoDeBloqueio; qual?: string; detalhe?: string }) =>
    z.object({ ...MEU_PERIODO, ...TEXTO_DO_BLOQUEIO }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const erro = erroDoTexto(data.motivo, data.qual ?? "", data.detalhe ?? "");
    if (erro) throw new Error(erro);
    exigirPeriodo(data);
    const { data: raw, error } = await context.supabase.rpc("brizu_bloquear_minha_agenda", {
      _professional_id: data.professionalId,
      _starts_at: data.startsAt,
      _ends_at: data.endsAt,
      _titulo: tituloDoBloqueio(data.motivo, data.qual),
      _detalhe: data.detalhe?.trim() || undefined,
    });
    if (error) throw error;
    const marcados = marcadosDaResposta(raw, {
      ...RECUSA_DO_BLOQUEIO,
      SEM_PERMISSAO: "Você só pode bloquear a sua própria agenda, com o seu cadastro ativo.",
      PERIODO: ERRO_PASSADO,
      JA_EXISTE: "Você já bloqueou esse período.",
      LIMITE: "Você chegou ao limite de 100 bloqueios em aberto. Remova algum para lançar outro.",
      DESLIGADO:
        "O estabelecimento não deixa profissionais bloquearem este período. Fale com a gerência.",
      RESERVA_EM_ANDAMENTO:
        "Alguém está pagando uma reserva nesse horário. Tente de novo em alguns minutos.",
      OCUPADO:
        "Há atendimento marcado nesse período. Folga só em horário vazio: fale com a recepção.",
    });
    // sem esperar, nem pela carga do módulo: o horário já está fechado, e nada daqui pode virar erro para quem bloqueou
    void import("@/lib/agenda/aviso-de-bloqueio.server")
      .then((m) => m.avisarGestaoDoBloqueio((raw as { id: string }).id, context.userId))
      .catch((e: unknown) => logger.error("[bloqueio] o aviso à gestão não carregou", e));
    // o id é o que o "Desfazer" da tela remove
    return { ...marcados, id: (raw as { id: string }).id };
  });

const RECUSA_DO_ATENDER: Record<string, string> = {
  SEM_PERMISSAO: "Você só pode atender na sua própria agenda, com o seu cadastro ativo.",
  DESLIGADO: "O estabelecimento não deixa profissionais atenderem sem hora marcada.",
  SOMENTE_LEITURA:
    "Os atendimentos novos estão pausados neste estabelecimento. Nada foi marcado. Fale com a gerência.",
  CLIENTE: "Confira o nome do cliente.",
  SERVICO: "Você não faz esse serviço, ou ele não está mais disponível.",
  FORA_DO_EXPEDIENTE: "Agora está fora do horário de funcionamento. Fale com a recepção.",
};

/** Quem chegou sem hora, na agenda de quem chama: começa agora. As regras, o preço e a duração são do banco. */
export const atenderAgora = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; serviceId: string; clientId?: string; nome?: string }) =>
    z
      .object({
        professionalId: z.string().uuid(),
        serviceId: z.string().uuid(),
        clientId: z.string().uuid().optional(),
        nome: z.string().max(80).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_atender_agora", {
      _professional_id: data.professionalId,
      _service_id: data.serviceId,
      _client_id: data.clientId,
      _nome: data.clientId ? undefined : data.nome?.trim(),
    });
    if (error) throw error;
    const r = raw as { ok: boolean; code?: string; livres?: number };
    if (!r.ok) {
      throw new Error(
        r.code === "OCUPADO"
          ? `Há ${r.livres ?? 0} minutos livres até o próximo horário.`
          : (RECUSA_DO_ATENDER[r.code ?? ""] ??
              "Não deu para começar o atendimento. Tente de novo."),
      );
    }
    return { ok: true as const };
  });

/** Um atendimento que anda com o atraso; `impede` diz por que ele não cabe na hora nova. */
export type AtendimentoDoAtraso = {
  id: string;
  de: string;
  para: string;
  fim: string;
  impede: "PAGAMENTO" | "LIMITE" | "FORA_DO_EXPEDIENTE" | "BLOQUEADO" | "GOOGLE" | "OCUPADO" | null;
  cliente: string | null;
  tem_como_avisar: boolean;
};
type RecusaDoAtraso = "SEM_PERMISSAO" | "DESLIGADO" | "SOMENTE_LEITURA" | "MINUTOS";
const ATRASO = {
  professionalId: z.string().uuid(),
  minutos: z.union([z.literal(10), z.literal(15), z.literal(30)]),
};

/** Quem anda se o dono da agenda atrasar. Não muda nada. */
export const previaDoAtraso = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; minutos: 10 | 15 | 30 }) => z.object(ATRASO).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_previa_do_atraso", {
      _professional_id: data.professionalId,
      _minutos: data.minutos,
    });
    if (error) throw error;
    return raw as unknown as
      | { ok: true; lista: AtendimentoDoAtraso[] }
      | { ok: false; code: RecusaDoAtraso };
  });

/** Empurra os atendimentos da lista conferida, todos ou nenhum. O aviso aos clientes sai pela fila. */
export const avisarAtraso = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      professionalId: string;
      minutos: 10 | 15 | 30;
      visto: Pick<AtendimentoDoAtraso, "id" | "de" | "para">[];
    }) =>
      z
        .object({
          ...ATRASO,
          visto: z
            .array(
              z.object({
                id: z.string().uuid(),
                de: z.string().datetime({ offset: true }),
                para: z.string().datetime({ offset: true }),
              }),
            )
            .min(1)
            .max(100),
        })
        .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_avisar_atraso", {
      _professional_id: data.professionalId,
      _minutos: data.minutos,
      _visto: data.visto,
    });
    if (error) throw error;
    return raw as unknown as
      | { ok: true; idempotente: boolean; movidos?: number }
      | { ok: false; code: RecusaDoAtraso | "LISTA" }
      | { ok: false; code: "LISTA_MUDOU" | "NAO_CABE"; lista: AtendimentoDoAtraso[] };
  });

export const desbloquearMinhaAgenda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_desbloquear_minha_agenda", {
      _bloqueio_id: data.id,
    });
    if (error) throw error;
    if (!(raw as { ok: boolean }).ok) {
      throw new Error("Este bloqueio já acabou, já foi removido ou não foi lançado por você.");
    }
    return { ok: true };
  });

// ---------------- Bloqueio que repete toda semana ----------------

const DATA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const HORA = z.string().regex(/^\d{2}:\d{2}$/);
const REPETICAO = {
  shopId: z.string().uuid(),
  professionalId: z.string().uuid().optional(),
  diaDaSemana: z.number().int().min(0).max(6),
  valeDe: DATA,
  valeAte: DATA.optional(),
  inicio: HORA.optional(),
  fim: HORA.optional(),
};
type EntradaDaRepeticao = Repeticao & { shopId: string; professionalId?: string };

const argumentosDaRepeticao = (d: EntradaDaRepeticao) => ({
  _shop_id: d.shopId,
  _professional_id: d.professionalId,
  _dia_da_semana: d.diaDaSemana,
  _vale_de: d.valeDe,
  _vale_ate: d.valeAte,
  _inicio: d.inicio,
  _fim: d.fim,
});

const RECUSA_DA_REPETICAO: Record<string, string> = {
  ...RECUSA_DO_BLOQUEIO,
  PERIODO: ERRO_SEM_DATA_NO_PERIODO,
  JA_EXISTE: "Esse bloqueio toda semana já existe.",
  LIMITE: "O estabelecimento chegou ao limite de 200 bloqueios que repetem toda semana.",
};

/** O mesmo aviso de atendimentosNoBloqueio, nas datas da repetição (até 12 meses). */
export const atendimentosNoBloqueioSemanal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: EntradaDaRepeticao) => z.object(REPETICAO).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc(
      "brizu_atendimentos_no_bloqueio_semanal",
      argumentosDaRepeticao(data),
    );
    if (error) throw error;
    return lerMarcados(raw);
  });

export const createWeeklyBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: EntradaDaRepeticao & { motivo: MotivoDeBloqueio; qual?: string; detalhe?: string }) =>
      z.object({ ...REPETICAO, ...TEXTO_DO_BLOQUEIO }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const erro = erroDoTexto(data.motivo, data.qual ?? "", data.detalhe ?? "");
    if (erro) throw new Error(erro);
    const { data: raw, error } = await context.supabase.rpc("brizu_criar_bloqueio_semanal", {
      ...argumentosDaRepeticao(data),
      _titulo: tituloDoBloqueio(data.motivo, data.qual),
      _detalhe: data.detalhe?.trim() || undefined,
    });
    if (error) throw error;
    return marcadosDaResposta(raw, RECUSA_DA_REPETICAO);
  });

export const endWeeklyBlock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { serieId: string }) => z.object({ serieId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_encerrar_bloqueio_semanal", {
      _serie_id: data.serieId,
    });
    if (error) throw error;
    if (!(raw as { ok: boolean }).ok) {
      throw new Error("Este bloqueio já não existe ou você não tem permissão para remover.");
    }
    return { ok: true };
  });

// ---------------- Recurrence (materialize next N occurrences) ----------------

type Freq = "WEEKLY" | "BIWEEKLY" | "MONTHLY";

/** uma data da prévia da série (brizu_prever_recorrencia, migração 20261124002470) */
export type DataDaPrevia = {
  ordem: number;
  starts_at: string;
  ends_at: string;
  /** o dia não existe no mês (31 em abril): caiu no último dia do mês */
  ultimo_dia_do_mes: boolean;
  /** avisos que a pessoa pode confirmar nesta data */
  avisos: Array<"fora_do_expediente" | "conflito_google">;
  /** a data não se cria: feriado, bloqueio, ocupado, reservado_pagamento, passado… */
  recusa: string | null;
};

/** o mesmo mapeamento de recusa da série para a prévia e a criação */
function erroDaSerie(code: string): Error {
  // os mesmos erros de antes para quem já tratava (e os novos com o código do banco)
  if (code === "NAO_ENCONTRADO") return new Error("not_authorized");
  if (code === "PLANO_SEM_AGENDA") return new Error("plan_no_agenda");
  return new Error(code);
}

const SerieSchema = z.object({
  parentId: z.string().uuid(),
  freq: z.enum(["WEEKLY", "BIWEEKLY", "MONTHLY"]),
  count: z.number().int().min(1).max(52),
});

/**
 * Prévia da tela "Repetir": cada data da série com o que conflita, decidido pelo
 * banco (a mesma reserva da equipe, desfeita). Nada é gravado; mesmas
 * permissões da criação.
 */
export const previewRecurringAppointments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { parentId: string; freq: Freq; count: number }) => SerieSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_prever_recorrencia", {
      _parent_id: data.parentId,
      _freq: data.freq,
      _count: data.count,
    });
    if (error) throw new Error("previa_falhou");
    const r = raw as { ok: true; datas: DataDaPrevia[] } | { ok: false; code: string };
    if (!r.ok) throw erroDaSerie(r.code);
    return { ok: true as const, datas: r.datas };
  });

export const createRecurringAppointments = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(
    (d: {
      parentId: string;
      freq: Freq;
      count: number;
      confirmarExpedienteEm?: string[];
      confirmarGoogleEm?: string[];
    }) =>
      SerieSchema.extend({
        // as datas (starts_at da prévia) em que a pessoa confirmou cada aviso
        confirmarExpedienteEm: z
          .array(z.string().datetime({ offset: true }))
          .max(52)
          .optional(),
        confirmarGoogleEm: z
          .array(z.string().datetime({ offset: true }))
          .max(52)
          .optional(),
      }).parse(d),
  )
  .handler(async ({ data, context }) => {
    /*
     * Pela função do banco brizu_criar_recorrencia (migração 20261124001940): antes a
     * marca do pai era um UPDATE pela sessão (falhava calado: `authenticated` só lê
     * appointments) e os filhos eram ligados um a um pelo cliente admin. A função
     * confere quem chama (operadores ou o profissional do atendimento), o plano e o
     * modo leitura, cria cada repetição pelo caminho de book_appointment_admin (choque
     * e bloqueio conferidos lá) e liga pai e filhos NA MESMA transação; uma série só.
     * Desde a 20261124002470 o banco REVALIDA cada data (a prévia pode ter ficado
     * velha) e só confirma o aviso nas datas da lista correspondente.
     */
    const { data: raw, error } = await context.supabase.rpc("brizu_criar_recorrencia", {
      _parent_id: data.parentId,
      _freq: data.freq,
      _count: data.count,
      _confirmar_expediente_em: data.confirmarExpedienteEm ?? [],
      _confirmar_google_em: data.confirmarGoogleEm ?? [],
    });
    if (error) throw new Error("recorrencia_falhou");
    const r = raw as
      | {
          ok: true;
          created: number;
          criadas: Array<{ appointment_id: string; starts_at: string; ultimo_dia_do_mes: boolean }>;
          skipped: Array<{ starts_at: string; reason: string }>;
        }
      | { ok: false; code: string };
    if (!r.ok) throw erroDaSerie(r.code);
    const created = r.created;
    const criadas = r.criadas;
    const skipped = r.skipped;

    // dados do pai só para o aviso ao motor de vendas (leitura; a sessão lê appointments)
    const { data: parent } = await context.supabase
      .from("appointments")
      .select("shop_id, client_id")
      .eq("id", data.parentId)
      .maybeSingle();
    // PR-028: notify sales engine after recurring bookings (best-effort).
    if (created > 0 && parent?.client_id && parent?.shop_id) {
      try {
        const { attemptOpportunityConversion } =
          await import("@/lib/sofia/sofia-sales-hint-persistence.server");
        void attemptOpportunityConversion({
          shopId: parent.shop_id,
          customerId: parent.client_id as string,
          source: "internal_recurrence",
        });
      } catch {
        /* ignore */
      }
    }
    return { ok: true, created, criadas, skipped };
  });

/** Conta a chegada ao profissional do horário. A resposta não espera o push nem depende dele. */
function avisarChegada(lojaId: string, agendamentoId: string, autor: string | null): void {
  void import("@/lib/infra/push-da-equipe.server")
    .then((m) => m.avisarChegadaDoCliente({ lojaId, agendamentoId, autor }))
    .catch(() => logger.warn("[checkin] chegada gravada, mas o aviso ao profissional falhou"));
}

// ---------------- QR Check-in ----------------

export const checkInByToken = createServerFn({ method: "POST" })
  .validator((d: { token: string }) => z.object({ token: z.string().min(8).max(64) }).parse(d))
  .handler(async ({ data }) => {
    /*
     * Fluxo PRÉ-AUTENTICAÇÃO: o token de 256 bits é a credencial, então não há
     * sessão para exigir. Os outros três fluxos pré-auth do produto (passkey,
     * OTP, resgate de convite) já limitam tentativas; este era o único sem —
     * força bruta é inviável contra 256 bits, mas cada tentativa custa uma
     * consulta ao banco, e o padrão do produto tem que ser um só.
     */
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const ip = getClientIp(getRequest());
    const rl = await checkRateLimit(`checkin:token:${ip}`, 30, 300);
    if (!rl.allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    /*
     * O check-in é da função do banco brizu_checkin_por_token (migração
     * 20261124001920): acha o atendimento pelo token, trava a linha, só aceita
     * atendimento em aberto e grava o histórico. Antes este UPDATE punha
     * 'confirmed' sem olhar o status e ressuscitava atendimento cancelado ou
     * concluído; e o atendimento marcado como falta só volta pelo desfazer da
     * gerência (EM_FALTA). A resposta e o aviso usam SÓ o atendimento que a função
     * travou (appointment_id devolvido), não uma leitura feita antes pelo token
     * (achado do Codex: token trocado no meio apontaria outro atendimento).
     */
    const { data: raw, error: ciErr } = await supabaseAdmin.rpc("brizu_checkin_por_token", {
      _token: data.token,
    });
    if (ciErr) throw new Error("Não foi possível registrar a chegada. Tente de novo.");
    const r = raw as
      | {
          ok: true;
          ja_feito: boolean;
          appointment_id: string;
          shop_id: string;
          starts_at: string;
        }
      | { ok: false; code: "NAO_ENCONTRADO" | "EM_FALTA" | "ENCERRADO" | "FORA_DO_HORARIO" };
    if (!r.ok) {
      return {
        ok: false as const,
        error:
          r.code === "EM_FALTA"
            ? ("em_falta" as const)
            : r.code === "ENCERRADO"
              ? ("encerrado" as const)
              : // chegada nova só de 30 min antes do início até o fim previsto
                // (migração 20261124001950)
                r.code === "FORA_DO_HORARIO"
                ? ("fora_do_horario" as const)
                : ("not_found" as const),
      };
    }
    // a chegada JÁ foi gravada; loja e horário vêm da própria função (atendimento
    // travado). Só os NOMES dependem desta leitura: se falhar, a página mostra a
    // confirmação sem eles e o aviso à loja sai mesmo assim (rodadas 4 e 6)
    const { data: apt, error } = await supabaseAdmin
      .from("appointments")
      .select("clients(name), services(name)")
      .eq("id", r.appointment_id)
      .maybeSingle();
    if (error || !apt) logger.warn("[checkin] chegada gravada, mas a leitura dos nomes falhou");
    const nomes = (apt ?? null) as {
      clients: { name: string } | null;
      services: { name: string } | null;
    } | null;
    /*
     * Vitrine isolada (G1b): a página do check-in mostra a identidade DESTA loja
     * (nome, endereço da página e telefone comercial), nunca o diretório. Leitura
     * própria pelo shop_id que a função do banco devolveu (o do atendimento
     * travado), independente da leitura dos nomes: se esta falhar, a página ainda
     * mostra a loja; se a da loja falhar, a chegada segue confirmada.
     */
    const { data: lojaLida, error: erroLoja } = await supabaseAdmin
      .from("shops")
      .select("name, slug, phone, timezone")
      .eq("id", r.shop_id)
      .maybeSingle();
    if (erroLoja || !lojaLida)
      logger.warn("[checkin] chegada gravada, mas a leitura da loja falhou");
    const loja = (lojaLida ?? null) as {
      name: string | null;
      slug: string | null;
      phone: string | null;
      timezone: string | null;
    } | null;
    const dadosDoAtendimento = {
      clientName: nomes?.clients?.name ?? "",
      serviceName: nomes?.services?.name ?? "",
      shopName: loja?.name ?? "",
      shopSlug: loja?.slug ?? null,
      shopPhone: loja?.phone ?? null,
      // nulo quando a leitura da loja falhou: a página usa o relógio do aparelho
      shopTimezone: loja?.timezone ?? null,
      startsAt: r.starts_at,
    };
    if (r.ja_feito) {
      return { ok: true as const, already: true, appointment: dadosDoAtendimento };
    }

    avisarChegada(r.shop_id, r.appointment_id, null);

    // Fire-and-forget: notifica n8n. Nunca quebra o check-in do cliente.
    const n8nUrl = lerAmbiente("N8N_CHECKIN_WEBHOOK_URL");
    if (n8nUrl) {
      fetch(n8nUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": lerAmbiente("N8N_WEBHOOK_SECRET") ?? "",
        },
        body: JSON.stringify({
          event: "checkin.confirmed",
          shop_id: r.shop_id,
          appointment_id: r.appointment_id,
          client_name: dadosDoAtendimento.clientName,
          service_name: dadosDoAtendimento.serviceName,
          starts_at: r.starts_at,
          checked_in_at: new Date().toISOString(),
        }),
      }).catch((err) => {
        logger.error("[checkin] falha ao notificar n8n:", err);
      });
    }

    return { ok: true as const, already: false, appointment: dadosDoAtendimento };
  });

/**
 * Check-in pela equipe (Operação de Hoje). Pela função do banco
 * brizu_checkin_atendimento (migração 20261124001920): operadores da loja ou o
 * profissional do atendimento; só atendimento em aberto; grava o histórico. O
 * UPDATE direto pelo navegador falhava ("permission denied": authenticated só lê
 * appointments).
 */
export const checkInPelaEquipe = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string; appointmentId: string }) =>
    z.object({ shopId: z.string().uuid(), appointmentId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    // o atendimento é desta loja (a função confere quem chama; aqui, a loja da tela)
    const { data: apt, error } = await context.supabase
      .from("appointments")
      .select("id")
      .eq("id", data.appointmentId)
      .eq("shop_id", data.shopId)
      .maybeSingle();
    if (error) throw new Error("Não foi possível conferir o atendimento.");
    if (!apt) return { ok: false as const, code: "NAO_ENCONTRADO" as const };
    const { data: raw, error: ciErr } = await context.supabase.rpc("brizu_checkin_atendimento", {
      _appointment_id: data.appointmentId,
    });
    if (ciErr) throw new Error("Não foi possível registrar a chegada.");
    const r = raw as
      | { ok: true; ja_feito: boolean }
      | {
          ok: false;
          code: "NAO_ENCONTRADO" | "EM_FALTA" | "ENCERRADO" | "SEM_SESSAO" | "LOJA_SOMENTE_LEITURA";
        };
    if (r.ok && !r.ja_feito) avisarChegada(data.shopId, data.appointmentId, context.userId);
    return r;
  });

/**
 * Desfazer uma chegada registrada por engano (Agenda). Pela função do banco
 * brizu_desfazer_chegada (migração 20261124001950): só a dona ou a gerência, com
 * motivo; o atendimento volta a poder virar falta; grava quem, quando e por quê.
 */
export const desfazerChegada = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { appointmentId: string; motivo: string }) =>
    z.object({ appointmentId: z.string().uuid(), motivo: z.string().max(500) }).parse(d),
  )
  .handler(async ({ data, context }): Promise<RespostaDesfazerChegada> => {
    const { data: raw, error } = await context.supabase.rpc("brizu_desfazer_chegada", {
      _appointment_id: data.appointmentId,
      _motivo: data.motivo,
    });
    if (error) throw new Error("Não foi possível desfazer a chegada.");
    if (!raw) throw new Error("Não foi possível desfazer a chegada.");
    return raw as RespostaDesfazerChegada;
  });

// ---------------- Cancelamento pelo cliente (link do token) ----------------

/**
 * O cliente cancela o proprio agendamento pelo mesmo link do check-in.
 *
 * O RPC `cancel_appointment` ja autoriza "o proprio cliente", mas nao havia
 * nenhuma tela que o chamasse -- o §4 do Goal (passo 11, "cancelar") nao
 * fechava. O token de 256 bits e a credencial, como no check-in.
 */
export const cancelByToken = createServerFn({ method: "POST" })
  .validator((d: { token: string }) => z.object({ token: z.string().min(8).max(64) }).parse(d))
  .handler(async ({ data }) => {
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const ip = getClientIp(getRequest());
    const rl = await checkRateLimit(`cancel:token:${ip}`, 20, 300);
    if (!rl.allowed) throw new Error("Muitas tentativas. Aguarde um instante.");

    // A regra é a do link do /horario e fica no banco (20261124003105): horário
    // já começado, janela de cobrança, pagamento online e loja sem plano voltam
    // como motivo, sem cancelar. O token é a credencial; a função prende o
    // horário e reconfere tudo antes de cancelar.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // os dados do aviso ao n8n antes de cancelar: depois, uma leitura que falhe
    // perderia o aviso de um cancelamento já feito. Sem eles, não cancela.
    const { data: apt, error: erroLeitura } = await supabaseAdmin
      .from("appointments")
      .select("id, starts_at")
      .eq("check_in_token", data.token)
      .maybeSingle();
    if (erroLeitura) throw erroLeitura;
    const { data: resultado, error } = await supabaseAdmin.rpc("brizu_cancelar_pelo_checkin", {
      _token: data.token,
    });
    if (error) throw error;
    switch (resultado) {
      case "cancelado":
        break;
      // já cancelado: responde ok para a tela não assustar o cliente
      case "ja_cancelado":
        return { ok: true as const, already: true, status: "canceled" as const };
      case "invalido":
        return { ok: false as const, error: "not_found" };
      // concluído ou falta: não há o que cancelar, nunca mostrar "cancelado"
      case "encerrado":
        return { ok: false as const, error: "already_closed" };
      case "janela":
      case "pago_online":
      case "iniciado":
      case "loja_indisponivel":
        return { ok: false as const, error: resultado };
      default:
        return { ok: false as const, error: "cancel_failed" };
    }

    const n8nUrl = lerAmbiente("N8N_CHECKIN_WEBHOOK_URL");
    if (n8nUrl && apt) {
      fetch(n8nUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-webhook-secret": lerAmbiente("N8N_WEBHOOK_SECRET") ?? "",
        },
        body: JSON.stringify({
          event: "appointment.cancelled_by_client",
          appointment_id: apt.id,
          starts_at: apt.starts_at,
          reason: null,
        }),
      }).catch((err) => {
        logger.error("[cancel] falha ao notificar n8n:", err);
      });
    }

    return { ok: true as const, already: false, status: "canceled" as const };
  });

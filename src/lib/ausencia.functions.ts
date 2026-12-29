// Ausência do profissional (1.213): as regras, os papéis e o que cada um lê são do banco (20261124003473).
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { argumentosDoVisto, MENSAGEM_OUTRA_PESSOA_MUDOU } from "@/lib/agenda-acoes";
import { logger } from "@/lib/infra/logger";

const RECUSA: Record<string, string> = {
  SEM_PERMISSAO: "Você não pode registrar a ausência desta pessoa.",
  SOMENTE_LEITURA: "Os lançamentos estão pausados neste estabelecimento. Fale com a gerência.",
  TEXTO: "O motivo pode ter até 300 caracteres.",
  PERIODO: "Confira o período: ele precisa terminar depois de agora.",
  JA_EXISTE: "Já há um pedido ou uma ausência nesse período.",
  LIMITE: "Há pedidos demais sem resposta. Retire algum antes de pedir outro.",
  NAO_ENCONTRADO: "Este pedido não está mais disponível.",
  A_PROPRIA: "A própria folga é aprovada pela dona ou pela sócia.",
  JA_DECIDIDA: "Este pedido já foi respondido.",
};
type Resposta = {
  ok: boolean;
  code?: string;
  id?: string;
  marcados?: number;
  aprovada?: boolean;
  idempotente?: boolean;
};

function aceita(raw: unknown): Resposta {
  const r = raw as Resposta;
  if (!r.ok) throw new Error(RECUSA[r.code ?? ""] ?? "Não deu para concluir. Tente de novo.");
  return r;
}

/** Sem esperar: a agenda já mudou, e falha no aviso não pode virar erro para quem avisou. */
function avisarEquipe(ausenciaId: string, autorId: string): void {
  void import("@/lib/agenda/aviso-de-ausencia.server")
    .then((m) => m.avisarEquipeDaAusencia(ausenciaId, autorId))
    .catch((e: unknown) => logger.error("[ausencia] o aviso à equipe não carregou", e));
}

export type Ausencia = {
  id: string;
  profissional_id: string;
  profissional: string;
  tipo: "hoje" | "folga";
  situacao: "pedida" | "ativa";
  inicio: string;
  fim: string;
  /** só a gestão e a própria pessoa recebem */
  motivo: string | null;
  minha: boolean;
  /** quem lê aprova, recusa e desfaz */
  decide: boolean;
  marcados: number;
};

const uuid = z.string().uuid();
const motivo = z.string().max(300).optional();

export const listarAusencias = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { shopId: string }) => z.object({ shopId: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_ausencias_do_estabelecimento", {
      _shop_id: data.shopId,
    });
    if (error) throw error;
    return (raw ?? []) as unknown as Ausencia[];
  });

export const naoVouHoje = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; motivo?: string }) =>
    z.object({ professionalId: uuid, motivo }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_nao_vou_hoje", {
      _professional_id: data.professionalId,
      _motivo: data.motivo?.trim() || undefined,
    });
    if (error) throw error;
    const r = aceita(raw);
    if (!r.idempotente) avisarEquipe(r.id!, context.userId);
    return { marcados: r.marcados ?? 0 };
  });

export const pedirFolga = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { professionalId: string; inicio: string; fim: string; motivo?: string }) =>
    z
      .object({
        professionalId: uuid,
        inicio: z.string().datetime(),
        fim: z.string().datetime(),
        motivo,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_pedir_folga", {
      _professional_id: data.professionalId,
      _inicio: data.inicio,
      _fim: data.fim,
      _motivo: data.motivo?.trim() || undefined,
    });
    if (error) throw error;
    const r = aceita(raw);
    avisarEquipe(r.id!, context.userId);
    return { aprovada: r.aprovada === true };
  });

export const decidirFolga = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string; aprovar: boolean }) =>
    z.object({ id: uuid, aprovar: z.boolean() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_decidir_folga", {
      _ausencia_id: data.id,
      _aprovar: data.aprovar,
    });
    if (error) throw error;
    aceita(raw);
    return { ok: true as const };
  });

export const desfazerAusencia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_desfazer_ausencia", {
      _ausencia_id: data.id,
    });
    if (error) throw error;
    aceita(raw);
    return { ok: true as const };
  });

export type HorarioParaResolver = {
  id: string;
  inicio: string;
  fim: string;
  cliente: string | null;
  servico: string | null;
  sinal: "pago" | "andamento" | null;
  para: Array<{ id: string; nome: string }>;
};

export const listarHorariosDaAusencia = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { id: string }) => z.object({ id: uuid }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: raw, error } = await context.supabase.rpc("brizu_horarios_da_ausencia", {
      _ausencia_id: data.id,
    });
    if (error) throw error;
    const r = aceita(raw) as Resposta & { horarios: HorarioParaResolver[] };
    return r.horarios;
  });

const RECUSA_DO_HORARIO: Record<string, string> = {
  HORARIO_OCUPADO: "Esse profissional já tem outro horário aí.",
  HORARIO_RESERVADO_PAGAMENTO: "Há uma reserva sendo paga nesse horário.",
  BLOQUEADO: "A agenda desse profissional está bloqueada aí.",
  FORA_DO_EXPEDIENTE: "Está fora do horário de funcionamento. Mova pela agenda.",
  CONFLITO_GOOGLE: "A agenda do Google desse profissional está ocupada. Mova pela agenda.",
  PROFISSIONAL_NAO_ATENDE: "Esse profissional não faz o serviço.",
  OUTRA_PESSOA_MUDOU: MENSAGEM_OUTRA_PESSOA_MUDOU,
  VALOR_DIFERENTE: "Esse profissional atende com outro valor ou outra duração. Mova pela agenda.",
  LOJA_SOMENTE_LEITURA: "Os lançamentos estão pausados neste estabelecimento.",
  SEM_COMO_AVISAR: "Não há como avisar por aqui. Avise por telefone.",
  signal_owner_only: "Só a dona ou a sócia pode cancelar com devolução.",
  already_closed: "Este atendimento já foi encerrado.",
};
const naoFeito = (codigo?: string | null) =>
  RECUSA_DO_HORARIO[codigo ?? ""] ?? "Não deu para concluir. Confira a agenda.";

const ACAO = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("passar"), id: uuid, de: uuid, para: uuid, inicio: z.string() }),
  z.object({ acao: z.literal("oferecer"), id: uuid }),
  z.object({ acao: z.literal("cancelar"), id: uuid }),
]);
export type AcaoNoHorario = z.infer<typeof ACAO>;

/** Um horário por vez: a falha de um não desfaz os anteriores. Devolve a recusa em texto, ou null quando deu certo. */
export const resolverHorario = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: AcaoNoHorario) => ACAO.parse(d))
  .handler(async ({ data, context }): Promise<string | null> => {
    if (data.acao === "cancelar") {
      const { data: raw, error } = await context.supabase.rpc("cancel_appointment", {
        _appointment_id: data.id,
        _reason: "profissional ausente",
      });
      if (error) throw error;
      const linha = (Array.isArray(raw) ? raw[0] : raw) as { ok: boolean; error: string | null };
      return linha?.ok ? null : naoFeito(linha?.error);
    }
    const { data: raw, error } =
      data.acao === "oferecer"
        ? await context.supabase.rpc("brizu_oferecer_novo_horario", { _appointment_id: data.id })
        : await context.supabase.rpc("brizu_mover_atendimento", {
            _appointment_id: data.id,
            _professional_id: data.para,
            _starts_at: data.inicio,
            ...argumentosDoVisto({ profissional: data.de, inicio: data.inicio }),
          });
    if (error) throw error;
    const r = raw as { ok: boolean; code?: string };
    return r.ok ? null : naoFeito(r.code);
  });

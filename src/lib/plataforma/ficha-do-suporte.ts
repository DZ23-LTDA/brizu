/** Ficha do estabelecimento para o suporte: a forma do que o banco devolve e os textos da tela. */
import { z } from "zod";
import { dataCurta } from "@/lib/lgpd/datas";

export const MOTIVOS_DO_SUPORTE = {
  pedido_de_ajuda: "Pedido de ajuda",
  cobranca: "Problema de cobrança",
  falha_de_envio: "Falha de envio",
  dados_pessoais: "Pedido sobre dados pessoais",
  outro: "Outro",
} as const;
export type MotivoDoSuporte = keyof typeof MOTIVOS_DO_SUPORTE;
export const CODIGOS_DE_MOTIVO = Object.keys(MOTIVOS_DO_SUPORTE) as [
  MotivoDoSuporte,
  ...MotivoDoSuporte[],
];

const data = z.string().nullable();

/*
 * z.object tira o que não está escrito aqui: campo novo no banco não chega à tela sem passar por esta lista
 * (nada de cliente, conversa, ficha nem valor de venda).
 */
export const fichaDoSuporteSchema = z.object({
  segundos_restantes: z.number(),
  estabelecimento: z.object({
    nome: z.string(),
    criado_em: z.string(),
    suspenso_em: data,
    oculto_em: data,
    motivo_da_suspensao: z.string().nullable(),
    motivo_da_ocultacao: z.string().nullable(),
  }),
  /** bloco ausente: a leitura dele falhou (o nome está em `falhou`). Nulo: ninguém é responsável ainda */
  responsavel: z.object({ nome: z.string().nullable(), email: z.string().nullable() }).nullish(),
  cobranca: z
    .object({
      plano: z.string().nullable(),
      acesso: z.string().nullable(),
      situacao: z.string().nullable(),
      pago_ate: data,
      em_teste: z.boolean().nullable(),
      teste_ate: data,
      concessao: z.object({ acao: z.string(), ate: data }).nullable(),
      /** há conta de recebimento ativa (cartão ou Pix) */
      recebimentos: z.boolean(),
    })
    .optional(),
  uso: z.object({ profissionais_ativos: z.number(), limite: z.number().nullable() }).optional(),
  atividade: z.object({ ultimo_acesso: data, ultimo_agendamento: data }).optional(),
  envios: z
    .object({
      whatsapp: z.object({ situacao: z.string(), em: z.string() }).nullable(),
      falhas: z.array(
        z.object({
          canal: z.string(),
          tipo: z.string(),
          quantas: z.number(),
          ultima: z.string(),
        }),
      ),
    })
    .optional(),
  lgpd: z.object({ abertos: z.number(), prazo: data }).optional(),
  falhou: z.array(z.string()),
});
export type FichaDoSuporte = z.infer<typeof fichaDoSuporteSchema>;

const ate = (quando: string | null) => (quando ? ` até ${dataCurta(quando)}` : "");

/** A cobrança em uma frase. O que a plataforma decidiu (bloqueio, concessão) vem antes do que a Stripe diz. */
export function textoDaCobranca(c: NonNullable<FichaDoSuporte["cobranca"]>): string {
  if (c.concessao) {
    const { acao, ate: prazo } = c.concessao;
    if (acao === "cancel" || acao === "block") return "Bloqueado pela plataforma";
    if (acao === "trial") return `Teste dado pela plataforma${ate(prazo)}`;
    return prazo ? `Concessão da plataforma${ate(prazo)}` : "Concessão da plataforma, sem prazo";
  }
  switch (c.situacao) {
    case "past_due":
      return `Pagamento atrasado${c.pago_ate ? ` desde ${dataCurta(c.pago_ate)}` : ""}`;
    case "unpaid":
    case "incomplete":
    case "paused":
      return "Pagamento não confirmado";
    case "canceled":
    case "cancelled":
      return "Assinatura cancelada";
  }
  if (c.em_teste) return `Teste grátis${ate(c.teste_ate)}`;
  if (!c.plano || c.plano === "free") return "Sem assinatura";
  return `Em dia${ate(c.pago_ate)}`;
}

export function textoDoUso(u: NonNullable<FichaDoSuporte["uso"]>): string {
  const ativos = `${u.profissionais_ativos} ${u.profissionais_ativos === 1 ? "profissional ativo" : "profissionais ativos"}`;
  if (u.limite === null) return `${ativos}, sem limite`;
  return `${ativos}, de ${u.limite} no plano`;
}

const CANAL: Record<string, string> = {
  whatsapp: "WhatsApp",
  google_agenda: "Google Agenda",
  avisos: "Avisos do sistema",
  email: "E-mail",
};

/** Os tipos de public.domain_event_type que o suporte precisa distinguir; os outros são "evento". */
const TIPO: Record<string, string> = {
  mensagem: "mensagem",
  comprovante: "comprovante",
  WHATSAPP_REPLY_REQUESTED: "resposta automática",
  WHATSAPP_CAMPAIGN_RECIPIENT_REQUESTED: "campanha",
  WHATSAPP_BOOKING_REQUESTED: "agendamento pelo WhatsApp",
  WHATSAPP_BOOKING_CREATED: "agendamento pelo WhatsApp",
  APPOINTMENT_CREATED: "agendamento novo",
  APPOINTMENT_SERIES_CREATED: "agendamentos em série",
  APPOINTMENT_UPDATED: "agendamento alterado",
  APPOINTMENT_RESCHEDULED: "agendamento remarcado",
  APPOINTMENT_CANCELLED: "agendamento cancelado",
  APPOINTMENT_STATUS_CHANGED: "situação do agendamento",
  PAYMENT_CONFIRMED: "pagamento confirmado",
  PAYMENT_FAILED: "pagamento não feito",
};

export const nomeDaFalha = (canal: string, tipo: string) =>
  `${CANAL[canal] ?? "Outro canal"}, ${TIPO[tipo] ?? "evento"}`;

/** A situação gravada, sem consultar o provedor agora: por isso a data. */
export function textoDoWhatsapp(w: NonNullable<FichaDoSuporte["envios"]>["whatsapp"]): string {
  if (w === null) return "Não configurado";
  const situacao =
    w.situacao === "connected" ? "Conectado" : w.situacao === "error" ? "Com erro" : "Desconectado";
  return `${situacao} em ${dataCurta(w.em)}`;
}

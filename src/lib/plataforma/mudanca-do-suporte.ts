import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";

type Tabelas = Database["public"]["Tables"];
/** As tabelas que o suporte grava: private.brizu_suporte_portas('gravacao'), na 20261124003453. */
type Tabela =
  | "services"
  | "business_hours"
  | "professional_services"
  | "whatsapp_templates"
  | "whatsapp_auto_replies";
/** Coluna nova sem nome para a tela não compila. */
type Campos<T extends Tabela> = Record<
  Exclude<keyof Tabelas[T]["Row"], "created_at" | "updated_at">,
  string
>;

const CHAVES = { id: "Código", shop_id: "Estabelecimento" };

export const TABELAS_DO_SUPORTE: { [T in Tabela]: { nome: string; campos: Campos<T> } } = {
  services: {
    nome: "Serviços",
    campos: {
      ...CHAVES,
      active: "Ativo",
      buffer_minutes: "Intervalo depois do serviço",
      category: "Categoria",
      commission_pct: "Comissão",
      duration_minutes: "Duração",
      name: "Nome",
      preco_tipo: "Como o preço aparece",
      price: "Preço",
      public_visible: "Visível para agendamento público",
      return_after_days: "Retorno sugerido",
    },
  },
  business_hours: {
    nome: "Horário de funcionamento",
    campos: {
      ...CHAVES,
      break_end: "Fim do intervalo",
      break_start: "Início do intervalo",
      closed: "Fechado",
      closes_at: "Fechamento",
      opens_at: "Abertura",
      weekday: "Dia da semana",
    },
  },
  professional_services: {
    nome: "Serviços do profissional",
    campos: {
      shop_id: CHAVES.shop_id,
      duration_minutes: "Duração",
      price: "Preço",
      professional_id: "Profissional",
      service_id: "Serviço",
    },
  },
  whatsapp_templates: {
    nome: "Modelos do WhatsApp",
    campos: {
      ...CHAVES,
      active: "Ativo",
      body: "Mensagem",
      category: "Categoria",
      name: "Nome",
      variables: "Campos dinâmicos",
    },
  },
  whatsapp_auto_replies: {
    nome: "Respostas automáticas do WhatsApp",
    campos: {
      ...CHAVES,
      active: "Ativo",
      match_type: "Tipo de correspondência",
      name: "Nome",
      priority: "Prioridade",
      response_body: "Resposta",
      template_id: "Modelo",
      trigger_keywords: "Palavras-chave",
    },
  },
};

// só código: outro valor na chave não vai para a tela
const chave = z.record(z.string(), z.guid()).refine((c) => Object.keys(c).length > 0);
const comum = { tabela: z.string().min(1), linha: chave };
/** O que private.brizu_rastro_do_suporte grava em `metadata` (20261124003596). */
const gravado = z.discriminatedUnion("acao", [
  z.object({ ...comum, acao: z.literal("INSERT") }),
  z.object({ ...comum, acao: z.literal("DELETE") }),
  z.object({
    ...comum,
    acao: z.literal("UPDATE"),
    campos: z.array(z.string()),
    linha_nova: chave.optional(),
  }),
]);

const FEITO = { INSERT: "criada", UPDATE: "alterada", DELETE: "apagada" };

/** As frases da tela para um registro 'support.change'; null se faltar algo nele. */
export function frasesDaMudanca(metadata: unknown): string[] | null {
  const lido = gravado.safeParse(metadata);
  if (!lido.success) return null;
  const mudanca = lido.data;
  const { tabela, acao, linha } = mudanca;
  // o que a tela ainda não conhece aparece com o nome do banco
  const conhecida = Object.hasOwn(TABELAS_DO_SUPORTE, tabela)
    ? TABELAS_DO_SUPORTE[tabela as Tabela]
    : null;
  const nomes: Record<string, string> = conhecida?.campos ?? {};
  const nome = (campo: string) => (Object.hasOwn(nomes, campo) ? nomes[campo] : campo);
  const codigo = (c: z.infer<typeof chave>) =>
    Object.keys(c)
      .sort()
      .map((k) => (k === "id" ? `${c[k]}` : `${nome(k)} ${c[k]}`))
      .join(", ");

  const frases = [`${conhecida?.nome ?? tabela}: linha ${FEITO[acao]}`];
  if (mudanca.acao === "UPDATE") {
    const { campos } = mudanca;
    frases.push(campos.length ? `Campos: ${campos.map(nome).join(", ")}` : "Nenhum campo mudou");
  }
  frases.push(`Linha: ${codigo(linha)}`);
  if (mudanca.acao === "UPDATE" && mudanca.linha_nova) {
    frases.push(`Passou a ser: ${codigo(mudanca.linha_nova)}`);
  }
  return frases;
}

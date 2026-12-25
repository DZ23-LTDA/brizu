/**
 * Propostas da Sofia no WhatsApp (R64, migração 20261124003350).
 *
 * O modelo de IA não marca, não remarca e não cancela: as ferramentas dele só
 * juntam PROPOSTAS, conferidas aqui. O resumo que o cliente lê é escrito pelo
 * servidor, e o pedido gravado só é executado depois do "sim"
 * (sofia-proposta-executar.server.ts).
 */
import { textoDoPreco, type ValorDoServico } from "@/lib/agenda/valor-do-servico";
import { avisoDoFuso } from "@/lib/loja/fuso-da-loja";
import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";
import { formatDateLocal, formatTimeLocal } from "@/lib/comum/datetime";
import { logger } from "@/lib/infra/logger";
import { diaNaLoja } from "@/lib/shop-clock";
import {
  MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
  MENSAGEM_TENTE_DE_NOVO,
  encaminharParaEquipe,
  fichaPeloWhatsApp,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { horaDoModelo } from "./hora-do-modelo";

type SupabaseAdmin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;

/** Só identificadores: nome, telefone e texto do cliente não entram na tabela. */
export type ItemDaProposta =
  | {
      acao: "agendar";
      servico: string;
      profissional: string;
      /** o cliente não escolheu o profissional: outro livre na mesma hora serve */
      qualquer: boolean;
      inicio: string;
      preco: number;
      /** services.preco_tipo: "a partir de" que vira preço fixo também pede outro "sim" */
      preco_tipo: string;
      minutos: number;
      /** 1 = quem conversa; 2 a 4 = outra pessoa no mesmo pedido ("eu e meu filho") */
      pessoa: number;
    }
  | {
      acao: "remarcar";
      agendamento: string;
      servico: string | null;
      profissional: string | null;
      de: string;
      inicio: string;
    }
  | {
      acao: "cancelar";
      agendamento: string;
      servico: string | null;
      profissional: string | null;
      de: string;
    };

export type Livre = {
  starts_at: string;
  ends_at: string;
  professional_id: string;
  professional_name: string;
};

type ServicoDaLoja = ValorDoServico & { id: string; name: string; preco_tipo: string };

export type ContextoDaProposta = {
  sb: SupabaseAdmin;
  shopId: string;
  conversaId: string;
  telefone: string;
  fuso: string;
  servicos: ServicoDaLoja[];
  /** o serviço com o preço e a duração de quem vai atender */
  servicoCom: (servico: ServicoDaLoja, profissional: string) => ServicoDaLoja;
  profissionais: Array<{ id: string; name: string }>;
  /** horários livres de verdade; `sem` = o agendamento que está sendo remarcado */
  livres: (
    dia: string,
    servico: string | null,
    profissional: string | null,
    sem?: string,
  ) => Promise<Livre[]>;
  /** a conversa lida nesta resposta (a ficha achada fica nela) */
  conversa: { client_id: string | null };
};

type Recusa = { ok: false; error: string; message?: string };
type Proposto = { ok: true; item: ItemDaProposta };

const MAXIMO_DE_ITENS = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAO_ENCONTRADO: Recusa = { ok: false, error: "appointment_not_found" };

/** "sexta-feira, 26/12/2026 às 14:30 (horário de Manaus)" */
export function quandoPorExtenso(instante: string, fuso: string): string {
  const dia = new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, weekday: "long" }).format(
    new Date(instante),
  );
  return `${dia}, ${formatDateLocal(instante, fuso)} às ${formatTimeLocal(instante, fuso)}${avisoDoFuso(instante, fuso)}`;
}

/** O preço, a duração e o tipo de preço do serviço com este profissional, como vão para a proposta. */
export function valorDaProposta(
  ctx: Pick<ContextoDaProposta, "servicoCom">,
  servico: ServicoDaLoja,
  profissional: string,
) {
  const s = ctx.servicoCom(servico, profissional);
  return { preco: Number(s.price), preco_tipo: s.preco_tipo, minutos: s.duration_minutes };
}

/** "R$ 80,00", "a partir de R$ 80,00" ou "valor a combinar" */
export const precoNaFrase = (item: { preco: number; preco_tipo: string }) =>
  item.preco_tipo === "a_combinar" ? "valor a combinar" : textoDoPreco(item.preco, item.preco_tipo);

/** "Corte com Carlos" */
export function oQueE(
  ctx: Pick<ContextoDaProposta, "servicos" | "profissionais">,
  item: { servico: string | null; profissional: string | null },
): string {
  const servico = ctx.servicos.find((s) => s.id === item.servico)?.name ?? "Atendimento";
  const profissional = ctx.profissionais.find((p) => p.id === item.profissional)?.name;
  return profissional ? `${servico} com ${profissional}` : servico;
}

function linhaDoResumo(ctx: ContextoDaProposta, item: ItemDaProposta): string {
  const oQue = oQueE(ctx, item);
  if (item.acao === "cancelar")
    return `*Cancelar:* ${oQue}, ${quandoPorExtenso(item.de, ctx.fuso)}`;
  if (item.acao === "remarcar")
    return `*Remarcar:* ${oQue}, de ${quandoPorExtenso(item.de, ctx.fuso)} para ${quandoPorExtenso(item.inicio, ctx.fuso)}`;
  const paraQuem = item.pessoa > 1 ? " (para a outra pessoa)" : "";
  return `*Marcar:* ${oQue}${paraQuem}, ${quandoPorExtenso(item.inicio, ctx.fuso)}, ${precoNaFrase(item)}`;
}

async function fraseDoSinal(ctx: ContextoDaProposta, itens: ItemDaProposta[]): Promise<string> {
  if (!itens.some((i) => i.acao === "agendar")) return "";
  try {
    const { lerSeHaSinal } = await import("@/lib/loja/politica-publica.server");
    if (!(await lerSeHaSinal(ctx.shopId))) return "";
  } catch (e) {
    // sem saber, avisa: melhor o cliente perguntar do que descobrir depois do "sim"
    logger.warn("[sofia] sinal não lido para o resumo da proposta", e);
  }
  return "Este estabelecimento pode pedir um sinal para garantir o horário.\n\n";
}

/** O resumo que o cliente confirma: escrito pelo servidor, nunca pelo modelo. */
export async function textoDaProposta(
  ctx: ContextoDaProposta,
  itens: ItemDaProposta[],
  abertura = "Confira antes de eu confirmar:",
): Promise<string> {
  const linhas = itens.map((i) => linhaDoResumo(ctx, i)).join("\n");
  return `${abertura}\n\n${linhas}\n\n${await fraseDoSinal(ctx, itens)}Está certo? Responda *sim* para confirmar. Se quiser mudar algo, é só me dizer.`;
}

/** Grava a proposta (a anterior da conversa cai). null = não gravou; "com_a_equipe" = a Sofia saiu da conversa. */
export async function gravarProposta(
  ctx: ContextoDaProposta,
  itens: ItemDaProposta[],
): Promise<{ id: string } | "com_a_equipe" | null> {
  if (!ctx.conversa.client_id) return null;
  const { data, error } = await ctx.sb.rpc("brizu_sofia_proposta_emitir", {
    _shop_id: ctx.shopId,
    _conversation_id: ctx.conversaId,
    _client_id: ctx.conversa.client_id,
    _itens: itens,
  });
  if (error) {
    logger.error("[sofia] proposta não gravada", { codigo: error.code });
    return null;
  }
  return data ? { id: data } : "com_a_equipe";
}

/** A proposta SAIU nestas mensagens: só a partir daqui o "sim" vale. */
export async function marcarPropostaEnviada(
  sb: SupabaseAdmin,
  propostaId: string,
  externos: Array<string | null | undefined>,
): Promise<void> {
  const { data, error } = await sb.rpc("brizu_sofia_proposta_enviada", {
    _proposta_id: propostaId,
    _externos: externos.filter((e): e is string => Boolean(e)),
  });
  // sem a marca o "sim" não executa: a Sofia propõe de novo
  if (error || data !== true) {
    logger.warn("[sofia] proposta enviada sem marca", { codigo: error?.code ?? null });
  }
}

/** A ficha de quem conversa; com `nome`, cria a que falta (só número do Brasil). */
async function acharFicha(
  ctx: ContextoDaProposta,
  nome?: string,
): Promise<{ ok: true; id: string | null } | Recusa> {
  if (ctx.conversa.client_id) return { ok: true, id: ctx.conversa.client_id };
  // F23: pela regra única; número ambíguo com ficha estrangeira não vira ficha
  const achada = await fichaPeloWhatsApp(ctx.shopId, ctx.telefone);
  if (achada.erro) return { ok: false, error: "client_create_failed", message: achada.erro };
  if (achada.ambiguo) {
    // só promete a equipe se a conversa ficou marcada no Atendimento
    return (await encaminharParaEquipe(ctx.shopId, ctx.conversaId))
      ? { ok: false, error: "encaminhado_para_equipe", message: MENSAGEM_ENCAMINHADO_PARA_EQUIPE }
      : { ok: false, error: "encaminhamento_falhou", message: MENSAGEM_TENTE_DE_NOVO };
  }
  let id = achada.ficha?.id ?? null;
  if (!id && nome !== undefined) {
    if (!achada.podeCriar || !achada.nacional)
      return { ok: false, error: "client_create_failed", message: "telefone_invalido" };
    const { data, error } = await ctx.sb
      .from("clients")
      .insert({ shop_id: ctx.shopId, name: nome, phone: achada.nacional })
      .select("id")
      .maybeSingle();
    id = data?.id ?? null;
    // outra mensagem criou a mesma ficha agora (único pela forma canônica)
    if (error?.code === "23505")
      id = (await fichaPeloWhatsApp(ctx.shopId, ctx.telefone)).ficha?.id ?? null;
    if (!id)
      return {
        ok: false,
        error: "client_create_failed",
        message: error?.message ?? "insert_failed",
      };
  }
  if (id) {
    const { data, error } = await ctx.sb
      .from("whatsapp_conversations")
      .update({ client_id: id })
      .eq("id", ctx.conversaId)
      .eq("shop_id", ctx.shopId)
      .select("id")
      .maybeSingle();
    // sem a conversa ligada à ficha não há proposta: a próxima mensagem tenta de novo
    if (error || !data) {
      logger.error("[sofia] conversa não ligada à ficha", {
        codigo: error ? error.code || "sem_codigo" : "sem_linha",
      });
      return { ok: false, error: "client_create_failed", message: "conversa_sem_ficha" };
    }
    ctx.conversa.client_id = id;
  }
  return { ok: true, id };
}

export type Horario = {
  id: string;
  starts_at: string;
  status: string;
  service_id: string | null;
  professional_id: string | null;
};

/**
 * O agendamento, só se for da ficha de quem conversa: o id vem do modelo, e o
 * resumo de um horário alheio contaria a agenda de outra pessoa.
 */
export async function lerHorarioDaFicha(
  ctx: ContextoDaProposta,
  agendamento: string,
): Promise<Horario | null> {
  if (!ctx.conversa.client_id || !UUID.test(agendamento)) return null;
  const { data, error } = await ctx.sb
    .from("appointments")
    .select("id, starts_at, status, service_id, professional_id")
    .eq("id", agendamento)
    .eq("shop_id", ctx.shopId)
    .eq("client_id", ctx.conversa.client_id)
    .maybeSingle();
  if (error) throw new Error("sofia_proposta_horario_nao_lido");
  // alheio, inexistente e "de quem usava o número antes" respondem igual (3278)
  if (data && (await horariosAConferir([data.id])).has(data.id)) return null;
  return data;
}

export const estaAberto = (h: Horario) => h.status === "pending" || h.status === "confirmed";

/** Mesmo instante, qualquer que seja o jeito de escrever a data. */
export const mesmoInstante = (a: string, b: string) =>
  new Date(a).getTime() === new Date(b).getTime();

/** O que as ferramentas do modelo juntam numa resposta. */
export function juntarPropostas(ctx: ContextoDaProposta) {
  let itens: ItemDaProposta[] = [];
  /** quem já entrou em cada serviço e horário, só na memória desta resposta */
  let pessoas: Array<{ servico: string; inicio: string; quem: string }> = [];

  const cheia = (): Recusa => ({
    ok: false,
    error: "limite_de_pedidos",
    message: `São no máximo ${MAXIMO_DE_ITENS} pedidos por vez. Peça ao cliente para mandar o resto depois de confirmar estes.`,
  });
  const ocupado = (inicio: string): Recusa => ({
    ok: false,
    error: "slot_taken",
    message: `O horário de ${quandoPorExtenso(inicio, ctx.fuso)} não está disponível.`,
  });
  const colide = (livre: Livre) =>
    itens.some(
      (i) =>
        i.acao === "agendar" &&
        i.profissional === livre.professional_id &&
        new Date(i.inicio).getTime() < new Date(livre.ends_at).getTime() &&
        new Date(i.inicio).getTime() + i.minutos * 60_000 > new Date(livre.starts_at).getTime(),
    );
  /** um pedido por agendamento: o último pedido do modelo vale */
  const guardarDoAgendamento = (
    item: Extract<ItemDaProposta, { acao: "remarcar" | "cancelar" }>,
  ): Proposto | Recusa => {
    const outros = itens.filter((i) => i.acao === "agendar" || i.agendamento !== item.agendamento);
    if (outros.length >= MAXIMO_DE_ITENS) return cheia();
    itens = [...outros, item];
    return { ok: true, item };
  };
  const horarioAberto = async (agendamento: string): Promise<Horario | Recusa> => {
    const ficha = await acharFicha(ctx);
    if (!ficha.ok) return ficha;
    const horario = await lerHorarioDaFicha(ctx, agendamento);
    return horario && estaAberto(horario) ? horario : NAO_ENCONTRADO;
  };

  return {
    itens: () => itens,
    /** outra tentativa (outro provedor) começa do zero */
    recomecar: () => {
      itens = [];
      pessoas = [];
    },

    async agendar(p: {
      servico: string;
      profissional: string | null;
      inicio: string;
      nome: string;
      outraPessoa: string | null;
    }): Promise<Proposto | Recusa> {
      const servico = ctx.servicos.find((s) => s.id === p.servico);
      if (!servico) return { ok: false, error: "service_not_found" };
      if (p.profissional && !ctx.profissionais.some((x) => x.id === p.profissional))
        return { ok: false, error: "professional_not_found" };
      const hora = horaDoModelo(p.inicio, ctx.fuso);
      if (!hora.ok) return hora;
      const inicio = hora.instante.toISOString();

      // o modelo repetiu a ferramenta para a mesma pessoa: já está na proposta
      const quem = (p.outraPessoa ?? "").trim().replace(/\s+/g, " ").toLowerCase();
      const doPedido = pessoas.filter((x) => x.servico === servico.id && x.inicio === inicio);
      const posicao = doPedido.findIndex((x) => x.quem === quem);
      const repetido = itens.filter(
        (i) => i.acao === "agendar" && i.servico === servico.id && i.inicio === inicio,
      )[posicao];
      if (repetido) return { ok: true, item: repetido };
      if (itens.length >= MAXIMO_DE_ITENS) return cheia();

      const livre = (
        await ctx.livres(diaNaLoja(hora.instante, ctx.fuso), servico.id, p.profissional)
      ).find(
        (l) =>
          mesmoInstante(l.starts_at, inicio) &&
          (!p.profissional || l.professional_id === p.profissional) &&
          !colide(l),
      );
      if (!livre) return ocupado(inicio);
      const ficha = await acharFicha(ctx, p.nome);
      if (!ficha.ok) return ficha;

      const item: ItemDaProposta = {
        acao: "agendar",
        servico: servico.id,
        profissional: livre.professional_id,
        qualquer: !p.profissional,
        inicio,
        ...valorDaProposta(ctx, servico, livre.professional_id),
        pessoa: quem ? doPedido.filter((x) => x.quem).length + 2 : 1,
      };
      itens = [...itens, item];
      pessoas = [...pessoas, { servico: servico.id, inicio, quem }];
      return { ok: true, item };
    },

    async remarcar(agendamento: string, novoInicio: string): Promise<Proposto | Recusa> {
      const hora = horaDoModelo(novoInicio, ctx.fuso);
      if (!hora.ok) return hora;
      const inicio = hora.instante.toISOString();
      const horario = await horarioAberto(agendamento);
      if ("ok" in horario) return horario;
      const livre = (
        await ctx.livres(
          diaNaLoja(hora.instante, ctx.fuso),
          horario.service_id,
          horario.professional_id,
          horario.id,
        )
      ).some((l) => mesmoInstante(l.starts_at, inicio));
      if (!livre) return ocupado(inicio);
      return guardarDoAgendamento({
        acao: "remarcar",
        agendamento: horario.id,
        servico: horario.service_id,
        profissional: horario.professional_id,
        de: horario.starts_at,
        inicio,
      });
    },

    async cancelar(agendamento: string): Promise<Proposto | Recusa> {
      const horario = await horarioAberto(agendamento);
      if ("ok" in horario) return horario;
      return guardarDoAgendamento({
        acao: "cancelar",
        agendamento: horario.id,
        servico: horario.service_id,
        profissional: horario.professional_id,
        de: horario.starts_at,
      });
    },
  };
}

/** O que o modelo recebe da ferramenta: nada foi feito ainda. */
export function respostaAoModelo(ctx: ContextoDaProposta, r: Proposto | Recusa) {
  if (!r.ok) return r;
  return {
    ok: true,
    proposta: true,
    resumo: linhaDoResumo(ctx, r.item),
    aviso:
      "AINDA NÃO FOI FEITO. O sistema manda este resumo ao cliente e executa sozinho depois do sim dele. Não diga que marcou, remarcou ou cancelou.",
  };
}

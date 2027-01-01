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
import { fichaAConferirDesde } from "@/lib/atendimento/ficha-a-conferir.server";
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
  /** horários livres de verdade (null = a agenda não foi lida); `sem` = o agendamento sendo remarcado */
  livres: (
    dia: string,
    servico: string | null,
    profissional: string | null,
    sem?: string,
  ) => Promise<Livre[] | null>;
  /** a conversa lida nesta resposta (a ficha achada fica nela) */
  conversa: { client_id: string | null };
};

type Recusa = { ok: false; error: string; message?: string };
type Proposto = { ok: true; item: ItemDaProposta };

const MAXIMO_DE_ITENS = 4;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAO_ENCONTRADO: Recusa = { ok: false, error: "appointment_not_found" };

/** Não ler a agenda não é "sem horário": o modelo não pode dizer que está ocupado. */
export const AGENDA_NAO_LIDA: Recusa = {
  ok: false,
  error: "agenda_nao_lida",
  message:
    "Não foi possível consultar a agenda agora. Não diga que o horário está ocupado nem que não há horário: peça para tentar de novo daqui a pouco.",
};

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

/**
 * O nome da ficha como sai no resumo: só o primeiro nome, só com letras (nada de
 * formatação do WhatsApp nem de texto colado no nome), até 20 letras. Vazio, sem
 * letra ou só número (o telefone como nome) não sai.
 */
export function nomeParaOResumo(nome: string | null | undefined): string | null {
  const primeiro = (nome ?? "").match(/\p{L}+(?:['’-]\p{L}+)*/u)?.[0];
  if (!primeiro) return null;
  return primeiro.length > 20 ? `${primeiro.slice(0, 19)}…` : primeiro;
}

/**
 * O nome da ficha que recebe a reserva (a da conversa), para o "para você". Ficha a
 * conferir (3279: o número pode ter mudado de dono) não dá nome: a pessoa nova veria o
 * da antiga. Na falha de qualquer leitura, também sai sem nome.
 */
async function nomeDaFichaDaConversa(ctx: ContextoDaProposta): Promise<string | null> {
  if (!ctx.conversa.client_id) return null;
  // a regra é a do banco; sem resposta, ela já devolve "a conferir"
  if (await fichaAConferirDesde(ctx.conversa.client_id)) return null;
  const { data, error } = await ctx.sb
    .from("clients")
    .select("name")
    .eq("id", ctx.conversa.client_id)
    .eq("shop_id", ctx.shopId)
    .maybeSingle();
  // sem o nome, o resumo diz só "para você"
  if (error) logger.warn("[sofia] nome da ficha não lido para o resumo", { codigo: error.code });
  return nomeParaOResumo((data as { name?: string | null } | null)?.name);
}

/**
 * De quem é cada horário a remarcar ou cancelar (R61): o primeiro nome de quem vai
 * ser atendido, ou null quando o horário é de quem conversa. Só horários da ficha da
 * conversa. Horário sem resposta (falha na leitura, nome sem letra) fica fora do
 * mapa: o resumo não diz de quem é, em vez de dizer "o seu" por engano.
 */
async function atendidosDosHorarios(
  ctx: ContextoDaProposta,
  itens: ItemDaProposta[],
): Promise<Map<string, string | null>> {
  const ids = itens.flatMap((i) => (i.acao === "agendar" ? [] : [i.agendamento]));
  const mapa = new Map<string, string | null>();
  if (ids.length === 0 || !ctx.conversa.client_id) return mapa;
  const { data, error } = await ctx.sb
    .from("appointments")
    .select("id, atendido_nome")
    .in("id", ids)
    .eq("shop_id", ctx.shopId)
    .eq("client_id", ctx.conversa.client_id);
  if (error) {
    logger.warn("[sofia] para quem é o horário não lido para o resumo", { codigo: error.code });
    return mapa;
  }
  for (const h of (data ?? []) as Array<{ id: string; atendido_nome: string | null }>) {
    if (!h.atendido_nome?.trim()) mapa.set(h.id, null);
    else {
      const nome = nomeParaOResumo(h.atendido_nome);
      if (nome) mapa.set(h.id, nome);
    }
  }
  return mapa;
}

/** "o seu horário", "o horário de Pedro", ou nada quando não se sabe de quem é. */
function deQuemE(deQuem: Map<string, string | null> | null, agendamento: string): string {
  if (!deQuem?.has(agendamento)) return "";
  const nome = deQuem.get(agendamento);
  return nome ? ` o horário de ${nome}` : " o seu horário";
}

function linhaDoResumo(
  ctx: ContextoDaProposta,
  item: ItemDaProposta,
  nome: string | null,
  deQuem: Map<string, string | null> | null = null,
): string {
  const oQue = oQueE(ctx, item);
  if (item.acao === "cancelar")
    return `*Cancelar${deQuemE(deQuem, item.agendamento)}:* ${oQue}, ${quandoPorExtenso(item.de, ctx.fuso)}`;
  if (item.acao === "remarcar")
    return `*Remarcar${deQuemE(deQuem, item.agendamento)}:* ${oQue}, de ${quandoPorExtenso(item.de, ctx.fuso)} para ${quandoPorExtenso(item.inicio, ctx.fuso)}`;
  if (item.pessoa > 1)
    return `*Marcar:* ${oQue} (para a outra pessoa), ${quandoPorExtenso(item.inicio, ctx.fuso)}, ${precoNaFrase(item)}`;
  // R61: o servidor diz para quem é; a pessoa vê "para você" e corrige se não for
  const paraVoce = nome ? `para você (${nome})` : "para você";
  return `*Marcar ${paraVoce}:* ${oQue}, ${quandoPorExtenso(item.inicio, ctx.fuso)}, ${precoNaFrase(item)}`;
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

/**
 * O resumo que o cliente confirma: escrito pelo servidor, nunca pelo modelo. As notas
 * são o que as ferramentas mandaram dizer nesta resposta (a página para outra pessoa,
 * uma pergunta): o resumo toma o lugar do texto do modelo, então elas vão junto.
 */
export async function textoDaProposta(
  ctx: ContextoDaProposta,
  itens: ItemDaProposta[],
  abertura = "Confira antes de eu confirmar:",
  notas: readonly string[] = [],
): Promise<string> {
  const [nome, deQuem] = await Promise.all([
    itens.some((i) => i.acao === "agendar") ? nomeDaFichaDaConversa(ctx) : null,
    atendidosDosHorarios(ctx, itens),
  ]);
  const linhas = itens.map((i) => linhaDoResumo(ctx, i, nome, deQuem)).join("\n");
  const extras = [...new Set(notas)].map((n) => `${n}\n\n`).join("");
  return `${abertura}\n\n${linhas}\n\n${extras}${await fraseDoSinal(ctx, itens)}Está certo? Responda *sim* para confirmar. Se quiser mudar algo, é só me dizer.`;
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

      const livres = await ctx.livres(
        diaNaLoja(hora.instante, ctx.fuso),
        servico.id,
        p.profissional,
      );
      if (!livres) return AGENDA_NAO_LIDA;
      const livre = livres.find(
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
      const livres = await ctx.livres(
        diaNaLoja(hora.instante, ctx.fuso),
        horario.service_id,
        horario.professional_id,
        horario.id,
      );
      if (!livres) return AGENDA_NAO_LIDA;
      if (!livres.some((l) => mesmoInstante(l.starts_at, inicio))) return ocupado(inicio);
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
    // o nome da ficha só vai no texto do cliente, não ao modelo
    resumo: linhaDoResumo(ctx, r.item, null),
    aviso:
      "AINDA NÃO FOI FEITO. O sistema manda este resumo ao cliente e executa sozinho depois do sim dele. Não diga que marcou, remarcou ou cancelou.",
  };
}

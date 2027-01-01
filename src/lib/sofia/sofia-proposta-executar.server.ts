/**
 * O "sim" do cliente no WhatsApp (R64): troca a proposta gravada pela ação, uma
 * vez só, sem o modelo de IA.
 *
 * Antes de agir tudo é conferido de novo (horário livre, serviço, preço, duração,
 * profissional, agendamento ainda aberto, no mesmo horário e deste telefone). Se
 * algo mudou, nada é feito e a Sofia propõe de novo.
 */
import { recusaDoIntervalo } from "@/lib/agenda/intervalo-entre-sessoes";
import {
  MENSAGEM_ENCAMINHADO_PARA_EQUIPE,
  MENSAGEM_LOJA_SEM_AGENDAMENTO,
} from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { NUMERO_BLOQUEADO } from "@/lib/atendimento/mensagens-whatsapp";
import { liberaHorario } from "@/lib/estados-agendamento";
import { logger } from "@/lib/infra/logger";
import { diaNaLoja } from "@/lib/shop-clock";
import { oQueConfirma } from "./sofia-confirmacao";
import { agirPelaProposta } from "./sofia-agenda-do-cliente.server";
import {
  CODIGO_SHOP_READ_ONLY,
  respostaLojaSemAgendamento,
} from "./sofia-loja-somente-leitura.server";
import {
  estaAberto,
  lerHorarioDaFicha,
  mesmoInstante,
  oQueE,
  precoNaFrase,
  quandoPorExtenso,
  valorDaProposta,
  type ContextoDaProposta,
  type ItemDaProposta,
} from "./sofia-proposta.server";
import { reservarPelaProposta, reservarPelaSofia } from "./sofia-reserva.server";

export type ContextoDaExecucao = ContextoDaProposta & {
  /** whatsapp_messages.id da mensagem que está sendo respondida */
  mensagemId: string;
  execucao: string;
  /** as mensagens lidas da conversa, com o áudio já transcrito */
  mensagens: Array<{ id: string; direction: string; body: string | null }>;
  /** o prazo e a vez, conferidos logo antes de cada ação */
  podeAgir: () => Promise<boolean>;
  acaoFeita: () => Promise<void>;
};

export type Desfecho =
  /** não é o "sim" de uma proposta: a conversa segue com o modelo */
  | { tipo: "segue" }
  | { tipo: "indisponivel" }
  | { tipo: "fora_do_prazo" }
  | { tipo: "superada" }
  | { tipo: "responder"; texto: string; itens: number }
  | { tipo: "propor"; itens: ItemDaProposta[]; abertura: string };

type Agendar = Extract<ItemDaProposta, { acao: "agendar" }>;
type Conferencia =
  | { estado: "igual" }
  | { estado: "feito" }
  | { estado: "mudou"; item: ItemDaProposta }
  | { estado: "indisponivel"; motivo: string };
type Feito = { ok: boolean; texto: string } | "fora_do_prazo" | "superada";

const VENCEU =
  "Passou um tempo desde que eu te mostrei, então conferi tudo de novo e ainda não fiz nada:";
const MUDOU = "Mudou algo desde que eu te mostrei, então ainda não fiz nada. Confira de novo:";

const fimDoItem = (item: Agendar) =>
  new Date(new Date(item.inicio).getTime() + item.minutos * 60_000).toISOString();

function pedidoDaReserva(ctx: ContextoDaExecucao, item: Agendar) {
  const outra = item.pessoa > 1;
  return {
    mensagemId: ctx.mensagemId,
    execucao: ctx.execucao,
    shopId: ctx.shopId,
    professionalId: item.profissional,
    serviceId: item.servico,
    clientId: ctx.conversa.client_id,
    startsAt: item.inicio,
    endsAt: fimDoItem(item),
    price: item.preco,
    notes: `Agendado via Sofia (WhatsApp)${outra ? " · para outra pessoa" : ""}`,
  };
}

const SEM_AGENDA = "não consegui consultar a agenda agora. Me chame de novo daqui a pouco.";

/** "Nesse dia ainda tenho 15:00 com Ana…", ou o convite para outro dia. */
async function outrosHorarios(
  ctx: ContextoDaExecucao,
  servico: string | null,
  inicio: string,
  sem?: string,
): Promise<string> {
  const pedido = new Date(inicio).getTime();
  const vistos = new Set<string>();
  const perto = (
    (await ctx.livres(diaNaLoja(new Date(inicio), ctx.fuso), servico, null, sem)) ?? []
  )
    .sort(
      (a, b) =>
        Math.abs(new Date(a.starts_at).getTime() - pedido) -
        Math.abs(new Date(b.starts_at).getTime() - pedido),
    )
    .filter((l) => !vistos.has(l.starts_at) && Boolean(vistos.add(l.starts_at)))
    .slice(0, 3)
    .map((l) => `${quandoPorExtenso(l.starts_at, ctx.fuso)} com ${l.professional_name}`);
  return perto.length
    ? `Ainda tenho: ${perto.join("; ")}. Qual você prefere?`
    : "Me diga outro dia ou horário que eu procuro para você.";
}

async function conferir(ctx: ContextoDaExecucao, item: ItemDaProposta): Promise<Conferencia> {
  if (item.acao === "agendar") {
    const servico = ctx.servicos.find((s) => s.id === item.servico);
    const oQue = oQueE(ctx, item);
    if (!servico)
      return {
        estado: "indisponivel",
        motivo: "esse serviço não está mais disponível. Quer escolher outro?",
      };
    const lidos = await ctx.livres(
      diaNaLoja(new Date(item.inicio), ctx.fuso),
      item.servico,
      item.qualquer ? null : item.profissional,
    );
    const livres = (lidos ?? []).filter((l) => mesmoInstante(l.starts_at, item.inicio));
    const mesmo = livres.some((l) => l.professional_id === item.profissional);
    if (!mesmo) {
      // na nova tentativa da fila, quem ocupa o horário é a reserva que ESTE "sim" já fez
      const marcador = await reservarPelaSofia(ctx.sb, {
        ...pedidoDaReserva(ctx, item),
        soConsultar: true,
      });
      if (marcador.situacao === "ja_processada") return { estado: "feito" };
      if (!lidos) return { estado: "indisponivel", motivo: SEM_AGENDA };
      if (!livres[0])
        return {
          estado: "indisponivel",
          motivo: `${oQue}, ${quandoPorExtenso(item.inicio, ctx.fuso)}, não está mais disponível. ${await outrosHorarios(ctx, item.servico, item.inicio)}`,
        };
    }
    const profissional = mesmo ? item.profissional : livres[0]!.professional_id;
    const atual: Agendar = {
      ...item,
      profissional,
      ...valorDaProposta(ctx, servico, profissional),
    };
    return mesmo &&
      atual.preco === item.preco &&
      atual.preco_tipo === item.preco_tipo &&
      atual.minutos === item.minutos
      ? { estado: "igual" }
      : { estado: "mudou", item: atual };
  }

  const horario = await lerHorarioDaFicha(ctx, item.agendamento);
  if (item.acao === "cancelar") {
    if (horario && liberaHorario(horario.status)) return { estado: "feito" };
    if (!horario || !estaAberto(horario)) return naoAberto(ctx, item);
    return mesmoInstante(horario.starts_at, item.de) &&
      horario.service_id === item.servico &&
      horario.professional_id === item.profissional
      ? { estado: "igual" }
      : {
          estado: "mudou",
          item: {
            ...item,
            de: horario.starts_at,
            servico: horario.service_id,
            profissional: horario.professional_id,
          },
        };
  }

  if (!horario || !estaAberto(horario)) return naoAberto(ctx, item);
  if (mesmoInstante(horario.starts_at, item.inicio)) return { estado: "feito" };
  const livres = await ctx.livres(
    diaNaLoja(new Date(item.inicio), ctx.fuso),
    horario.service_id,
    horario.professional_id,
    horario.id,
  );
  if (!livres) return { estado: "indisponivel", motivo: SEM_AGENDA };
  if (!livres.some((l) => mesmoInstante(l.starts_at, item.inicio)))
    return {
      estado: "indisponivel",
      motivo: `${quandoPorExtenso(item.inicio, ctx.fuso)} não está mais disponível, e o seu horário atual continua valendo. ${await outrosHorarios(ctx, horario.service_id, item.inicio, horario.id)}`,
    };
  return mesmoInstante(horario.starts_at, item.de) &&
    horario.service_id === item.servico &&
    horario.professional_id === item.profissional
    ? { estado: "igual" }
    : {
        estado: "mudou",
        item: {
          ...item,
          de: horario.starts_at,
          servico: horario.service_id,
          profissional: horario.professional_id,
        },
      };
}

function naoAberto(
  ctx: ContextoDaExecucao,
  item: Exclude<ItemDaProposta, { acao: "agendar" }>,
): Conferencia {
  return {
    estado: "indisponivel",
    motivo: `o agendamento de ${quandoPorExtenso(item.de, ctx.fuso)} não está mais em aberto.`,
  };
}

/** Registro da ação e agenda do Google: nunca impedem a resposta ao cliente. */
async function anotar(
  ctx: ContextoDaExecucao,
  tipo: "appointment_create" | "appointment_update" | "appointment_cancel",
  titulo: string,
  agendamento: string,
  entrada: Record<string, string | number | null>,
  resumo: string,
): Promise<void> {
  try {
    const google = await import("../google/google-calendar.server");
    if (tipo === "appointment_cancel")
      await google.deleteEventForAppointment(agendamento, ctx.shopId);
    else await google.upsertEventForAppointment(agendamento, ctx.shopId);
  } catch (e) {
    await ctx.sb
      .from("integration_logs")
      .insert({
        shop_id: ctx.shopId,
        provider: "google_calendar",
        event: tipo === "appointment_cancel" ? "delete_after_cancel" : "upsert_after_confirm",
        status: "error",
        error: (e as Error).message,
        payload: { appointment_id: agendamento },
      })
      .then(
        () => {},
        () => {},
      );
  }
  try {
    await ctx.sb.rpc("sofia_log_appointment_action", {
      _shop_id: ctx.shopId,
      _kind: tipo,
      _title: titulo,
      _appointment_id: agendamento,
      _customer_id: ctx.conversa.client_id ?? undefined,
      _input: entrada,
      _output: { summary: resumo },
      _status: "succeeded",
    });
  } catch (e) {
    logger.error("[sofia] ação confirmada sem registro", { tipo, motivo: (e as Error).message });
  }
}

function avisoDoPacote(erro: string | null): string {
  if (!erro) return "";
  if (/depleted|sem_sessoes|sessions/i.test(erro))
    return ". Pacote não aplicado: está sem sessões disponíveis";
  if (/not_active|inactive/i.test(erro)) return ". Pacote não aplicado: ele não está ativo";
  if (/not_found/i.test(erro))
    return ". Pacote não aplicado: não encontrei um válido para este serviço";
  return ". Não consegui aplicar o pacote agora";
}

async function marcar(
  ctx: ContextoDaExecucao,
  item: Agendar,
  posicao: number,
  jaFeito: boolean,
): Promise<Feito> {
  const oQue = `${oQueE(ctx, item)}, ${quandoPorExtenso(item.inicio, ctx.fuso)}`;
  const pedido = pedidoDaReserva(ctx, item);
  // já feito por esta mensagem (nova tentativa da fila): só lê a reserva, nunca marca
  const reserva = jaFeito
    ? await reservarPelaSofia(ctx.sb, { ...pedido, soConsultar: true })
    : await reservarPelaProposta(ctx.sb, { ...pedido, conversaId: ctx.conversaId, posicao });
  if (reserva.situacao === "nova" || (reserva.situacao === "ja_processada" && reserva.viva)) {
    await ctx.acaoFeita();
    const { consumido, sessoesRestantes, erro } = reserva.pacote;
    const preco = consumido
      ? `incluso no pacote${sessoesRestantes === null ? "" : ` (${sessoesRestantes} sessões restantes)`}`
      : precoNaFrase(item);
    const texto = `marcado: ${oQue}, ${preco}${avisoDoPacote(erro)}`;
    if (reserva.situacao === "nova") {
      if (!item.qualquer && item.pessoa === 1 && ctx.conversa.client_id) {
        const { data, error } = await ctx.sb
          .from("clients")
          .update({ preferred_professional_id: item.profissional })
          .eq("id", ctx.conversa.client_id)
          .eq("shop_id", ctx.shopId)
          .select("id")
          .maybeSingle();
        // o horário já está marcado: a falha fica só no registro
        if (error || !data)
          logger.warn("[sofia] profissional preferido não gravado", {
            codigo: error ? error.code || "sem_codigo" : "sem_linha",
          });
      }
      const servico = ctx.servicos.find((s) => s.id === item.servico)?.name ?? "Atendimento";
      await anotar(
        ctx,
        "appointment_create",
        `Agendamento via Sofia: ${servico}${consumido ? " (pacote)" : ""}`,
        reserva.appointmentId,
        { service_id: item.servico, professional_id: item.profissional, starts_at: item.inicio },
        texto,
      );
    }
    return { ok: true, texto };
  }
  if (reserva.situacao === "falhou") {
    const motivo = reserva.outcome.rawError;
    // o banco já passou a conversa para a equipe (3436)
    if (motivo === "limite_do_numero")
      return { ok: false, texto: MENSAGEM_ENCAMINHADO_PARA_EQUIPE };
    if (motivo === "numero_bloqueado") return { ok: false, texto: NUMERO_BLOQUEADO };
    if (motivo === "mensagem_superada" || motivo === "com_a_equipe" || motivo === "mudou")
      return recusaDaAgenda({ ok: false, error: motivo }, `marcar ${oQue}`);
    if (motivo === CODIGO_SHOP_READ_ONLY) {
      await respostaLojaSemAgendamento(ctx.shopId, ctx.conversaId);
      return { ok: false, texto: MENSAGEM_LOJA_SEM_AGENDAMENTO };
    }
    const intervalo = recusaDoIntervalo(motivo ?? "");
    if (intervalo) return { ok: false, texto: `Não marquei ${oQue}. ${intervalo}` };
    if (reserva.outcome.error === "slot_taken")
      return {
        ok: false,
        texto: `Não marquei ${oQue}: o horário acabou de ser ocupado. ${await outrosHorarios(ctx, item.servico, item.inicio)}`,
      };
  }
  logger.warn("[sofia] reserva confirmada não saiu", { situacao: reserva.situacao });
  return {
    ok: false,
    texto: `Não consegui marcar ${oQue}. Me diga outro horário que eu tento de novo.`,
  };
}

/** Por que a agenda recusou, com a frase certa para o cliente. */
function recusaDaAgenda(
  resposta: { ok: false; error: string; message?: string },
  oQue: string,
): Feito {
  if (resposta.error === "mensagem_superada") return "superada";
  if (resposta.error === "mudou")
    return {
      ok: false,
      texto: `Não consegui ${oQue}: mudou algo desde que eu te mostrei. Quer que eu confira de novo?`,
    };
  if (resposta.error === "com_a_equipe")
    return {
      ok: false,
      texto: `Não consegui ${oQue}: a equipe assumiu a conversa e continua com você por aqui.`,
    };
  const intervalo = recusaDoIntervalo(resposta.error);
  if (intervalo) return { ok: false, texto: `Não consegui ${oQue}. ${intervalo}` };
  // a frase que manda para a equipe vem entre aspas, para o modelo repetir
  const frase = /"(.+)"$/.exec(resposta.message ?? "")?.[1];
  return {
    ok: false,
    texto: frase ?? `Não consegui ${oQue}. O seu horário continua como estava.`,
  };
}

async function executar(
  ctx: ContextoDaExecucao,
  item: ItemDaProposta,
  posicao: number,
  jaFeito: boolean,
): Promise<Feito> {
  if (!(await ctx.podeAgir())) return "fora_do_prazo";
  if (item.acao === "agendar") return marcar(ctx, item, posicao, jaFeito);
  const conversa = { shopId: ctx.shopId, conversaId: ctx.conversaId };
  const oQue = oQueE(ctx, item);

  if (item.acao === "remarcar") {
    const agora = quandoPorExtenso(item.inicio, ctx.fuso);
    if (jaFeito) {
      // esta mesma mensagem já remarcou (nova tentativa), ou foi por outro caminho
      await ctx.acaoFeita();
      return { ok: true, texto: `${oQue} já está em ${agora}` };
    }
    const texto = `remarcado: ${oQue}, agora ${agora}`;
    const resposta = await agirPelaProposta(conversa, ctx.mensagemId, posicao);
    if (!resposta.ok) return recusaDaAgenda(resposta, `remarcar ${oQue}`);
    await ctx.acaoFeita();
    await anotar(
      ctx,
      "appointment_update",
      `Reagendamento via Sofia: ${oQue}`,
      item.agendamento,
      { appointment_id: item.agendamento, new_starts_at: item.inicio },
      texto,
    );
    return { ok: true, texto };
  }
  const texto = `cancelado: ${oQue}, ${quandoPorExtenso(item.de, ctx.fuso)}`;
  if (jaFeito) {
    await ctx.acaoFeita();
    return { ok: true, texto };
  }
  const resposta = await agirPelaProposta(conversa, ctx.mensagemId, posicao);
  if (!resposta.ok) return recusaDaAgenda(resposta, `cancelar ${oQue}`);
  await ctx.acaoFeita();
  if (!("jaEstavaCancelado" in resposta && resposta.jaEstavaCancelado))
    await anotar(
      ctx,
      "appointment_cancel",
      "Cancelamento via Sofia",
      item.agendamento,
      { appointment_id: item.agendamento, reason: null },
      texto,
    );
  return { ok: true, texto };
}

function textoDoDesfecho(feitos: Array<{ ok: boolean; texto: string }>): string {
  const certos = feitos.filter((f) => f.ok).map((f) => f.texto);
  // a mesma frase da equipe para dois itens sai uma vez
  const errados = [...new Set(feitos.filter((f) => !f.ok).map((f) => f.texto))];
  const prontos = certos.length === 1 ? `Pronto, ${certos[0]}.` : `Pronto:\n${certos.join("\n")}`;
  return [...(certos.length ? [prontos] : []), ...errados].join("\n\n");
}

/** Lê o "sim", troca a proposta gravada e executa. */
export async function atenderConfirmacao(ctx: ContextoDaExecucao): Promise<Desfecho> {
  const lidas = ctx.mensagens
    .filter((m) => m.direction === "inbound")
    .map((m) => ({ id: m.id, ...oQueConfirma(m.body) }));
  const esta = lidas.find((m) => m.id === ctx.mensagemId);
  if (!esta?.marcar && !esta?.cancelar) return { tipo: "segue" };
  // o prazo antes de gastar a confirmação: fora dele o "sim" não executa nada
  if (!(await ctx.podeAgir())) return { tipo: "fora_do_prazo" };

  const { data, error } = await ctx.sb.rpc("brizu_sofia_proposta_consumir", {
    _shop_id: ctx.shopId,
    _conversation_id: ctx.conversaId,
    _mensagem_id: ctx.mensagemId,
    _marcam: lidas.filter((m) => m.marcar).map((m) => m.id),
    _cancelam: lidas.filter((m) => m.cancelar).map((m) => m.id),
  });
  if (error) {
    logger.error("[sofia] confirmação não conferida", { codigo: error.code ?? null });
    return { tipo: "indisponivel" };
  }
  const resposta = data?.[0];
  const situacao = resposta?.situacao;
  if (situacao !== "liberada" && situacao !== "repetida" && situacao !== "vencida")
    return { tipo: "segue" };
  const itens = resposta!.itens as unknown as ItemDaProposta[];

  const conferidos: Array<{ item: ItemDaProposta; c: Conferencia }> = [];
  for (const item of itens) conferidos.push({ item, c: await conferir(ctx, item) });

  // vencida ou mudada: nada é feito. A nova tentativa da fila ("repetida") pode já
  // ter feito uma parte, e termina o que ainda está igual
  const mexeu = conferidos.some(({ c }) => c.estado === "mudou" || c.estado === "indisponivel");
  if (situacao === "vencida" || (situacao === "liberada" && mexeu)) {
    const motivos = conferidos.flatMap(({ c }) => (c.estado === "indisponivel" ? [c.motivo] : []));
    if (motivos.length)
      return {
        tipo: "responder",
        texto: `Ainda não fiz nada: ${motivos.join("\n\n")}`,
        itens: 0,
      };
    const restantes = conferidos.flatMap(({ item, c }) =>
      c.estado === "feito" ? [] : [c.estado === "mudou" ? c.item : item],
    );
    if (restantes.length)
      return { tipo: "propor", itens: restantes, abertura: mexeu ? MUDOU : VENCEU };
    // tudo já estava como o cliente pediu: executar só confirma, sem repetir
  }

  const feitos: Array<{ ok: boolean; texto: string }> = [];
  for (const [posicao, { item, c }] of conferidos.entries()) {
    if (c.estado === "indisponivel") {
      feitos.push({ ok: false, texto: `Uma parte não deu certo: ${c.motivo}` });
      continue;
    }
    if (c.estado === "mudou") {
      feitos.push({
        ok: false,
        texto: `Não segui com ${oQueE(ctx, item)}: mudou algo desde que eu te mostrei. Quer que eu confira de novo?`,
      });
      continue;
    }
    const feito = await executar(ctx, item, posicao, c.estado === "feito");
    if (feito === "superada" || feito === "fora_do_prazo") {
      // o que já foi feito precisa chegar ao cliente
      if (!feitos.some((f) => f.ok)) return { tipo: feito };
      feitos.push({
        ok: false,
        texto:
          feito === "superada"
            ? `Não segui com ${oQueE(ctx, item)}, porque você mandou outra mensagem.`
            : `Não deu tempo de seguir com ${oQueE(ctx, item)}. Quer que eu tente de novo?`,
      });
      continue;
    }
    feitos.push(feito);
  }
  return { tipo: "responder", texto: textoDoDesfecho(feitos), itens: itens.length };
}

/**
 * Cascata dos lembretes de 24 h e 2 h (R62, F4 da 3275): um canal por lembrete, na ordem WhatsApp → aviso no
 * aparelho → e-mail, respeitando a escolha de quem recebe (brizu_aviso_do_atendimento: a conta que agendou, ou
 * a ficha).
 *   - "padrao": o WhatsApp vai; o aviso e o e-mail só quando o canal anterior NÃO PUDER entregar (sem
 *     telefone, sem conexão, sem inscrição, recusa definitiva);
 *   - "sempre": vai também por este canal; "nunca": não vai por este canal, nem como reserva.
 * Entrega INCERTA (o provedor pode ter recebido) NÃO cai para outro canal: melhor faltar que duplicar. Antes de
 * cada envio relê a escolha e confere que o horário segue marcado para o mesmo instante (cancelado ou remarcado
 * entre a fila e o envio não sai com dado antigo). Cada canal tem a sua reserva durável, e o lembrete é marcado
 * como enviado quando qualquer canal entrega. Uma trava por atendimento deixa uma execução de cada vez; se o
 * aviso no aparelho ou o e-mail já foram reservados numa execução anterior, nenhum OUTRO canal "padrao" sai depois.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  canaisJaReservados,
  entregarPorCanal,
  marcarLembreteEnviado,
  travarLembrete,
} from "@/lib/appointment-delivery.server";
import type { ResultadoDaEntrega } from "@/lib/appointment-delivery.server";
import { enviarEmailDeLembrete } from "@/lib/avisos/email-de-lembrete.server";
import { curto, quandoDoHorario, umaLinha } from "@/lib/avisos/email-de-lembrete";
import { EM_ABERTO } from "@/lib/estados-agendamento";
import { sendPushToUser } from "@/lib/infra/push.server";
import { logger } from "@/lib/infra/logger";
import { NadaSaiuError } from "@/lib/realtime/delivery-uncertain.server";

export type ModoDoCanal = "padrao" | "sempre" | "nunca";

export type Aviso = {
  usuarioId: string | null;
  emailDestino: string | null;
  nome: string | null;
  modos: { whatsapp: ModoDoCanal; push: ModoDoCanal; email: ModoDoCanal };
};

const MODOS: readonly string[] = ["padrao", "sempre", "nunca"];
const ehModo = (v: unknown): v is ModoDoCanal => typeof v === "string" && MODOS.includes(v);
const textoOuNulo = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * Quem recebe o aviso deste atendimento e o que escolheu; null quando não há ninguém (ficha anonimizada ou
 * atendimento inexistente). Falha de leitura LANÇA: sem saber a escolha, nada sai.
 */
export async function lerAviso(appointmentId: string): Promise<Aviso | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aviso_do_atendimento", {
    _appointment_id: appointmentId,
  });
  if (error) throw new Error("reminder_preference_read_failed");
  if (data === null) return null;
  const j = data as Record<string, unknown>;
  const modos = (j.modos ?? {}) as Record<string, unknown>;
  if (!ehModo(modos.whatsapp) || !ehModo(modos.push) || !ehModo(modos.email))
    throw new Error("reminder_preference_shape");
  return {
    usuarioId: textoOuNulo(j.usuario_id),
    emailDestino: textoOuNulo(j.email_destino),
    nome: textoOuNulo(j.nome),
    modos: { whatsapp: modos.whatsapp, push: modos.push, email: modos.email },
  };
}

/** O horário segue marcado, na mesma loja, para o mesmo instante? */
async function horarioAindaVale(appointmentId: string, shopId: string, inicio: string) {
  const { data, error } = await supabaseAdmin
    .from("appointments")
    .select("status, starts_at")
    .eq("id", appointmentId)
    .eq("shop_id", shopId)
    .maybeSingle();
  if (error) throw new Error("reminder_appointment_read_failed");
  const a = data as { status?: string; starts_at?: string } | null;
  return (
    !!a &&
    (EM_ABERTO as readonly string[]).includes(a.status ?? "") &&
    new Date(a.starts_at ?? 0).getTime() === new Date(inicio).getTime()
  );
}

export type DadosDoEstabelecimento = {
  estabelecimento: string;
  servico: string;
  profissional: string | null;
  fuso: string;
  endereco: string | null;
  telefone: string | null;
  /** R61: o primeiro nome de quem vai ser atendido, quando não é o dono da ficha (atendidoNoAviso) */
  atendido?: string | null;
};

export type EntradaDoLembrete = {
  appointmentId: string;
  shopId: string;
  kind: "reminder_24h" | "reminder_2h";
  inicio: string;
  agora: Date;
  /**
   * envio por WhatsApp (com a sua própria reserva); null quando não há telefone. Chama `podeEnviar` depois de
   * montar o texto e logo antes de enviar: a escolha e o horário podem ter mudado
   */
  whatsapp: ((podeEnviar: () => Promise<boolean>) => Promise<ResultadoDaEntrega>) | null;
  dados: DadosDoEstabelecimento;
};

/** "entregue ou incerto": o canal anterior já pode ter levado o aviso; não cai para o próximo. */
const jaPodeTerChegado = (r: ResultadoDaEntrega | null) =>
  r !== null && r !== "skipped" && r !== "nao_saiu";

export const vaiPorEste = (modo: ModoDoCanal, anteriorChegou: boolean) =>
  modo !== "nunca" && (modo === "sempre" || !anteriorChegou);

async function enviarPush(e: EntradaDoLembrete, usuarioId: string): Promise<ResultadoDaEntrega> {
  return entregarPorCanal({
    shopId: e.shopId,
    appointmentId: e.appointmentId,
    kind: e.kind,
    canal: "push",
    enviar: async () => {
      const q = quandoDoHorario(e.inicio, e.agora, e.dados.fuso);
      const dia = e.kind === "reminder_2h" ? "Hoje" : q.amanha ? "Amanhã" : `Dia ${q.dia}`;
      try {
        // sem o serviço: o aviso aparece na tela bloqueada
        const r = await sendPushToUser(usuarioId, {
          title: e.dados.atendido
            ? `Lembrete do horário de ${curto(umaLinha(e.dados.atendido), 20)}`
            : "Lembrete do seu horário",
          body: `${dia} às ${q.hora}${q.aviso} em ${curto(umaLinha(e.dados.estabelecimento), 60)}`,
          url: "/app",
          tag: `lembrete-${e.appointmentId}`,
        });
        return r.configured && r.sent > 0 ? "entregue" : "nada_saiu";
      } catch (erro) {
        const desfecho = erro instanceof NadaSaiuError ? "falhou" : "incerto";
        logger.warn("[lembrete] erro no aviso no aparelho", {
          desfecho,
          erro: erro instanceof Error ? erro.message : "erro",
        });
        return desfecho;
      }
    },
  });
}

async function enviarEmail(e: EntradaDoLembrete, aviso: Aviso): Promise<ResultadoDaEntrega> {
  return entregarPorCanal({
    shopId: e.shopId,
    appointmentId: e.appointmentId,
    kind: e.kind,
    canal: "email",
    enviar: async () => {
      const link = await supabaseAdmin.rpc("brizu_link_de_saida_do_atendimento", {
        _appointment_id: e.appointmentId,
      });
      // sem link de saída o e-mail não sai (todo lembrete tem de ter como parar)
      if (link.error) return "falhou";
      if (!link.data) return "nada_saiu";
      const r = await enviarEmailDeLembrete({
        tipo: e.kind,
        ...e.dados,
        inicio: e.inicio,
        agora: e.agora,
        nome: aviso.nome,
        para: aviso.emailDestino!,
        token: link.data,
        temConta: !!aviso.usuarioId,
        appointmentId: e.appointmentId,
      });
      if (r.ok) return "entregue";
      // sem configuração ou com a chave recusada a falha é nossa; outra recusa 4xx é daquele destinatário
      if (r.semEnvio || r.status === 401 || r.status === 403) return "falhou";
      const recusado = r.status !== undefined && r.status >= 400 && r.status < 500;
      return recusado ? "nada_saiu" : "incerto";
    },
  });
}

export async function entregarLembrete(e: EntradaDoLembrete): Promise<ResultadoDaEntrega> {
  const soltar = await travarLembrete(e.shopId, e.appointmentId, e.kind);
  // outra execução cuida deste agora; a próxima rodada confere
  if (!soltar) return "skipped";
  try {
    return await naVez(e);
  } finally {
    // falha ao soltar não muda o que aconteceu com o lembrete: a trava vence sozinha
    await soltar().catch(() => logger.warn("[lembrete] trava não solta; vence sozinha"));
  }
}

async function naVez(e: EntradaDoLembrete): Promise<ResultadoDaEntrega> {
  let aviso = await lerAviso(e.appointmentId);
  if (!aviso || !(await horarioAindaVale(e.appointmentId, e.shopId, e.inicio))) return "skipped";

  // relê antes de cada envio: a pessoa pode ter saído, ou o horário mudado, no meio
  const reler = async () => {
    aviso = await lerAviso(e.appointmentId);
    return !!aviso && (await horarioAindaVale(e.appointmentId, e.shopId, e.inicio));
  };

  const ja = await canaisJaReservados(e.shopId, e.appointmentId, e.kind);
  let whatsapp: ResultadoDaEntrega | null = null;
  if (e.whatsapp && vaiPorEste(aviso.modos.whatsapp, ja.push || ja.email)) {
    whatsapp = await e.whatsapp(async () => (await reler()) && aviso!.modos.whatsapp !== "nunca");
  }

  let push: ResultadoDaEntrega | null = null;
  if (await reler()) {
    if (aviso!.usuarioId && vaiPorEste(aviso!.modos.push, jaPodeTerChegado(whatsapp) || ja.email))
      push = await enviarPush(e, aviso!.usuarioId);
  }

  let email: ResultadoDaEntrega | null = null;
  if (await reler()) {
    const anteriorChegou = jaPodeTerChegado(whatsapp) || jaPodeTerChegado(push) || ja.push;
    if (aviso!.emailDestino && vaiPorEste(aviso!.modos.email, anteriorChegou))
      email = await enviarEmail(e, aviso!);
  }

  const resultados = [whatsapp, push, email];
  const entregou = resultados.some((r) => r === "sent" || r === "replayed");
  if (entregou) await marcarLembreteEnviado(e.shopId, e.appointmentId, e.kind);
  if (resultados.includes("sent")) return "sent";
  if (resultados.includes("recovery_required")) return "recovery_required";
  if (entregou) return "replayed";
  return resultados.includes("nao_saiu") ? "nao_saiu" : "skipped";
}

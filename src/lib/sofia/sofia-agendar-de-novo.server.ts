/**
 * "Corte com o Mateo de novo?" (F27-4, fatia B): para quem já foi atendido e
 * quer marcar, a Sofia oferece o mesmo serviço e profissional com até três
 * horários perto do costume.
 *
 * O costume é calculado aqui. Ao modelo (e ao provedor de IA) vão só os nomes
 * do serviço e do profissional e os horários novos: nada do histórico.
 */
import { fichaAConferirDesde } from "@/lib/atendimento/ficha-a-conferir.server";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { fichaPeloWhatsApp } from "@/lib/atendimento/ficha-pelo-whatsapp.server";
import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";
import { logger } from "@/lib/infra/logger";
import { diaDaSemana, diaNaLoja, hojeNaLoja, horarioNaLoja, somarDias } from "@/lib/shop-clock";

const OFERTAS = 3;
/** Atendimentos que contam para o costume. */
const HISTORICO = 5;
/** Janela procurada e quantos dias dela são de fato consultados. */
const DIAS_A_FRENTE = 14;
const CONSULTAS = 6;

type Item = { id: string; name: string };

type SugestaoDeNovo =
  | {
      ok: true;
      servico: Item;
      profissional: Item;
      horarios: Array<{ starts_at: string; label: string }>;
    }
  | { ok: false; error: "sem_historico" | "nao_oferecer" | "sem_horarios" | "falha" };

type Atendimento = {
  starts_at: string;
  service_id: string;
  professional_id: string;
  atendido_nome?: string | null;
};

const rotulo = (instante: string, fuso: string) =>
  new Date(instante).toLocaleString("pt-BR", {
    timeZone: fuso,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });

/** Minuto do dia no relógio da loja. */
const minutos = (instante: string, fuso: string): number => {
  const [hora, minuto] = horarioNaLoja(instante, fuso).split(":").map(Number);
  return hora! * 60 + minuto!;
};

/** Nome de cadastro é dado, não instrução: uma linha, curto. */
const nome = (texto: string) => texto.replace(/\s+/g, " ").trim().slice(0, 80);

/** Dia da semana e hora de costume; no empate do dia, vale o mais recente. */
function costume(historico: readonly Atendimento[], fuso: string): { dia: number; minuto: number } {
  const dias = historico.map((a) => diaDaSemana(diaNaLoja(a.starts_at, fuso)));
  const vezes = (d: number) => dias.filter((x) => x === d).length;
  const dia = dias.reduce((melhor, d) => (vezes(d) > vezes(melhor) ? d : melhor), dias[0]!);
  const horas = historico.map((a) => minutos(a.starts_at, fuso)).sort((a, b) => a - b);
  return { dia, minuto: horas[Math.floor(horas.length / 2)]! };
}

/** Primeiro os dias da semana de costume, depois os demais, do mais próximo. */
function diasAProcurar(hoje: string, diaPreferido: number): string[] {
  const todos = Array.from({ length: DIAS_A_FRENTE }, (_, i) => somarDias(hoje, i));
  return [
    ...todos.filter((d) => diaDaSemana(d) === diaPreferido),
    ...todos.filter((d) => diaDaSemana(d) !== diaPreferido),
  ].slice(0, CONSULTAS);
}

export async function sugerirDeNovo(entrada: {
  shopId: string;
  /** shops.timezone: o costume e os horários oferecidos são os do relógio da loja */
  fuso: string;
  telefone: string;
  /** serviços e profissionais ATIVOS da loja */
  servicos: readonly Item[];
  profissionais: readonly Item[];
  /** a mesma consulta de horários da list_availability */
  livres: (
    dia: string,
    servicoId: string,
    profissionalId: string,
  ) => Promise<ReadonlyArray<{ starts_at: string; professional_id: string }> | null>;
  agora?: Date;
}): Promise<SugestaoDeNovo> {
  const agora = entrada.agora ?? new Date();
  // telefone sem ficha ou ambíguo: segue a conversa normal, sem encaminhar
  const { ficha } = await fichaPeloWhatsApp(entrada.shopId, entrada.telefone);
  if (!ficha) return { ok: false, error: "sem_historico" };
  // número parado (3279): o "de sempre" pode ser de outra pessoa
  if (await fichaAConferirDesde(ficha.id)) return { ok: false, error: "sem_historico" };

  const { data, error } = await supabaseAdmin
    .from("appointments")
    .select("id, starts_at, service_id, professional_id, atendido_nome")
    .eq("shop_id", entrada.shopId)
    .eq("client_id", ficha.id)
    // só o que a loja deu como feito: reserva vencida sem baixa não é atendimento
    .eq("status", "completed")
    // e que já acabou: dá para concluir um horário futuro por engano
    .lt("ends_at", agora.toISOString())
    .order("starts_at", { ascending: false })
    .limit(HISTORICO);
  if (error) {
    logger.warn("[sofia] agendar de novo: histórico não lido", { shopId: entrada.shopId });
    return { ok: false, error: "falha" };
  }
  // o que é de quem usava o número antes não vira sugestão (3336)
  const lidos = (data ?? []) as (Atendimento & { id: string })[];
  const ocultos = await horariosAConferir(lidos.map((a) => a.id));
  // R61: o horário marcado para outra pessoa (o filho) não é o "de sempre" de quem escreve
  const historico = lidos.filter((a) => !ocultos.has(a.id) && !a.atendido_nome?.trim());
  const ultimo = historico[0];
  if (!ultimo) return { ok: false, error: "sem_historico" };

  // serviço ou profissional que saiu: não se oferece "de novo" o que não existe
  const servico = entrada.servicos.find((s) => s.id === ultimo.service_id);
  const profissional = entrada.profissionais.find((p) => p.id === ultimo.professional_id);
  if (!servico || !profissional) return { ok: false, error: "nao_oferecer" };

  const { dia, minuto } = costume(historico, entrada.fuso);
  const horarios: Array<{ starts_at: string; label: string }> = [];
  for (const quando of diasAProcurar(hojeNaLoja(agora, entrada.fuso), dia)) {
    const lidos = await entrada.livres(quando, servico.id, profissional.id);
    if (!lidos) return { ok: false, error: "falha" };
    const doDia = lidos.filter(
      (s) => s.professional_id === profissional.id && new Date(s.starts_at) > agora,
    );
    const distancia = (s: { starts_at: string }) =>
      Math.abs(minutos(s.starts_at, entrada.fuso) - minuto);
    const perto = [...doDia].sort((a, b) => distancia(a) - distancia(b))[0];
    if (!perto) continue;
    horarios.push({ starts_at: perto.starts_at, label: rotulo(perto.starts_at, entrada.fuso) });
    if (horarios.length === OFERTAS) break;
  }
  if (!horarios.length) return { ok: false, error: "sem_horarios" };
  return {
    ok: true,
    servico: { id: servico.id, name: nome(servico.name) },
    profissional: { id: profissional.id, name: nome(profissional.name) },
    // escolhidos pelo costume, apresentados na ordem do calendário
    horarios: horarios.sort((a, b) => a.starts_at.localeCompare(b.starts_at)),
  };
}

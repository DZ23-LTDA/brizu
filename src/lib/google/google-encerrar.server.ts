/**
 * Limpeza da agenda de quem saiu da equipe (R64-G, migração 20261124003390).
 *
 * O banco já cortou a conexão: nada novo sai para o Google desta pessoa. Aqui saem os dados que já estavam lá. Só entram
 * eventos criados pelo Brizu: os que o banco conhece pelo id e os que têm a marca da ficha. Os compromissos pessoais nem
 * são lidos. O que já passou fica na
 * agenda como "Atendimento", sem nome, telefone nem observações, porque é o registro do trabalho dela; o que ainda ia
 * acontecer é apagado, e perde o texto ANTES, porque o Google mostra o evento apagado na lixeira. Depois saem os contatos de
 * clientes que o Brizu criou, se era a conta da dona (migração 20261124003391). Só no fim a chave é revogada: revogar antes
 * deixaria os dados lá para sempre.
 *
 * Nada aqui vai para o log além de contagens e códigos.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { apagarContatoNoGoogle } from "@/lib/google/apagar-contato.server";
import { MARCA_DO_PROFISSIONAL, pararCanal } from "@/lib/google/google-calendar.server";
import { logger } from "@/lib/infra/logger";
import { decryptSecret } from "@/lib/infra/secrets.server";
import { getGoogleEnv, revogarNoGoogle } from "@/lib/quest/google-calendar-api.server";

const API_BASE = "https://www.googleapis.com/calendar/v3";
const POR_PAGINA = 50;
/** Quanto uma conexão pode ocupar da rodada; o que sobrar continua na próxima. */
const PRAZO_POR_CONEXAO_MS = 60_000;

type Encerramento = {
  id: string;
  reserva: string;
  professional_id: string;
  calendar_id: string;
  refresh_token_enc: string | null;
  access_token_enc: string | null;
  access_expira_em: string | null;
  canal_id: string | null;
  canal_recurso: string | null;
  criado_em: string;
  /** os eventos já foram limpos, ou são dela de novo: faltam só os contatos */
  so_contatos: boolean;
};
type EventoDoGoogle = { id: string; start?: { dateTime?: string; date?: string } };

/** Vale tentar de novo. O texto vai para a fila: só código, nunca dado. */
class Repetir extends Error {}
/** A pessoa já retirou o acesso (ou a chave não abre mais): daqui não dá para limpar. */
class SemAcesso extends Error {}

async function chaveDeAcesso(e: Encerramento): Promise<{ acesso: string; revogavel: string }> {
  const longa = await decryptSecret(e.refresh_token_enc);
  const curta = await decryptSecret(e.access_token_enc);
  // chave guardada que não abre é configuração do servidor, não falta de acesso
  if ((e.refresh_token_enc && !longa) || (e.access_token_enc && !curta))
    throw new Repetir("chave_ilegivel");
  const vence = e.access_expira_em ? Date.parse(e.access_expira_em) : 0;
  if (curta && vence - Date.now() > PRAZO_POR_CONEXAO_MS * 2)
    return { acesso: curta, revogavel: longa ?? curta };
  if (!longa) {
    if (curta && vence > Date.now()) return { acesso: curta, revogavel: curta };
    throw new SemAcesso("vencida");
  }

  const { clientId, clientSecret } = getGoogleEnv();
  if (!clientId || !clientSecret) throw new Repetir("sem_configuracao");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: longa,
      grant_type: "refresh_token",
    }).toString(),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Repetir("renovar_rede");
  });
  const corpo = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    error?: unknown;
  } | null;
  if (res.ok && typeof corpo?.access_token === "string")
    return { acesso: corpo.access_token, revogavel: longa };
  if (corpo?.error === "invalid_grant") throw new SemAcesso("invalid_grant");
  throw new Repetir(`renovar_${res.status}`);
}

async function chamar(url: string, acesso: string, metodo: string, corpo?: unknown) {
  const res = await fetch(url, {
    method: metodo,
    headers: {
      Authorization: `Bearer ${acesso}`,
      ...(corpo ? { "Content-Type": "application/json" } : {}),
    },
    ...(corpo ? { body: JSON.stringify(corpo) } : {}),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Repetir("agenda_rede");
  });
  // 404 e 410: o evento (ou a agenda escolhida) não existe mais, então não mostra nada
  if (!res.ok && res.status !== 404 && res.status !== 410)
    throw new Repetir(`agenda_${res.status}`);
  return res;
}

/** Tira os dados de cliente de todos os eventos da ficha. Devolve quantos mudou. */
async function limparEventos(e: Encerramento, acesso: string): Promise<number> {
  const eventos = `${API_BASE}/calendars/${encodeURIComponent(e.calendar_id)}/events`;
  const saiuEm = Date.parse(e.criado_em);
  const prazo = Date.now() + PRAZO_POR_CONEXAO_MS;
  let limpos = 0;

  // a pessoa pode ter mudado o evento para o dia inteiro: aí o Google manda só a data, sem fuso. Conta até o fim do dia,
  // para o dia seguinte à saída não parecer passado em agenda de fuso atrás do UTC
  const eDepoisDaSaida = (start: EventoDoGoogle["start"]) =>
    (start?.dateTime ? Date.parse(start.dateTime) : Date.parse(start?.date ?? "") + 86_400_000) >
    saiuEm;

  async function limpar(evento: EventoDoGoogle) {
    if (Date.now() > prazo) throw new Repetir("continua");
    const url = `${eventos}/${encodeURIComponent(evento.id)}`;
    // os dados saem antes de apagar, porque o apagado ainda fica na lixeira do Google. Trocar a marca tira o evento da
    // busca abaixo; o que vai ser apagado fica com ela, para a próxima rodada achá-lo se o apagar falhar
    const res = await chamar(`${url}?fields=id,start`, acesso, "PATCH", {
      summary: "Atendimento",
      description: "",
      ...(eDepoisDaSaida(evento.start)
        ? {}
        : { extendedProperties: { private: { [MARCA_DO_PROFISSIONAL]: "encerrado" } } }),
    });
    if (!res.ok) return;
    const { start } = (await res.json().catch(() => {
      throw new Repetir("agenda_resposta");
    })) as EventoDoGoogle;
    if (eDepoisDaSaida(start)) await chamar(url, acesso, "DELETE");
    limpos++;
  }

  // 1. os que o banco conhece: alcança os criados antes de existir a marca da ficha
  let feitos: string[] = [];
  for (;;) {
    const { data, error } = await supabaseAdmin.rpc("brizu_eventos_do_encerramento_google", {
      _id: e.id,
      _reserva: e.reserva,
      _feitos: feitos,
    });
    if (error || !data) throw new Repetir("eventos_do_banco");
    if (data.length === 0) break;
    for (const id of data) await limpar({ id });
    feitos = data;
  }

  // 2. os que têm a marca: alcança os que o banco não ligou a atendimento nenhum, ou já ligou a outro evento
  const busca = new URLSearchParams({
    privateExtendedProperty: `${MARCA_DO_PROFISSIONAL}=${e.professional_id}`,
    maxResults: String(POR_PAGINA),
    fields: "nextPageToken,items(id,start)",
  });
  for (;;) {
    if (Date.now() > prazo) throw new Repetir("continua");
    const res = await chamar(`${eventos}?${busca}`, acesso, "GET");
    if (!res.ok) return limpos;
    const pagina = (await res.json().catch(() => null)) as {
      items?: EventoDoGoogle[];
      nextPageToken?: string;
    } | null;
    if (!pagina) throw new Repetir("agenda_resposta");
    const itens = pagina.items ?? [];
    const antes = limpos;
    for (const evento of itens) await limpar(evento);
    // o Google lista mas não deixa mudar: volta mais tarde, em vez de repetir a mesma página até o prazo
    if (itens.length > 0 && limpos === antes) throw new Repetir("agenda_sem_avanco");
    // página com itens: busca de novo do começo, já sem eles. Vazia com continuação (o Google faz isso): segue adiante
    if (itens.length > 0) busca.delete("pageToken");
    else if (pagina.nextPageToken) busca.set("pageToken", pagina.nextPageToken);
    else return limpos;
  }
}

async function apagarContatos(e: Encerramento, acesso: string): Promise<number> {
  const prazo = Date.now() + PRAZO_POR_CONEXAO_MS;
  let apagados = 0;
  let feitos: string[] = [];
  for (;;) {
    const { data, error } = await supabaseAdmin.rpc("brizu_contatos_do_encerramento_google", {
      _id: e.id,
      _reserva: e.reserva,
      _feitos: feitos,
    });
    if (error || !data) throw new Repetir("contatos_do_banco");
    if (data.length === 0) return apagados;
    feitos = [];
    let falha = "";
    for (const contato of data) {
      falha = Date.now() > prazo ? "continua" : await apagarContatoNoGoogle(acesso, contato);
      if (falha) break;
      feitos.push(contato);
      apagados++;
    }
    if (!falha) continue;
    // o que já saiu tem baixa antes de parar; se ela falhar, a próxima rodada acha o contato apagado e segue
    await supabaseAdmin.rpc("brizu_contatos_do_encerramento_google", {
      _id: e.id,
      _reserva: e.reserva,
      _feitos: feitos,
    });
    throw new Repetir(falha);
  }
}

async function encerrar(e: Encerramento): Promise<"encerrado" | "guardar"> {
  const { acesso, revogavel } = await chaveDeAcesso(e);
  let limpos = 0;
  if (!e.so_contatos) {
    if (e.canal_id) await pararCanal(acesso, e.canal_id, e.canal_recurso);
    limpos = await limparEventos(e, acesso);
  }
  const contatos = await apagarContatos(e, acesso);
  const { data: destino, error } = await supabaseAdmin.rpc("brizu_destino_da_chave_google", {
    _id: e.id,
    _reserva: e.reserva,
  });
  if (error || !destino) throw new Repetir("destino");
  logger.info("[google-encerrar] eventos e contatos limpos", { limpos, contatos, destino });
  if (destino === "guardar") return "guardar";
  if (destino === "revogar") {
    await revogarNoGoogle(revogavel).catch(() => {
      throw new Repetir("revogar");
    });
  }
  return "encerrado";
}

export async function encerrarConexoesDoGoogle(): Promise<{
  ligada: boolean;
  encerradas: number;
  pendentes: number;
  presas: number;
  guardadas: number;
  sem_acesso: number;
}> {
  const { data, error } = await supabaseAdmin.rpc("brizu_reservar_encerramento_google", {
    _limite: 4,
  });
  // ligada antes de existir quem apaga os contatos: o banco recusa, e o motivo tem de aparecer no log
  if (error?.message === "falta_quem_apaga_os_contatos") throw new Error(error.message);
  if (error) throw new Error("google_encerrar_fila_nao_lida");
  let encerradas = 0;
  for (const e of (data ?? []) as Encerramento[]) {
    let resultado: "encerrado" | "guardar" | "sem_acesso" | "repetir" = "repetir";
    let motivo: string | undefined;
    try {
      resultado = await encerrar(e);
    } catch (erro) {
      if (erro instanceof SemAcesso) {
        resultado = "sem_acesso";
        logger.warn("[google-encerrar] acesso já retirado; eventos antigos ficaram como estavam", {
          motivo: erro.message,
        });
      } else {
        motivo = erro instanceof Repetir ? erro.message : "falha";
        logger.warn("[google-encerrar] não encerrou", { motivo });
      }
    }
    const baixa = await supabaseAdmin.rpc("brizu_concluir_encerramento_google", {
      _id: e.id,
      _reserva: e.reserva,
      _resultado: resultado,
      ...(motivo ? { _erro: motivo } : {}),
    });
    // sem a baixa, a reserva vence em 10 min e a conexão volta para a fila: repetir é seguro
    if (baixa.error)
      logger.warn("[google-encerrar] baixa não registrada", { codigo: baixa.error.code });
    else if (resultado === "encerrado") encerradas++;
  }
  const situacao = await supabaseAdmin.rpc("brizu_situacao_encerramento_google").maybeSingle();
  if (situacao.error || !situacao.data) throw new Error("google_encerrar_situacao_nao_lida");
  return { encerradas, ...situacao.data };
}

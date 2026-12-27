/**
 * Brizu → Google Contatos (People API).
 *
 * Cada cliente da loja vira (ou atualiza) um contato no Google do DONO.
 * Chamado pelo processador da fila (canal "google_contacts"). Regras:
 *  - só com o escopo de Contatos concedido; sem ele, nada a fazer (não é erro);
 *  - um único contato por cliente (reserva no banco antes de criar);
 *  - erro temporário do Google (429/5xx/rede) → exceção, a fila tenta de novo;
 *  - token inválido ou cliente arquivado/sem dados → ignora sem repetir.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { OutboxAdiarEntregaError } from "@/lib/realtime/adiar-entrega.server";
import { paraContatoGoogle, soDigitos } from "@/lib/comum/phone";

const PEOPLE = "https://people.googleapis.com/v1";
const CAMPOS = "names,phoneNumbers,emailAddresses";

type ResultadoContato =
  | "criado"
  | "atualizado"
  | "sem_escopo"
  | "sem_token"
  | "ignorado"
  | "token_invalido";

/** Reserva sem renovar vence em 60 s (brizu_reservar_contato_google); +5 s de folga. */
const PRAZO_RESERVA_MS = 65_000;

class ErroTemporarioGoogle extends OutboxAdiarEntregaError {
  /** `atrasoMinimoMs`: a fila não tenta de novo antes disso (0 = backoff normal). */
  constructor(motivo: string, atrasoMinimoMs = 0) {
    super(`google_contacts_temporario:${motivo}`, atrasoMinimoMs);
    this.name = "ErroTemporarioGoogle";
  }
}

/** 401 do Google: acesso revogado (não adianta repetir; a conexão aparece
 * como desconectada). 403 NÃO entra aqui: pode ser API desligada, escopo ou
 * política — vira falha visível (ver proibido()). */
class ErroTokenInvalidoGoogle extends Error {
  constructor() {
    super("google_contacts_token_invalido");
    this.name = "ErroTokenInvalidoGoogle";
  }
}

/**
 * 403 do Google (People API desligada, escopo de Contatos retirado, política
 * da conta): nunca "entregue" em silêncio. Lança para a fila repetir e, se
 * persistir, ir para a lista de falhas (visível na operação).
 */
function proibido(onde: string): never {
  throw new Error(`google_contacts_proibido_403:${onde}`);
}

type Cliente = {
  id: string;
  shop_id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  archived_at: string | null;
};

/** Corpo do contato. Telefone brasileiro só com dígitos vira +55… */
export function montarContato(c: Pick<Cliente, "name" | "phone" | "email">) {
  const nome = (c.name ?? "").trim();
  // Já veio com código de país (+1, +351…): respeita como digitado (regra em @/lib/comum/phone).
  const telefone = paraContatoGoogle(c.phone);
  const email = (c.email ?? "").trim();
  return {
    names: nome ? [{ givenName: nome }] : [],
    phoneNumbers: telefone ? [{ value: telefone, type: "mobile" }] : [],
    emailAddresses: email ? [{ value: email }] : [],
  };
}

function temporario(status: number): boolean {
  return status === 429 || status >= 500;
}

async function chamar(
  url: string,
  token: string,
  init: { method: string; body?: unknown },
): Promise<Response> {
  try {
    return await fetch(url, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      // Curto de propósito: a reserva no banco só pode ser tomada por outro
      // processador depois de 60 s sem renovar; cada chamada dura no máximo
      // 8 s, então até ler + gravar (≈20 s) cabe folgado nesse prazo.
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new ErroTemporarioGoogle("rede");
  }
}

/**
 * Marcador do Brizu gravado no contato: acha o contato mesmo sem o vínculo.
 * Na People API, ExternalId.type aceita "custom" (rótulo livre, como em
 * phoneNumbers/emailAddresses.type) ou um dos tipos predefinidos.
 */
const TIPO_MARCADOR = "brizu";

async function criar(token: string, clientId: string, corpo: ReturnType<typeof montarContato>) {
  return chamar(`${PEOPLE}/people:createContact?personFields=${CAMPOS},externalIds`, token, {
    method: "POST",
    body: { ...corpo, externalIds: [{ type: TIPO_MARCADOR, value: clientId }] },
  });
}

/**
 * Uma tentativa anterior pode ter criado o contato e caído antes de salvar o
 * vínculo. Antes de criar de novo, procura nos contatos do dono o marcador
 * deste cliente. Devolve o contato achado, ou null se com certeza não existe.
 */
export async function procurarPorMarcador(
  token: string,
  clientId: string,
): Promise<{ resourceName: string; etag: string | null } | null> {
  let pagina: string | undefined;
  for (let i = 0; i < 50; i++) {
    const q = new URLSearchParams({ personFields: "externalIds", pageSize: "1000" });
    if (pagina) q.set("pageToken", pagina);
    const r = await chamar(`${PEOPLE}/people/me/connections?${q.toString()}`, token, {
      method: "GET",
    });
    if (r.status === 401) throw new ErroTokenInvalidoGoogle();
    if (r.status === 403) proibido("listar");
    if (!r.ok) throw new ErroTemporarioGoogle(`listar_${r.status}`);
    const corpo = (await r.json().catch(() => null)) as {
      connections?: {
        resourceName?: string;
        etag?: string;
        externalIds?: { type?: string; value?: string }[];
      }[];
      nextPageToken?: string;
    } | null;
    // resposta cortada não prova que o contato não existe
    if (!corpo) throw new ErroTemporarioGoogle("listar_resposta");
    for (const p of corpo.connections ?? []) {
      if (
        p.resourceName &&
        (p.externalIds ?? []).some((e) => e.type === TIPO_MARCADOR && e.value === clientId)
      ) {
        return { resourceName: p.resourceName, etag: p.etag ?? null };
      }
    }
    pagina = corpo.nextPageToken;
    if (!pagina) return null;
  }
  // Agenda enorme: sem certeza de que não existe → não arrisca duplicar.
  throw new ErroTemporarioGoogle("agenda_grande_demais");
}

type Dono = {
  clientId: string;
  professionalId: string;
  conta: string;
  reserva: string;
  /** refresh token cifrado da conexão lida: identidade desta sincronização */
  conexao: string;
};

/**
 * ENVIA dados ao Google registrando o envio (brizu_iniciar_envio_google): só
 * começa se a conexão ainda é a mesma que esta sincronização leu (mesma chave)
 * e está CONNECTED; a desconexão espera este envio terminar antes de revogar.
 * Se não pode enviar (desconectando, reconectou outra conta), lança erro
 * temporário: a fila tenta de novo e a próxima tentativa usa a conexão atual.
 */
async function enviarRegistrado<T>(d: Dono, enviar: () => Promise<T>): Promise<T> {
  const gcal = await import("@/lib/quest/google-calendar-api.server");
  let envio: string | null;
  try {
    envio = await gcal.iniciarEnvioGoogle(d.professionalId, d.conexao);
  } catch {
    throw new ErroTemporarioGoogle("iniciar_envio");
  }
  if (!envio) throw new ErroTemporarioGoogle("conexao_mudou");
  try {
    return await enviar();
  } finally {
    await gcal.terminarEnvioGoogle(envio).catch(() => undefined);
  }
}

async function conexaoAindaEhAMesma(d: Dono): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .select("professional_id")
    .eq("professional_id", d.professionalId)
    .eq("provider", "google")
    .eq("refresh_token_enc", d.conexao)
    .eq("state", "CONNECTED")
    .maybeSingle();
  if (error) throw new ErroTemporarioGoogle("leitura_conexao");
  return !!data;
}

/**
 * Grava o vínculo SÓ se a reserva ainda é desta conta e deste profissional:
 * uma resposta atrasada da conta antiga nunca sobrescreve a conta nova.
 */
async function salvarVinculo(d: Dono, resourceName: string, etag: string | null) {
  const { data: linhas, error } = await supabaseAdmin
    .from("client_google_contacts")
    .update({
      resource_name: resourceName,
      etag,
      synced_at: new Date().toISOString(),
    })
    .eq("client_id", d.clientId)
    .eq("reserva", d.reserva)
    .eq("professional_id", d.professionalId)
    .eq("conta_google", d.conta)
    .select("client_id");
  // Tem de ter gravado exatamente a linha desta reserva; senão, tenta de novo
  // (a próxima tentativa reconcilia pelo marcador, sem duplicar).
  if (error || (linhas as unknown[] | null)?.length !== 1) {
    throw new ErroTemporarioGoogle("vinculo");
  }
}

/**
 * Renova a reserva imediatamente antes de chamar o Google. false = outro
 * processador assumiu (ou o contato já foi salvo): parar sem criar nada.
 */
async function renovarReserva(d: Dono): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_renovar_reserva_contato", {
    p_client: d.clientId,
    p_reserva: d.reserva,
  });
  if (error) throw new ErroTemporarioGoogle("renovar_reserva");
  return data === true;
}

/** Contato sumiu do Google: limpa o vínculo (só desta reserva) para recriar. */
async function esquecerVinculo(d: Dono) {
  const { data: linhas, error } = await supabaseAdmin
    .from("client_google_contacts")
    .update({ resource_name: null, etag: null, reservado_em: new Date().toISOString() })
    .eq("client_id", d.clientId)
    .eq("reserva", d.reserva)
    .eq("professional_id", d.professionalId)
    .eq("conta_google", d.conta)
    .select("client_id");
  // Tem de ter gravado exatamente a linha desta reserva; senão, tenta de novo
  // (a próxima tentativa reconcilia pelo marcador, sem duplicar).
  if (error || (linhas as unknown[] | null)?.length !== 1) {
    throw new ErroTemporarioGoogle("vinculo");
  }
}

const ESPERAS_SOLTAR_MS = [200, 400];
const esperar = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** `statusGoogle`: resposta do Google que levou a soltar (só para o log). */
async function soltarReserva(d: Dono, statusGoogle?: number) {
  // Libera SÓ a reserva desta tentativa (mesma senha), sem contato salvo.
  // Erro do banco não passa calado: a fila tenta de novo (antes a reserva ficava
  // presa até vencer, sem nova tentativa até outra sincronização). Nenhuma linha
  // apagada não é erro: a reserva venceu ou foi retomada, e já está livre.
  // Tenta 3 vezes aqui mesmo (falha curta do banco). Se ainda falhar, a fila
  // só tenta de novo depois de a reserva vencer: antes disso a nova tentativa
  // acharia "ocupado" e as 5 tentativas (~15 s) acabariam na lista de falhas.
  let codigo = "sem_codigo";
  for (let tentativa = 0; tentativa < ESPERAS_SOLTAR_MS.length + 1; tentativa++) {
    if (tentativa > 0) await esperar(ESPERAS_SOLTAR_MS[tentativa - 1]);
    const { error } = await supabaseAdmin
      .from("client_google_contacts")
      .delete()
      .eq("client_id", d.clientId)
      .eq("reserva", d.reserva)
      .eq("professional_id", d.professionalId)
      .eq("conta_google", d.conta)
      .is("resource_name", null);
    if (!error) return;
    codigo = error.code || codigo;
  }
  // só o código do banco (a mensagem pode trazer valores da linha)
  logger.warn("[google-contatos] reserva nao solta; a fila espera ela vencer", {
    extra: { codigo, statusGoogle },
  });
  throw new ErroTemporarioGoogle("soltar_reserva", PRAZO_RESERVA_MS);
}

/**
 * Sincroniza um cliente. Se o Google responder 401 (acesso revogado), a
 * conexão é marcada como vencida no banco — a tela passa a mostrar
 * "reconectar" em vez de "conectado" — antes de encerrar o pedido.
 */
export async function sincronizarClienteNoGoogle(
  clientId: string,
  professionalIdDoPedido: string,
  tenantId: string,
): Promise<ResultadoContato> {
  // O profissional vem do pedido, que pode ter entrado na fila (ou sido
  // reivindicado) antes de o dono trocar de profissional: relê na hora de
  // enviar qual é o profissional VIGENTE dos Contatos da loja e usa esse.
  // Nenhum vigente: segue com o do pedido, e as conferências abaixo decidem
  // antes de qualquer chamada ao Google (sem conexão = sem_token, sem refresh
  // = marca vencida, sem escopo de Contatos = sem_escopo, não dono = ignorado).
  const professionalId = (await profissionalVigenteDosContatos(tenantId)) ?? professionalIdDoPedido;
  // Identidade da conexão usada nesta tentativa (o refresh token cifrado):
  // só ELA pode ser marcada como vencida. Reconexão nova no meio = outra
  // identidade, e um 401 atrasado da conexão antiga não a derruba.
  const ctx: Contexto = { conexao: null };
  const r = await sincronizarInterno(clientId, professionalId, tenantId, ctx);
  if (r !== "acesso_revogado") return r;
  if (!ctx.conexao) throw new ErroTemporarioGoogle("conexao_desconhecida");
  const { data: marcadas, error } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .update({
      state: "TOKEN_EXPIRED",
      error_message: "contacts_401",
      updated_at: new Date().toISOString(),
    })
    .eq("professional_id", professionalId)
    .eq("provider", "google")
    .eq("state", "CONNECTED")
    .eq("refresh_token_enc", ctx.conexao)
    .select("professional_id");
  // Sem conseguir marcar, não encerra: a fila tenta de novo.
  if (error) throw new ErroTemporarioGoogle("marcar_revogado");
  // Nada marcado = o dono reconectou no meio: tenta de novo com a conexão nova.
  if (!marcadas?.length) throw new ErroTemporarioGoogle("reconectou_no_meio");
  return "token_invalido";
}

type Contexto = { conexao: string | null };

/**
 * O profissional que recebe os Contatos da loja AGORA, com a mesma regra do
 * banco (private.brizu_profissional_contatos_google): o profissional do DONO,
 * conectado ao Google, com refresh token e o escopo de Contatos; havendo mais
 * de um, o mais antigo. null = nenhum (a sincronização segue com o do pedido e
 * as conferências abaixo decidem). Erro do banco não vira "nenhum".
 */
async function profissionalVigenteDosContatos(shopId: string): Promise<string | null> {
  const { data: loja, error: errLoja } = await supabaseAdmin
    .from("shops")
    .select("owner_id")
    .eq("id", shopId)
    .maybeSingle();
  if (errLoja) throw new ErroTemporarioGoogle("leitura_loja");
  const dono = (loja as { owner_id: string | null } | null)?.owner_id;
  if (!dono) return null;
  const { data: pros, error: errPros } = await supabaseAdmin
    .from("professionals")
    .select("id, created_at")
    .eq("shop_id", shopId)
    .eq("user_id", dono)
    .order("created_at", { ascending: true });
  if (errPros) throw new ErroTemporarioGoogle("leitura_profissional");
  const ids = ((pros as { id: string }[] | null) ?? []).map((p) => p.id);
  if (!ids.length) return null;
  const { data: toks, error: errToks } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .select("professional_id, state, scope, refresh_token_enc")
    .eq("provider", "google")
    .in("professional_id", ids);
  if (errToks) throw new ErroTemporarioGoogle("leitura_token");
  const gcal = await import("@/lib/quest/google-calendar-api.server");
  const valido = new Set(
    (
      (toks as
        | {
            professional_id: string;
            state: string | null;
            scope: string | null;
            refresh_token_enc: string | null;
          }[]
        | null) ?? []
    )
      .filter(
        (t) =>
          t.state === "CONNECTED" &&
          !!t.refresh_token_enc &&
          (t.scope ?? "").split(" ").includes(gcal.GOOGLE_CONTACTS_SCOPE),
      )
      .map((t) => t.professional_id),
  );
  return ids.find((id) => valido.has(id)) ?? null;
}

async function sincronizarInterno(
  clientId: string,
  professionalId: string,
  tenantId: string,
  ctx: Contexto,
): Promise<ResultadoContato | "acesso_revogado"> {
  const gcal = await import("@/lib/quest/google-calendar-api.server");
  // Erro de banco NUNCA vira "sem token" (seria marcado como entregue).
  const { data: tok, error: errTok } = await supabaseAdmin
    .from("professional_calendar_tokens")
    .select("state, scope, email, refresh_token_enc")
    .eq("professional_id", professionalId)
    .eq("provider", "google")
    .maybeSingle();
  if (errTok) throw new ErroTemporarioGoogle("leitura_token");
  const linha = tok as {
    state: string | null;
    scope: string | null;
    email: string | null;
    refresh_token_enc: string | null;
  } | null;
  // Desconexão em andamento: pode ser desfeita (Google não confirmou); tenta
  // de novo depois em vez de dar o cliente por entregue.
  if (linha?.state === "DISCONNECTING") throw new ErroTemporarioGoogle("desconectando");
  if (!linha || linha.state !== "CONNECTED") return "sem_token";
  ctx.conexao = linha.refresh_token_enc;
  // Conexão sem refresh token não se mantém (o acesso vence em 1 h): decisão
  // explícita — marca como vencida (a tela pede reconectar; reconectar zera a
  // importação e reenvia todos os clientes). Nunca "entregue" calado.
  if (!linha.refresh_token_enc) {
    const { error: errSemRefresh } = await supabaseAdmin
      .from("professional_calendar_tokens")
      .update({
        state: "TOKEN_EXPIRED",
        error_message: "contacts_sem_refresh_token",
        updated_at: new Date().toISOString(),
      })
      .eq("professional_id", professionalId)
      .eq("provider", "google")
      .eq("state", "CONNECTED")
      .is("refresh_token_enc", null);
    if (errSemRefresh) throw new ErroTemporarioGoogle("marcar_sem_refresh");
    return "token_invalido";
  }
  // escopo EXATO (contacts.readonly não serve: não deixa gravar)
  if (!(linha.scope ?? "").split(/\s+/).includes(gcal.GOOGLE_CONTACTS_SCOPE)) return "sem_escopo";

  const { data: cli, error } = await supabaseAdmin
    .from("clients")
    .select("id, shop_id, name, phone, email, archived_at")
    .eq("id", clientId)
    .maybeSingle();
  if (error) throw new ErroTemporarioGoogle("leitura_cliente");
  const cliente = cli as Cliente | null;
  if (!cliente || cliente.archived_at) return "ignorado";
  // O evento é da loja do cliente (nunca aceita pedido de outra loja).
  if (cliente.shop_id !== tenantId) return "ignorado";
  const corpo = montarContato(cliente);
  if (!corpo.names.length && !corpo.phoneNumbers.length && !corpo.emailAddresses.length) {
    return "ignorado";
  }

  // O profissional precisa ser da MESMA loja e ser o DONO dela: só o Google
  // do dono recebe os clientes (nunca cruza lojas, nunca vai a um funcionário).
  const { data: prof, error: errProf } = await supabaseAdmin
    .from("professionals")
    .select("shop_id, user_id")
    .eq("id", professionalId)
    .maybeSingle();
  if (errProf) throw new ErroTemporarioGoogle("leitura_profissional");
  const p = prof as { shop_id: string; user_id: string | null } | null;
  if (!p || p.shop_id !== cliente.shop_id || !p.user_id) return "ignorado";
  const { data: loja, error: errLoja } = await supabaseAdmin
    .from("shops")
    .select("owner_id")
    .eq("id", cliente.shop_id)
    .maybeSingle();
  if (errLoja) throw new ErroTemporarioGoogle("leitura_loja");
  if ((loja as { owner_id: string | null } | null)?.owner_id !== p.user_id) return "ignorado";
  const dono: Dono = {
    clientId,
    professionalId,
    conta: (linha.email ?? "").trim().toLowerCase(),
    reserva: "",
    conexao: linha.refresh_token_enc,
  };

  // Estrito: erro de banco ou Google fora do ar lança (fila tenta de novo);
  // só devolve null quando o token está mesmo inválido.
  const token = await gcal.getValidAccessToken(professionalId, {
    estrito: true,
    // token preso à conexão lida acima: nunca usa o de uma reconexão no meio
    conexao: linha.refresh_token_enc,
  });
  if (!token) return "token_invalido";

  const { data: reserva, error: errReserva } = await supabaseAdmin.rpc(
    "brizu_reservar_contato_google",
    {
      p_client: clientId,
      p_shop: cliente.shop_id,
      p_professional: professionalId,
      p_conta: dono.conta,
    },
  );
  if (errReserva) throw new ErroTemporarioGoogle("reserva");
  const [acao, senha] = String(reserva ?? "").split(":");
  if (acao === "negado") return "ignorado";
  // Outro processador renovou há menos de 60 s (ou uma reserva ficou presa):
  // tenta de novo só depois do prazo, quando ela vira "reconciliar".
  if (acao === "ocupado") throw new ErroTemporarioGoogle("ocupado", PRAZO_RESERVA_MS);
  if (!senha || !/^[0-9a-f-]{36}$/.test(senha)) throw new ErroTemporarioGoogle("reserva_invalida");
  dono.reserva = senha;

  if (acao === "atualizar") {
    const { data: v, error: errVinculo } = await supabaseAdmin
      .from("client_google_contacts")
      .select("resource_name, etag")
      .eq("client_id", clientId)
      .eq("reserva", dono.reserva)
      .maybeSingle();
    // Sem certeza do vínculo, NUNCA segue para criar (duplicaria o contato).
    if (errVinculo) throw new ErroTemporarioGoogle("leitura_vinculo");
    const vinculo = v as { resource_name: string; etag: string | null } | null;
    if (!vinculo?.resource_name) return "ignorado";
    if (vinculo?.resource_name && /^people\/[A-Za-z0-9_-]+$/.test(vinculo.resource_name)) {
      const atualizado = await atualizar(token, dono, vinculo.resource_name, vinculo.etag, corpo);
      if (atualizado === "ok") return "atualizado";
      if (atualizado === "acesso_revogado") return "acesso_revogado";
      // "sumiu": a pessoa apagou o contato no Google → cria de novo abaixo.
      await esquecerVinculo(dono);
    }
  }

  if (acao === "reconciliar") {
    // Talvez já criado por uma tentativa que caiu: reaproveita, não duplica.
    if (!(await renovarReserva(dono))) return "ignorado";
    let achado: Awaited<ReturnType<typeof procurarPorMarcador>>;
    try {
      achado = await procurarPorMarcador(token, clientId);
    } catch (e) {
      if (e instanceof ErroTokenInvalidoGoogle) return "acesso_revogado";
      throw e;
    }
    if (achado && /^people\/[A-Za-z0-9_-]+$/.test(achado.resourceName)) {
      await salvarVinculo(dono, achado.resourceName, achado.etag);
      const atualizado = await atualizar(token, dono, achado.resourceName, achado.etag, corpo);
      if (atualizado === "acesso_revogado") return "acesso_revogado";
      if (atualizado === "ok") return "atualizado";
      // "sumiu": apagado entre a busca e a atualização → limpa e cria abaixo.
      await esquecerVinculo(dono);
    }
  }

  // Logo antes do efeito externo: a reserva ainda é minha? (renova o prazo)
  if (!(await renovarReserva(dono))) return "ignorado";
  // O registro cobre criar E, se a conexão mudou no meio, desfazer: a
  // desconexão espera os dois terminarem antes de revogar.
  const criacao = await enviarRegistrado(dono, async () => {
    const r = await criar(token, clientId, corpo);
    if (!r.ok) return { r, pessoa: null, desfeito: false };
    const pessoa = (await r.json().catch(() => null)) as {
      resourceName?: string;
      etag?: string;
    } | null;
    // Se a dona desconectou/reconectou outra conta durante a criação, o
    // contato nasceu na conta antiga: apaga de lá ainda dentro do registro.
    if (pessoa?.resourceName && !(await conexaoAindaEhAMesma(dono))) {
      await desfazerCriacao(token, pessoa.resourceName);
      return { r, pessoa, desfeito: true };
    }
    return { r, pessoa, desfeito: false };
  });
  const r = criacao.r;
  if (r.status === 401) {
    // 401: a conexão vira "vencida" de qualquer jeito (a dona reconecta). Se
    // soltar a reserva falhar, repetir pela fila não adianta (a nova tentativa
    // não tem a senha e a conexão está vencida: sem conexão não há como
    // sincronizar). A reentrada acontece na RECONEXÃO (migração 20261124001300):
    // a troca de estado zera contatos_importados_em (gatilho
    // brizu_token_google_reimportar) e a importação em lote
    // (brizu_enfileirar_contatos_da_loja) põe na fila todo cliente com
    // resource_name nulo; a reserva antiga (> 60 s) vira "reconciliar" e acha
    // pelo marcador, sem duplicar (tests/sql/contatos-reserva-comportamento.sql).
    await soltarReserva(dono).catch((e: unknown) =>
      logger.warn("[google-contatos] reserva nao solta apos 401; vence em 60 s", {
        extra: { erro: e instanceof Error ? e.message : "desconhecido" },
      }),
    );
    return "acesso_revogado";
  }
  if (r.status === 403) {
    await soltarReserva(dono, r.status);
    proibido("criar");
  }
  if (!r.ok) {
    // 5xx/429 é ambíguo (o Google pode ter criado): mantém a reserva para a
    // próxima tentativa procurar pelo marcador. 4xx = não criou: libera.
    if (temporario(r.status)) throw new ErroTemporarioGoogle(`criar_${r.status}`);
    await soltarReserva(dono, r.status);
    // Recusa do Google (ex.: 400) não pode sumir em silêncio: lança para a
    // fila tentar de novo e, persistindo, ir para a lista de falhas (visível).
    throw new Error(`google_contacts_recusado_${r.status}`);
  }
  const pessoa = criacao.pessoa;
  if (!pessoa?.resourceName) throw new ErroTemporarioGoogle("resposta_sem_id");
  if (criacao.desfeito) {
    await soltarReserva(dono);
    throw new ErroTemporarioGoogle("conexao_mudou_desfeito");
  }
  await salvarVinculo(dono, pessoa.resourceName, pessoa.etag ?? null);
  return "criado";
}

/** Apaga o contato recém-criado na conta antiga (melhor esforço, registrado). */
async function desfazerCriacao(token: string, resourceName: string): Promise<void> {
  if (!/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) return;
  try {
    const r = await chamar(`${PEOPLE}/${resourceName}:deleteContact`, token, { method: "DELETE" });
    if (!r.ok && r.status !== 404) {
      logger.warn("[google-contatos] contato da conta antiga nao foi apagado", {
        extra: { status: r.status },
      });
    }
  } catch {
    logger.warn("[google-contatos] contato da conta antiga nao foi apagado", {
      extra: { status: "rede" },
    });
  }
}

type ContatoGoogle = {
  etag?: string;
  names?: {
    givenName?: string;
    familyName?: string;
    displayName?: string;
    unstructuredName?: string;
  }[];
  phoneNumbers?: { value?: string; type?: string }[];
  emailAddresses?: { value?: string; type?: string }[];
};

/**
 * Junta o que o Brizu sabe com o que JÁ está no contato do Google. A People
 * API substitui a lista inteira de cada campo enviado; mandar só o do Brizu
 * apagaria telefones e e-mails que a dona adicionou à mão no Google. Então:
 * - nome: só é escrito quando o contato do Google ainda não tem nome (a dona
 *   pode ter ajustado nome/sobrenome lá; isso nunca é sobrescrito);
 * - telefones e e-mails: os que já estavam lá ficam TODOS; o do Brizu entra
 *   na frente se ainda não estiver na lista; sem dado no Brizu, nada muda.
 * Só valor e tipo são reenviados (campos de leitura do Google ficam de fora).
 */
export function mesclarContato(atual: ContatoGoogle, brizu: ReturnType<typeof montarContato>) {
  const digitos = (v?: string) => soDigitos(v);
  const limpar = (x: { value?: string; type?: string }) =>
    x.type ? { value: x.value ?? "", type: x.type } : { value: x.value ?? "" };
  const telefones = (atual.phoneNumbers ?? []).filter((t) => t.value).map(limpar);
  for (const novo of brizu.phoneNumbers) {
    if (!telefones.some((t) => digitos(t.value) === digitos(novo.value))) telefones.unshift(novo);
  }
  const emails = (atual.emailAddresses ?? []).filter((e) => e.value).map(limpar);
  for (const novo of brizu.emailAddresses) {
    const v = novo.value.toLowerCase();
    if (!emails.some((e) => (e.value ?? "").toLowerCase() === v)) emails.unshift(novo);
  }
  const corpo: Record<string, unknown> = {};
  const campos: string[] = [];
  // qualquer campo de nome preenchido pela dona conta (nunca é sobrescrito)
  const temNome = (atual.names ?? []).some((n) =>
    [n.givenName, n.familyName, n.displayName, n.unstructuredName].some((v) => (v ?? "").trim()),
  );
  if (brizu.names.length && !temNome) {
    corpo.names = brizu.names;
    campos.push("names");
  }
  if (telefones.length) {
    corpo.phoneNumbers = telefones;
    campos.push("phoneNumbers");
  }
  if (emails.length) {
    corpo.emailAddresses = emails;
    campos.push("emailAddresses");
  }
  return { corpo, campos };
}

async function atualizar(
  token: string,
  dono: Dono,
  resourceName: string,
  _etagGuardado: string | null,
  brizu: ReturnType<typeof montarContato>,
): Promise<"ok" | "sumiu" | "acesso_revogado"> {
  for (let tentativa = 0; tentativa < 2; tentativa++) {
    // Sempre lê o contato atual: etag fresco e os dados para mesclar.
    const g = await chamar(`${PEOPLE}/${resourceName}?personFields=${CAMPOS}`, token, {
      method: "GET",
    });
    if (g.status === 404) return "sumiu";
    if (g.status === 401) return "acesso_revogado";
    if (g.status === 403) proibido("ler");
    if (!g.ok) throw new ErroTemporarioGoogle(`ler_${g.status}`);
    const atual = ((await g.json().catch(() => null)) as ContatoGoogle | null) ?? {};
    const etagAtual = atual.etag ?? null;
    if (!etagAtual) throw new ErroTemporarioGoogle("sem_etag");
    const { corpo, campos } = mesclarContato(atual, brizu);
    if (!campos.length) return "ok";
    const url = `${PEOPLE}/${resourceName}:updateContact?updatePersonFields=${campos.join(",")}&personFields=${CAMPOS}`;
    const r = await enviarRegistrado(dono, () =>
      chamar(url, token, {
        method: "PATCH",
        body: { ...corpo, etag: etagAtual, resourceName },
      }),
    );
    if (r.ok) {
      const p = (await r.json().catch(() => null)) as { etag?: string } | null;
      const { data: linhas, error } = await supabaseAdmin
        .from("client_google_contacts")
        .update({ etag: p?.etag ?? null, synced_at: new Date().toISOString() })
        .eq("client_id", dono.clientId)
        .eq("reserva", dono.reserva)
        .eq("professional_id", dono.professionalId)
        .eq("conta_google", dono.conta)
        .eq("resource_name", resourceName)
        .select("client_id");
      if (error || (linhas as unknown[] | null)?.length !== 1) {
        throw new ErroTemporarioGoogle("vinculo");
      }
      return "ok";
    }
    if (r.status === 404) return "sumiu";
    if (r.status === 401) return "acesso_revogado";
    if (r.status === 403) proibido("atualizar");
    // etag velho (contato mudou no Google entre ler e gravar): relê e tenta uma
    // vez mais. Se continuar recusando, é recusa de verdade (visível na lista de
    // falhas), não algo para repetir para sempre.
    if (r.status === 400 || r.status === 409 || r.status === 412) {
      if (tentativa === 0) continue;
      throw new Error(`google_contacts_recusado_atualizar_${r.status}`);
    }
    // Qualquer outro erro: nunca marcar como entregue sem o Google confirmar.
    throw new ErroTemporarioGoogle(`atualizar_${r.status}`);
  }
  throw new ErroTemporarioGoogle("etag");
}

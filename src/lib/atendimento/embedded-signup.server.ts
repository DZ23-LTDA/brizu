/**
 * Cadastro Incorporado da Meta (Embedded Signup) — passos de rede, SERVER-ONLY.
 *
 * Modelo de app único da plataforma: o Brizu tem UM app na Meta (com Tech
 * Provider / Solution Partner). A dona clica "Conectar", a Meta devolve ao
 * navegador um `code` de uso único e o phone_number_id / waba_id da conta dela.
 * O servidor troca o `code` pelo token de System User do negócio DELA (business
 * integration system user access token), inscreve o app do Brizu nos webhooks
 * daquela WABA e, só no caminho Cloud API puro, registra o número. A posse do
 * número (prova de que ele está na WABA com aquele token) fica em
 * `provarPosseDoNumeroMeta`, reusada pela server fn — não se repete aqui.
 *
 * Segurança:
 * - O `client_secret` do app vai no CORPO do POST (urlencoded), nunca na URL,
 *   para não cair em log de URL de proxy/APM. O token do negócio vai só no
 *   cabeçalho Authorization. Nenhum dos dois entra em log nem em mensagem de erro.
 * - Toda falha vira um código fixo (`MotivoFalhaEmbeddedSignup`) com texto fixo
 *   para a tela; o corpo cru da Meta nunca é repassado (pode conter dados).
 * - Coexistência é o padrão: `registrarNumero` fica em false, então o número do
 *   WhatsApp Business do celular segue funcionando e NÃO chamamos /register.
 *
 * NOT_VERIFIED contra a Meta real: o formato dos endpoints e os códigos de erro
 * seguem a documentação da Graph API; o handshake vivo é conferido no servidor.
 */

/** Versão da Graph usada quando META_GRAPH_VERSION não está configurada. */
export const GRAPH_VERSION_PADRAO = "v21.0";
const PRAZO_MS = 15_000;
/** phone_number_id / waba_id da Meta: só dígitos, sem espaço nem pontuação. */
const ID_DA_META = /^\d{5,64}$/;

export type ConfigDaPlataformaMeta = {
  /** App ID (client_id) do app único da plataforma. */
  appId: string;
  /** App Secret (client_secret) do mesmo app. Nunca sai em log, URL ou erro. */
  appSecret: string;
  /** Base da Graph, ex.: "https://graph.facebook.com/v21.0". */
  graphBase: string;
};

export type MotivoFalhaEmbeddedSignup =
  /** META_APP_ID ou META_APP_SECRET não configurados no servidor. */
  | "config_ausente"
  /** A Meta recusou o `code` (expirado, já usado ou de outro app). */
  | "codigo_invalido"
  /** O token devolvido não dá acesso à WABA (raro; app/numero de contas diferentes). */
  | "token_invalido"
  /** O token não tem permissão para inscrever o app ou registrar o número na WABA. */
  | "sem_permissao"
  /** `subscribed_apps` não confirmou a inscrição (sem isso, o webhook não chega). */
  | "nao_inscrito"
  /** `/register` recusou (caminho Cloud API puro; não ocorre em coexistência). */
  | "registro_falhou"
  /** Meta fora do ar, prazo estourado ou resposta ilegível: nada se concluiu. */
  | "indisponivel";

/** Texto para a dona por motivo (vai para a tela; nunca leva token nem secret). */
export const TEXTO_FALHA_ES: Record<MotivoFalhaEmbeddedSignup, string> = {
  config_ausente:
    "A conexão com o WhatsApp oficial ainda não está liberada nesta instalação. Fale com o suporte do Brizu.",
  codigo_invalido:
    "A autorização da Meta expirou ou já foi usada. Clique em “Conectar WhatsApp oficial” e conclua o passo a passo da Meta de novo.",
  token_invalido:
    "A Meta não liberou o acesso a esta conta comercial. Refaça a conexão escolhendo a conta e o número certos no passo a passo da Meta.",
  sem_permissao:
    "A Meta não concedeu as permissões necessárias. Refaça a conexão e aceite todas as permissões pedidas no passo a passo da Meta.",
  nao_inscrito:
    "Não foi possível ligar o recebimento de mensagens desta conta ao Brizu. Tente conectar de novo em alguns minutos.",
  registro_falhou:
    "Não foi possível registrar o número para o WhatsApp oficial. Tente de novo; se continuar, fale com o suporte.",
  indisponivel:
    "Não foi possível falar com a Meta agora para concluir a conexão. Tente de novo em alguns minutos.",
};

/** Erro de quem conecta e a Meta não concluiu: a mensagem já é a da tela. */
export class FalhaNoCadastroIncorporado extends Error {
  constructor(readonly motivo: MotivoFalhaEmbeddedSignup) {
    super(TEXTO_FALHA_ES[motivo]);
    this.name = "FalhaNoCadastroIncorporado";
  }
}

type Corpo = {
  access_token?: unknown;
  success?: unknown;
  error?: { code?: unknown; error_subcode?: unknown };
};

/** Códigos passageiros da Graph (não concluem nada; a dona tenta de novo). */
const CODIGOS_PASSAGEIROS = new Set([1, 2, 4, 17, 32, 613, 130429]);

async function lerCorpo(res: Response): Promise<Corpo> {
  return ((await res.json().catch(() => ({}))) ?? {}) as Corpo;
}

/** Monta a base da Graph a partir de uma versão (ex.: "v21.0" → ".../v21.0"). */
export function graphBaseDaVersao(versao: string | undefined): string {
  const v = (versao ?? "").trim() || GRAPH_VERSION_PADRAO;
  return `https://graph.facebook.com/${v}`;
}

type ResultadoToken =
  | { ok: true; businessToken: string }
  | { ok: false; motivo: MotivoFalhaEmbeddedSignup };

/**
 * Troca o `code` de uso único pelo token de System User do negócio da dona.
 * client_id e client_secret vão no CORPO (urlencoded), nunca na URL.
 */
export async function trocarCodePorToken(
  config: ConfigDaPlataformaMeta,
  code: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResultadoToken> {
  if (!config.appId || !config.appSecret) return { ok: false, motivo: "config_ausente" };
  if (!code) return { ok: false, motivo: "codigo_invalido" };

  const corpo = new URLSearchParams({
    client_id: config.appId,
    client_secret: config.appSecret,
    code,
  });
  let res: Response;
  let dados: Corpo;
  try {
    res = await fetchImpl(`${config.graphBase}/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: corpo.toString(),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
    dados = await lerCorpo(res);
  } catch {
    return { ok: false, motivo: "indisponivel" };
  }
  if (!res.ok) {
    const codigo = typeof dados.error?.code === "number" ? dados.error.code : null;
    if (
      res.status >= 500 ||
      res.status === 429 ||
      (codigo !== null && CODIGOS_PASSAGEIROS.has(codigo))
    ) {
      return { ok: false, motivo: "indisponivel" };
    }
    // 190/191 (token/code inválido) e 100 (parâmetro — code expirado/reusado) são recusa do code
    return { ok: false, motivo: "codigo_invalido" };
  }
  const token = typeof dados.access_token === "string" ? dados.access_token : "";
  if (!token) return { ok: false, motivo: "indisponivel" };
  return { ok: true, businessToken: token };
}

type ResultadoPasso = { ok: true } | { ok: false; motivo: MotivoFalhaEmbeddedSignup };

/**
 * Inscreve o app da plataforma nos webhooks da WABA da dona
 * (POST /{waba_id}/subscribed_apps). Sem isso, as mensagens não chegam ao Brizu.
 */
export async function inscreverAppNoWaba(
  config: ConfigDaPlataformaMeta,
  wabaId: string,
  businessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResultadoPasso> {
  if (!ID_DA_META.test(wabaId) || !businessToken) return { ok: false, motivo: "token_invalido" };
  let res: Response;
  let dados: Corpo;
  try {
    res = await fetchImpl(`${config.graphBase}/${encodeURIComponent(wabaId)}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${businessToken}` },
      signal: AbortSignal.timeout(PRAZO_MS),
    });
    dados = await lerCorpo(res);
  } catch {
    return { ok: false, motivo: "indisponivel" };
  }
  if (!res.ok) {
    const codigo = typeof dados.error?.code === "number" ? dados.error.code : null;
    if (
      res.status >= 500 ||
      res.status === 429 ||
      (codigo !== null && CODIGOS_PASSAGEIROS.has(codigo))
    ) {
      return { ok: false, motivo: "indisponivel" };
    }
    if (codigo === 190 || codigo === 463 || codigo === 467)
      return { ok: false, motivo: "token_invalido" };
    if (codigo === 10 || (codigo !== null && codigo >= 200 && codigo <= 299)) {
      return { ok: false, motivo: "sem_permissao" };
    }
    return { ok: false, motivo: "nao_inscrito" };
  }
  // a Graph responde { success: true }; corpo fora disso não confirma a inscrição
  if (dados.success === true) return { ok: true };
  return { ok: false, motivo: "nao_inscrito" };
}

/**
 * Registra o número para o Cloud API (POST /{phone_number_id}/register).
 * SÓ no caminho Cloud API puro — em coexistência (padrão) este passo é pulado,
 * porque o número já está registrado no WhatsApp Business do celular.
 */
export async function registrarNumeroCloud(
  config: ConfigDaPlataformaMeta,
  phoneNumberId: string,
  businessToken: string,
  pin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ResultadoPasso> {
  if (!ID_DA_META.test(phoneNumberId) || !businessToken) {
    return { ok: false, motivo: "token_invalido" };
  }
  if (!/^\d{6}$/.test(pin)) return { ok: false, motivo: "registro_falhou" };
  let res: Response;
  let dados: Corpo;
  try {
    res = await fetchImpl(`${config.graphBase}/${encodeURIComponent(phoneNumberId)}/register`, {
      method: "POST",
      headers: { Authorization: `Bearer ${businessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", pin }),
      signal: AbortSignal.timeout(PRAZO_MS),
    });
    dados = await lerCorpo(res);
  } catch {
    return { ok: false, motivo: "indisponivel" };
  }
  if (!res.ok) {
    const codigo = typeof dados.error?.code === "number" ? dados.error.code : null;
    if (
      res.status >= 500 ||
      res.status === 429 ||
      (codigo !== null && CODIGOS_PASSAGEIROS.has(codigo))
    ) {
      return { ok: false, motivo: "indisponivel" };
    }
    if (codigo === 190 || codigo === 463 || codigo === 467)
      return { ok: false, motivo: "token_invalido" };
    if (codigo === 10 || (codigo !== null && codigo >= 200 && codigo <= 299)) {
      return { ok: false, motivo: "sem_permissao" };
    }
    return { ok: false, motivo: "registro_falhou" };
  }
  if (dados.success === true) return { ok: true };
  return { ok: false, motivo: "registro_falhou" };
}

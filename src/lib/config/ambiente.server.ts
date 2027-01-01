/**
 * Esquema do ambiente do servidor: o único lugar que diz quais variáveis o app
 * lê, de qual domínio cada uma é e qual formato ela tem (M10-A, A4).
 *
 * - `lerAmbiente(nome)` lê `process.env` NA HORA (os testes mudam o ambiente em
 *   centenas de pontos; um cache quebraria todos). Valor vazio ou só espaços
 *   (`NOME=` no arquivo) conta como ausente.
 * - `validarAmbiente()` confere tudo de uma vez e devolve só NOMES, nunca valores.
 * - `conferirAmbienteNaPartida()` roda uma vez quando o servidor de produção sobe
 *   (plugin de partida do Nitro, `server/plugins/conferir-ambiente.ts`): obrigatória faltando derruba a partida com a lista dos
 *   nomes; opcional com formato errado só vira aviso com o nome (o código que a
 *   usa segue como antes; ausência continua desligando a parte dela).
 *
 * Variável nova: entra aqui e no `.env.example` (o teste `env-example-sync`
 * confere os dois lados).
 */
import { z } from "zod";
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";

const texto = z.string();
// minúsculo: o código compara com === "true"; "True" ficaria desligado sem aviso
const booleano = z.string().regex(/^(true|false)$/, "use true ou false, em minúsculas");
const inteiro = z.string().regex(/^\d+$/, "use um número inteiro");
const url = z.string().refine((v) => {
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}, "use uma URL http(s) completa");

const segredosDoGancho = z
  .string()
  .regex(/^v1,whsec_[A-Za-z0-9+/=]+(\|v1,whsec_[A-Za-z0-9+/=]+)*$/, "use v1,whsec_…");

type Regra = { dominio: string; formato: z.ZodType<string>; build?: true };

const r = (dominio: string, formato: z.ZodType<string> = texto): Regra => ({ dominio, formato });
/** Lida no BUILD (`import.meta.env`), não no processo: a partida não confere. */
const doBuild = (dominio: string, formato: z.ZodType<string> = texto): Regra => ({
  dominio,
  formato,
  build: true,
});

export const ESQUEMA = {
  // Supabase
  VITE_SUPABASE_URL: doBuild("supabase", url),
  VITE_SUPABASE_PUBLISHABLE_KEY: doBuild("supabase"),
  SUPABASE_URL: r("supabase", url),
  SUPABASE_PUBLISHABLE_KEY: r("supabase"),
  SUPABASE_SERVICE_ROLE_KEY: r("supabase"),
  SB_SERVICE_ROLE_KEY: r("supabase"),
  DZ23_PLATFORM_INVENTORY_TOKEN: r("plataforma"),
  // Site
  PUBLIC_SITE_URL: r("site"),
  PUBLIC_APP_URL: r("site"),
  PUBLIC_APP_HOST: r("site"),
  SITE_ORIGIN: r("site"),
  HSTS_ENABLED: r("site", booleano),
  INDEXNOW_KEY: r("site"),
  VITE_PUBLIC_APP_URL: doBuild("site"),
  VITE_PUBLIC_SITE_URL: doBuild("site"),
  // Lojas de aplicativo (a regra de host oficial está em lib/mobile/store-links.ts)
  ANDROID_STORE_URL: r("site", url),
  IOS_APP_STORE_URL: r("site", url),
  VITE_MEDICAO_DO_SITE: doBuild("site", booleano),
  VITE_ANDROID_STORE_URL: doBuild("site"),
  VITE_IOS_APP_STORE_URL: doBuild("site"),
  TRUSTED_IP_HEADER: r("site"),
  // Pagamentos
  VITE_PAYMENTS_CLIENT_TOKEN: doBuild("pagamentos"),
  STRIPE_ENV: r("pagamentos"),
  STRIPE_SECRET_KEY: r("pagamentos"),
  STRIPE_LIVE_API_KEY: r("pagamentos"),
  STRIPE_SANDBOX_API_KEY: r("pagamentos"),
  PAYMENTS_LIVE_WEBHOOK_SECRET: r("pagamentos"),
  PAYMENTS_SANDBOX_WEBHOOK_SECRET: r("pagamentos"),
  STRIPE_CONNECT_WEBHOOK_SECRET: r("pagamentos"),
  WOOVI_APP_ID: r("pagamentos"),
  WOOVI_WEBHOOK_AUTHORIZATION: r("pagamentos"),
  PLATFORM_FEE_MODE: r("pagamentos"),
  PLATFORM_FEE_PERCENTAGE: r("pagamentos"),
  PLATFORM_FEE_FIXED_CENTS: r("pagamentos", inteiro),
  // Captcha
  TURNSTILE_SITE_KEY: r("captcha"),
  TURNSTILE_SECRET: r("captcha"),
  TURNSTILE_HOSTNAMES: r("captcha"),
  TURNSTILE_SUPABASE: r("captcha"),
  TURNSTILE_DESLIGADO: r("captcha"),
  // WhatsApp
  EVOLUTION_API_URL: r("whatsapp", url),
  EVOLUTION_API_KEY: r("whatsapp"),
  EVOLUTION_WEBHOOK_BASE_URL: r("whatsapp", url),
  META_APP_SECRET: r("whatsapp"),
  META_VERIFY_TOKEN: r("whatsapp"),
  // Cadastro Incorporado (Embedded Signup): app único da plataforma
  META_APP_ID: r("whatsapp"),
  META_CONFIG_ID: r("whatsapp"),
  META_GRAPH_VERSION: r(
    "whatsapp",
    z.string().regex(/^v\d+\.\d+$/, "use vMAJOR.MINOR, ex.: v21.0"),
  ),
  OTP_WA_INSTANCE: r(
    "whatsapp",
    texto.refine(
      (v) => !pareceInstanciaDeLoja(v),
      "nome reservado a estabelecimento: o login por WhatsApp fica desligado até trocar",
    ),
  ),
  WHATSAPP_WEBHOOK_SECRET: r("whatsapp"),
  DZ23_META_APP_SECRET: r("whatsapp"),
  WHATSAPP_MEDIA_RETENTION_SECRET: r("whatsapp"),
  // Google
  GOOGLE_OAUTH_CLIENT_ID: r("google"),
  GOOGLE_OAUTH_CLIENT_SECRET: r("google"),
  GCAL_WEBHOOK_SECRET: r("google"),
  GOOGLE_CALENDAR_WEBHOOK_SECRET: r("google"),
  GOOGLE_CLIENT_ID: r("google"),
  GOOGLE_CLIENT_SECRET: r("google"),
  GOOGLE_REDIRECT_URI: r("google", url),
  // Push e passkeys
  VAPID_PUBLIC_KEY: r("push"),
  VAPID_PRIVATE_KEY: r("push"),
  VAPID_SUBJECT: r("push"),
  WEBAUTHN_RP_ID: r("passkeys"),
  WEBAUTHN_ORIGIN: r("passkeys", url),
  // SMS (código do Auth pelo Send SMS Hook; sem as duas, nenhum SMS sai)
  SMSDEV_API_KEY: r("sms"),
  SUPABASE_SEND_SMS_HOOK_SECRET: r("sms", segredosDoGancho),
  // Nota fiscal: a chave do estabelecimento vai neste endereço, então só com https (http só na própria máquina)
  MOTOR_FISCAL_URL: r(
    "fiscal",
    z
      .string()
      .regex(
        /^(https:\/\/[a-z0-9.-]+(:\d+)?|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/i,
        "use só a origem, com https",
      ),
  ),
  // Ambiente fiscal: "homologacao" (padrão) ou "producao". Opcional; ausente fica em homologação. Só liga a emissão de
  // verdade com "producao" exato (ver ambienteFiscal). Produção de fato depende ainda do certificado, do motor hospedado
  // e da migração que libera o ambiente no banco — fora deste esquema.
  FISCAL_AMBIENTE: r(
    "fiscal",
    z.string().regex(/^(homologacao|producao)$/, "use homologacao ou producao"),
  ),
  // E-mail
  RESEND_API_KEY: r("email"),
  EMAIL_FROM: r("email"),
  EMAIL_REPLY_TO: r("email"),
  SUPABASE_SEND_EMAIL_HOOK_SECRET: r("email", segredosDoGancho),
  EMAIL_DO_AUTH_POR_HORA: r("email", inteiro),
  EMAIL_DO_AUTH_POR_DIA: r("email", inteiro),
  // IA
  OPENAI_API_KEY: r("ia"),
  LOVABLE_API_KEY: r("ia"),
  DEEPGRAM_API_KEY: r("ia"),
  OPENAI_IMAGE_MODEL: r("ia"),
  LOVABLE_IMAGE_MODEL: r("ia"),
  BLOG_IMAGE_PROVIDER: r("ia"),
  AI_ALLOW_LOVABLE_FALLBACK: r("ia", booleano),
  AI_ENABLE_FALLBACKS: r("ia", booleano),
  AI_FALLBACK_PROVIDERS: r("ia"),
  AI_PRIMARY_PROVIDER: r("ia"),
  AI_TIMEOUT_MS: r("ia", inteiro),
  OLLAMA_OPENAI_BASE_URL: r("ia", url),
  OLLAMA_API_KEY: r("ia"),
  OLLAMA_MODEL_FAST: r("ia"),
  OLLAMA_MODEL_PRIMARY: r("ia"),
  OLLAMA_MODEL_REASONING: r("ia"),
  OPENAI_MODEL_FAST: r("ia"),
  OPENAI_MODEL_PRIMARY: r("ia"),
  OPENAI_MODEL_REASONING: r("ia"),
  GEMINI_MODEL_FAST: r("ia"),
  GEMINI_MODEL_PRIMARY: r("ia"),
  GEMINI_MODEL_REASONING: r("ia"),
  GEMINI_API_KEY: r("ia"),
  GOOGLE_API_KEY: r("ia"),
  GROQ_API_KEY: r("ia"),
  DEEPSEEK_API_KEY: r("ia"),
  // Sofia
  SOFIA_INTERNAL_SECRET: r("sofia"),
  SOFIA_CENTRAL_ADAPTER_ENABLED: r("sofia", booleano),
  SOFIA_CENTRAL_ADAPTER_URL: r("sofia", url),
  SOFIA_CENTRAL_ADAPTER_TOKEN: r("sofia"),
  SOFIA_SPEECH_URL: r("sofia", url),
  SOFIA_SPEECH_TOKEN: r("sofia"),
  SOFIA_WA_MAX_OUTPUT_TOKENS: r("sofia", inteiro),
  SOFIA_BRIEFING_ENABLED: r("sofia", booleano),
  SOFIA_BRIEFING_INJECT_PROMPT: r("sofia", booleano),
  SOFIA_BRIEFING_SHADOW_PROMPT: r("sofia", booleano),
  SOFIA_CUSTOMER_PROFILE_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_DECISION_HINTS_ENABLED: r("sofia", booleano),
  SOFIA_MANAGER_SNAPSHOT_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_OPPORTUNITY_ENGINE_ENABLED: r("sofia", booleano),
  SOFIA_PROMPT_GUIDANCE_ENABLED: r("sofia", booleano),
  SOFIA_RELATIONSHIP_ACTION_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_RELATIONSHIP_ENGINE_ENABLED: r("sofia", booleano),
  SOFIA_RELATIONSHIP_HINT_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_RELATIONSHIP_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_RETURN_PREDICTION_PERSISTENCE_ENABLED: r("sofia", booleano),
  SOFIA_SALES_HINTS_ENABLED: r("sofia", booleano),
  SOFIA_TRACE_MODE: r("sofia", booleano),
  SOFIA_TURN_CACHE: r("sofia", booleano),
  // Automação e integrações internas
  N8N_CHECKIN_WEBHOOK_URL: r("automacao", url),
  N8N_WEBHOOK_SECRET: r("automacao"),
  DZ23_CONNECT_API_KEY: r("automacao"),
  // Rotinas e segurança
  CRON_SECRET: r("rotinas"),
  BRIZU_PASTA_DOS_APAGAMENTOS: r("rotinas"),
  OTP_HMAC_SECRET: r("rotinas"),
  BLOG_GENERATION_ENABLED: r("rotinas", booleano),
  BLOG_GENERATION_TIME: r("rotinas"),
  BLOG_GENERATION_TIMEZONE: r("rotinas"),
  // Sinais do build do navegador
  VITE_GTM_EM_TESTE: doBuild("build"),
  VITE_PWA_LOCAL: doBuild("build"),
} satisfies Record<string, Regra>;

export type NomeDoAmbiente = keyof typeof ESQUEMA;

/**
 * Obrigatórias na partida: só as que o app já recusa sem elas. Cada item é um
 * grupo de alternativas (basta uma; o nome mostrado é o primeiro).
 */
export const OBRIGATORIAS: readonly (readonly NomeDoAmbiente[])[] = [
  ["SUPABASE_URL"],
  ["SUPABASE_PUBLISHABLE_KEY"],
  ["SUPABASE_SERVICE_ROLE_KEY", "SB_SERVICE_ROLE_KEY"],
];

/**
 * Válvula SÓ de teste: sobe o build de produção sem banco (test:artifact e o job
 * contraste-e2e do CI medem páginas que não leem o banco). Nunca em produção:
 * o roteiro de deploy (passo 0.1) confere que ela está ausente, e ela não está no
 * `.env.example`. Duas travas técnicas, além do roteiro:
 * - só vale com o servidor preso ao endereço local (`NITRO_HOST` ou `HOST`: 127.0.0.1, localhost
 *   ou ::1), como nos dois testes; produção escuta em 0.0.0.0 (Dockerfile), então
 *   a válvula copiada para o painel derruba a partida em vez de subir sem banco;
 * - ligada junto com qualquer configuração do Supabase, a partida falha: essa
 *   combinação só aparece por engano. Vale também a embutida no build
 *   (`VITE_SUPABASE_*`, que o cliente usa primeiro): o plugin de partida passa esses
 *   valores para a conferência, então uma imagem de produção nunca sobe "sem banco".
 */
export const VALVULA_SEM_BANCO = "BRIZU_TESTE_SEM_BANCO";
const HOSTS_LOCAIS = new Set(["127.0.0.1", "localhost", "::1"]);
/**
 * Qualquer uma destas, do processo ou embutida no build, liga o app ao banco.
 * Vem do próprio esquema (domínio "supabase"): variável nova do Supabase entra
 * na trava sem uma segunda lista para lembrar.
 */
const DO_SUPABASE = (Object.entries(ESQUEMA) as [NomeDoAmbiente, Regra][])
  .filter(([, regra]) => regra.dominio === "supabase")
  .map(([nome]) => nome);

function supabasePresentes(fonte: Fonte): NomeDoAmbiente[] {
  return DO_SUPABASE.filter((n) => valorDe(fonte, n));
}

/**
 * Endereço em que o servidor vai escutar, com a mesma precedência do Nitro
 * (`NITRO_HOST || HOST`, preset node-server): conferir só o HOST deixaria
 * `NITRO_HOST=0.0.0.0` abrir o modo sem banco para fora.
 */
function enderecoDeEscuta(fonte: Fonte): string {
  return (fonte.NITRO_HOST || fonte.HOST || "").trim();
}

type Fonte = Record<string, string | undefined>;

function valorDe(fonte: Fonte, nome: string): string | undefined {
  const valor = fonte[nome];
  return valor === undefined || valor.trim() === "" ? undefined : valor;
}

/**
 * Válvula SÓ do e2e: aponta o cliente da Stripe (createStripeClient, a fábrica
 * única) para a Stripe SIMULADA local (scripts/e2e/stripe-simulada.mjs), que
 * responde às poucas consultas do webhook da cobrança do cliente final. Nunca em
 * produção: fica fora do `.env.example` e do esquema, o roteiro de deploy confere
 * que está ausente e, presente, ela só vale com as SEIS condições juntas (senão a
 * partida do servidor falha, e toda criação do cliente da Stripe também):
 *   1. o servidor escuta no endereço local (NITRO_HOST ou HOST: 127.0.0.1,
 *      localhost ou ::1; produção escuta em 0.0.0.0);
 *   2. a URL é http://127.0.0.1:<porta> (ou localhost), sem caminho,
 *      consulta nem credencial;
 *   3. STRIPE_ENV declarado como sandbox;
 *   4. nenhuma chave live da Stripe configurada;
 *   5. toda chave da Stripe configurada tem o formato da chave do e2e
 *      (sk_test_e2e + hex): nenhuma chave de teste de verdade vai para a simulada,
 *      e a simulada nunca convive com uma chave que fale com a Stripe.
 *   6. o segredo do webhook de sandbox tem o formato do e2e (whsec_e2e + hex) e não
 *      há segredo de webhook live: um deploy de verdade (mesmo escutando em
 *      127.0.0.1 atrás de um proxy) nunca tem a configuração inteira da Stripe
 *      falsa, então nunca passa por aqui.
 * Só do servidor: nada de VITE_, e nenhum código de cliente lê este nome.
 */
export const STRIPE_SIMULADA = "STRIPE_API_SIMULADA_URL";
const CHAVE_DO_E2E = /^sk_test_e2e[0-9a-f]{32,}$/;
const SEGREDO_DO_E2E = /^whsec_e2e[0-9a-f]{32,}$/;
const CHAVES_DA_STRIPE = ["STRIPE_LIVE_API_KEY", "STRIPE_SANDBOX_API_KEY", "STRIPE_SECRET_KEY"];
// só IPv4 local e localhost: o SDK monta a URL com o host sem colchetes (IPv6 quebraria)
const HOSTS_DA_SIMULADA = new Set(["127.0.0.1", "localhost"]);

export type DestinoDaStripe =
  | { simulada: false }
  | { simulada: true; host: string; port: number; protocol: "http" };

/**
 * Para onde o cliente da Stripe fala: a Stripe de verdade (sem a válvula) ou a
 * simulada local (com a válvula e as seis condições). Lança, só com NOMES (nunca
 * valores), quando a válvula está presente e alguma condição falta.
 */
export function conferirStripeSimulada(fonte: Fonte = process.env): DestinoDaStripe {
  const bruto = valorDe(fonte, STRIPE_SIMULADA);
  if (bruto === undefined) return { simulada: false };
  const problemas: string[] = [];
  if (!HOSTS_LOCAIS.has(enderecoDeEscuta(fonte))) {
    problemas.push(
      "o servidor não escuta no endereço local (NITRO_HOST ou HOST: 127.0.0.1, localhost ou ::1)",
    );
  }
  let url: URL | null = null;
  try {
    url = new URL(bruto.trim());
  } catch {
    url = null;
  }
  const urlLocal =
    url !== null &&
    url.protocol === "http:" &&
    HOSTS_DA_SIMULADA.has(url.hostname) &&
    url.port !== "" &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "";
  if (!urlLocal) {
    problemas.push(
      `${STRIPE_SIMULADA} não é http://127.0.0.1:<porta> (ou localhost) sem caminho, consulta nem credencial`,
    );
  }
  if ((fonte.STRIPE_ENV ?? "").trim().toLowerCase() !== "sandbox") {
    problemas.push("STRIPE_ENV não está declarado como sandbox");
  }
  const chaves = CHAVES_DA_STRIPE.map((n) => [n, (fonte[n] ?? "").trim()] as const).filter(
    ([, v]) => v !== "",
  );
  if (chaves.some(([, v]) => /^(sk|rk)_live_/.test(v))) {
    problemas.push("há chave live da Stripe configurada");
  }
  if (chaves.length === 0) {
    problemas.push("nenhuma chave da Stripe configurada (a do e2e: sk_test_e2e + hex)");
  }
  const foraDoFormato = chaves.filter(([, v]) => !CHAVE_DO_E2E.test(v)).map(([n]) => n);
  if (foraDoFormato.length) {
    problemas.push(
      `chave fora do formato do e2e (sk_test_e2e + hex) em ${foraDoFormato.join(", ")}`,
    );
  }
  if (!SEGREDO_DO_E2E.test((fonte.PAYMENTS_SANDBOX_WEBHOOK_SECRET ?? "").trim())) {
    problemas.push("PAYMENTS_SANDBOX_WEBHOOK_SECRET fora do formato do e2e (whsec_e2e + hex)");
  }
  if ((fonte.PAYMENTS_LIVE_WEBHOOK_SECRET ?? "").trim() !== "") {
    problemas.push("há segredo de webhook live (PAYMENTS_LIVE_WEBHOOK_SECRET) configurado");
  }
  if (problemas.length || url === null) {
    throw new Error(
      `[ambiente] ${STRIPE_SIMULADA} recusada: ${problemas.join("; ")}; remova-a em produção`,
    );
  }
  return {
    simulada: true,
    host: url.hostname,
    port: Number(url.port),
    protocol: "http",
  };
}

/**
 * Válvula SÓ do e2e da Sofia (I1/F3a): aponta o roteador de IA para a IA SIMULADA local
 * (scripts/e2e/ia-simulada.mjs). Nunca em produção: fica fora do `.env.example` e do esquema
 * e, presente, só vale com TODAS as condições juntas (senão a partida do servidor falha, e o
 * roteador também), para um valor esquecido num ambiente de verdade derrubar o boot em vez de
 * cair em silêncio na IA falsa:
 *   1. o servidor escuta no endereço local (NITRO_HOST ou HOST: 127.0.0.1, localhost, ::1);
 *   2. a URL é http://127.0.0.1:<porta> (ou localhost), sem caminho, consulta nem credencial;
 *   3. SOFIA_AMBIENTE_DE_TESTE declarado como e2e;
 *   4. nenhuma chave de IA de verdade: as chaves de IA ausentes ou no formato do e2e;
 *   5. SUPABASE_URL presente e local;
 *   6. PUBLIC_SITE_URL ou SITE_ORIGIN presente, e toda uma que exista, local (o site de um
 *      deploy de verdade nunca é local; a ausência das duas não passa). NODE_ENV NÃO conta: o app do e2e é a build de produção, com
 *      NODE_ENV=production, e é ela que se testa.
 * Só do servidor: nada de VITE_, e nenhum código de cliente lê este nome.
 */
export const IA_SIMULADA = "SOFIA_IA_SIMULADA";
const MARCA_DE_TESTE = "SOFIA_AMBIENTE_DE_TESTE";
export const CHAVES_DE_IA = [
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GROQ_API_KEY",
  "DEEPSEEK_API_KEY",
  "LOVABLE_API_KEY",
  "OLLAMA_API_KEY",
];
const CHAVE_DE_IA_DO_E2E = /^ia_test_e2e[0-9a-f]{32,}$/;
const SITES_LOCAIS = new Set(["127.0.0.1", "localhost", "[::1]"]);

type DestinoDaIa = { simulada: false } | { simulada: true; baseURL: string };

function urlLocal(bruto: string | undefined): boolean {
  if (bruto === undefined) return false;
  try {
    const url = new URL(bruto.trim());
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      SITES_LOCAIS.has(url.hostname) &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

/** O gateway da Lovable (terceiro) só recebe dado com a permissão explícita: a chave sozinha não basta. */
export function gatewayDaLovablePermitido(): boolean {
  return lerAmbiente("AI_ALLOW_LOVABLE_FALLBACK") === "true";
}

/** Lança, só com NOMES (nunca valores), quando a válvula está presente e alguma condição falta. */
export function conferirIaSimulada(fonte: Fonte = process.env): DestinoDaIa {
  const bruto = valorDe(fonte, IA_SIMULADA);
  if (bruto === undefined) return { simulada: false };
  const problemas: string[] = [];
  if (!HOSTS_LOCAIS.has(enderecoDeEscuta(fonte))) {
    problemas.push(
      "o servidor não escuta no endereço local (NITRO_HOST ou HOST: 127.0.0.1, localhost ou ::1)",
    );
  }
  let url: URL | null = null;
  try {
    url = new URL(bruto.trim());
  } catch {
    url = null;
  }
  const urlDaSimulada =
    url !== null &&
    url.protocol === "http:" &&
    HOSTS_DA_SIMULADA.has(url.hostname) &&
    url.port !== "" &&
    url.username === "" &&
    url.password === "" &&
    (url.pathname === "/" || url.pathname === "") &&
    url.search === "" &&
    url.hash === "";
  if (!urlDaSimulada) {
    problemas.push(
      `${IA_SIMULADA} não é http://127.0.0.1:<porta> (ou localhost) sem caminho, consulta nem credencial`,
    );
  }
  if ((fonte[MARCA_DE_TESTE] ?? "").trim() !== "e2e") {
    problemas.push(`${MARCA_DE_TESTE} não está declarada como e2e`);
  }
  const deVerdade = CHAVES_DE_IA.filter((n) => {
    const v = (fonte[n] ?? "").trim();
    return v !== "" && !CHAVE_DE_IA_DO_E2E.test(v);
  });
  if (deVerdade.length) {
    problemas.push(`há chave de IA de verdade configurada em ${deVerdade.join(", ")}`);
  }
  if (!urlLocal(valorDe(fonte, "SUPABASE_URL"))) {
    problemas.push("SUPABASE_URL ausente ou não é local");
  }
  const sites = ["PUBLIC_SITE_URL", "SITE_ORIGIN"] as const;
  if (sites.every((n) => valorDe(fonte, n) === undefined)) {
    problemas.push("nem PUBLIC_SITE_URL nem SITE_ORIGIN declaram o site (devem ser locais)");
  }
  for (const nome of sites) {
    const v = valorDe(fonte, nome);
    if (v !== undefined && !urlLocal(v))
      problemas.push(`${nome} não é local (o site é de verdade)`);
  }
  if (problemas.length || url === null) {
    throw new Error(
      `[ambiente] ${IA_SIMULADA} recusada: ${problemas.join("; ")}; remova-a em produção`,
    );
  }
  return { simulada: true, baseURL: `http://${url.hostname}:${url.port}/v1` };
}

/**
 * O ambiente inteiro do processo, SÓ para as funções puras que recebem a fonte
 * por parâmetro (os testes injetam outra): ambienteStripe, chaveDaStripe,
 * stripeDeProducaoBloqueada. Para ler um nome, use lerAmbiente.
 */
export function ambienteDoProcesso(): Readonly<Record<string, string | undefined>> {
  return process.env;
}

/**
 * Modo de execução do processo (NODE_ENV), lido NA HORA (os testes o trocam). É a única
 * leitura de NODE_ENV do app: o resto pergunta por aqui. Produção é exatamente
 * "production"; desenvolvimento, exatamente "development"; qualquer outro valor
 * (test, vazio, ausente) não é nenhum dos dois.
 */
export function ehProducao(): boolean {
  return process.env["NODE_ENV"] === "production";
}

export function ehDesenvolvimento(): boolean {
  return process.env["NODE_ENV"] === "development";
}

/** Valor atual da variável; vazio ou só espaços conta como ausente. */
export function lerAmbiente(nome: NomeDoAmbiente): string | undefined {
  return valorDe(process.env, nome);
}

/**
 * Ambiente fiscal, padrão seguro. Só devolve "producao" quando FISCAL_AMBIENTE é
 * exatamente "producao"; ausente, vazio, com formato errado ou qualquer outro
 * valor fica em "homologacao". A troca é deliberada, nunca por acidente de
 * configuração — e, por si só, não emite nota de verdade (ver emissor.functions
 * e motor-brizu.server).
 */
export function ambienteFiscal(): "homologacao" | "producao" {
  return lerAmbiente("FISCAL_AMBIENTE") === "producao" ? "producao" : "homologacao";
}

type ResultadoDoAmbiente = {
  /** Obrigatórias ausentes (por grupo, o primeiro nome). */
  faltando: string[];
  /** Presentes com formato errado: "NOME (regra)". Nunca o valor. */
  invalidas: string[];
  /** Estado da válvula de teste sem banco. */
  valvula: "desligada" | "ligada" | "valor-invalido";
};

export function validarAmbiente(fonte: Fonte = process.env): ResultadoDoAmbiente {
  const faltando = OBRIGATORIAS.filter((grupo) => grupo.every((n) => !valorDe(fonte, n))).map(
    (grupo) => grupo[0] as string,
  );
  const invalidas: string[] = [];
  for (const [nome, regra] of Object.entries(ESQUEMA) as [NomeDoAmbiente, Regra][]) {
    if (regra.build) continue;
    const valor = valorDe(fonte, nome);
    if (valor === undefined) continue;
    const conferido = regra.formato.safeParse(valor);
    if (!conferido.success) {
      invalidas.push(`${nome} (${conferido.error.issues[0]?.message ?? "formato inválido"})`);
    }
  }
  const bruta = valorDe(fonte, VALVULA_SEM_BANCO);
  const valvula = bruta === undefined ? "desligada" : bruta === "1" ? "ligada" : "valor-invalido";
  return { faltando, invalidas, valvula };
}

/**
 * O servidor está no modo de teste sem banco (marca do /health): válvula em "1"
 * e nenhuma variável do Supabase no processo. Com o banco presente a marca não
 * aparece, para nunca anunciar "sem banco" num app conectado.
 */
export function modoTesteSemBanco(fonte: Fonte = process.env): boolean {
  return valorDe(fonte, VALVULA_SEM_BANCO) === "1" && supabasePresentes(fonte).length === 0;
}

export type Registro = { aviso: (msg: string) => void; erro: (msg: string) => void };

/**
 * Conferência da partida do servidor de produção. Lança (derrubando a partida)
 * quando uma obrigatória falta, quando a válvula tem valor diferente de "1" e
 * quando a válvula está ligada fora do endereço local ou com alguma variável do
 * Supabase presente.
 */
export function conferirAmbienteNaPartida(
  fonte: Fonte = process.env,
  registro: Registro = { aviso: console.warn, erro: console.error },
): void {
  const { faltando, invalidas, valvula } = validarAmbiente(fonte);
  // a Stripe simulada do e2e: presente sem as seis condições, a partida falha
  // a IA simulada do e2e da Sofia: presente sem as condições, a partida falha
  if (conferirIaSimulada(fonte).simulada) {
    registro.erro(
      `[ambiente] IA SIMULADA (${IA_SIMULADA}): o roteador de IA fala só com a simulada local; nunca use em produção`,
    );
  }
  if (conferirStripeSimulada(fonte).simulada) {
    registro.erro(
      `[ambiente] STRIPE SIMULADA (${STRIPE_SIMULADA}): o cliente da Stripe fala só com a simulada local; nunca use em produção`,
    );
  }
  if (valvula === "valor-invalido") {
    throw new Error(`[ambiente] ${VALVULA_SEM_BANCO} só aceita "1"; remova-a em produção`);
  }
  if (valvula === "ligada") {
    if (!HOSTS_LOCAIS.has(enderecoDeEscuta(fonte))) {
      throw new Error(
        `[ambiente] ${VALVULA_SEM_BANCO}=1 só vale escutando no endereço local (NITRO_HOST ou HOST: 127.0.0.1, localhost ou ::1); remova-a em produção`,
      );
    }
    const presentes = supabasePresentes(fonte);
    if (presentes.length) {
      throw new Error(
        `[ambiente] ${VALVULA_SEM_BANCO}=1 junto com ${presentes.join(", ")}: a válvula de teste não pode conviver com o banco; remova-a`,
      );
    }
    registro.erro(
      `[ambiente] MODO DE TESTE SEM BANCO (${VALVULA_SEM_BANCO}=1): nunca use em produção`,
    );
  } else if (faltando.length) {
    throw new Error(
      `[ambiente] variáveis obrigatórias ausentes: ${faltando.join(", ")} (veja .env.example)`,
    );
  }
  if (invalidas.length) {
    registro.aviso(
      `[ambiente] variáveis com formato fora do esperado (confira): ${invalidas.join(", ")}`,
    );
  }
}

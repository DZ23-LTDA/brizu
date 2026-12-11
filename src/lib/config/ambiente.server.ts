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
  OTP_WA_INSTANCE: r("whatsapp"),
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
  // E-mail
  RESEND_API_KEY: r("email"),
  EMAIL_FROM: r("email"),
  EMAIL_REPLY_TO: r("email"),
  // IA
  OPENAI_API_KEY: r("ia"),
  LOVABLE_API_KEY: r("ia"),
  DEEPGRAM_API_KEY: r("ia"),
  OPENAI_IMAGE_MODEL: r("ia"),
  BLOG_IMAGE_PROVIDER: r("ia"),
  AI_ALLOW_LOVABLE_FALLBACK: r("ia", booleano),
  AI_ENABLE_FALLBACKS: r("ia", booleano),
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
  SOFIA_DOCUMENT_URL: r("sofia", url),
  SOFIA_DOCUMENT_TOKEN: r("sofia"),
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
  // Lidas só pelos painéis de saúde e prontidão (nenhuma funcionalidade as usa)
  SOFIA_INTENT_CLASSIFIER_ENABLED: r("sofia", booleano),
  SOFIA_JOURNEY_STAGE_ENABLED: r("sofia", booleano),
  SOFIA_CONVERSATION_STATE_ENABLED: r("sofia", booleano),
  SOFIA_CONVERSATION_HYDRATION_ENABLED: r("sofia", booleano),
  SOFIA_CONVERSATION_QUALITY_ENABLED: r("sofia", booleano),
  SOFIA_TURN_CACHE_ENABLED: r("sofia", booleano),
  // Automação e integrações internas
  N8N_CHECKIN_WEBHOOK_URL: r("automacao", url),
  N8N_WEBHOOK_SECRET: r("automacao"),
  DZ23_CONNECT_API_KEY: r("automacao"),
  // Rotinas e segurança
  CRON_SECRET: r("rotinas"),
  OTP_HMAC_SECRET: r("rotinas"),
  PLATFORM_CLEANUP_SECRET: r("rotinas"),
  BLOG_CRON_SECRET: r("rotinas"),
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
 * O ambiente inteiro do processo, SÓ para as funções puras que recebem a fonte
 * por parâmetro (os testes injetam outra): ambienteStripe, chaveDaStripe,
 * stripeDeProducaoBloqueada. Para ler um nome, use lerAmbiente.
 */
export function ambienteDoProcesso(): Readonly<Record<string, string | undefined>> {
  return process.env;
}

/** Valor atual da variável; vazio ou só espaços conta como ausente. */
export function lerAmbiente(nome: NomeDoAmbiente): string | undefined {
  return valorDe(process.env, nome);
}

export type ResultadoDoAmbiente = {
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

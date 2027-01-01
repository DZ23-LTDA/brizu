/**
 * Cloudflare Turnstile — validação no servidor (siteverify).
 *
 * O token vem do navegador (widget) e só vale uma vez, por 300 s. Aqui ele é
 * conferido na Cloudflare com a chave secreta; o navegador nunca fala com o
 * siteverify. Regras (guia "Spin" da Cloudflare):
 * - success === true;
 * - action igual à da tela que pediu (impede usar o token de outra tela);
 * - hostname dentro de TURNSTILE_HOSTNAMES (produção sem localhost).
 *
 * Configuração (em tempo de execução, uma fonte só para servidor e tela):
 * - TURNSTILE_SITE_KEY: chave do SITE (pública; o navegador a recebe do servidor).
 * - TURNSTILE_SECRET: chave secreta do widget (Credencial necessária — valor
 *   não exibido; configurada no servidor, nunca no código).
 * - TURNSTILE_HOSTNAMES: domínios aceitos, separados por vírgula. Vazio: usa o
 *   domínio de SITE_ORIGIN (e o "www." dele).
 * - TURNSTILE_SUPABASE=1: o captcha do Supabase Auth foi ligado com este mesmo
 *   widget; só então login, cadastro e senha por e-mail exigem o token.
 * - A proteção só liga com as DUAS chaves; aí a tela mostra o widget e o
 *   servidor exige o token. Sem elas, nenhum dos dois (aviso no log).
 * - No servidor de desenvolvimento (NODE_ENV=development), sem chaves, usa as
 *   chaves de TESTE oficiais da Cloudflare, para o fluxo inteiro rodar no PC.
 * - Fora do desenvolvimento, chave de teste (do site ou secreta) é recusada e
 *   só uma das duas chaves configurada é erro de configuração (log de erro),
 *   nunca um "desligado" silencioso.
 */
import { ehDesenvolvimento, lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
// chaves de teste públicas da Cloudflare (troubleshooting/testing)
const SEGREDO_TESTE = "1x0000000000000000000000000000000AA";
const CHAVE_SITE_TESTE = "1x00000000000000000000AA";
const PREFIXOS_TESTE = ["1x0000", "2x0000", "3x0000"];

type AcaoTurnstile = "agendar" | "denunciar" | "login_whatsapp" | "resgate" | "pedir_exclusao";

type ResultadoTurnstile =
  | { ok: true; desligado?: true }
  | { ok: false; motivo: "sem_token" | "recusado" | "indisponivel" };

const avisos = new Set<string>();
function avisarUmaVez(msg: string) {
  if (avisos.has(msg)) return;
  avisos.add(msg);
  logger.error(msg);
}
const ehTeste = (v: string) => PREFIXOS_TESTE.some((p) => v.startsWith(p));

/**
 * Fonte única do estado da proteção:
 * - "ativo": as duas chaves válidas — tela mostra o widget, servidor exige o token;
 * - "desligado": NENHUMA chave configurada (intencional, ex.: antes do deploy);
 * - "invalida": só uma das chaves, ou chave de TESTE fora do desenvolvimento.
 *   Falha FECHADA: o servidor recusa (indisponível) e a tela segue exigindo,
 *   com aviso — nunca vira "desligado" por engano de configuração.
 */
export function configTurnstile(): {
  estado: "ativo" | "desligado" | "invalida";
  ativo: boolean;
  segredo: string;
  chaveDoSite: string;
  supabase: boolean;
} {
  const dev = ehDesenvolvimento();
  let segredo = lerAmbiente("TURNSTILE_SECRET")?.trim() ?? "";
  let chaveDoSite = lerAmbiente("TURNSTILE_SITE_KEY")?.trim() ?? "";
  const supabaseDeclaradoCedo = lerAmbiente("TURNSTILE_SUPABASE")?.trim() === "1";
  // o sinal explícito vale em QUALQUER ambiente e acima de qualquer outra regra
  if (lerAmbiente("TURNSTILE_DESLIGADO")?.trim() === "1") {
    avisarUmaVez("[turnstile] TURNSTILE_DESLIGADO=1: proteção desligada de propósito");
    return { estado: "desligado", ativo: false, segredo: "", chaveDoSite: "", supabase: false };
  }
  // chaves de teste só quando o captcha do Supabase NÃO foi declarado: com ele
  // declarado, faltar as chaves é configuração inválida em qualquer ambiente
  if (!segredo && !chaveDoSite && dev && !supabaseDeclaradoCedo) {
    // PC: chaves de teste oficiais (sempre aprovam)
    segredo = SEGREDO_TESTE;
    chaveDoSite = CHAVE_SITE_TESTE;
  }
  let estado: "ativo" | "desligado" | "invalida" = "ativo";
  const supabaseDeclarado = lerAmbiente("TURNSTILE_SUPABASE")?.trim() === "1";
  if (!segredo && !chaveDoSite && supabaseDeclarado) {
    // captcha do Supabase declarado sem as chaves do widget: contraditório
    avisarUmaVez(
      "[turnstile] TURNSTILE_SUPABASE=1 sem TURNSTILE_SECRET/TURNSTILE_SITE_KEY: configuração inválida",
    );
    estado = "invalida";
  } else if (!segredo && !chaveDoSite) {
    // faltar as duas chaves (fora do PC, que usa as de teste) é configuração
    // PERDIDA: falha fechada, a não ser que o desligamento seja explícito
    // só o sinal explícito desliga: NODE_ENV ausente, "staging" ou "test" não
    // podem virar "sem captcha" por engano de configuração
    const desligadoDeProposito = lerAmbiente("TURNSTILE_DESLIGADO")?.trim() === "1";
    if (!desligadoDeProposito) {
      avisarUmaVez(
        "[turnstile] sem TURNSTILE_SECRET/TURNSTILE_SITE_KEY: agendamento e login por WhatsApp recusados (defina as chaves ou TURNSTILE_DESLIGADO=1)",
      );
      estado = "invalida";
    } else estado = "desligado";
  } else if (!segredo || !chaveDoSite) {
    avisarUmaVez(
      "[turnstile] configuração PARCIAL: defina TURNSTILE_SECRET e TURNSTILE_SITE_KEY juntas (agendamento e login por WhatsApp recusados até corrigir)",
    );
    estado = "invalida";
  } else if (!dev && (ehTeste(segredo) || ehTeste(chaveDoSite))) {
    avisarUmaVez(
      "[turnstile] chave de TESTE fora do desenvolvimento (agendamento e login por WhatsApp recusados até corrigir)",
    );
    estado = "invalida";
  }
  const ativo = estado === "ativo";
  return {
    estado,
    ativo,
    segredo: ativo ? segredo : "",
    chaveDoSite: ativo ? chaveDoSite : "",
    supabase: ativo && lerAmbiente("TURNSTILE_SUPABASE")?.trim() === "1",
  };
}

/** Domínios aceitos no token: TURNSTILE_HOSTNAMES ou, vazio, o de SITE_ORIGIN. */
function dominiosAceitos(): string[] {
  const lista = (lerAmbiente("TURNSTILE_HOSTNAMES") ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (lista.length) return lista;
  try {
    const host = new URL(lerAmbiente("SITE_ORIGIN") ?? "").hostname.toLowerCase();
    if (!host) return [];
    const base = host.replace(/^www\./, "");
    return [base, "www." + base];
  } catch {
    return [];
  }
}

export async function verificarTurnstile(
  token: string | null | undefined,
  acao: AcaoTurnstile,
  ip?: string | null,
): Promise<ResultadoTurnstile> {
  const cfg = configTurnstile();
  if (cfg.estado === "invalida") return { ok: false, motivo: "indisponivel" };
  if (!cfg.ativo) {
    avisarUmaVez("[turnstile] TURNSTILE_SECRET/TURNSTILE_SITE_KEY ausentes: proteção desligada");
    return { ok: true, desligado: true };
  }
  const chave = cfg.segredo;
  const t = (token ?? "").trim();
  if (!t || t.length > 2048) return { ok: false, motivo: "sem_token" };

  const corpo = new URLSearchParams({ secret: chave, response: t });
  if (ip) corpo.set("remoteip", ip);

  type Siteverify = {
    success?: boolean;
    action?: string;
    hostname?: string;
    "error-codes"?: string[];
  };
  let dados: Siteverify | null;
  try {
    const res = await fetch(SITEVERIFY, {
      method: "POST",
      body: corpo,
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      // erro da Cloudflare (5xx, limite): não é culpa do visitante
      logger.error("[turnstile] siteverify respondeu com erro", { status: res.status });
      return { ok: false, motivo: "indisponivel" };
    }
    const corpoJson: unknown = await res.json().catch(() => null);
    // contrato do siteverify: objeto com success booleano (resto opcional)
    dados =
      corpoJson &&
      typeof corpoJson === "object" &&
      !Array.isArray(corpoJson) &&
      typeof (corpoJson as Siteverify).success === "boolean"
        ? (corpoJson as Siteverify)
        : null;
  } catch {
    // sem resposta da Cloudflare: fecha (o cliente tenta de novo)
    logger.error("[turnstile] siteverify sem resposta");
    return { ok: false, motivo: "indisponivel" };
  }
  if (!dados) {
    logger.error("[turnstile] resposta do siteverify fora do formato esperado");
    return { ok: false, motivo: "indisponivel" };
  }
  if (dados.success !== true) {
    const codigos = dados["error-codes"] ?? [];
    if (codigos.includes("internal-error")) return { ok: false, motivo: "indisponivel" };
    if (codigos.includes("invalid-input-secret") || codigos.includes("missing-input-secret")) {
      logger.error("[turnstile] chave secreta recusada pela Cloudflare");
      return { ok: false, motivo: "indisponivel" };
    }
    return { ok: false, motivo: "recusado" };
  }
  // chaves de teste não devolvem action nem hostname reais (sempre example.com)
  if (ehTeste(chave)) return { ok: true };

  if (dados.action !== acao) {
    logger.error("[turnstile] token de outra ação", { esperada: acao, veio: dados.action });
    return { ok: false, motivo: "recusado" };
  }
  const permitidos = dominiosAceitos();
  if (!permitidos.length) {
    // segredo real sem domínio conhecido: configuração incompleta, fecha
    avisarUmaVez(
      "[turnstile] sem TURNSTILE_HOSTNAMES nem SITE_ORIGIN: configure os domínios aceitos",
    );
    return { ok: false, motivo: "indisponivel" };
  }
  if (!permitidos.includes(String(dados.hostname ?? "").toLowerCase())) {
    logger.error("[turnstile] domínio fora da lista", { hostname: dados.hostname });
    return { ok: false, motivo: "recusado" };
  }
  return { ok: true };
}

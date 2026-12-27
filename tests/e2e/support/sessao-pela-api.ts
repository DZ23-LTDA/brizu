/**
 * Login da equipe de teste PELA API, fora do navegador: a senha nunca passa pelo
 * Playwright, então não vai para o trace, o relatório nem os artefatos do CI.
 *
 * O pedido ao Auth do Supabase (POST /auth/v1/token?grant_type=password) é feito
 * pelo fetch do Node. Nem page.request nem o fixture `request` são usados: o
 * trace grava as chamadas deles. A sessão devolvida (tokens e usuário) entra no
 * navegador na mesma chave do localStorage em que o supabase-js do app a guarda.
 *
 * Risco aceito pelo orquestrador (2026-12-14): os TOKENS de sessão podem aparecer
 * no trace (ficam no localStorage do contexto). São de contas de teste, num
 * banco local ou descartável, e expiram; a meta é a senha.
 */
import type { Page } from "@playwright/test";

import { requireE2EEnv } from "./safety";

export type SessaoSupabase = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: Record<string, unknown>;
};

/**
 * Chave do localStorage em que o supabase-js guarda a sessão (a mesma regra do
 * supabase-js 2.x: `sb-<primeiro rótulo do host>-auth-token`). O endereço tem de
 * ser o do Supabase que o APP usa (VITE_SUPABASE_URL); no CI é o mesmo
 * E2E_SUPABASE_URL. Se não for, o app não reconhece a sessão e o login falha alto.
 */
export function chaveDaSessao(urlDoSupabase: string): string {
  return `sb-${new URL(urlDoSupabase).hostname.split(".")[0]}-auth-token`;
}

/** De quem é a sessão aberta neste navegador, para o e2e que entra pela tela. */
export async function contaDaSessao(page: Page): Promise<string> {
  const guardada = await page.evaluate(
    (chave) => window.localStorage.getItem(chave),
    chaveDaSessao(urlDoSupabase()),
  );
  const id = (JSON.parse(guardada ?? "{}") as { user?: { id?: string } }).user?.id;
  if (!id) throw new Error("não há sessão neste navegador");
  return id;
}

/** Endereço do Supabase (E2E_SUPABASE_URL), sem barra no fim. */
export function urlDoSupabase(): string {
  return requireE2EEnv("E2E_SUPABASE_URL").replace(/\/+$/, "");
}

/** Chave pública do Supabase (SUPABASE_PUBLISHABLE_KEY, a que o CI já exporta). */
export function chavePublica(): string {
  const chave =
    process.env.E2E_SUPABASE_PUBLISHABLE_KEY?.trim() ||
    process.env.SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!chave) {
    throw new Error(
      "o login pela API precisa de SUPABASE_PUBLISHABLE_KEY (ou E2E_SUPABASE_PUBLISHABLE_KEY)",
    );
  }
  return chave;
}

/**
 * Pede a sessão ao Auth com e-mail e senha. Qualquer falha sai como um erro novo,
 * com o status e o código do Auth, sem a senha (o corpo da resposta não a traz).
 */
export async function sessaoPelaApi(
  email: string,
  senha: string,
  opcoes: { url?: string; chave?: string; fetch?: typeof fetch } = {},
): Promise<SessaoSupabase> {
  const url = (opcoes.url ?? urlDoSupabase()).replace(/\/+$/, "");
  const chave = opcoes.chave ?? chavePublica();
  const buscar = opcoes.fetch ?? fetch;
  let resposta: Response;
  try {
    resposta = await buscar(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: chave },
      body: JSON.stringify({ email, password: senha }),
    });
  } catch {
    // o erro do fetch pode trazer o pedido: sai sem ele
    throw new Error(`o login pela API não chegou ao Auth (${url})`);
  }
  let corpo: Record<string, unknown> = {};
  try {
    corpo = (await resposta.json()) as Record<string, unknown>;
  } catch {
    corpo = {};
  }
  if (!resposta.ok || typeof corpo.access_token !== "string") {
    const codigo = String(corpo.error_code ?? corpo.error ?? corpo.code ?? "sem_codigo");
    throw new Error(`o login pela API falhou: ${resposta.status} ${codigo} (${email})`);
  }
  const sessao = corpo as unknown as SessaoSupabase;
  // o supabase-js usa expires_at para saber quando renovar; o Auth antigo não o manda
  if (typeof sessao.expires_at !== "number" && typeof sessao.expires_in === "number") {
    sessao.expires_at = Math.round(Date.now() / 1000) + sessao.expires_in;
  }
  return sessao;
}

/**
 * Nome da loja pela API, com a sessão de quem entrou (a mesma leitura que o app
 * faz para montar o rótulo do contexto). null se não achar ou não puder ler.
 */
export async function nomeDaLoja(
  lojaId: string,
  sessao: SessaoSupabase,
  opcoes: { url?: string; chave?: string; fetch?: typeof fetch } = {},
): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(lojaId)) return null;
  const url = (opcoes.url ?? urlDoSupabase()).replace(/\/+$/, "");
  const buscar = opcoes.fetch ?? fetch;
  try {
    const resposta = await buscar(`${url}/rest/v1/shops?id=eq.${lojaId}&select=name`, {
      headers: {
        apikey: opcoes.chave ?? chavePublica(),
        authorization: `Bearer ${sessao.access_token}`,
      },
    });
    if (!resposta.ok) return null;
    const linhas = (await resposta.json()) as Array<{ name?: unknown }>;
    return typeof linhas[0]?.name === "string" ? linhas[0].name : null;
  } catch {
    return null;
  }
}

/** Rótulo do papel como o app o mostra (ROLE_LABEL de src/hooks/use-contexts.ts). */
const ROTULO_DO_PAPEL: Record<string, string> = {
  super_admin: "Super Admin",
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  reception: "Recepção",
  professional: "Profissional",
  customer: "Cliente",
};

/**
 * O rótulo do contexto, montado como o app o monta (src/hooks/use-contexts.ts), a
 * partir da chave que ele grava em dz23.active_context_key ("tipo:papel:loja") e
 * do nome da loja. "Minha conta" para o cliente sem loja. null se não der para
 * montar (chave vazia ou estranha, loja sem nome).
 */
export function rotuloDoContexto(chave: string | null, nomeDaLojaAtiva: string | null) {
  if (!chave) return null;
  const [tipo, papel, loja] = chave.split(":");
  if (tipo === "customer" && (!loja || loja === "-")) return "Minha conta";
  const rotulo = papel ? ROTULO_DO_PAPEL[papel] : undefined;
  if (!rotulo || !nomeDaLojaAtiva) return null;
  return `${nomeDaLojaAtiva} (${rotulo})`;
}

/** O valor que o supabase-js grava no localStorage para a sessão. */
export function valorDaSessao(sessao: SessaoSupabase): string {
  return JSON.stringify(sessao);
}

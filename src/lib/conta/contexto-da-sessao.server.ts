/**
 * Quem está chamando a server function: valida o token do pedido e devolve o client com a sessão dele.
 * `aceita` abre uma exceção, e só uma: a sessão de suporte, ou a que ainda não passou pelo segundo fator.
 */
import { logger } from "@/lib/infra/logger";
import { lerAmbientePublico } from "@/lib/config/publico";
import { FALTA_SEGUNDO_FATOR, TOKEN_RECUSADO } from "@/lib/conta/erro-de-sessao";
import { estadoDaSessao, SUPORTE_NAO_PODE } from "@/lib/conta/sessao-viva";
import { getRequest } from "@tanstack/react-start/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

function isNewSupabaseApiKey(value: string): boolean {
  return value.startsWith("sb_publishable_") || value.startsWith("sb_secret_");
}

function createSupabaseFetch(supabaseKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined,
    );

    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }

    // New Supabase API keys are opaque strings, not bearer JWTs.
    if (
      isNewSupabaseApiKey(supabaseKey) &&
      headers.get("Authorization") === `Bearer ${supabaseKey}`
    ) {
      headers.delete("Authorization");
    }

    headers.set("apikey", supabaseKey);
    return fetch(input, { ...init, headers });
  };
}

export async function contextoDaSessao(aceita?: "suporte" | "sem-fator") {
  const SUPABASE_URL = lerAmbientePublico("SUPABASE_URL");
  const SUPABASE_PUBLISHABLE_KEY = lerAmbientePublico("SUPABASE_PUBLISHABLE_KEY");

  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    const missing = [
      ...(!SUPABASE_URL ? ["SUPABASE_URL"] : []),
      ...(!SUPABASE_PUBLISHABLE_KEY ? ["SUPABASE_PUBLISHABLE_KEY"] : []),
    ];
    const message = `Supabase configuration missing: ${missing.join(", ")}`;
    logger.error(`[Supabase] ${message}`);
    throw new Error(message);
  }

  const request = getRequest();

  if (!request?.headers) {
    throw new Error("Unauthorized: No request headers available");
  }

  const authHeader = request.headers.get("authorization");

  if (!authHeader) {
    throw new Error("Unauthorized: No authorization header provided");
  }

  if (!authHeader.startsWith("Bearer ")) {
    throw new Error("Unauthorized: Only Bearer tokens are supported");
  }

  const token = authHeader.replace("Bearer ", "");
  if (!token) {
    throw new Error("Unauthorized: No token provided");
  }

  if (token.split(".").length !== 3) {
    throw new Error(TOKEN_RECUSADO);
  }

  const supabase = createClient<Database>(SUPABASE_URL!, SUPABASE_PUBLISHABLE_KEY!, {
    global: {
      fetch: createSupabaseFetch(SUPABASE_PUBLISHABLE_KEY!),
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { data, error } = await supabase.auth.getClaims(token);
  // Auth fora do ar ou lento (rede, 5xx) não prova token inválido.
  if (error && (error.name === "AuthRetryableFetchError" || (error.status ?? 0) >= 500)) {
    throw new Error("Unavailable: auth service");
  }
  if (error || !data?.claims) {
    throw new Error(TOKEN_RECUSADO);
  }

  if (!data.claims.sub) {
    throw new Error("Unauthorized: No user ID found in token");
  }

  // sessão apagada (sair, desarme) não vale, mesmo com a assinatura boa (R18)
  const sessao = await estadoDaSessao(supabase, data.claims);
  if (sessao === "indisponivel") {
    throw new Error("Unavailable: auth service");
  }
  if (sessao === "encerrada") {
    throw new Error(TOKEN_RECUSADO);
  }

  if (sessao === "suporte" && aceita !== "suporte") {
    throw new Error(SUPORTE_NAO_PODE);
  }

  if (sessao === "falta_fator" && aceita !== "sem-fator") {
    throw new Error(FALTA_SEGUNDO_FATOR);
  }

  return {
    supabase,
    userId: data.claims.sub,
    claims: data.claims,
    faltaFator: sessao === "falta_fator",
    emSuporte: sessao === "suporte",
  };
}

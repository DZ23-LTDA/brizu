/**
 * Para a rota HTTP que confere o token por conta própria (sem requireApiAuth): o suporte vê, não age pela pessoa (item 1.165),
 * e quem só tem a senha de uma conta com segundo fator é recusado pedindo o código.
 * Só depois de o Auth ter aceitado o token: aqui o conteúdo dele é lido sem conferir a assinatura.
 */
import { createClient } from "@supabase/supabase-js";
import { lerAmbientePublico } from "@/lib/config/publico";
import { estadoDaSessao, SUPORTE_NAO_PODE } from "@/lib/conta/sessao-viva";
import type { Database } from "@/integrations/supabase/types";

export type SessaoDoBearer = "livre" | "suporte" | "falta_fator" | "encerrada" | "indisponivel";

export async function sessaoDoBearer(token: string): Promise<SessaoDoBearer> {
  let claims: { session_id?: unknown } | null = null;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    // sem conteúdo legível não há session_id: a mesma regra de estadoDaSessao
  }
  if (!claims?.session_id) return "livre";

  const url = lerAmbientePublico("SUPABASE_URL");
  const chave = lerAmbientePublico("SUPABASE_PUBLISHABLE_KEY");
  if (!url || !chave) return "indisponivel";
  const supabase = createClient<Database>(url, chave, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
  const estado = await estadoDaSessao(supabase, claims);
  return estado === "viva" ? "livre" : estado;
}

/** A resposta que as rotas dão à sessão aberta pelo suporte. */
export const recusaDoSuporte = () =>
  Response.json({ ok: false, code: SUPORTE_NAO_PODE.toUpperCase() }, { status: 403 });

/** A resposta que as rotas dão à sessão que ainda deve o segundo fator: a tela leva a pessoa para digitar o código. */
export const recusaDoSegundoFator = () =>
  Response.json({ ok: false, code: "SECOND_FACTOR_REQUIRED" }, { status: 401 });

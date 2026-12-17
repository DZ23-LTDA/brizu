import { lerAmbiente } from "@/lib/config/ambiente.server";
import { createServerFn } from "@tanstack/react-start";

/**
 * O navegador pergunta ao SERVIDOR se o "não sou robô" está ligado e qual a
 * chave do site. Uma fonte só de verdade: o widget aparece exatamente quando o
 * token é exigido (nunca um sem o outro, o que travaria o login e o
 * agendamento ou deixaria a proteção só na aparência).
 * - chave: o servidor do Brizu exige o token (agendamento, código por WhatsApp).
 * - supabase: login, cadastro e senha por e-mail também exigem, porque o
 *   captcha do Supabase Auth foi ligado com o mesmo widget (TURNSTILE_SUPABASE).
 */
export const obterConfigTurnstile = createServerFn({ method: "GET" }).handler(async () => {
  const { configTurnstile } = await import("@/lib/conta/turnstile.server");
  const c = configTurnstile();
  // invalida: a tela segue exigindo (mostra o aviso), como o servidor
  return {
    chave: c.ativo ? c.chaveDoSite : null,
    supabase: c.ativo && c.supabase,
    invalida: c.estado === "invalida",
    supabaseDeclarado: lerAmbiente("TURNSTILE_SUPABASE")?.trim() === "1",
  };
});

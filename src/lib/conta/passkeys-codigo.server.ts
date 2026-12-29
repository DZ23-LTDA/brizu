/**
 * Código no e-mail para cadastrar passkey (R111, decisão do orquestrador em
 * 2026-12-14). O cadastro cria uma chave de entrada PERMANENTE: não pode valer
 * só com o token de sessão (quem rouba o token logo depois do login teria o
 * mesmo "login recente"). O GoTrue manda um código ao e-mail da conta e o
 * SERVIDOR confere o código com o GoTrue antes de abrir o desafio WebAuthn.
 * Uso único, prazo e limite de tentativas: do GoTrue (OTP de e-mail) e do
 * limitador do servidor (passkeys.functions.ts).
 *
 * Cliente de auth DESCARTÁVEL, sem sessão guardada: verifyOtp devolve uma
 * sessão, e ela nunca pode ficar no cliente admin (as consultas seguintes
 * passariam a usar o token do usuário). A sessão criada pela conferência é
 * revogada na hora (POST /logout?scope=local com o JWT dela: o refresh token
 * deixa de valer; falha fica no log); o JWT de acesso nunca sai do servidor e
 * expira sozinho.
 */
import { createClient } from "@supabase/supabase-js";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { conteudoDoToken } from "@/lib/conta/login-recente";
import { logger } from "@/lib/infra/logger";

function clienteDeAuthDescartavel() {
  const url = lerAmbiente("SUPABASE_URL");
  const chave = lerAmbiente("SUPABASE_SERVICE_ROLE_KEY") || lerAmbiente("SB_SERVICE_ROLE_KEY");
  if (!url || !chave) throw new Error("Supabase sem configuração");
  const opaca = chave.startsWith("sb_publishable_") || chave.startsWith("sb_secret_");
  return createClient(url, chave, {
    global: {
      // chaves novas são opacas: vão só no apikey, nunca como Bearer
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        if (opaca && headers.get("Authorization") === `Bearer ${chave}`) {
          headers.delete("Authorization");
        }
        headers.set("apikey", chave);
        return fetch(input, { ...init, headers });
      },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

/**
 * Abre a sessão de quem provou a chave de acesso e grava, antes de entregar os tokens, que ela passou pelos dois fatores.
 * Sem o registro não há entrega: a sessão é encerrada, e a pessoa tenta de novo.
 */
export async function abrirSessaoDaChave(
  tokenHash: string,
  userId: string,
): Promise<{ access_token: string; refresh_token: string } | null> {
  const { data, error } = await clienteDeAuthDescartavel().auth.verifyOtp({
    token_hash: tokenHash,
    type: "magiclink",
  });
  if (error || !data.session || data.user?.id !== userId) {
    logger.error("[passkeys] o Auth não abriu a sessão da chave", { codigo: error?.code });
    return null;
  }
  const { access_token, refresh_token } = data.session;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: gravou, error: erroDoRegistro } = await supabaseAdmin.rpc(
    "brizu_sessao_por_chave",
    {
      _user_id: userId,
      _sessao: String(conteudoDoToken(access_token).session_id ?? ""),
    },
  );
  if (erroDoRegistro || !gravou) {
    logger.error("[passkeys] a sessão da chave ficou sem registro", {
      codigo: erroDoRegistro?.code,
    });
    await supabaseAdmin.auth.admin.signOut(access_token, "local").catch(() => undefined);
    return null;
  }
  return { access_token, refresh_token };
}

/**
 * Pede ao GoTrue o envio do código ao e-mail (sem criar conta).
 * "limite" = o GoTrue recusou por excesso de pedidos (429); "falha" = não
 * enviou (SMTP fora ou erro), e o cadastro fica indisponível.
 */
export async function enviarCodigoDaPasskey(
  email: string,
): Promise<"enviado" | "limite" | "falha"> {
  try {
    const { error } = await clienteDeAuthDescartavel().auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false },
    });
    if (!error) return "enviado";
    if (error.status === 429) return "limite";
    logger.warn("[passkeys] o GoTrue não enviou o código", { status: error.status });
    return "falha";
  } catch {
    return "falha";
  }
}

/**
 * Confere o código com o GoTrue. Só vale se o código for desta conta (o
 * usuário devolvido é o mesmo de quem chama). "limite" = o GoTrue recusou por
 * excesso de tentativas (429); "invalido" = código errado, vencido, já usado
 * ou de outra conta; "falha" = o GoTrue ou o banco não respondeu (5xx, rede). O código certo é registrado antes: sem isso, a
 * conferência contaria como link do e-mail aberto e tiraria da conta a própria pessoa que está digitando (20261124003577).
 * A sessão que a conferência cria é revogada na hora
 * (signOut local = esta sessão; o JWT de acesso nunca sai do servidor e
 * expira sozinho).
 */
export async function conferirCodigoDaPasskey(
  email: string,
  codigo: string,
  userId: string,
): Promise<"valido" | "invalido" | "limite" | "falha"> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const registro = await supabaseAdmin.rpc("brizu_registrar_codigo_do_servidor", {
      _user_id: userId,
      _codigo: codigo,
    });
    if (registro.error) {
      logger.error("[passkeys] o código ficou sem registro e não foi usado", {
        codigo: registro.error.code,
      });
      return "falha";
    }
    if (!registro.data) return "invalido";
    const { data, error } = await clienteDeAuthDescartavel().auth.verifyOtp({
      email,
      token: codigo,
      type: "email",
    });
    if (error?.status === 429) return "limite";
    // 4xx = código errado, vencido ou já usado; o resto é falha do GoTrue
    if (error && (error.status === undefined || error.status >= 500)) {
      logger.warn("[passkeys] o GoTrue não conferiu o código", { status: error.status });
      return "falha";
    }
    if (error || !data.user) return "invalido";
    if (data.session?.access_token) {
      // signOut do admin devolve { error } (não lança) quando o Auth recusa
      const saida = await supabaseAdmin.auth.admin
        .signOut(data.session.access_token, "local")
        .catch((e: unknown) => ({ error: e }));
      if (saida.error) {
        logger.warn("[passkeys] não revoguei a sessão criada pela conferência do código");
      }
      // esta sessão não é entrada de ninguém: tira da fila o aviso de aparelho novo (20261124003434)
      const sessao = conteudoDoToken(data.session.access_token).session_id;
      if (data.user.id === userId && typeof sessao === "string") {
        const { error: erroAviso } = await supabaseAdmin.rpc("brizu_sessao_da_conferencia", {
          _sessao: sessao,
        });
        if (erroAviso) logger.warn("[passkeys] o aviso de entrada da conferência ficou na fila");
      }
    }
    return data.user.id === userId ? "valido" : "invalido";
  } catch {
    return "falha";
  }
}

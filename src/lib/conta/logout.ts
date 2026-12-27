import { emSuporte, limparAbaDoSuporte } from "@/lib/conta/aba-do-suporte";
import { esquecerConvite } from "@/lib/loja/convite-guardado";

type LogoutResult = { error: unknown | null };

export async function logoutWithLocalCleanup({
  signOut,
  clearLocalState,
}: {
  signOut: () => Promise<LogoutResult>;
  clearLocalState: () => void;
}): Promise<{ ok: boolean }> {
  // na aba do suporte, "Sair" encerra só o acesso do suporte: os avisos e a sessão deste aparelho são de quem abriu
  if (emSuporte()) {
    const { sairDoSuporte } = await import("@/lib/plataforma/suporte-na-conta.functions");
    try {
      await sairDoSuporte();
    } catch {
      // acesso que já terminou não deixa nada para encerrar: só falta soltar a aba
      if (!(await suporteTerminou())) return { ok: false };
    }
    limparAbaDoSuporte();
    clearLocalState();
    return { ok: true };
  }
  let failed = false;
  // aparelho compartilhado: os convites guardados eram de quem saiu
  esquecerConvite("equipe");
  esquecerConvite("posse");
  // navegador: desfaz as notificações deste aparelho ANTES de sair (ainda com a
  // sessão válida para remover a linha no servidor). Senão, num computador
  // compartilhado, quem entrar depois receberia os avisos de quem saiu
  if (!(await desativarPushDoNavegador())) failed = true;
  // app nativo: desativa os tokens do aparelho NO SERVIDOR antes de sair
  if (!(await desativarTokensNativosNoServidor())) failed = true;
  try {
    const result = await signOut();
    if (result.error) failed = true;
  } catch {
    failed = true;
  }

  try {
    clearLocalState();
  } catch {
    failed = true;
  }

  // app nativo: apaga os segredos do aparelho e o registro de push, senão o
  // próximo usuário do aparelho herdaria o que ficou (na web é só um no-op).
  // Qualquer etapa que falhe torna o logout "não confirmado".
  if (!(await limparAparelhoNativo())) failed = true;

  return { ok: !failed };
}

/** O banco diz que o acesso acabou: recusa o token (401) ou não acha acesso aberto. Sem resposta, não se afirma nada. */
async function suporteTerminou(): Promise<boolean> {
  try {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data, error, status } = await supabase.rpc("brizu_suporte_situacao").maybeSingle();
    return error ? status === 401 : !data;
  } catch {
    return false;
  }
}

async function desativarTokensNativosNoServidor(): Promise<boolean> {
  try {
    const { platform } = await import("@/lib/mobile/plataforma");
    if ((await platform()) === "web") return true;
    const { supabase } = await import("@/integrations/supabase/client");
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    const usuarioId = data.session?.user?.id;
    if (!accessToken || !usuarioId) return false;
    const { desativarTokensNoServidor } = await import("@/lib/mobile/native-push");
    // prazo total da fase de rede do app nativo: o "Sair" não fica preso
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<boolean>((resolver) => {
      relogio = setTimeout(() => resolver(false), PRAZO_TOKENS_NATIVOS_MS);
    });
    try {
      return await Promise.race([desativarTokensNoServidor(accessToken, usuarioId), prazo]);
    } finally {
      clearTimeout(relogio);
    }
  } catch {
    return false;
  }
}

/** Tempo máximo da desativação dos tokens nativos no servidor durante o "Sair". */
const PRAZO_TOKENS_NATIVOS_MS = 25_000;

/** Tempo máximo que a desativação do push pode segurar o "Sair". */
const PRAZO_PUSH_NO_LOGOUT_MS = 5_000;

async function desativarPushDoNavegador(): Promise<boolean> {
  try {
    const { disablePush, isPushSupported } = await import("@/lib/infra/push-client");
    if (!isPushSupported()) return true;
    // servidor lento ou outra aba segurando a fila não podem prender o logout:
    // passado o prazo, conta como não confirmado e a saída segue
    let relogio: ReturnType<typeof setTimeout> | undefined;
    const prazo = new Promise<{ ok: false }>((resolver) => {
      relogio = setTimeout(() => resolver({ ok: false }), PRAZO_PUSH_NO_LOGOUT_MS);
    });
    try {
      const r = await Promise.race([disablePush(), prazo]);
      // desativado no aparelho, mas a remoção no servidor ficou pendente: o
      // aparelho já não recebe, porém o logout não se dá por confirmado
      if (r.ok) return !("pendenteNoServidor" in r && r.pendenteNoServidor);
      // prazo esgotado ou falha: desliga no aparelho mesmo assim, ANTES de sair
      // (a remoção no servidor fica guardada e é concluída depois); o logout
      // segue "não confirmado"
      const { desligarNoAparelho } = await import("@/lib/infra/push-client");
      await desligarNoAparelho();
      return false;
    } finally {
      clearTimeout(relogio);
    }
  } catch {
    return false;
  }
}

/**
 * Limpeza do app nativo no logout, sem engolir falhas. (A `nativeLogoutCleanup`
 * da ponte nativa é arquivo compartilhado, idêntico ao do outro repositório, e
 * ignora erros; por isso a sequência fica aqui.)
 */
async function limparAparelhoNativo(): Promise<boolean> {
  let ok = true;
  try {
    // invalida qualquer registro de push em andamento ANTES de tudo
    const { marcarPushNativoComoNaoRegistrado } = await import("@/lib/mobile/native-push");
    marcarPushNativoComoNaoRegistrado();
  } catch {
    ok = false;
  }
  let nativo = false;
  try {
    const { platform } = await import("@/lib/mobile/plataforma");
    nativo = (await platform()) !== "web";
  } catch {
    return false;
  }
  if (!nativo) return ok;
  try {
    const { PushNotifications } = await import("@capacitor/push-notifications");
    // etapas separadas: a falha ao remover os ouvintes não pode impedir o
    // unregister, que é o que invalida o token no provedor (FCM/APNs)
    try {
      await PushNotifications.removeAllListeners();
    } catch {
      ok = false;
    }
    await PushNotifications.unregister();
  } catch {
    ok = false;
  }
  return ok;
}

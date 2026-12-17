/**
 * Sessão de quem agenda no /agendar (hidratação, fatia 3).
 *
 * O cliente do Supabase chega DEPOIS da primeira tela (client-sob-demanda): a
 * escolha do serviço não espera por ele. Corridas tratadas:
 * - saiu da tela antes de o cliente chegar: não assina nem lê nada;
 * - saiu depois: a assinatura de onAuthStateChange é cancelada;
 * - login ou saída enquanto a leitura inicial (getSession) está pendente: o
 *   evento é mais novo e a leitura atrasada não o desfaz;
 * - o cliente ou a leitura demoram: depois de PRAZO_DA_LEITURA_MS a tela já
 *   segue (authResolved), e o que chegar depois ainda vale;
 * - o pedaço do cliente não baixou, ou a leitura falhou: segue como visitante,
 *   com aviso no log, sem apagar um usuário que a tela já conhecia (uma
 *   releitura que falha não tira ninguém da conta; só SIGNED_OUT tira).
 */
import { useEffect, useState } from "react";
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { logger } from "@/lib/infra/logger";

/** Quanto a tela espera cliente + leitura da sessão antes de seguir sem ela. */
export const PRAZO_DA_LEITURA_MS = 5_000;

export type UsuarioDaSessao = { id: string; email: string | null };

type ComUsuario = { user?: { id: string; email?: string | null } | null } | null | undefined;

const usuarioDe = (sessao: ComUsuario): UsuarioDaSessao | null =>
  sessao?.user ? { id: sessao.user.id, email: sessao.user.email ?? null } : null;

/**
 * `aoEntrar` roda quando a pessoa está logada ao chegar ou acaba de entrar
 * (leva o rascunho para a confirmação). Trocar `aoEntrar` assina de novo, como
 * o efeito antigo fazia ao mudar loja, dias fechados ou fuso.
 */
export function useSessaoDoAgendar(aoEntrar: () => void) {
  const [authResolved, setAuthResolved] = useState(false);
  const [authedUser, setAuthedUser] = useState<UsuarioDaSessao | null>(null);

  useEffect(() => {
    let cancelled = false;
    let pararDeOuvir: (() => void) | null = null;
    // a tela não espera mais que o prazo; o que chegar depois ainda vale
    const prazo = setTimeout(() => {
      if (!cancelled) setAuthResolved(true);
    }, PRAZO_DA_LEITURA_MS);

    void (async () => {
      let supabase: Awaited<ReturnType<typeof carregarSupabase>>;
      try {
        supabase = await carregarSupabase();
      } catch (erro) {
        logger.warn("[agendar] cliente do Supabase não carregou; seguindo sem sessão", erro);
        if (!cancelled) setAuthResolved(true);
        return;
      }
      if (cancelled) return;

      let eventoMaisNovo = false;
      try {
        const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
          if (event !== "SIGNED_IN" && event !== "SIGNED_OUT" && event !== "USER_UPDATED") return;
          eventoMaisNovo = true;
          setAuthedUser(usuarioDe(session));
          if (event === "SIGNED_IN") aoEntrar();
        });
        pararDeOuvir = () => sub.subscription.unsubscribe();
        const { data, error } = await supabase.auth.getSession();
        if (cancelled) return;
        setAuthResolved(true);
        // leitura com erro não decide nada: fica o que a tela já sabia
        if (error) {
          logger.warn("[agendar] sessão não lida; seguindo com o que já se sabia", error);
          return;
        }
        if (eventoMaisNovo) return;
        setAuthedUser(usuarioDe(data.session));
        if (data.session?.user) aoEntrar();
      } catch (erro) {
        // armazenamento do navegador indisponível, por exemplo
        logger.warn("[agendar] sessão não lida; seguindo com o que já se sabia", erro);
        if (!cancelled) setAuthResolved(true);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(prazo);
      pararDeOuvir?.();
    };
  }, [aoEntrar]);

  return { authResolved, authedUser };
}

import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  initNativeBridge,
  stopNativeBridge,
  type ResultadoDaSessao,
} from "@/lib/mobile/native-bridge";
import { confirmarSessaoComPrazo } from "@/lib/conta/erro-de-sessao";
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import { logger } from "@/lib/infra/logger";

/**
 * Liga a ponte nativa ao ciclo de vida da aplicação.
 *
 * ARQUIVO COMPARTILHADO na estrutura; a lista de hosts é de cada produto.
 *
 * Sem este componente os plugins do Capacitor ficavam instalados e nunca
 * chamados: deep link não navegava, o botão voltar do Android saía do app no
 * meio de um fluxo, e a splash dependia só do cronômetro. Na web é no-op.
 */
export function NativeShell({ allowedHosts }: { allowedHosts: string[] }) {
  const navigate = useNavigate();

  useEffect(() => {
    void initNativeBridge({
      allowedHosts,
      navigate: (path) => void navigate({ to: path, replace: false }),
      /*
       * Autorização é sempre revalidada contra o servidor. Abrir uma tela
       * autenticada por deep link só porque existe token no aparelho seria
       * confiar no cliente — e um link recebido por notificação vem de fora.
       */
      revalidateSession: async (): Promise<ResultadoDaSessao> => {
        // só "ok" libera a área protegida; sessão recusada ou rede caída leva ao
        // login, e a rede caída avisa que não deu para confirmar a sessão (R101)
        try {
          // o prazo cobre o carregamento do cliente e o getUser
          return await confirmarSessaoComPrazo(async (expirou) => {
            const supabase = await carregarSupabase();
            // carregou depois do prazo: a decisão já foi "sem-conexao", não consulta mais
            if (expirou()) throw new Error("prazo");
            return supabase.auth.getUser();
          });
        } catch (erro) {
          logger.warn("[native-shell] sessão não revalidada", erro);
          return "sem-conexao";
        }
      },
    });

    return () => stopNativeBridge();
  }, [allowedHosts, navigate]);

  return null;
}

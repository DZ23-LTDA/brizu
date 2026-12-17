import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { initNativeBridge, stopNativeBridge } from "@/lib/mobile/native-bridge";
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
      revalidateSession: async () => {
        // rede caiu: a revalidação fica para a próxima vez, sem rejeição solta
        // (a ponte nativa navega do mesmo jeito e o servidor continua a autoridade)
        try {
          const supabase = await carregarSupabase();
          await supabase.auth.getUser();
        } catch (erro) {
          logger.warn("[native-shell] sessão não revalidada", erro);
        }
      },
    });

    return () => stopNativeBridge();
  }, [allowedHosts, navigate]);

  return null;
}

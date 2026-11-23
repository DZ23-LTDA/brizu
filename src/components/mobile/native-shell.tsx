import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { initNativeBridge, stopNativeBridge } from "@/lib/mobile/native-bridge";
import { supabase } from "@/integrations/supabase/client";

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
        await supabase.auth.getUser();
      },
    });

    return () => stopNativeBridge();
  }, [allowedHosts, navigate]);

  return null;
}

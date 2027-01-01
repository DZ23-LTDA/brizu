import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast, useSonner } from "sonner";

import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";
import { telaDoPlano } from "@/lib/infra/app-nativo";

/**
 * Com o plano vencido, a recusa chega por dezenas de telas com a mesma frase. Para quem escolhe o plano, o aviso ganha o
 * botão que resolve; a equipe lê só a frase, que diz quem regulariza.
 */
export default function RegularizarNosAvisos() {
  const { toasts } = useSonner();
  const navegar = useNavigate();
  useEffect(() => {
    const destino = telaDoPlano();
    for (const aviso of toasts) {
      if (aviso.title !== AVISO_CONTA_SO_LEITURA || aviso.action) continue;
      toast.error(AVISO_CONTA_SO_LEITURA, {
        id: aviso.id,
        action: {
          label: destino === "/planos" ? "Regularizar plano" : "Ver assinatura",
          onClick: () => void navegar({ to: destino }),
        },
      });
    }
  }, [toasts, navegar]);
  return null;
}

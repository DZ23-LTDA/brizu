import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast, useSonner } from "sonner";

import { AVISO_CONTA_SO_LEITURA } from "@/lib/comum/mensagem-de-erro";

/**
 * Com o plano vencido, a recusa chega por dezenas de telas com a mesma frase. Para quem escolhe o plano, o aviso ganha o
 * botão que resolve; a equipe lê só a frase, que diz quem regulariza.
 */
export default function RegularizarNosAvisos() {
  const { toasts } = useSonner();
  const navegar = useNavigate();
  useEffect(() => {
    for (const aviso of toasts) {
      if (aviso.title !== AVISO_CONTA_SO_LEITURA || aviso.action) continue;
      toast.error(AVISO_CONTA_SO_LEITURA, {
        id: aviso.id,
        action: { label: "Regularizar plano", onClick: () => void navegar({ to: "/planos" }) },
      });
    }
  }, [toasts, navegar]);
  return null;
}

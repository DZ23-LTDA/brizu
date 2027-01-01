import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Loader2, Receipt } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { abrirComandaDoAtendimento } from "@/lib/financeiro/abrir-comanda";

/**
 * "Abrir comanda" de um atendimento (Hoje e detalhe da Agenda): abre a comanda dele, ou a que já está
 * aberta, e leva para Comandas com ela selecionada.
 */
export function AbrirComanda({
  shopId,
  appointmentId,
  descricao,
  onFaltaValorFinal,
}: {
  shopId: string;
  appointmentId: string;
  /** de quem é o atendimento, para o nome acessível ("Ana às 10:00") */
  descricao: string;
  /** serviço "a partir de" ou "a combinar": a tela pede o valor final antes */
  onFaltaValorFinal: (appointmentId: string) => void;
}) {
  const navegar = useNavigate();
  const [abrindo, setAbrindo] = useState(false);

  async function abrir() {
    setAbrindo(true);
    try {
      const r = await abrirComandaDoAtendimento(shopId, appointmentId);
      if (!r.ok) {
        if (r.faltaValorFinal) onFaltaValorFinal(appointmentId);
        else toast.error(r.mensagem);
        return;
      }
      if (r.situacao === "ja_fechada") {
        toast.info(
          "A comanda deste atendimento já foi fechada. Ela está em Comandas, na aba das fechadas.",
        );
        return;
      }
      await navegar({ to: "/admin/comandas", search: { comanda: r.comandaId } });
    } finally {
      setAbrindo(false);
    }
  }

  return (
    <Button
      variant="outline"
      onClick={() => void abrir()}
      disabled={abrindo}
      aria-label={`Abrir comanda de ${descricao}`}
    >
      {abrindo ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : (
        <Receipt className="h-4 w-4" aria-hidden="true" />
      )}
      Abrir comanda
    </Button>
  );
}

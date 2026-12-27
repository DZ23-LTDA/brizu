import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";

import type { PainelNoCelular } from "./colunas-no-celular";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** F11: barra do celular com conversa aberta: voltar à lista e trocar conversa/ficha. */
export function BarraConversaNoCelular({
  nome,
  painel,
  podeVerFicha,
  onVoltar,
  onTrocarPainel,
}: {
  nome: string;
  painel: PainelNoCelular;
  podeVerFicha: boolean;
  onVoltar: () => void;
  onTrocarPainel: (painel: PainelNoCelular) => void;
}) {
  const doRamo = useTextoDoRamo();
  const vendoFicha = podeVerFicha && painel === "ficha";
  return (
    <div
      className="lg:hidden flex items-center gap-2 shrink-0"
      data-testid="barra-conversa-celular"
    >
      <Button variant="outline" size="sm" onClick={onVoltar}>
        <ArrowLeft className="h-4 w-4 mr-1" aria-hidden="true" />
        Voltar às conversas
      </Button>
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{nome}</span>
      {podeVerFicha && (
        // rótulo de ação ("para onde vai"), sem aria-pressed: o leitor de tela
        // não mistura o estado com o nome do botão
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onTrocarPainel(vendoFicha ? "conversa" : "ficha")}
        >
          {vendoFicha ? "Ver conversa" : doRamo("Ficha do cliente")}
        </Button>
      )}
    </div>
  );
}

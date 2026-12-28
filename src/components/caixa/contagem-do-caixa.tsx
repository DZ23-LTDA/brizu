import { Label } from "@/components/ui/label";
import { CampoDeReais } from "@/components/campo-de-reais";

/** O campo da contagem às cegas: trava depois de conferido. */
export function CampoDaContagem({
  valor,
  onValor,
  travado,
}: {
  valor: string;
  onValor: (v: string) => void;
  travado: boolean;
}) {
  return (
    <div>
      <Label htmlFor="caixa-contagem">Valor contado (R$)</Label>
      <CampoDeReais
        id="caixa-contagem"
        value={valor}
        onValueChange={onValor}
        dicaQuandoVazio="Digite o valor contado no caixa."
        readOnly={travado}
        autoFocus
      />
    </div>
  );
}

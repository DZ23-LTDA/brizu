import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AVISO_DE_QUEM_VE } from "@/lib/loja/indicacao-entre-estabelecimentos";

/** O código de quem indicou, ao criar o estabelecimento. Vazio: ninguém indicou. */
export function CampoDeIndicacao(p: { codigo: string; aoMudar: (codigo: string) => void }) {
  return (
    <div className="space-y-2">
      <Label htmlFor="comecar-indicacao">Código de quem indicou (opcional)</Label>
      <Input
        id="comecar-indicacao"
        value={p.codigo}
        onChange={(e) => p.aoMudar(e.target.value)}
        autoComplete="off"
        autoCapitalize="characters"
        maxLength={20}
        aria-describedby="comecar-indicacao-aviso"
        data-testid="comecar-indicacao"
      />
      <p id="comecar-indicacao-aviso" className="text-xs text-muted-foreground">
        {AVISO_DE_QUEM_VE} Se ninguém indicou, deixe em branco.
      </p>
    </div>
  );
}

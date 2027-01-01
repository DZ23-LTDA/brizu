import { useState } from "react";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/** Só para a dona e a sócia: a recepção vende pacote ou não. */
export function RecepcaoVendePacote({
  ligada,
  onMudar,
}: {
  ligada: boolean;
  onMudar: (nova: boolean) => Promise<void>;
}) {
  const [salvando, setSalvando] = useState(false);

  async function mudar(nova: boolean) {
    setSalvando(true);
    try {
      await onMudar(nova);
      toast.success(
        nova ? "A recepção pode vender pacotes." : "A recepção não vende mais pacotes.",
      );
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível mudar. Tente de novo."));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Card className="flex items-center justify-between gap-4 p-4">
      <div className="space-y-1">
        <Label htmlFor="recepcao-vende-pacote">A recepção vende pacotes</Label>
        <p id="recepcao-vende-pacote-ajuda" className="text-sm text-muted-foreground">
          Só pelo preço do catálogo. Mudar o preço, dar cortesia e cancelar continuam com a gestão.
        </p>
      </div>
      <Switch
        id="recepcao-vende-pacote"
        aria-describedby="recepcao-vende-pacote-ajuda"
        checked={ligada}
        disabled={salvando}
        onCheckedChange={(nova) => void mudar(nova)}
      />
    </Card>
  );
}

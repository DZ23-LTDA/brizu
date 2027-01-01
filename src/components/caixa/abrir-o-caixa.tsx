import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { abrirCaixa } from "@/lib/financeiro/caixa-acoes";
import { AVISO_FORMATO_REAIS, centavosDoCampo } from "@/lib/financeiro/dinheiro";

/** Abrir o caixa: na tela do Caixa e na comanda recebida em dinheiro com ele fechado. */
export function AbrirOCaixa({
  open,
  onOpenChange,
  shopId,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  shopId: string;
  onSaved: () => void;
}) {
  // começa VAZIO: abrir sem digitar não grava R$ 0,00 (caixa sem troco é "0,00", escrito)
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  // vazio não vira R$ 0,00 adivinhado (caixa vazio é "0,00", escrito) e o ambíguo não grava
  const aberturaCents = centavosDoCampo(amount);
  const aberturaValida = aberturaCents !== null && Number.isFinite(aberturaCents);

  async function submit() {
    if (!aberturaValida) {
      toast.error(
        aberturaCents === null
          ? "Informe o valor de abertura (0,00 se o caixa abre vazio)."
          : AVISO_FORMATO_REAIS,
      );
      return;
    }
    setSaving(true);
    const cents = aberturaCents;
    const r = await abrirCaixa(shopId, cents, notes);
    setSaving(false);
    if (!r.ok) {
      toast.error(r.mensagem);
      if (!r.atualizar) return;
      onOpenChange(false);
      onSaved();
      return;
    }
    toast.success("Caixa aberto");
    setAmount("");
    setNotes("");
    onOpenChange(false);
    onSaved();
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Abrir caixa</DialogTitle>
          <DialogDescription>Informe o valor inicial em caixa.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="caixa-abertura">Valor de abertura (R$)</Label>
            <CampoDeReais
              id="caixa-abertura"
              value={amount}
              onValueChange={setAmount}
              dicaQuandoVazio="Digite o valor em caixa (0,00 se abre sem troco)."
            />
          </div>
          <div>
            <Label htmlFor="caixa-abertura-obs">Observações</Label>
            <Textarea
              id="caixa-abertura-obs"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={submit} disabled={saving || !aberturaValida}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Abrir
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

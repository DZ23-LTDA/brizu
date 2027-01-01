import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { FormaDePagamento } from "@/components/clube/forma-de-pagamento";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { receberClube, type Assinante } from "@/lib/financeiro/clube";
import type { FormaDePagamentoDoPacote } from "@/lib/financeiro/metodo-pagamento";
import { rotuloDia } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export function ReceberClube({
  assinante,
  onFechar,
  onMudou,
}: {
  assinante: Assinante;
  onFechar: () => void;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [forma, setForma] = useState<FormaDePagamentoDoPacote | "">("");
  const [salvando, setSalvando] = useState(false);

  async function receber() {
    if (!forma || salvando) return;
    const nome = `brizu:clube-receber:${assinante.id}`;
    setSalvando(true);
    try {
      const r = await receberClube({
        assinatura: assinante.id,
        forma,
        pagoAte: assinante.pago_ate,
        pedido: chaveDoEnvioGuardada(nome, JSON.stringify([assinante.pago_ate, forma])),
      });
      esquecerChaveDoEnvio(nome);
      if (r.ok) toast.success("Recebido. O pagamento está no financeiro.");
      else toast.error(r.aviso);
      onMudou();
      onFechar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      setSalvando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Receber o próximo período</DialogTitle>
          <DialogDescription>
            {assinante.plano}, de {assinante.cliente}: {formatCents(assinante.preco_centavos)} pelo
            período que começa em{" "}
            {rotuloDia(assinante.pago_ate, { day: "2-digit", month: "2-digit" })}.
          </DialogDescription>
        </DialogHeader>
        <FormaDePagamento
          id="clube-forma-recebi"
          rotulo={doRamo("Como o cliente pagou?")}
          valor={forma}
          onEscolher={setForma}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>
            Voltar
          </Button>
          <Button onClick={() => void receber()} disabled={!forma || salvando}>
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Recebi {formatCents(assinante.preco_centavos)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

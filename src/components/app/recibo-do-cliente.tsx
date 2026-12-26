/** Botão "Recibo do atendimento" no histórico do cliente, com o recibo em janela. */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ReceiptText } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ReciboImpresso } from "@/components/comandas/recibo-impresso";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { lerMeuRecibo } from "@/lib/cliente/recibo";

export function ReciboDoCliente({ agendamentoId }: { agendamentoId: string }) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2 mr-2 any-pointer-coarse:min-h-11"
        onClick={() => setAberto(true)}
      >
        <ReceiptText className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Recibo do atendimento</span>
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Recibo do atendimento</DialogTitle>
            <DialogDescription>Guarde, imprima ou salve em PDF.</DialogDescription>
          </DialogHeader>
          {aberto ? <Conteudo agendamentoId={agendamentoId} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Conteudo({ agendamentoId }: { agendamentoId: string }) {
  const leitura = useQuery({
    queryKey: ["meu-recibo", agendamentoId],
    // a situação muda (devolução): nunca mostra a leitura guardada de antes
    gcTime: 0,
    queryFn: async () => ({
      recibo: await lerMeuRecibo(agendamentoId),
      emitidoEm: new Date().toISOString(),
    }),
  });
  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar o recibo agora."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Montando o recibo…
      </p>
    );
  }
  const { recibo, emitidoEm } = leitura.data;
  if (!recibo) {
    return (
      <p className="text-sm text-muted-foreground">
        Não encontramos o recibo deste atendimento. Peça ao estabelecimento.
      </p>
    );
  }
  return <ReciboImpresso {...recibo} emitidoEm={emitidoEm} />;
}

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { FormasRecebidas } from "@/components/comandas/formas-recebidas";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  corrigirFormasDoPacote,
  lerPagamentoDoPacote,
  POR_QUE_NAO_CORRIGE_PACOTE,
} from "@/lib/financeiro/formas-do-pacote";

/** Como o pacote foi pago, e "Corrigir a forma" (migração 20261124003494). */
export function PagamentoDoPacote({
  pacote,
  fuso,
  onFechar,
}: {
  pacote: { id: string; nome: string; cliente: string };
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  onFechar: () => void;
}) {
  const qc = useQueryClient();
  const chaveDoCache = ["pagamento-do-pacote", pacote.id];
  const leitura = useQuery({
    queryKey: chaveDoCache,
    queryFn: () => lerPagamentoDoPacote(pacote.id),
  });
  return (
    <Dialog open onOpenChange={(v) => !v && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pagamento do pacote</DialogTitle>
          <DialogDescription>
            {pacote.nome}, de {pacote.cliente}
          </DialogDescription>
        </DialogHeader>
        {leitura.isError ? (
          <AvisoDeErro
            mensagem="Não foi possível ler o pagamento."
            onTentar={() => void leitura.refetch()}
            tentando={leitura.isFetching}
          />
        ) : !leitura.data ? (
          <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label="Carregando" />
        ) : leitura.data.formas.length === 0 ? (
          <p className="text-sm text-muted-foreground">{POR_QUE_NAO_CORRIGE_PACOTE.SEM_RECEITA}</p>
        ) : (
          <FormasRecebidas
            formas={leitura.data.formas}
            naoCorrige={
              leitura.data.naoCorrige &&
              (POR_QUE_NAO_CORRIGE_PACOTE[leitura.data.naoCorrige] ??
                "Não é possível corrigir a forma desta venda.")
            }
            correcoes={leitura.data.correcoes}
            fuso={fuso}
            corrigir={(formas) => corrigirFormasDoPacote(pacote.id, formas)}
            aoCorrigir={() => void qc.invalidateQueries({ queryKey: chaveDoCache })}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

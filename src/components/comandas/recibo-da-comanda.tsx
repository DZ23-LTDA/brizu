/**
 * Recibo da comanda fechada, para a equipe entregar ao cliente (item 1.112). Mostra a situação de AGORA: o banco
 * monta os dados, as devoluções e os estornos numa leitura só (20261124003609); se ela falhar, não há recibo (um
 * recibo que esconde uma devolução é pior que nenhum).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ReceiptText } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { MontandoRecibo } from "@/components/comandas/montando-recibo";
import { ReciboImpresso } from "@/components/comandas/recibo-impresso";
import { lerCupomDaComanda } from "@/lib/financeiro/cupom";

type Props = {
  comandaId: string;
  /** dona ou sócia: só ela recebe o lembrete de cadastrar o CNPJ, fora do papel */
  podeConfigurar: boolean;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
};

export function ReciboDaComanda(props: Props) {
  const doRamo = useTextoDoRamo();
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => setAberto(true)}>
        <ReceiptText className="h-4 w-4 shrink-0" aria-hidden="true" />
        Recibo
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Recibo da comanda</DialogTitle>
            <DialogDescription>{doRamo("Imprima ou envie ao cliente.")}</DialogDescription>
          </DialogHeader>
          {aberto ? <Conteudo {...props} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Conteudo({ comandaId, podeConfigurar, acesso }: Props) {
  const leitura = useQuery({
    queryKey: ["comanda-recibo", comandaId, acesso],
    // a situação muda (devolução, estorno): nunca mostra a leitura guardada de antes
    gcTime: 0,
    queryFn: async () => ({
      recibo: await lerCupomDaComanda(comandaId),
      emitidoEm: new Date().toISOString(),
    }),
  });

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir os dados da comanda, então o recibo não foi gerado."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) return <MontandoRecibo semConexao={leitura.isPaused} />;

  const { recibo, emitidoEm } = leitura.data;
  if (!recibo) {
    return (
      <p className="text-sm text-muted-foreground">
        Seu acesso não abre o recibo desta comanda. A recepção só abre o recibo no dia em que a
        comanda foi fechada.
      </p>
    );
  }
  return (
    <>
      <ReciboImpresso {...recibo} emitidoEm={emitidoEm} />
      {podeConfigurar && !recibo.cnpj ? (
        <p className="text-sm text-muted-foreground">
          Cadastre o CNPJ em Configurações para ele sair no cupom.
        </p>
      ) : null}
    </>
  );
}

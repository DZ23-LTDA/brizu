/**
 * Recibo da comanda fechada, para a equipe entregar ao cliente (item 1.112). Mostra a situação de AGORA:
 * relê as devoluções do balcão e os estornos pela internet ao abrir, e não emite recibo se não conseguir
 * ler (um recibo que esconde uma devolução é pior que nenhum).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ReceiptText } from "lucide-react";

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
import { lerComprovantePelaEquipe } from "@/lib/cliente/comprovante";
import { ReciboImpresso } from "@/components/comandas/recibo-impresso";
import { lerDevolucoes } from "@/lib/financeiro/devolver-no-balcao";
import { lerEmitenteDaComanda } from "@/lib/financeiro/emitente";
import { itemDoPacote } from "@/lib/comum/sessao-de-pacote";
import { lerSessaoDaComanda } from "@/lib/financeiro/sessao-de-pacote";
import { linhasDoRecibo, type ComandaDoRecibo } from "@/lib/financeiro/recibo-da-comanda";

type Props = {
  comanda: ComandaDoRecibo;
  /** dona ou sócia: só ela recebe o lembrete de cadastrar o CNPJ, fora do papel */
  podeConfigurar: boolean;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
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

function Conteudo({ comanda, podeConfigurar, fuso, acesso }: Props) {
  const leitura = useQuery({
    queryKey: ["comanda-recibo", comanda.id, acesso],
    // a situação muda (devolução, estorno): nunca mostra a leitura guardada de antes
    gcTime: 0,
    queryFn: async () => {
      const emitente = await lerEmitenteDaComanda(comanda.id);
      const { devolucoes, formas, gorjetas } = await lerDevolucoes(comanda.id);
      let estornado = 0;
      let emAndamento = 0;
      if (comanda.pagoOnlineCentavos > 0) {
        // sem o atendimento não há como conferir o estorno: não emite
        if (!comanda.agendamentoId) throw new Error("estornos sem atendimento");
        const online = await lerComprovantePelaEquipe(comanda.agendamentoId);
        if (!online.ok || !online.comprovantes) throw new Error("estornos não lidos");
        for (const c of online.comprovantes) {
          estornado += c.estornadoCentavos;
          emAndamento += c.emAndamentoCentavos;
        }
      }
      const pacote = comanda.agendamentoId ? await lerSessaoDaComanda(comanda.id) : null;
      const emitidoEm = new Date().toISOString();
      return {
        pacote,
        emitente,
        linhas: linhasDoRecibo(
          { ...comanda, formas, gorjetas },
          { devolucoes, estornado, emAndamento },
        ),
        emitidoEm,
      };
    },
  });

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir os dados, o pacote, as devoluções e os estornos, então o recibo não foi gerado."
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

  const { pacote, emitente, linhas, emitidoEm } = leitura.data;
  return (
    <>
      <ReciboImpresso
        {...emitente}
        comanda={pacote ? { ...comanda, itens: [itemDoPacote(pacote), ...comanda.itens] } : comanda}
        fuso={fuso}
        linhas={linhas}
        emitidoEm={emitidoEm}
      />
      {podeConfigurar && !emitente.cnpj ? (
        <p className="text-sm text-muted-foreground">
          Cadastre o CNPJ em Configurações para ele sair no cupom.
        </p>
      ) : null}
    </>
  );
}

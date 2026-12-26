/**
 * Recibo da comanda fechada, para a equipe entregar ao cliente (item 1.112). Mostra a situação de AGORA:
 * relê as devoluções do balcão e os estornos pela internet ao abrir, e não emite recibo se não conseguir
 * ler (um recibo que esconde uma devolução é pior que nenhum).
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Printer, ReceiptText, Share2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { EstiloDeImpressaoDoComprovante } from "@/components/app/conteudo-do-comprovante";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { lerComprovantePelaEquipe } from "@/lib/cliente/comprovante";
import { formatCents, formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { lerDevolucoes } from "@/lib/financeiro/devolver-no-balcao";
import {
  linhasDoRecibo,
  textoDoRecibo,
  type ComandaDoRecibo,
  type LinhaDoRecibo,
} from "@/lib/financeiro/recibo-da-comanda";

type Props = {
  comanda: ComandaDoRecibo;
  /** nome do estabelecimento */
  estabelecimento: string;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  /** pessoa e papel de quem lê: entra na chave do cache */
  acesso: string;
};

export function ReciboDaComanda(props: Props) {
  const [aberto, setAberto] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" className="min-h-11" onClick={() => setAberto(true)}>
        <ReceiptText className="h-4 w-4 shrink-0" aria-hidden="true" />
        Recibo
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <EstiloDeImpressaoDoComprovante />
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Recibo da comanda</DialogTitle>
            <DialogDescription>Imprima ou envie ao cliente.</DialogDescription>
          </DialogHeader>
          {aberto ? <Conteudo {...props} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Conteudo({ comanda, estabelecimento, fuso, acesso }: Props) {
  const leitura = useQuery({
    queryKey: ["comanda-recibo", comanda.id, acesso],
    // a situação muda (devolução, estorno): nunca mostra a leitura guardada de antes
    gcTime: 0,
    queryFn: async () => {
      const devolucoes = (await lerDevolucoes(comanda.id)).devolucoes;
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
      const emitidoEm = new Date().toISOString();
      return {
        linhas: linhasDoRecibo(comanda, { devolucoes, estornado, emAndamento }),
        emitidoEm,
      };
    },
  });

  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível conferir devoluções e estornos, então o recibo não foi gerado."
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

  const { linhas, emitidoEm } = leitura.data;
  const emissao = `Emitido em ${formatDateBR(emitidoEm, fuso)} às ${formatTimeBR(emitidoEm, fuso)}`;
  const fechamento = comanda.fechadaEm
    ? `${formatDateBR(comanda.fechadaEm, fuso)} às ${formatTimeBR(comanda.fechadaEm, fuso)}`
    : null;

  async function compartilhar() {
    const text = textoDoRecibo({ estabelecimento, comanda, linhas, fechamento, emissao });
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Recibo", text });
      } else {
        await navigator.clipboard.writeText(text);
        toast.success("Recibo copiado. Cole na mensagem para o cliente.");
      }
    } catch (erro) {
      // fechar a janela de compartilhar não é erro
      if (erro instanceof Error && erro.name === "AbortError") return;
      toast.error("Não foi possível compartilhar. Use Imprimir ou salvar em PDF.");
    }
  }

  return (
    <>
      <div id="comprovante-impressao" className="space-y-3 text-sm">
        <p className="text-base font-semibold [overflow-wrap:anywhere]">{estabelecimento}</p>
        <p className="text-muted-foreground">
          Comanda #{comanda.id.slice(0, 8)}
          {fechamento ? `, fechada em ${fechamento}` : null}
        </p>
        {comanda.cliente ? (
          <p className="[overflow-wrap:anywhere]">Cliente: {comanda.cliente}</p>
        ) : null}
        {comanda.profissional ? (
          <p className="[overflow-wrap:anywhere]">Atendimento com {comanda.profissional}</p>
        ) : null}
        <ul className="space-y-1 border-y border-border py-2">
          {comanda.itens.map((item, i) => (
            <li key={i} className="flex justify-between gap-3">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {item.quantidade}× {item.nome}
              </span>
              <span className="shrink-0 tabular-nums">{formatCents(item.totalCentavos)}</span>
            </li>
          ))}
        </ul>
        <Linhas linhas={linhas} />
        <p className="text-xs text-muted-foreground">{emissao}. Este recibo não é nota fiscal.</p>
      </div>
      <div className="nao-imprimir flex flex-wrap gap-2">
        <Button type="button" variant="outline" className="min-h-11" onClick={() => window.print()}>
          <Printer className="h-4 w-4 shrink-0" aria-hidden="true" />
          Imprimir ou salvar em PDF
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => void compartilhar()}
        >
          <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          Compartilhar
        </Button>
      </div>
    </>
  );
}

function Linhas({ linhas }: { linhas: LinhaDoRecibo[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
      {linhas.map((l, i) => (
        <div key={i} className="contents">
          <dt className={l.destaque ? "font-semibold" : "text-muted-foreground"}>{l.rotulo}</dt>
          <dd className={`text-right tabular-nums ${l.destaque ? "font-semibold" : ""}`}>
            {formatCents(l.centavos)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

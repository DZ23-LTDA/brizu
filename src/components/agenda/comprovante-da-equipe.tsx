/**
 * "Comprovante" no pagamento do atendimento, para a equipe do estabelecimento (Agenda e Comandas). O banco
 * decide quem vê (dona, sócia, gerência e recepção); para os demais nada aparece.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Receipt, Share2 } from "lucide-react";
import { toast } from "sonner";

import {
  ConteudoDoComprovante,
  EstiloDeImpressaoDoComprovante,
} from "@/components/app/conteudo-do-comprovante";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  lerComprovantePelaEquipe,
  textoDoComprovante,
  type Comprovante,
  type LeituraDoComprovante,
} from "@/lib/cliente/comprovante";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

async function compartilhar(comprovantes: Comprovante[], doRamo: TextoDoRamo) {
  const text = textoDoComprovante(comprovantes);
  try {
    if (typeof navigator.share === "function") {
      await navigator.share({ title: "Comprovante do pagamento", text });
    } else {
      await navigator.clipboard.writeText(text);
      toast.success(doRamo("Comprovante copiado. Cole na mensagem para o cliente."));
    }
  } catch (erro) {
    // fechar a janela de compartilhar não é erro
    if (erro instanceof Error && erro.name === "AbortError") return;
    toast.error("Não foi possível compartilhar. Use Imprimir ou salvar em PDF.");
  }
}

export function ComprovanteDaEquipe({
  appointmentId,
  avisarSemOnline = false,
}: {
  appointmentId: string;
  /** na comanda fechada: diz por que não há comprovante quando o pagamento foi no local */
  avisarSemOnline?: boolean;
}) {
  const doRamo = useTextoDoRamo();
  const [leitura, setLeitura] = useState<LeituraDoComprovante | null>(null);
  const [aberto, setAberto] = useState(false);
  const geracao = useRef(0);

  const carregar = useCallback(async () => {
    const minha = ++geracao.current;
    const r = await lerComprovantePelaEquipe(appointmentId);
    if (geracao.current === minha) setLeitura(r);
  }, [appointmentId]);

  useEffect(() => {
    const contador = geracao;
    void carregar();
    return () => {
      contador.current++;
    };
  }, [carregar]);

  if (leitura === null) return null;
  if (!leitura.ok) {
    return (
      <p className="mt-1 text-sm text-muted-foreground" role="alert">
        Não foi possível carregar o comprovante.{" "}
        <Button type="button" variant="link" className="h-auto p-0" onClick={() => void carregar()}>
          Tentar de novo
        </Button>
      </p>
    );
  }
  const comprovantes = leitura.comprovantes;
  if (comprovantes === null) return null;
  if (comprovantes.length === 0) {
    return avisarSemOnline ? (
      <p className="mt-1 text-sm text-muted-foreground">
        Nenhum pagamento pela internet confirmado. Dinheiro e maquininha não geram comprovante aqui.
      </p>
    ) : null;
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2"
        onClick={() => {
          setAberto(true);
          // a situação pode ter mudado (devolução): relê ao abrir
          void carregar();
        }}
      >
        <Receipt className="h-4 w-4 shrink-0" aria-hidden="true" />
        Comprovante
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <EstiloDeImpressaoDoComprovante />
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Comprovante do pagamento</DialogTitle>
            <DialogDescription>{doRamo("Imprima ou envie ao cliente.")}</DialogDescription>
          </DialogHeader>
          <ConteudoDoComprovante comprovantes={comprovantes} />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="nao-imprimir justify-self-start"
            onClick={() => void compartilhar(comprovantes, doRamo)}
          >
            <Share2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            Compartilhar
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}

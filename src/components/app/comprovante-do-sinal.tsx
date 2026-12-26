import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Receipt } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { lerComprovante, type Comprovante } from "@/lib/cliente/comprovante";
import {
  ConteudoDoComprovante,
  EstiloDeImpressaoDoComprovante,
} from "@/components/app/conteudo-do-comprovante";

/**
 * Botão "Comprovante do pagamento" do cartão de um agendamento, com o comprovante em janela:
 * número, valor, forma, data, estabelecimento, serviço, horário e, se houve, o estorno. Só aparece
 * quando o agendamento tem comprovante (`disponivel`, vindo de useAgendamentosComComprovante).
 */
export function ComprovanteDoSinal({
  agendamentoId,
  disponivel,
}: {
  agendamentoId: string;
  disponivel: boolean;
}) {
  const [aberto, setAberto] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const [comprovante, setComprovante] = useState<Comprovante[] | null | undefined>(undefined);

  // só vale a leitura MAIS RECENTE do agendamento atual: trocar no meio descarta a que voltar tarde
  const geracao = useRef(0);

  const carregar = useCallback(async () => {
    const minha = ++geracao.current;
    setCarregando(true);
    setFalhou(false);
    const r = await lerComprovante(agendamentoId);
    if (geracao.current !== minha) return;
    if (r.ok) setComprovante(r.comprovantes);
    else setFalhou(true);
    setCarregando(false);
  }, [agendamentoId]);

  // outro agendamento no mesmo componente: recomeça (nunca mostra o comprovante do anterior)
  useEffect(() => {
    geracao.current++;
    setComprovante(undefined);
    setFalhou(false);
    setCarregando(false);
  }, [agendamentoId]);

  useEffect(() => {
    if (aberto && comprovante === undefined && !carregando && !falhou) void carregar();
  }, [aberto, comprovante, carregando, falhou, carregar]);

  if (!disponivel) return null;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-2 mr-2"
        onClick={() => setAberto(true)}
      >
        <Receipt className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Comprovante do pagamento</span>
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <EstiloDeImpressaoDoComprovante />
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Comprovante do pagamento</DialogTitle>
            <DialogDescription>Guarde ou imprima para quando precisar.</DialogDescription>
          </DialogHeader>
          {carregando || (comprovante === undefined && !falhou) ? (
            <div className="flex justify-center p-4" role="status" aria-live="polite">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              <span className="sr-only">Carregando o comprovante</span>
            </div>
          ) : falhou ? (
            <div className="space-y-2" role="alert">
              <p className="text-sm text-destructive">
                Não foi possível carregar o comprovante agora.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void carregar()}>
                Tentar de novo
              </Button>
            </div>
          ) : comprovante === null ? (
            <p className="text-sm text-muted-foreground">
              Não encontramos o comprovante deste agendamento.
            </p>
          ) : comprovante ? (
            <ConteudoDoComprovante comprovantes={comprovante} />
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

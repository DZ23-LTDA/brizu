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
import {
  ConteudoDoComprovante,
  EstiloDeImpressaoDoComprovante,
} from "@/components/app/conteudo-do-comprovante";
import { lerComprovantesDaResposta, type Comprovante } from "@/lib/cliente/comprovante";
import { pedirComprovanteDoConvidado } from "@/lib/financeiro/pagamento-agendamento";

/** O que dizer quando o pedido falha: o token vale 2 horas e só neste navegador. */
function textoDaFalha(erro: unknown): string {
  const codigo = erro instanceof Error ? erro.message : "";
  if (codigo === "TOKEN_INVALIDO") {
    return "O prazo para ver o comprovante por este navegador acabou. Peça o comprovante ao estabelecimento ou entre na sua conta.";
  }
  if (codigo === "LIMITE") return "Muitas consultas seguidas. Aguarde um pouco e tente de novo.";
  return "Não foi possível carregar o comprovante agora.";
}

/**
 * "Comprovante do pagamento" para quem pagou SEM conta, na tela do pagamento: o mesmo comprovante da
 * conta, lido pelo token de posse que a tela já usa (nada de dado pessoal na URL).
 */
export function ComprovanteDoConvidado({ token }: { token: string }) {
  const [aberto, setAberto] = useState(false);
  const [carregando, setCarregando] = useState(false);
  const [falha, setFalha] = useState<string | null>(null);
  const [comprovante, setComprovante] = useState<Comprovante[] | null | undefined>(undefined);
  // só vale a leitura MAIS RECENTE do token atual: trocar de token no meio descarta a que voltar tarde
  const geracao = useRef(0);

  const carregar = useCallback(async () => {
    const minha = ++geracao.current;
    const vale = () => geracao.current === minha;
    setCarregando(true);
    setFalha(null);
    try {
      const bruto = await pedirComprovanteDoConvidado(token);
      if (!vale()) return;
      if (bruto === null) {
        setComprovante(null);
      } else {
        const lido = lerComprovantesDaResposta(bruto);
        // forma inesperada: falha de leitura (tentar de novo), nunca "sem comprovante"
        if (lido) setComprovante(lido);
        else setFalha("Não foi possível carregar o comprovante agora.");
      }
    } catch (erro) {
      if (vale()) setFalha(textoDaFalha(erro));
    } finally {
      if (vale()) setCarregando(false);
    }
  }, [token]);

  // outro token (outra URL) no mesmo componente: recomeça
  useEffect(() => {
    geracao.current++;
    setComprovante(undefined);
    setFalha(null);
    setCarregando(false);
  }, [token]);

  useEffect(() => {
    if (aberto && comprovante === undefined && !carregando && !falha) void carregar();
  }, [aberto, comprovante, carregando, falha, carregar]);

  return (
    <>
      <Button type="button" variant="outline" className="w-full" onClick={() => setAberto(true)}>
        <Receipt className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
        Comprovante do pagamento
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent>
          <EstiloDeImpressaoDoComprovante />
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Comprovante do pagamento</DialogTitle>
            <DialogDescription>Guarde ou imprima para quando precisar.</DialogDescription>
          </DialogHeader>
          {carregando || (comprovante === undefined && !falha) ? (
            <div className="flex justify-center p-4" role="status" aria-live="polite">
              <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
              <span className="sr-only">Carregando o comprovante</span>
            </div>
          ) : falha ? (
            <div className="space-y-2" role="alert">
              <p className="text-sm text-destructive">{falha}</p>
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

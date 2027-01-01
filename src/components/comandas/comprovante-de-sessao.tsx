/**
 * Comprovante da sessão de pacote, o mesmo para o balcão e para o cliente. Abre numa janela e lê de novo a
 * cada abertura: a sessão pode ter sido devolvida.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, ReceiptText } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CupomImpresso } from "@/components/comandas/cupom-impresso";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatarCnpj } from "@/lib/comum/cnpj";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { NAO_E_NOTA_FISCAL } from "@/lib/comum/nota-fiscal";
import {
  diaDoAtendimento,
  fraseDaSessao,
  numeroDaSessao,
  textoDoComprovanteDeSessao,
  type ComprovanteDeSessao,
} from "@/lib/comum/sessao-de-pacote";

type Ler = () => Promise<ComprovanteDeSessao | null>;

export function BotaoDaSessao({ agendamentoId, ler }: { agendamentoId: string; ler: Ler }) {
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
        <span className="min-w-0 break-words">Comprovante da sessão</span>
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="nao-imprimir">
            <DialogTitle>Comprovante da sessão</DialogTitle>
            <DialogDescription>Guarde, imprima ou salve em PDF.</DialogDescription>
          </DialogHeader>
          {aberto ? <Conteudo agendamentoId={agendamentoId} ler={ler} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Conteudo({ agendamentoId, ler }: { agendamentoId: string; ler: Ler }) {
  const leitura = useQuery({
    queryKey: ["comprovante-de-sessao", agendamentoId],
    // nunca mostra a leitura guardada de antes
    gcTime: 0,
    queryFn: async () => ({
      dados: await ler(),
      emitidoEm: new Date().toISOString(),
    }),
  });
  if (leitura.isError) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível carregar o comprovante agora."
        onTentar={() => void leitura.refetch()}
        tentando={leitura.isFetching}
      />
    );
  }
  if (!leitura.data) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        Montando o comprovante…
      </p>
    );
  }
  const { dados: c, emitidoEm } = leitura.data;
  if (!c) {
    return (
      <p className="text-sm text-muted-foreground">
        Não há comprovante de sessão para este atendimento.
      </p>
    );
  }
  const emissao = `Emitido em ${formatDateBR(emitidoEm, c.fuso)} às ${formatTimeBR(emitidoEm, c.fuso)}`;
  return (
    <CupomImpresso titulo="Comprovante" texto={() => textoDoComprovanteDeSessao(c, emissao)}>
      <div>
        <p className="text-base font-semibold text-balance [overflow-wrap:anywhere]">
          {c.estabelecimento}
        </p>
        {c.razao_social ? (
          <p className="[overflow-wrap:anywhere]">Razão social: {c.razao_social}</p>
        ) : null}
        {c.cnpj ? <p>CNPJ: {formatarCnpj(c.cnpj)}</p> : null}
      </div>
      <div>
        <p className="text-muted-foreground">Comprovante de sessão de pacote</p>
        <p className="[overflow-wrap:anywhere]">
          {c.servico} em {diaDoAtendimento(c)}
        </p>
        {c.profissional ? (
          <p className="[overflow-wrap:anywhere]">Atendimento com {c.profissional}</p>
        ) : null}
      </div>
      {/* a sessão é o que se procura neste papel */}
      <p className="border-y border-border py-2 [overflow-wrap:anywhere]">
        <strong className="text-base font-semibold">{numeroDaSessao(c)}</strong>
        {fraseDaSessao(c).slice(numeroDaSessao(c).length)}
      </p>
      <p className="text-xs text-muted-foreground">
        {emissao}. {NAO_E_NOTA_FISCAL}
      </p>
    </CupomImpresso>
  );
}

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { confirmarNumeroDaFicha, numeroDaFicha } from "@/lib/clientes/titular-da-ficha";

/** Só aparece quando o número ficou parado (ou foi trocado) e quem olha pode editar a ficha. */
export function ConfirmacaoDoNumero({ fichaId }: { fichaId: string }) {
  const id = useId();
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const [conferi, setConferi] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const chave = ["numero-da-ficha", fichaId];
  const numero = useQuery({ queryKey: chave, queryFn: () => numeroDaFicha(fichaId) });
  if (!numero.data?.aConferir) return null;

  async function confirmar() {
    setGravando(true);
    setFalhou(false);
    try {
      qc.setQueryData(chave, await confirmarNumeroDaFicha(fichaId));
    } catch {
      setFalhou(true);
    } finally {
      setGravando(false);
    }
  }

  return (
    <section
      aria-labelledby={`${id}-titulo`}
      className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm"
    >
      <h3 id={`${id}-titulo`} className="font-semibold">
        Conferir identidade
      </h3>
      <p className="text-muted-foreground">
        {numero.data.saiu
          ? doRamo(
              "Este número saiu da conta do cliente e pode ser de outra pessoa. Até confirmar ou trocar o telefone, nenhum lembrete, comprovante ou cobrança vai a ele, e o atendimento automático não diz o nome nem mostra o histórico. Os horários marcados continuam: fale com o cliente por outro caminho.",
            )
          : doRamo(
              "Este número ficou mais de 90 dias sem movimento ou foi trocado, e pode ser de outra pessoa. Até confirmar, o atendimento automático não diz o nome nem mostra pontos, pacotes ou histórico. Vale para o WhatsApp; o que aparece no app do cliente não muda.",
            )}
      </p>
      {numero.data.temPacote && (
        <p className="text-muted-foreground">
          Há pacote com saldo: ele não é descontado sozinho. Depois de confirmar, dê baixa em
          Pacotes vendidos.
        </p>
      )}
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          className="h-5 w-5"
          checked={conferi}
          onChange={(e) => setConferi(e.target.checked)}
        />
        Conferi que é a mesma pessoa
      </label>
      <Button
        type="button"
        className="min-h-11 w-full sm:w-auto"
        disabled={!conferi || gravando}
        onClick={() => void confirmar()}
      >
        Confirmar cadastro
      </Button>
      {falhou && (
        <p role="alert" className="text-destructive">
          Não deu para gravar. Confira a conexão e tente de novo.
        </p>
      )}
    </section>
  );
}

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { marcarTitular, titularDaFicha } from "@/lib/clientes/titular-da-ficha";
import { diaNaLoja } from "@/lib/shop-clock";

/** Só aparece quando há conta ligada só pelo telefone (ou já confirmada) e quem olha pode confirmar. */
export function ConfirmacaoDoTitular({ fichaId, fuso }: { fichaId: string; fuso: string }) {
  const id = useId();
  const qc = useQueryClient();
  const [conferi, setConferi] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const chave = ["titular-da-ficha", fichaId];
  const titular = useQuery({ queryKey: chave, queryFn: () => titularDaFicha(fichaId) });
  const t = titular.data;
  if (!t || (!t.restrita && !t.confirmadaEm)) return null;

  async function gravar(confirmar: boolean) {
    setGravando(true);
    setFalhou(false);
    try {
      qc.setQueryData(chave, await marcarTitular(fichaId, confirmar));
      setConferi(false);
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
        Conta ligada pelo telefone
      </h3>
      {t.restrita ? (
        <>
          <p className="text-muted-foreground">
            Um número pode mudar de dono. Por isso esta conta ainda não recebe o que entrou na ficha
            antes da ligação. Confirme só depois de conferir pessoalmente ou por documento, nunca só
            por mensagem vinda deste mesmo número. Vale para o app e o site; o WhatsApp se confere à
            parte.
          </p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="h-5 w-5"
              checked={conferi}
              onChange={(e) => setConferi(e.target.checked)}
            />
            Conferi pessoalmente ou por documento
          </label>
          <Button
            type="button"
            className="min-h-11 w-full sm:w-auto"
            disabled={!conferi || gravando}
            onClick={() => void gravar(true)}
          >
            Confirmar que é a mesma pessoa
          </Button>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            Confirmada em {diaNaLoja(t.confirmadaEm as string, fuso)}: a conta recebe o histórico.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full sm:w-auto"
            disabled={gravando}
            onClick={() => void gravar(false)}
          >
            Desfazer a confirmação
          </Button>
        </>
      )}
      {falhou && (
        <p role="alert" className="text-destructive">
          Não deu para gravar. Confira a conexão e tente de novo.
        </p>
      )}
    </section>
  );
}

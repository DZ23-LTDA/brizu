import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import {
  bloqueioDaFicha,
  MOTIVOS_DO_BLOQUEIO,
  type MotivoDoBloqueio,
  mudarBloqueio,
} from "@/lib/clientes/bloqueio-da-ficha";
import { chaveDaMarcacao } from "@/lib/clientes/marcacao-da-ficha";
import { diaNaLoja } from "@/lib/shop-clock";

const dia = (instante: string, fuso: string) =>
  diaNaLoja(instante, fuso).split("-").reverse().join("/");

/** Dona, sócia, administração e gerência mudam; a recepção só vê que está bloqueado. */
export function BloqueioDoNumero({ fichaId, fuso }: { fichaId: string; fuso: string }) {
  const id = useId();
  const qc = useQueryClient();
  const [motivo, setMotivo] = useState<MotivoDoBloqueio | "">("");
  const [gravando, setGravando] = useState(false);
  const [falhou, setFalhou] = useState(false);
  const chave = ["bloqueio-da-ficha", fichaId];
  const bloqueio = useQuery({ queryKey: chave, queryFn: () => bloqueioDaFicha(fichaId) });
  const b = bloqueio.data;
  if (bloqueio.isError) {
    return (
      <p role="alert" className="mt-4 text-sm text-destructive">
        Não deu para ver se este número está bloqueado. Feche a ficha e abra de novo.
      </p>
    );
  }
  if (!b || (!b.bloqueado && !b.podeMudar)) return null;

  async function gravar(novo: MotivoDoBloqueio | null) {
    setGravando(true);
    setFalhou(false);
    try {
      qc.setQueryData(chave, await mudarBloqueio(fichaId, novo));
      setMotivo("");
      // o registro de quem mudou fica no quadro ao lado
      void qc.invalidateQueries({ queryKey: chaveDaMarcacao(fichaId) });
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
        {b.bloqueado ? "Número bloqueado" : "Bloquear este número"}
      </h3>
      {b.bloqueado ? (
        <p className="text-muted-foreground">
          Esta pessoa não marca sozinha pela página nem pelo WhatsApp. A equipe ainda pode marcar
          pela agenda, e os horários já marcados continuam.
        </p>
      ) : (
        <p className="text-muted-foreground">
          A pessoa deixa de marcar sozinha pela página e pelo WhatsApp por 6 meses. As mensagens
          dela chegam sem alarme e a Sofia não responde. Os horários já marcados continuam.
        </p>
      )}
      {b.podeMudar && b.motivo && b.valeAte && (
        <p>
          Motivo: {MOTIVOS_DO_BLOQUEIO[b.motivo]}. Vale até {dia(b.valeAte, fuso)}.
        </p>
      )}
      {b.podeMudar &&
        (b.bloqueado ? (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={gravando}
              onClick={() => void gravar(null)}
            >
              Desbloquear
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full sm:w-auto"
              disabled={gravando || !b.motivo}
              onClick={() => void gravar(b.motivo)}
            >
              Renovar por 6 meses
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid w-full gap-1.5 sm:w-auto">
              Motivo
              <select
                className="h-11 rounded-md border border-input bg-background px-3"
                value={motivo}
                onChange={(e) => setMotivo(e.target.value as MotivoDoBloqueio | "")}
              >
                <option value="">Escolha</option>
                {Object.entries(MOTIVOS_DO_BLOQUEIO).map(([valor, rotulo]) => (
                  <option key={valor} value={valor}>
                    {rotulo}
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={!motivo || gravando}
              onClick={() => motivo && void gravar(motivo)}
            >
              Bloquear número
            </Button>
          </div>
        ))}
      {falhou && (
        <p role="alert" className="text-destructive">
          Não deu para gravar. Confira a conexão e tente de novo.
        </p>
      )}
    </section>
  );
}

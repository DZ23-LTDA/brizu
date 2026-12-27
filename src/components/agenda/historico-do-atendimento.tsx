import { useEffect, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { textoDoHistorico, type LinhaDoHistorico } from "@/lib/agenda/historico-texto";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * "Histórico" do atendimento (quem confirmou, quem registrou a chegada, quem marcou ou desfez a falta). Vem de
 * brizu_historico_do_atendimento: o banco decide quem vê (o operador da loja, ou o profissional do próprio
 * atendimento) e devolve o NOME de quem fez, nunca o identificador. Carregando, vazio e erro têm cada um a sua tela.
 */
/** O banco devolve no máximo isto por atendimento (as mais recentes). */
const LIMITE_DO_HISTORICO = 50;

export function HistoricoDoAtendimento({
  appointmentId,
  fuso,
}: {
  appointmentId: string;
  /** Fuso da loja (shops.timezone) para a hora de cada linha. */
  fuso: string;
}) {
  const doRamo = useTextoDoRamo();
  const [estado, setEstado] = useState<
    | { id: string; tipo: "lendo" }
    | { id: string; tipo: "erro" }
    | { id: string; tipo: "pronto"; linhas: LinhaDoHistorico[] }
  >({ id: appointmentId, tipo: "lendo" });
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setEstado({ id: appointmentId, tipo: "lendo" });
    void (async () => {
      try {
        const { data, error } = await supabase.rpc("brizu_historico_do_atendimento", {
          _appointment_id: appointmentId,
        });
        if (error) throw error;
        // resposta que não é lista (contrato quebrado) é erro de leitura, nunca uma tela quebrada
        if (
          !Array.isArray(data) ||
          data.some(
            (l) =>
              !l ||
              typeof l !== "object" ||
              typeof l.criado_em !== "string" ||
              typeof l.evento !== "string",
          )
        )
          throw new Error("resposta inesperada do histórico");
        if (vivo) {
          setEstado({
            id: appointmentId,
            tipo: "pronto",
            linhas: data as LinhaDoHistorico[],
          });
        }
      } catch (e) {
        logger.warn("Histórico do atendimento: leitura falhou", resumoDoErro(e));
        if (vivo) setEstado({ id: appointmentId, tipo: "erro" });
      }
    })();
    return () => {
      vivo = false;
    };
  }, [appointmentId, tentativa]);

  // a resposta de outro atendimento (troca rápida) nunca aparece neste
  const atual =
    estado.id === appointmentId ? estado : { id: appointmentId, tipo: "lendo" as const };

  return (
    <section aria-labelledby={`historico-${appointmentId}`} className="space-y-2 border-t pt-3">
      <h3 id={`historico-${appointmentId}`} className="text-sm font-semibold">
        Histórico
      </h3>
      {atual.tipo === "lendo" ? (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando o histórico…
        </p>
      ) : atual.tipo === "erro" ? (
        <AvisoDeErro
          mensagem="Não foi possível carregar o histórico."
          onTentar={() => setTentativa((n) => n + 1)}
        />
      ) : atual.linhas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nada registrado ainda.</p>
      ) : (
        <>
          {atual.linhas.length >= LIMITE_DO_HISTORICO && (
            <p className="text-xs text-muted-foreground">
              Mostrando os {LIMITE_DO_HISTORICO} registros mais recentes.
            </p>
          )}
          <ol className="space-y-1 text-sm">
            {atual.linhas.map((l, i) => (
              <li key={`${l.criado_em}-${i}`}>{textoDoHistorico(l, fuso, undefined, doRamo)}</li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

/**
 * O que continua valendo para quem exclui a conta: horários marcados (os dela e
 * os que marcou para outra pessoa), sessões de pacote e pontos. Excluir não
 * cancela nem devolve nada; quem quiser cancela antes, pelo caminho normal, com
 * a regra de cada estabelecimento. Falha de leitura avisa e não impede excluir.
 */
import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useProximosAgendamentos } from "@/hooks/use-proximos-agendamentos";
import { AppointmentActions } from "@/components/app/appointment-actions";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";
import { DadosDoAgendamento } from "@/components/app/dados-do-agendamento";
import { precoDoAtendimento } from "@/lib/agenda/valor-do-servico";
import { idsDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";
import { listMyPackages } from "@/lib/financeiro/packages.functions";
import { jaVenceu, sessoesRestantes } from "@/lib/cliente/meus-pacotes";
import { formatMoney } from "@/lib/comum/format";

type Saldos = { sessoes: number; pontos: number; cashbackCentavos: number };

/** Sessões de pacote ainda válidas e pontos; `null` enquanto lê. */
function useSaldos() {
  const { user } = useAuth();
  const listar = useServerFn(listMyPackages);
  const [saldos, setSaldos] = useState<Saldos | null>(null);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelado = false;
    setSaldos(null);
    setErro(false);
    (async () => {
      const { ids, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
      if (erroClientes) throw new Error("fichas");
      const [pacotes, contas] = await Promise.all([
        listar(),
        ids.length
          ? supabase.from("loyalty_accounts").select("points, cashback_cents").in("client_id", ids)
          : Promise.resolve({ data: [], error: null }),
      ]);
      if (contas.error) throw new Error("pontos");
      const linhas = contas.data ?? [];
      if (cancelado) return;
      setSaldos({
        sessoes: pacotes
          .filter((p) => p.status === "active" && !jaVenceu(p))
          .reduce((t, p) => t + sessoesRestantes(p), 0),
        pontos: linhas.reduce((t, c) => t + (c.points ?? 0), 0),
        cashbackCentavos: linhas.reduce((t, c) => t + (c.cashback_cents ?? 0), 0),
      });
    })().catch(() => {
      if (!cancelado) setErro(true);
    });
    return () => {
      cancelado = true;
    };
  }, [user, listar, tentativa]);

  const tentar = useCallback(() => setTentativa((t) => t + 1), []);
  return { saldos, erro, tentar };
}

export function AntesDeExcluir() {
  const horarios = useProximosAgendamentos();
  const { saldos, erro, tentar } = useSaldos();
  const n = horarios.rows.length;

  return (
    <section aria-labelledby="antes-de-excluir" className="space-y-3 rounded-md border p-3">
      <h2 id="antes-de-excluir" className="font-semibold">
        Antes de excluir
      </h2>

      {horarios.loading ? (
        <div className="flex justify-center p-3" role="status" aria-label="Conferindo horários">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : horarios.erro ? (
        <FalhaAoCarregar oQue="seus horários marcados" onTentar={horarios.recarregar} />
      ) : n === 0 ? (
        <p className="text-sm text-muted-foreground">Você não tem horários marcados.</p>
      ) : (
        <>
          <p className="text-sm">
            {n === 1 ? "Você tem 1 horário marcado" : `Você tem ${n} horários marcados`}. Excluir a
            conta <strong>não cancela</strong>: o que você não cancelar continua valendo, e o que já
            foi pago não é devolvido por causa da exclusão.
          </p>
          {horarios.semNomeDaLoja && <SemNomeDaLoja onTentar={horarios.recarregar} />}
          <ul className="space-y-2">
            {horarios.rows.map((r) => (
              <li key={r.id} className="rounded-md bg-muted p-3">
                <DadosDoAgendamento
                  inicio={r.starts_at}
                  fuso={r.fuso}
                  servico={r.service?.name}
                  profissional={r.professional?.name}
                  estabelecimento={r.shop?.name}
                  valor={precoDoAtendimento(r)}
                />
                <AppointmentActions appointment={r} onChanged={horarios.recarregar} />
              </li>
            ))}
          </ul>
        </>
      )}

      {erro ? (
        <FalhaAoCarregar oQue="seus pacotes e pontos" onTentar={tentar} />
      ) : saldos && (saldos.sessoes > 0 || saldos.pontos > 0 || saldos.cashbackCentavos > 0) ? (
        <p className="text-sm">
          Você ainda tem{" "}
          {[
            saldos.sessoes > 0 &&
              (saldos.sessoes === 1 ? "1 sessão de pacote" : `${saldos.sessoes} sessões de pacote`),
            saldos.pontos > 0 && (saldos.pontos === 1 ? "1 ponto" : `${saldos.pontos} pontos`),
            saldos.cashbackCentavos > 0 &&
              `${formatMoney(saldos.cashbackCentavos / 100)} de cashback`,
          ]
            .filter(Boolean)
            .join(", ")}
          . Sem a conta você não os acompanha mais, e a exclusão não devolve nada: combine antes com
          o estabelecimento.
        </p>
      ) : null}
    </section>
  );
}

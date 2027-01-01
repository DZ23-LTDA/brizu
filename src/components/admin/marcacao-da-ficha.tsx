import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { MOTIVOS_DO_BLOQUEIO, type MotivoDoBloqueio } from "@/lib/clientes/bloqueio-da-ficha";
import {
  cancelarDoNumero,
  chaveDaMarcacao,
  type HorarioDoNumero,
  liberarFaltas,
  type MarcacaoDaFicha,
  marcacaoDaFicha,
  marcarDeNovo,
  type ResultadoDaVolta,
} from "@/lib/clientes/marcacao-da-ficha";
import { formatQuando } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const contar = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

function textoDoRegistro({ acao, quantos }: MarcacaoDaFicha["registro"][number]): string {
  switch (acao) {
    case "bloqueou":
      return "bloqueou o número";
    case "renovou":
      return "renovou o bloqueio";
    case "desbloqueou":
      return "desbloqueou o número";
    case "liberou_faltas":
      return "liberou a pessoa das faltas";
    case "cancelou_todos":
      return `cancelou ${contar(quantos ?? 0, "horário", "horários")} de uma vez`;
    case "marcou_de_novo":
      return `marcou de novo ${contar(quantos ?? 0, "horário", "horários")}`;
  }
}

function Horarios({ lista, fuso }: { lista: HorarioDoNumero[]; fuso: string }) {
  return (
    <ul className="max-h-60 divide-y divide-border overflow-y-auto rounded-md border border-border">
      {lista.map((h) => (
        <li key={h.id} className="px-3 py-2">
          <span className="font-medium">{formatQuando(h.inicio, fuso)}</span>
          <span className="block text-muted-foreground">
            {[h.servico ?? "Atendimento", h.profissional].filter(Boolean).join(", com ")}
            {h.de ? ` (${h.de})` : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Faltas do número, cancelar tudo, marcar de novo e o registro. A recepção vê só as faltas. */
export function FaltasEHorariosDoNumero({ fichaId, fuso }: { fichaId: string; fuso: string }) {
  const id = useId();
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [avisar, setAvisar] = useState(false);
  const [motivo, setMotivo] = useState<MotivoDoBloqueio | "">("");
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [recado, setRecado] = useState<string | null>(null);
  const [volta, setVolta] = useState<ResultadoDaVolta | null>(null);
  const marcacao = useQuery({
    queryKey: chaveDaMarcacao(fichaId),
    queryFn: () => marcacaoDaFicha(fichaId),
  });
  if (marcacao.isError) {
    return (
      <p role="alert" className="mt-4 text-sm text-destructive">
        Não deu para ver as faltas e os horários deste número. Feche a ficha e abra de novo.
      </p>
    );
  }
  const m = marcacao.data;
  if (!m) return null;
  const saem = m.horarios.filter((h) => !h.pagamento);
  const ficam = m.horarios.length - saem.length;
  if (
    !m.faltas &&
    !m.horarios.length &&
    !m.volta &&
    !m.volta_encerrada_pelo_fuso &&
    !m.registro.length &&
    !recado
  )
    return null;

  async function gravar(acao: () => Promise<void>, falha: string) {
    setGravando(true);
    setErro(null);
    setRecado(null);
    setVolta(null);
    try {
      await acao();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, falha));
    } finally {
      setGravando(false);
    }
  }
  const reler = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: chaveDaMarcacao(fichaId) }),
      qc.invalidateQueries({ queryKey: ["bloqueio-da-ficha", fichaId] }),
      qc.invalidateQueries({ queryKey: ["ficha-do-cliente-historico"] }),
    ]);

  const cancelar = () =>
    gravar(async () => {
      const r = await cancelarDoNumero(
        fichaId,
        saem.map((h) => h.id),
        avisar,
        motivo || null,
      );
      await reler();
      if (!r.ok) {
        setErro("Os horários mudaram enquanto você olhava. Nada foi cancelado: confira a lista.");
        return;
      }
      setAberto(false);
      setAvisar(false);
      setMotivo("");
      const deFora =
        ficam > 0
          ? ` ${contar(ficam, "tem pagamento on-line e precisa ser cancelado", "têm pagamento on-line e precisam ser cancelados")} pela agenda.`
          : "";
      setRecado(`${contar(r.cancelados, "horário cancelado", "horários cancelados")}.${deFora}`);
    }, "Não deu para cancelar. Nada mudou. Tente de novo.");

  const alerta = erro && (
    <p role="alert" className="text-destructive">
      {erro}
    </p>
  );

  return (
    <section
      aria-labelledby={`${id}-titulo`}
      className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm"
    >
      <h3 id={`${id}-titulo`} className="font-semibold">
        Faltas e horários deste telefone
      </h3>
      {m.faltas > 0 && (
        <p>
          Faltou {contar(m.faltas, "vez", "vezes")} nos últimos 6 meses.
          {m.barrada &&
            " Pela regra de faltas, esta pessoa só marca sozinha pagando on-line. A equipe pode marcar pela agenda."}
        </p>
      )}
      {m.faltas > 0 && !!m.faltou_em?.length && (
        <p className="text-muted-foreground">
          Faltas em:{" "}
          {m.faltou_em
            .slice(-3)
            .map((quando) => formatQuando(quando, fuso))
            .join(", ")}
          {m.faltou_em.length > 3 && ` e mais ${m.faltou_em.length - 3}`}.
        </p>
      )}
      {m.pode_mudar && m.faltas > 0 && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 w-full sm:w-auto"
          disabled={gravando}
          onClick={() =>
            void gravar(async () => {
              qc.setQueryData(chaveDaMarcacao(fichaId), await liberarFaltas(fichaId));
              setRecado("Pessoa liberada. A conta de faltas recomeça agora.");
            }, "Não deu para liberar. Tente de novo.")
          }
        >
          Liberar esta pessoa
        </Button>
      )}

      {m.horarios.length > 0 && (
        <div className="space-y-2">
          <p>
            {contar(m.horarios.length, "horário marcado", "horários marcados")} daqui para a frente.
            {ficam > 0 &&
              ` ${contar(ficam, "tem", "têm")} pagamento on-line e não sai junto: cancele pela agenda, onde você decide a devolução.`}
          </p>
          {saem.length > 0 && (
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={gravando}
              onClick={() => {
                setErro(null);
                setAberto(true);
              }}
            >
              Cancelar todos os horários deste telefone
            </Button>
          )}
        </div>
      )}

      {m.volta_encerrada_pelo_fuso && (
        <p>
          O fuso do estabelecimento mudou depois do cancelamento: os horários antigos não dão para
          marcar de novo daqui. Marque pela agenda.
        </p>
      )}
      {m.volta && (
        <div className="space-y-2">
          <p>
            {contar(m.volta.quantos, "horário cancelado", "horários cancelados")} de uma vez. Dá
            para marcar de novo até {formatQuando(m.volta.ate, fuso)}, se a vaga ainda estiver
            livre. A pessoa não recebe aviso: combine com ela.
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 w-full sm:w-auto"
            disabled={gravando}
            onClick={() => {
              const lote = m.volta?.lote;
              if (!lote) return;
              void gravar(async () => {
                setVolta(await marcarDeNovo(fichaId, lote));
                await reler();
              }, "Não deu para marcar de novo. Tente de novo.");
            }}
          >
            Marcar de novo
          </Button>
        </div>
      )}
      {volta && (
        <div role="status" className="space-y-1">
          <p>
            {volta.marcados > 0
              ? `${contar(volta.marcados, "horário marcado", "horários marcados")} de novo.`
              : "Nenhum horário foi marcado de novo."}
          </p>
          {volta.falhas.length > 0 && (
            <ul className="list-disc pl-5">
              {volta.falhas.map((f) => (
                <li key={f.inicio}>
                  {formatQuando(f.inicio, fuso)}, {f.servico ?? "Atendimento"}:{" "}
                  {f.ocupado ? "o horário já foi ocupado." : "marque pela agenda."}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {recado && <p role="status">{recado}</p>}
      {!aberto && alerta}

      {m.registro.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">
            Quem mudou o quê
          </summary>
          <ul className="space-y-1 text-muted-foreground">
            {m.registro.map((r) => (
              <li key={`${r.em}-${r.acao}`}>
                {formatQuando(r.em, fuso)}: {r.quem} {textoDoRegistro(r)}.
              </li>
            ))}
          </ul>
        </details>
      )}

      <AlertDialog
        open={aberto}
        onOpenChange={(v) => {
          if (gravando) return;
          setAberto(v);
          // quem desiste não reabre com "avisar" e "bloquear" já marcados
          if (!v) {
            setAvisar(false);
            setMotivo("");
            setErro(null);
          }
        }}
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto text-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>
              Cancelar {contar(saem.length, "horário", "horários")} deste telefone?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Por 24 horas você pode marcar de novo os que ainda tiverem a vaga livre. Sessão de
              pacote volta para o saldo, se o pacote ainda valer.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Horarios lista={saem} fuso={fuso} />
          <label className="flex min-h-11 items-start gap-3 py-2">
            <input
              type="checkbox"
              className="mt-0.5 size-5"
              checked={avisar}
              disabled={gravando}
              onChange={(e) => setAvisar(e.target.checked)}
            />
            <span>
              Avisar pelo WhatsApp
              <span className="block text-muted-foreground">
                Uma mensagem só, com todos os horários. Se a reserva é falsa, o número pode ser de
                quem não sabe de nada.
              </span>
            </span>
          </label>
          <label className="grid gap-1.5">
            Bloquear também este número por 6 meses
            <select
              className="h-11 rounded-md border border-input bg-background px-3"
              value={motivo}
              disabled={gravando}
              onChange={(e) => setMotivo(e.target.value as MotivoDoBloqueio | "")}
            >
              <option value="">Não bloquear</option>
              {Object.entries(MOTIVOS_DO_BLOQUEIO).map(([valor, rotulo]) => (
                <option key={valor} value={valor}>
                  Sim, por: {rotulo.toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          {alerta}
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11" disabled={gravando}>
              Voltar
            </AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              disabled={gravando || saem.length === 0}
              onClick={() => void cancelar()}
            >
              {gravando ? "Cancelando…" : `Cancelar ${contar(saem.length, "horário", "horários")}`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

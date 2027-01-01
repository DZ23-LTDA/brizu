import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";

import { CLASSE_DO_SELECT } from "@/components/agenda/blocks-panel";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  type AcaoNoHorario,
  type HorarioParaResolver,
  listarHorariosDaAusencia,
  resolverHorario,
} from "@/lib/ausencia.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { horarioNaLoja, rotuloDia, diaNaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type Props = {
  ausenciaId: string;
  /** quem não vem: se o horário já é de outra pessoa, o banco recusa */
  profissionalId: string;
  nome: string;
  fuso: string;
  aoFechar: () => void;
  onMudou?: () => void;
};

function acaoDe(h: HorarioParaResolver, escolha: string, de: string): AcaoNoHorario | null {
  if (escolha === "oferecer" || escolha === "cancelar") return { acao: escolha, id: h.id };
  return escolha ? { acao: "passar", id: h.id, de, para: escolha, inicio: h.inicio } : null;
}

function rotuloDaEscolha(h: HorarioParaResolver, escolha: string): string {
  if (escolha === "oferecer") return "Oferecer novo horário";
  if (escolha === "cancelar") return "Cancelar";
  return `Passar para ${h.para.find((p) => p.id === escolha)?.nome ?? ""}`;
}

/** Os horários de quem não vem: escolhe por cliente, confere tudo e só então confirma. */
export function HorariosParaResolver({
  ausenciaId,
  profissionalId,
  nome,
  fuso,
  aoFechar,
  onMudou,
}: Props) {
  const doRamo = useTextoDoRamo();
  const listarFn = useServerFn(listarHorariosDaAusencia);
  const resolverFn = useServerFn(resolverHorario);
  const cliente = useQueryClient();
  const lista = useQuery({
    queryKey: ["horarios-da-ausencia", ausenciaId],
    queryFn: () => listarFn({ data: { id: ausenciaId } }),
  });
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});
  const [conferindo, setConferindo] = useState(false);
  const [falhas, setFalhas] = useState<Record<string, string>>({});

  const horarios = lista.data ?? [];
  const escolhidos = horarios.filter((h) => escolhas[h.id]);
  const quando = (h: HorarioParaResolver) =>
    `${rotuloDia(diaNaLoja(h.inicio, fuso))}, ${horarioNaLoja(h.inicio, fuso)}`;
  const quem = (h: HorarioParaResolver) =>
    [h.cliente ?? doRamo("Cliente"), h.servico].filter(Boolean).join(", ");

  const aplicar = useMutation({
    mutationFn: async () => {
      const erros: Record<string, string> = {};
      // em ordem, um por um: cada horário é uma gravação
      for (const h of escolhidos) {
        const acao = acaoDe(h, escolhas[h.id], profissionalId);
        if (!acao) continue;
        const recusa = await resolverFn({ data: acao }).catch(mensagemDeErroParaTela);
        if (recusa) erros[h.id] = recusa;
      }
      return erros;
    },
    onSuccess: (erros) => {
      setFalhas(erros);
      setEscolhas({});
      setConferindo(false);
      void cliente.invalidateQueries({ queryKey: ["horarios-da-ausencia", ausenciaId] });
      void cliente.invalidateQueries({ queryKey: ["ausencias"] });
      onMudou?.();
    },
  });
  const ocupado = aplicar.isPending;

  return (
    <Dialog open onOpenChange={(v) => !v && !ocupado && aoFechar()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Horários para resolver</DialogTitle>
          <DialogDescription>
            {conferindo
              ? doRamo(
                  "Confira antes de confirmar. O cliente recebe um aviso só, com tudo o que mudou.",
                )
              : nome}
          </DialogDescription>
        </DialogHeader>

        {lista.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            Não deu para carregar os horários.
            <Button size="sm" variant="outline" onClick={() => void lista.refetch()}>
              Tentar de novo
            </Button>
          </div>
        ) : lista.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Carregando…
          </p>
        ) : horarios.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nenhum horário para resolver.</p>
        ) : (
          <ul className="space-y-3">
            {(conferindo ? escolhidos : horarios).map((h) => (
              <li key={h.id} className="space-y-2 rounded-md border border-border p-2">
                <div className="text-sm font-medium">{quando(h)}</div>
                <div className="break-words text-xs text-muted-foreground">{quem(h)}</div>
                {conferindo ? (
                  <div className="text-sm">{rotuloDaEscolha(h, escolhas[h.id])}</div>
                ) : h.sinal === "andamento" ? (
                  <div className="text-sm">Aguarde o pagamento terminar.</div>
                ) : (
                  <>
                    <select
                      className={CLASSE_DO_SELECT}
                      aria-label={`O que fazer com ${quem(h)}, ${quando(h)}`}
                      value={escolhas[h.id] ?? ""}
                      onChange={(e) => setEscolhas((a) => ({ ...a, [h.id]: e.target.value }))}
                    >
                      <option value="">Deixar como está</option>
                      {h.para.map((p) => (
                        <option key={p.id} value={p.id}>
                          Passar para {p.nome}
                        </option>
                      ))}
                      <option value="oferecer">Oferecer novo horário</option>
                      {!h.sinal && <option value="cancelar">Cancelar</option>}
                    </select>
                    {h.sinal === "pago" && (
                      <p className="text-xs text-muted-foreground">
                        Tem sinal pago. Só a dona ou a sócia pode cancelar com devolução, pelo
                        horário na agenda.
                      </p>
                    )}
                  </>
                )}
                {falhas[h.id] && (
                  <p role="alert" className="text-sm text-destructive">
                    {falhas[h.id]}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <Button
            variant="outline"
            disabled={ocupado}
            onClick={() => (conferindo ? setConferindo(false) : aoFechar())}
          >
            Voltar
          </Button>
          <Button
            disabled={ocupado || escolhidos.length === 0}
            onClick={() => (conferindo ? aplicar.mutate() : setConferindo(true))}
          >
            {ocupado && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {conferindo ? "Confirmar" : "Conferir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

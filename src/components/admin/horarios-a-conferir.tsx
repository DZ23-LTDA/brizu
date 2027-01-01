import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/aviso";
import { chaveDosGrupos } from "@/lib/clientes/conciliacao-de-telefones";
import {
  chaveDosHorarios,
  lerHorariosAConferir,
  mensagemDoMover,
  motivoNaTela,
  moverHorarios,
} from "@/lib/clientes/horarios-a-conferir";
import { formatQuando } from "@/lib/comum/datetime";

type Ficha = { id: string; nome: string };

/**
 * Alguém marcou sem entrar na conta com o número de quem já tem conta (3411). A equipe pergunta quem é e, se for a
 * mesma pessoa, passa os horários para a ficha dela. Outra pessoa: corrige-se o telefone, no botão da ficha.
 */
export function HorariosAConferir({
  shopId,
  fuso,
  de,
  para,
}: {
  shopId: string;
  /** shops.timezone: a hora é a da loja */
  fuso: string;
  de: Ficha;
  para: Ficha;
}) {
  const fila = useQueryClient();
  const [confirmar, setConfirmar] = useState(false);
  const horarios = useQuery({
    queryKey: chaveDosHorarios(de.id),
    queryFn: () => lerHorariosAConferir(de.id),
  });
  const mover = useMutation({
    mutationFn: (ids: string[]) => moverHorarios(ids, para.id),
    onSuccess: (n) =>
      toast.success(
        n === 1
          ? `Horário passado para ${para.nome}.`
          : `${n} horários passados para ${para.nome}.`,
      ),
    onError: (erro) => toast.error(mensagemDoMover(erro)),
    // com erro no meio, os que já foram movidos saem da lista
    onSettled: () => {
      setConfirmar(false);
      void fila.invalidateQueries({ queryKey: chaveDosHorarios(de.id) });
      void fila.invalidateQueries({ queryKey: chaveDosGrupos(shopId) });
    },
  });

  if (horarios.isPending)
    return (
      <p role="status" className="mt-3 text-xs text-muted-foreground">
        Carregando os horários desta ficha…
      </p>
    );
  if (horarios.isError)
    return (
      <div role="alert" className="mt-3 text-xs text-muted-foreground">
        <p>Não foi possível carregar os horários desta ficha.</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2"
          onClick={() => void horarios.refetch()}
        >
          Tentar de novo
        </Button>
      </div>
    );
  if (horarios.data.length === 0) return null;

  const podem = horarios.data.filter((h) => !h.motivo).map((h) => h.id);
  return (
    <div className="mt-3 border-t border-border/70 pt-3" data-testid="horarios-a-conferir">
      <p className="text-xs text-muted-foreground">
        Marcado sem entrar na conta, com o número de {para.nome}. Confirme com a pessoa quem é.
      </p>
      <ul className="mt-2 space-y-1 text-sm">
        {horarios.data.map((h) => (
          <li key={h.id}>
            <span className="tabular-nums">{formatQuando(h.inicio, fuso)}</span>
            {h.servico ? `, ${h.servico}` : ""}
            {h.motivo ? (
              <span className="block text-xs text-muted-foreground">{motivoNaTela(h, fuso)}</span>
            ) : null}
          </li>
        ))}
      </ul>
      {podem.length > 0 ? (
        <Button
          type="button"
          size="sm"
          className="mt-3 min-h-11"
          disabled={mover.isPending}
          onClick={() => setConfirmar(true)}
        >
          {mover.isPending ? "Passando…" : "É a mesma pessoa"}
        </Button>
      ) : null}
      <AlertDialog open={confirmar} onOpenChange={setConfirmar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Passar {podem.length === 1 ? "o horário" : `${podem.length} horários`} para{" "}
              {para.nome}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {para.nome} passa a ver o horário no app, e os pontos e pagamentos dele vão junto. Só
              confirme se falou com a pessoa: não dá para desfazer por aqui.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => mover.mutate(podem)}>Passar</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatTimeBR } from "@/lib/comum/format";
import type { AtendimentoSemComanda } from "@/lib/financeiro/abrir-comanda";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/**
 * "Nova comanda" num dia com atendimentos sem comanda: avisa e oferece ligar a um deles, sem impedir a
 * comanda avulsa. Ligada, a venda não soma com a conclusão do atendimento.
 */
export function EscolherAtendimento({
  atendimentos,
  fuso,
  ocupado,
  onLigar,
  onAvulsa,
  onFechar,
}: {
  /** `null` = não deu para conferir os atendimentos de hoje */
  atendimentos: AtendimentoSemComanda[] | null;
  /** o relógio do estabelecimento (shops.timezone) */
  fuso: string;
  ocupado: boolean;
  onLigar: (appointmentId: string) => void;
  onAvulsa: () => void;
  onFechar: () => void;
}) {
  const doRamo = useTextoDoRamo();
  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !ocupado && onFechar()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Esta comanda é de um atendimento de hoje?</DialogTitle>
          <DialogDescription>
            {atendimentos
              ? doRamo(
                  "Escolha o atendimento para a comanda já abrir com cliente, profissional e serviço, e para o valor entrar uma vez só no financeiro.",
                )
              : "Não foi possível conferir os atendimentos de hoje. Se esta comanda é de um atendimento, abra por ele em Hoje ou na Agenda, para o valor não entrar duas vezes no financeiro."}
          </DialogDescription>
        </DialogHeader>
        {atendimentos ? (
          <ul className="max-h-[50vh] space-y-2 overflow-y-auto">
            {atendimentos.map((a) => (
              <li key={a.id}>
                <Button
                  variant="outline"
                  className="h-auto min-h-11 w-full justify-start whitespace-normal text-left"
                  disabled={ocupado}
                  onClick={() => onLigar(a.id)}
                >
                  {formatTimeBR(a.starts_at, fuso)}, {a.client?.name ?? doRamo("Cliente")} (
                  {a.service?.name ?? "Serviço"})
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" disabled={ocupado} onClick={onFechar}>
            Voltar
          </Button>
          <Button variant="secondary" disabled={ocupado} onClick={onAvulsa}>
            Abrir comanda avulsa
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

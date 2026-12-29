import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  chaveDosProfissionais,
  lerProfissionais,
  marcarQuemFez,
  type ServicoDaComanda,
} from "@/lib/financeiro/quem-fez";

const NINGUEM = "ninguem";

/** Embaixo do serviço que a equipe incluiu. Aberta: escolhe. Fechada: só diz. */
export function QuemFez({
  shopId,
  item,
  nome,
  sugerido,
  aberta,
  repetido,
  onMudou,
}: {
  shopId: string;
  item: ServicoDaComanda;
  nome: string;
  /** o profissional da comanda: a tela sugere, a pessoa confirma */
  sugerido: string | null;
  aberta: boolean;
  /** o mesmo serviço já veio do agendamento */
  repetido: boolean;
  onMudou: () => void;
}) {
  const [gravando, setGravando] = useState(false);
  const equipe = useQuery({
    queryKey: chaveDosProfissionais(shopId),
    queryFn: () => lerProfissionais(shopId),
  });
  const todos = equipe.data ?? [];
  const escolhido = todos.find((p) => p.id === item.professional_id);
  const sugestao = item.professional_id
    ? undefined
    : todos.find((p) => p.id === sugerido && p.active);

  async function marcar(profissional: string | null) {
    setGravando(true);
    try {
      await marcarQuemFez(item.id, profissional);
      onMudou();
    } catch (e) {
      toast.error(
        e instanceof ErroComMensagemPronta
          ? e.message
          : mensagemDeErroParaTela(e, "Não foi possível dizer quem fez. Tente de novo."),
      );
    } finally {
      setGravando(false);
    }
  }

  if (!aberta) {
    if (item.professional_id && !escolhido) return null;
    return (
      <p className="text-xs text-muted-foreground">
        {escolhido ? `Feito por ${escolhido.name}` : "Sem dizer quem fez"}
      </p>
    );
  }
  if (equipe.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
        <span>Não foi possível ver os profissionais.</span>
        <Button size="sm" variant="outline" onClick={() => void equipe.refetch()}>
          Tentar de novo
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-2 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={item.professional_id ?? ""}
          onValueChange={(v) => void marcar(v === NINGUEM ? null : v)}
          disabled={gravando || !equipe.isSuccess}
        >
          <SelectTrigger className="w-full sm:w-56" aria-label={`Quem fez ${nome}`}>
            <SelectValue placeholder="Quem fez?" />
          </SelectTrigger>
          <SelectContent>
            {todos
              .filter((p) => p.active || p.id === item.professional_id)
              .map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.name}
                </SelectItem>
              ))}
            {item.professional_id && <SelectItem value={NINGUEM}>Não dizer quem fez</SelectItem>}
          </SelectContent>
        </Select>
        {sugestao && (
          <Button
            size="sm"
            variant="outline"
            disabled={gravando}
            aria-label={`${nome}: foi ${sugestao.name}`}
            onClick={() => void marcar(sugestao.id)}
          >
            Foi {sugestao.name}
          </Button>
        )}
      </div>
      {repetido && (
        <p role="status" className="text-xs text-status-aviso-fg">
          Este serviço já veio do agendamento. Se foi feito uma vez só, remova este: ele seria
          cobrado duas vezes e a comissão sairia duas vezes.
        </p>
      )}
    </div>
  );
}

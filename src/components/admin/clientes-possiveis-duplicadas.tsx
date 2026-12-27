import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CorrigirTelefoneDialog } from "@/components/admin/corrigir-telefone-dialog";
import { HorariosAConferir } from "@/components/admin/horarios-a-conferir";
import {
  chaveDosGrupos,
  lerGruposAbertos,
  mensagemDaConciliacao,
  type GrupoAberto,
} from "@/lib/clientes/conciliacao-de-telefones";
import { dataCurta } from "@/lib/clientes/data-curta";
import { formatPhone } from "@/lib/comum/format";

const TITULO: Record<GrupoAberto["motivo"], string> = {
  duplicada: "Fichas com o mesmo telefone",
  troca_conflito: "Telefone trocado que já era de outra ficha",
  invalido: "Telefone fora do padrão",
};

type Alvo = { id: string; name: string; phone: string };

/**
 * As fichas que a forma canônica do telefone separou, para a equipe da loja
 * (R032: gestão e recepção). Só a gestão corrige o telefone (o banco confere).
 */
export function ClientesPossiveisDuplicadas({
  shopId,
  fuso,
  podeCorrigir,
}: {
  shopId: string;
  /** shops.timezone: o dia da última visita é o da loja */
  fuso: string;
  podeCorrigir: boolean;
}) {
  const grupos = useQuery({
    queryKey: chaveDosGrupos(shopId),
    queryFn: () => lerGruposAbertos(shopId),
  });
  const [corrigir, setCorrigir] = useState<Alvo | null>(null);

  if (grupos.isPending) {
    return (
      <div
        className="flex justify-center p-12"
        role="status"
        aria-label="Carregando possíveis duplicadas"
      >
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }
  if (grupos.isError) {
    return (
      <div role="alert" className="py-12 text-center text-sm text-muted-foreground">
        <p>
          {mensagemDaConciliacao(grupos.error) ??
            "Não foi possível carregar as possíveis duplicadas."}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => void grupos.refetch()}
        >
          Tentar de novo
        </Button>
      </div>
    );
  }
  if (grupos.data.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground" data-testid="duplicadas-vazio">
        Nenhuma ficha para conferir.
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Estas fichas dividem um telefone ou têm um número que o sistema não aceita.{" "}
        {podeCorrigir
          ? "Dê o número certo a cada uma: o grupo sai da lista sozinho quando nenhum número se repete."
          : "Peça à gestão do estabelecimento para corrigir o telefone de cada uma: o grupo sai da lista sozinho quando nenhum número se repete."}{" "}
        Juntar fichas da mesma pessoa ainda não está disponível.
      </p>
      <ul className="space-y-4">
        {grupos.data.map((g) => {
          const dona = g.fichas.find((f) => f.titular && !f.marcada);
          return (
            <li
              key={g.id}
              className="rounded-xl border border-border bg-card p-4"
              data-testid="grupo-duplicado"
            >
              <h2 className="text-sm font-semibold">{TITULO[g.motivo]}</h2>
              <ul className="mt-3 grid gap-3 md:grid-cols-2">
                {g.fichas.map((f) => (
                  <li key={f.id} className="rounded-lg border border-border/70 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium break-words">{f.nome}</span>
                      {f.titular && <Badge variant="secondary">Titular</Badge>}
                      {f.marcada && <Badge variant="outline">Sem número próprio</Badge>}
                      {f.arquivada && <Badge variant="outline">Arquivada</Badge>}
                    </div>
                    <div className="mt-1 text-sm tabular-nums">
                      {f.telefone ? formatPhone(f.telefone) : "Sem telefone"}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {f.atendimentos} {f.atendimentos === 1 ? "atendimento" : "atendimentos"}
                      {" · "}última visita: {dataCurta(f.ultimaVisita, fuso)}
                    </div>
                    {podeCorrigir && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="mt-3"
                        aria-label={`Corrigir telefone de ${f.nome}`}
                        onClick={() => setCorrigir({ id: f.id, name: f.nome, phone: f.telefone })}
                      >
                        Corrigir telefone
                      </Button>
                    )}
                    {f.marcada && dona ? (
                      <HorariosAConferir shopId={shopId} fuso={fuso} de={f} para={dona} />
                    ) : null}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>

      {podeCorrigir && (
        <CorrigirTelefoneDialog
          shopId={shopId}
          cliente={corrigir}
          onOpenChange={(aberto) => !aberto && setCorrigir(null)}
        />
      )}
    </div>
  );
}

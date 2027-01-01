import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { formatDateBR } from "@/lib/comum/format";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";
import { listarIndicacoes } from "@/lib/plataforma/indicacoes.functions";

const SITUACOES: Record<string, string> = {
  registrada: "Registrada",
  conferir: "Conferir",
  recusada: "Recusada",
};

const MOTIVOS: Record<string, string> = {
  mesma_dona: "mesma dona ou sócia",
  mesma_equipe: "a dona nova é da equipe de quem indicou",
  mesmo_contato: "mesmo e-mail ou telefone confirmado",
  mesmo_documento: "mesmo CNPJ ou CPF",
  mais_novo: "quem indicou é mais novo que o indicado",
  suspenso: "quem indicou estava suspenso",
};

/** Quem indicou quem, com o que a dona não vê: o motivo da recusa e se o indicado assinou (20261124003760). */
export function IndicacoesEntreEstabelecimentos() {
  const listarFn = useServerFn(listarIndicacoes);
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ["indicacoes-entre-estabelecimentos"],
    queryFn: () => listarFn(),
  });

  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="text-lg font-bold">Indicações entre estabelecimentos</h2>
        <p className="text-sm text-muted-foreground">
          As 200 mais recentes. A recompensa está desligada: nada é creditado.
        </p>
      </div>
      {isError ? (
        <AvisoDeErro
          mensagem="Não foi possível ler as indicações."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      ) : isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando as indicações…
        </p>
      ) : data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma indicação ainda.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {data.map((i) => (
            <li key={`${i.criada_em}-${i.indicado}-${i.indicador}`} className="px-3 py-2 text-sm">
              <p className="break-words">
                <strong>{i.indicador}</strong> indicou <strong>{i.indicado}</strong>
              </p>
              <p className="text-muted-foreground">
                {formatDateBR(i.criada_em, FUSO_PLATAFORMA)} · {SITUACOES[i.situacao] ?? i.situacao}
                {i.motivo ? `: ${MOTIVOS[i.motivo] ?? i.motivo}` : ""} ·{" "}
                {i.assinou ? "o indicado assinou" : "o indicado não assinou"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

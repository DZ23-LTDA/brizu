import { useCallback, useEffect, useRef, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { SaldoDoPeriodo } from "@/components/clube/saldo-do-clube";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatCents } from "@/lib/comum/format";
import {
  CICLO,
  SITUACAO,
  explicarSituacao,
  lerMeusClubes,
  type MeuClube,
} from "@/lib/financeiro/clube";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** Os clubes de quem está logado. Quem não participa de nenhum não vê a seção. */
export function MeusClubes() {
  const [clubes, setClubes] = useState<MeuClube[]>([]);
  const [falhou, setFalhou] = useState(false);
  const ultima = useRef(0);

  const carregar = useCallback(() => {
    const minha = ++ultima.current;
    setFalhou(false);
    lerMeusClubes().then(
      (lidos) => ultima.current === minha && setClubes(lidos),
      (e) => {
        logger.error("[clube] clubes do cliente não carregaram", resumoDoErro(e));
        if (ultima.current === minha) setFalhou(true);
      },
    );
  }, []);
  useEffect(() => {
    carregar();
    return () => {
      ultima.current += 1;
    };
  }, [carregar]);

  if (falhou) {
    return <AvisoDeErro mensagem="Não foi possível carregar o seu clube." onTentar={carregar} />;
  }
  if (clubes.length === 0) return null;
  return (
    <section aria-labelledby="meu-clube" className="space-y-3">
      <div>
        <h2 id="meu-clube" className="text-xl font-bold">
          Meu clube
        </h2>
        <p className="text-sm text-muted-foreground">
          O benefício é descontado quando o atendimento é concluído. O que sobrar não passa para o
          período seguinte.
        </p>
      </div>
      {clubes.map((c) => (
        <Card key={c.id} className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="break-words font-semibold">{c.plano}</h3>
              <p className="text-sm text-muted-foreground">
                {c.loja}, {formatCents(c.preco_centavos)} {CICLO[c.ciclo]}
              </p>
            </div>
            <Badge variant={c.situacao === "em_dia" ? "default" : "secondary"}>
              {SITUACAO[c.situacao]}
            </Badge>
          </div>
          <p className="text-sm">{explicarSituacao(c)}</p>
          {c.situacao !== "encerrado" && (
            <>
              <SaldoDoPeriodo saldo={c.saldo} />
              <p className="text-xs text-muted-foreground">
                Para pagar ou encerrar, fale com o estabelecimento.
              </p>
            </>
          )}
        </Card>
      ))}
    </section>
  );
}

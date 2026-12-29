import { useState } from "react";
import { Plus } from "lucide-react";

import { EncerrarClube } from "@/components/clube/encerrar-clube";
import { IncluirNoClube } from "@/components/clube/incluir-no-clube";
import { ReceberClube } from "@/components/clube/receber-clube";
import { SaldoDoPeriodo } from "@/components/clube/saldo-do-clube";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatCents } from "@/lib/comum/format";
import {
  CICLO,
  SITUACAO,
  explicarSituacao,
  type Assinante,
  type ClubesDoEstabelecimento,
} from "@/lib/financeiro/clube";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type Aberto = { acao: "incluir" } | { acao: "receber" | "encerrar"; quem: Assinante };

/** Quem está no clube, o que resta a cada um e o que a pessoa logada pode fazer. */
export function AssinantesDoClube({
  loja,
  dados,
  onMudou,
}: {
  loja: string;
  dados: ClubesDoEstabelecimento;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [aberto, setAberto] = useState<Aberto | null>(null);
  const fechar = () => setAberto(null);
  const semPlano = dados.planos.length === 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground">
          O benefício é descontado quando o atendimento é concluído ou a comanda é aberta. Pagamento
          on-line do atendimento não gasta o benefício.
        </p>
        {dados.pode_receber && !semPlano && (
          <Button onClick={() => setAberto({ acao: "incluir" })}>
            <Plus className="mr-2 h-4 w-4" />
            {doRamo("Incluir cliente")}
          </Button>
        )}
      </div>
      {!dados.pode_receber && (
        <Card className="p-4 text-sm" role="status">
          {doRamo(
            "Com o plano do Brizu atual não dá para incluir nem receber. O período já pago pelos clientes continua valendo.",
          )}
        </Card>
      )}
      {semPlano && dados.pode_receber && (
        <Card className="p-4 text-sm" role="status">
          {dados.gestao
            ? "Para incluir alguém, crie um plano na aba Planos e escolha os serviços que ele cobre."
            : "Ainda não há plano com benefício. Peça a quem cuida da gestão para criar um."}
        </Card>
      )}
      {dados.assinantes.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Ninguém no clube ainda.
        </Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {dados.assinantes.map((a) => (
            <li key={a.id}>
              <Card className="h-full space-y-3 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="break-words font-semibold">{a.cliente}</h2>
                    <p className="text-sm text-muted-foreground">
                      {a.plano}, {formatCents(a.preco_centavos)} {CICLO[a.ciclo]}
                    </p>
                  </div>
                  <Badge variant={a.situacao === "em_dia" ? "default" : "secondary"}>
                    {SITUACAO[a.situacao]}
                  </Badge>
                </div>
                <p className="text-sm">{explicarSituacao(a)}</p>
                {a.situacao !== "encerrado" && (
                  <>
                    <SaldoDoPeriodo saldo={a.saldo} />
                    <div className="flex flex-wrap gap-2">
                      {dados.pode_receber && a.recebe_agora && (
                        <Button
                          size="sm"
                          aria-label={`Recebi de ${a.cliente}`}
                          onClick={() => setAberto({ acao: "receber", quem: a })}
                        >
                          Recebi
                        </Button>
                      )}
                      {dados.gestao && (a.situacao !== "nao_renova" || dados.pode_devolver) && (
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Encerrar o clube de ${a.cliente}`}
                          onClick={() => setAberto({ acao: "encerrar", quem: a })}
                        >
                          Encerrar
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
      {aberto?.acao === "incluir" && (
        <IncluirNoClube loja={loja} planos={dados.planos} onFechar={fechar} onMudou={onMudou} />
      )}
      {aberto?.acao === "receber" && (
        <ReceberClube assinante={aberto.quem} onFechar={fechar} onMudou={onMudou} />
      )}
      {aberto?.acao === "encerrar" && (
        <EncerrarClube
          assinante={aberto.quem}
          podeDevolver={dados.pode_devolver}
          onFechar={fechar}
          onMudou={onMudou}
        />
      )}
    </div>
  );
}

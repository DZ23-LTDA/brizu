import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Crown, Loader2 } from "lucide-react";

import { SimpleCrud } from "@/components/admin/simple-crud";
import { moneyCents } from "@/components/admin/simple-crud-format";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { AssinantesDoClube } from "@/components/clube/assinantes";
import { BeneficiosDoPlano } from "@/components/clube/beneficios-do-plano";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import {
  lerClubes,
  textoDosBeneficios,
  type BeneficioDoClube,
  type ClubesDoEstabelecimento,
} from "@/lib/financeiro/clube";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/clubes")({
  component: ClubesPage,
});

function ClubesPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });
  const loja = shop?.id ?? null;
  const { dados, carregado, iniciar } = useDadosDaLoja<ClubesDoEstabelecimento | null>(loja, null);
  const [falhou, setFalhou] = useState(false);

  const carregar = useCallback(() => {
    if (!loja) return;
    const carga = iniciar(loja);
    setFalhou(false);
    lerClubes(loja).then(carga.gravar, (e) => {
      logger.error("[clube] assinantes não carregaram", resumoDoErro(e));
      if (carga.vale()) setFalhou(true);
    });
  }, [loja, iniciar]);
  useEffect(() => carregar(), [carregar]);

  return (
    <div className="container mx-auto space-y-6 px-4 py-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Crown className="h-6 w-6 text-primary" aria-hidden="true" /> Clubes de Assinatura
        </h1>
        <p className="text-sm text-muted-foreground">
          {doRamo(
            "O cliente paga por período e tem serviços incluídos. O pagamento é recebido por você, no estabelecimento.",
          )}
        </p>
      </div>
      {falhou ? (
        <AvisoDeErro mensagem="Não foi possível carregar o clube." onTentar={carregar} />
      ) : !loja || !carregado || !dados ? (
        <div className="flex justify-center py-12" role="status" aria-label="Carregando o clube">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      ) : dados.gestao ? (
        <Tabs
          key={loja}
          defaultValue={dados.assinantes.length > 0 ? "assinantes" : "planos"}
          onValueChange={(aba) => aba === "assinantes" && carregar()}
        >
          <TabsList>
            <TabsTrigger value="assinantes">Assinantes</TabsTrigger>
            <TabsTrigger value="planos">Planos</TabsTrigger>
          </TabsList>
          <TabsContent value="assinantes">
            <AssinantesDoClube loja={loja} dados={dados} onMudou={carregar} />
          </TabsContent>
          <TabsContent value="planos">
            <Planos loja={loja} />
          </TabsContent>
        </Tabs>
      ) : (
        <AssinantesDoClube key={loja} loja={loja} dados={dados} onMudou={carregar} />
      )}
    </div>
  );
}

function Planos({ loja }: { loja: string }) {
  const [versao, setVersao] = useState(0);
  const [aberto, setAberto] = useState<{
    id: string;
    nome: string;
    beneficios: BeneficioDoClube[];
  } | null>(null);

  return (
    <>
      <SimpleCrud
        key={versao}
        title="Planos do clube"
        description="Crie o plano e depois escolha os serviços que ele cobre."
        table="subscription_plans"
        // ninguém apaga pela sessão (`authenticated` não tem DELETE em subscription_plans): desative em vez de apagar
        allowDelete={false}
        fields={[
          { name: "name", label: "Nome", type: "text", required: true },
          { name: "description", label: "Descrição", type: "textarea" },
          { name: "price_cents", label: "Preço (R$)", type: "money_cents", required: true },
          {
            name: "billing_cycle",
            label: "Ciclo",
            type: "select",
            options: [
              { value: "monthly", label: "Mensal" },
              { value: "quarterly", label: "Trimestral" },
              { value: "yearly", label: "Anual" },
            ],
          },
          { name: "active", label: "Ativo", type: "boolean" },
        ]}
        columns={[
          { key: "name", label: "Nome" },
          { key: "price_cents", label: "Preço", render: (v) => moneyCents(v) },
          { key: "billing_cycle", label: "Ciclo" },
          { key: "active", label: "Ativo" },
          {
            key: "benefits",
            label: "Benefícios",
            render: (v, linha) => {
              const beneficios = v as BeneficioDoClube[];
              const nome = String(linha.name);
              const rotulo =
                beneficios.length > 0 ? textoDosBeneficios(beneficios) : "Escolher serviços";
              return (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-auto whitespace-normal text-left"
                  // o nome acessível começa pelo texto visível (WCAG 2.5.3) e diz de qual plano é
                  aria-label={`${rotulo}: benefícios de ${nome}`}
                  onClick={() => setAberto({ id: String(linha.id), nome, beneficios })}
                >
                  {rotulo}
                </Button>
              );
            },
          },
        ]}
      />
      {aberto && (
        <BeneficiosDoPlano
          loja={loja}
          plano={aberto}
          onFechar={() => setAberto(null)}
          onMudou={() => setVersao((n) => n + 1)}
        />
      )}
    </>
  );
}

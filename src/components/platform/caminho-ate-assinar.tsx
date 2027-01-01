import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { TRIAL_LABEL } from "@/lib/financeiro/billing/trial";
import { medicaoDoSiteLigada, ORIGENS, type Origem } from "@/lib/medicao/passos-do-site";
import {
  lerCaminhoAteAssinar,
  PERIODOS,
  type CaminhoAteAssinar,
  type Periodo,
} from "@/lib/plataforma/caminho-ate-assinar.functions";
import { porcento } from "@/lib/plataforma/numeros-da-plataforma";

const NOME_DO_PERIODO: Record<Periodo, string> = { 30: "30 dias", 90: "90 dias", 365: "12 meses" };

const NO_SITE = [
  ["negocios", "Viram a parte de negócios na página inicial"],
  ["planos", "Abriram a página de planos"],
  ["cadastro", "Começaram o cadastro"],
] as const;

const NO_BRIZU = [
  ["com_servico", "Cadastraram o primeiro serviço"],
  ["com_agendamento", "Marcaram o primeiro agendamento"],
  ["assinaram", "Assinaram um plano"],
] as const;

const NOME_DA_ORIGEM: Record<Origem, string> = {
  google: "Google",
  instagram: "Instagram",
  facebook: "Facebook",
  whatsapp: "WhatsApp",
  tiktok: "TikTok",
  youtube: "YouTube",
};

const numero = (n: number) => n.toLocaleString("pt-BR");

/** Do site até a assinatura, em dois quadros que não se comparam: um conta passagens, o outro conta empresas. */
export function CaminhoAteAssinar() {
  const ler = useServerFn(lerCaminhoAteAssinar);
  const [dias, setDias] = useState<Periodo>(30);
  const { data, isPending, isError, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: ["caminho-ate-assinar", dias],
    queryFn: () => ler({ data: { dias } }),
    placeholderData: keepPreviousData,
  });

  return (
    <Card className="space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Caminho até assinar</h2>
          <p className="text-sm text-muted-foreground">
            Onde as pessoas param, sem identificar ninguém.
          </p>
        </div>
        <div role="group" aria-label="Período" className="flex flex-wrap gap-2">
          {PERIODOS.map((p) => (
            <Button
              key={p}
              type="button"
              size="sm"
              variant={p === dias ? "default" : "outline"}
              aria-pressed={p === dias}
              className="any-pointer-coarse:min-h-11"
              onClick={() => setDias(p)}
            >
              {NOME_DO_PERIODO[p]}
            </Button>
          ))}
        </div>
      </div>

      {isError && (
        <AvisoDeErro
          mensagem="Não foi possível ler o caminho até assinar."
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}
      {(isPending || isPlaceholderData) && !isError && (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando as contagens…
        </p>
      )}
      {data && !isPlaceholderData && (
        <div className="grid gap-6 lg:grid-cols-2">
          <NoSite site={data.site} />
          <NoBrizu empresas={data.empresas} />
        </div>
      )}
    </Card>
  );
}

function NoSite({ site }: { site: CaminhoAteAssinar["site"] }) {
  const ligada = medicaoDoSiteLigada();
  const temVisita = Object.keys(site).length > 0;
  return (
    <section aria-labelledby="caminho-no-site" className="space-y-3 text-sm">
      <h3 id="caminho-no-site" className="font-medium">
        No site: passagens
      </h3>
      <p className="text-muted-foreground">
        Quantas vezes cada passo foi alcançado, não quantas pessoas: quem recarrega a página conta
        de novo. Quem já entrou na conta não conta.
      </p>
      {!ligada && <p>A contagem no site está desligada.</p>}
      {ligada && !temVisita && <p>Ainda sem visitas.</p>}
      {temVisita && (
        <>
          <ul className="divide-y rounded-lg border">
            {NO_SITE.map(([passo, rotulo]) => {
              const contado = site[passo];
              const origens = ORIGENS.filter((o) => contado?.origens[o]);
              return (
                <li key={passo} className="px-3 py-2">
                  <Linha rotulo={rotulo} valor={numero(contado?.total ?? 0)} />
                  {contado && origens.length > 0 && (
                    <p className="text-muted-foreground">
                      No mês passado:{" "}
                      {origens
                        .map((o) => `${NOME_DA_ORIGEM[o]} ${numero(contado.origens[o] ?? 0)}`)
                        .join(", ")}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="text-muted-foreground">
            A origem é sempre a do mês passado inteiro, arredondada para baixo de dez em dez. Só
            aparece com passagens bastantes para não apontar ninguém.
          </p>
        </>
      )}
    </section>
  );
}

function NoBrizu({ empresas }: { empresas: CaminhoAteAssinar["empresas"] }) {
  const { criadas } = empresas;
  return (
    <section aria-labelledby="caminho-no-brizu" className="space-y-3 text-sm">
      <h3 id="caminho-no-brizu" className="font-medium">
        No Brizu: empresas
      </h3>
      <p className="text-muted-foreground">
        Das empresas que a própria dona criou no período, quantas já chegaram a cada passo. Aqui são
        empresas, e não passagens: os dois quadros não se comparam.
      </p>
      {criadas === 0 ? (
        <p>Nenhuma empresa criada neste período.</p>
      ) : (
        <>
          <ul className="divide-y rounded-lg border">
            <li className="px-3 py-2">
              <Linha rotulo="Criaram a empresa" valor={numero(criadas)} />
            </li>
            {NO_BRIZU.map(([passo, rotulo]) => (
              <li key={passo} className="px-3 py-2">
                <Linha
                  rotulo={rotulo}
                  valor={`${numero(empresas[passo])} (${porcento((empresas[passo] / criadas) * 100)})`}
                />
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            A porcentagem é sobre as empresas criadas. Agendamento marcado só para testar também
            conta: não há como separar. O teste grátis dura {TRIAL_LABEL}, então empresa nova
            costuma ainda não ter assinado.
          </p>
          <p className="text-muted-foreground">
            Assinatura no cartão cancelada sem nunca ter sido paga também conta como assinada.
          </p>
        </>
      )}
    </section>
  );
}

function Linha({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <p className="flex items-baseline justify-between gap-3">
      <span>{rotulo}</span>
      <strong className="shrink-0 tabular-nums">{valor}</strong>
    </p>
  );
}

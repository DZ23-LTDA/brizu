import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { ListaDeMetas } from "@/components/metas/metas-da-equipe";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useActiveShop } from "@/hooks/use-active-shop";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  definirMeta,
  lerMetasDaEquipe,
  repetirMetas,
  type MetasDaEquipe,
} from "@/lib/financeiro/metas";
import {
  hojeNaLoja,
  inicioDoMes,
  inicioDoMesSeguinte,
  relogioDaLoja,
  rotuloDia,
  somarDias,
} from "@/lib/shop-clock";

export const Route = createFileRoute("/_authenticated/admin/metas")({
  head: () => ({ meta: [{ title: "Metas da equipe — Brizu" }] }),
  component: MetasPage,
});

const mesPorExtenso = (mes: string) => rotuloDia(mes, { month: "long", year: "numeric" });
const mesAnterior = (mes: string) => inicioDoMes(somarDias(mes, -1));

function MetasPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold md:text-3xl">Metas da equipe</h1>
        <p className="text-sm text-muted-foreground">
          Combine com cada profissional quanto atender no mês e acompanhe o andamento.
        </p>
      </div>
      {shop ? (
        // outro estabelecimento é outra equipe: o mês escolhido e a edição aberta não passam
        <MetasDoEstabelecimento key={shop.id} loja={shop.id} fuso={relogioDaLoja(shop)} />
      ) : lendoLoja ? (
        <Carregando />
      ) : (
        <p className="text-sm text-muted-foreground">
          Escolha um estabelecimento para ver as metas.
        </p>
      )}
    </div>
  );
}

function Carregando() {
  return (
    <div role="status" className="flex items-center gap-2 p-8 text-muted-foreground">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando…
    </div>
  );
}

function MetasDoEstabelecimento({ loja, fuso }: { loja: string; fuso: string }) {
  const queryClient = useQueryClient();
  const atual = inicioDoMes(hojeNaLoja(new Date(), fuso));
  // enquanto ninguém muda de mês, é o corrente, mesmo que ele vire com a tela aberta
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const mes = escolhido ?? atual;
  const seguinte = inicioDoMesSeguinte(mes);

  const chave = ["metas-da-equipe", loja, mes];
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: chave,
    queryFn: () => lerMetasDaEquipe(loja, mes),
  });
  // definir em novembro muda também o que dezembro pode repetir
  const reler = () => queryClient.invalidateQueries({ queryKey: ["metas-da-equipe", loja] });

  return (
    <div className="space-y-4">
      <nav aria-label="Mês das metas" className="flex items-center gap-2">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Mês anterior"
          onClick={() => setEscolhido(mesAnterior(mes))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <p aria-live="polite" className="min-w-40 text-center font-semibold">
          {mesPorExtenso(mes)}
        </p>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Mês seguinte"
          disabled={mes > atual}
          onClick={() => setEscolhido(seguinte)}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </nav>

      {isError && (
        <AvisoDeErro
          mensagem={
            data
              ? "Não foi possível atualizar as metas. Os números abaixo podem estar desatualizados."
              : "Não foi possível carregar as metas deste mês."
          }
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}
      {data ? (
        <>
          <AvisoDoMes dados={data} />
          {data.repetiveis > 0 && (
            <RepetirMetas key={mes} loja={loja} mes={mes} quantas={data.repetiveis} aoFim={reler} />
          )}
          <ListaDeMetas
            dados={data}
            onSalvar={async (profissional, meta) => {
              await definirMeta(loja, profissional, mes, meta);
              toast.success("Meta salva.");
              // a gravação já valeu: se a releitura falhar, quem avisa é a tela, não o formulário
              await reler();
            }}
          />
        </>
      ) : (
        !isError && <Carregando />
      )}
    </div>
  );
}

function AvisoDoMes({ dados }: { dados: MetasDaEquipe }) {
  if (dados.bloqueio === null) return null;
  return (
    <Card role="status" className="p-4 text-sm">
      {dados.bloqueio === "mes_encerrado" ? (
        "Este mês já acabou: as metas ficam como estavam."
      ) : (
        <>
          Definir e mudar metas faz parte dos planos pagos. Aqui você consulta as que já existem.{" "}
          <Link to="/planos" className="font-semibold underline">
            Ver planos
          </Link>
        </>
      )}
    </Card>
  );
}

function RepetirMetas({
  loja,
  mes,
  quantas,
  aoFim,
}: {
  loja: string;
  mes: string;
  quantas: number;
  aoFim: () => Promise<void>;
}) {
  const [repetindo, setRepetindo] = useState(false);
  const anterior = mesPorExtenso(mesAnterior(mes));

  async function repetir() {
    setRepetindo(true);
    try {
      const n = await repetirMetas(loja, mes);
      // zero: outra pessoa decidiu antes, e a releitura mostra o que ficou
      if (n > 0) toast.success(n === 1 ? "1 meta repetida." : `${n} metas repetidas.`);
      else toast.info("Não havia mais meta para repetir.");
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível repetir as metas. Tente de novo."));
    }
    await aoFim();
    setRepetindo(false);
  }

  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <p className="text-muted-foreground">
        {quantas === 1
          ? `Um profissional tinha meta em ${anterior} e ainda não tem neste mês.`
          : `${quantas} profissionais tinham meta em ${anterior} e ainda não têm neste mês.`}
      </p>
      <Button size="sm" variant="outline" disabled={repetindo} onClick={() => void repetir()}>
        {repetindo && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Repetir metas do mês anterior
      </Button>
    </div>
  );
}

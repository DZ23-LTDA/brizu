import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DOLAR_DA_CONTA } from "@/data/precos-de-ia";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { PLANO, rotulo, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import {
  ATENCAO_SEM_MENSALIDADE_CENTAVOS,
  mesMaisAntigo,
  REGRA_DO_GASTO,
  type GastoDeIa,
} from "@/lib/plataforma/custo-de-ia";
import type { CustoDoEstabelecimento, CustosDeIa } from "@/lib/plataforma/custos-de-ia.server";
import {
  platformCustosDeIa,
  platformDefinirTarifaDoWhatsapp,
} from "@/lib/plataforma/platform-centers.functions";
import { inicioDoMes, inicioDoMesSeguinte, rotuloDia, somarDias } from "@/lib/shop-clock";
import { mesDoTeto, PERTO_DO_TETO, TETOS_DA_IA } from "@/lib/sofia/teto-da-ia";

export const Route = createFileRoute("/_authenticated/platform/custos")({
  component: CustosPage,
});

const porcento = (parte: number) => `${Math.round(parte * 100)}%`;
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

function CustosPage() {
  const fn = useServerFn(platformCustosDeIa);
  // enquanto ninguém muda de mês, é o corrente
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const atual = mesDoTeto(new Date());
  const mes = escolhido ?? atual;
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["custos-de-ia", mes],
    queryFn: () => fn({ data: { mes } }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Custos de IA e WhatsApp</h1>
        <p className="text-sm text-muted-foreground">
          Quanto cada estabelecimento gasta com a Sofia e com o WhatsApp, e quanto paga hoje pelo
          plano.
        </p>
      </div>

      <nav aria-label="Mês dos custos" className="flex items-center gap-2">
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Mês anterior"
          disabled={mes <= mesMaisAntigo(atual)}
          onClick={() => setEscolhido(inicioDoMes(somarDias(`${mes}-01`, -1)).slice(0, 7))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <p aria-live="polite" className="min-w-40 text-center font-semibold">
          {rotuloDia(`${mes}-01`, { month: "long", year: "numeric" })}
        </p>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Mês seguinte"
          disabled={mes >= atual}
          onClick={() => setEscolhido(inicioDoMesSeguinte(`${mes}-01`).slice(0, 7))}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      </nav>

      {error && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}
      {data ? (
        <Custos data={data} />
      ) : (
        !error && <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>
      )}
    </div>
  );
}

function Custos({ data }: { data: CustosDeIa }) {
  const comUso = data.itens.filter(
    (i) => i.gasto.chamadas > 0 || i.gasto.perdidos > 0 || i.whatsapp.mensagens > 0,
  );
  const semUso = data.itens.length - comUso.length;
  return (
    <div className="space-y-4">
      <Card className="space-y-2 p-4 text-sm text-muted-foreground">
        <p>
          Atenção quando o gasto chega a {porcento(REGRA_DO_GASTO.atencao)} do que o estabelecimento
          paga por mês; prejuízo quando chega a {porcento(REGRA_DO_GASTO.prejuizo)}. Quem não paga,
          em teste ou cortesia, pede atenção a partir de{" "}
          {formatCents(ATENCAO_SEM_MENSALIDADE_CENTAVOS)}.
        </p>
        <p>
          Valores estimados pelo preço de tabela de cada modelo, com o dólar a R${" "}
          {DOLAR_DA_CONTA.reais.toLocaleString("pt-BR", { minimumFractionDigits: 4 })} (Banco
          Central, {DOLAR_DA_CONTA.cotadoEm.split("-").reverse().join("/")}). A fatura do provedor é
          a que vale.
        </p>
        {data.semAudioEVoz && <p>Neste mês a conta não inclui áudio e voz.</p>}
      </Card>

      <TarifaDoWhatsapp
        key={`${data.mes}-${data.tarifaDoWhatsapp}`}
        tarifa={data.tarifaDoWhatsapp}
        mesCorrente={data.mes === data.mesAtual}
      />

      {comUso.length === 0 ? (
        <Card className="p-6 text-sm text-muted-foreground">
          Nenhum estabelecimento usou a Sofia nem enviou mensagem neste mês.
        </Card>
      ) : (
        <ul className="space-y-3">
          {comUso.map((item) => (
            <li key={item.id}>
              <Linha item={item} />
            </li>
          ))}
        </ul>
      )}
      {semUso > 0 && comUso.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {plural(semUso, "estabelecimento", "estabelecimentos")} sem uso neste mês.
        </p>
      )}

      <Card className="space-y-1 p-4">
        <h2 className="font-semibold">Uso da própria plataforma</h2>
        <p className="text-sm">
          <Valor gasto={data.daPlataforma} /> em blog e conversas da super administração.
        </p>
        <Faltas gasto={data.daPlataforma} />
      </Card>
    </div>
  );
}

function Linha({ item }: { item: CustoDoEstabelecimento }) {
  const { gasto, teto } = item;
  const perto = teto
    ? [
        { nome: "respostas", usado: teto.resposta, limite: TETOS_DA_IA.resposta },
        { nome: "áudios", usado: teto.audio, limite: TETOS_DA_IA.audio },
      ].filter((t) => t.usado >= t.limite.porEstabelecimentoNoMes * PERTO_DO_TETO)
    : [];
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="min-w-0 break-words font-semibold">{item.nome}</h2>
        {item.plano && <Badge variant="outline">{rotulo(PLANO, item.plano)}</Badge>}
        <Badge variant="secondary">{rotulo(SITUACAO_DO_PLANO, item.situacao)}</Badge>
        {item.nivel === "prejuizo" && (
          <Badge variant="destructive">Gasta tudo o que paga, ou mais</Badge>
        )}
        {item.nivel === "atencao" && <Badge>Atenção</Badge>}
      </div>
      <dl className="grid gap-3 text-sm sm:grid-cols-4">
        <div>
          <dt className="text-muted-foreground">Gasto estimado</dt>
          <dd className="font-semibold tabular-nums">
            <Valor gasto={gasto} />
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            WhatsApp ({plural(item.whatsapp.mensagens, "mensagem", "mensagens")})
          </dt>
          <dd className="font-semibold tabular-nums">
            {item.whatsapp.centavos === null
              ? "não configurado"
              : formatCents(item.whatsapp.centavos)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Paga por mês, pelo plano</dt>
          <dd className="font-semibold tabular-nums">{formatCents(item.pagaCentavos)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Sobra</dt>
          <dd className="font-semibold tabular-nums">
            {(gasto.parcial || (item.whatsapp.centavos === null && item.whatsapp.mensagens > 0)) &&
              "no máximo "}
            {formatCents(item.margemCentavos)}
          </dd>
        </div>
      </dl>
      {perto.map((t) => (
        <p key={t.nome} className="text-sm">
          Perto do limite do mês: {t.usado.toLocaleString("pt-BR")} de{" "}
          {t.limite.porEstabelecimentoNoMes.toLocaleString("pt-BR")} {t.nome}.
        </p>
      ))}
      <Faltas gasto={gasto} />
    </Card>
  );
}

/** "0,35" (reais) vira 35 (centavos); texto que não é valor vira null. */
function centavosDeReais(texto: string): number | null {
  const limpo = texto.trim().replace(",", ".");
  if (!/^\d{1,2}(\.\d{1,6})?$/.test(limpo)) return null;
  const centavos = Math.round(Number(limpo) * 1_000_000) / 10_000;
  return centavos <= 1000 ? centavos : null;
}

function TarifaDoWhatsapp({
  tarifa,
  mesCorrente,
}: {
  tarifa: number | null;
  mesCorrente: boolean;
}) {
  const definir = useServerFn(platformDefinirTarifaDoWhatsapp);
  const consultas = useQueryClient();
  const [valor, setValor] = useState("");
  const centavos = centavosDeReais(valor);
  const salvar = useMutation({
    mutationFn: (c: number) => definir({ data: { centavos: c } }),
    onSuccess: () => consultas.invalidateQueries({ queryKey: ["custos-de-ia"] }),
  });
  return (
    <Card className="space-y-3 p-4 text-sm">
      <h2 className="font-semibold">Tarifa do WhatsApp</h2>
      <p className="text-muted-foreground">
        {tarifa === null
          ? "Não configurada: o WhatsApp fica fora da conta."
          : `Neste mês: R$ ${(tarifa / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 6 })} por mensagem enviada.`}
      </p>
      {mesCorrente && (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (centavos !== null) salvar.mutate(centavos);
          }}
        >
          <div className="grid gap-1">
            <Label htmlFor="tarifa-do-whatsapp">Valor por mensagem enviada, em reais</Label>
            <Input
              id="tarifa-do-whatsapp"
              className="h-11"
              inputMode="decimal"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              aria-invalid={valor !== "" && centavos === null}
            />
          </div>
          <Button
            type="submit"
            className="min-h-11"
            disabled={centavos === null || salvar.isPending}
          >
            Salvar tarifa
          </Button>
        </form>
      )}
      {salvar.isError && (
        <p role="alert" className="text-destructive">
          {mensagemDeErroParaTela(salvar.error)}
        </p>
      )}
    </Card>
  );
}

function Valor({ gasto }: { gasto: GastoDeIa }) {
  return (
    <>
      {gasto.parcial && "pelo menos "}
      {formatCents(gasto.centavos)}
    </>
  );
}

/** O que ficou de fora do valor, dito por extenso. */
function Faltas({ gasto }: { gasto: GastoDeIa }) {
  const faltas = [
    gasto.perdidos > 0 && "Medida incompleta neste mês: houve uso que não pôde ser gravado.",
    gasto.semMedida > 0 &&
      `${plural(gasto.semMedida, "chamada", "chamadas")} sem medida completa: falharam ou o provedor não informou o consumo.`,
    gasto.semPreco.length > 0 && `Sem preço na tabela: ${gasto.semPreco.join(", ")}.`,
    gasto.proprias > 0 &&
      `${plural(gasto.proprias, "chamada", "chamadas")} no servidor próprio, sem custo por uso.`,
  ].filter((f) => f !== false);
  return faltas.length > 0 ? (
    <ul className="space-y-1 text-sm text-muted-foreground">
      {faltas.map((f) => (
        <li key={f}>{f}</li>
      ))}
    </ul>
  ) : null;
}

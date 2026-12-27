import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { IdCard, Loader2, UsersRound } from "lucide-react";

import { useActiveShop } from "@/hooks/use-active-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { donaDaLoja, equipeDaLoja, gerenciaALoja } from "@/lib/loja/gerencia-da-loja";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ClientGroupsDialog } from "@/components/admin/client-groups-dialog";
import { ClientesQueSumiram } from "@/components/admin/clientes-que-sumiram";
import { ClientesPossiveisDuplicadas } from "@/components/admin/clientes-possiveis-duplicadas";
import { CorrigirTelefoneDialog } from "@/components/admin/corrigir-telefone-dialog";
import { ExportarClientesDialog } from "@/components/admin/exportar-clientes-dialog";
import { FichaDoClienteDialog } from "@/components/admin/ficha-do-cliente-dialog";
import { ImportarClientesDialog } from "@/components/admin/importar-clientes-dialog";
import { NewClientDialog } from "@/components/admin/new-client-dialog";
import { telefoneInvalido, useQuantasDuplicadas } from "@/lib/clientes/conciliacao-de-telefones";
import { dataCurta } from "@/lib/clientes/data-curta";
import { formatMoney, formatPhone } from "@/lib/comum/format";
import {
  MINIMO_DA_BUSCA,
  SEGMENTOS,
  contarClientes,
  contarPorSegmento,
  fidelidadeEmUso,
  filtroDaBusca,
  lerPaginaDeClientes,
  type Cursor,
  type FichaDaLista,
  type IndicadorDoCliente,
  type Segmento,
} from "@/lib/clientes/clientes-da-loja";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import type { TextoDoRamo } from "@/lib/loja/ramos";

export const Route = createFileRoute("/_authenticated/admin/clientes")({
  component: ClientsPage,
});

const SEGMENT_LABEL: Record<string, string> = {
  vip: "VIP",
  frequente: "Frequente",
  novo: "Novo",
  em_risco: "Em risco",
  dormente: "Dormente",
  ativo: "Ativo",
};

const SEGMENT_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  vip: "default",
  frequente: "secondary",
  novo: "outline",
  em_risco: "destructive",
  dormente: "destructive",
  ativo: "outline",
};

const ABAS = [
  ["todos", "Todos os clientes"],
  ["sumidos", "Sumiram"],
  ["duplicadas", "Possíveis duplicadas"],
] as const;
type Aba = (typeof ABAS)[number][0];
/** Abas que a recepção vê (R032): a lista e as possíveis duplicadas, sem "Sumiram". */
const ABAS_DA_RECEPCAO: ReadonlySet<Aba> = new Set<Aba>(["todos", "duplicadas"]);

/** Espera depois da última tecla antes de buscar no servidor. */
const ESPERA_DA_BUSCA_MS = 300;

type LinhaCliente = {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  segment: string | null;
  score: number | null;
  visits: number | null;
  lastVisit: string | null;
  ltv: number | null;
  ticket: number | null;
  points: number | null;
  cashback: number | null;
  noShows: number | null;
  /** A ficha do cliente carregou; sem ela, "Grupos" não tem o que abrir. */
  temCadastro: boolean;
};

function montarLinha(
  c: FichaDaLista | undefined,
  i: IndicadorDoCliente | undefined,
  doRamo: TextoDoRamo,
): LinhaCliente {
  return {
    id: c?.id ?? i?.client_id ?? "",
    name: c?.name ?? i?.name ?? doRamo("Cliente"),
    phone: c?.phone ?? i?.phone ?? "",
    email: c?.email ?? null,
    segment: i?.segment ?? null,
    score: i ? (i.reliability_score ?? 100) : null,
    visits: i?.visits ?? null,
    lastVisit: i?.last_visit ?? null,
    ltv: i ? Number(i.ltv ?? 0) : null,
    ticket: i ? Number(i.ticket_medio ?? 0) : null,
    points: c ? (c.loyalty_points ?? 0) : null,
    cashback: c ? (c.cashback_balance ?? 0) : null,
    noShows: c ? (c.total_no_shows ?? 0) : null,
    temCadastro: Boolean(c),
  };
}

/** Valor ausente: o cliente ainda não tem indicadores (nenhum atendimento contado). */
function SemDado() {
  return <span className="text-muted-foreground">Sem dados</span>;
}

function SeloSegmento({ segment }: { segment: string | null }) {
  if (!segment) return <SemDado />;
  return (
    <Badge variant={SEGMENT_VARIANT[segment] ?? "outline"}>
      {SEGMENT_LABEL[segment] ?? segment}
    </Badge>
  );
}

function SeloFaltas({ n }: { n: number | null }) {
  if (n === null) return <SemDado />;
  if (n <= 0) return <span className="text-muted-foreground">0</span>;
  return (
    <span className="inline-flex rounded-md bg-status-faltou-bg px-2 py-0.5 text-xs font-medium text-status-faltou-fg">
      {n} {n === 1 ? "falta" : "faltas"}
    </span>
  );
}

/** Ficha com telefone fora do padrão: o selo para todos, a ação só para a gestão. */
function SeloTelefone({
  linha,
  podeCorrigir,
  onCorrigir,
}: {
  linha: LinhaCliente;
  podeCorrigir: boolean;
  onCorrigir: () => void;
}) {
  // ficha anonimizada fica sem telefone: não é "inválida"
  if (!linha.temCadastro || !linha.phone.trim() || !telefoneInvalido(linha.phone)) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2">
      <span className="inline-flex rounded-md bg-status-aviso-bg px-2 py-0.5 text-xs font-medium text-status-aviso-fg">
        Telefone inválido
      </span>
      {podeCorrigir && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Corrigir telefone de ${linha.name}`}
          onClick={onCorrigir}
        >
          Corrigir telefone
        </Button>
      )}
    </div>
  );
}

function ClientsPage() {
  const doRamo = useTextoDoRamo();
  const { shop, loading: carregandoLoja } = useActiveShop({ kind: "admin" });
  const shopId = shop?.id ?? null;
  const qc = useQueryClient();
  const { contexts } = useUserContexts();
  const gerencia = gerenciaALoja(contexts, shopId);
  // R032: a recepção também vê as possíveis duplicadas (só a gestão corrige)
  const equipe = equipeDaLoja(contexts, shopId);
  const abas = ABAS.filter(([valor]) => gerencia || ABAS_DA_RECEPCAO.has(valor));
  const [aba, setAba] = useState<Aba>("todos");
  const [corrigir, setCorrigir] = useState<{
    id: string;
    name: string;
    phone: string;
    loja: string;
  } | null>(null);
  if (corrigir && corrigir.loja !== shopId) setCorrigir(null);
  // a ficha aberta é da loja em que foi aberta: trocar de loja fecha
  const [fichaAberta, setFichaAberta] = useState<{ id: string; loja: string } | null>(null);
  if (fichaAberta && fichaAberta.loja !== shopId) setFichaAberta(null);
  // a equipe da loja (gestão e recepção) lê as duplicadas; o profissional não
  const duplicadas = useQuantasDuplicadas(equipe ? shopId : null);
  const [q, setQ] = useState("");
  // F24: a busca vai ao servidor, 300 ms depois da última tecla e com 2+ caracteres
  const [busca, setBusca] = useState("");
  useEffect(() => {
    const t = setTimeout(() => {
      const termo = q.trim();
      // 1 letra ou número ainda não busca; símbolo sozinho busca (e não acha nada)
      setBusca(filtroDaBusca(termo).tipo === "semBusca" ? "" : termo);
    }, ESPERA_DA_BUSCA_MS);
    return () => clearTimeout(t);
  }, [q]);
  const [segment, setSegment] = useState<Segmento | "all">("all");
  const segmento = segment === "all" ? null : segment;
  // cliente do diálogo de grupos, com a loja em que foi aberto: na troca de loja
  // o diálogo não fica com o cliente da A e a loja da B
  const [groupsClient, setGroupsClient] = useState<{
    id: string;
    name: string;
    loja: string;
  } | null>(null);
  // trocou de loja: fecha de fato o diálogo (não só esconde), para não reabrir ao voltar
  if (groupsClient && groupsClient.loja !== shopId) setGroupsClient(null);

  // A loja, o segmento e a busca estão na chave: na troca, a lista da anterior
  // não aparece, e a resposta atrasada de outra combinação não entra nesta.
  const lista = useInfiniteQuery({
    queryKey: ["clientes", shopId, segmento, busca],
    enabled: !!shopId,
    initialPageParam: null as Cursor | null,
    queryFn: ({ pageParam }) =>
      lerPaginaDeClientes({ shopId: shopId!, segmento, busca, cursor: pageParam }),
    getNextPageParam: (pagina) => pagina.proximo,
  });

  const total = useQuery({
    queryKey: ["clientes-total", shopId, segmento, busca],
    enabled: !!shopId,
    queryFn: () => contarClientes({ shopId: shopId!, segmento, busca }),
  });

  // chip "Todos": total da loja, sem a busca
  const totalDaLoja = useQuery({
    queryKey: ["clientes-total", shopId, null, ""],
    enabled: !!shopId,
    queryFn: () => contarClientes({ shopId: shopId!, segmento: null, busca: "" }),
  });

  // PH-09: pontos e cashback só aparecem com o programa em uso (recompensa ativa
  // ou algum saldo); sem resposta (carregando ou erro), a coluna fica, como antes
  const fidelidade = useQuery({
    queryKey: ["fidelidade-em-uso", shopId],
    enabled: !!shopId,
    queryFn: () => fidelidadeEmUso(shopId!),
  });
  const mostraPontos = fidelidade.data !== false;

  const counts = useQuery({
    queryKey: ["segment-counts", shopId],
    enabled: !!shopId,
    queryFn: () => contarPorSegmento(shopId!),
  });

  /*
   * Uma tabela só (v1 4.4): os dados da ficha (e-mail, pontos, cashback, faltas)
   * e os indicadores (segmento, score, visitas, última visita, LTV, ticket) lado
   * a lado, os dois só da página carregada. Em "Todos" a ordem é a das fichas
   * mais novas; num segmento, a do maior gasto.
   */
  const linhas = useMemo<LinhaCliente[]>(() => {
    const paginas = lista.data?.pages ?? [];
    const todas = paginas.flatMap((p) => {
      const fichaPorId = new Map(p.fichas.map((c) => [c.id, c]));
      const indicadorPorId = new Map(p.indicadores.map((i) => [i.client_id, i]));
      return segmento
        ? p.indicadores.map((i) => montarLinha(fichaPorId.get(i.client_id ?? ""), i, doRamo))
        : p.fichas.map((c) => montarLinha(c, indicadorPorId.get(c.id), doRamo));
    });
    // o cliente cujo gasto mudou entre duas páginas não aparece duas vezes
    const vistos = new Set<string>();
    return todas.filter((l) => !vistos.has(l.id) && vistos.add(l.id));
  }, [lista.data, segmento, doRamo]);

  const indicadoresFalharam = (lista.data?.pages ?? []).some((p) => p.indicadoresFalharam);
  const semLoja = !shop && !carregandoLoja;
  const carregando = !semLoja && (carregandoLoja || lista.isPending);
  const erroLista = lista.isError && !lista.data;
  const faltam = total.data !== undefined ? Math.max(total.data - linhas.length, 0) : null;

  function recarregarTudo() {
    void qc.invalidateQueries({ queryKey: ["clientes", shopId] });
    void qc.invalidateQueries({ queryKey: ["clientes-total", shopId] });
    void qc.invalidateQueries({ queryKey: ["segment-counts", shopId] });
  }

  const topo = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">{doRamo("Clientes")}</h1>
          <p className="text-sm text-muted-foreground">
            {doRamo("Seus clientes, quanto cada um já gastou e quem precisa de atenção.")}
          </p>
        </div>
        {shop && (
          <div className="flex flex-wrap gap-2">
            {gerencia && (
              <ImportarClientesDialog
                key={`importar-${shop.id}`}
                shopId={shop.id}
                fuso={shop.timezone}
                onMudou={recarregarTudo}
              />
            )}
            {donaDaLoja(contexts, shop.id) && (
              <ExportarClientesDialog key={shop.id} shopId={shop.id} fuso={shop.timezone} />
            )}
            <NewClientDialog shopId={shop.id} onCreated={recarregarTudo} />
          </div>
        )}
      </div>

      {equipe && (
        <div role="group" aria-label="Visão da lista" className="flex gap-1 border-b border-border">
          {abas.map(([valor, rotulo]) => (
            <button
              key={valor}
              type="button"
              aria-pressed={aba === valor}
              onClick={() => setAba(valor)}
              className={cn(
                "-mb-px border-b-2 px-3 py-2 text-sm font-medium any-pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                aba === valor
                  ? "border-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {doRamo(rotulo)}
              {valor === "duplicadas" && duplicadas.data ? ` (${duplicadas.data})` : ""}
            </button>
          ))}
        </div>
      )}
    </>
  );

  if (aba === "duplicadas" && equipe && shop) {
    return (
      <div className="space-y-6">
        {topo}
        <ClientesPossiveisDuplicadas
          key={shop.id}
          fuso={shop.timezone}
          shopId={shop.id}
          podeCorrigir={gerencia}
        />
      </div>
    );
  }

  if (aba === "sumidos" && gerencia && shop) {
    return (
      <div className="space-y-6">
        {topo}
        <ClientesQueSumiram key={shop.id} loja={shop} />
      </div>
    );
  }

  const quantasDuplicadas = equipe ? (duplicadas.data ?? 0) : 0;

  return (
    <div className="space-y-6">
      {topo}

      {quantasDuplicadas > 0 && (
        <div
          role="status"
          data-testid="aviso-duplicadas"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-aviso/40 bg-status-aviso-bg px-3 py-2 text-sm text-status-aviso-fg"
        >
          <span>
            {quantasDuplicadas === 1
              ? "1 grupo de possíveis fichas duplicadas para conferir."
              : `${quantasDuplicadas} grupos de possíveis fichas duplicadas para conferir.`}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="any-pointer-coarse:min-h-11"
            onClick={() => setAba("duplicadas")}
          >
            Ver possíveis duplicadas
          </Button>
        </div>
      )}

      {/* Chips de segmento com contagem (v1 4.4): roláveis na própria faixa no celular */}
      <div
        role="group"
        aria-label={doRamo("Segmentos de clientes")}
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0"
      >
        {(["all", ...SEGMENTOS] as const).map((s) => {
          const contagem =
            s === "all" ? (totalDaLoja.data ?? null) : counts.data ? counts.data[s] : null;
          const ativo = segment === s;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={ativo}
              onClick={() => setSegment(s)}
              className={cn(
                "shrink-0 rounded-md border px-3 py-1.5 text-sm transition-colors any-pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                ativo
                  ? "border-foreground bg-foreground text-background"
                  : "border-border hover:bg-muted",
              )}
            >
              {s === "all" ? "Todos" : SEGMENT_LABEL[s]}
              {contagem === null ? "" : ` (${contagem})`}
            </button>
          );
        })}
      </div>

      <Input
        placeholder="Nome ou telefone"
        aria-label={doRamo("Buscar cliente por nome ou telefone")}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="max-w-sm"
        aria-describedby="clientes-dica-busca"
      />
      {/* 1 caractere ainda não busca: dito na tela, para a lista inteira não
          parecer o resultado */}
      <p id="clientes-dica-busca" className="text-xs text-muted-foreground" aria-live="polite">
        {q.trim() && filtroDaBusca(q).tipo === "semBusca"
          ? `Digite ao menos ${MINIMO_DA_BUSCA} letras ou números para buscar.`
          : ""}
      </p>

      {(counts.isError || totalDaLoja.isError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-aviso/40 bg-status-aviso-bg px-3 py-2 text-sm text-status-aviso-fg"
        >
          <span>Não foi possível carregar as contagens dos segmentos.</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void counts.refetch();
              void totalDaLoja.refetch();
            }}
          >
            Tentar de novo
          </Button>
        </div>
      )}

      {indicadoresFalharam && !carregando && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-aviso/40 bg-status-aviso-bg px-3 py-2 text-sm text-status-aviso-fg"
        >
          <span>
            Não foi possível carregar os indicadores (segmento, score, visitas, gasto) de parte da
            lista.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => void lista.refetch()}>
            Tentar de novo
          </Button>
        </div>
      )}

      {semLoja ? null : carregando ? (
        <div
          className="flex justify-center p-12"
          role="status"
          aria-label={doRamo("Carregando clientes")}
        >
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>
      ) : erroLista ? (
        <div role="alert" className="py-12 text-center text-sm text-muted-foreground">
          <p>{doRamo("Não foi possível carregar os clientes.")}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void lista.refetch()}
          >
            Tentar de novo
          </Button>
        </div>
      ) : linhas.length === 0 ? (
        <div
          className="py-12 text-center text-sm text-muted-foreground"
          data-testid="clientes-vazio"
        >
          {busca
            ? doRamo`Nenhum cliente com "${busca}".`
            : segmento
              ? doRamo("Nenhum cliente neste segmento.")
              : doRamo(
                  "Nenhum cliente ainda. Eles aparecem aqui quando agendam ou quando você cadastra.",
                )}
        </div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {total.data !== undefined
              ? `Mostrando ${linhas.length} de ${total.data} ${doRamo(total.data === 1 ? "cliente" : "clientes")}.`
              : doRamo`Mostrando ${linhas.length} clientes.`}
          </p>

          {/* Desktop: tabela de largura total, só linhas horizontais, sem cartão em volta */}
          {/* relative: os textos só para leitor de tela (absolute) ficam presos à área que rola;
              sem isto alargavam a página inteira no tablet */}
          <div className="relative hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">{doRamo("Cliente")}</th>
                  <th className="py-2 pr-4 font-medium">Segmento</th>
                  <th className="py-2 pr-4 text-right font-medium">Pontuação</th>
                  <th className="py-2 pr-4 text-right font-medium">Visitas</th>
                  <th className="py-2 pr-4 font-medium">Última visita</th>
                  <th className="py-2 pr-4 text-right font-medium">Gasto total</th>
                  <th className="py-2 pr-4 text-right font-medium">Ticket médio</th>
                  {mostraPontos && (
                    <th className="py-2 pr-4 text-right font-medium">Pontos/cashback</th>
                  )}
                  <th className="py-2 pr-4 font-medium">Faltas</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {linhas.map((l) => (
                  <tr key={l.id} className="border-b border-border/60 align-top">
                    <td className="py-3 pr-4">
                      <div className="font-medium">{l.name}</div>
                      <div className="text-xs text-muted-foreground">{formatPhone(l.phone)}</div>
                      {l.email && <div className="text-xs text-muted-foreground">{l.email}</div>}
                      <SeloTelefone
                        linha={l}
                        podeCorrigir={gerencia}
                        onCorrigir={() =>
                          shop &&
                          setCorrigir({ id: l.id, name: l.name, phone: l.phone, loja: shop.id })
                        }
                      />
                    </td>
                    <td className="py-3 pr-4">
                      <SeloSegmento segment={l.segment} />
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">{l.score ?? <SemDado />}</td>
                    <td className="py-3 pr-4 text-right tabular-nums">{l.visits ?? <SemDado />}</td>
                    <td className="py-3 pr-4">
                      {l.segment === null && l.ltv === null ? (
                        <SemDado />
                      ) : (
                        dataCurta(l.lastVisit, relogioDaLoja(shop))
                      )}
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">
                      {l.ltv === null ? <SemDado /> : formatMoney(l.ltv)}
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">
                      {l.ticket === null ? <SemDado /> : formatMoney(l.ticket)}
                    </td>
                    {mostraPontos && (
                      <td className="py-3 pr-4 text-right tabular-nums">
                        {l.points === null ? (
                          <SemDado />
                        ) : (
                          <>
                            {l.points} pts
                            <div className="text-xs text-muted-foreground">
                              {formatMoney(l.cashback ?? 0)}
                            </div>
                          </>
                        )}
                      </td>
                    )}
                    <td className="py-3 pr-4">
                      <SeloFaltas n={l.noShows} />
                    </td>
                    <td className="py-3 text-right">
                      {l.temCadastro && (
                        <div className="flex flex-wrap justify-end gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Abrir ficha de ${l.name}`}
                            onClick={() => shop && setFichaAberta({ id: l.id, loja: shop.id })}
                          >
                            <IdCard className="h-4 w-4 mr-1" aria-hidden="true" />
                            Abrir ficha
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            aria-label={`Grupos de ${l.name}`}
                            onClick={() =>
                              shop && setGroupsClient({ id: l.id, name: l.name, loja: shop.id })
                            }
                          >
                            <UsersRound className="h-4 w-4 mr-1" />
                            Grupos
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Celular: cartões; ticket médio e última visita em "Mais detalhes" (v1 2.4) */}
          <ul className="grid grid-cols-1 gap-2 md:hidden">
            {linhas.map((l) => (
              <li key={l.id} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium break-words">{l.name}</div>
                    <div className="text-xs text-muted-foreground">{formatPhone(l.phone)}</div>
                    {l.email && (
                      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {l.email}
                      </div>
                    )}
                    <SeloTelefone
                      linha={l}
                      podeCorrigir={gerencia}
                      onCorrigir={() =>
                        shop &&
                        setCorrigir({ id: l.id, name: l.name, phone: l.phone, loja: shop.id })
                      }
                    />
                  </div>
                  <SeloSegmento segment={l.segment} />
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Pontuação</dt>
                  <dd className="text-right tabular-nums">{l.score ?? <SemDado />}</dd>
                  <dt className="text-muted-foreground">Visitas</dt>
                  <dd className="text-right tabular-nums">{l.visits ?? <SemDado />}</dd>
                  <dt className="text-muted-foreground">Gasto total</dt>
                  <dd className="text-right tabular-nums">
                    {l.ltv === null ? <SemDado /> : formatMoney(l.ltv)}
                  </dd>
                  {mostraPontos && (
                    <>
                      <dt className="text-muted-foreground">Pontos/cashback</dt>
                      <dd className="text-right tabular-nums">
                        {l.points === null ? (
                          <SemDado />
                        ) : (
                          `${l.points} pts, ${formatMoney(l.cashback ?? 0)}`
                        )}
                      </dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Faltas</dt>
                  <dd className="text-right">
                    <SeloFaltas n={l.noShows} />
                  </dd>
                </dl>
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-muted-foreground any-pointer-coarse:py-3">
                    Mais detalhes
                  </summary>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
                    <dt className="text-muted-foreground">Ticket médio</dt>
                    <dd className="text-right tabular-nums">
                      {l.ticket === null ? <SemDado /> : formatMoney(l.ticket)}
                    </dd>
                    <dt className="text-muted-foreground">Última visita</dt>
                    <dd className="text-right">
                      {l.segment === null && l.ltv === null ? (
                        <SemDado />
                      ) : (
                        dataCurta(l.lastVisit, relogioDaLoja(shop))
                      )}
                    </dd>
                  </dl>
                </details>
                {l.temCadastro && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Abrir ficha de ${l.name}`}
                      onClick={() => shop && setFichaAberta({ id: l.id, loja: shop.id })}
                    >
                      <IdCard className="h-4 w-4 mr-1" aria-hidden="true" />
                      Abrir ficha
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={`Grupos de ${l.name}`}
                      onClick={() =>
                        shop && setGroupsClient({ id: l.id, name: l.name, loja: shop.id })
                      }
                    >
                      <UsersRound className="h-4 w-4 mr-1" />
                      Grupos
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>

          {lista.isFetchNextPageError && (
            <div role="alert" className="text-center text-sm text-destructive">
              {doRamo("Não foi possível carregar mais clientes.")}
            </div>
          )}
          {lista.hasNextPage && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="outline"
                onClick={() => void lista.fetchNextPage()}
                disabled={lista.isFetchingNextPage}
              >
                {lista.isFetchingNextPage ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin mr-2" aria-hidden="true" />
                    Carregando…
                  </>
                ) : lista.isFetchNextPageError ? (
                  "Tentar de novo"
                ) : faltam ? (
                  `Carregar mais (faltam ${faltam})`
                ) : (
                  "Carregar mais"
                )}
              </Button>
            </div>
          )}
        </>
      )}

      {shop && (
        <CorrigirTelefoneDialog
          shopId={shop.id}
          cliente={corrigir && corrigir.loja === shop.id ? corrigir : null}
          onOpenChange={(aberto) => !aberto && setCorrigir(null)}
        />
      )}

      {shop && (
        <FichaDoClienteDialog
          fuso={shop.timezone}
          shopId={shop.id}
          ramos={shop.ramos}
          fichaId={fichaAberta && fichaAberta.loja === shop.id ? fichaAberta.id : null}
          gerencia={gerencia}
          onOpenChange={(aberto) => !aberto && setFichaAberta(null)}
        />
      )}

      {groupsClient && shop && groupsClient.loja === shop.id && (
        <ClientGroupsDialog
          open={!!groupsClient}
          onOpenChange={(v) => !v && setGroupsClient(null)}
          shopId={shop.id}
          clientId={groupsClient.id}
          clientName={groupsClient.name}
        />
      )}
    </div>
  );
}

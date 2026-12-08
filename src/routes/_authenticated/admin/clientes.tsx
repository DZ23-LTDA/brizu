import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Loader2, UsersRound } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ClientGroupsDialog } from "@/components/admin/client-groups-dialog";
import { NewClientDialog } from "@/components/admin/new-client-dialog";
import { formatMoney, formatPhone } from "@/lib/format";
import type { Client } from "@/integrations/supabase/types-helpers";
import {
  getClientIntelligence,
  segmentCounts,
  type ClientSegment,
} from "@/lib/client-intelligence.functions";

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

/** Janela da lista completa; a busca paginada no servidor é a correção prevista na v1 4.4. */
const LIMITE_LISTA = 2000;

const SEGMENTOS = ["all", "vip", "frequente", "novo", "em_risco", "dormente", "ativo"] as const;

type IntelCliente = Awaited<ReturnType<typeof getClientIntelligence>>[number];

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
  /** O cadastro do cliente (lista completa) carregou; sem ele, "Grupos" não tem o que abrir. */
  temCadastro: boolean;
};

function montarLinha(c: Client | undefined, i: IntelCliente | undefined): LinhaCliente {
  return {
    id: c?.id ?? i?.client_id ?? "",
    name: c?.name ?? i?.name ?? "Cliente",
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

function dataCurta(iso: string | null): string {
  if (!iso) return "Sem visita";
  const soData = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (soData) return `${soData[3]}/${soData[2]}/${soData[1]}`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "Sem visita" : d.toLocaleDateString("pt-BR");
}

/** Valor ausente: o cliente está fora da janela da inteligência (500 maiores LTVs). */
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

const SEM_CLIENTES: Client[] = [];

function ClientsPage() {
  const { shop, loading: carregandoLoja } = useActiveShop({ kind: "admin" });
  const [linhasCarregadas, setLinhasCarregadas] = useState<{
    loja: string | null;
    linhas: Client[];
  }>({
    loja: null,
    linhas: [],
  });
  // clientes presos à loja que os carregou: na troca, os da anterior somem na hora
  const rows = useMemo(
    () =>
      linhasCarregadas.loja !== null && linhasCarregadas.loja === shop?.id
        ? linhasCarregadas.linhas
        : SEM_CLIENTES,
    [linhasCarregadas, shop?.id],
  );
  const [loading, setLoading] = useState(true);
  const [erroLista, setErroLista] = useState(false);
  const [q, setQ] = useState("");
  const [segment, setSegment] = useState<ClientSegment | "all">("all");
  // cliente do diálogo de grupos, com a loja em que foi aberto: na troca de loja
  // o diálogo não fica com o cliente da A e a loja da B
  const [groupsClient, setGroupsClient] = useState<{
    id: string;
    name: string;
    loja: string;
  } | null>(null);
  // trocou de loja: fecha de fato o diálogo (não só esconde), para não reabrir ao voltar
  if (groupsClient && groupsClient.loja !== shop?.id) setGroupsClient(null);

  const intelFn = useServerFn(getClientIntelligence);
  const countsFn = useServerFn(segmentCounts);
  const [reloadKey, setReloadKey] = useState(0);

  // loja resolvida e nenhuma: a lista não pode girar para sempre (PLANO-BRIZU 2.3b)
  useEffect(() => {
    if (!shop && !carregandoLoja) setLoading(false);
  }, [shop, carregandoLoja]);

  useEffect(() => {
    if (!shop) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      // Cap defensivo: lojas grandes podem acumular milhares de clientes;
      // o filtro client-side abaixo opera sobre essa janela. Server-side
      // pagination ficou para um próximo PR (UI de paginação).
      const { data, error } = await supabase
        .from("clients")
        .select("*")
        .eq("shop_id", shop.id)
        .order("created_at", { ascending: false })
        .limit(LIMITE_LISTA);
      if (!cancelled) {
        if (error) toast.error(error.message);
        setErroLista(Boolean(error));
        setLinhasCarregadas({ loja: shop.id, linhas: (data ?? []) as unknown as Client[] });
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shop, reloadKey]);

  const counts = useQuery({
    queryKey: ["segment-counts", shop?.id],
    enabled: !!shop?.id,
    queryFn: () => countsFn({ data: { shopId: shop!.id } }),
  });

  const intel = useQuery({
    queryKey: ["client-intel", shop?.id, segment],
    enabled: !!shop?.id,
    queryFn: () =>
      intelFn({
        data: {
          shopId: shop!.id,
          segment: segment === "all" ? undefined : segment,
          // máximo que a função aceita: em "Todos", os indicadores cobrem os 500 maiores LTVs
          limit: 500,
        },
      }),
  });

  /*
   * Uma tabela só (v1 4.4): os dados da lista completa (e-mail, pontos, cashback,
   * faltas) e os da inteligência (segmento, score, visitas, última visita, LTV,
   * ticket) lado a lado. Em "Todos" a base é a lista completa; num segmento, a base
   * são os clientes daquele segmento.
   */
  const linhas = useMemo<LinhaCliente[]>(() => {
    const porId = new Map(rows.map((c) => [c.id, c]));
    const intelPorId = new Map((intel.data ?? []).map((i) => [i.client_id, i]));
    const base: LinhaCliente[] =
      segment === "all"
        ? rows.map((c) => montarLinha(c, intelPorId.get(c.id)))
        : (intel.data ?? []).map((i) => montarLinha(porId.get(i.client_id ?? ""), i));
    const needle = q.trim().toLowerCase();
    if (!needle) return base;
    return base.filter(
      (l) => l.name.toLowerCase().includes(needle) || l.phone.toLowerCase().includes(needle),
    );
  }, [rows, intel.data, segment, q]);

  const carregando = loading || intel.isLoading;
  // num segmento, a tabela vem da inteligência (500 maiores gastos); a contagem do chip é o total
  const totalDoSegmento = segment === "all" ? null : (counts.data?.[segment]?.count ?? null);
  const segmentoCortado = totalDoSegmento !== null && totalDoSegmento > (intel.data?.length ?? 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold">Clientes</h1>
          <p className="text-sm text-muted-foreground">
            Base de clientes, LTV e segmentação inteligente.
          </p>
        </div>
        {shop && (
          <NewClientDialog
            shopId={shop.id}
            onCreated={() => {
              setReloadKey((k) => k + 1);
              counts.refetch();
              intel.refetch();
            }}
          />
        )}
      </div>

      {/* Chips de segmento com contagem (v1 4.4): roláveis na própria faixa no celular */}
      <div
        role="group"
        aria-label="Segmentos de clientes"
        className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 md:mx-0 md:flex-wrap md:px-0"
      >
        {SEGMENTOS.map((s) => {
          const contagem =
            s === "all"
              ? loading
                ? null
                : rows.length >= LIMITE_LISTA
                  ? `${LIMITE_LISTA}+`
                  : rows.length
              : counts.data
                ? (counts.data[s]?.count ?? 0)
                : null;
          const ativo = segment === s;
          return (
            <button
              key={s}
              type="button"
              aria-pressed={ativo}
              onClick={() => setSegment(s)}
              className={cn(
                "shrink-0 rounded-md border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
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
        aria-label="Buscar cliente por nome ou telefone"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        className="max-w-sm"
      />

      {(intel.isError || counts.isError) && !carregando && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-aviso/40 bg-status-aviso-bg px-3 py-2 text-sm text-status-aviso-fg"
        >
          <span>
            Não foi possível carregar os indicadores (segmento, score, visitas, gasto). A lista
            abaixo pode estar incompleta.
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void intel.refetch();
              void counts.refetch();
            }}
          >
            Tentar de novo
          </Button>
        </div>
      )}

      {!carregando && !erroLista && (
        <>
          {segment === "all" && rows.length >= LIMITE_LISTA && (
            <p className="text-xs text-muted-foreground">
              Mostrando os {LIMITE_LISTA} clientes cadastrados mais recentemente; a busca procura só
              entre eles.
            </p>
          )}
          {segmentoCortado && (
            <p className="text-xs text-muted-foreground">
              Mostrando os {intel.data?.length ?? 0} clientes de maior gasto de {totalDoSegmento}{" "}
              neste segmento; a busca procura só entre eles.
            </p>
          )}
        </>
      )}

      {carregando ? (
        <div className="flex justify-center p-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : erroLista ? (
        <div role="alert" className="py-12 text-center text-sm text-muted-foreground">
          <p>Não foi possível carregar os clientes.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => setReloadKey((k) => k + 1)}
          >
            Tentar de novo
          </Button>
        </div>
      ) : rows.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          Nenhum cliente ainda. Eles aparecem aqui quando agendam ou quando você cadastra.
        </div>
      ) : linhas.length === 0 ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          Nenhum cliente neste filtro.
        </div>
      ) : (
        <>
          {/* Desktop: tabela de largura total, só linhas horizontais, sem cartão em volta */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">Cliente</th>
                  <th className="py-2 pr-4 font-medium">Segmento</th>
                  <th className="py-2 pr-4 text-right font-medium">Score</th>
                  <th className="py-2 pr-4 text-right font-medium">Visitas</th>
                  <th className="py-2 pr-4 font-medium">Última visita</th>
                  <th className="py-2 pr-4 text-right font-medium">Gasto total</th>
                  <th className="py-2 pr-4 text-right font-medium">Ticket médio</th>
                  <th className="py-2 pr-4 text-right font-medium">Pontos/cashback</th>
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
                    </td>
                    <td className="py-3 pr-4">
                      <SeloSegmento segment={l.segment} />
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">{l.score ?? <SemDado />}</td>
                    <td className="py-3 pr-4 text-right tabular-nums">{l.visits ?? <SemDado />}</td>
                    <td className="py-3 pr-4">
                      {l.segment === null && l.ltv === null ? <SemDado /> : dataCurta(l.lastVisit)}
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">
                      {l.ltv === null ? <SemDado /> : formatMoney(l.ltv)}
                    </td>
                    <td className="py-3 pr-4 text-right tabular-nums">
                      {l.ticket === null ? <SemDado /> : formatMoney(l.ticket)}
                    </td>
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
                    <td className="py-3 pr-4">
                      <SeloFaltas n={l.noShows} />
                    </td>
                    <td className="py-3 text-right">
                      {l.temCadastro && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            shop && setGroupsClient({ id: l.id, name: l.name, loja: shop.id })
                          }
                        >
                          <UsersRound className="h-4 w-4 mr-1" />
                          Grupos
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Celular: cartões; ticket médio e última visita em "Mais detalhes" (v1 2.4) */}
          <ul className="grid gap-2 md:hidden">
            {linhas.map((l) => (
              <li key={l.id} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium">{l.name}</div>
                    <div className="text-xs text-muted-foreground">{formatPhone(l.phone)}</div>
                    {l.email && (
                      <div className="truncate text-xs text-muted-foreground">{l.email}</div>
                    )}
                  </div>
                  <SeloSegmento segment={l.segment} />
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">Score</dt>
                  <dd className="text-right tabular-nums">{l.score ?? <SemDado />}</dd>
                  <dt className="text-muted-foreground">Visitas</dt>
                  <dd className="text-right tabular-nums">{l.visits ?? <SemDado />}</dd>
                  <dt className="text-muted-foreground">Gasto total</dt>
                  <dd className="text-right tabular-nums">
                    {l.ltv === null ? <SemDado /> : formatMoney(l.ltv)}
                  </dd>
                  <dt className="text-muted-foreground">Pontos/cashback</dt>
                  <dd className="text-right tabular-nums">
                    {l.points === null ? (
                      <SemDado />
                    ) : (
                      `${l.points} pts, ${formatMoney(l.cashback ?? 0)}`
                    )}
                  </dd>
                  <dt className="text-muted-foreground">Faltas</dt>
                  <dd className="text-right">
                    <SeloFaltas n={l.noShows} />
                  </dd>
                </dl>
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Mais detalhes</summary>
                  <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1">
                    <dt className="text-muted-foreground">Ticket médio</dt>
                    <dd className="text-right tabular-nums">
                      {l.ticket === null ? <SemDado /> : formatMoney(l.ticket)}
                    </dd>
                    <dt className="text-muted-foreground">Última visita</dt>
                    <dd className="text-right">
                      {l.segment === null && l.ltv === null ? <SemDado /> : dataCurta(l.lastVisit)}
                    </dd>
                  </dl>
                </details>
                {l.temCadastro && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3"
                    onClick={() =>
                      shop && setGroupsClient({ id: l.id, name: l.name, loja: shop.id })
                    }
                  >
                    <UsersRound className="h-4 w-4 mr-1" />
                    Grupos
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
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

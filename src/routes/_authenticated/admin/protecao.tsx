import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useId, useState } from "react";
import { Loader2, Shield, TrendingDown, TrendingUp, DollarSign } from "lucide-react";
import { toast } from "sonner";

import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { RegraDeFaltasCard } from "@/components/admin/regra-de-faltas";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { formatMoney } from "@/lib/comum/format";
import {
  getCancellationPolicy,
  updateCancellationPolicy,
  type PoliticaDeCancelamento,
  listWaitingList,
  revenueProtectionMetrics,
} from "@/lib/financeiro/revenue-protection.functions";
import {
  conferirFaltaNaStripe,
  listNoShowEvents,
} from "@/lib/financeiro/revenue-charges.functions";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { motivoDaCobranca } from "@/lib/financeiro/motivo-da-cobranca";
import { situacaoNaFila } from "@/lib/agenda/situacao-na-fila";
import { AVISO_CONTA_SO_LEITURA, mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { relogioDaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export const Route = createFileRoute("/_authenticated/admin/protecao")({
  component: ProtectionPage,
});

type Policy = PoliticaDeCancelamento;

type ListaDeEspera = Array<{
  id: string;
  status: string;
  window_start: string;
  window_end: string;
  offered_at: string | null;
  reservou: boolean;
  client: { name: string; phone: string } | null;
  service: { name: string } | null;
}>;

type DadosDaProtecao = {
  policy: Policy | null;
  /** a política existe no banco; sem ela, nada é cobrado até o primeiro salvar */
  salva: boolean;
  /** a trava confirmou que a loja aceita escrita agora */
  podeAlterar: boolean;
  /** modo de leitura (salvar desligado) ou trava não confirmada (só aviso) */
  semAlterar: "modo_leitura" | "nao_confirmada" | null;
  waiting: ListaDeEspera;
  metrics: Metrics | null;
};
const SEM_DADOS: DadosDaProtecao = {
  policy: null,
  salva: false,
  podeAlterar: false,
  semAlterar: null,
  waiting: [],
  metrics: null,
};

type Metrics = {
  total: number;
  noShows: number;
  completed: number;
  noShowRate: number;
  showRate: number;
  protectedRevenue: number;
  recoveredRevenue: number;
};

function ProtectionPage() {
  const doRamo = useTextoDoRamo();
  const { shop } = useActiveShop({ kind: "admin" });

  const fetchPolicy = useServerFn(getCancellationPolicy);
  const savePolicy = useServerFn(updateCancellationPolicy);
  const fetchWaiting = useServerFn(listWaitingList);
  const fetchMetrics = useServerFn(revenueProtectionMetrics);

  // política, espera e métricas presas à loja que as carregou: na troca A→B o
  // formulário da A some no próprio render (e nunca é salvo na B)
  const { dados, carregado, iniciar, emVigor, ajustar } = useDadosDaLoja<DadosDaProtecao>(
    shop?.id ?? null,
    SEM_DADOS,
  );
  const { policy, salva, podeAlterar, semAlterar, waiting, metrics } = dados;
  const emModoDeLeitura = semAlterar === "modo_leitura";
  const setPolicy = (p: Policy) => ajustar((atual) => ({ ...atual, policy: p }));
  const [falhou, setFalhou] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    if (!shop) return;
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setFalhou(false);
    Promise.all([
      fetchPolicy({ data: { shopId: shop.id } }),
      fetchWaiting({ data: { shopId: shop.id } }),
      fetchMetrics({ data: { shopId: shop.id, days: 30 } }),
    ])
      .then(([p, w, m]) => {
        carga.gravar({
          policy: p.politica,
          salva: p.salva,
          podeAlterar: p.podeAlterar,
          semAlterar: p.semAlterar,
          waiting: w as ListaDeEspera,
          metrics: m as Metrics,
        });
      })
      .catch((e) => {
        if (!carga.vale()) return;
        setFalhou(true);
        toast.error(
          mensagemDeErroParaTela(
            e,
            "Não foi possível carregar a proteção de receita deste estabelecimento.",
          ),
        );
      });
  }, [shop, iniciar, emVigor, fetchPolicy, fetchWaiting, fetchMetrics]);

  useEffect(() => {
    load();
  }, [load]);
  async function handleSave() {
    // só salva a política lida da loja em vigor, nessa mesma loja
    if (!policy || !shop || !carregado || !podeAlterar) return;
    setSaving(true);
    try {
      await savePolicy({
        data: {
          shopId: shop.id,
          freeWindowHours: policy.free_window_hours,
          partialWindowHours: policy.partial_window_hours,
          partialPercent: policy.partial_percent,
          noShowPercent: policy.no_show_percent,
          enabled: policy.enabled,
        },
      });
      // salvou: a política existe e a escrita está confirmada
      ajustar((atual) => ({ ...atual, salva: true, podeAlterar: true, semAlterar: null }));
      toast.success("Política salva");
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível salvar a política. Tente de novo."));
    } finally {
      setSaving(false);
    }
  }

  if (falhou && !carregado) {
    return (
      <Card className="p-6 text-sm" role="alert">
        Não foi possível carregar a proteção de receita deste estabelecimento.{" "}
        <Button size="sm" variant="outline" onClick={load}>
          Tentar de novo
        </Button>
      </Card>
    );
  }

  if (!carregado) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold flex items-center gap-2">
          <Shield className="h-6 w-6 text-primary" />
          Proteção de Receita
        </h1>
        <p className="text-sm text-muted-foreground">
          Política de cancelamento, no-shows e lista de espera.
        </p>
      </div>

      {metrics && (
        <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
          <MetricCard
            label="Taxa de comparecimento"
            value={`${metrics.showRate}%`}
            icon={<TrendingUp className="h-4 w-4 text-primary" />}
          />
          <MetricCard
            label="Taxa de falta"
            value={`${metrics.noShowRate}%`}
            icon={<TrendingDown className="h-4 w-4 text-destructive" />}
          />
          <MetricCard
            label="Receita protegida"
            value={formatMoney(metrics.protectedRevenue)}
            icon={<Shield className="h-4 w-4 text-primary" />}
          />
          <MetricCard
            label="Receita recuperada"
            value={formatMoney(metrics.recoveredRevenue)}
            icon={<DollarSign className="h-4 w-4 text-primary" />}
          />
        </div>
      )}

      {policy && (
        <Card className="p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-semibold">Política de cancelamento</h2>
              <p className="text-sm text-muted-foreground">Janelas em horas antes do horário.</p>
            </div>
            <Switch
              aria-label="Política de cancelamento ligada"
              checked={policy.enabled}
              disabled={!podeAlterar}
              onCheckedChange={(v) => setPolicy({ ...policy, enabled: v })}
            />
          </div>
          {!salva && (
            <p className="text-sm text-muted-foreground" data-testid="politica-nao-salva">
              {emModoDeLeitura
                ? "Ainda não salva: estes são os valores sugeridos. Nenhuma taxa é cobrada enquanto a política não for salva."
                : "Ainda não salva: estes são os valores sugeridos e nenhuma taxa é cobrada até você salvar a política."}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              label="Janela grátis (h)"
              value={policy.free_window_hours}
              disabled={!podeAlterar}
              onChange={(v) => setPolicy({ ...policy, free_window_hours: v })}
            />
            <Field
              label="Janela cobrança parcial (h)"
              value={policy.partial_window_hours}
              disabled={!podeAlterar}
              onChange={(v) => setPolicy({ ...policy, partial_window_hours: v })}
            />
            <Field
              label="% cobrado (parcial)"
              value={policy.partial_percent}
              disabled={!podeAlterar}
              onChange={(v) => setPolicy({ ...policy, partial_percent: v })}
              max={100}
            />
            <Field
              label="% cobrado (no-show)"
              value={policy.no_show_percent}
              disabled={!podeAlterar}
              onChange={(v) => setPolicy({ ...policy, no_show_percent: v })}
              max={100}
            />
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            {semAlterar === "nao_confirmada" && (
              <p className="text-sm text-muted-foreground" role="status">
                Não conseguimos confirmar agora se a conta aceita alterações. Se o salvar for
                recusado, mostramos o motivo.
              </p>
            )}
            {emModoDeLeitura && (
              <p id="motivo-sem-salvar" className="text-sm text-muted-foreground">
                {AVISO_CONTA_SO_LEITURA}
              </p>
            )}
            <Button
              onClick={handleSave}
              disabled={saving || !podeAlterar}
              aria-describedby={emModoDeLeitura ? "motivo-sem-salvar" : undefined}
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
              Salvar política
            </Button>
          </div>
        </Card>
      )}

      {shop && <RegraDeFaltasCard key={shop.id} shopId={shop.id} />}

      <Card className="p-6">
        <h2 className="font-semibold mb-3">Lista de espera</h2>
        {waiting.length === 0 ? (
          <p className="text-sm text-muted-foreground">Ninguém na lista de espera.</p>
        ) : (
          <div className="space-y-2">
            {waiting.map((w) => (
              <div
                key={w.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-md border border-border"
              >
                <div>
                  <div className="font-medium">
                    {w.client?.name ?? doRamo("Cliente")}, {w.service?.name ?? "Qualquer serviço"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Janela: {formatDateTimeLocal(w.window_start, relogioDaLoja(shop))} até{" "}
                    {formatDateTimeLocal(w.window_end, relogioDaLoja(shop))}
                  </div>
                </div>
                <Badge variant="outline">{situacaoNaFila(w, w.reservou, new Date())}</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>

      {shop && <NoShowEventsCard shopId={shop.id} fuso={shop.timezone} />}
    </div>
  );
}

function NoShowEventsCard({ shopId, fuso }: { shopId: string; fuso: string }) {
  const doRamo = useTextoDoRamo();
  const listFn = useServerFn(listNoShowEvents);
  const conferirFn = useServerFn(conferirFaltaNaStripe);
  const queryClient = useQueryClient();
  const events = useQuery({
    queryKey: ["no-show-events", shopId],
    queryFn: () => listFn({ data: { shopId, limit: 50 } }),
  });
  // falta presa em cobrança: confere na Stripe (nunca cobra de novo)
  const conferir = useMutation({
    mutationFn: (eventId: string) => conferirFn({ data: { eventId } }),
    onSuccess: (r) => {
      if ("ok" in r && r.ok) toast.success(r.mensagem);
      else if ("error" in r) toast.error(mensagemDeErroParaTela(r.error));
      void queryClient.invalidateQueries({ queryKey: ["no-show-events", shopId] });
    },
    onError: () => toast.error("Não deu para conferir agora. Tente de novo."),
  });

  return (
    <Card className="p-6">
      <h2 className="font-semibold mb-3">Eventos de no-show</h2>
      {events.isLoading && <Loader2 className="h-4 w-4 animate-spin" />}
      {events.isError && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(events.error)}
          onTentar={() => void events.refetch()}
          tentando={events.isFetching}
        />
      )}
      {events.isSuccess && events.data.length === 0 && (
        <p className="text-sm text-muted-foreground">Nenhum evento registrado.</p>
      )}
      <div className="space-y-2">
        {(events.data ?? []).map((e) => (
          <div
            key={e.id}
            className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-md border border-border"
          >
            <div className="min-w-0">
              <div className="font-medium">
                {e.client?.name ?? doRamo("Cliente")}, {formatDateTimeLocal(e.scheduled_at, fuso)}
              </div>
              <div className="text-xs text-muted-foreground">
                Valor: {formatMoney(Number(e.charge_amount ?? 0))}
                {e.charged_at ? `, cobrado em ${formatDateTimeLocal(e.charged_at, fuso)}` : ""}
              </div>
              {e.stripe_error ? (
                <div className="text-xs text-destructive break-words mt-0.5">
                  {motivoDaCobranca(e.stripe_error)}
                </div>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {e.charge_status === "pending" ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={conferir.isPending}
                  onClick={() => conferir.mutate(e.id)}
                >
                  {conferir.isPending && conferir.variables === e.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : null}
                  Conferir na Stripe
                </Button>
              ) : null}
              <ChargeStatusBadge status={e.charge_status} />
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/**
 * Estado real da cobrança de no-show, linha a linha.
 *
 * A tela mostrava "registrado · cobrança automática" em TODAS as linhas — até
 * nas que tinham `stripe_error` preenchido, ou seja, nas que falharam. O
 * vocabulário de `charge_status` é misto (a constraint original tem
 * pending/registered/paid/waived/failed; o código de cobrança grava
 * not_charged/skipped/succeeded/failed), então tratamos os dois e, no que não
 * conhecemos, mostramos o valor cru em vez de inventar um rótulo.
 */
function ChargeStatusBadge({ status }: { status: string | null }) {
  switch (status) {
    case "succeeded":
    case "paid":
      return (
        <Badge
          className="bg-status-sucesso-bg text-status-sucesso-fg border-status-sucesso/20"
          variant="outline"
        >
          cobrado
        </Badge>
      );
    case "failed":
      return <Badge variant="destructive">cobrança falhou</Badge>;
    case "waived":
      return <Badge variant="outline">isento</Badge>;
    case "skipped":
    case "not_charged":
      return <Badge variant="outline">não cobrado</Badge>;
    case "pending":
      return <Badge variant="secondary">cobrança pendente</Badge>;
    case "registered":
      return <Badge variant="outline">apenas registrado</Badge>;
    default:
      return <Badge variant="outline">{status ?? "sem status"}</Badge>;
  }
}

function MetricCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <span className="text-xs text-muted-foreground">{label}</span>
        {icon}
      </div>
      <div className="text-xl font-bold mt-1">{value}</div>
    </Card>
  );
}

function Field({
  label,
  value,
  onChange,
  max = 720,
  disabled = false,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  max?: number;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        min={0}
        max={max}
        disabled={disabled}
        value={value}
        onChange={(e) => onChange(Math.max(0, Math.min(max, Number(e.target.value))))}
      />
    </div>
  );
}

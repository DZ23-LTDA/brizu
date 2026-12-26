import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { platformLicenseUsage } from "@/lib/plataforma/platform-centers.functions";
import {
  platformChangeShopPlan,
  platformSuspendShop,
  platformReactivateShop,
} from "@/lib/plataforma/platform-shops.functions";
import { PedirMotivo, type PedidoDeMotivo } from "@/components/platform/pedir-motivo";
import { explicacaoDaSuspensao } from "@/components/platform/avisos-das-medidas";
import { TIERS } from "@/lib/financeiro/billing/catalog";
import { rotulo, PLANO, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/licenses")({
  component: LicensesPage,
});

/** Planos que podem estar gravados, do menor para o maior ("growth" e "business" são antigos). */
const PLANOS_GRAVADOS = ["free", "starter", "growth", "pro", "business", "premium", "enterprise"];

function LicensesPage() {
  const qc = useQueryClient();
  const fn = useServerFn(platformLicenseUsage);
  const changeFn = useServerFn(platformChangeShopPlan);
  const suspendFn = useServerFn(platformSuspendShop);
  const reactivateFn = useServerFn(platformReactivateShop);

  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryKey: ["licenses"],
    queryFn: () => fn(),
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ["licenses"] });

  const change = useMutation({
    mutationFn: (p: { shop_id: string; new_plan: (typeof TIERS)[number]; reason: string }) =>
      changeFn({ data: p }),
    onSuccess: () => {
      toast.success("Plano alterado");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const suspend = useMutation({
    mutationFn: (p: { shop_id: string; reason: string }) => suspendFn({ data: p }),
    onSuccess: () => {
      toast.success("Estabelecimento suspenso");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const reactivate = useMutation({
    mutationFn: (shop_id: string) => reactivateFn({ data: { shop_id } }),
    onSuccess: () => {
      toast.success("Suspensão desfeita");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const [pedido, setPedido] = useState<PedidoDeMotivo | null>(null);

  if (isLoading) return <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>;
  // com dados de uma leitura anterior, a tela os mantém e avisa que a atualização falhou
  const aviso = error && (
    <AvisoDeErro
      mensagem={mensagemDeErroParaTela(error)}
      onTentar={() => void refetch()}
      tentando={isFetching}
    />
  );
  if (aviso && !data) return aviso;
  if (!data) return null;

  /** Próximo plano vendido; null no fim da escada e para plano gratuito ou antigo, que se troca em Empresas. */
  const vizinho = (atual: string | null, passo: 1 | -1) => {
    const i = TIERS.findIndex((t) => t === atual);
    return i === -1 ? null : (TIERS[i + passo] ?? null);
  };
  const pedirTroca = (s: { id: string; name: string; plan: string | null }, passo: 1 | -1) => {
    const new_plan = vizinho(s.plan, passo);
    if (!new_plan) return;
    setPedido({
      titulo: `Trocar para ${rotulo(PLANO, new_plan)}: ${s.name}`,
      explicacao: "Fica registrado como concessão sem prazo. Para desfazer, revogue em Cobrança.",
      acao: "Trocar plano",
      confirmar: (reason) => change.mutate({ shop_id: s.id, new_plan, reason }),
    });
  };

  return (
    <div className="space-y-6">
      {aviso}
      <div>
        <h1 className="text-2xl font-bold">Licenças & Planos</h1>
        <p className="text-sm text-muted-foreground">Limites, consumo e excedentes por empresa.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {PLANOS_GRAVADOS.map((p) => (
          <Card key={p} className="p-3">
            <div className="text-xs text-muted-foreground">{p}</div>
            <div className="text-2xl font-bold">{data.planSummary[p] ?? 0}</div>
            <div className="text-xs text-muted-foreground">
              {data.plans[p]?.professionals ?? "—"} prof ·{" "}
              {data.plans[p]?.appointments_month ?? "—"} agend/mês
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-4 divide-y divide-border">
        {data.items.map((s) => {
          const pPct = s.limits.professionals
            ? Math.min(100, (s.usage.professionals / s.limits.professionals) * 100)
            : 0;
          const aPct = s.limits.appointments_month
            ? Math.min(100, (s.usage.appointments_month / s.limits.appointments_month) * 100)
            : 0;
          return (
            <div key={s.id} className="py-3 grid md:grid-cols-[1fr_auto] gap-3 items-center">
              <div className="space-y-2 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium truncate">{s.name}</span>
                  <Badge variant="outline">{rotulo(PLANO, s.plan ?? "free")}</Badge>
                  <Badge
                    variant={
                      s.plan_status === "active"
                        ? "default"
                        : s.plan_status === "canceled"
                          ? "destructive"
                          : "secondary"
                    }
                  >
                    {rotulo(SITUACAO_DO_PLANO, s.plan_status)}
                  </Badge>
                  {s.suspensa_em && <Badge variant="destructive">Suspenso</Badge>}
                  {(s.over_professionals > 0 || s.over_appointments > 0) && (
                    <Badge variant="destructive">excedente</Badge>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <div className="flex justify-between">
                      <span>Profissionais</span>
                      <span>
                        {s.usage.professionals}/{s.limits.professionals}
                      </span>
                    </div>
                    <Progress
                      value={pPct}
                      aria-label={`Profissionais de ${s.name} usados do limite`}
                    />
                  </div>
                  <div>
                    <div className="flex justify-between">
                      <span>Agend./mês</span>
                      <span>
                        {s.usage.appointments_month}/{s.limits.appointments_month}
                      </span>
                    </div>
                    <Progress
                      value={aPct}
                      aria-label={`Agendamentos do mês de ${s.name} usados do limite`}
                    />
                  </div>
                </div>
              </div>
              <div className="flex gap-1 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!vizinho(s.plan, -1)}
                  onClick={() => pedirTroca(s, -1)}
                >
                  Plano menor
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!vizinho(s.plan, 1)}
                  onClick={() => pedirTroca(s, 1)}
                >
                  Plano maior
                </Button>
                {s.suspensa_em ? (
                  <Button size="sm" onClick={() => reactivate.mutate(s.id)}>
                    Desfazer suspensão
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() =>
                      setPedido({
                        titulo: `Suspender: ${s.name}`,
                        explicacao: explicacaoDaSuspensao,
                        acao: "Suspender",
                        destrutiva: true,
                        confirmar: (reason) => suspend.mutate({ shop_id: s.id, reason }),
                      })
                    }
                  >
                    Suspender
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </Card>
      <PedirMotivo pedido={pedido} fechar={() => setPedido(null)} />
    </div>
  );
}

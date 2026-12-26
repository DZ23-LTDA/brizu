import { createFileRoute } from "@tanstack/react-router";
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
import { rotulo, PLANO, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/licenses")({
  component: LicensesPage,
});

/**
 * Ordem canônica dos planos da plataforma, do menor para o maior. Precisa cobrir
 * TODAS as chaves de PLAN_LIMITS (platform-centers.functions.ts) e a lista de
 * platform.barbershops.tsx — "pro" estava faltando, então indexOf("pro") dava -1
 * e o botão "Upgrade" mandava new_plan: "free": um downgrade silencioso de toda
 * loja no plano pro. "growth" é o rótulo antigo com os mesmos limites de "pro";
 * os dois existem no banco, então os dois ficam aqui.
 */
const PLAN_ORDER = ["free", "starter", "growth", "pro", "business", "enterprise"];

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
    mutationFn: (p: { shop_id: string; new_plan: string }) => changeFn({ data: p }),
    onSuccess: () => {
      toast.success("Plano alterado");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const suspend = useMutation({
    mutationFn: (shop_id: string) => suspendFn({ data: { shop_id } }),
    onSuccess: () => {
      toast.success("Suspenso");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const reactivate = useMutation({
    mutationFn: (shop_id: string) => reactivateFn({ data: { shop_id } }),
    onSuccess: () => {
      toast.success("Reativado");
      invalidate();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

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

  /**
   * Próximo plano na escada. Devolve null quando o plano atual não está na
   * ordem canônica: sem isso, indexOf === -1 vira índice 0 e o "upgrade"
   * rebaixa a loja para o primeiro plano da lista.
   */
  const stepPlan = (current: string, dir: 1 | -1): string | null => {
    const idx = PLAN_ORDER.indexOf(current);
    if (idx === -1) return null;
    const target = idx + dir;
    if (target < 0 || target >= PLAN_ORDER.length) return null;
    return PLAN_ORDER[target];
  };

  const applyStep = (shopId: string, current: string, dir: 1 | -1) => {
    const next = stepPlan(current, dir);
    if (!next) {
      toast.error(`Plano "${current}" fora da escada de planos — mudança bloqueada.`);
      return;
    }
    change.mutate({ shop_id: shopId, new_plan: next });
  };

  return (
    <div className="space-y-6">
      {aviso}
      <div>
        <h1 className="text-2xl font-bold">Licenças & Planos</h1>
        <p className="text-sm text-muted-foreground">Limites, consumo e excedentes por empresa.</p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {PLAN_ORDER.map((p) => (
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
                  disabled={!stepPlan(s.plan ?? "free", -1)}
                  onClick={() => applyStep(s.id, s.plan ?? "free", -1)}
                >
                  ↓ Downgrade
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!stepPlan(s.plan ?? "free", 1)}
                  onClick={() => applyStep(s.id, s.plan ?? "free", 1)}
                >
                  ↑ Upgrade
                </Button>
                {s.plan_status === "canceled" ? (
                  <Button size="sm" onClick={() => reactivate.mutate(s.id)}>
                    Liberar
                  </Button>
                ) : (
                  <Button size="sm" variant="destructive" onClick={() => suspend.mutate(s.id)}>
                    Bloquear
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </Card>
    </div>
  );
}

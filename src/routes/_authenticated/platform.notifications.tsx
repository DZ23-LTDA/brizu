import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Bell, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  platformNotificationFeed,
  platformResolveNotification,
} from "@/lib/plataforma/platform-centers.functions";
import { rotulo, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { RotinasDaPlataforma } from "@/components/platform/rotinas-da-plataforma";

export const Route = createFileRoute("/_authenticated/platform/notifications")({
  component: NotificationsPage,
});

function NotificationsPage() {
  const qc = useQueryClient();
  const feedFn = useServerFn(platformNotificationFeed);
  const resolveFn = useServerFn(platformResolveNotification);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["platform-notifications"],
    queryFn: () => feedFn(),
    refetchInterval: 30000,
  });

  // Realtime sonoro: pip ao receber notificação nova
  useEffect(() => {
    const ch = supabase
      .channel("platform-notif-rt")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "platform_notifications" },
        () => {
          try {
            const AC: typeof AudioContext =
              window.AudioContext ??
              (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
            const ctx = new AC();
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.connect(g);
            g.connect(ctx.destination);
            o.frequency.value = 880;
            g.gain.value = 0.05;
            o.start();
            setTimeout(() => {
              o.stop();
              ctx.close();
            }, 180);
          } catch {
            /* sem áudio */
          }
          qc.invalidateQueries({ queryKey: ["platform-notifications"] });
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [qc]);

  const resolve = useMutation({
    mutationFn: (id: string) => resolveFn({ data: { id } }),
    onSuccess: () => {
      toast.success("Resolvido");
      qc.invalidateQueries({ queryKey: ["platform-notifications"] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (isLoading) return <Card className="p-6 text-sm text-muted-foreground">Carregando…</Card>;
  // sem o feed, a aba Rotinas continua: ela lê outra fonte
  if (!data) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold">Notificações da Plataforma</h1>
        <AvisoDeErro
          mensagem="Não foi possível ler as notificações."
          onTentar={() => void refetch()}
        />
        <Tabs defaultValue="rotinas">
          <TabsList>
            <TabsTrigger value="rotinas">Rotinas</TabsTrigger>
          </TabsList>
          <TabsContent value="rotinas">
            <RotinasDaPlataforma />
          </TabsContent>
        </Tabs>
      </div>
    );
  }

  const totals = {
    stored: data.stored.length,
    wh: data.webhook_failures.length,
    wa: data.whatsapp_offline.length,
    tr: data.trials_ending.length,
  };

  type BadgeVariant = "default" | "secondary" | "destructive" | "outline";
  const sevColor = (s: string): BadgeVariant =>
    s === "critical"
      ? "destructive"
      : s === "error"
        ? "destructive"
        : s === "warning"
          ? "secondary"
          : "outline";

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Bell className="w-6 h-6" />
        <div>
          <h1 className="text-2xl font-bold">Notificações da Plataforma</h1>
          <p className="text-sm text-muted-foreground">
            Eventos em tempo real (atualiza a cada 30s + realtime).
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Abertas</div>
          <div className="text-2xl font-bold">{totals.stored}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Webhooks falhando</div>
          <div className="text-2xl font-bold">{totals.wh}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">WhatsApp offline</div>
          <div className="text-2xl font-bold">{totals.wa}</div>
        </Card>
        <Card className="p-3">
          <div className="text-xs text-muted-foreground">Testes vencendo</div>
          <div className="text-2xl font-bold">{totals.tr}</div>
        </Card>
      </div>

      {/* o e-mail da vigia aponta para #rotinas */}
      <Tabs defaultValue={window.location.hash === "#rotinas" ? "rotinas" : "stored"}>
        {/* cinco abas não cabem em 390 px: quebram linha */}
        <TabsList className="h-auto flex-wrap justify-start">
          <TabsTrigger value="stored">Inbox</TabsTrigger>
          <TabsTrigger value="wh">Webhooks</TabsTrigger>
          <TabsTrigger value="wa">WhatsApp</TabsTrigger>
          <TabsTrigger value="tr">Trials</TabsTrigger>
          <TabsTrigger value="rotinas">Rotinas</TabsTrigger>
        </TabsList>

        <TabsContent value="rotinas">
          <RotinasDaPlataforma />
        </TabsContent>

        <TabsContent value="stored">
          <Card className="p-4 divide-y divide-border">
            {!data.stored.length && (
              <p className="text-sm text-muted-foreground text-center py-6">Caixa vazia 🎉</p>
            )}
            {data.stored.map((n) => (
              <div key={n.id} className="flex items-center justify-between py-3 gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <Badge variant={sevColor(n.severity)}>{n.severity}</Badge>
                    <span className="font-medium truncate">{n.title}</span>
                  </div>
                  {n.message && (
                    <div className="text-xs text-muted-foreground truncate">{n.message}</div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {new Date(n.created_at).toLocaleString("pt-BR")} · {n.kind}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => resolve.mutate(n.id)}>
                  <CheckCircle2 className="w-4 h-4 mr-1" /> Resolver
                </Button>
              </div>
            ))}
          </Card>
        </TabsContent>

        <TabsContent value="wh">
          <Card className="p-4 divide-y divide-border">
            {!data.webhook_failures.length && (
              <p className="text-sm text-muted-foreground text-center py-6">Sem falhas</p>
            )}
            {data.webhook_failures.map((w) => {
              const payload = (w.payload ?? {}) as { error?: string; message?: string };
              const msg = payload.error ?? payload.message ?? null;
              return (
                <div key={w.id} className="py-2 text-sm">
                  <Badge variant="destructive">{w.provider}</Badge> · {w.event}
                  {msg && <div className="text-xs text-muted-foreground truncate">{msg}</div>}
                  <div className="text-xs text-muted-foreground">
                    {new Date(w.created_at).toLocaleString("pt-BR")}
                  </div>
                </div>
              );
            })}
          </Card>
        </TabsContent>

        <TabsContent value="wa">
          <Card className="p-4 divide-y divide-border">
            {!data.whatsapp_offline.length && (
              <p className="text-sm text-muted-foreground text-center py-6">
                Todas instâncias conectadas
              </p>
            )}
            {data.whatsapp_offline.map((s) => (
              <div key={s.id} className="py-2 text-sm flex justify-between">
                <span>
                  {s.name}{" "}
                  <span className="text-xs text-muted-foreground">
                    ({s.whatsapp_instance_name})
                  </span>
                </span>
                <Badge variant="destructive">{s.whatsapp_status ?? "desconhecido"}</Badge>
              </div>
            ))}
          </Card>
        </TabsContent>

        <TabsContent value="tr">
          <Card className="p-4 divide-y divide-border">
            {!data.trials_ending.length && (
              <p className="text-sm text-muted-foreground text-center py-6">
                Sem trials próximos do fim
              </p>
            )}
            {data.trials_ending.map((s) => (
              <div key={s.id} className="py-2 text-sm flex justify-between">
                <span>{s.name}</span>
                <span className="text-xs text-muted-foreground">
                  vence{" "}
                  {s.trial_ends_at ? new Date(s.trial_ends_at).toLocaleDateString("pt-BR") : "—"} ·{" "}
                  {rotulo(SITUACAO_DO_PLANO, s.plan_status)}
                </span>
              </div>
            ))}
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

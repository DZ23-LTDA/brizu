import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { Loader2, UsersRound } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useCurrentShop } from "@/hooks/use-current-shop";
import { useUserContexts } from "@/hooks/use-contexts";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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

function ClientsPage() {
  const { user } = useAuth();
  const { active: activeCtx } = useUserContexts();
  const { shop } = useCurrentShop(user?.id, activeCtx?.shopId);
  const [rows, setRows] = useState<Client[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [segment, setSegment] = useState<ClientSegment | "all">("all");
  const [groupsClient, setGroupsClient] = useState<{ id: string; name: string } | null>(null);

  const intelFn = useServerFn(getClientIntelligence);
  const countsFn = useServerFn(segmentCounts);
  const [reloadKey, setReloadKey] = useState(0);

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
        .limit(2000);
      if (!cancelled) {
        if (error) toast.error(error.message);
        setRows((data ?? []) as unknown as Client[]);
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
          limit: 200,
        },
      }),
  });

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return rows;
    return rows.filter(
      (c) => c.name.toLowerCase().includes(needle) || c.phone.toLowerCase().includes(needle),
    );
  }, [rows, q]);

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

      <Tabs defaultValue="intel">
        <TabsList>
          <TabsTrigger value="intel">Intelligence</TabsTrigger>
          <TabsTrigger value="list">Lista completa</TabsTrigger>
        </TabsList>

        <TabsContent value="intel" className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(["all", "vip", "frequente", "novo", "em_risco", "dormente", "ativo"] as const).map(
              (s) => {
                const c = s === "all" ? null : counts.data?.[s];
                return (
                  <button
                    key={s}
                    onClick={() => setSegment(s)}
                    className={`px-3 py-1.5 rounded-md text-sm border transition ${
                      segment === s
                        ? "bg-primary text-primary-foreground border-primary"
                        : "border-border hover:bg-muted"
                    }`}
                  >
                    {s === "all" ? "Todos" : SEGMENT_LABEL[s]}
                    {c ? ` (${c.count})` : ""}
                  </button>
                );
              },
            )}
          </div>

          {intel.isLoading ? (
            <div className="flex justify-center p-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="grid gap-2">
              {(intel.data ?? []).map((c) => (
                <Card key={c.client_id} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-medium flex items-center gap-2">
                        {c.name}
                        <Badge variant={SEGMENT_VARIANT[c.segment ?? ""] ?? "outline"}>
                          {SEGMENT_LABEL[c.segment ?? ""] ?? c.segment ?? "—"}
                        </Badge>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {formatPhone(c.phone ?? "")} · {c.visits} visitas · score{" "}
                        {c.reliability_score ?? 100}
                      </div>
                    </div>
                    <div className="text-sm text-right">
                      <div>
                        LTV: <span className="font-medium">{formatMoney(Number(c.ltv ?? 0))}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Ticket: {formatMoney(Number(c.ticket_medio ?? 0))}
                      </div>
                    </div>
                  </div>
                </Card>
              ))}
              {(intel.data ?? []).length === 0 && (
                <Card className="p-8 text-center text-sm text-muted-foreground">
                  Nenhum cliente neste segmento.
                </Card>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="list" className="space-y-4">
          <Input
            placeholder="Buscar por nome ou telefone..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="max-w-sm"
          />

          {loading ? (
            <div className="flex justify-center p-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <Card className="p-8 text-center text-sm text-muted-foreground">
              Nenhum cliente encontrado.
            </Card>
          ) : (
            <div className="grid gap-2">
              {filtered.map((c) => (
                <Card key={c.id} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="font-medium flex items-center gap-2">
                        {c.name}
                        {(c.total_no_shows ?? 0) >= 1 && (
                          <Badge
                            variant="destructive"
                            className="bg-status-aviso hover:bg-status-aviso/90 text-white"
                          >
                            {c.total_no_shows} no-show{(c.total_no_shows ?? 0) > 1 ? "s" : ""}
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {formatPhone(c.phone)}
                        {c.email ? ` · ${c.email}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-4 text-sm text-muted-foreground">
                      <span>
                        Pontos:{" "}
                        <span className="text-foreground font-medium">{c.loyalty_points ?? 0}</span>
                      </span>
                      <span>
                        Cashback:{" "}
                        <span className="text-foreground font-medium">
                          {formatMoney(c.cashback_balance ?? 0)}
                        </span>
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setGroupsClient({ id: c.id, name: c.name })}
                      >
                        <UsersRound className="h-4 w-4 mr-1" />
                        Grupos
                      </Button>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {groupsClient && shop && (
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

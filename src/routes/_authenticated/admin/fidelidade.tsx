import { formatCents } from "@/lib/format";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Gift, Plus, Loader2, Trophy, Ticket } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useChaveDeIntencao } from "@/hooks/use-chave-de-intencao";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { redeemReward, listRedemptions } from "@/lib/loyalty.functions";

export const Route = createFileRoute("/_authenticated/admin/fidelidade")({
  head: () => ({ meta: [{ title: "Fidelidade — Brizu" }] }),
  component: LoyaltyPage,
});

const TIER_COLOR: Record<string, string> = {
  // cor de texto fixa por nível (o fundo é igual nos dois temas)
  bronze: "bg-nivel-bronze text-white",
  silver: "bg-nivel-prata text-marinho",
  gold: "bg-nivel-ouro text-marinho",
  vip: "bg-nivel-diamante text-marinho",
};

function LoyaltyPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const qc = useQueryClient();

  const accounts = useQuery({
    queryKey: ["loyalty-accounts", shop?.id],
    enabled: !!shop?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("loyalty_accounts")
        .select("id, points, cashback_cents, tier, client_id, clients(name, phone)")
        .eq("shop_id", shop!.id)
        .order("points", { ascending: false })
        .limit(200);
      if (error) throw error;
      return data ?? [];
    },
  });

  const rewards = useQuery({
    queryKey: ["loyalty-rewards", shop?.id],
    enabled: !!shop?.id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("loyalty_rewards")
        .select("*")
        .eq("shop_id", shop!.id)
        .order("cost_points");
      if (error) throw error;
      return data ?? [];
    },
  });

  const [rewardName, setRewardName] = useState("");
  const [rewardPoints, setRewardPoints] = useState("100");
  const addReward = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("loyalty_rewards").insert({
        shop_id: shop!.id,
        name: rewardName,
        cost_points: Number(rewardPoints),
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Recompensa criada");
      setRewardName("");
      qc.invalidateQueries({ queryKey: ["loyalty-rewards", shop?.id] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Gift className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-bold">Fidelidade & Clube VIP</h1>
      </div>

      <Tabs defaultValue="clientes">
        <TabsList>
          <TabsTrigger value="clientes">Clientes</TabsTrigger>
          <TabsTrigger value="recompensas">Recompensas</TabsTrigger>
          <TabsTrigger value="resgates">Resgates</TabsTrigger>
        </TabsList>

        <TabsContent value="clientes" className="mt-4">
          <Card className="p-0 overflow-hidden">
            {accounts.isLoading && (
              <div className="p-6 text-center">
                <Loader2 className="h-4 w-4 animate-spin mx-auto" />
              </div>
            )}
            {!accounts.isLoading && (accounts.data?.length ?? 0) === 0 && (
              <div className="p-8 text-center text-sm text-muted-foreground">
                Nenhum cliente com saldo de pontos ainda.
              </div>
            )}
            <div className="divide-y divide-border">
              {(accounts.data ?? []).map((a) => (
                <div key={a.id} className="flex items-center gap-3 p-3">
                  <Trophy className="h-5 w-5 text-muted-foreground" />
                  <div className="flex-1">
                    <div className="font-medium">{a.clients?.name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">{a.clients?.phone ?? ""}</div>
                  </div>
                  <Badge className={TIER_COLOR[a.tier]}>{a.tier.toUpperCase()}</Badge>
                  <div className="text-right">
                    <div className="font-bold">{a.points} pts</div>
                    <div className="text-xs text-muted-foreground">
                      {formatCents(a.cashback_cents)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="recompensas" className="mt-4 space-y-4">
          <Card className="p-4">
            <div className="grid grid-cols-1 md:grid-cols-[1fr_140px_auto] gap-2">
              <div>
                <Label>Nome</Label>
                <Input
                  value={rewardName}
                  onChange={(e) => setRewardName(e.target.value)}
                  placeholder="Corte grátis"
                />
              </div>
              <div>
                <Label>Custo (pts)</Label>
                <Input
                  type="number"
                  value={rewardPoints}
                  onChange={(e) => setRewardPoints(e.target.value)}
                />
              </div>
              <div className="flex items-end">
                <Button
                  onClick={() => addReward.mutate()}
                  disabled={!rewardName.trim() || addReward.isPending}
                >
                  <Plus className="h-4 w-4 mr-1" /> Adicionar
                </Button>
              </div>
            </div>
          </Card>
          <Card className="p-0 overflow-hidden">
            <div className="divide-y divide-border">
              {(rewards.data ?? []).map((r) => (
                <div key={r.id} className="p-3 flex items-center justify-between">
                  <div>
                    <div className="font-medium">{r.name}</div>
                    {r.description && (
                      <div className="text-xs text-muted-foreground">{r.description}</div>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="font-bold">{r.cost_points} pts</div>
                    {!r.active && (
                      <Badge variant="outline" className="text-xs">
                        inativa
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
              {(rewards.data?.length ?? 0) === 0 && (
                <div className="p-6 text-center text-sm text-muted-foreground">
                  Crie sua primeira recompensa acima.
                </div>
              )}
            </div>
          </Card>
        </TabsContent>

        <TabsContent value="resgates" className="mt-4">
          {shop && (
            <RedeemPanel
              shopId={shop.id}
              clients={(accounts.data ?? []).map((a) => ({
                id: a.client_id,
                name: a.clients?.name ?? "—",
                points: a.points,
              }))}
              rewards={(rewards.data ?? []).filter((r) => r.active)}
            />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function RedeemPanel({
  shopId,
  clients,
  rewards,
}: {
  shopId: string;
  clients: Array<{ id: string; name: string; points: number }>;
  rewards: Array<{ id: string; name: string; cost_points: number }>;
}) {
  const qc = useQueryClient();
  const redeemFn = useServerFn(redeemReward);
  const listFn = useServerFn(listRedemptions);
  const [clientId, setClientId] = useState("");
  const [rewardId, setRewardId] = useState("");
  // uma chave por intenção de resgate: o retry (resposta perdida, clique
  // repetido) leva a mesma chave e o servidor não debita de novo
  const chave = useChaveDeIntencao();

  const list = useQuery({
    queryKey: ["loyalty-redemptions", shopId],
    queryFn: () => listFn({ data: { shopId, limit: 50 } }),
  });

  const redeem = useMutation({
    mutationFn: () =>
      redeemFn({ data: { shopId, clientId, rewardId, idempotencyKey: chave.atual() } }),
    onSuccess: () => {
      chave.nova();
      toast.success("Resgate realizado");
      setClientId("");
      setRewardId("");
      qc.invalidateQueries({ queryKey: ["loyalty-redemptions", shopId] });
      qc.invalidateQueries({ queryKey: ["loyalty-accounts", shopId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <div className="grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2">
          <div>
            <Label>Cliente</Label>
            <Select
              value={clientId}
              onValueChange={(v) => {
                chave.nova();
                setClientId(v);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {clients.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({c.points} pts)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Recompensa</Label>
            <Select
              value={rewardId}
              onValueChange={(v) => {
                chave.nova();
                setRewardId(v);
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {rewards.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name} ({r.cost_points} pts)
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button
              onClick={() => redeem.mutate()}
              disabled={!clientId || !rewardId || redeem.isPending}
            >
              {redeem.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  <Ticket className="h-4 w-4 mr-1" /> Resgatar
                </>
              )}
            </Button>
          </div>
        </div>
      </Card>

      <Card className="p-0 overflow-hidden">
        <div className="divide-y divide-border">
          {(list.data ?? []).map((r) => (
            <div key={r.id} className="p-3 flex items-center justify-between">
              <div>
                <div className="font-medium">{r.reward?.name ?? "—"}</div>
                <div className="text-xs text-muted-foreground">
                  {r.client?.name ?? "—"}, {new Date(r.created_at).toLocaleString("pt-BR")}
                </div>
              </div>
              <Badge variant="outline">{r.points_spent} pts</Badge>
            </div>
          ))}
          {(list.data?.length ?? 0) === 0 && (
            <div className="p-6 text-center text-sm text-muted-foreground">
              Nenhum resgate ainda.
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}

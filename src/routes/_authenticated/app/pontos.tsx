import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, Sparkles, Coins, Award } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/format";

export const Route = createFileRoute("/_authenticated/app/pontos")({
  component: PointsPage,
});

type LoyaltyRow = {
  shop_id: string;
  points: number;
  cashback_cents: number;
  tier: string;
  shops: { name: string } | null;
};
type TxRow = {
  id: string;
  kind: string;
  points_delta: number;
  cashback_delta_cents: number;
  reason: string | null;
  created_at: string;
};

function PointsPage() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<LoyaltyRow[] | null>(null);
  const [txs, setTxs] = useState<TxRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) return;
    (async () => {
      // Get client IDs for this user across shops
      const { data: clients } = await supabase.from("clients").select("id").eq("user_id", user.id);
      const clientIds = (clients ?? []).map((c) => c.id);
      if (clientIds.length === 0) {
        setAccounts([]);
        setLoading(false);
        return;
      }
      const [{ data: accs }, { data: trans }] = await Promise.all([
        supabase
          .from("loyalty_accounts")
          .select("shop_id, points, cashback_cents, tier, shops:marketplace_shops(name)")
          .in("client_id", clientIds),
        supabase
          .from("loyalty_transactions")
          .select("id, kind, points_delta, cashback_delta_cents, reason, created_at")
          .in("client_id", clientIds)
          .order("created_at", { ascending: false })
          .limit(20),
      ]);
      setAccounts((accs ?? []) as unknown as LoyaltyRow[]);
      setTxs((trans ?? []) as TxRow[]);
      setLoading(false);
    })();
  }, [user]);

  if (loading) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  const totalPoints = (accounts ?? []).reduce((s, a) => s + a.points, 0);
  const totalCashback = (accounts ?? []).reduce((s, a) => s + a.cashback_cents, 0) / 100;
  const topTier =
    (accounts ?? [])
      .map((a) => a.tier)
      .sort()
      .reverse()[0] ?? "bronze";

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Pontos e cashback</h1>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="p-5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Coins className="h-4 w-4" /> Pontos
          </div>
          <div className="text-3xl font-bold mt-1">{totalPoints}</div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Sparkles className="h-4 w-4" /> Cashback
          </div>
          <div className="text-3xl font-bold mt-1">{formatMoney(totalCashback)}</div>
        </Card>
        <Card className="p-5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Award className="h-4 w-4" /> Nível
          </div>
          <div className="text-3xl font-bold mt-1 capitalize">{topTier}</div>
        </Card>
      </div>

      {(accounts ?? []).length > 0 && (
        <div>
          <h2 className="text-sm font-semibold mb-2">Por estabelecimento</h2>
          <div className="space-y-2">
            {accounts!.map((a) => (
              <Card key={a.shop_id} className="p-4 flex items-center justify-between">
                <div>
                  <div className="font-medium">{a.shops?.name ?? "Estabelecimento"}</div>
                  <div className="text-xs text-muted-foreground capitalize">{a.tier}</div>
                </div>
                <div className="text-right">
                  <div className="font-semibold">{a.points} pts</div>
                  <div className="text-xs text-muted-foreground">
                    {formatMoney(a.cashback_cents / 100)}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {txs.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold mb-2">Histórico</h2>
          <Card className="divide-y divide-border">
            {txs.map((t) => (
              <div key={t.id} className="p-3 flex items-center justify-between">
                <div>
                  <div className="text-sm">{t.reason ?? t.kind}</div>
                  <div className="text-xs text-muted-foreground">
                    {new Date(t.created_at).toLocaleDateString("pt-BR")}
                  </div>
                </div>
                <div
                  className={
                    t.points_delta >= 0
                      ? "text-sm font-semibold text-primary"
                      : "text-sm font-semibold text-destructive"
                  }
                >
                  {t.points_delta >= 0 ? "+" : ""}
                  {t.points_delta} pts
                </div>
              </div>
            ))}
          </Card>
        </div>
      )}

      {(accounts ?? []).length === 0 && (
        <Card className="p-8 text-center text-sm text-muted-foreground">
          Você ainda não tem pontos. Faça seu primeiro atendimento para começar a acumular!
        </Card>
      )}
    </div>
  );
}

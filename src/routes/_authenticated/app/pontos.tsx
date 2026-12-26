import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Loader2, Sparkles, Coins, Award } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { formatMoney } from "@/lib/comum/format";
import { idsDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";
import { dataNaLoja } from "@/lib/cliente/fuso-da-loja";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { maiorNivel, somarContasPorLoja } from "@/lib/cliente/contas-de-fidelidade";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";
import { nomeDoNivel } from "@/lib/clientes/loyalty-mensagens";
import { rotulo, LANCAMENTO_DE_FIDELIDADE } from "@/lib/comum/rotulos";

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
type LinhaDoBanco = Omit<LoyaltyRow, "shops">;
type TxRow = {
  id: string;
  kind: string;
  points_delta: number;
  cashback_delta_cents: number;
  reason: string | null;
  created_at: string;
  shop_id: string;
};

function PointsPage() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<LoyaltyRow[] | null>(null);
  const [txs, setTxs] = useState<TxRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [fusos, setFusos] = useState<Map<string, string>>(new Map());
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const tentarDeNovo = () => setTentativa((t) => t + 1);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      setSemNomeDaLoja(false);
      // Falha de leitura vira aviso, nunca "você ainda não tem pontos".
      const falhou = () => {
        if (!cancelled) {
          setAccounts([]);
          setTxs([]);
          setErro(true);
          setLoading(false);
        }
      };
      try {
        const { ids: clientIds, erro: erroClientes } = await idsDeClienteDoUsuario(user.id);
        if (erroClientes) return falhou();
        if (clientIds.length === 0) {
          if (!cancelled) {
            setAccounts([]);
            setTxs([]);
            setLoading(false);
          }
          return;
        }
        // Sem embed da loja (sem chave estrangeira: PGRST200 recusava a consulta
        // toda); o nome vem de nomesDasLojas (view client_booked_shops).
        const [{ data: accs, error: erroContas }, { data: trans, error: erroTxs }] =
          await Promise.all([
            supabase
              .from("loyalty_accounts")
              .select("shop_id, points, cashback_cents, tier")
              .in("client_id", clientIds),
            supabase
              .from("loyalty_transactions")
              .select("id, kind, points_delta, cashback_delta_cents, reason, created_at, shop_id")
              .in("client_id", clientIds)
              .order("created_at", { ascending: false })
              .limit(20),
          ]);
        if (erroContas || erroTxs) return falhou();
        // Uma conta por loja (duas fichas na mesma loja somam: ver somarContasPorLoja).
        const contas = somarContasPorLoja((accs ?? []) as LinhaDoBanco[]);
        const lancamentos = (trans ?? []) as TxRow[];
        const {
          nomes,
          fusos: relogios,
          falhou: falhouNomes,
        } = await nomesDasLojas([...contas, ...lancamentos].map((l) => l.shop_id));
        if (cancelled) return;
        setSemNomeDaLoja(falhouNomes);
        setFusos(relogios);
        setAccounts(
          contas.map((a) => ({
            ...a,
            shops: nomes.has(a.shop_id) ? { name: nomes.get(a.shop_id)! } : null,
          })),
        );
        setTxs(lancamentos);
        setLoading(false);
      } catch {
        // rejeição (rede, cancelamento): mesmo aviso, com tentar de novo
        falhou();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, tentativa]);

  if (loading) {
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (erro) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Pontos e cashback</h1>
        <FalhaAoCarregar oQue="seus pontos" onTentar={tentarDeNovo} />
      </div>
    );
  }

  const totalPoints = (accounts ?? []).reduce((s, a) => s + a.points, 0);
  const totalCashback = (accounts ?? []).reduce((s, a) => s + a.cashback_cents, 0) / 100;
  // pela hierarquia (ouro < diamante), não pela ordem alfabética
  const topTier = maiorNivel((accounts ?? []).map((a) => a.tier));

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
          <div className="text-3xl font-bold mt-1">{topTier ? nomeDoNivel(topTier) : "—"}</div>
        </Card>
      </div>

      {(accounts ?? []).length > 0 && (
        <div>
          <h2 className="text-sm font-semibold mb-2">Por estabelecimento</h2>
          <div className="space-y-2">
            {semNomeDaLoja && <SemNomeDaLoja onTentar={tentarDeNovo} />}
            {accounts!.map((a) => (
              <Card key={a.shop_id} className="p-4 flex items-center justify-between">
                <div>
                  <div className="font-medium">{a.shops?.name ?? "Estabelecimento"}</div>
                  <div className="text-xs text-muted-foreground">{nomeDoNivel(a.tier)}</div>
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
                  <div className="text-sm">
                    {t.reason ?? rotulo(LANCAMENTO_DE_FIDELIDADE, t.kind)}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {dataNaLoja(t.created_at, fusos.get(t.shop_id))}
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

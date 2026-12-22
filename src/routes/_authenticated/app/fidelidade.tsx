import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { Loader2, Sparkles, Trophy, Gift, ArrowRight, Crown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fichasDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";
import { proximaDoCatalogo, recompensasPorLoja } from "@/lib/cliente/contas-de-fidelidade";
import { nomesDasLojas } from "@/lib/cliente/nomes-das-lojas";
import { nomeDoNivel } from "@/lib/clientes/loyalty-mensagens";
import { formatMoney } from "@/lib/comum/format";
import { FalhaAoCarregar, SemNomeDaLoja } from "@/components/app/avisos-de-leitura";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { rotulo, LANCAMENTO_DE_FIDELIDADE } from "@/lib/comum/rotulos";

export const Route = createFileRoute("/_authenticated/app/fidelidade")({
  component: FidelidadePage,
});

type Account = {
  shop_id: string;
  points: number;
  cashback_cents: number;
  tier: string;
};
type Reward = {
  id: string;
  shop_id: string;
  name: string;
  description: string | null;
  cost_points: number;
  cost_cashback_cents: number;
  min_tier: string | null;
};
type Tx = {
  id: string;
  kind: string;
  points_delta: number;
  reason: string | null;
  created_at: string;
};

// Cor do texto por nível: branco sobre prata, ouro e diamante dava 2,56, 1,92 e
// 1,81:1. Marinho nesses três; branco no bronze (5,02:1). Travado no teste de contraste.
const TIERS = [
  { id: "bronze", label: "Bronze", min: 0, color: "bg-nivel-bronze", texto: "text-white" },
  { id: "prata", label: "Prata", min: 300, color: "bg-nivel-prata", texto: "text-marinho" },
  { id: "ouro", label: "Ouro", min: 1000, color: "bg-nivel-ouro", texto: "text-marinho" },
  {
    id: "diamante",
    label: "Diamante",
    min: 3000,
    color: "bg-nivel-diamante",
    texto: "text-marinho",
  },
];

/** Custo inteiro da recompensa: pontos e/ou cashback (o resgate exige os dois). */
function textoDoCusto(r: Pick<Reward, "cost_points" | "cost_cashback_cents">): string {
  const cashback = r.cost_cashback_cents ?? 0;
  return (
    [
      r.cost_points > 0 ? `${r.cost_points} pts` : null,
      cashback > 0 ? `${formatMoney(cashback / 100)} de cashback` : null,
    ]
      .filter(Boolean)
      .join(" + ") || "Grátis"
  );
}

/** O que falta para resgatar: pontos e/ou cashback, sempre os dois quando faltam os dois. */
function textoDoQueFalta(faltamPontos: number, faltamCashbackCents: number): string {
  return [
    faltamPontos > 0 ? `${faltamPontos} pontos` : null,
    faltamCashbackCents > 0 ? `${formatMoney(faltamCashbackCents / 100)} de cashback` : null,
  ]
    .filter(Boolean)
    .join(" e ");
}

function tierFromPoints(p: number) {
  let t = TIERS[0];
  for (const x of TIERS) if (p >= x.min) t = x;
  return t;
}
function nextTier(p: number) {
  return TIERS.find((x) => x.min > p) ?? null;
}

function FidelidadePage() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [rewards, setRewards] = useState<Reward[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [lojas, setLojas] = useState<string[]>([]);
  const [nomes, setNomes] = useState<Map<string, string>>(new Map());
  const [semNomeDaLoja, setSemNomeDaLoja] = useState(false);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setErro(false);
      setSemNomeDaLoja(false);
      // Falha de leitura vira aviso, nunca "você ainda não faz parte de nenhum
      // clube": a pessoa acharia que perdeu os pontos.
      const falhou = () => {
        if (!cancelled) {
          setAccounts([]);
          setRewards([]);
          setTxs([]);
          setErro(true);
          setLoading(false);
        }
      };
      try {
        const { fichas, erro: erroClientes } = await fichasDeClienteDoUsuario(user.id);
        if (erroClientes) return falhou();
        const clientIds = fichas.map((c) => c.id);
        const shopIds = Array.from(new Set(fichas.map((c) => c.shop_id)));
        if (clientIds.length === 0) {
          if (!cancelled) {
            setLojas([]);
            setAccounts([]);
            setRewards([]);
            setTxs([]);
            setLoading(false);
          }
          return;
        }
        // Sem embed de marketplace_shops: loyalty_accounts não tem chave
        // estrangeira para a view e o PostgREST recusava a consulta toda (PGRST200).
        const [a, r, t] = await Promise.all([
          supabase
            .from("loyalty_accounts")
            .select("shop_id,points,cashback_cents,tier")
            .in("client_id", clientIds),
          shopIds.length
            ? supabase
                .from("loyalty_rewards")
                .select("id,shop_id,name,description,cost_points,cost_cashback_cents,min_tier")
                .in("shop_id", shopIds)
                .eq("active", true)
            : Promise.resolve({ data: [], error: null }),
          supabase
            .from("loyalty_transactions")
            .select("id,kind,points_delta,reason,created_at")
            .in("client_id", clientIds)
            .order("created_at", { ascending: false })
            .limit(30),
        ]);
        if (a.error || r.error || t.error) return falhou();
        // nome da loja à parte: a falha dele vira aviso discreto, não derruba a tela
        const n = await nomesDasLojas(shopIds);
        if (cancelled) return;
        setLojas(shopIds);
        setNomes(n.nomes);
        setSemNomeDaLoja(n.falhou);
        // contas por ficha, sem somar: o resgate debita uma ficha só (ver
        // recompensasPorLoja); o total de pontos abaixo soma todas
        setAccounts((a.data ?? []) as Account[]);
        setRewards((r.data ?? []) as Reward[]);
        setTxs((t.data ?? []) as Tx[]);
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

  const totalPoints = useMemo(() => accounts.reduce((s, a) => s + a.points, 0), [accounts]);
  const current = tierFromPoints(totalPoints);
  const next = nextTier(totalPoints);
  const progressPct = next
    ? Math.min(100, ((totalPoints - current.min) / (next.min - current.min)) * 100)
    : 100;
  const pointsToNext = next ? next.min - totalPoints : 0;

  // Saldo e nível da conta da LOJA da recompensa (o resgate é por conta):
  // pontos de outra loja não contam e o nível mínimo é respeitado.
  const catalogo = useMemo(
    () => recompensasPorLoja(lojas, rewards, accounts),
    [lojas, rewards, accounts],
  );
  // Próxima recompensa tirada do mesmo catálogo: mesma regra (ficha da loja,
  // nível mínimo, pontos E cashback) da lista por loja.
  const proxima = useMemo(() => proximaDoCatalogo(catalogo), [catalogo]);
  const nextReward = proxima?.recompensa ?? null;
  const saldoDaRecompensa = proxima?.saldoDaFicha ?? 0;
  const rewardProgress = nextReward
    ? Math.min(100, (saldoDaRecompensa / nextReward.cost_points) * 100)
    : 0;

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
        <h1 className="text-2xl font-bold">Fidelidade</h1>
        <FalhaAoCarregar oQue="sua fidelidade" onTentar={() => setTentativa((n) => n + 1)} />
      </div>
    );
  }

  // Sem pontos E sem recompensa em nenhuma loja da pessoa: o convite. Com
  // recompensa mas sem pontos ainda, mostra o catálogo com o quanto falta.
  if (accounts.length === 0 && rewards.length === 0) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold">Fidelidade</h1>
        <Card className="p-8 text-center text-sm text-muted-foreground space-y-3">
          <Gift className="h-10 w-10 mx-auto text-primary" />
          <p>Você ainda não faz parte de nenhum clube de fidelidade.</p>
          <Link
            to="/app/agendar"
            className="text-primary text-sm font-medium inline-flex items-center gap-1 any-pointer-coarse:min-h-11"
          >
            Agendar primeiro atendimento <ArrowRight className="h-3 w-3" />
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Trophy className="h-6 w-6 text-primary" /> Fidelidade
        </h1>
        <Link
          to="/app/pontos"
          className="text-xs text-muted-foreground hover:text-primary any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:items-center"
        >
          Por estabelecimento
        </Link>
      </header>

      {/* Card nível */}
      <Card className={`p-6 relative overflow-hidden ${current.color} ${current.texto}`}>
        <div className="relative z-10 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-xs font-medium">Seu nível</div>
              <div className="text-3xl font-bold flex items-center gap-2">{current.label}</div>
            </div>
            <div className="text-right">
              <div className="text-xs font-medium">Pontos</div>
              <div className="text-3xl font-bold">{totalPoints}</div>
            </div>
          </div>
          {next ? (
            <>
              <Progress
                value={progressPct}
                aria-label={`Progresso para o nível ${next.label}`}
                className="bg-white/20"
              />
              <div className="text-xs font-medium">
                Faltam <strong>{pointsToNext} pts</strong> para {next.label}
              </div>
            </>
          ) : (
            <div className="text-xs font-medium flex items-center gap-1">
              <Crown className="h-3 w-3" /> Você atingiu o nível máximo!
            </div>
          )}
        </div>
      </Card>

      {/* Sofia */}
      <Card className="p-4 bg-primary/5 border-primary/30">
        <div className="flex items-start gap-3">
          <div className="h-9 w-9 rounded-full bg-primary/20 flex items-center justify-center shrink-0">
            <Sparkles className="h-4 w-4 text-primary" />
          </div>
          <div className="space-y-1 text-sm">
            <p>
              <strong>Sofia:</strong> Você possui <strong>{totalPoints} pontos</strong>.
            </p>
            {next && (
              <p>
                Faltam <strong>{pointsToNext} pontos</strong> para alcançar o nível {next.label}.
              </p>
            )}
            {proxima?.estado === "faltam" && (
              <p>
                Faltam{" "}
                <strong>
                  {textoDoQueFalta(proxima.faltamPontos, proxima.faltamCashbackCents)}
                </strong>{" "}
                para resgatar "{proxima.recompensa.name}".
              </p>
            )}
            {proxima?.estado === "pode_resgatar" && nextReward && (
              <p className="text-status-sucesso-fg font-medium">
                Você já pode resgatar "{nextReward.name}"! 🎉
              </p>
            )}
          </div>
        </div>
      </Card>

      {/* Próxima recompensa */}
      {nextReward && (
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-3">
            <Gift className="h-5 w-5 text-primary" />
            <h2 className="font-semibold">Próxima recompensa</h2>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium">{nextReward.name}</div>
                {nextReward.description && (
                  <div className="text-xs text-muted-foreground">{nextReward.description}</div>
                )}
              </div>
              <Badge variant="secondary">{textoDoCusto(nextReward)}</Badge>
            </div>
            <Progress
              value={rewardProgress}
              aria-label={`Pontos para a recompensa ${nextReward.name}`}
              aria-valuetext={`${Math.min(saldoDaRecompensa, nextReward.cost_points)} de ${nextReward.cost_points} pontos`}
            />
            <div className="text-xs text-muted-foreground">
              {Math.min(saldoDaRecompensa, nextReward.cost_points)} / {nextReward.cost_points}{" "}
              pontos
            </div>
          </div>
        </Card>
      )}

      {/* Recompensas por loja (R112): saldo da loja e quanto falta para cada uma */}
      {catalogo.length > 0 && (
        <section aria-labelledby="recompensas-por-loja" className="space-y-3">
          <h2 id="recompensas-por-loja" className="font-semibold">
            Recompensas por loja
          </h2>
          {semNomeDaLoja && <SemNomeDaLoja onTentar={() => setTentativa((n) => n + 1)} />}
          {catalogo.map((loja) => {
            const nome = nomes.get(loja.shop_id) ?? "Estabelecimento";
            return (
              <Card key={loja.shop_id} className="p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                  <h3 className="font-medium">{nome}</h3>
                  <span className="text-sm text-muted-foreground">
                    Seu saldo: <strong className="text-foreground">{loja.saldo} pts</strong>
                  </span>
                </div>
                {loja.recompensas.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Esta loja ainda não tem recompensas no clube.
                  </p>
                ) : (
                  <ul className="divide-y divide-border">
                    {loja.recompensas.map((s) => {
                      const r = s.recompensa;
                      const custo = textoDoCusto(r);
                      const falta = textoDoQueFalta(s.faltamPontos, s.faltamCashbackCents);
                      return (
                        <li key={r.id} className="py-3 space-y-2 text-sm">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-medium break-words">{r.name}</div>
                              {r.description && (
                                <div className="text-xs text-muted-foreground break-words">
                                  {r.description}
                                </div>
                              )}
                            </div>
                            <Badge
                              variant={s.estado === "pode_resgatar" ? "default" : "secondary"}
                              className="shrink-0 max-w-[50%] whitespace-normal text-right"
                            >
                              {custo}
                            </Badge>
                          </div>
                          {s.estado === "pode_resgatar" && (
                            <p className="text-status-sucesso-fg font-medium">
                              Você já pode resgatar. Peça na loja no seu próximo atendimento.
                            </p>
                          )}
                          {s.estado === "faltam" && (
                            <>
                              {r.cost_points > 0 && (
                                <Progress
                                  value={Math.min(100, (s.saldoDaFicha / r.cost_points) * 100)}
                                  aria-label={`Pontos juntados para ${r.name} em ${nome}`}
                                  aria-valuetext={`${Math.min(s.saldoDaFicha, r.cost_points)} de ${r.cost_points} pontos; faltam ${falta}`}
                                />
                              )}
                              <p className="text-muted-foreground">
                                Faltam <strong className="text-foreground">{falta}</strong>
                              </p>
                            </>
                          )}
                          {s.estado === "exige_nivel" && (
                            <p className="text-muted-foreground">
                              Disponível a partir do nível {nomeDoNivel(s.nivelExigido)}
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>
            );
          })}
        </section>
      )}

      {/* Histórico */}
      {txs.length > 0 && (
        <Card className="p-5">
          <h2 className="font-semibold mb-3">Histórico</h2>
          <ul className="divide-y divide-border">
            {txs.map((t) => (
              <li key={t.id} className="py-2.5 flex items-center justify-between text-sm">
                <div>
                  <div>{t.reason ?? rotulo(LANCAMENTO_DE_FIDELIDADE, t.kind)}</div>
                  <div className="text-xs text-muted-foreground">
                    {new Date(t.created_at).toLocaleDateString("pt-BR")}
                  </div>
                </div>
                <div
                  className={
                    t.points_delta >= 0
                      ? "font-semibold text-primary"
                      : "font-semibold text-destructive"
                  }
                >
                  {t.points_delta >= 0 ? "+" : ""}
                  {t.points_delta} pts
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

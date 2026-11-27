import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CreditCard } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { fetchEntitlements, accessMessage, type Entitlements } from "@/lib/entitlements";

/**
 * Estado da assinatura no topo do /admin.
 *
 * O que havia antes: o banner lia `shops.plan_status` e desistia com
 * `if (plan_status === "active") return null`. Como o DEFAULT da coluna é
 * 'active' para TODA loja, essa condição era verdadeira sempre — o banner nunca
 * aparecia, nem com o trial vencido. Era o único artefato de trial do produto,
 * e ele não renderizava.
 *
 * Agora a fonte é a mesma do banco (`dz23_plan_state`), então o que a tela diz é
 * exatamente o que a RLS aplica: TRIAL acabando, GRACE (pagamento atrasado) ou
 * RESTRICTED (modo de leitura).
 */
export function TrialBanner({ userId }: { userId?: string }) {
  const [ent, setEnt] = useState<Entitlements | null>(null);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      const { data: shop } = await supabase
        .from("shops")
        .select("id")
        .eq("owner_id", userId)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (!shop?.id || cancelled) return;
      const e = await fetchEntitlements(shop.id);
      if (!cancelled) setEnt(e);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (!ent) return null;

  const msg = accessMessage(ent);
  const endsAt = ent.state.trialEndsAt ? new Date(ent.state.trialEndsAt) : null;
  const daysLeft = endsAt
    ? Math.ceil((endsAt.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;

  // Sem aviso a dar: plano pago em dia, ou trial com folga.
  if (!msg && (ent.state.access !== "TRIAL" || daysLeft === null || daysLeft > 7)) return null;

  const severe = ent.state.access === "RESTRICTED";
  const title =
    msg?.title ?? `Seu período de teste termina em ${daysLeft} dia${daysLeft === 1 ? "" : "s"}.`;
  const detail =
    msg?.detail ??
    "Assine um plano para continuar com tudo liberado quando o teste terminar. Seus dados ficam como estão.";

  return (
    <div
      role="status"
      className={`mb-4 flex flex-col gap-3 rounded-lg border p-4 md:flex-row md:items-center md:justify-between ${
        severe
          ? "border-destructive/50 bg-destructive/10"
          : "border-status-aviso/50 bg-status-aviso/10"
      }`}
    >
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div>
          <p className="text-sm font-semibold">{title}</p>
          <p className="text-sm text-muted-foreground">{detail}</p>
        </div>
      </div>
      <Button asChild size="sm" className="shrink-0">
        <Link to="/planos">
          <CreditCard className="mr-2 h-4 w-4" aria-hidden="true" />
          {severe ? "Escolher um plano" : "Ver planos"}
        </Link>
      </Button>
    </div>
  );
}

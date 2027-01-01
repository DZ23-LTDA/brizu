import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";

import { useActiveShop } from "@/hooks/use-active-shop";
// recharts fica atrás de lazy(): importar SofiaImpactDashboard no topo do módulo
// da rota o colocava no grafo do routeTree.gen.ts (importado estaticamente), e o
// vendor-charts (~388 KB) passava a carregar em TODA página — inclusive a home,
// que não tem gráfico. Mesmo padrão de satisfacao.tsx.
const SofiaImpactDashboard = lazy(() =>
  import("@/components/sofia/SofiaImpactDashboard").then((m) => ({
    default: m.SofiaImpactDashboard,
  })),
);
import { Card } from "@/components/ui/card";
import { SofiaEmBreve } from "@/components/sofia/sofia-em-breve";
import { TELAS_INTERNAS_DA_SOFIA_LIBERADAS } from "@/lib/sofia/sofia-telas-internas";
import { SofiaAutoReplyToggle } from "@/components/sofia/SofiaAutoReplyToggle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_authenticated/admin/sofia-impacto")({
  component: PaginaDeImpactoDaSofia,
});

function PaginaDeImpactoDaSofia() {
  return TELAS_INTERNAS_DA_SOFIA_LIBERADAS ? <SofiaImpactPage /> : <SofiaEmBreve />;
}

function SofiaImpactPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const [days, setDays] = useState(30);

  if (!shop) {
    return (
      <Card className="p-8 text-center text-sm text-muted-foreground">
        Selecione uma empresa para visualizar o impacto da Sofia.
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold">Impacto da IA Sofia</h1>
          <p className="text-sm text-muted-foreground">Quanto a Sofia já fez pela {shop.name}.</p>
        </div>
        <Select value={String(days)} onValueChange={(v) => setDays(Number(v))}>
          <SelectTrigger className="w-[160px]" aria-label="Período">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Últimos 7 dias</SelectItem>
            <SelectItem value="30">Últimos 30 dias</SelectItem>
            <SelectItem value="90">Últimos 90 dias</SelectItem>
            <SelectItem value="365">Último ano</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <SofiaAutoReplyToggle shopId={shop.id} enabled={Boolean(shop.ai_auto_reply_enabled)} />

      <Suspense
        fallback={<Card className="p-8 text-center text-muted-foreground">Carregando…</Card>}
      >
        <SofiaImpactDashboard shopId={shop.id} days={days} />
      </Suspense>
    </div>
  );
}

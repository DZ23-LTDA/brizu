import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Package } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { listMyPackages } from "@/lib/packages.functions";
import { rotulo, PACOTE_VENDIDO } from "@/lib/rotulos";

export const Route = createFileRoute("/_authenticated/app/pacotes")({
  component: MyPackagesPage,
});

type Row = {
  id: string;
  total_sessions: number;
  sessions_used: number;
  purchased_at: string;
  expires_at: string | null;
  status: string;
  service_packages: { name: string; description: string | null } | null;
  shops: { name: string; slug: string } | null;
};

function MyPackagesPage() {
  const list = useServerFn(listMyPackages);
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    list().then((r) => {
      setRows(r as Row[]);
      setLoading(false);
    });
  }, [list]);

  return (
    <div className="container mx-auto px-4 py-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <Package className="h-6 w-6 text-primary" /> Meus Pacotes
        </h1>
        <p className="text-muted-foreground text-sm">
          Sessões disponíveis nos estabelecimentos onde você comprou pacotes.
        </p>
      </div>

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : rows.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          Você ainda não tem pacotes ativos.
        </Card>
      ) : (
        <div className="grid gap-3">
          {rows.map((r) => {
            const left = r.total_sessions - r.sessions_used;
            const pct = (r.sessions_used / r.total_sessions) * 100;
            return (
              <Card key={r.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="font-semibold">{r.service_packages?.name ?? "Pacote"}</div>
                    <div className="text-sm text-muted-foreground">{r.shops?.name}</div>
                  </div>
                  <Badge variant={r.status === "active" ? "default" : "secondary"}>
                    {rotulo(PACOTE_VENDIDO, r.status)}
                  </Badge>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-sm">
                    <span>{left} sessões restantes</span>
                    <span className="text-muted-foreground">
                      {r.sessions_used}/{r.total_sessions}
                    </span>
                  </div>
                  <Progress
                    value={pct}
                    aria-label={`Sessões usadas do pacote ${r.service_packages?.name ?? ""}`.trim()}
                  />
                </div>
                {r.expires_at && (
                  <div className="text-xs text-muted-foreground">
                    Vence em {new Date(r.expires_at).toLocaleDateString("pt-BR")}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

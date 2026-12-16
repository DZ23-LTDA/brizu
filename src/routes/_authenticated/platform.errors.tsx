import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { platformListErrorLogs } from "@/lib/plataforma/platform-errors.functions";

export const Route = createFileRoute("/_authenticated/platform/errors")({
  component: ErrorsPage,
});

function ErrorsPage() {
  const fn = useServerFn(platformListErrorLogs);
  const [hours, setHours] = useState(24);
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState("");

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["platform-error-logs", hours, search, scope],
    queryFn: () => fn({ data: { hours, search: search || undefined, scope: scope || undefined } }),
    refetchInterval: 30000,
  });

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-6 h-6 text-destructive" />
          <div>
            <h1 className="text-2xl font-bold">Erros & Observabilidade</h1>
            <p className="text-sm text-muted-foreground">
              Stream de erros estruturados, atualizado a cada 30s{isFetching && ", verificando…"}
            </p>
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          <RefreshCw className="w-4 h-4 mr-2" /> Atualizar
        </Button>
      </div>

      <div className="flex flex-wrap gap-3">
        <select
          aria-label="Período"
          className="h-9 rounded-md border border-input bg-background px-3 text-sm any-pointer-coarse:min-h-11"
          value={hours}
          onChange={(e) => setHours(Number(e.target.value))}
        >
          <option value={1}>Última hora</option>
          <option value={24}>Últimas 24h</option>
          <option value={168}>Últimos 7 dias</option>
          <option value={720}>Últimos 30 dias</option>
        </select>
        <Input
          aria-label="Filtrar por mensagem"
          placeholder="Filtrar mensagem…"
          className="max-w-xs"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Input
          aria-label="Filtrar por scope"
          placeholder="Filtrar scope (ex: mp-webhook)"
          className="max-w-xs"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        />
      </div>

      {data?.topScopes && data.topScopes.length > 0 && (
        <Card className="p-4">
          <div className="text-sm font-semibold mb-3">Top scopes</div>
          <div className="flex flex-wrap gap-2">
            {data.topScopes.map((s) => (
              <Badge
                key={s.scope}
                variant={scope === s.scope ? "default" : "secondary"}
                className="cursor-pointer"
                onClick={() => setScope(scope === s.scope ? "" : s.scope)}
              >
                {s.scope} · {s.count}
              </Badge>
            ))}
          </div>
        </Card>
      )}

      <Card className="p-0 overflow-hidden">
        {isLoading ? (
          <div className="p-6 text-sm text-muted-foreground">Carregando…</div>
        ) : !data?.items.length ? (
          <div className="p-10 text-center text-sm text-muted-foreground">
            Nenhum erro registrado no período. 🎉
          </div>
        ) : (
          <div className="divide-y">
            {data.items.map((row) => (
              <details key={row.id} className="group">
                <summary className="flex items-start gap-3 p-3 cursor-pointer hover:bg-muted/50">
                  <Badge variant="outline" className="shrink-0 mt-0.5">
                    {row.scope}
                  </Badge>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm truncate font-medium">{row.message}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {new Date(row.created_at).toLocaleString("pt-BR")}
                      {row.shop_id && ` · shop:${row.shop_id.slice(0, 8)}`}
                      {row.user_id && ` · user:${row.user_id.slice(0, 8)}`}
                    </div>
                  </div>
                </summary>
                <div className="px-3 pb-3 pl-12">
                  <pre className="text-xs bg-muted p-3 rounded overflow-x-auto whitespace-pre-wrap break-all">
                    {JSON.stringify(row.context, null, 2)}
                  </pre>
                </div>
              </details>
            ))}
          </div>
        )}
      </Card>

      <div className="text-xs text-muted-foreground text-right">
        {data?.total ?? 0} erro(s) no período
      </div>
    </div>
  );
}

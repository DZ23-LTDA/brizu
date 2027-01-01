import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  platformSofiaOverview,
  platformSofiaSetPause,
  platformSofiaUpdatePrompt,
} from "@/lib/plataforma/platform-ops.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisarFeito } from "@/lib/plataforma/avisar-feito";

export const Route = createFileRoute("/_authenticated/platform/sofia")({
  component: SofiaOpsPage,
});

function SofiaOpsPage() {
  const qc = useQueryClient();
  const overviewFn = useServerFn(platformSofiaOverview);
  const pauseFn = useServerFn(platformSofiaSetPause);
  const promptFn = useServerFn(platformSofiaUpdatePrompt);

  const [shopId, setShopId] = useState("");
  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryKey: ["sofia-ops", shopId],
    queryFn: () => overviewFn({ data: shopId ? { shop_id: shopId } : {} }),
  });

  const pause = useMutation({
    mutationFn: (m: number) => pauseFn({ data: { shop_id: shopId, minutes: m } }),
    onSuccess: (r) => {
      // o horário é o que o banco gravou, não o que a tela pediu
      avisarFeito(
        r.until
          ? `Sofia pausada até ${new Date(r.until).toLocaleString("pt-BR")}`
          : "Sofia retomada: ela volta a responder",
        r.registrado,
      );
      qc.invalidateQueries();
    },
    // fica na tela até a pessoa fechar: é a pausa de emergência
    onError: (e: Error) =>
      toast.error(
        mensagemDeErroParaTela(
          e,
          "A mudança NÃO foi confirmada: considere que a Sofia continua como estava. Tente de novo.",
        ),
        { duration: Infinity },
      ),
  });

  const [prompt, setPrompt] = useState("");
  const updatePrompt = useMutation({
    mutationFn: () => promptFn({ data: { shop_id: shopId, prompt } }),
    onSuccess: (r) => avisarFeito("Instruções da Sofia salvas", r.registrado),
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const shops = data?.shops ?? [];
  const actions = data?.actions ?? [];
  const threads = data?.threads ?? [];
  const pausadaAte = shops.find((s) => s.id === shopId)?.ai_paused_until;
  const estaPausada = !!pausadaAte && new Date(pausadaAte) > new Date();

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Sofia Operations (M19)</h1>
        <p className="text-sm text-muted-foreground">
          Threads, ações e controle de IA por estabelecimento.
        </p>
      </header>

      {error && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Threads</div>
          <div className="text-2xl font-bold">{data?.stats.threads ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Ações</div>
          <div className="text-2xl font-bold">{data?.stats.actions ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Falhas</div>
          <div className="text-2xl font-bold text-destructive">{data?.stats.failed ?? "—"}</div>
        </Card>
      </div>

      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Estabelecimento"
            className="rounded-md border border-input bg-background px-3 py-2 text-sm any-pointer-coarse:min-h-11"
            value={shopId}
            onChange={(e) => setShopId(e.target.value)}
          >
            <option value="">Todos os estabelecimentos</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {shopId && (
            <>
              <Button
                size="sm"
                variant="outline"
                onClick={() => pause.mutate(60)}
                disabled={pause.isPending}
              >
                Pausar 1h
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => pause.mutate(60 * 24)}
                disabled={pause.isPending}
              >
                Pausar 24h
              </Button>
              <Button size="sm" onClick={() => pause.mutate(0)} disabled={pause.isPending}>
                Retomar
              </Button>
              {data && (
                <span role="status" className="text-sm text-muted-foreground">
                  {estaPausada
                    ? `Pausada até ${new Date(pausadaAte).toLocaleString("pt-BR")}`
                    : "Sem pausa agora"}
                </span>
              )}
            </>
          )}
        </div>

        {shopId && (
          <div className="space-y-2 pt-2 border-t">
            <Input
              placeholder="Novo system prompt..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <Button
              size="sm"
              onClick={() => updatePrompt.mutate()}
              disabled={!prompt || updatePrompt.isPending}
            >
              Salvar prompt
            </Button>
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4">
          <h3 className="font-semibold mb-3">Últimas ações</h3>
          {isLoading ? (
            <div className="text-sm text-muted-foreground">Carregando...</div>
          ) : (
            <ul
              tabIndex={0}
              aria-label="Ações recentes"
              className="space-y-1 max-h-96 overflow-auto text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
            >
              {actions.map((a) => (
                <li key={a.id} className="flex items-center justify-between border-b py-1">
                  <span className="truncate">{a.title || a.kind}</span>
                  <Badge
                    variant={
                      a.status === "failed" || a.status === "error" ? "destructive" : "secondary"
                    }
                  >
                    {a.status}
                  </Badge>
                </li>
              ))}
              {data && !actions.length && <li className="text-muted-foreground">Sem ações.</li>}
            </ul>
          )}
        </Card>
        <Card className="p-4">
          <h3 className="font-semibold mb-3">Threads recentes</h3>
          <ul
            tabIndex={0}
            aria-label="Threads recentes"
            className="space-y-1 max-h-96 overflow-auto text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {threads.map((t) => (
              <li key={t.id} className="border-b py-1 truncate">
                {t.title || t.id.slice(0, 8)} · {new Date(t.updated_at).toLocaleString()}
              </li>
            ))}
            {data && !threads.length && <li className="text-muted-foreground">Sem threads.</li>}
          </ul>
        </Card>
      </div>
    </div>
  );
}

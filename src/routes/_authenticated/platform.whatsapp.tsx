import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  platformWhatsAppOverview,
  platformWhatsAppResetStatus,
} from "@/lib/plataforma/platform-ops.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisarFeito } from "@/lib/plataforma/avisar-feito";

export const Route = createFileRoute("/_authenticated/platform/whatsapp")({
  component: WhatsAppOpsPage,
});

function WhatsAppOpsPage() {
  const qc = useQueryClient();
  const overviewFn = useServerFn(platformWhatsAppOverview);
  const resetFn = useServerFn(platformWhatsAppResetStatus);

  const { data, error, isFetching, isLoading, refetch } = useQuery({
    queryKey: ["wa-ops"],
    queryFn: () => overviewFn(),
  });
  const items = data?.items ?? [];

  const reset = useMutation({
    mutationFn: (shop_id: string) => resetFn({ data: { shop_id } }),
    onSuccess: (r) => {
      avisarFeito("Situação do WhatsApp conferida no provedor", r.registrado);
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">WhatsApp Operations (M20)</h1>
        <p className="text-sm text-muted-foreground">
          Instâncias, conversas e falhas por estabelecimento.
        </p>
      </header>

      {error && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}

      {isLoading ? (
        <div className="text-sm">Carregando...</div>
      ) : !data ? null : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {items.map((s) => (
            <Card key={s.id} className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-semibold">{s.name}</div>
                  <div className="text-xs text-muted-foreground">
                    {s.whatsapp_instance_name || s.whatsapp_instance || "sem instância"}
                  </div>
                </div>
                <Badge variant={s.whatsapp_status === "connected" ? "default" : "secondary"}>
                  {s.whatsapp_status || "—"}
                </Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div>
                  <span className="text-muted-foreground">Conversas:</span> <b>{s.conversations}</b>
                </div>
                <div>
                  <span className="text-muted-foreground">Falhas:</span>{" "}
                  <b className={s.failed_messages ? "text-destructive" : ""}>{s.failed_messages}</b>
                </div>
                <div>
                  <span className="text-muted-foreground">Auto-reply:</span>{" "}
                  <b>{s.ai_auto_reply_enabled ? "on" : "off"}</b>
                </div>
              </div>
              <div className="flex gap-1 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => reset.mutate(s.id)}
                  disabled={reset.isPending}
                >
                  Verificar no provedor
                </Button>
              </div>
            </Card>
          ))}
          {!items.length && (
            <div className="col-span-2 text-sm text-muted-foreground">
              Nenhuma instância encontrada.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

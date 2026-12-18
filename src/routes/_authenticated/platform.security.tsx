import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  platformSecurityOverview,
  platformSecurityBlockIp,
} from "@/lib/plataforma/platform-ops.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/security")({
  component: SecurityPage,
});

function SecurityPage() {
  const qc = useQueryClient();
  const fn = useServerFn(platformSecurityOverview);
  const blockFn = useServerFn(platformSecurityBlockIp);
  const { data, isLoading } = useQuery({ queryKey: ["platform-security"], queryFn: () => fn() });

  const [ip, setIp] = useState("");
  const [reason, setReason] = useState("");
  const block = useMutation({
    mutationFn: () => blockFn({ data: { ip, reason } }),
    onSuccess: () => {
      toast.success("IP bloqueado");
      setIp("");
      setReason("");
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  if (isLoading || !data) return <div className="text-sm">Carregando...</div>;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Security Center (M26)</h1>
        <p className="text-sm text-muted-foreground">
          Eventos sensíveis, IPs suspeitos e usuários banidos.
        </p>
      </header>

      <div className="grid grid-cols-3 gap-4">
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Eventos auditados</div>
          <div className="text-2xl font-bold">{data.totals.events}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Sensíveis</div>
          <div className="text-2xl font-bold text-status-aviso-fg">{data.totals.sensitive}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-muted-foreground">Banidos</div>
          <div className="text-2xl font-bold text-destructive">{data.totals.banned}</div>
        </Card>
      </div>

      <Card className="p-5 space-y-3">
        <h3 className="font-semibold">Bloquear IP</h3>
        <div className="flex gap-2">
          <Input placeholder="123.45.67.89" value={ip} onChange={(e) => setIp(e.target.value)} />
          <Input placeholder="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button onClick={() => block.mutate()} disabled={!ip || block.isPending}>
            Bloquear
          </Button>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4">
          <h3 className="font-semibold mb-3">IPs suspeitos (≥10 ações)</h3>
          <ul
            tabIndex={0}
            aria-label="IPs suspeitos"
            className="space-y-1 text-sm max-h-80 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {data.suspicious_ips.map((x) => (
              <li key={x.ip} className="flex justify-between border-b py-1">
                <span className="font-mono">{x.ip}</span>
                <span className="text-muted-foreground">{x.count} ações</span>
              </li>
            ))}
            {!data.suspicious_ips.length && (
              <li className="text-muted-foreground">Sem atividades suspeitas.</li>
            )}
          </ul>
        </Card>

        <Card className="p-4">
          <h3 className="font-semibold mb-3">Usuários banidos</h3>
          <ul
            tabIndex={0}
            aria-label="Usuários banidos"
            className="space-y-1 text-sm max-h-80 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {data.banned_users.map((u) => (
              <li key={u.id} className="flex justify-between border-b py-1">
                <span>{u.email}</span>
                <span className="text-muted-foreground">
                  até {u.banned_until ? new Date(u.banned_until).toLocaleString() : "—"}
                </span>
              </li>
            ))}
            {!data.banned_users.length && (
              <li className="text-muted-foreground">Nenhum usuário banido.</li>
            )}
          </ul>
        </Card>
      </div>

      <Card className="p-4">
        <h3 className="font-semibold mb-3">Eventos sensíveis recentes</h3>
        <div
          tabIndex={0}
          role="region"
          aria-label="Eventos sensíveis recentes"
          className="text-xs space-y-1 max-h-96 overflow-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {data.sensitive.map((e) => (
            <div key={e.id} className="border-b py-1 flex items-center gap-2">
              <Badge variant="outline">{e.action}</Badge>
              <span className="text-muted-foreground">
                {new Date(e.created_at).toLocaleString()}
              </span>
              <span className="ml-auto font-mono">{e.actor_email ?? e.actor_id?.slice(0, 8)}</span>
              {e.ip_address && <span className="text-muted-foreground">· {e.ip_address}</span>}
            </div>
          ))}
          {!data.sensitive.length && (
            <div className="text-muted-foreground">Sem eventos sensíveis.</div>
          )}
        </div>
      </Card>
    </div>
  );
}

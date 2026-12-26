import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  platformRecoveryRecreateOwner,
  platformRecoveryResetFlags,
  platformRecoveryFixRoles,
} from "@/lib/plataforma/platform-ops.functions";
import { platformListShopsEnriched } from "@/lib/plataforma/platform-centers.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/platform/recovery")({
  component: RecoveryPage,
});

function RecoveryPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(platformListShopsEnriched);
  const recreateFn = useServerFn(platformRecoveryRecreateOwner);
  const resetFlagsFn = useServerFn(platformRecoveryResetFlags);
  const fixRolesFn = useServerFn(platformRecoveryFixRoles);

  const { data } = useQuery({ queryKey: ["recovery-shops"], queryFn: () => listFn({ data: {} }) });
  const shops = data?.items ?? [];

  const [shopId, setShopId] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [userId, setUserId] = useState("");
  const [roles, setRoles] = useState("owner");

  const recreate = useMutation({
    mutationFn: () => recreateFn({ data: { shop_id: shopId, email: ownerEmail, name: ownerName } }),
    onSuccess: (r) => {
      if (r.aviso) toast.warning(r.aviso);
      else toast.success("O estabelecimento está com o novo dono");
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const resetFlags = useMutation({
    mutationFn: () => resetFlagsFn({ data: { shop_id: shopId } }),
    onSuccess: () => toast.success("Feature flags resetadas"),
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const fixRoles = useMutation({
    mutationFn: () =>
      fixRolesFn({
        data: {
          user_id: userId,
          roles: roles
            .split(",")
            .map((r) => r.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: () => toast.success("Funções corrigidas"),
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  return (
    <div className="space-y-6 max-w-4xl">
      <header>
        <h1 className="text-2xl font-bold">Tenant Recovery (M18)</h1>
        <p className="text-sm text-muted-foreground">Recupere qualquer empresa sem SQL manual.</p>
      </header>

      <Card className="p-6 space-y-3">
        <h2 className="font-semibold">Recriar ou trocar o dono</h2>
        <div>
          <Label htmlFor="rec-1">Empresa</Label>
          <select
            id="rec-1"
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm any-pointer-coarse:min-h-11"
            value={shopId}
            onChange={(e) => setShopId(e.target.value)}
          >
            <option value="">Selecione...</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.slug})
              </option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="rec-2">Email do novo owner</Label>
            <Input id="rec-2" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="rec-3">Nome</Label>
            <Input id="rec-3" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} />
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            onClick={() => recreate.mutate()}
            disabled={!shopId || !ownerEmail || !ownerName || recreate.isPending}
          >
            Recriar owner
          </Button>
          <Button
            variant="outline"
            onClick={() => resetFlags.mutate()}
            disabled={!shopId || resetFlags.isPending}
          >
            Resetar feature flags
          </Button>
        </div>
      </Card>

      <Card className="p-6 space-y-3">
        <h2 className="font-semibold">Corrigir funções do usuário</h2>
        <div>
          <Label htmlFor="rec-4">ID do usuário</Label>
          <Input
            id="rec-4"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            placeholder="uuid"
          />
        </div>
        <div>
          <Label htmlFor="rec-5">Funções (separadas por vírgula)</Label>
          <Input
            id="rec-5"
            value={roles}
            onChange={(e) => setRoles(e.target.value)}
            placeholder="owner, admin, reception"
          />
        </div>
        <Button onClick={() => fixRoles.mutate()} disabled={!userId || fixRoles.isPending}>
          Aplicar roles
        </Button>
      </Card>
    </div>
  );
}

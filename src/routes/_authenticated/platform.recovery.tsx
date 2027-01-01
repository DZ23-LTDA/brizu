import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "sonner";
import {
  platformRecoveryRecreateOwner,
  platformRecoveryResetFlags,
  platformRecoveryFixRoles,
} from "@/lib/plataforma/platform-ops.functions";
import { platformListShopsEnriched } from "@/lib/plataforma/platform-centers.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisarFeito } from "@/lib/plataforma/avisar-feito";
import { ROLE_LABEL } from "@/hooks/use-contexts";
import { PAPEIS, type Papel } from "@/lib/plataforma/papeis";

export const Route = createFileRoute("/_authenticated/platform/recovery")({
  component: RecoveryPage,
});

const ID_DE_CONTA = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function RecoveryPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(platformListShopsEnriched);
  const recreateFn = useServerFn(platformRecoveryRecreateOwner);
  const resetFlagsFn = useServerFn(platformRecoveryResetFlags);
  const fixRolesFn = useServerFn(platformRecoveryFixRoles);

  const [busca, setBusca] = useState("");
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["recovery-shops", busca],
    queryFn: () => listFn({ data: { search: busca || undefined } }),
  });
  const shops = data?.items ?? [];

  const [shopId, setShopId] = useState("");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [userId, setUserId] = useState("");
  const [roles, setRoles] = useState<Papel[]>([]);
  const idValido = ID_DE_CONTA.test(userId.trim());

  const recreate = useMutation({
    mutationFn: () => recreateFn({ data: { shop_id: shopId, email: ownerEmail, name: ownerName } }),
    onSuccess: () => {
      toast.success("O estabelecimento está com o novo dono");
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const resetFlags = useMutation({
    mutationFn: () => resetFlagsFn({ data: { shop_id: shopId } }),
    onSuccess: (r) => avisarFeito("Opções do estabelecimento restauradas", r.registrado),
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const fixRoles = useMutation({
    mutationFn: () => fixRolesFn({ data: { user_id: userId.trim(), roles } }),
    onSuccess: (r) =>
      toast.success(`Funções da conta agora: ${r.roles.map((p) => ROLE_LABEL[p] ?? p).join(", ")}`),
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  return (
    <div className="space-y-6 max-w-4xl">
      <header>
        <h1 className="text-2xl font-bold">Tenant Recovery (M18)</h1>
        <p className="text-sm text-muted-foreground">Recupere qualquer empresa sem SQL manual.</p>
      </header>

      {error && !data && (
        <AvisoDeErro
          mensagem={mensagemDeErroParaTela(error)}
          onTentar={() => void refetch()}
          tentando={isFetching}
        />
      )}

      <Card className="p-6 space-y-3">
        <h2 className="font-semibold">Recriar ou trocar o dono</h2>
        <div>
          <Label htmlFor="rec-busca">Buscar estabelecimento (nome, endereço ou CNPJ)</Label>
          <Input id="rec-busca" value={busca} onChange={(e) => setBusca(e.target.value)} />
          {(data?.total ?? 0) > shops.length && (
            <p className="mt-1 text-xs text-muted-foreground">
              A lista mostra os {shops.length} mais novos de {data?.total}. Busque para achar os
              outros.
            </p>
          )}
        </div>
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
            aria-invalid={userId.trim() !== "" && !idValido}
            aria-describedby="rec-4-ajuda"
          />
          <p id="rec-4-ajuda" className="mt-1 text-xs text-muted-foreground">
            {userId.trim() !== "" && !idValido
              ? "Este ID não está completo. Copie o ID que aparece na ficha da pessoa, em Usuários."
              : "Copie o ID que aparece na ficha da pessoa, em Usuários."}
          </p>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Funções que a conta deve ter</legend>
          <p className="text-xs text-muted-foreground">
            A conta fica só com as funções marcadas; as outras saem.
          </p>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {PAPEIS.map((p) => (
              <Label
                key={p}
                className="flex items-center gap-2 font-normal any-pointer-coarse:min-h-11"
              >
                <Checkbox
                  checked={roles.includes(p)}
                  onCheckedChange={(marcada) =>
                    setRoles((atuais) =>
                      marcada === true ? [...atuais, p] : atuais.filter((x) => x !== p),
                    )
                  }
                />
                {ROLE_LABEL[p]}
              </Label>
            ))}
          </div>
        </fieldset>
        <Button
          onClick={() => fixRoles.mutate()}
          disabled={!idValido || roles.length === 0 || fixRoles.isPending}
        >
          {fixRoles.isPending ? "Aplicando..." : "Aplicar funções"}
        </Button>
      </Card>
    </div>
  );
}

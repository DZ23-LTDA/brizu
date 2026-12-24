import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";

import { useServerFn } from "@tanstack/react-start";

import { supabase } from "@/integrations/supabase/client";
import { inviteShopMember } from "@/lib/loja/shop-access.functions";
import { useActiveShop } from "@/hooks/use-active-shop";
import { useDadosDaLoja } from "@/hooks/use-dados-da-loja";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/admin/acessos")({
  component: AcessosPage,
});

type Member = {
  id: string;
  user_id: string;
  role: string;
  created_at: string;
  profile?: { full_name: string | null } | null;
};

const SEM_MEMBROS: Member[] = [];

const ROLES = [
  { value: "owner", label: "Proprietário" },
  { value: "admin", label: "Administrador" },
  { value: "manager", label: "Gerente" },
  { value: "reception", label: "Recepção" },
  { value: "professional", label: "Profissional" },
] as const;

function AcessosPage() {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  // membros presos à loja que os carregou: na troca de loja os da anterior
  // somem na hora e uma resposta atrasada não volta
  const {
    dados: members,
    iniciar,
    emVigor,
  } = useDadosDaLoja<Member[]>(shop?.id ?? null, SEM_MEMBROS);
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<string>("professional");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!shop) {
      setLoading(false);
      return;
    }
    // um load() antigo (de antes da troca) não toca em nada
    if (!emVigor(shop.id)) return;
    const carga = iniciar(shop.id);
    setLoading(true);
    // shop_members.user_id e profiles.id apontam ambos para auth.users, mas NÃO
    // há FK direto entre as duas tabelas — o embed PostgREST dava PGRST200 (400).
    // Busca os membros e resolve os nomes em profiles num segundo passo.
    const { data: mem, error } = await supabase
      .from("shop_members")
      .select("id, user_id, role, created_at")
      .eq("shop_id", shop.id)
      .order("created_at", { ascending: true });
    if (!carga.vale()) return;
    if (error) {
      toast.error(mensagemDeErroParaTela(error));
      carga.gravar([]);
      setLoading(false);
      return;
    }
    const rows = (mem ?? []) as Array<Omit<Member, "profile">>;
    const ids = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
    const profById = new Map<string, { full_name: string | null }>();
    if (ids.length) {
      const { data: profs } = await supabase.from("profiles").select("id, full_name").in("id", ids);
      for (const p of (profs ?? []) as Array<{ id: string; full_name: string | null }>) {
        profById.set(p.id, { full_name: p.full_name });
      }
    }
    if (!carga.vale()) return;
    carga.gravar(rows.map((r) => ({ ...r, profile: profById.get(r.user_id) ?? null })) as Member[]);
    setLoading(false);
  }, [shop, iniciar, emVigor]);
  useEffect(() => {
    load();
  }, [load]);

  const runInvite = useServerFn(inviteShopMember);

  async function invite() {
    if (!shop || !email) return;
    if (role === "owner") {
      toast.error("Não é possível conceder o papel de Proprietário por aqui.");
      return;
    }
    setBusy(true);
    try {
      const r = await runInvite({
        data: {
          shopId: shop.id,
          email: email.trim(),
          role: role as "admin" | "manager" | "reception" | "professional",
        },
      });
      if (r.status === "already_member") {
        toast.info("Esta pessoa já tem acesso à empresa. O papel dela não foi alterado.");
      } else {
        toast.success(
          r.status === "invited"
            ? "Convite enviado por e-mail. A pessoa define a senha e já entra com o acesso."
            : "Acesso concedido. A pessoa já pode entrar com a conta dela.",
        );
      }
      setEmail("");
      await load();
    } catch (e) {
      toast.error(
        (e as Error).message?.includes("forbidden")
          ? "Apenas o dono da loja pode conceder acesso."
          : mensagemDeErroParaTela(e, "Não foi possível conceder o acesso."),
      );
    } finally {
      setBusy(false);
    }
  }

  async function removeMember(id: string) {
    if (!shop || !confirm("Remover este acesso?")) return;
    // só na loja em que a pessoa está agora (o id pode ser de uma lista antiga)
    const { error } = await supabase
      .from("shop_members")
      .delete()
      .eq("id", id)
      .eq("shop_id", shop.id);
    if (error) toast.error(mensagemDeErroParaTela(error));
    else {
      toast.success("Acesso removido.");
      await load();
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Acessos</h1>
        <p className="text-sm text-muted-foreground">
          Gerencie quem pode entrar no painel da sua empresa.
        </p>
      </div>

      <Card className="p-5">
        <div className="grid gap-3 md:grid-cols-[1fr_180px_auto] md:items-end">
          <div className="grid gap-1.5">
            <Label htmlFor="acesso-email">E-mail da pessoa</Label>
            <Input
              id="acesso-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@exemplo.com"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="acesso-funcao">Função</Label>
            <Select value={role} onValueChange={setRole}>
              <SelectTrigger id="acesso-funcao">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ROLES.filter((r) => r.value !== "owner").map((r) => (
                  <SelectItem key={r.value} value={r.value}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button onClick={invite} disabled={busy || !email}>
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin mr-2" />
            ) : (
              <UserPlus className="h-4 w-4 mr-2" />
            )}
            Adicionar
          </Button>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Informe o e-mail. Se a pessoa ainda não tiver conta, ela recebe um convite por e-mail para
          definir a senha; se já tiver, o acesso é concedido na hora.
        </p>
      </Card>

      <Card>
        <div className="border-b border-border p-4 font-semibold">Membros</div>
        {loading || lendoLoja ? (
          <div className="p-8 text-center text-sm text-muted-foreground">Carregando...</div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center text-sm text-muted-foreground">
            Nenhum membro adicional ainda.
          </div>
        ) : (
          <ul className="divide-y divide-border">
            {members.map((m) => (
              <li key={m.id} className="flex items-center gap-3 p-4">
                <div className="grid h-9 w-9 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                  {(m.profile?.full_name ?? "?").slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {m.profile?.full_name ?? "(sem nome)"}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Adicionado em {new Date(m.created_at).toLocaleDateString("pt-BR")}
                  </div>
                </div>
                <Badge variant="secondary" className="capitalize">
                  {m.role}
                </Badge>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Remover acesso"
                  onClick={() => removeMember(m.id)}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

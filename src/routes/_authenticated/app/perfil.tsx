import { CartaoBaixarMeusDados } from "@/components/conta/cartao-baixar-meus-dados";
import { CartaoExcluirConta } from "@/components/conta/cartao-excluir-conta";
import { CartaoPasskeys } from "@/components/conta/cartao-passkeys";
import { FotoDePerfil } from "@/components/perfil/foto-de-perfil";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/app/perfil")({
  component: ProfilePage,
});

type ClientRow = { id: string; name: string; phone: string };

function ProfilePage() {
  const { user } = useAuth();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [clientId, setClientId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    const { data } = await supabase
      .from("clients")
      .select("id, name, phone")
      .eq("auth_user_id", user.id)
      .limit(1)
      .maybeSingle();
    const c = data as ClientRow | null;
    if (c) {
      setClientId(c.id);
      setName(c.name);
      setPhone(c.phone);
    } else {
      setClientId(null);
    }
    setLoading(false);
  }, [user]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save() {
    if (!clientId) return;
    setSaving(true);
    /*
     * Só o nome. O telefone não se troca por aqui: trocar sem confirmar o número
     * novo mantinha a conta ligada e mandava as mensagens da loja para quem
     * tivesse aquele número (F23, risco R4). Vale até existir a troca com código.
     */
    const { error } = await supabase.from("clients").update({ name }).eq("id", clientId);
    setSaving(false);
    if (error) toast.error(error.message);
    else toast.success("Perfil atualizado");
  }

  if (loading)
    return (
      <div className="flex justify-center p-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );

  return (
    <div className="space-y-4 max-w-md">
      {/* primeiro título da tela: quem usa leitor de tela sabe onde está */}
      <h1 className="text-2xl font-bold">Perfil</h1>
      {user && (
        <Card className="p-5 space-y-3">
          <h2 className="font-semibold">Foto de perfil (opcional)</h2>
          <FotoDePerfil tipo="cliente" userId={user.id} nome={name || null} />
        </Card>
      )}

      {clientId ? (
        <Card className="p-6 space-y-4">
          <h2 className="font-semibold">Seus dados</h2>
          <div className="grid gap-1.5">
            <Label htmlFor="perfil-nome">Nome</Label>
            <Input id="perfil-nome" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="perfil-telefone">Telefone</Label>
            <Input
              id="perfil-telefone"
              value={phone}
              readOnly
              aria-describedby="perfil-telefone-ajuda"
              className="bg-muted text-muted-foreground"
            />
            <p id="perfil-telefone-ajuda" className="text-xs text-muted-foreground">
              Para trocar o telefone, fale com a loja.
            </p>
          </div>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
            Salvar
          </Button>
        </Card>
      ) : (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          Nenhum cadastro de cliente vinculado à sua conta ainda.
        </Card>
      )}

      {/*
       * Sem "vincular meus agendamentos" até a F23: o botão chamava
       * link_my_client_records, que só o servidor executa (botão morto), e a
       * ligação sem código de posse foi fechada no R4 (20261124002250). Volta
       * na F23, com código.
       */}
      <CartaoPasskeys />
      <CartaoBaixarMeusDados />
      <CartaoExcluirConta />
    </div>
  );
}

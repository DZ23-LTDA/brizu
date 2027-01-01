import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { ListaOcultaAoSuporte } from "@/components/admin/lista-oculta-ao-suporte";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type Group = { id: string; name: string; color: string | null };

export function ClientGroupsDialog({
  open,
  onOpenChange,
  shopId,
  clientId,
  clientName,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  shopId: string;
  clientId: string;
  clientName: string;
}) {
  const doRamo = useTextoDoRamo();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [original, setOriginal] = useState<Set<string>>(new Set());
  // relê os vínculos reais depois de uma falha ao salvar (a tentativa seguinte
  // não parte de um "original" velho)
  const [releitura, setReleitura] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      const [{ data: gs, error: ge }, { data: ms, error: me }] = await Promise.all([
        supabase
          .from("client_groups")
          .select("id,name,color")
          .eq("shop_id", shopId)
          .eq("active", true)
          .order("name"),
        // vínculos do cliente NESTA loja (nunca misturar com os de outra loja)
        supabase
          .from("client_group_members")
          .select("group_id")
          .eq("client_id", clientId)
          .eq("shop_id", shopId),
      ]);
      if (cancelled) return;
      if (ge) toast.error(mensagemDeErroParaTela(ge));
      if (me) toast.error(mensagemDeErroParaTela(me));
      setGroups((gs ?? []) as Group[]);
      const cur = new Set<string>((ms ?? []).map((m) => m.group_id));
      setSelected(cur);
      setOriginal(new Set(cur));
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, shopId, clientId, releitura]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSave() {
    setSaving(true);
    const toAdd = [...selected].filter((g) => !original.has(g));
    const toRemove = [...original].filter((g) => !selected.has(g));

    try {
      if (toAdd.length > 0 || toRemove.length > 0) {
        // incluir e remover numa chamada só (uma transação no banco): ou tudo
        // muda, ou nada muda; o banco confere que cliente e grupos são da loja
        const { error } = await supabase.rpc("brizu_atualizar_grupos_do_cliente", {
          p_shop_id: shopId,
          p_client_id: clientId,
          p_incluir: toAdd,
          p_remover: toRemove,
        });
        if (error) throw error;
      }
      toast.success("Grupos atualizados");
      onOpenChange(false);
    } catch (err) {
      toast.error(mensagemDeErroParaTela(err, "Erro ao salvar"));
      setReleitura((n) => n + 1);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Grupos de {clientName}</DialogTitle>
          <DialogDescription>
            {doRamo("Selecione os grupos aos quais este cliente pertence.")}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : emSuporte() ? (
          <ListaOcultaAoSuporte />
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            {doRamo("Nenhum grupo cadastrado. Crie grupos em Cadastros → Grupos de clientes.")}
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-2">
            {groups.map((g) => (
              <label
                key={g.id}
                className="flex items-center gap-3 rounded-md border border-border p-2.5 any-pointer-coarse:min-h-11 cursor-pointer hover:bg-muted bg-background transition-colors"
              >
                <Checkbox checked={selected.has(g.id)} onCheckedChange={() => toggle(g.id)} />
                {g.color && (
                  <span
                    className="h-3 w-3 rounded-full shrink-0"
                    style={{ backgroundColor: g.color }}
                  />
                )}
                <span className="text-sm">{g.name}</span>
              </label>
            ))}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancelar
          </Button>
          {!emSuporte() && (
            <Button onClick={handleSave} disabled={saving || loading}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
              Salvar
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

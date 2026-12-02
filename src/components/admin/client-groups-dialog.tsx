import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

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
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [original, setOriginal] = useState<Set<string>>(new Set());
  // relê os vínculos reais depois de uma falha no meio do salvamento (a tentativa
  // seguinte não parte de um "original" velho)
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
      if (ge) toast.error(ge.message);
      if (me) toast.error(me.message);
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
    // a ação inteira (incluir e remover) vai para a loja onde foi pedida
    const loja = shopId;
    // vínculos criados AGORA por este salvamento (os que já existiam, por outra
    // aba, ficam de fora): se a remoção falhar, são desfeitos e nada muda pela metade
    let incluidos: string[] = [];

    try {
      if (toAdd.length > 0) {
        const { data, error } = await supabase
          .from("client_group_members")
          .upsert(
            toAdd.map((group_id) => ({ shop_id: loja, client_id: clientId, group_id })),
            { onConflict: "group_id,client_id", ignoreDuplicates: true },
          )
          .select("id");
        if (error) throw error;
        incluidos = (data ?? []).map((r) => r.id);
      }
      if (toRemove.length > 0) {
        const { error } = await supabase
          .from("client_group_members")
          .delete()
          .eq("client_id", clientId)
          .eq("shop_id", loja)
          .in("group_id", toRemove);
        if (error) {
          if (incluidos.length > 0) {
            const { error: desfazer } = await supabase
              .from("client_group_members")
              .delete()
              .eq("shop_id", loja)
              .in("id", incluidos);
            if (desfazer) {
              throw new Error(
                "Os grupos foram salvos só em parte (a remoção falhou). Confira e salve de novo.",
              );
            }
          }
          throw error;
        }
      }
      toast.success("Grupos atualizados");
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Erro ao salvar");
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
            Selecione os grupos aos quais este cliente pertence.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">
            Nenhum grupo cadastrado. Crie grupos em Cadastros → Grupos de clientes.
          </p>
        ) : (
          <div className="max-h-72 overflow-y-auto space-y-2">
            {groups.map((g) => (
              <label
                key={g.id}
                className="flex items-center gap-3 rounded-md border border-border p-2.5 cursor-pointer hover:bg-muted bg-background transition-colors"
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
          <Button onClick={handleSave} disabled={saving || loading}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

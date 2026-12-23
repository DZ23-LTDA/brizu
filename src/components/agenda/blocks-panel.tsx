import { hojeNaLoja, instanteNaLoja } from "@/lib/shop-clock";
import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Plus, Trash2, Lock } from "lucide-react";
import { toast } from "sonner";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createScheduleBlock, deleteScheduleBlock } from "@/lib/agenda-v2.functions";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

type Block = {
  id: string;
  professional_id: string | null;
  starts_at: string;
  ends_at: string;
  title: string;
  reason: string | null;
  professional: { name: string } | null;
};

export function BlocksPanel({
  shopId,
  blocks,
  professionals,
  onChange,
}: {
  shopId: string;
  blocks: Block[];
  professionals: Array<{ id: string; name: string }>;
  onChange: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [paraRemover, setParaRemover] = useState<Block | null>(null);
  const [form, setForm] = useState({
    title: "Bloqueado",
    reason: "",
    professionalId: "all",
    date: hojeNaLoja(),
    startTime: "12:00",
    endTime: "13:00",
  });

  const createFn = useServerFn(createScheduleBlock);
  const deleteFn = useServerFn(deleteScheduleBlock);

  async function handleCreate() {
    setSaving(true);
    try {
      // hora escolhida é a do relógio da loja (o navegador pode estar em outro fuso)
      const startsAt = instanteNaLoja(form.date, form.startTime);
      const endsAt = instanteNaLoja(form.date, form.endTime);
      if (endsAt <= startsAt) throw new Error("Hora final deve ser maior que inicial");
      await createFn({
        data: {
          shopId,
          professionalId: form.professionalId === "all" ? undefined : form.professionalId,
          startsAt: startsAt.toISOString(),
          endsAt: endsAt.toISOString(),
          title: form.title,
          reason: form.reason || undefined,
        },
      });
      toast.success("Bloqueio criado");
      setOpen(false);
      onChange();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      setSaving(false);
    }
  }

  // a confirmação mostra o erro dentro do diálogo: aqui a falha só precisa subir
  async function removerBloqueio(b: Block) {
    await deleteFn({ data: { id: b.id } });
    toast.success("Removido");
    onChange();
  }

  return (
    <Card className="p-4">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Lock className="h-4 w-4" />
          <h3 className="font-semibold">Bloqueios de agenda</h3>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm">
              <Plus className="h-4 w-4 mr-1" /> Novo
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Bloquear horário</DialogTitle>
            </DialogHeader>
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label>Título</Label>
                <Input
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Profissional</Label>
                <Select
                  value={form.professionalId}
                  onValueChange={(v) => setForm({ ...form, professionalId: v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Toda a loja</SelectItem>
                    {professionals.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="grid gap-1.5">
                  <Label>Data</Label>
                  <Input
                    type="date"
                    value={form.date}
                    onChange={(e) => setForm({ ...form, date: e.target.value })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Início</Label>
                  <Input
                    type="time"
                    value={form.startTime}
                    onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>Fim</Label>
                  <Input
                    type="time"
                    value={form.endTime}
                    onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  />
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label>Motivo (opcional)</Label>
                <Textarea
                  rows={2}
                  value={form.reason}
                  onChange={(e) => setForm({ ...form, reason: e.target.value })}
                />
              </div>
            </div>
            <DialogFooter>
              <Button onClick={handleCreate} disabled={saving}>
                {saving && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                Salvar
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      {blocks.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum bloqueio cadastrado.</p>
      ) : (
        <div className="space-y-2">
          {blocks.map((b) => (
            <div
              key={b.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border p-2"
            >
              <div>
                <div className="font-medium text-sm">{b.title}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(b.starts_at).toLocaleString("pt-BR")} até{" "}
                  {new Date(b.ends_at).toLocaleTimeString("pt-BR", {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}
                  , {b.professional?.name ?? "Toda a loja"}
                </div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0"
                aria-label={`Excluir o bloqueio ${b.title}`}
                onClick={() => setParaRemover(b)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <ConfirmarAcao
        aberto={paraRemover !== null}
        onFechar={() => setParaRemover(null)}
        titulo="Remover bloqueio?"
        descricao={
          paraRemover && (
            <>
              O bloqueio “{paraRemover.title}” de{" "}
              {new Date(paraRemover.starts_at).toLocaleString("pt-BR")} (
              {paraRemover.professional?.name ?? "toda a loja"}) deixa de existir e o horário volta
              a ficar livre para agendar.
            </>
          )
        }
        rotuloConfirmar="Remover bloqueio"
        onConfirmar={() => (paraRemover ? removerBloqueio(paraRemover) : undefined)}
      />
    </Card>
  );
}

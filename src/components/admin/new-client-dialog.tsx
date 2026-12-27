import { useId, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { formatPhone, normalizePhone } from "@/lib/comum/format";
import { findOrCreateClientByPhone } from "@/lib/clientes/clients-quick-create";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export function NewClientDialog({
  shopId,
  onCreated,
  trigger,
}: {
  shopId: string;
  onCreated?: (client: { id: string; name: string; phone: string; reused: boolean }) => void;
  trigger?: React.ReactNode;
}) {
  const doRamo = useTextoDoRamo();
  const [open, setOpen] = useState(false);
  const idCampo = useId();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const res = await findOrCreateClientByPhone({ shopId, name, phone });
      if (res.reused) toast.info(doRamo("Cliente já existia e foi reutilizado."));
      else toast.success(doRamo("Cliente cadastrado."));
      onCreated?.(res);
      setOpen(false);
      setName("");
      setPhone("");
    } catch (e) {
      toast.error(doRamo(mensagemDeErroParaTela(e)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? <Button>{doRamo("+ Novo cliente")}</Button>}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{doRamo("Cadastrar cliente")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-nome`}>Nome</Label>
            <Input
              id={`${idCampo}-nome`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-telefone`}>Telefone</Label>
            <Input
              id={`${idCampo}-telefone`}
              value={phone}
              onChange={(e) => setPhone(formatPhone(e.target.value))}
              placeholder="(11) 91234-5678"
              inputMode="tel"
              className="bg-background"
            />
            <p className="text-xs text-muted-foreground">
              {normalizePhone(phone).length >= 10 ? "Telefone OK" : "Inclua DDD + número"}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancelar
          </Button>
          <Button onClick={save} disabled={saving}>
            Salvar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

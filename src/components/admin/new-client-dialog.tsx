import { useId, useRef, useState, type FormEvent } from "react";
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
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { cn } from "@/lib/utils";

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
  // o erro só aparece depois de preencher e sair do campo, ou de tentar salvar: passar
  // pelo campo vazio (ou fechar a janela) não acusa nada
  const [tocado, setTocado] = useState({ nome: false, telefone: false });
  const campoNome = useRef<HTMLInputElement>(null);
  const campoTelefone = useRef<HTMLInputElement>(null);

  const nomeOk = name.trim() !== "";
  // a mesma regra que a gravação usa
  const telefoneOk = telefoneNacional(phone) !== null;
  const erroNome = tocado.nome && !nomeOk ? doRamo("Informe o nome do cliente.") : "";
  // com os 11 dígitos digitados não há o que esperar
  const erroTelefone =
    !telefoneOk && (tocado.telefone || normalizePhone(phone).length >= 11)
      ? MENSAGEM_TELEFONE_INVALIDO
      : "";

  function digitarTelefone(valor: string) {
    // colado com o 55 do Brasil: sem tirar o 55, o corte em 11 dígitos gravaria outro número
    const digitos = normalizePhone(valor);
    const comDdi =
      digitos.startsWith("55") && (valor.trim().startsWith("+") || digitos.length === 13);
    setPhone(formatPhone(comDdi ? (telefoneNacional(digitos) ?? digitos.slice(2)) : valor));
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!nomeOk || !telefoneOk) {
      setTocado({ nome: true, telefone: true });
      (nomeOk ? campoTelefone : campoNome).current?.focus();
      return;
    }
    setSaving(true);
    try {
      const res = await findOrCreateClientByPhone({ shopId, name, phone });
      if (res.reused) toast.info(doRamo("Cliente já existia e foi reutilizado."));
      else toast.success(doRamo("Cliente cadastrado."));
      onCreated?.(res);
      setOpen(false);
      setName("");
      setPhone("");
      setTocado({ nome: false, telefone: false });
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(aberto) => {
        setOpen(aberto);
        if (!aberto) setTocado({ nome: false, telefone: false });
      }}
    >
      <DialogTrigger asChild>
        {trigger ?? <Button>{doRamo("+ Novo cliente")}</Button>}
      </DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{doRamo("Cadastrar cliente")}</DialogTitle>
        </DialogHeader>
        <form onSubmit={save} noValidate className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-nome`}>Nome</Label>
            <Input
              ref={campoNome}
              id={`${idCampo}-nome`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => name && setTocado((t) => ({ ...t, nome: true }))}
              aria-invalid={erroNome ? true : undefined}
              aria-describedby={`${idCampo}-nome-erro`}
              autoComplete="off"
              autoFocus
            />
            <p id={`${idCampo}-nome-erro`} aria-live="polite" className="text-xs text-destructive">
              {erroNome}
            </p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${idCampo}-telefone`}>Telefone</Label>
            <Input
              ref={campoTelefone}
              id={`${idCampo}-telefone`}
              value={phone}
              onChange={(e) => digitarTelefone(e.target.value)}
              onBlur={() => phone && setTocado((t) => ({ ...t, telefone: true }))}
              aria-invalid={erroTelefone ? true : undefined}
              aria-describedby={`${idCampo}-telefone-dica`}
              placeholder="(11) 91234-5678"
              autoComplete="off"
              inputMode="tel"
              className="bg-background"
            />
            <p
              id={`${idCampo}-telefone-dica`}
              aria-live="polite"
              className={cn("text-xs", erroTelefone ? "text-destructive" : "text-muted-foreground")}
            >
              {erroTelefone || (telefoneOk ? "Telefone OK" : "Inclua DDD + número")}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Salvando…" : "Salvar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

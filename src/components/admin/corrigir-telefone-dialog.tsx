import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  corrigirTelefoneDaFicha,
  ehConflitoDeGravacao,
  mensagemDaConciliacao,
} from "@/lib/clientes/conciliacao-de-telefones";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { formatPhone } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";

/** A gestão corrige o telefone de uma ficha. A ficha com conta do cliente recusa. */
export function CorrigirTelefoneDialog({
  shopId,
  cliente,
  onOpenChange,
}: {
  shopId: string;
  cliente: { id: string; name: string; phone: string } | null;
  onOpenChange: (aberto: boolean) => void;
}) {
  const doRamo = useTextoDoRamo();
  const qc = useQueryClient();
  const idCampo = useId();
  const [telefone, setTelefone] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  function fechar(aberto: boolean) {
    if (salvando) return;
    if (!aberto) {
      setTelefone("");
      setErro(null);
    }
    onOpenChange(aberto);
  }

  async function salvar() {
    if (!cliente) return;
    if (!telefoneNacional(telefone)) {
      setErro(MENSAGEM_TELEFONE_INVALIDO);
      return;
    }
    setSalvando(true);
    setErro(null);
    try {
      await corrigirTelefoneDaFicha(cliente.id, telefone);
      toast.success("Telefone corrigido.");
      // prefixo da chave da lista de Clientes
      void qc.invalidateQueries({ queryKey: ["clientes", shopId] });
      void qc.invalidateQueries({ queryKey: ["conciliacao-de-telefones", shopId] });
      setTelefone("");
      onOpenChange(false);
    } catch (e) {
      // duas pessoas no mesmo grupo: o grupo pode ter mudado de forma, então a lista recarrega
      if (ehConflitoDeGravacao(e)) {
        void qc.invalidateQueries({ queryKey: ["conciliacao-de-telefones", shopId] });
        void qc.invalidateQueries({ queryKey: ["clientes", shopId] });
      }
      setErro(
        doRamo(
          mensagemDaConciliacao(e) ??
            mensagemDeErroParaTela(e, "Não foi possível corrigir o telefone. Tente de novo."),
        ),
      );
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Dialog open={!!cliente} onOpenChange={fechar}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Corrigir telefone</DialogTitle>
          <DialogDescription>
            {cliente?.name}
            {cliente?.phone ? `: hoje está ${formatPhone(cliente.phone)}` : ""}. Use o número com
            DDD; só telefones do Brasil.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void salvar();
          }}
          className="grid gap-3"
        >
          <div className="grid gap-1.5">
            <Label htmlFor={idCampo}>Telefone certo</Label>
            <Input
              id={idCampo}
              value={telefone}
              inputMode="tel"
              autoComplete="off"
              placeholder="(11) 99999-0000"
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? `${idCampo}-erro` : undefined}
              // o texto fica como digitado: formatar cortaria o excesso e faria de um
              // número de fora do Brasil ("+7 999…") um número brasileiro válido
              onChange={(e) => {
                setTelefone(e.target.value);
                setErro(null);
              }}
            />
            {erro && (
              <p id={`${idCampo}-erro`} role="alert" className="text-xs text-destructive">
                {erro}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => fechar(false)}
              disabled={salvando}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={salvando || !telefone.trim()}>
              {salvando ? "Salvando…" : "Salvar telefone"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

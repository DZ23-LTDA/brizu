import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** O número abre uma conta com e-mail, e este aparelho é novo para ela (20261124003447): falta o código do e-mail. */
export function CodigoDoEmail({
  email,
  ocupado,
  onConfirmar,
  onNaoEMeu,
  onVoltar,
}: {
  /** mascarado pelo servidor */
  email: string;
  ocupado: boolean;
  onConfirmar: (codigo: string) => void;
  onNaoEMeu: () => Promise<void>;
  onVoltar: () => void;
}) {
  const [codigo, setCodigo] = useState("");
  const [negando, setNegando] = useState(false);
  return (
    <form
      className="mt-8 grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (codigo.length === 6 && !ocupado) onConfirmar(codigo);
      }}
    >
      <p role="status" className="text-sm">
        Este número é de uma conta com e-mail, e este aparelho é novo para ela. Enviamos um código
        para <strong className="break-all">{email}</strong>.
      </p>
      <div className="grid gap-2">
        <Label htmlFor="codigo-do-email">Código do e-mail</Label>
        <Input
          id="codigo-do-email"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          value={codigo}
          onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
          className="h-11 text-center text-xl tracking-[0.5em] bg-muted/40"
        />
      </div>
      <Button
        type="submit"
        disabled={ocupado || codigo.length !== 6}
        className="h-11 bg-gold text-gold-foreground font-bold"
      >
        {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        Entrar
      </Button>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        disabled={ocupado}
        onClick={() => setNegando(true)}
      >
        Este e-mail não é meu
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="min-h-11"
        disabled={ocupado}
        onClick={onVoltar}
      >
        Voltar
      </Button>
      <ConfirmarAcao
        aberto={negando}
        onFechar={() => setNegando(false)}
        titulo="Começar uma conta vazia?"
        descricao="O número sai da conta antiga e passa para uma conta nova, sem horários, pontos nem histórico. A pessoa da conta antiga recebe um aviso por e-mail. Se a conta antiga é sua, volte e use o código do e-mail."
        rotuloConfirmar="Começar conta vazia"
        rotuloCancelar="Voltar"
        onConfirmar={onNaoEMeu}
      />
    </form>
  );
}

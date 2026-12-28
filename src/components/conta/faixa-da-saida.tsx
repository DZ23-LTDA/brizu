import { useEffect, useId, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";

import { CAIXA } from "@/components/conta/faixa-do-numero";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { quandoLibera } from "@/lib/conta/pedido-do-numero";
import {
  cancelarSaidaDoFator,
  minhaSaidaDoFator,
  pedirCodigoDaSaida,
  type SaidaDoFator,
} from "@/lib/conta/segundo-fator.functions";
import { logger } from "@/lib/infra/logger";

const TENTE = "Não foi possível agora. Tente de novo.";

/** Pediram para entrar nesta conta sem o aplicativo autenticador (20261124003538): quem já está dentro cancela. */
export function FaixaDaSaida({ userId }: { userId: string }) {
  const ver = useServerFn(minhaSaidaDoFator);
  const pedir = useServerFn(pedirCodigoDaSaida);
  const cancelar = useServerFn(cancelarSaidaDoFator);
  const campoId = useId();
  const [pedido, setPedido] = useState<SaidaDoFator["pedido"]>(null);
  const [digitando, setDigitando] = useState(false);
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let ativo = true;
    setPedido(null);
    ver().then(
      (s) => ativo && setPedido(s.pedido),
      (e: unknown) => logger.warn("[conta] pedido de saída não consultado", e),
    );
    return () => {
      ativo = false;
    };
  }, [userId, ver]);

  if (!pedido) return null;

  async function fazer(acao: () => Promise<string | void>) {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      const recusa = await acao();
      if (recusa) setErro(recusa);
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, TENTE));
    } finally {
      setOcupado(false);
    }
  }

  const mandarCodigo = async () => {
    const r = await pedir();
    if (!r.ok) return r.mensagem;
    setDigitando(true);
  };

  const enviar = (e: FormEvent) => {
    e.preventDefault();
    void fazer(async () => {
      const r = await cancelar({ data: digitando ? { codigo } : {} });
      if (r.ok) {
        setPedido(null);
        toast.success("Pedido cancelado. Agora troque a senha da conta e a do seu e-mail.");
        return;
      }
      if (r.falta_codigo) return mandarCodigo();
      return r.mensagem;
    });
  };

  return (
    <form role="alert" className={CAIXA} onSubmit={enviar} noValidate>
      <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
      <div className="min-w-0 flex-1 basis-60 space-y-2">
        <p>
          Pediram para entrar nesta conta sem o aplicativo autenticador. O pedido libera em{" "}
          {quandoLibera(pedido.libera_em)}. Enquanto o pedido estiver aberto, a conta não troca de
          e-mail, senha nem telefone. Se não foi você, cancele.
        </p>
        {digitando && (
          <div className="grid max-w-xs gap-1.5">
            <Label htmlFor={campoId}>Código que mandamos ao e-mail da conta</Label>
            <Input
              id={campoId}
              value={codigo}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={10}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
            />
          </div>
        )}
        {erro && <p className="text-destructive">{erro}</p>}
      </div>
      <Button
        type="submit"
        variant="outline"
        className="min-h-11"
        disabled={ocupado || (digitando && codigo.length < 6)}
      >
        {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        Cancelar o pedido
      </Button>
    </form>
  );
}

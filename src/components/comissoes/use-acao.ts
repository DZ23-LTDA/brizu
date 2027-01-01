import { useState } from "react";
import { toast } from "sonner";

import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

const textoDoErro = (e: unknown) =>
  e instanceof ErroComMensagemPronta
    ? e.message
    : mensagemDeErroParaTela(e, "Não foi possível registrar. Tente de novo.");

/** Roda a ação uma vez por clique e guarda o erro para o diálogo. */
export function useAcao(aoTerminar: () => void) {
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  async function rodar(acao: () => Promise<string>) {
    setOcupado(true);
    setErro(null);
    try {
      toast.success(await acao());
      aoTerminar();
    } catch (e) {
      setErro(textoDoErro(e));
    } finally {
      setOcupado(false);
    }
  }
  return { ocupado, erro, setErro, rodar };
}

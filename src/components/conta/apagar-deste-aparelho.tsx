import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

/** No lugar de excluir a conta, que também é de quem usava o número: sai o que foi feito aqui, e o aparelho também. */
export function ApagarDesteAparelho() {
  const [aberto, setAberto] = useState(false);

  async function apagar() {
    const { data, error } = await supabase.rpc("brizu_apagar_deste_aparelho");
    if (error) throw error;
    if (data === "tem_horario") {
      throw new ErroComMensagemPronta(
        "Você tem horário marcado por este aparelho. Cancele na sua agenda e volte aqui.",
      );
    }
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    toast.success(
      data === "saiu"
        ? "Você saiu da conta. As conversas e avaliações ficaram, porque outro aparelho também usa esta conta."
        : "Apagado. Você saiu da conta neste aparelho.",
    );
    window.location.assign("/");
  }

  return (
    <>
      <Button
        variant="outline"
        className="min-h-11 text-destructive"
        onClick={() => setAberto(true)}
      >
        Apagar o que fiz neste aparelho
      </Button>
      <ConfirmarAcao
        aberto={aberto}
        onFechar={() => setAberto(false)}
        titulo="Apagar o que você fez neste aparelho?"
        descricao="As conversas com a Sofia e as avaliações feitas aqui são apagadas, e você sai da conta. Se outro aparelho também usa esta conta, você só sai: elas podem ser de outra pessoa. Isso não pode ser desfeito. O que já existia antes de você entrar não muda."
        rotuloConfirmar="Apagar e sair"
        onConfirmar={apagar}
      />
    </>
  );
}

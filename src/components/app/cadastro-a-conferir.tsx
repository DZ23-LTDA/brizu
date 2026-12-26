import { useEffect, useState } from "react";

import { Card } from "@/components/ui/card";
import { fichasDeClienteDoUsuario } from "@/lib/cliente/ids-de-cliente-do-usuario";

/**
 * Onde a conta foi ligada só pelo telefone e o estabelecimento ainda não confirmou quem é (3336):
 * diz que há registros que não aparecem e o que fazer. Não diz quais, quantos nem em que estabelecimento:
 * o número pode ter sido de outra pessoa.
 */
export function CadastroAConferir({ userId }: { userId: string | undefined }) {
  const [aConferir, setAConferir] = useState(false);
  useEffect(() => {
    if (!userId) return;
    let vivo = true;
    // sem a leitura não há aviso: cada tela já avisa quando a própria lista falha
    void fichasDeClienteDoUsuario(userId).then(({ fichas }) => {
      if (vivo) setAConferir(fichas.some((f) => !f.aberta));
    });
    return () => {
      vivo = false;
    };
  }, [userId]);
  if (!aConferir) return null;
  return (
    <Card className="mb-4 space-y-1 p-4 text-sm" role="note">
      <p className="font-semibold">Há registros anteriores que ainda não aparecem</p>
      <p className="text-muted-foreground">
        Seu número já tinha cadastro. Para ver o que é anterior, peça no estabelecimento que você
        frequenta para confirmarem que o cadastro é seu, pessoalmente ou com documento.
      </p>
    </Card>
  );
}

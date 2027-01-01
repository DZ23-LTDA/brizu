/**
 * Logo depois de criar a conta: oferece a chave de acesso, uma vez. "Agora não" fica guardado neste aparelho, e o cartão do
 * perfil continua lá. Só para conta nova, com e-mail verdadeiro, navegador que aceita e nenhuma chave cadastrada.
 */
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { KeyRound } from "lucide-react";

import { CadastrarChave } from "@/components/conta/cadastrar-chave";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { usePasskeySupport } from "@/hooks/use-passkey";
import { temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { listMyPasskeys } from "@/lib/conta/passkeys.functions";

const DIAS_DE_CONTA_NOVA = 7;
const chaveDaEscolha = (userId: string) => `brizu:convite-chave:${userId}`;

function jaRespondeu(userId: string): boolean {
  try {
    return window.localStorage.getItem(chaveDaEscolha(userId)) !== null;
  } catch {
    // sem onde guardar o "Agora não", o convite voltaria em toda visita
    return true;
  }
}

export function ConviteChaveDeAcesso() {
  const { user } = useAuth();
  const { supported } = usePasskeySupport();
  const listar = useServerFn(listMyPasskeys);
  const [mostrar, setMostrar] = useState(false);
  const [cadastrando, setCadastrando] = useState(false);

  useEffect(() => {
    if (!user || !supported || !temEmailVerdadeiro(user) || jaRespondeu(user.id)) return;
    if (Date.now() - Date.parse(user.created_at) > DIAS_DE_CONTA_NOVA * 86_400_000) return;
    let vivo = true;
    listar()
      .then((chaves) => {
        if (vivo) setMostrar(chaves.length === 0);
      })
      // é um convite: sem resposta, não aparece
      .catch(() => undefined);
    return () => {
      vivo = false;
    };
  }, [user, supported, listar]);

  function guardar() {
    setMostrar(false);
    try {
      if (user) window.localStorage.setItem(chaveDaEscolha(user.id), "1");
    } catch {
      // armazenamento cheio ou bloqueado: o convite some desta visita
    }
  }

  if (!mostrar || !user) return null;
  return (
    <Card className="space-y-4 p-5" role="region" aria-labelledby="convite-chave">
      <div className="flex items-start gap-3">
        <KeyRound className="mt-0.5 h-5 w-5 shrink-0 text-gold-ink" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="convite-chave" className="font-semibold">
            Entre sem senha da próxima vez
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Com uma chave de acesso, você entra com a digital, o rosto ou o PIN do aparelho. Crie
            uma no celular e outra no computador: se perder um, entra pelo outro.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" onClick={() => setCadastrando(true)}>
          Criar chave de acesso
        </Button>
        <Button variant="ghost" className="min-h-11" onClick={guardar}>
          Agora não
        </Button>
      </div>
      <CadastrarChave
        aberto={cadastrando}
        onAberto={setCadastrando}
        email={user.email ?? null}
        onCadastrada={guardar}
      />
    </Card>
  );
}

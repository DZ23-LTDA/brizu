import { Link, useRouterState } from "@tanstack/react-router";
import { HelpCircle } from "lucide-react";

import { useUserContexts } from "@/hooks/use-contexts";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { ajudaDaTela } from "@/lib/loja/ajuda-das-telas";
import { podeAbrirRotaAdmin } from "@/lib/plataforma/rbac-matrix";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";

/** "Como usar esta tela" (item 1.281): recolhido, então não precisa lembrar quem dispensou. */
export function AjudaDaTela({ shopId }: { shopId?: string }) {
  const caminho = useRouterState({ select: (s) => s.location.pathname });
  const { contexts } = useUserContexts();
  const doRamo = useTextoDoRamo();
  const texto = ajudaDaTela(caminho);
  const papel = contexts.find((c) => c.kind === "admin" && c.shopId === shopId)?.role;
  if (!texto) return null;
  // a área do profissional já é travada pelo layout, que só então desenha isto
  const doProfissional = /^\/professional(\/|$)/.test(caminho);
  // no painel, a ajuda só aparece a quem abre a tela: a mesma trava das rotas
  if (!doProfissional && (!papel || !podeAbrirRotaAdmin([papel as AppRoleStr], caminho)))
    return null;
  return (
    // a chave fecha a ajuda ao trocar de tela
    <details key={caminho} className="mb-4 rounded-lg border bg-card text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 font-medium">
        <HelpCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        Como usar esta tela
      </summary>
      <div className="space-y-1 px-3 pb-3 text-muted-foreground">
        {texto.map((frase) => (
          <p key={frase}>{doRamo(frase)}</p>
        ))}
        <Link to="/ajuda" className="inline-flex min-h-11 items-center py-2 text-primary underline">
          Falar com o suporte e ver outras ajudas
        </Link>
      </div>
    </details>
  );
}

/**
 * Ligar o Google ou a Apple a uma conta com segundo fator. Fora daqui o banco recusa (20261124003572): entrar com um deles pela tela
 * de login ligaria a conta sem o código. Só serve o login com o mesmo e-mail da conta.
 */
import { useState } from "react";
import { useLocation } from "@tanstack/react-router";

import { ConfirmarSegundoFator } from "@/components/auth/confirmar-segundo-fator";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { buildAuthCallbackUrl } from "@/lib/infra/public-url";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { avisoDaLiberacao, liberarCredencial } from "@/lib/conta/liberar-credencial";
import { saindoParaLoginExterno, type LoginExterno } from "@/lib/conta/volta-do-login-externo";

const NOMES: Record<LoginExterno, string> = { google: "Google", apple: "Apple" };
const TENTE = "Não foi possível agora. Tente de novo.";

export function LigarLoginExterno() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [confirmando, setConfirmando] = useState<LoginExterno | null>(null);

  const faltam = (Object.keys(NOMES) as LoginExterno[]).filter(
    (p) => !user?.identities?.some((i) => i.provider === p),
  );
  if (!user?.identities || faltam.length === 0) return null;

  async function ligar(provedor: LoginExterno) {
    if (ocupado || !user) return;
    setOcupado(true);
    setErro(null);
    try {
      const { situacao } = await liberarCredencial("identidade", provedor);
      if (situacao === "confirmar") return setConfirmando(provedor);
      if (situacao !== "pode") return setErro(avisoDaLiberacao(situacao));
      saindoParaLoginExterno(provedor, user.id);
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: provedor,
        options: { redirectTo: buildAuthCallbackUrl(pathname) },
      });
      if (error) throw error;
      if (!data.url) setErro(TENTE);
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, TENTE));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Entrar também com Google ou Apple</h3>
      <p className="text-sm text-muted-foreground">
        Só serve o login com o mesmo e-mail desta conta, {user.email}. Se a Apple ocultar o seu
        e-mail, continue entrando com o e-mail da conta. Ainda não dá para trocar o e-mail da conta
        nem desligar o Google ou a Apple por aqui.
      </p>
      <div className="flex flex-wrap gap-2">
        {faltam.map((p) => (
          <Button
            key={p}
            variant="outline"
            className="min-h-11"
            disabled={ocupado}
            onClick={() => void ligar(p)}
          >
            Ligar {NOMES[p]}
          </Button>
        ))}
      </div>
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <ConfirmarSegundoFator
        aberto={confirmando !== null}
        onDesistir={() => setConfirmando(null)}
        onPronto={() => {
          setConfirmando(null);
          if (confirmando) void ligar(confirmando);
        }}
      />
    </div>
  );
}

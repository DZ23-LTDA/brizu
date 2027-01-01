import { useState, type FormEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/auth/password-input";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { confirmarEmailDaConta, pedirEmailDaConta } from "@/lib/conta/email-da-conta.functions";
import { temEmailVerdadeiro } from "@/lib/conta/email-verdadeiro";
import { segredoSePuder } from "@/lib/conta/reconhecer-aparelho";
import { SENHA_NOVA_MINIMA } from "@/lib/conta/senha-nova";
import { MENSAGEM_SENHA_VAZADA, senhaVazada } from "@/lib/conta/senha-vazada";

/**
 * Só para quem entra pelo código do WhatsApp: sem e-mail, a conta some junto com o número. Quem já tem e-mail
 * verdadeiro não vê este cartão. Com o link do e-mail (/auth/email-da-conta), a caixa já está provada: só falta a senha.
 */
export function CartaoEmailDaConta({ doLink }: { doLink?: { link: string; email: string } }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const pedir = useServerFn(pedirEmailDaConta);
  const confirmar = useServerFn(confirmarEmailDaConta);
  const [email, setEmail] = useState(doLink?.email ?? "");
  const [codigo, setCodigo] = useState("");
  const [senha, setSenha] = useState("");
  const [etapa, setEtapa] = useState<"email" | "codigo">(doLink ? "codigo" : "email");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  if (!user || temEmailVerdadeiro(user)) return null;

  async function enviar(e: FormEvent, acao: () => Promise<void>) {
    e.preventDefault();
    if (ocupado) return;
    setErro(null);
    setOcupado(true);
    try {
      await acao();
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha, "Não foi possível agora. Tente de novo."));
    } finally {
      setOcupado(false);
    }
  }

  async function pedirCodigo() {
    const r = await pedir({ data: { email, aparelho: segredoSePuder() } });
    if (!r.ok) return setErro(r.mensagem);
    setCodigo("");
    setEtapa("codigo");
  }

  async function guardar() {
    if (await senhaVazada(senha)) return setErro(MENSAGEM_SENHA_VAZADA);
    const prova = doLink ? { link: doLink.link } : { codigo };
    const r = await confirmar({ data: { prova, senha, aparelho: segredoSePuder() } });
    if (!r.ok) return setErro(r.mensagem);
    // gravar a senha encerra as sessões da conta em todos os aparelhos, e esta também
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    toast.success("E-mail e senha guardados. Entre com eles para continuar.", { duration: 15_000 });
    await navigate({ to: "/login", search: { redirect: "/app/perfil" } });
  }

  return (
    <Card id="email-da-conta" className="space-y-4 p-6">
      <h2 className="font-semibold">E-mail e senha</h2>
      <p className="text-sm text-muted-foreground">
        Sua conta só abre com o código do WhatsApp. Com e-mail e senha, você não a perde se trocar
        de número. Depois de guardar, você entra de novo em todos os aparelhos.
      </p>
      {etapa === "email" ? (
        <form className="space-y-3" onSubmit={(e) => void enviar(e, pedirCodigo)}>
          <div className="grid gap-1.5">
            <Label htmlFor="email-da-conta-email">E-mail</Label>
            <Input
              id="email-da-conta-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <Button type="submit" className="min-h-11" disabled={ocupado}>
            {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Enviar código
          </Button>
        </form>
      ) : (
        <form className="space-y-3" onSubmit={(e) => void enviar(e, guardar)}>
          <p role="status" className="text-sm">
            {doLink ? (
              <>
                O e-mail <strong className="break-all">{email}</strong> vai para a conta aberta
                neste aparelho. Crie a senha para terminar.
              </>
            ) : (
              <>
                Enviamos uma mensagem para <strong className="break-all">{email}</strong>. Se o
                código não chegar em alguns minutos, olhe o spam e confira o endereço.
              </>
            )}
          </p>
          {!doLink && (
            <div className="grid gap-1.5">
              <Label htmlFor="email-da-conta-codigo">Código de 6 números</Label>
              <Input
                id="email-da-conta-codigo"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                value={codigo}
                onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
              />
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="email-da-conta-senha">Senha nova</Label>
            <PasswordInput
              id="email-da-conta-senha"
              autoComplete="new-password"
              minLength={SENHA_NOVA_MINIMA}
              maxLength={72}
              required
              showStrength
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={ocupado}>
              {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              Guardar
            </Button>
            {!doLink && (
              <Button
                type="button"
                variant="ghost"
                className="min-h-11"
                disabled={ocupado}
                onClick={() => {
                  setErro(null);
                  setEtapa("email");
                }}
              >
                Trocar o e-mail ou pedir outro código
              </Button>
            )}
          </div>
        </form>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </Card>
  );
}

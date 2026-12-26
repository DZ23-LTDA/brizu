import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { getAuthRedirectBase } from "@/lib/infra/public-url";

/**
 * Saída de quem está com a conta aberta e não tem a senha atual (entra só pelo Google) ou a esqueceu: o link vai para o
 * e-mail da própria conta, então quem só está com o aparelho na mão não consegue usá-lo.
 */
export function LinkParaCriarSenha({ email, aoVoltar }: { email: string; aoVoltar: () => void }) {
  const [estado, setEstado] = useState<"pronto" | "enviando" | "enviado">("pronto");
  const [erro, setErro] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);

  async function enviar() {
    if (captchaAtivo && !captcha)
      return setErro("Confirme que você não é um robô e tente de novo.");
    setErro(null);
    setEstado("enviando");
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${getAuthRedirectBase()}/reset-password`,
        captchaToken: captcha ?? undefined,
      });
      if (error) throw error;
      setEstado("enviado");
    } catch (e) {
      setEstado("pronto");
      const recusado = (e as { code?: string }).code === "captcha_failed";
      if (recusado) captchaRef.current?.recarregar();
      else captchaRef.current?.reset();
      setErro(
        recusado
          ? "Confirme que você não é um robô e tente de novo."
          : mensagemDeErroParaTela(e, "Não foi possível enviar o link agora. Tente de novo."),
      );
    }
  }

  if (estado === "enviado") {
    return (
      <p role="status" className="mt-6 text-sm">
        Enviamos o link para <strong className="break-all">{email}</strong>. Abra o e-mail e use o
        link para criar a senha nova, sem precisar da atual. Se não chegar, olhe também o spam.
      </p>
    );
  }
  return (
    <div className="mt-6 grid gap-4">
      <p className="text-sm">
        Vamos enviar um link para <strong className="break-all">{email}</strong>. Por ele você cria
        a senha nova, sem precisar da atual.
      </p>
      <TurnstileWidget
        ref={captchaRef}
        acao="recuperar_senha"
        escopo="supabase"
        onToken={setCaptcha}
        onAtivo={setCaptchaAtivo}
      />
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <Button className="h-11" disabled={estado === "enviando"} onClick={() => void enviar()}>
        {estado === "enviando" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        Enviar o link por e-mail
      </Button>
      <Button variant="ghost" className="h-11" onClick={aoVoltar}>
        Voltar
      </Button>
    </div>
  );
}

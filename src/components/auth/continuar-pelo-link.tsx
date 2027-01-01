/**
 * O link do e-mail que abre a conta. Abrir a página não gasta o link nem mexe na conta: antivírus de e-mail abre tudo o que recebe, e em
 * conta com segundo fator usar o link tira os outros aparelhos (20261124003577). Só o toque da pessoa troca o link pela sessão.
 */
import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";

import { Moldura } from "@/components/auth/moldura";
import { Button } from "@/components/ui/button";
import { useTokenDoEndereco } from "@/hooks/use-token-do-endereco";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroDeAuth } from "@/lib/conta/erro-de-autenticacao";

export function ContinuarPeloLink({
  titulo,
  texto,
  tipo,
  aoEntrar,
}: {
  titulo: string;
  texto: string;
  /** fixo em cada página: o endereço não escolhe */
  tipo: "recovery" | "magiclink";
  /** recebe o token da sessão que o link abriu */
  aoEntrar: (accessToken: string | undefined) => void;
}) {
  const token = useTokenDoEndereco();
  // undefined enquanto não olhou: a pessoa lê que há outra conta aberta antes de poder tocar
  const [aberta, setAberta] = useState<{ email: string | null } | null>();
  const [ocupado, setOcupado] = useState(false);
  const [linkMorto, setLinkMorto] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    void (async () => {
      let sessao = null;
      try {
        sessao = (await supabase.auth.getSession()).data.session;
      } catch {
        // sem conseguir ler, segue: o toque diz se o Auth não responde
      }
      if (!vivo) return;
      const email = sessao?.user.email;
      // conta que só tem WhatsApp usa um endereço interno
      setAberta(sessao && { email: email && !email.endsWith("@dz23.local") ? email : null });
    })();
    return () => {
      vivo = false;
    };
  }, []);

  async function continuar() {
    setOcupado(true);
    setErro(null);
    try {
      const { data, error } = await supabase.auth.verifyOtp({ type: tipo, token_hash: token! });
      if (!error) return aoEntrar(data.session?.access_token);
      if (error.code === "otp_expired") setLinkMorto(true);
      else setErro(mensagemDeErroDeAuth(error));
    } catch {
      setErro(mensagemDeErroDeAuth({}));
    }
    setOcupado(false);
  }

  if (token === "" || linkMorto) {
    return (
      <Moldura
        titulo="Este link não vale mais"
        texto="Ele venceu, já foi usado ou veio incompleto. Peça outro e abra o e-mail mais recente."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/login">Pedir outro link</Link>
        </Button>
      </Moldura>
    );
  }
  return (
    <Moldura titulo={titulo} texto={texto}>
      <p className="text-sm text-muted-foreground">
        Se não foi você quem pediu este link, feche esta página.
      </p>
      {aberta && (
        <p className="break-words text-sm">
          {aberta.email ? (
            <>
              A conta <strong>{aberta.email}</strong> está aberta neste navegador.
            </>
          ) : (
            "Já há uma conta aberta neste navegador."
          )}{" "}
          Se este link for de outra conta, ela sai daqui quando você continuar.
        </p>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <Button
        className="min-h-11 w-full"
        disabled={ocupado || !token || aberta === undefined}
        onClick={() => void continuar()}
      >
        {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        Continuar
      </Button>
    </Moldura>
  );
}

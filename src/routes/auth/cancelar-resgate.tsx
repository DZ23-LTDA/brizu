import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { Moldura } from "@/components/auth/moldura";
import { Button } from "@/components/ui/button";
import { useTokenDoEndereco } from "@/hooks/use-token-do-endereco";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { cancelarResgatePeloAviso } from "@/lib/conta/resgate.functions";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/cancelar-resgate")({
  // o que identifica o pedido vem no # do endereço, que só o navegador vê
  ssr: false,
  head: () => privatePageMeta("Cancelar a recuperação da conta | Brizu"),
  component: CancelarResgate,
});

function CancelarResgate() {
  const token = useTokenDoEndereco();
  const cancelar = useServerFn(cancelarResgatePeloAviso);
  const [fim, setFim] = useState<"cancelado" | "ja_encerrado" | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function confirmar() {
    setOcupado(true);
    setErro(null);
    try {
      const r = await cancelar({ data: { token: token ?? "" } });
      if (!r.ok) return setErro(r.mensagem);
      setFim(r.cancelou ? "cancelado" : "ja_encerrado");
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha));
    } finally {
      setOcupado(false);
    }
  }

  const entrar = (
    <Button asChild variant="outline" className="min-h-11 w-full">
      <Link to="/login">Abrir a tela de entrada</Link>
    </Button>
  );

  if (token === "") {
    return (
      <Moldura
        titulo="O link veio incompleto"
        texto="Abra de novo pelo botão do e-mail ou da mensagem que você recebeu."
      />
    );
  }
  if (fim === "cancelado") {
    return (
      <Moldura
        titulo="Pedido cancelado"
        texto="A conta continua com o mesmo e-mail e a mesma senha, e o Brizu foi avisado. Se a conta é sua, crie uma senha nova por segurança."
      >
        {entrar}
      </Moldura>
    );
  }
  if (fim === "ja_encerrado") {
    return (
      <Moldura
        titulo="Este pedido já tinha terminado"
        texto="Ele foi cancelado antes ou já foi concluído. Se você não consegue entrar na sua conta, fale com o Brizu."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/contato">Falar com o Brizu</Link>
        </Button>
      </Moldura>
    );
  }
  return (
    <Moldura
      titulo="Cancelar a recuperação da conta?"
      texto="O pedido para na hora, e a conta continua com o e-mail e a senha de hoje. Cancele se ninguém pediu essa mudança."
    >
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <Button
        variant="destructive"
        className="min-h-11 w-full"
        disabled={ocupado || token === undefined}
        onClick={() => void confirmar()}
      >
        {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
        Cancelar o pedido
      </Button>
      <p className="text-sm text-muted-foreground">
        Se foi você quem pediu, feche esta página: não precisa fazer nada.
      </p>
    </Moldura>
  );
}

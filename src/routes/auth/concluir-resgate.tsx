import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Moldura } from "@/components/auth/moldura";
import { PasswordInput } from "@/components/auth/password-input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useTokenDoEndereco } from "@/hooks/use-token-do-endereco";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { concluirResgate } from "@/lib/conta/resgate.functions";
import { SENHA_CURTA, SENHA_NOVA_MINIMA } from "@/lib/conta/senha-nova";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/concluir-resgate")({
  // o link vem no # do endereço, que só o navegador vê
  ssr: false,
  head: () => privatePageMeta("Criar a senha nova | Brizu"),
  component: ConcluirResgate,
});

function ConcluirResgate() {
  const token = useTokenDoEndereco();
  const concluir = useServerFn(concluirResgate);
  const [senha, setSenha] = useState("");
  const [repetida, setRepetida] = useState("");
  const [fase, setFase] = useState<"senha" | "pronto" | "link_morto">("senha");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  async function criar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    if (senha.length < SENHA_NOVA_MINIMA) return setErro(SENHA_CURTA);
    if (senha !== repetida) return setErro("As senhas não são iguais.");
    setOcupado(true);
    setErro(null);
    try {
      const r = await concluir({ data: { token: token ?? "", senha } });
      if (r.ok) setFase("pronto");
      else if (r.linkMorto) setFase("link_morto");
      else setErro(r.mensagem);
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha));
    } finally {
      setOcupado(false);
    }
  }

  if (fase === "pronto") {
    return (
      <Moldura
        titulo="A conta é sua de novo"
        texto="Entre com o e-mail novo e a senha que você criou. Os aparelhos e as chaves de antes saíram da conta."
      >
        <p className="text-sm">
          A conta de recebimento e a exportação de clientes ficam travadas por 72 horas. Agenda,
          comandas e caixa seguem normais.
        </p>
        <Button asChild className="min-h-11 w-full">
          <Link to="/login">Entrar</Link>
        </Button>
      </Moldura>
    );
  }
  if (token === "" || fase === "link_morto") {
    return (
      <Moldura
        titulo="Este link não vale mais"
        texto="Ele venceu, já foi usado ou o pedido foi cancelado. O Brizu pode mandar outro, sem nova espera, se o pedido ainda estiver aberto."
      >
        <Button asChild className="min-h-11 w-full">
          <Link to="/contato">Falar com o Brizu</Link>
        </Button>
      </Moldura>
    );
  }
  return (
    <Moldura
      titulo="Crie a senha nova"
      texto="Depois disso, a conta passa a usar o e-mail em que você recebeu este link."
    >
      <form className="space-y-4" onSubmit={criar}>
        <div className="grid gap-1.5">
          <Label htmlFor="resgate-senha">Nova senha</Label>
          <PasswordInput
            id="resgate-senha"
            autoComplete="new-password"
            showStrength
            maxLength={72}
            value={senha}
            onChange={(e) => setSenha(e.target.value)}
            className="h-11"
            aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? "resgate-senha-erro" : undefined}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="resgate-senha-2">Repita a senha</Label>
          <PasswordInput
            id="resgate-senha-2"
            autoComplete="new-password"
            maxLength={72}
            value={repetida}
            onChange={(e) => setRepetida(e.target.value)}
            className="h-11"
          />
        </div>
        {erro && (
          <p id="resgate-senha-erro" role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <Button
          type="submit"
          className="min-h-11 w-full"
          disabled={ocupado || token === undefined || !senha || !repetida}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Criar a senha
        </Button>
      </form>
    </Moldura>
  );
}

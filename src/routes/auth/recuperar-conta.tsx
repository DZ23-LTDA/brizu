import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Moldura } from "@/components/auth/moldura";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTokenDoEndereco } from "@/hooks/use-token-do-endereco";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { lerLinkDaCaixa, LINK_RECUSADO, venceu } from "@/lib/conta/link-da-caixa";
import { confirmarPedidoDeResgate, pedirResgate } from "@/lib/conta/resgate.functions";
import { privatePageMeta } from "@/lib/conteudo/seo";

export const Route = createFileRoute("/auth/recuperar-conta")({
  head: () => privatePageMeta("Recuperar a conta | Brizu"),
  component: RecuperarConta,
});

const CAMPOS = [
  {
    nome: "informado",
    rotulo: "E-mail ou telefone que você usava para entrar",
    ajuda: "Se não lembra, escreva o que achar mais provável.",
    extra: { autoComplete: "off", maxLength: 254, minLength: 5 },
  },
  {
    nome: "estabelecimento",
    rotulo: "Nome do estabelecimento",
    ajuda: undefined,
    extra: { autoComplete: "organization", maxLength: 120, minLength: 2 },
  },
  {
    nome: "emailNovo",
    rotulo: "E-mail novo",
    ajuda: "Vai ser o da sua conta. Mandamos um código para ele agora.",
    extra: { type: "email", autoComplete: "email", maxLength: 254 },
  },
  {
    nome: "contato",
    rotulo: "Telefone para falarmos com você",
    ajuda: undefined,
    extra: { type: "tel", autoComplete: "tel", inputMode: "tel", maxLength: 30, minLength: 8 },
  },
] as const;

type Fase = "dados" | "codigo" | "recebido";

function RecuperarConta() {
  const pedir = useServerFn(pedirResgate);
  const confirmar = useServerFn(confirmarPedidoDeResgate);
  const [fase, setFase] = useState<Fase>("dados");
  const [dados, setDados] = useState({
    informado: "",
    estabelecimento: "",
    emailNovo: "",
    contato: "",
  });
  const [pedido, setPedido] = useState("");
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);
  // "Continuar por aqui", do e-mail: a caixa já está provada, e os outros dados são de quem abriu
  const link = useTokenDoEndereco();
  const [linkNegado, setLinkNegado] = useState(false);
  const lido = link ? lerLinkDaCaixa(link) : null;
  const provada = lido && !venceu(lido) && !linkNegado ? lido.email : null;

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    if (fase === "dados" && captchaAtivo && !captcha) {
      return setErro("Confirme que você não é um robô e tente de novo.");
    }
    setOcupado(true);
    setErro(null);
    try {
      if (fase === "dados") {
        const { emailNovo, ...resto } = dados;
        const r = await pedir({
          data: {
            ...resto,
            caixa: provada && link ? { link } : { emailNovo },
            turnstileToken: captcha ?? undefined,
          },
        });
        if (!r.ok) {
          if (r.robo) captchaRef.current?.recarregar();
          if (r.mensagem === LINK_RECUSADO) setLinkNegado(true);
          return setErro(r.mensagem);
        }
        setPedido(r.id);
        setCodigo("");
        setFase(r.confirmado ? "recebido" : "codigo");
      } else {
        const r = await confirmar({ data: { id: pedido, codigo } });
        if (!r.ok) return setErro(r.mensagem);
        setFase("recebido");
      }
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha, "Confira os campos e tente de novo."));
    } finally {
      captchaRef.current?.reset();
      setOcupado(false);
    }
  }

  if (fase === "recebido") {
    return (
      <Moldura
        titulo="Recebemos seu pedido"
        texto={`O Brizu vai falar com você pelo telefone ${dados.contato} para confirmar que a conta é sua.`}
      >
        <p className="text-sm">
          Depois da conferência pode haver uma espera de 7 dias, ou de 14 se não houver como avisar
          a conta antiga. No fim, mandamos um link para {provada ?? dados.emailNovo}, e você cria a
          senha.
        </p>
        <p className="text-sm">
          Ninguém do Brizu pede sua senha nem o código que chegou por e-mail.
        </p>
        <Button asChild variant="outline" className="min-h-11 w-full">
          <Link to="/login">Voltar para a entrada</Link>
        </Button>
      </Moldura>
    );
  }

  const naConferencia = fase === "codigo";
  return (
    <Moldura
      titulo={naConferencia ? "Confirme o e-mail novo" : "Perdi o acesso ao meu e-mail"}
      texto={
        naConferencia
          ? `Mandamos um código de 6 números para ${dados.emailNovo}. Ele vale por 15 minutos.`
          : "Para quem é dona, sócia ou da equipe de um estabelecimento. Se você ainda abre o e-mail, use “Esqueceu a senha?” na tela de entrada."
      }
    >
      <form className="space-y-4" onSubmit={enviar}>
        {naConferencia ? (
          <div className="grid gap-1.5">
            <Label htmlFor="resgate-codigo">Código</Label>
            <Input
              id="resgate-codigo"
              value={codigo}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              className="h-11"
              autoFocus
              required
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? "resgate-erro" : undefined}
            />
          </div>
        ) : (
          CAMPOS.filter((c) => c.nome !== "emailNovo" || !provada).map((c) => (
            <div key={c.nome} className="grid gap-1.5">
              <Label htmlFor={`resgate-${c.nome}`}>{c.rotulo}</Label>
              <Input
                id={`resgate-${c.nome}`}
                value={dados[c.nome]}
                onChange={(e) => setDados((d) => ({ ...d, [c.nome]: e.target.value }))}
                className="h-11"
                required
                aria-describedby={c.ajuda ? `resgate-${c.nome}-ajuda` : undefined}
                {...c.extra}
              />
              {c.ajuda && (
                <p id={`resgate-${c.nome}-ajuda`} className="text-xs text-muted-foreground">
                  {c.ajuda}
                </p>
              )}
            </div>
          ))
        )}
        {!naConferencia && provada && (
          <p className="text-sm">
            E-mail novo: <strong className="break-all">{provada}</strong>, do link que você abriu.
          </p>
        )}
        {!naConferencia && link && !provada && !linkNegado && (
          <p role="status" className="text-sm">
            O link do e-mail venceu ou veio incompleto. Preencha os dados para receber outro.
          </p>
        )}
        {!naConferencia && (
          <TurnstileWidget
            ref={captchaRef}
            acao="resgate"
            onToken={setCaptcha}
            onAtivo={setCaptchaAtivo}
          />
        )}
        {erro && (
          <p id="resgate-erro" role="alert" className="text-sm text-destructive">
            {erro}
          </p>
        )}
        <Button
          type="submit"
          className="min-h-11 w-full"
          disabled={ocupado || (naConferencia && codigo.length < 6)}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {naConferencia ? "Confirmar" : provada ? "Enviar o pedido" : "Receber o código"}
        </Button>
      </form>
      {naConferencia ? (
        <Button
          variant="ghost"
          className="min-h-11"
          disabled={ocupado}
          onClick={() => {
            setErro(null);
            setFase("dados");
          }}
        >
          Corrigir os dados ou pedir outro código
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">
          É cliente de um estabelecimento? Entre pelo WhatsApp na{" "}
          <Link to="/login" className="font-medium text-foreground underline underline-offset-2">
            tela de entrada
          </Link>
          . Peça aqui só se o Brizu orientar.
        </p>
      )}
    </Moldura>
  );
}

import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { comecarContaNova, pedirCodigoDaContaNova } from "@/lib/conta/conta-nova.functions";

const O_QUE_ACONTECE = {
  nenhum: null,
  vao: "Os horários que você marcou neste aparelho vão junto, com o pagamento.",
  ficam:
    "Outro aparelho também usa esta conta, e não sabemos quem marcou cada horário. Eles ficam na conta antiga: antes de continuar, cancele na agenda os que forem seus. Se algum já tem sinal pago, fale antes com o estabelecimento.",
} as const;

const ENTRE_DE_NOVO = "Falta pouco: entre de novo pelo WhatsApp para abrir a sua conta nova.";

/** Número que já tinha conta: a pessoa tira o número dela e começa uma vazia, com um código novo (20261124003565). */
export function ComecarContaNova() {
  const [etapa, setEtapa] = useState<"fechado" | "explicar" | "codigo">("fechado");
  const [horarios, setHorarios] = useState<keyof typeof O_QUE_ACONTECE>("nenhum");
  const [codigo, setCodigo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);
  const pedir = useServerFn(pedirCodigoDaContaNova);
  const comecar = useServerFn(comecarContaNova);

  async function tentar(acao: () => Promise<void>) {
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      await acao();
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, "Não foi possível agora. Tente de novo."));
    } finally {
      setOcupado(false);
    }
  }

  const enviar = () =>
    tentar(async () => {
      if (captchaAtivo && !captcha) {
        setErro("Confirme que você não é um robô.");
        return;
      }
      const r = await pedir({ data: { turnstileToken: captcha ?? undefined } });
      if (r.ok) {
        setHorarios(r.horarios);
        setEtapa("codigo");
        return;
      }
      // o token só vale uma vez
      if (r.code) captchaRef.current?.recarregar();
      else captchaRef.current?.reset();
      setErro(mensagemDeErroParaTela(r.error, "Não foi possível enviar o código."));
    });

  /** O número já saiu da conta antiga: a próxima entrada por ele abre a nova. */
  async function entrarDeNovo(recado: string) {
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    toast.info(recado, { duration: 15_000 });
    window.location.assign("/login");
  }

  const confirmar = () =>
    tentar(async () => {
      const r = await comecar({ data: { code: codigo } });
      if ("code" in r && r.code === "ENTRE_DE_NOVO") {
        return entrarDeNovo(r.error);
      }
      if (!r.ok || !("access_token" in r)) {
        setErro(mensagemDeErroParaTela("error" in r ? r.error : null, "Código inválido."));
        return;
      }
      const { error } = await supabase.auth.setSession({
        access_token: r.access_token,
        refresh_token: r.refresh_token,
      });
      if (error) return entrarDeNovo(ENTRE_DE_NOVO);
      toast.success("Pronto. Esta é a sua conta nova.");
      // página inteira: nada da conta antiga fica na memória
      window.location.assign("/app");
    });

  // o botão que a pessoa tocou sai da tela: o foco vai para o que apareceu no lugar
  const foco = useRef<HTMLElement | null>(null);
  const abriu = useRef(false);
  const recebeOFoco = (e: HTMLElement | null) => {
    foco.current = e;
  };
  useEffect(() => {
    if (etapa !== "fechado") abriu.current = true;
    if (abriu.current) foco.current?.focus();
  }, [etapa]);

  if (etapa === "fechado") {
    return (
      <Button
        ref={recebeOFoco}
        variant="outline"
        className="min-h-11"
        onClick={() => setEtapa("explicar")}
      >
        Começar uma conta nova
      </Button>
    );
  }

  return (
    <div className="space-y-3">
      <h3
        ref={etapa === "explicar" ? recebeOFoco : undefined}
        tabIndex={-1}
        className="text-sm font-semibold outline-none"
      >
        Começar uma conta nova
      </h3>
      {etapa === "explicar" ? (
        <>
          <p className="text-sm text-muted-foreground">
            O seu número sai desta conta, e você começa uma vazia com ele. Você deixa de ver o que
            já existia aqui, e isso não pode ser desfeito.
          </p>
          <p className="text-sm">
            Se esta conta também é sua, não faça isto: mostre o código acima no estabelecimento.
          </p>
          <TurnstileWidget
            ref={captchaRef}
            acao="login_whatsapp"
            onToken={setCaptcha}
            onAtivo={setCaptchaAtivo}
          />
        </>
      ) : (
        <>
          {O_QUE_ACONTECE[horarios] && (
            <p id="horarios-da-conta-nova" className="text-sm">
              {O_QUE_ACONTECE[horarios]}
            </p>
          )}
          <div className="grid gap-2">
            <Label htmlFor="codigo-da-conta-nova">Código que mandamos ao seu WhatsApp</Label>
            <Input
              ref={recebeOFoco}
              id="codigo-da-conta-nova"
              aria-describedby={O_QUE_ACONTECE[horarios] ? "horarios-da-conta-nova" : undefined}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={codigo}
              onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
              className="h-11 max-w-48 tabular-nums"
            />
          </div>
        </>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          className="min-h-11"
          disabled={ocupado || (etapa === "codigo" && codigo.length !== 6)}
          onClick={() => void (etapa === "explicar" ? enviar() : confirmar())}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          {etapa === "explicar" ? "Enviar o código" : "Começar a conta nova"}
        </Button>
        <Button
          variant="ghost"
          className="min-h-11"
          disabled={ocupado}
          onClick={() => {
            setEtapa("fechado");
            setCodigo("");
            setErro(null);
          }}
        >
          Voltar
        </Button>
      </div>
    </div>
  );
}

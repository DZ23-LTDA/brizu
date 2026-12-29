import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Loader2 } from "lucide-react";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MARCA } from "@/lib/infra/marca";
import {
  LIMITE_DO_TEXTO_DA_DENUNCIA,
  MOTIVOS_DA_DENUNCIA,
  RETENCAO_CONTATO_DENUNCIA_DIAS,
  RETENCAO_DENUNCIA_MESES,
  type MotivoDaDenuncia,
} from "@/lib/marketplace/denuncia";
import { denunciarPerfil } from "@/lib/marketplace/denuncia.functions";
import { normalizarContato } from "@/lib/marketplace/indicacao";

type Campo = "motivo" | "contato" | "consentimento";
type Estado =
  | { fase: "preenchendo"; erro?: string; campo?: Campo }
  | { fase: "enviando" }
  | { fase: "enviado"; emAnalise: boolean };

const MENSAGEM = {
  sem_motivo: "Escolha o motivo da denúncia.",
  contato_invalido: "Confira o contato: use um e-mail ou um WhatsApp com DDD.",
  sem_consentimento: "Para guardar seu contato, marque que autoriza o uso.",
  captcha: "Confirme que você não é um robô e envie de novo.",
  captcha_indisponivel:
    "A verificação “não sou robô” está indisponível. Tente de novo em instantes.",
  limite: `Recebemos muitos envios há pouco. Tente de novo mais tarde ou escreva para ${MARCA.emailContato}.`,
  falha: "Não deu para enviar agora. Tente de novo em instantes.",
} as const;

/**
 * 1.206: denúncia de um perfil público. Sem conta; texto e contato opcionais; contato só com consentimento
 * marcado. O estabelecimento nunca recebe quem denunciou. Guarda escrita na tela.
 */
export function DenunciarPerfil({ slug, nome }: { slug: string; nome: string }) {
  const enviar = useServerFn(denunciarPerfil);
  const [motivo, setMotivo] = useState<MotivoDaDenuncia | "">("");
  const [texto, setTexto] = useState("");
  const [contato, setContato] = useState("");
  const [consentimento, setConsentimento] = useState(false);
  const [estado, setEstado] = useState<Estado>({ fase: "preenchendo" });
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaAtivo, setCaptchaAtivo] = useState(false);
  const captchaRef = useRef<TurnstileHandle>(null);
  const primeiroMotivo = useRef<HTMLInputElement>(null);
  const campoContato = useRef<HTMLInputElement>(null);
  const caixaAceite = useRef<HTMLButtonElement>(null);
  const confirmacao = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const temContato = contato.trim().length > 0;
  const erro = estado.fase === "preenchendo" ? estado.erro : undefined;
  const campoComErro = estado.fase === "preenchendo" ? estado.campo : undefined;
  // antes de a página assumir o formulário, o que se digita não entra no envio e o toque no botão
  // recarrega a tela: até lá os campos ficam bloqueados
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);
  // o formulário sai da tela: o foco vai para a confirmação, que o leitor de tela lê
  useEffect(() => {
    if (estado.fase === "enviado") confirmacao.current?.focus();
  }, [estado.fase]);

  function recusar(mensagem: string, campo?: Campo) {
    setEstado({ fase: "preenchendo", erro: mensagem, campo });
    const alvo = { motivo: primeiroMotivo, contato: campoContato, consentimento: caixaAceite };
    if (campo) alvo[campo].current?.focus();
  }

  async function aoEnviar(e: FormEvent) {
    e.preventDefault();
    if (!motivo) return recusar(MENSAGEM.sem_motivo, "motivo");
    if (temContato && !normalizarContato(contato).ok) {
      return recusar(MENSAGEM.contato_invalido, "contato");
    }
    if (temContato && !consentimento) return recusar(MENSAGEM.sem_consentimento, "consentimento");
    if (captchaAtivo && !captcha) return recusar(MENSAGEM.captcha);
    setEstado({ fase: "enviando" });
    try {
      const r = await enviar({
        data: {
          slug,
          motivo,
          texto: texto.trim() ? texto.trim() : null,
          contato: temContato ? contato : null,
          consentimento: temContato && consentimento,
          captcha,
        },
      });
      if (r.ok) return setEstado({ fase: "enviado", emAnalise: r.emAnalise });
      if (r.motivo === "captcha_indisponivel") captchaRef.current?.recarregar();
      recusar(MENSAGEM[r.motivo]);
    } catch {
      recusar(MENSAGEM.falha);
    } finally {
      // o token vale uma vez só
      captchaRef.current?.reset();
    }
  }

  return (
    <Card className="mt-8 p-6 shadow-none sm:p-8">
      {estado.fase === "enviado" ? (
        <p
          ref={confirmacao}
          tabIndex={-1}
          role="status"
          className="flex items-start gap-2 font-semibold"
        >
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {estado.emAnalise
              ? `Obrigado. O perfil de ${nome} já está em análise pela equipe do Brizu.`
              : `Recebemos sua denúncia sobre ${nome}. A equipe do Brizu vai analisar.`}
          </span>
        </p>
      ) : (
        <form onSubmit={(e) => void aoEnviar(e)} noValidate>
          <fieldset disabled={!pronto} className="grid min-w-0 gap-5">
            <fieldset
              className="grid min-w-0 gap-1"
              aria-describedby={campoComErro === "motivo" ? `${id}-erro` : undefined}
            >
              <legend className="text-sm font-medium">Qual é o problema?</legend>
              {Object.entries(MOTIVOS_DA_DENUNCIA).map(([valor, rotulo], i) => (
                <label
                  key={valor}
                  className="flex items-center gap-3 py-1.5 text-sm any-pointer-coarse:min-h-11"
                >
                  <input
                    ref={i === 0 ? primeiroMotivo : undefined}
                    type="radio"
                    name={`${id}-motivo`}
                    value={valor}
                    checked={motivo === valor}
                    onChange={() => setMotivo(valor as MotivoDaDenuncia)}
                    className="h-5 w-5 shrink-0 accent-primary"
                  />
                  {rotulo}
                </label>
              ))}
            </fieldset>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-texto`}>
                O que aconteceu{" "}
                <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Textarea
                id={`${id}-texto`}
                value={texto}
                onChange={(e) => setTexto(e.target.value)}
                maxLength={LIMITE_DO_TEXTO_DA_DENUNCIA}
                rows={4}
                aria-describedby={`${id}-limite`}
              />
              <p id={`${id}-limite`} className="text-xs text-muted-foreground">
                Até {LIMITE_DO_TEXTO_DA_DENUNCIA} caracteres. Não escreva documentos, senhas nem
                dados de cartão.
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-contato`}>
                Seu e-mail ou WhatsApp{" "}
                <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Input
                ref={campoContato}
                id={`${id}-contato`}
                value={contato}
                onChange={(e) => {
                  setContato(e.target.value);
                  // o aceite vale para o contato digitado: mudou o contato, pede aceite de novo
                  setConsentimento(false);
                }}
                maxLength={120}
                autoComplete="email"
                aria-invalid={campoComErro === "contato"}
                aria-describedby={campoComErro === "contato" ? `${id}-uso ${id}-erro` : `${id}-uso`}
              />
              <p id={`${id}-uso`} className="text-xs text-muted-foreground">
                Só para a equipe do Brizu falar com você sobre esta denúncia. O estabelecimento não
                vê.
              </p>
            </div>
            {temContato ? (
              <div className="flex min-h-11 items-center gap-3">
                <Checkbox
                  ref={caixaAceite}
                  id={`${id}-consentimento`}
                  checked={consentimento}
                  onCheckedChange={(v) => setConsentimento(v === true)}
                  aria-invalid={campoComErro === "consentimento"}
                  aria-describedby={campoComErro === "consentimento" ? `${id}-erro` : undefined}
                />
                <Label
                  htmlFor={`${id}-consentimento`}
                  className="flex min-h-11 items-center font-normal leading-snug"
                >
                  Autorizo o Brizu a usar este contato só para falar sobre esta denúncia.
                </Label>
              </div>
            ) : null}

            <TurnstileWidget
              ref={captchaRef}
              acao="denunciar"
              onToken={setCaptcha}
              onAtivo={setCaptchaAtivo}
            />

            {erro ? (
              <p id={`${id}-erro`} role="alert" className="text-sm text-destructive">
                {erro}
              </p>
            ) : null}

            <div>
              <Button
                type="submit"
                className="any-pointer-coarse:min-h-11"
                disabled={estado.fase === "enviando"}
              >
                {estado.fase === "enviando" ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                Enviar denúncia
              </Button>
            </div>

            <p className="text-xs leading-5 text-muted-foreground">
              O estabelecimento não fica sabendo quem denunciou. Guardamos a denúncia por até{" "}
              {RETENCAO_DENUNCIA_MESES} meses depois de encerrada e o seu contato, só com a sua
              autorização (LGPD, art. 7º, I), por até {RETENCAO_CONTATO_DENUNCIA_DIAS} dias depois
              de encerrada (ou {RETENCAO_DENUNCIA_MESES} meses após o envio, se ela não for
              encerrada). Para evitar abuso, contamos os envios por uma versão pseudonimizada do seu
              endereço de rede. Mais detalhes na{" "}
              <a className="underline" href="/politica">
                Política de Privacidade
              </a>
              .
            </p>
          </fieldset>
        </form>
      )}
    </Card>
  );
}

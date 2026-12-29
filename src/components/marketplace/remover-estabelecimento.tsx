import { useEffect, useId, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MARCA } from "@/lib/infra/marca";
import { normalizarContato } from "@/lib/marketplace/indicacao";
import {
  PRAZO_RESPOSTA_REMOCAO_DIAS,
  RETENCAO_CONTATO_REMOCAO_MESES,
} from "@/lib/marketplace/remocao";
import { pedirRemocaoDoCatalogo } from "@/lib/marketplace/remocao.functions";

type Estado =
  | { fase: "preenchendo"; erro?: string }
  | { fase: "enviando" }
  | { fase: "enviado"; efeito: "removido" | "registrado" };

const MENSAGEM: Record<string, string> = {
  contato_invalido: "Confira o contato: use um e-mail ou um WhatsApp com DDD.",
  sem_consentimento: "Para guardar seu contato, marque que autoriza o uso.",
  limite: `Recebemos muitos pedidos há pouco. Tente de novo mais tarde ou escreva para ${MARCA.emailContato}.`,
  nao_encontrado: "Este estabelecimento não está mais na vitrine do Brizu.",
  falha: "Não deu para enviar agora. Tente de novo em instantes.",
};

/**
 * G4 (parte 3): pedido de remoção de estabelecimento não reivindicado. Sem
 * conta; motivo e contato opcionais; contato só com consentimento marcado.
 * Base legal e retenção ficam na tela.
 */
export function RemoverEstabelecimento({ slug, nome }: { slug: string; nome: string }) {
  const enviar = useServerFn(pedirRemocaoDoCatalogo);
  const [motivo, setMotivo] = useState("");
  const [contato, setContato] = useState("");
  const [consentimento, setConsentimento] = useState(false);
  const [estado, setEstado] = useState<Estado>({ fase: "preenchendo" });
  const id = useId();
  const temContato = contato.trim().length > 0;
  // antes de a página assumir o formulário, o que se digita não entra no envio e o toque no botão
  // recarrega a tela: até lá os campos ficam bloqueados
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);

  async function aoEnviar(e: FormEvent) {
    e.preventDefault();
    if (temContato && !normalizarContato(contato).ok) {
      setEstado({ fase: "preenchendo", erro: MENSAGEM.contato_invalido });
      return;
    }
    if (temContato && !consentimento) {
      setEstado({ fase: "preenchendo", erro: MENSAGEM.sem_consentimento });
      return;
    }
    setEstado({ fase: "enviando" });
    try {
      const r = await enviar({
        data: {
          slug,
          motivo: motivo.trim() ? motivo.trim() : null,
          contato: temContato ? contato : null,
          consentimento: temContato && consentimento,
        },
      });
      setEstado(
        r.ok
          ? { fase: "enviado", efeito: r.efeito }
          : { fase: "preenchendo", erro: MENSAGEM[r.motivo] },
      );
    } catch {
      setEstado({ fase: "preenchendo", erro: MENSAGEM.falha });
    }
  }

  return (
    <Card className="mt-8 p-6 shadow-none sm:p-8">
      {estado.fase === "enviado" ? (
        <p role="status" className="flex items-start gap-2 font-semibold">
          <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
          <span>
            {estado.efeito === "registrado"
              ? `Recebemos o pedido. ${nome} passou a ser cuidado pelo próprio estabelecimento, então o perfil não sai na hora: a equipe do Brizu analisa e responde em até ${PRAZO_RESPOSTA_REMOCAO_DIAS} dias${
                  temContato
                    ? " pelo contato que você deixou."
                    : ". Como você não deixou contato, confira o resultado na vitrine do Brizu."
                }`
              : `Pronto. ${nome} saiu da vitrine do Brizu.${
                  temContato
                    ? " Se precisarmos falar sobre o pedido, usamos o contato que você deixou."
                    : ""
                }`}
          </span>
        </p>
      ) : (
        <form onSubmit={(e) => void aoEnviar(e)} noValidate>
          <fieldset disabled={!pronto} className="grid min-w-0 gap-4">
            <div className="grid gap-2">
              <Label htmlFor={`${id}-motivo`}>
                Motivo <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Textarea
                id={`${id}-motivo`}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                maxLength={500}
                rows={3}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-contato`}>
                Seu e-mail ou WhatsApp{" "}
                <span className="font-normal text-muted-foreground">(opcional)</span>
              </Label>
              <Input
                id={`${id}-contato`}
                value={contato}
                onChange={(e) => {
                  setContato(e.target.value);
                  // o aceite vale para o contato digitado: mudou o contato, pede aceite de novo
                  setConsentimento(false);
                }}
                maxLength={120}
                autoComplete="email"
                aria-describedby={`${id}-uso`}
              />
              <p id={`${id}-uso`} className="text-xs text-muted-foreground">
                Só para falarmos com você sobre este pedido. Deixe em branco para pedir sem se
                identificar.
              </p>
            </div>
            {temContato ? (
              <div className="flex min-h-11 items-center gap-3">
                <Checkbox
                  id={`${id}-consentimento`}
                  checked={consentimento}
                  onCheckedChange={(v) => setConsentimento(v === true)}
                />
                <Label
                  htmlFor={`${id}-consentimento`}
                  className="flex min-h-11 items-center font-normal leading-snug"
                >
                  Autorizo o Brizu a usar este contato só para falar sobre este pedido.
                </Label>
              </div>
            ) : null}

            {estado.fase === "preenchendo" && estado.erro ? (
              <p role="alert" className="text-sm text-destructive">
                {estado.erro}
              </p>
            ) : null}

            <p className="text-sm text-muted-foreground">
              O perfil sai da vitrine assim que você envia. Se o próprio estabelecimento tiver
              assumido o perfil nesse meio-tempo, o pedido vai para a equipe do Brizu, que responde
              em até {PRAZO_RESPOSTA_REMOCAO_DIAS} dias.
            </p>

            <div>
              <Button type="submit" disabled={estado.fase === "enviando"}>
                {estado.fase === "enviando" ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                Remover da vitrine
              </Button>
            </div>

            <p className="text-xs leading-5 text-muted-foreground">
              Guardamos o pedido (o estabelecimento, a cidade e a data) como prova de que foi
              atendido. O motivo fica por até {RETENCAO_CONTATO_REMOCAO_MESES} meses. Seu contato só
              é guardado com a sua autorização (LGPD, art. 7º, I), por até{" "}
              {RETENCAO_CONTATO_REMOCAO_MESES} meses, e nunca é usado para outra coisa. Para
              apagá-lo antes, escreva para{" "}
              <a className="underline" href={`mailto:${MARCA.emailContato}`}>
                {MARCA.emailContato}
              </a>
              . Para evitar abuso, contamos os envios por uma versão pseudonimizada do seu endereço
              de rede (cifrada com uma chave que muda todo dia), usada só para limitar envios. Mais
              detalhes na{" "}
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

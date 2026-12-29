import { useId, useState, type FormEvent } from "react";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MARCA } from "@/lib/infra/marca";
import { indicarSalao } from "@/lib/marketplace/indicacao.functions";
import {
  normalizarContato,
  RETENCAO_CONTATO_MESES,
  RETENCAO_INDICACAO_MESES,
} from "@/lib/marketplace/indicacao";

type Estado = { fase: "preenchendo"; erro?: string } | { fase: "enviando" } | { fase: "enviado" };

const MENSAGEM: Record<string, string> = {
  contato_invalido: "Confira o contato: use um e-mail ou um WhatsApp com DDD.",
  sem_consentimento: "Para guardar seu contato, marque que autoriza o aviso.",
  limite: "Recebemos muitas indicações há pouco. Tente de novo mais tarde.",
  cidade_atendida: "Esta cidade já tem estabelecimentos no Brizu. Atualize a página para ver.",
  falha: "Não deu para enviar agora. Tente de novo em instantes.",
};

/**
 * G4 (parte 2): convite para indicar um estabelecimento numa cidade com poucas lojas.
 * Grava o mínimo (nome do estabelecimento e cidade); o contato de quem indica é opcional
 * e só vai com o consentimento marcado. Base legal e retenção ficam na tela.
 */
export function IndicarSalao({
  cidadeNome,
  cidadeSlug,
  uf,
  semLojas,
}: {
  cidadeNome: string;
  cidadeSlug: string;
  uf: string | null;
  /** cidade sem nenhuma loja: o convite vira o assunto principal */
  semLojas: boolean;
}) {
  const enviar = useServerFn(indicarSalao);
  const [nome, setNome] = useState("");
  const [contato, setContato] = useState("");
  const [consentimento, setConsentimento] = useState(false);
  const [estado, setEstado] = useState<Estado>({ fase: "preenchendo" });
  const id = useId();
  const temContato = contato.trim().length > 0;

  async function aoEnviar(e: FormEvent) {
    e.preventDefault();
    if (nome.trim().length < 2) {
      setEstado({ fase: "preenchendo", erro: "Escreva o nome do estabelecimento." });
      return;
    }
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
          nomeDoSalao: nome,
          cidadeSlug,
          cidadeNome,
          uf,
          contato: temContato ? contato : null,
          consentimento: temContato && consentimento,
        },
      });
      setEstado(r.ok ? { fase: "enviado" } : { fase: "preenchendo", erro: MENSAGEM[r.motivo] });
    } catch {
      setEstado({ fase: "preenchendo", erro: MENSAGEM.falha });
    }
  }

  const Titulo = semLojas ? "h2" : "h3";
  return (
    <section aria-labelledby={`${id}-titulo`}>
      <Card className="mt-10 p-6 shadow-none sm:p-8">
        <Titulo id={`${id}-titulo`} className="font-display text-2xl font-black tracking-tight">
          Ainda estamos chegando em {cidadeNome}
        </Titulo>
        <p className="mt-2 max-w-2xl text-muted-foreground">
          Indique seu estabelecimento favorito: a gente convida para o Brizu.
        </p>

        {estado.fase === "enviado" ? (
          <p role="status" className="mt-6 flex items-start gap-2 font-semibold">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            Obrigado! Recebemos sua indicação.
            {temContato ? " Avisamos você quando o estabelecimento estiver no Brizu." : ""}
          </p>
        ) : (
          <form onSubmit={(e) => void aoEnviar(e)} className="mt-6 grid max-w-xl gap-4" noValidate>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-nome`}>Nome do estabelecimento</Label>
              <Input
                id={`${id}-nome`}
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                maxLength={120}
                autoComplete="off"
                required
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
                maxLength={160}
                autoComplete="email"
                aria-describedby={`${id}-uso`}
              />
              <p id={`${id}-uso`} className="text-xs text-muted-foreground">
                Só para avisar quando o estabelecimento estiver no Brizu. Deixe em branco para
                indicar sem se identificar.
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
                  Autorizo o Brizu a usar este contato só para me avisar sobre esta indicação.
                </Label>
              </div>
            ) : null}

            {estado.fase === "preenchendo" && estado.erro ? (
              <p role="alert" className="text-sm text-destructive">
                {estado.erro}
              </p>
            ) : null}

            <div>
              <Button type="submit" disabled={estado.fase === "enviando"}>
                {estado.fase === "enviando" ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                ) : null}
                Indicar estabelecimento
              </Button>
            </div>

            <p className="text-xs leading-5 text-muted-foreground">
              Guardamos só o nome do estabelecimento e a cidade, por até {RETENCAO_INDICACAO_MESES}{" "}
              meses. Seu contato só é guardado com a sua autorização (LGPD, art. 7º, I), por até{" "}
              {RETENCAO_CONTATO_MESES} meses, e nunca é usado para outra coisa. Para apagá-lo antes,
              escreva para{" "}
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
          </form>
        )}
      </Card>
    </section>
  );
}

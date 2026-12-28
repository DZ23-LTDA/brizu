import { useState } from "react";

import { TextoDosTermos } from "@/components/public/texto-dos-termos";
import { chamar } from "@/components/plataforma/resgates/dados";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { formatQuando } from "@/lib/comum/datetime";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { campoParaInstante } from "@/lib/loja/data-e-hora-do-campo";
import { FUSO_PLATAFORMA } from "@/lib/shop-clock";

/** Os mesmos mínimos da tabela (20261124003449). */
const MINIMO_DO_RESUMO = 10;
const MINIMO_DO_TEXTO = 200;

/** Versão nova dos termos. Quem confere o segundo fator, a entrada recente e a data é o banco. */
export function PublicarTermos({
  proxima,
  textoAtual,
  onPublicou,
}: {
  proxima: number;
  textoAtual: string;
  onPublicou: () => void;
}) {
  const [quando, setQuando] = useState("");
  const [resumo, setResumo] = useState("");
  const [texto, setTexto] = useState(textoAtual);
  const [exige, setExige] = useState(true);
  const [clausula, setClausula] = useState(false);
  const [conferindo, setConferindo] = useState(false);

  const falta = !quando
    ? "Escolha quando ela passa a valer."
    : resumo.trim().length < MINIMO_DO_RESUMO
      ? "Escreva o que mudou."
      : texto.trim().length < MINIMO_DO_TEXTO
        ? "O texto está curto demais."
        : texto.trim() === textoAtual.trim()
          ? "O texto ainda é igual ao da última versão."
          : null;

  async function publicar() {
    const vale = campoParaInstante(quando, FUSO_PLATAFORMA);
    if (Date.parse(vale) <= Date.now())
      throw new ErroComMensagemPronta("A versão nova só pode valer a partir de agora.");
    await chamar(
      supabase.rpc("brizu_publicar_termos", {
        _vale_desde: vale,
        _resumo: resumo.trim(),
        _texto: texto.trim(),
        _exige_novo_aceite: exige,
        _clausula_contestacao: clausula,
      }),
    );
    onPublicou();
  }

  return (
    <section className="space-y-3" aria-labelledby="publicar-termos">
      <div>
        <h2 id="publicar-termos" className="text-lg font-semibold">
          Publicar a versão {proxima}
        </h2>
        <p className="text-sm text-muted-foreground">
          Só com o texto aprovado pela dona do Brizu e pelo advogado. Depois de publicada, ela não
          muda nem sai: uma correção é outra versão.
        </p>
      </div>
      <Card className="grid gap-4 p-4 sm:p-5">
        <div className="grid gap-1.5">
          <Label htmlFor="termos-quando">Passa a valer em (horário de Brasília)</Label>
          <Input
            id="termos-quando"
            type="datetime-local"
            className="min-h-11 sm:max-w-xs"
            value={quando}
            onChange={(e) => setQuando(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="termos-resumo">O que mudou, em uma ou duas frases</Label>
          <Textarea
            id="termos-resumo"
            rows={2}
            maxLength={2000}
            value={resumo}
            onChange={(e) => setResumo(e.target.value)}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="termos-texto">Texto inteiro</Label>
          <Textarea
            id="termos-texto"
            rows={16}
            value={texto}
            onChange={(e) => setTexto(e.target.value)}
            aria-describedby="termos-texto-ajuda"
          />
          <p id="termos-texto-ajuda" className="text-xs text-muted-foreground">
            Uma linha que começa com ## vira título. Uma linha em branco separa os parágrafos.
          </p>
        </div>
        <div className="flex min-h-11 items-center gap-3">
          <Checkbox
            id="termos-exige"
            checked={exige}
            disabled={clausula}
            onCheckedChange={(sim) => setExige(sim === true)}
          />
          <Label
            htmlFor="termos-exige"
            className="flex min-h-11 items-center font-normal leading-snug"
          >
            Pedir o aceite de novo a todas as pessoas
          </Label>
        </div>
        <div className="flex min-h-11 items-center gap-3">
          <Checkbox
            id="termos-clausula"
            checked={clausula}
            onCheckedChange={(sim) => {
              setClausula(sim === true);
              // cláusula que mexe no dinheiro da dona nunca entra calada: o banco também recusa
              if (sim === true) setExige(true);
            }}
          />
          <Label
            htmlFor="termos-clausula"
            className="flex min-h-11 items-center font-normal leading-snug"
          >
            Este texto traz a cláusula da contestação de cartão
          </Label>
        </div>
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">
            Ver como vai aparecer
          </summary>
          <div className="texto-de-leitura">
            <TextoDosTermos texto={texto} />
          </div>
        </details>
        {falta && (
          <p id="termos-falta" className="text-sm text-muted-foreground">
            {falta}
          </p>
        )}
        <Button
          className="min-h-11 justify-self-start"
          disabled={falta !== null}
          aria-describedby={falta ? "termos-falta" : undefined}
          onClick={() => setConferindo(true)}
        >
          Publicar
        </Button>
      </Card>
      <ConfirmarAcao
        aberto={conferindo}
        onFechar={() => setConferindo(false)}
        titulo={`Publicar a versão ${proxima} dos termos?`}
        descricao={
          quando
            ? `Ela vale a partir de ${formatQuando(campoParaInstante(quando, FUSO_PLATAFORMA), FUSO_PLATAFORMA)} (horário de Brasília) e ${exige ? "pede o aceite de novo a todas as pessoas" : "não pede aceite novo"}. ${clausula ? "Está marcada como a que traz a cláusula da contestação de cartão. " : ""}Não dá para apagar nem corrigir depois.`
            : ""
        }
        rotuloConfirmar="Publicar"
        rotuloCancelar="Voltar"
        onConfirmar={publicar}
      />
    </section>
  );
}

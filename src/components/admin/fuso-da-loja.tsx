import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { mesmoRelogio, nomeDoFuso, relogiosParaEscolher } from "@/lib/loja/fuso-da-loja";
import { horarioNaLoja } from "@/lib/shop-clock";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

export type RespostaDoFuso = { escolhido: string | null; confirmadoEm: string | null };

/**
 * "Agora são 14:32 aí na loja?": a dona confirma o relógio da loja sem precisar saber o que é fuso.
 * A sugestão vem do município (brizu_municipios.fuso); a resposta é gravada na hora por
 * brizu_confirmar_fuso_da_loja (só a dona ou a administradora). Resposta com relógio diferente do
 * que está em uso fica guardada, e a tela diz que a agenda ainda mostra o outro.
 */
export function FusoDaLoja({
  shopId,
  codigoIbge,
  emUso,
  resposta,
  onResposta,
}: {
  shopId: string;
  codigoIbge: number | null;
  /** shops.timezone: o relógio que a agenda usa hoje. */
  emUso: string;
  resposta: RespostaDoFuso;
  onResposta: (resposta: RespostaDoFuso) => void;
}) {
  const doRamo = useTextoDoRamo();
  const id = useId();
  const [agora, setAgora] = useState(() => new Date());
  const [doMunicipio, setDoMunicipio] = useState<{ codigo: number; fuso: string } | null>(null);
  const [falhouMunicipio, setFalhouMunicipio] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  /** null: mostra a pergunta ou a resposta; "outra": disse que não; "corrigir": reabriu a escolha. */
  const [lista, setLista] = useState<"outra" | "corrigir" | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  // o relógio da pergunta anda: parado, viraria uma pergunta errada em um minuto
  useEffect(() => {
    const t = setInterval(() => setAgora(new Date()), 10_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    setLista(null);
    setErro(null);
    setFalhouMunicipio(false);
    if (!codigoIbge) return;
    let cancelado = false;
    void (async () => {
      const { data, error } = await supabase
        .from("brizu_municipios")
        .select("fuso")
        .eq("codigo_ibge", codigoIbge)
        .maybeSingle();
      if (cancelado) return;
      if (error || !data) setFalhouMunicipio(true);
      else setDoMunicipio({ codigo: codigoIbge, fuso: data.fuso });
    })();
    return () => {
      cancelado = true;
    };
  }, [shopId, codigoIbge, tentativa]);

  async function responder(fuso: string) {
    setSalvando(true);
    setErro(null);
    const { data, error } = await supabase.rpc("brizu_confirmar_fuso_da_loja", {
      _shop_id: shopId,
      _fuso: fuso,
    });
    setSalvando(false);
    if (error) {
      setErro(mensagemDeErroParaTela(error, "Não foi possível guardar a resposta. Tente de novo."));
      return;
    }
    setLista(null);
    onResposta({ escolhido: fuso, confirmadoEm: data });
  }

  // sem município definido, a pergunta parte do relógio em uso
  const sugerido = !codigoIbge
    ? emUso
    : doMunicipio?.codigo === codigoIbge
      ? doMunicipio.fuso
      : null;

  if (resposta.escolhido && !lista) {
    return (
      <div className="space-y-1 text-sm" data-testid="fuso-respondido">
        <p>
          Relógio do estabelecimento:{" "}
          <span className="font-medium tabular-nums">
            {horarioNaLoja(agora, resposta.escolhido)}
          </span>
          , {nomeDoFuso(resposta.escolhido)}.
        </p>
        {!resposta.confirmadoEm && (
          <p role="status" className="text-status-aviso-fg">
            Sua resposta está guardada, mas a agenda ainda usa o {nomeDoFuso(emUso)}.
          </p>
        )}
        <Button
          type="button"
          variant="link"
          className="h-auto min-h-10 any-pointer-coarse:min-h-11 p-0"
          onClick={() => setLista("corrigir")}
        >
          Corrigir o relógio
        </Button>
      </div>
    );
  }

  if (!sugerido) {
    if (falhouMunicipio) {
      return (
        <AvisoDeErro
          mensagem="Não foi possível conferir o relógio da sua cidade."
          onTentar={() => setTentativa((t) => t + 1)}
        />
      );
    }
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Conferindo o relógio da sua cidade…
      </p>
    );
  }

  const opcoes = relogiosParaEscolher(sugerido, agora).filter(
    (fuso) => lista !== "outra" || !mesmoRelogio(fuso, sugerido, agora),
  );

  return (
    <div role="group" aria-labelledby={`${id}-pergunta`} className="space-y-3">
      <div className="space-y-1">
        <p id={`${id}-pergunta`} className="text-base font-medium">
          {lista ? (
            "Que horas são agora no estabelecimento?"
          ) : (
            <>
              Agora são <span className="tabular-nums">{horarioNaLoja(agora, sugerido)}</span> aí no
              estabelecimento?
            </>
          )}
        </p>
        <p className="text-sm text-muted-foreground">
          {doRamo("É por este relógio que os clientes vão marcar horário.")}
        </p>
      </div>
      {lista ? (
        <div className="grid gap-2">
          {opcoes.map((fuso) => (
            <Button
              key={fuso}
              type="button"
              variant="outline"
              className="h-auto min-h-11 justify-start gap-3 whitespace-normal text-left"
              disabled={salvando}
              onClick={() => void responder(fuso)}
            >
              <span className="font-semibold tabular-nums">{horarioNaLoja(agora, fuso)}</span>
              <span className="font-normal">{nomeDoFuso(fuso)}</span>
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 justify-self-start"
            disabled={salvando}
            onClick={() => setLista(null)}
          >
            Voltar
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            className="min-h-11"
            disabled={salvando}
            onClick={() => void responder(sugerido)}
          >
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            Sim, é essa hora
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={salvando}
            onClick={() => setLista("outra")}
          >
            Não, é outra hora
          </Button>
        </div>
      )}
      {erro && (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      )}
    </div>
  );
}

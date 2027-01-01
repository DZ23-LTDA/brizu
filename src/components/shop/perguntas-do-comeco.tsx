import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/infra/logger";
import { PERGUNTAS_DO_COMECO, type Respostas } from "@/lib/loja/comece-por-aqui";

/** A resposta só ordena o painel: passado este tempo, a pessoa segue sem ela. */
export const ESPERA_MAXIMA_MS = 4000;

/** Três perguntas puláveis, depois que o estabelecimento já existe. Nada aqui segura a pessoa. */
export function PerguntasDoComeco({ shopId, aoSeguir }: { shopId: string; aoSeguir: () => void }) {
  const [respostas, setRespostas] = useState<Respostas>({});
  const [salvando, setSalvando] = useState(false);

  async function continuar() {
    setSalvando(true);
    if (Object.keys(respostas).length > 0) {
      const gravar = async () => {
        const { error } = await supabase.rpc("brizu_responder_cadastro", {
          _shop_id: shopId,
          _agenda: respostas.agenda ?? null,
          _problema: respostas.problema ?? null,
          _pessoas: respostas.pessoas ?? null,
        });
        if (error) logger.warn("comecar_respostas_nao_gravadas", { codigo: error.code });
      };
      await Promise.race([
        gravar().catch(() => logger.warn("comecar_respostas_nao_gravadas", { codigo: "excecao" })),
        new Promise((fim) => setTimeout(fim, ESPERA_MAXIMA_MS)),
      ]);
    }
    aoSeguir();
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md space-y-5 p-6">
        <div>
          <h1 className="titulo-subsecao">Seu estabelecimento foi criado</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Três perguntas rápidas para mostrar primeiro o que importa para você. Pode pular.
          </p>
        </div>
        {PERGUNTAS_DO_COMECO.map(({ chave, pergunta, opcoes }) => (
          <fieldset key={chave}>
            <legend className="text-sm font-semibold">{pergunta}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {opcoes.map(([valor, rotulo]) => (
                <label
                  key={valor}
                  className="flex min-h-11 cursor-pointer items-center rounded-full border border-input px-4 text-sm has-[:checked]:border-gold-ink has-[:checked]:bg-gold/10 has-[:checked]:font-semibold has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
                >
                  <input
                    type="radio"
                    className="sr-only"
                    name={chave}
                    value={valor}
                    checked={respostas[chave] === valor}
                    onChange={() => setRespostas((r) => ({ ...r, [chave]: valor }))}
                  />
                  {rotulo}
                </label>
              ))}
            </div>
          </fieldset>
        ))}
        <div className="flex gap-3">
          <Button type="button" variant="outline" className="h-11 flex-1" onClick={aoSeguir}>
            Pular
          </Button>
          <Button type="button" className="h-11 flex-1" onClick={continuar} disabled={salvando}>
            {salvando ? "Salvando…" : "Continuar"}
          </Button>
        </div>
      </Card>
    </main>
  );
}

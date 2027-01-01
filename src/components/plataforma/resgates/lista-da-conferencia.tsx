import { useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { chamar, MINIMO_DA_LISTA } from "@/components/plataforma/resgates/dados";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export function ListaDaConferencia({
  lista,
  onGravou,
}: {
  lista: string[];
  onGravou: (lista: string[]) => void;
}) {
  const [texto, setTexto] = useState(lista.join("\n"));
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const itens = texto
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const faltam = MINIMO_DA_LISTA - itens.length;

  async function gravar(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      await chamar(supabase.rpc("brizu_gravar_lista_do_resgate", { _itens: itens }));
      onGravou(itens);
      toast.success("Lista gravada.");
    } catch (falha) {
      setErro(mensagemDeErroParaTela(falha));
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section className="space-y-3" aria-labelledby="lista-da-conferencia">
      <div>
        <h2 id="lista-da-conferencia" className="text-lg font-semibold">
          O que conferir antes de aprovar
        </h2>
        <p className="text-sm text-muted-foreground">
          Decida esta lista com o advogado. Com menos de três itens, nenhum pedido é aprovado.
          Mudanças ficam registradas e valem para as próximas aprovações.
        </p>
      </div>
      <Card className="p-4 sm:p-5">
        <form className="space-y-3" onSubmit={gravar}>
          <div className="grid gap-1.5">
            <Label htmlFor="lista-itens">Um item por linha, de 3 a 20</Label>
            <Textarea
              id="lista-itens"
              rows={5}
              value={texto}
              onChange={(e) => setTexto(e.target.value)}
              aria-invalid={erro ? true : undefined}
              aria-describedby={erro ? "lista-faltam lista-erro" : "lista-faltam"}
            />
            <p id="lista-faltam" className="text-xs text-muted-foreground">
              {faltam > 0
                ? `${itens.length === 0 ? "Nenhum item" : itens.length === 1 ? "1 item" : `${itens.length} itens`}: ${faltam === 1 ? "falta 1" : `faltam ${faltam}`}.`
                : `${itens.length} itens. Nunca peça foto de documento, senha nem código.`}
            </p>
          </div>
          {erro && (
            <p id="lista-erro" role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}
          <Button
            type="submit"
            variant="outline"
            className="min-h-11"
            disabled={ocupado || faltam > 0}
          >
            {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
            Gravar a lista
          </Button>
        </form>
      </Card>
    </section>
  );
}

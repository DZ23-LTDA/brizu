import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  LIMITES_DE_FALTAS,
  mudarRegraDeFaltas,
  regraDeFaltas,
  type RegraDeFaltas,
} from "@/lib/clientes/marcacao-da-ficha";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/** Dona e sócia mudam; administração e gerência leem. Vem desligada. */
export function RegraDeFaltasCard({ shopId }: { shopId: string }) {
  const id = useId();
  const qc = useQueryClient();
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const chave = ["regra-de-faltas", shopId];
  const regra = useQuery({ queryKey: chave, queryFn: () => regraDeFaltas(shopId) });
  if (regra.isError) {
    return (
      <Card className="space-y-3 p-6 text-sm" role="alert">
        <p>Não deu para carregar a regra de faltas.</p>
        <Button type="button" variant="outline" onClick={() => void regra.refetch()}>
          Tentar de novo
        </Button>
      </Card>
    );
  }
  const r = regra.data;
  if (!r) return null;

  async function gravar(nova: Pick<RegraDeFaltas, "ligada" | "limite">) {
    setGravando(true);
    setErro(null);
    try {
      qc.setQueryData(chave, await mudarRegraDeFaltas(shopId, nova));
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, "Não deu para gravar a regra de faltas. Tente de novo."));
    } finally {
      setGravando(false);
    }
  }

  return (
    <Card className="space-y-4 p-6 text-sm">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 id={`${id}-titulo`} className="text-base font-semibold">
            Quem falta só marca sozinho pagando on-line
          </h2>
          <p className="text-muted-foreground">
            Conta as faltas dos últimos 6 meses. Falta desfeita pela equipe não conta.
          </p>
        </div>
        <Switch
          aria-labelledby={`${id}-titulo`}
          checked={r.ligada}
          disabled={!r.pode_mudar || gravando}
          onCheckedChange={(ligada) => void gravar({ ligada, limite: r.limite })}
        />
      </div>
      <label className="grid gap-1.5 sm:max-w-xs">
        A partir de quantas faltas
        <select
          className="h-11 rounded-md border border-input bg-background px-3"
          value={r.limite}
          disabled={!r.pode_mudar || gravando}
          onChange={(e) => void gravar({ ligada: r.ligada, limite: Number(e.target.value) })}
        >
          {LIMITES_DE_FALTAS.map((n) => (
            <option key={n} value={n}>
              {n === 1 ? "1 falta" : `${n} faltas`}
            </option>
          ))}
        </select>
      </label>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>Se você cobra on-line na página, a pessoa marca e paga como todo mundo.</li>
        <li>
          Se não cobra, a página pede para ela falar com você, sem citar as faltas. No WhatsApp, a
          Sofia passa a conversa para a equipe.
        </li>
        <li>A equipe sempre pode marcar pela agenda, e a gerência libera a pessoa na ficha.</li>
        <li>
          A conta é por telefone: não segura quem usa vários números. Para isso, cobre um sinal de
          todos.
        </li>
      </ul>
      {!r.pode_mudar && <p>Só a dona e a sócia mudam esta regra.</p>}
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
    </Card>
  );
}

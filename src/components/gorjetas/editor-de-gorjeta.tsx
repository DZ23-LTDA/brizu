import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import type { Formas } from "@/lib/financeiro/formas-de-pagamento";
import { FORMAS_DO_BALCAO } from "@/lib/financeiro/formas-de-pagamento";
import {
  frasesDoTotalComGorjeta,
  gorjetasDasPartes,
  TEXTOS_DA_GORJETA,
  type ParteDaGorjeta,
} from "@/lib/financeiro/gorjetas";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

/** A gorjeta no fechamento: começa sem nenhuma linha, e nenhum valor é sugerido. Uma linha por profissional. */
export function EditorDeGorjeta({
  shopId,
  profissional,
  forma,
  partes,
  onPartes,
  venda,
  disabled,
}: {
  shopId: string;
  /** quem atendeu: já vem escolhido na primeira linha */
  profissional: string | null;
  /** a forma escolhida para a conta */
  forma: string;
  partes: ParteDaGorjeta[];
  onPartes: (partes: ParteDaGorjeta[]) => void;
  /** centavos da conta por forma; nulo quando a tela não sabe */
  venda: Formas | null;
  disabled: boolean;
}) {
  const equipe = useQuery({
    enabled: partes.length > 0,
    queryKey: ["profissionais-da-gorjeta", shopId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("professionals")
        .select("id,name")
        .eq("shop_id", shopId)
        .eq("active", true)
        .order("name");
      if (error) throw error;
      return data;
    },
  });
  const mudar = (i: number, muda: Partial<ParteDaGorjeta>) =>
    onPartes(partes.map((p, n) => (n === i ? { ...p, ...muda } : p)));
  const lidas = gorjetasDasPartes(partes);

  return (
    <div className="space-y-3">
      {partes.length > 0 ? (
        <>
          <p className="text-xs text-muted-foreground">{TEXTOS_DA_GORJETA.naMao}</p>
          {equipe.isError ? (
            <AvisoDeErro
              mensagem="Não foi possível carregar os profissionais."
              onTentar={() => void equipe.refetch()}
              tentando={equipe.isFetching}
            />
          ) : null}
        </>
      ) : null}
      {partes.map((p, i) => (
        <div
          key={i}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <div className="col-span-3 md:col-span-1">
            <Select
              value={p.profissional}
              onValueChange={(v) => mudar(i, { profissional: v })}
              disabled={disabled}
            >
              <SelectTrigger aria-label={`De quem é a gorjeta ${i + 1}`}>
                <SelectValue placeholder="Profissional…" />
              </SelectTrigger>
              <SelectContent>
                {(equipe.data ?? []).map((q) => (
                  <SelectItem key={q.id} value={q.id}>
                    {q.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Select value={p.forma} onValueChange={(v) => mudar(i, { forma: v })} disabled={disabled}>
            <SelectTrigger aria-label={`Forma da gorjeta ${i + 1}`}>
              <SelectValue placeholder="Forma…" />
            </SelectTrigger>
            <SelectContent>
              {FORMAS_DO_BALCAO.map((f) => (
                <SelectItem key={f} value={f}>
                  {rotuloMetodoPagamento(f)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div>
            <CampoDeReais
              id={`gorjeta-valor-${i}`}
              aria-label={`Valor da gorjeta ${i + 1} (R$)`}
              placeholder="R$"
              value={p.valor}
              onValueChange={(valor) => mudar(i, { valor })}
              disabled={disabled}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Tirar a gorjeta ${i + 1}`}
            disabled={disabled}
            onClick={() => onPartes(partes.filter((_, n) => n !== i))}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled || partes.length >= 20}
        onClick={() =>
          onPartes([
            ...partes,
            { profissional: partes.length === 0 ? (profissional ?? "") : "", forma, valor: "" },
          ])
        }
      >
        <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
        {partes.length === 0 ? "Registrar gorjeta" : "Outro profissional"}
      </Button>
      {"gorjetas" in lidas && lidas.gorjetas.length > 0 ? (
        <div role="status" className="space-y-1 text-sm tabular-nums">
          {frasesDoTotalComGorjeta(venda, lidas.gorjetas).map((frase) => (
            <p key={frase}>{frase}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

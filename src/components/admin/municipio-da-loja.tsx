import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

type Municipio = { codigo_ibge: number; nome: string };

/**
 * Município da loja na lista oficial do IBGE (migração 20261124002730): é por
 * ele que a loja recebe os feriados da cidade e do estado.
 *
 * O banco preenche o código sozinho só quando cidade e UF casam com um único
 * município; senão deixa vazio, e aqui a dona escolhe. Nunca se adivinha.
 */
export function MunicipioDaLoja({
  uf,
  cidade,
  codigoIbge,
  onEscolher,
  onTrocar,
}: {
  uf: string;
  cidade: string;
  codigoIbge: number | null;
  onEscolher: (codigo: number, nome: string) => void;
  /** Volta a pedir a escolha (o código sai do formulário até escolher outro). */
  onTrocar: () => void;
}) {
  const id = useId();
  const ufValida = /^[A-Z]{2}$/.test(uf);
  const [lista, setLista] = useState<Municipio[] | null>(null);
  const [erro, setErro] = useState(false);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (codigoIbge || !ufValida) {
      setLista(null);
      setErro(false);
      return;
    }
    let cancelado = false;
    setLista(null);
    setErro(false);
    void (async () => {
      const { data, error } = await supabase
        .from("brizu_municipios")
        .select("codigo_ibge, nome")
        .eq("uf", uf)
        .order("nome", { ascending: true });
      if (cancelado) return;
      if (error) {
        setErro(true);
        return;
      }
      setLista(data ?? []);
    })();
    return () => {
      cancelado = true;
    };
  }, [uf, ufValida, codigoIbge, tentativa]);

  if (codigoIbge) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span data-testid="municipio-definido">
          Município para os feriados: {cidade}/{uf}.
        </span>
        <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={onTrocar}>
          Trocar município
        </Button>
      </div>
    );
  }

  if (!ufValida) {
    return (
      <p className="text-xs text-muted-foreground">
        Preencha o estado (UF) para escolher o município dos feriados.
      </p>
    );
  }

  if (erro) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        Não foi possível carregar a lista de municípios.
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setTentativa((t) => t + 1)}
        >
          Tentar de novo
        </Button>
      </div>
    );
  }

  if (!lista) {
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> Carregando os municípios de {uf}…
      </p>
    );
  }

  if (lista.length === 0) {
    return (
      <p role="alert" className="text-xs text-destructive">
        Não há municípios para a UF {uf}. Confira o estado.
      </p>
    );
  }

  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>Município (para os feriados da cidade e do estado)</Label>
      <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
        Escolha o município do estabelecimento na lista oficial do IBGE: é por ele que vêm os
        feriados da cidade e do estado.
        {cidade.trim() ? ` Cidade digitada: "${cidade.trim()}".` : ""}
      </p>
      <select
        id={id}
        aria-describedby={`${id}-ajuda`}
        value=""
        onChange={(e) => {
          const codigo = Number(e.target.value);
          const m = lista.find((x) => x.codigo_ibge === codigo);
          if (m) onEscolher(m.codigo_ibge, m.nome);
        }}
        className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
      >
        <option value="" disabled>
          Escolha o município
        </option>
        {lista.map((m) => (
          <option key={m.codigo_ibge} value={m.codigo_ibge}>
            {m.nome}
          </option>
        ))}
      </select>
    </div>
  );
}

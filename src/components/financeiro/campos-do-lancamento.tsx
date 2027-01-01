import { useId } from "react";

import { CampoDeReais } from "@/components/campo-de-reais";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { CamposDoLancamento } from "@/lib/financeiro/campos-do-lancamento";
import {
  FORMAS_DO_LANCAMENTO,
  type FormaDoLancamento,
  type TipoDoLancamento,
} from "@/lib/financeiro/lancamentos";
import { rotuloMetodoPagamento } from "@/lib/financeiro/metodo-pagamento";

export type CategoriaDoLivro = { id: string; name: string; kind: string };

const SEM_CATEGORIA = "sem-categoria";

export function CamposDoLancamentoForm({
  tipo,
  campos,
  onMudar,
  categorias,
  hoje,
  soCategoriaEDescricao = false,
}: {
  tipo: TipoDoLancamento;
  campos: CamposDoLancamento;
  onMudar: (mudanca: Partial<CamposDoLancamento>) => void;
  categorias: CategoriaDoLivro[];
  hoje: string;
  soCategoriaEDescricao?: boolean;
}) {
  const id = useId();
  return (
    <>
      <div>
        <Label htmlFor={`${id}-valor`}>Valor (R$)</Label>
        <CampoDeReais
          id={`${id}-valor`}
          value={campos.valor}
          onValueChange={(valor) => onMudar({ valor })}
          disabled={soCategoriaEDescricao}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-dia`}>Data</Label>
        <Input
          id={`${id}-dia`}
          type="date"
          max={hoje}
          value={campos.dia}
          onChange={(e) => onMudar({ dia: e.target.value })}
          disabled={soCategoriaEDescricao}
        />
      </div>
      <div>
        <Label htmlFor={`${id}-forma`}>Forma</Label>
        <Select
          value={campos.forma}
          onValueChange={(forma) => onMudar({ forma: forma as FormaDoLancamento })}
          disabled={soCategoriaEDescricao}
        >
          <SelectTrigger id={`${id}-forma`}>
            <SelectValue placeholder="Escolha" />
          </SelectTrigger>
          <SelectContent>
            {FORMAS_DO_LANCAMENTO.map((f) => (
              <SelectItem key={f} value={f}>
                {rotuloMetodoPagamento(f)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-categoria`}>Categoria</Label>
        <Select
          value={campos.categoria || SEM_CATEGORIA}
          onValueChange={(c) => onMudar({ categoria: c === SEM_CATEGORIA ? "" : c })}
        >
          <SelectTrigger id={`${id}-categoria`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SEM_CATEGORIA}>Sem categoria</SelectItem>
            {categorias
              .filter((c) => c.kind === tipo)
              .map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </div>
      <div>
        <Label htmlFor={`${id}-descricao`}>Descrição</Label>
        <Input
          id={`${id}-descricao`}
          maxLength={300}
          value={campos.descricao}
          onChange={(e) => onMudar({ descricao: e.target.value })}
        />
      </div>
    </>
  );
}

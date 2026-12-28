import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FORMAS_DE_PAGAMENTO_DO_PACOTE,
  rotuloMetodoPagamento,
  type FormaDePagamentoDoPacote,
} from "@/lib/financeiro/metodo-pagamento";

export function FormaDePagamento({
  id,
  rotulo,
  valor,
  onEscolher,
}: {
  id: string;
  rotulo: string;
  valor: FormaDePagamentoDoPacote | "";
  onEscolher: (forma: FormaDePagamentoDoPacote) => void;
}) {
  return (
    <div>
      <Label htmlFor={id}>{rotulo}</Label>
      <Select value={valor} onValueChange={(v) => onEscolher(v as FormaDePagamentoDoPacote)}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="Selecione" />
        </SelectTrigger>
        <SelectContent>
          {FORMAS_DE_PAGAMENTO_DO_PACOTE.map((m) => (
            <SelectItem key={m} value={m}>
              {rotuloMetodoPagamento(m)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {valor === "cash" && (
        <p className="mt-1 text-xs text-muted-foreground">Em dinheiro, passa pelo caixa aberto.</p>
      )}
    </div>
  );
}

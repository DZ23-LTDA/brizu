import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import {
  CamposDoLancamentoForm,
  type CategoriaDoLivro,
} from "@/components/financeiro/campos-do-lancamento";
import { SimOuNao } from "@/components/financeiro/sim-ou-nao";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { lerCampos, type CamposDoLancamento } from "@/lib/financeiro/campos-do-lancamento";
import { useChaveDoPedido } from "@/lib/financeiro/chave-do-pedido";
import { lancar, type TipoDoLancamento } from "@/lib/financeiro/lancamentos";
import { hojeNaLoja } from "@/lib/shop-clock";

const VAZIO = { valor: "", forma: "", categoria: "", descricao: "" } as const;

export function NovoLancamento({
  loja,
  categorias,
  onLancou,
}: {
  loja: { id: string; timezone: string };
  categorias: CategoriaDoLivro[];
  /** o dia do que foi lançado, para a tela mostrar o mês dele; nulo = sem resposta, só reler */
  onLancou: (dia: string | null) => void;
}) {
  const hoje = hojeNaLoja(new Date(), loja.timezone);
  const [tipo, setTipo] = useState<TipoDoLancamento>("income");
  // dia nulo = hoje: a tela aberta desde ontem não lança com a data de ontem
  const [campos, setCampos] = useState<Omit<CamposDoLancamento, "dia"> & { dia: string | null }>({
    ...VAZIO,
    dia: null,
  });
  const [caixa, setCaixa] = useState<boolean | null>(null);
  const [lancando, setLancando] = useState(false);
  const { chaveDe, feito } = useChaveDoPedido();

  const comDia = { ...campos, dia: campos.dia ?? hoje };
  // só o dinheiro de hoje pode ter passado pela gaveta aberta
  const podeSerDoCaixa = comDia.forma === "cash" && comDia.dia === hoje;
  const pergunta = tipo === "expense" ? "Saiu do caixa?" : "Entrou no caixa?";

  async function enviar() {
    const dados = lerCampos(comDia, hoje);
    if (typeof dados === "string") return void toast.error(dados);
    if (podeSerDoCaixa && caixa === null) {
      return void toast.error(
        tipo === "expense"
          ? "Diga se o dinheiro saiu do caixa."
          : "Diga se o dinheiro entrou no caixa.",
      );
    }
    const peloCaixa = podeSerDoCaixa && caixa === true;
    setLancando(true);
    const r = await lancar(
      loja.id,
      tipo,
      dados,
      peloCaixa,
      chaveDe([loja.id, tipo, dados, peloCaixa]),
    );
    setLancando(false);
    if (!r.ok) {
      toast.error(r.mensagem);
      if (r.incerto) onLancou(null);
      return;
    }
    feito();
    toast.success("Lançamento criado");
    setCampos({ ...VAZIO, dia: null });
    setCaixa(null);
    onLancou(dados.dia);
  }

  return (
    <Card className="p-4">
      {/* sem a validação do navegador: a mensagem é a nossa, e a mesma em todo aparelho */}
      <form
        noValidate
        className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!lancando) void enviar();
        }}
      >
        <div>
          <Label htmlFor="lancamento-tipo">Tipo</Label>
          <Select
            value={tipo}
            onValueChange={(v: TipoDoLancamento) => {
              setTipo(v);
              setCampos({ ...campos, categoria: "" });
              setCaixa(null);
            }}
          >
            <SelectTrigger id="lancamento-tipo">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="income">Receita</SelectItem>
              <SelectItem value="expense">Despesa</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <CamposDoLancamentoForm
          tipo={tipo}
          campos={comDia}
          onMudar={(m) => setCampos({ ...campos, ...m })}
          categorias={categorias}
          hoje={hoje}
        />
        {podeSerDoCaixa && <SimOuNao pergunta={pergunta} valor={caixa} onEscolher={setCaixa} />}
        <Button type="submit" className="min-h-11" disabled={lancando}>
          {lancando ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Plus className="mr-1 h-4 w-4" />
          )}
          Lançar
        </Button>
      </form>
    </Card>
  );
}

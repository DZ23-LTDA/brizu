import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  CamposDoLancamentoForm,
  type CategoriaDoLivro,
} from "@/components/financeiro/campos-do-lancamento";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { lerCampos, type CamposDoLancamento } from "@/lib/financeiro/campos-do-lancamento";
import { formatMoney } from "@/lib/comum/format";
import {
  cancelarLancamento,
  corrigirLancamento,
  ESCREVA_O_MOTIVO,
  SO_CATEGORIA_E_DESCRICAO,
  type FormaDoLancamento,
  type ResultadoDoLancamento,
} from "@/lib/financeiro/lancamentos";
import type { PaginaDeLancamentos } from "@/lib/financeiro/livro-do-mes";

type Lancamento = PaginaDeLancamentos["itens"][number];

/** Corrigir ou cancelar um lançamento manual. O motivo é obrigatório e fica no histórico. */
export function MudarLancamento({
  lancamento,
  acao,
  categorias,
  hoje,
  onFechar,
  onMudou,
}: {
  lancamento: Lancamento;
  acao: "corrigir" | "cancelar";
  categorias: CategoriaDoLivro[];
  hoje: string;
  onFechar: () => void;
  onMudou: () => void;
}) {
  const cancela = acao === "cancelar";
  const [campos, setCampos] = useState<CamposDoLancamento>({
    valor: (lancamento.centavos / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2 }),
    dia: lancamento.dia,
    forma: (lancamento.forma as FormaDoLancamento | null) ?? "",
    categoria: lancamento.categoria_id ?? "",
    descricao: lancamento.descricao ?? "",
  });
  const [motivo, setMotivo] = useState("");
  const [salvando, setSalvando] = useState(false);
  const caixaFechou = lancamento.caixa === "closed";

  async function salvar() {
    const dados = lerCampos(campos, hoje);
    if (!cancela && typeof dados === "string") return void toast.error(dados);
    if (!motivo.trim()) return void toast.error(ESCREVA_O_MOTIVO);
    setSalvando(true);
    const r: ResultadoDoLancamento =
      cancela || typeof dados === "string"
        ? await cancelarLancamento(lancamento.id, motivo)
        : await corrigirLancamento(lancamento.id, dados, motivo);
    setSalvando(false);
    if (!r.ok) {
      toast.error(r.mensagem);
      // sem resposta, o banco pode ter gravado: a lista relida mostra como ficou
      if (r.incerto) {
        onFechar();
        onMudou();
      }
      return;
    }
    toast.success(cancela ? "Lançamento cancelado" : "Lançamento corrigido");
    onFechar();
    onMudou();
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent>
        <form
          noValidate
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!salvando) void salvar();
          }}
        >
          <DialogHeader>
            <DialogTitle>{cancela ? "Cancelar lançamento" : "Corrigir lançamento"}</DialogTitle>
            <DialogDescription>
              {cancela
                ? `${lancamento.descricao || lancamento.categoria || "Sem descrição"}, ${formatMoney(lancamento.centavos / 100)}. Ele sai dos totais e fica em Corrigidos e cancelados, com o motivo.`
                : caixaFechou
                  ? SO_CATEGORIA_E_DESCRICAO
                  : "O valor de antes e o motivo ficam em Corrigidos e cancelados."}
            </DialogDescription>
          </DialogHeader>
          {!cancela && (
            <CamposDoLancamentoForm
              tipo={lancamento.tipo}
              campos={campos}
              onMudar={(m) => setCampos({ ...campos, ...m })}
              categorias={categorias}
              hoje={hoje}
              soCategoriaEDescricao={caixaFechou}
            />
          )}
          <div>
            <Label htmlFor="lancamento-motivo">Motivo</Label>
            <Input
              id="lancamento-motivo"
              maxLength={300}
              value={motivo}
              onChange={(e) => setMotivo(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onFechar} disabled={salvando}>
              Voltar
            </Button>
            <Button type="submit" variant={cancela ? "destructive" : "default"} disabled={salvando}>
              {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {cancela ? "Cancelar lançamento" : "Salvar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

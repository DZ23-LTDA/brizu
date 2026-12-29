import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { FormaDePagamento } from "@/components/clube/forma-de-pagamento";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useBuscaDeClientes } from "@/hooks/use-busca-de-clientes";
import { chaveDoEnvioGuardada, esquecerChaveDoEnvio } from "@/lib/comum/chave-de-idempotencia";
import { formatCents } from "@/lib/comum/format";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import {
  CICLO,
  incluirNoClube,
  textoDosBeneficios,
  type PlanoDoClube,
} from "@/lib/financeiro/clube";
import type { FormaDePagamentoDoPacote } from "@/lib/financeiro/metodo-pagamento";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/** Entrar no clube é pagar o primeiro período. */
export function IncluirNoClube({
  loja,
  planos,
  onFechar,
  onMudou,
}: {
  loja: string;
  planos: PlanoDoClube[];
  onFechar: () => void;
  onMudou: () => void;
}) {
  const doRamo = useTextoDoRamo();
  const [releitura, setReleitura] = useState(0);
  const busca = useBuscaDeClientes(true, loja, releitura);
  const [cliente, setCliente] = useState<{ id: string; name: string } | null>(null);
  const [plano, setPlano] = useState(planos.length === 1 ? planos[0]!.id : "");
  const [forma, setForma] = useState<FormaDePagamentoDoPacote | "">("");
  const [salvando, setSalvando] = useState(false);
  const escolhido = planos.find((p) => p.id === plano);

  async function incluir() {
    if (!cliente || !escolhido || !forma || salvando) return;
    // a mesma chave até o servidor responder: repetir depois de uma resposta perdida não recebe de novo
    const nome = `brizu:clube-incluir:${loja}`;
    setSalvando(true);
    try {
      const r = await incluirNoClube({
        loja,
        cliente: cliente.id,
        plano,
        forma,
        pedido: chaveDoEnvioGuardada(nome, JSON.stringify([cliente.id, plano, forma])),
      });
      esquecerChaveDoEnvio(nome);
      if (!r.ok) {
        toast.error(r.aviso);
        setSalvando(false);
        return;
      }
      toast.success(`${cliente.name} entrou no clube. O pagamento está no financeiro.`);
      onMudou();
      onFechar();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e));
      setSalvando(false);
    }
  }

  return (
    <Dialog open onOpenChange={(aberto) => !aberto && !salvando && onFechar()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Incluir no clube</DialogTitle>
          <DialogDescription>
            {doRamo(
              "Combine e receba com o cliente antes. Ao confirmar, o primeiro período fica pago e o benefício já vale hoje.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>{doRamo("Cliente")}</Label>
            {busca.erro && (
              <AvisoDeErro
                mensagem={doRamo("Não foi possível buscar os clientes.")}
                onTentar={() => setReleitura((n) => n + 1)}
                tentando={busca.lendo}
              />
            )}
            <BuscaDeCliente
              busca={busca}
              escolhido={cliente}
              onEscolher={(c) => setCliente({ id: c.id, name: c.name })}
            />
          </div>
          <div>
            <Label htmlFor="clube-plano">Plano do clube</Label>
            <Select value={plano} onValueChange={setPlano}>
              <SelectTrigger id="clube-plano">
                <SelectValue placeholder="Selecione" />
              </SelectTrigger>
              <SelectContent>
                {planos.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.nome} ({formatCents(p.preco_centavos)} {CICLO[p.ciclo]})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {escolhido && (
              <p className="mt-1 text-sm text-muted-foreground">
                {textoDosBeneficios(escolhido.beneficios)} {CICLO[escolhido.ciclo]}. O que sobrar
                não passa para o período seguinte.
              </p>
            )}
          </div>
          <FormaDePagamento
            id="clube-forma"
            rotulo={doRamo("Como o cliente pagou?")}
            valor={forma}
            onEscolher={setForma}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onFechar} disabled={salvando}>
            Voltar
          </Button>
          <Button
            onClick={() => void incluir()}
            disabled={!cliente || !escolhido || !forma || salvando}
          >
            {salvando && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {escolhido ? `Recebi ${formatCents(escolhido.preco_centavos)}` : "Recebi"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

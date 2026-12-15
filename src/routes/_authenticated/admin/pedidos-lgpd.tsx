/**
 * Painel da loja: pedidos dos clientes para apagar os dados (LGPD art. 18,
 * VI), com o prazo de 15 dias. Só dona, admin e gerente (a função do banco
 * confere a gestão da loja). Nesta fatia a loja só recusa, com motivo; o
 * pedido aberto aparece como recebido, com o prazo, sem botão sem efeito.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useActiveShop } from "@/hooks/use-active-shop";
import { linhaDoPedido, ROTULO } from "@/lib/lgpd/textos-dos-pedidos";
import {
  listarPedidosLgpdDaLoja,
  recusarPedidoLgpd,
  SEM_PERMISSAO,
  type PedidoDaLoja,
} from "@/lib/lgpd/pedidos.functions";

export const Route = createFileRoute("/_authenticated/admin/pedidos-lgpd")({
  component: PedidosLgpdPage,
});

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro" }
  | { tipo: "sem_permissao" }
  | { tipo: "sem_loja" }
  | { tipo: "pronto"; total: number; pedidos: PedidoDaLoja[] };

function PedidosLgpdPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  const listar = useServerFn(listarPedidosLgpdDaLoja);
  const recusar = useServerFn(recusarPedidoLgpd);
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [recusando, setRecusando] = useState<PedidoDaLoja | null>(null);
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);

  const carregar = useCallback(
    async (shopId: string, cancelado: () => boolean = () => false) => {
      setEstado({ tipo: "carregando" });
      try {
        const r = await listar({ data: { shopId } });
        if (!cancelado()) setEstado({ tipo: "pronto", total: r.total, pedidos: r.pedidos });
      } catch (e) {
        if (cancelado()) return;
        setEstado({ tipo: (e as Error).message === SEM_PERMISSAO ? "sem_permissao" : "erro" });
      }
    },
    [listar],
  );

  const shopId = shop?.id ?? null;
  useEffect(() => {
    if (!shopId) {
      setEstado({ tipo: "sem_loja" });
      return;
    }
    let cancelado = false;
    void carregar(shopId, () => cancelado);
    return () => {
      cancelado = true;
    };
  }, [shopId, carregar]);

  const motivoValido = motivo.trim().length >= 10 && motivo.trim().length <= 500;

  async function confirmarRecusa() {
    if (!recusando || !shop || !motivoValido) return;
    setEnviando(true);
    try {
      const situacao = await recusar({ data: { pedidoId: recusando.id, motivo: motivo.trim() } });
      // outra pessoa pode ter respondido, ou o cliente cancelado, entre a tela abrir e o clique
      if (situacao === "recusado")
        toast.success("Recusa registrada. O cliente vê o motivo no app.");
      else
        toast.info(
          "Este pedido já tinha sido respondido ou cancelado; a recusa não foi registrada.",
        );
      setRecusando(null);
      setMotivo("");
      await carregar(shop.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div>
        <h1 className="text-2xl font-semibold">Pedidos LGPD</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Pedidos dos seus clientes para apagar os dados que a loja guarda sobre eles. No Brizu, a
          loja tem 15 dias para responder. Se precisar manter algum dado (por exemplo, por obrigação
          fiscal), recuse explicando o motivo: o cliente vê a resposta no app.
        </p>
      </div>
      <div aria-live="polite">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando pedidos…
          </p>
        )}
        {estado.tipo === "sem_loja" && (
          <Card className="p-5 text-sm text-muted-foreground">
            Escolha uma loja para ver os pedidos LGPD dela.
          </Card>
        )}
        {estado.tipo === "sem_permissao" && (
          <Card className="p-5 text-sm text-muted-foreground">
            Só a dona, o admin ou o gerente da loja veem os pedidos LGPD.
          </Card>
        )}
        {estado.tipo === "erro" && (
          <Card className="space-y-2 p-5 text-sm">
            <p className="text-destructive">Não conseguimos carregar os pedidos agora.</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => shop && void carregar(shop.id)}
            >
              Tentar de novo
            </Button>
          </Card>
        )}
        {estado.tipo === "pronto" && estado.pedidos.length === 0 && (
          <Card className="p-5 text-sm text-muted-foreground">Nenhum pedido até agora.</Card>
        )}
        {estado.tipo === "pronto" && estado.total > estado.pedidos.length && (
          <p className="mb-2 text-xs text-muted-foreground">
            Mostrando {estado.pedidos.length} de {estado.total} pedidos (os abertos primeiro).
          </p>
        )}
        {estado.tipo === "pronto" && estado.pedidos.length > 0 && (
          <ul className="space-y-3">
            {estado.pedidos.map((p) => (
              <li key={p.id}>
                <Card className="space-y-2 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{p.cliente ?? "Cliente sem cadastro"}</p>
                    <Badge variant={p.situacao === "aberto" ? "default" : "secondary"}>
                      {ROTULO[p.situacao]}
                    </Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">{linhaDoPedido(p)}</p>
                  {p.situacao === "aberto" && (
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full sm:w-auto"
                      onClick={() => {
                        setMotivo("");
                        setRecusando(p);
                      }}
                    >
                      Recusar com motivo
                    </Button>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog open={recusando !== null} onOpenChange={(v) => !v && !enviando && setRecusando(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Recusar o pedido de {recusando?.cliente ?? "cliente"}</DialogTitle>
            <DialogDescription>
              Explique por que a loja precisa manter os dados. O cliente vê este texto no app.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="motivo-recusa">Motivo (de 10 a 500 caracteres)</Label>
            <Textarea
              id="motivo-recusa"
              value={motivo}
              maxLength={500}
              onChange={(e) => setMotivo(e.target.value)}
              aria-invalid={motivo.length > 0 && !motivoValido}
            />
            <p className="text-xs text-muted-foreground">{motivo.trim().length}/500</p>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={enviando}
              onClick={() => setRecusando(null)}
            >
              Voltar
            </Button>
            <Button
              type="button"
              className="min-h-11"
              disabled={!motivoValido || enviando}
              aria-busy={enviando}
              onClick={() => void confirmarRecusa()}
            >
              Registrar recusa
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

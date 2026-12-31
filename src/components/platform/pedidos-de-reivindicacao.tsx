import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ramosDaEmpresa } from "@/lib/loja/ramos";
import {
  decidirPedidoDeReivindicacao,
  listarPedidosDeReivindicacao,
  type METODOS_DE_CONFERENCIA,
  type PedidoDeReivindicacao,
} from "@/lib/plataforma/reivindicacoes.functions";

type Metodo = (typeof METODOS_DE_CONFERENCIA)[number];

const METODOS: Record<Metodo, string> = {
  telefone_do_estabelecimento: "Liguei no telefone do estabelecimento",
  documento: "Vi um documento",
  visita: "Visitei o local",
  outro: "De outra forma",
};

const RESULTADOS: Record<string, string> = {
  aprovado: "Aprovado: o estabelecimento passou a ser de quem pediu.",
  recusado: "Pedido recusado. Nada foi concedido.",
  ja_decidido: "Este pedido já tinha sido decidido.",
  nao_existe: "Este pedido não existe mais.",
  ja_reivindicado: "Este estabelecimento já tem dono.",
  indisponivel:
    "Este perfil não pode ser reivindicado agora (fora do catálogo, removido ou bloqueado).",
  conta_nao_confirmada:
    "A conta não pode receber o estabelecimento (e-mail não confirmado, bloqueada ou apagada). Nada foi concedido.",
  sem_ramo: "O pedido não tem ramo escolhido: peça um novo pedido pela página do perfil.",
  slug_conflict: "O endereço do perfil já está em uso. Nada foi concedido.",
};

/** Pedidos de "Reivindicar" esperando a plataforma conferir (20261124003632). */
export function PedidosDeReivindicacao() {
  const listarFn = useServerFn(listarPedidosDeReivindicacao);
  const decidirFn = useServerFn(decidirPedidoDeReivindicacao);
  const cliente = useQueryClient();
  const [aviso, setAviso] = useState("");
  const pedidos = useQuery({
    queryKey: ["pedidos-de-reivindicacao"],
    queryFn: () => listarFn(),
  });
  const decisao = useMutation({
    mutationFn: (v: Parameters<typeof decidirFn>[0]) => decidirFn(v),
    onSuccess: (r) =>
      setAviso(RESULTADOS[r.resultado] ?? "Não foi possível concluir. Nada foi concedido."),
    onError: () => setAviso("Não foi possível gravar a decisão. Tente de novo."),
    onSettled: async () => {
      await Promise.all(
        ["pedidos-de-reivindicacao", "pre-registrations", "pre-registration-metrics"].map((k) =>
          cliente.invalidateQueries({ queryKey: [k] }),
        ),
      );
    },
  });

  return (
    <Card className="space-y-4 p-4">
      <div>
        <h2 className="text-lg font-bold">Pedidos de reivindicação</h2>
        <p className="text-sm text-muted-foreground">
          Confira a relação da pessoa com o estabelecimento antes de aprovar: a aprovação entrega o
          estabelecimento a ela.
        </p>
      </div>
      {aviso ? (
        <p role="status" className="text-sm font-medium">
          {aviso}
        </p>
      ) : null}
      {pedidos.isError ? (
        <AvisoDeErro
          mensagem="Não foi possível ler os pedidos de reivindicação."
          onTentar={() => void pedidos.refetch()}
          tentando={pedidos.isFetching}
        />
      ) : pedidos.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Carregando os pedidos…
        </p>
      ) : pedidos.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum pedido esperando conferência.</p>
      ) : (
        <ul className="space-y-3">
          {pedidos.data.map((p) => (
            <Pedido
              key={p.id}
              pedido={p}
              ocupado={decisao.isPending}
              aoDecidir={(data) => {
                setAviso("");
                decisao.mutate({ data: { pedidoId: p.id, ...data } });
              }}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

function Pedido({
  pedido,
  ocupado,
  aoDecidir,
}: {
  pedido: PedidoDeReivindicacao;
  ocupado: boolean;
  aoDecidir: (d: { decisao: "aprovar" | "recusar"; metodo?: Metodo; motivo: string }) => void;
}) {
  const id = useId();
  const [metodo, setMetodo] = useState<Metodo | "">("");
  const [motivo, setMotivo] = useState("");
  const anotado = motivo.trim();
  const ramos = pedido.ramos?.length
    ? ramosDaEmpresa(pedido.ramos)
        .map((r) => r.descricao)
        .join(", ")
    : "não escolhido";

  return (
    <li aria-labelledby={`${id}-nome`} className="space-y-3 rounded-lg border p-3 text-sm">
      <div>
        <p id={`${id}-nome`} className="font-semibold">
          {pedido.nome}
        </p>
        <p className="text-muted-foreground">
          {[pedido.cidade, pedido.uf].filter(Boolean).join("/") || "Cidade não informada"} ·
          Telefone do estabelecimento: {pedido.telefone ?? "não informado"} ·{" "}
          <a className="underline" href={`/${pedido.slug}`} target="_blank" rel="noreferrer">
            Ver perfil
          </a>
        </p>
        <p className="break-all">
          Quem pediu: {pedido.email ?? "sem e-mail"}
          {pedido.email_confirmado ? "" : " (e-mail não confirmado)"}
        </p>
        <p>Ramo escolhido: {ramos}</p>
        <p className="text-muted-foreground">
          {pedido.mensagem ? `Mensagem: ${pedido.mensagem}` : "Sem mensagem."}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-metodo`}>Como você conferiu</Label>
          <select
            id={`${id}-metodo`}
            value={metodo}
            onChange={(e) => setMetodo(e.target.value as Metodo | "")}
            className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="">Escolha</option>
            {Object.entries(METODOS).map(([valor, texto]) => (
              <option key={valor} value={valor}>
                {texto}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-motivo`}>Anotação da conferência ou motivo</Label>
          <Textarea
            id={`${id}-motivo`}
            value={motivo}
            maxLength={1000}
            rows={2}
            onChange={(e) => setMotivo(e.target.value)}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={ocupado || !metodo || !anotado || !pedido.email_confirmado}
          onClick={() =>
            aoDecidir({ decisao: "aprovar", metodo: metodo || undefined, motivo: anotado })
          }
        >
          Aprovar
        </Button>
        <Button
          variant="outline"
          disabled={ocupado || !anotado}
          onClick={() => aoDecidir({ decisao: "recusar", motivo: anotado })}
        >
          Recusar
        </Button>
      </div>
    </li>
  );
}

import { useServerFn } from "@tanstack/react-start";
import { useId, useState } from "react";

import { ComoConferiu } from "@/components/lgpd/como-conferiu";
import { EscolhaDoPedido } from "@/components/lgpd/o-que-pedir";
import { Button } from "@/components/ui/button";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import type { Conferencia } from "@/lib/lgpd/conferencia";
import { PEDIDO_INICIAL, paraEnviar, pedidoCompleto, type OQuePedir } from "@/lib/lgpd/correcao";
import { dataCurta } from "@/lib/lgpd/datas";
import { FALHA_PEDIDO, registrarPedidoNoBalcao } from "@/lib/lgpd/pedidos.functions";

/** Na ficha, só para a gestão: registra o pedido de quem pediu no estabelecimento e não tem conta. */
export function PedidoNoBalcao({ fichaId }: { fichaId: string }) {
  const id = useId();
  const registrar = useServerFn(registrarPedidoNoBalcao);
  const [aberto, setAberto] = useState(false);
  const [conferencia, setConferencia] = useState<Conferencia | null>(null);
  const [pedido, setPedido] = useState(PEDIDO_INICIAL);
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);

  // trocar o telefone por quem só provou o telefone não confere ninguém
  const exigePresenca = pedido.campos.includes("telefone");
  function mudarPedido(p: OQuePedir) {
    setPedido(p);
    if (p.campos.includes("telefone") && conferencia === "pelo_telefone") setConferencia(null);
  }
  const pronto = conferencia !== null && pedidoCompleto(pedido);

  async function gravar() {
    if (!conferencia || !pronto) return;
    setGravando(true);
    setErro(null);
    try {
      const r = await registrar({ data: { fichaId, conferencia, pedido: paraEnviar(pedido) } });
      setResultado(
        r.resultado === "criado"
          ? `Pedido registrado. Prazo para responder: ${dataCurta(r.prazoEm)}.`
          : "Já existe um pedido aberto deste tipo para esta pessoa.",
      );
    } catch (e) {
      setErro(mensagemDeErroParaTela(e, FALHA_PEDIDO));
    } finally {
      setGravando(false);
    }
  }

  if (resultado)
    return (
      <p role="status" className="mt-4 text-sm font-medium">
        {resultado}
      </p>
    );
  if (!aberto)
    return (
      <Button
        type="button"
        variant="outline"
        className="mt-4 h-auto min-h-11 w-full whitespace-normal sm:w-auto"
        onClick={() => setAberto(true)}
      >
        Registrar pedido sobre os dados
      </Button>
    );
  return (
    <section
      aria-labelledby={`${id}-titulo`}
      className="mt-4 space-y-3 rounded-xl border border-border p-4 text-sm"
    >
      <h3 id={`${id}-titulo`} className="font-semibold">
        Pedido sobre os dados
      </h3>
      <p className="text-muted-foreground">
        Use quando a pessoa pedir no estabelecimento. O pedido vai para Pedidos LGPD, com prazo de
        15 dias.
      </p>
      <EscolhaDoPedido
        pergunta="O que a pessoa pediu?"
        valor={pedido}
        onMudar={mudarPedido}
        disabled={gravando}
      />
      <ComoConferiu
        valor={conferencia}
        onMudar={setConferencia}
        exigePresenca={exigePresenca}
        disabled={gravando}
      />
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          className="min-h-11"
          disabled={!pronto || gravando}
          aria-busy={gravando}
          onClick={() => void gravar()}
        >
          Registrar pedido
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          disabled={gravando}
          onClick={() => setAberto(false)}
        >
          Voltar
        </Button>
      </div>
    </section>
  );
}

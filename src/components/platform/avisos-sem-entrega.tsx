import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Card } from "@/components/ui/card";
import { dataCurta } from "@/lib/lgpd/datas";
import {
  listarAvisosDeCorrecaoSemEntrega,
  type AvisoSemEntrega,
} from "@/lib/lgpd/plataforma-atende.functions";

/** Pedidos em que a pessoa não recebeu a mensagem do Brizu. Sem nada a mostrar, não ocupa a tela. */
export function AvisosSemEntrega({ versao }: { versao: number }) {
  const listar = useServerFn(listarAvisosDeCorrecaoSemEntrega);
  const [avisos, setAvisos] = useState<AvisoSemEntrega[] | "erro">([]);

  useEffect(() => {
    let vivo = true;
    listar()
      .then((r) => vivo && setAvisos(r))
      .catch(() => vivo && setAvisos("erro"));
    return () => {
      vivo = false;
    };
  }, [listar, versao]);

  if (avisos === "erro")
    return (
      <p role="alert" className="text-sm text-destructive">
        Não foi possível ver os avisos que não saíram.
      </p>
    );
  if (avisos.length === 0) return null;
  return (
    <Card className="space-y-2 p-4 text-sm">
      <h2 className="font-medium">Não foi possível avisar</h2>
      <ul className="space-y-1 text-muted-foreground">
        {avisos.map((a) => (
          <li key={a.id}>
            {a.loja}: pedido de {dataCurta(a.pedido_em)},{" "}
            {a.aviso === "corrigido" ? "atendido" : "continua aberto"}.
          </li>
        ))}
      </ul>
    </Card>
  );
}

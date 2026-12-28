import { useEffect, useState } from "react";
import { quandoDoComunicado, ROTULO_DO_TIPO, type Comunicado } from "@/lib/comum/comunicado";

const CHAVE = "brizu:comunicados-anunciados";

function lerAnunciados(): string[] {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(CHAVE) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * O leitor de tela ouve cada comunicado uma vez por sessão, não a cada tela aberta nem a cada nova leitura do servidor. A
 * região nasce vazia: o texto que já vem com a página não é anunciado pelos leitores.
 */
export function AnuncioDeComunicados({ lista, fuso }: { lista: Comunicado[]; fuso: string }) {
  const [texto, setTexto] = useState("");
  useEffect(() => {
    const anunciados = lerAnunciados();
    const novos = lista.filter((c) => !anunciados.includes(c.id));
    if (novos.length === 0) return;
    setTexto(
      [
        "Comunicado do Brizu.",
        ...novos.map((c) =>
          [`${ROTULO_DO_TIPO[c.tipo]}: ${c.titulo}.`, c.texto, quandoDoComunicado(c, fuso)]
            .filter(Boolean)
            .join(" "),
        ),
      ].join(" "),
    );
    try {
      sessionStorage.setItem(
        CHAVE,
        JSON.stringify([...anunciados, ...novos.map((c) => c.id)].slice(-50)),
      );
    } catch {
      // aba sem armazenamento: anuncia de novo na próxima carga
    }
  }, [lista, fuso]);
  return (
    <p role="status" className="sr-only">
      {texto}
    </p>
  );
}

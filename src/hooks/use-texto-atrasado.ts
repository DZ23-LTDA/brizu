import { useEffect, useState } from "react";

const ESPERA_ENTRE_TECLAS = 300;

/** O texto depois que a pessoa para de digitar; vazio passa na hora. */
export function useTextoAtrasado(texto: string): string {
  const [atrasado, setAtrasado] = useState(texto);
  useEffect(() => {
    const espera = setTimeout(() => setAtrasado(texto), texto ? ESPERA_ENTRE_TECLAS : 0);
    return () => clearTimeout(espera);
  }, [texto]);
  return atrasado;
}

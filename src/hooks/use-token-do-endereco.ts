import { useEffect, useState } from "react";

/**
 * O que veio depois do # do endereço, tirado da barra na hora: não fica no histórico nem vai a outro site.
 * `undefined` enquanto a página não leu; texto vazio quando o link veio sem nada.
 */
export function useTokenDoEndereco(): string | undefined {
  const [token, setToken] = useState<string>();
  useEffect(() => {
    setToken((atual) => {
      // montagem dupla do modo estrito: a barra já está limpa, e vale o que foi lido antes
      if (atual !== undefined) return atual;
      return window.location.hash.slice(1);
    });
  }, []);
  useEffect(() => {
    if (token) window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [token]);
  return token;
}

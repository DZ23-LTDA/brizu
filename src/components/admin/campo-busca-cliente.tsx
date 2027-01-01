import { useEffect, useState } from "react";

import { BuscaDeCliente } from "@/components/agenda/busca-de-cliente";
import { useBuscaDeClientes } from "@/hooks/use-busca-de-clientes";
import type { ClienteAchado } from "@/lib/clientes/busca-de-cliente";
import { supabase } from "@/integrations/supabase/client";

/**
 * Campo de formulário que escolhe um cliente pela BUSCA NO SERVIDOR (nome ou telefone, com o
 * telefone mascarado ao lado — assim duas homônimas não ficam iguais), em vez de carregar todas
 * as fichas num select. Guarda no formulário só o id; ao editar um registro que já tem o id,
 * busca o nome uma vez para escrever "Escolhido: ...". O telefone não vem pela leitura direta
 * (revogada na 20261124003661): a própria BuscaDeCliente/consultarClientes usa a função com teto.
 */
export function CampoBuscaCliente({
  shopId,
  value,
  onChange,
}: {
  shopId: string | undefined;
  value: string;
  onChange: (id: string) => void;
}) {
  const busca = useBuscaDeClientes(true, shopId, 0);
  const [escolhido, setEscolhido] = useState<{ id: string; name: string } | null>(null);

  // ao EDITAR, o valor já chega com um id mas sem o nome: lê o nome uma vez (name segue legível por
  // authenticated; só contato foi revogado) para mostrar o escolhido. Sem valor, limpa o escolhido.
  useEffect(() => {
    if (!value) {
      setEscolhido(null);
      return;
    }
    if (escolhido?.id === value || !shopId) return;
    let vivo = true;
    void supabase
      .from("clients")
      .select("id,name")
      .eq("shop_id", shopId)
      .eq("id", value)
      .maybeSingle()
      .then(({ data }) => {
        if (vivo && data) setEscolhido({ id: data.id, name: data.name });
      });
    return () => {
      vivo = false;
    };
  }, [value, shopId, escolhido?.id]);

  return (
    <BuscaDeCliente
      busca={busca}
      escolhido={escolhido}
      onEscolher={(c: ClienteAchado) => {
        setEscolhido({ id: c.id, name: c.name });
        onChange(c.id);
      }}
    />
  );
}

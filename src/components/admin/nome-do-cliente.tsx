import { useEffect, useState } from "react";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";
import { supabase } from "@/integrations/supabase/client";

// o nome (só o nome) de uma ficha, para a coluna da tabela: buscado por id, cacheado entre células e
// recargas. NÃO carregamos todas as fichas — o contato sai por função com teto (20261124003661), e o
// nome segue legível por authenticated. A escolha na hora de criar usa a busca no servidor (campo
// busca_cliente), que mostra o telefone mascarado para separar duas clientes com o mesmo nome.
const cacheDeNomes = new Map<string, string>();

export function NomeDoCliente({ shopId, clientId }: { shopId: string; clientId: string }) {
  const doRamo = useTextoDoRamo();
  const [estado, setEstado] = useState<{ nome: string } | "carregando" | "nao_achou" | "falhou">(
    () =>
      cacheDeNomes.has(clientId) ? { nome: cacheDeNomes.get(clientId) as string } : "carregando",
  );
  useEffect(() => {
    if (cacheDeNomes.has(clientId)) {
      setEstado({ nome: cacheDeNomes.get(clientId) as string });
      return;
    }
    let vivo = true;
    setEstado("carregando");
    void supabase
      .from("clients")
      .select("name")
      .eq("shop_id", shopId)
      .eq("id", clientId)
      .maybeSingle()
      .then(({ data, error }) => {
        if (!vivo) return;
        // não conseguir ler não é "não existe"
        if (error) {
          setEstado("falhou");
          return;
        }
        if (data?.name) {
          cacheDeNomes.set(clientId, data.name);
          setEstado({ nome: data.name });
        } else {
          setEstado("nao_achou");
        }
      });
    return () => {
      vivo = false;
    };
  }, [shopId, clientId]);
  if (estado === "carregando") return <span className="text-muted-foreground">…</span>;
  if (estado === "falhou") return <>Nome indisponível agora</>;
  if (estado === "nao_achou") return <>{doRamo("Cliente não encontrado")}</>;
  return <>{estado.nome}</>;
}

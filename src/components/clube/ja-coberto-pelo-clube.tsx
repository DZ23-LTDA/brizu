import { useQuery } from "@tanstack/react-query";

import { primeiroNome } from "@/lib/conta/saudacao";
import { lerServicoDoClube } from "@/lib/financeiro/clube";

/**
 * Avisa, sem travar, que o serviço escolhido já foi coberto pelo clube neste atendimento: incluir o mesmo é cobrar outro,
 * como o de um acompanhante. Sem resposta do banco não há aviso, e a inclusão segue igual.
 */
export function JaCobertoPeloClube({
  shopId,
  comandaId,
  servico,
  cliente,
  acesso,
}: {
  shopId: string;
  comandaId: string;
  servico: { id: string; name: string } | undefined;
  cliente: string | null | undefined;
  acesso: string;
}) {
  const { data: coberto } = useQuery({
    queryKey: ["comanda-clube", shopId, comandaId, acesso],
    enabled: !!servico,
    queryFn: () => lerServicoDoClube(shopId, comandaId),
  });
  if (!servico || coberto !== servico.id) return null;
  const nome = primeiroNome(cliente);
  return (
    <p role="status" className="text-sm">
      O {servico.name}
      {nome ? ` de ${nome}` : ""} já está coberto pelo clube. Este será cobrado à parte.
    </p>
  );
}

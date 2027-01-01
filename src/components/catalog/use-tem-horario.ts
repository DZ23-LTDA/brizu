/**
 * Uma consulta de "tem horário" por página e por troca de dia (R57 F3), nunca uma por cartão.
 * A resposta de uma consulta que já foi trocada por outra (outra página, outro dia) é
 * descartada (geração), e o cache é pela mesma chave da consulta (loja, serviço, dia), com a
 * validade curta de `tem-horario-pagina`.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  consultarPagina,
  criarCacheDoTemHorario,
  fonteDoServidor,
  idDaLoja,
  servicoConsultavel,
  type EstadoDaLoja,
  type FonteDoTemHorario,
} from "@/lib/loja/tem-horario-pagina";
import { normalizarServico } from "@/lib/loja/tem-horario";

// um cache por aba: voltar a uma página já vista não consulta de novo dentro da validade
const cacheDaAba = criarCacheDoTemHorario();

export function useTemHorarioDaPagina({
  shopIds,
  servico,
  dia,
  fonte = fonteDoServidor,
}: {
  /** ids das lojas da página (só as que agendam online); a ordem não importa */
  shopIds: string[];
  /** serviço aplicado na busca */
  servico: string;
  /** dia escolhido (AAAA-MM-DD) ou "" */
  dia: string;
  fonte?: FonteDoTemHorario;
}) {
  const ativo = !!dia && servicoConsultavel(servico) && shopIds.length > 0;
  const idsEstaveis = useMemo(
    () => [...new Set(shopIds.map(idDaLoja))].sort().join(","),
    [shopIds],
  );
  const [tentativa, setTentativa] = useState(0);
  // a resposta guarda a CHAVE do pedido a que pertence: mudou o dia, o serviço, a página ou a
  // tentativa, ela deixa de valer NO MESMO quadro (a etiqueta nunca mistura dia novo com horário velho)
  const chave = `${dia}|${normalizarServico(servico)}|${idsEstaveis}|${tentativa}`;
  const [resposta, setResposta] = useState<{
    chave: string;
    estados: Map<string, EstadoDaLoja>;
    /** a pessoa saiu desta chave (outro dia/página): voltar a ela não reaproveita esta resposta */
    aposentada?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!ativo) return;
    // consulta velha (outra página, outro dia, saída da tela): a resposta não mexe na tela
    let vigente = true;
    void consultarPagina(fonte, cacheDaAba, {
      shopIds: idsEstaveis.split(","),
      servico,
      dia,
    }).then((estados) => {
      if (vigente) setResposta({ chave, estados });
    });
    return () => {
      vigente = false;
      // saiu desta chave: a resposta fica velha de verdade (pode ser tomada); se a pessoa voltar a
      // ela, a etiqueta é esqueleto até a nova consulta (ou o cache válido) responder
      setResposta((prev) => (prev && prev.chave === chave ? { ...prev, aposentada: true } : prev));
    };
  }, [ativo, chave, idsEstaveis, servico, dia, fonte]);

  const carregando = useMemo(
    () =>
      new Map<string, EstadoDaLoja>(
        idsEstaveis ? idsEstaveis.split(",").map((id) => [id, { fase: "carregando" }]) : [],
      ),
    [idsEstaveis],
  );
  const pronta = ativo && resposta?.chave === chave && !resposta.aposentada;
  const estados = pronta ? resposta.estados : ativo ? carregando : SEM_ESTADOS;

  const tentarDeNovo = useCallback(() => {
    // a falha não fica no cache (só respostas de verdade entram nele): consulta de novo
    setTentativa((n) => n + 1);
  }, []);

  return { ativo, estados, consultando: ativo && !pronta, tentarDeNovo };
}

const SEM_ESTADOS = new Map<string, EstadoDaLoja>();

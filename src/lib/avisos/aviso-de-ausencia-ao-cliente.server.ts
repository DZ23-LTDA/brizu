/**
 * Quem não vem (item 1.213, 20261124003564): uma mensagem por pessoa, com o que mudou em cada horário dela e, quando falta
 * escolher, o link. A fila chama dois minutos depois da última ação da equipe; o texto é o da situação nesse momento.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { profissionalAusente } from "@/lib/atendimento/mensagens-whatsapp";
import {
  avisarPorUmCanal,
  type Desfecho,
  type Recado,
} from "@/lib/avisos/aviso-por-um-canal.server";
import { quandoDoHorario } from "@/lib/avisos/email-de-lembrete";
import { origemDoSite } from "@/lib/config/publico";
import { horariosAConferir } from "@/lib/horario/horario-a-conferir.server";
import { criarLinkDoHorario } from "@/lib/link-do-horario.server";
import { diaNaLoja } from "@/lib/shop-clock";

type Pedido = {
  eventoId: string;
  lojaId: string;
  ausencia: string;
  horarios: Array<{ id: string; oferta: boolean }>;
};
type Horario = {
  id: string;
  cliente: string;
  servico: string | null;
  inicio: string;
  situacao: string;
  profissional: string;
  ainda_ausente: boolean;
  mudou: boolean;
  telefone: string | null;
};
type Aviso = { ausente: string; estabelecimento: string; fuso: string; horarios: Horario[] };

function origem(): string | null {
  try {
    return origemDoSite();
  } catch {
    return null;
  }
}

async function ler(p: Pedido): Promise<Recado<null> | null> {
  const { data, error } = await supabaseAdmin.rpc("brizu_aviso_ao_cliente_da_ausencia", {
    _ausencia_id: p.ausencia,
    _ids: p.horarios.map((h) => h.id),
  });
  // nada saiu ainda: a fila tenta de novo
  if (error) throw new Error("ausencia_read_failed");
  const a = data as unknown as Aviso | null;
  if (!a) return null;
  const oferta = new Set(p.horarios.filter((h) => h.oferta).map((h) => h.id));
  // o que há para dizer: cancelado, passado adiante, ou a escolher. Ausência desfeita sem mudança não diz nada
  const lista = a.horarios.filter(
    (h) => h.situacao === "canceled" || h.mudou || (oferta.has(h.id) && h.ainda_ausente),
  );
  if (lista.length === 0) return null;

  const agora = new Date();
  // quem herdou o número não vê nome de ficha nem ganha link
  const aConferir = await horariosAConferir(lista.map((h) => h.id));
  const varios = new Set(lista.map((h) => h.cliente)).size > 1;
  const itens: string[] = [];
  for (const h of lista) {
    const quando = quandoDoHorario(h.inicio, agora, a.fuso).completo;
    const de = [h.servico, varios && !aConferir.has(h.id) ? h.cliente : null]
      .filter(Boolean)
      .join(" de ");
    const cabeca = `• ${de ? `${de}, ` : ""}${quando}`;
    if (h.situacao === "canceled") itens.push(`${cabeca}: cancelado.`);
    else if (h.mudou) itens.push(`${cabeca}: agora com ${h.profissional}.`);
    else {
      const link = aConferir.has(h.id) ? null : await criarLinkDoHorario(h.id, origem());
      itens.push(
        link
          ? `${cabeca}: escolha o melhor para você: ${link}`
          : `${cabeca}: fale com o estabelecimento para escolher outro horário.`,
      );
    }
  }
  const primeiro = lista[0];
  const hoje = lista.every((h) => diaNaLoja(h.inicio, a.fuso) === diaNaLoja(agora, a.fuso));
  return {
    atendimento: primeiro.id,
    telefone: primeiro.telefone,
    cliente: aConferir.has(primeiro.id) ? null : primeiro.cliente,
    mensagem: (nome) =>
      profissionalAusente({
        nome,
        loja: a.estabelecimento,
        ausente: a.ausente,
        hoje,
        itens,
      }),
    resumo: `${a.ausente} não poderá atender, em ${a.estabelecimento}`,
    dito: null,
  };
}

export async function entregarAvisoDeAusencia(p: Pedido): Promise<Desfecho | "calado"> {
  const r = await avisarPorUmCanal({ ...p, tipo: "ausencia" }, () => ler(p));
  return r?.desfecho ?? "calado";
}

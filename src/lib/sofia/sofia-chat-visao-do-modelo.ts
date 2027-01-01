import { primeiroNomeAoProvedor } from "@/lib/sofia/sofia-apresentacao";

/**
 * F27-4D: o que o provedor de IA recebe das ferramentas do chat do painel.
 *
 * A saída completa da ferramenta continua indo à tela (a prévia do WhatsApp e a
 * das ações da agenda leem dela o destino e o nonce do botão). Ao modelo vai uma
 * visão reduzida, aplicada pelo `toModelOutput` do SDK `ai` tanto nos passos do
 * mesmo turno quanto no histórico que a tela reenvia (`convertToModelMessages`
 * com as mesmas ferramentas): primeiro nome, o identificador do cliente como
 * referência, nunca telefone nem nonce.
 *
 * Cada visão lista os campos permitidos (não os proibidos): campo novo na saída
 * da ferramenta não chega ao provedor sem ser incluído aqui. Formato inesperado
 * falha fechado.
 */

type Objeto = Record<string, unknown>;

const objeto = (v: unknown): Objeto | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Objeto) : null;

const primeiro = (v: unknown): string => primeiroNomeAoProvedor(typeof v === "string" ? v : null);

function so(o: Objeto, campos: readonly string[]): Objeto {
  const saida: Objeto = {};
  for (const c of campos) if (o[c] !== undefined) saida[c] = o[c];
  return saida;
}

const FECHADO = { resultado: "indisponivel" } as const;

/** Sequência que parece telefone (8 dígitos ou mais, com separadores) some do texto livre. */
const semNumeros = (v: unknown): unknown =>
  typeof v === "string" ? v.replace(/\+?\d(?:[\s().-]*\d){7,}/g, "[número]") : v;

/** Erro da ferramenta: passa só o que explica a falha; senão, a visão reduzida. */
function erroOu(saida: unknown, reduzir: (o: Objeto) => unknown): unknown {
  const o = objeto(saida);
  if (!o) return FECHADO;
  if (typeof o.error === "string" || o.ok === false) {
    const erro = so(o, ["ok", "status", "error", "message"]);
    // o texto do erro é livre (vem de exceção): nenhum número de telefone passa
    for (const c of ["error", "message"]) if (c in erro) erro[c] = semNumeros(erro[c]);
    return erro;
  }
  return reduzir(o);
}

function visaoClientes(saida: unknown): unknown {
  if (!Array.isArray(saida)) return erroOu(saida, () => FECHADO);
  return saida.map((c) => {
    const o = objeto(c) ?? {};
    return {
      client_id: o.id ?? null,
      first_name: primeiro(o.name),
      ...so(o, ["visits", "reliability_score", "total_no_shows"]),
    };
  });
}

function visaoContextoDoCliente(saida: unknown): unknown {
  return erroOu(saida, (o) => {
    // "não consegui consultar agora" (indisponivel) NÃO é "não existe": a Sofia não deve criar ficha nova
    if (o.found !== true)
      return o.indisponivel === true ? { found: false, indisponivel: true } : { found: false };
    const c = objeto(o.client) ?? {};
    const fav = objeto(o.favorite_professional);
    const fid = objeto(o.loyalty);
    return {
      found: true,
      client: {
        client_id: c.id ?? null,
        first_name: primeiro(c.name),
        ...so(c, [
          "reliability_score",
          "no_shows",
          "completed",
          "last_visit_at",
          "preferred_professional_id",
          "telefone_indisponivel",
        ]),
      },
      favorite_professional: fav ? so(fav, ["id", "name", "n"]) : null,
      recent: (Array.isArray(o.recent) ? o.recent : []).map((r) =>
        so(objeto(r) ?? {}, ["starts_at", "status", "price", "service", "professional"]),
      ),
      loyalty: fid ? so(fid, ["points", "cashback_brl"]) : null,
    };
  });
}

function visaoEnvioWhatsapp(saida: unknown): unknown {
  return erroOu(saida, (o) => {
    const conf = objeto(o.confirmation) ?? {};
    return {
      status: o.status,
      // o texto não volta: foi o modelo que o escreveu (está na chamada) e pode trazer qualquer número
      // quem recebe: o primeiro nome da ficha; número que a dona digitou não tem nome
      destinatario:
        typeof o.destinatario_nome === "string"
          ? primeiro(o.destinatario_nome)
          : "número informado",
      ...so(conf, ["expires_at"]),
      note: o.note,
    };
  });
}

function visaoAcaoDaAgenda(saida: unknown): unknown {
  return erroOu(saida, (o) => {
    const r = objeto(o.resumo) ?? {};
    const conf = objeto(o.confirmation) ?? {};
    return {
      status: o.status,
      acao: o.acao,
      resumo: {
        ...so(r, ["servico", "profissional", "inicio", "fim", "preco", "situacao", "de", "para"]),
        ...(r.cliente !== undefined ? { cliente: primeiro(r.cliente) } : {}),
      },
      ...(conf.expires_at !== undefined ? { confirmation: so(conf, ["expires_at"]) } : {}),
      note: o.note,
    };
  });
}

const comCliente = (a: Objeto, campos: readonly string[]): Objeto => ({
  ...so(a, campos),
  ...(objeto(a.clients) ? { cliente: primeiro(objeto(a.clients)!.name) } : {}),
});

function visaoProximoAtendimento(saida: unknown): unknown {
  return erroOu(saida, (o) => {
    if (o.found !== true) return { found: false };
    return {
      found: true,
      appointment: comCliente(objeto(o.appointment) ?? {}, [
        "id",
        "starts_at",
        "ends_at",
        "status",
        "price",
        "services",
        "professionals",
      ]),
    };
  });
}

function visaoAgendaDoProfissional(saida: unknown): unknown {
  return erroOu(saida, (o) => ({
    count: o.count,
    appointments: (Array.isArray(o.appointments) ? o.appointments : []).map((a) =>
      comCliente(objeto(a) ?? {}, ["starts_at", "ends_at", "status", "services"]),
    ),
  }));
}

const VISOES: Record<string, (saida: unknown) => unknown> = {
  query_clients: visaoClientes,
  query_client_context: visaoContextoDoCliente,
  send_whatsapp_message: visaoEnvioWhatsapp,
  book_appointment: visaoAcaoDaAgenda,
  cancel_appointment: visaoAcaoDaAgenda,
  reschedule_appointment: visaoAcaoDaAgenda,
  my_next_appointment: visaoProximoAtendimento,
  my_agenda: visaoAgendaDoProfissional,
};

/** As ferramentas do chat cuja saída traz dado de cliente e, por isso, tem visão reduzida. */
export const FERRAMENTAS_COM_DADOS_PESSOAIS = Object.keys(VISOES);

/** `toModelOutput` da ferramenta: o modelo recebe a visão reduzida, a tela a saída inteira. */
export function visaoDoModelo(ferramenta: string) {
  const visao = VISOES[ferramenta];
  if (!visao) throw new Error(`sofia_chat_visao_inexistente:${ferramenta}`);
  return ({ output }: { output: unknown }) => ({
    type: "json" as const,
    // JSON de ida e volta: tira undefined e garante um valor serializável
    value: JSON.parse(JSON.stringify(visao(output) ?? null)) as never,
  });
}

type DestinoDoEnvio =
  | { ok: true; telefone: string; nome: string | null }
  | { ok: false; erro: "client_not_found" | "destino_obrigatorio" };

/**
 * Para quem vai a mensagem. A referência (client_id) é resolvida aqui, no
 * servidor, pela ficha da própria loja: o modelo nunca vê nem devolve o
 * telefone de um cliente cadastrado. Com a referência, o `to` é ignorado, para o
 * modelo não trocar o destino. Sem referência, vale o número que a dona digitou.
 */
export async function resolverDestinoDoEnvio(
  entrada: { client_id?: string | null; to?: string | null },
  buscarFicha: (clientId: string) => Promise<{ name: string | null; phone: string | null } | null>,
): Promise<DestinoDoEnvio> {
  if (entrada.client_id) {
    const ficha = await buscarFicha(entrada.client_id);
    if (!ficha?.phone) return { ok: false, erro: "client_not_found" };
    return { ok: true, telefone: ficha.phone, nome: ficha.name ?? null };
  }
  const to = entrada.to?.trim();
  if (to) return { ok: true, telefone: to, nome: null };
  return { ok: false, erro: "destino_obrigatorio" };
}

/** Regra de privacidade do chat, no prompt (o modelo sabe por que não vê telefone). */
export const REGRAS_DE_PRIVACIDADE_DO_CHAT =
  "\n\nPRIVACIDADE (obrigatório): você recebe só o primeiro nome de cada cliente e o client_id " +
  "como referência. Telefone e sobrenome não chegam a você: nunca peça nem invente. Para preparar " +
  "mensagem a um cliente cadastrado, use send_whatsapp_message com client_id. Se dois clientes " +
  "tiverem o mesmo primeiro nome, diferencie pelas visitas ou pelo último atendimento, nunca pelo telefone.";

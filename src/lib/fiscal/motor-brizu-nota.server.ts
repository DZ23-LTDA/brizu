/**
 * Emitir, conferir, baixar e cancelar a nota pelo Emissor do Brizu (R66, fatias 3 a 5).
 *
 * A referência da nota vai como `evento_id`: o motor nunca faz duas notas com a mesma. Por isso repetir o pedido é
 * seguro, e na dúvida a resposta é sempre "incerta" (a nota fica em conferência), nunca "recusada", que liberaria outra
 * nota para a mesma comanda.
 *
 * O número HTTP não basta: um 422 pode ser cadastro, recusa do órgão ou dúvida. Quem decide é o motivo.
 */
import {
  campo,
  jsonDoMotor,
  pedirAoMotor,
  type RespostaDoMotor,
  UUID_DO_MOTOR,
} from "@/lib/fiscal/motor-brizu.server";
import {
  CNPJ_NO_TEXTO,
  CPF_NO_TEXTO,
  type MotivoDaNota,
  type MotivoDoCancelamento,
  type RazaoDoCancelamento,
} from "@/lib/fiscal/nota";

type PedidoDeNota = {
  id: string;
  valorCentavos: number;
  descricao: string;
  /** AAAA-MM-DD, no fuso do estabelecimento */
  dia: string;
  documento: string | null;
  nome: string | null;
  /** o id que o motor deu numa tentativa anterior */
  idNoEmissor: string | null;
  /** uma tentativa anterior pode ter chegado ao órgão */
  emDuvida: boolean;
};

export type DesfechoDaNota = {
  resposta: "emitida" | "recusada" | "falta_configurar" | "cancelada" | "incerta" | "repetir";
  motivo: MotivoDaNota | null;
  /** o texto do emissor, para o contador; sem CPF nem CNPJ */
  detalhe: string | null;
  idNoEmissor: string | null;
  esperaSegundos: number;
};

const XML_MAX = 1024 * 1024;
const PDF_MAX = 2 * 1024 * 1024;

/** Texto livre que vira XML no emissor: sem caractere de controle nem metade de par, que o XML não aceita. */
const semControle = (texto: string) =>
  texto
    .replace(/[\p{Cc}\p{Cs}\uFFFE\uFFFF]+/gu, " ")
    .replace(/ {2,}/g, " ")
    .trim();

/** O texto do emissor sem documento de ninguém, ou null. */
const textoDoEmissor = (texto: unknown): string | null =>
  typeof texto === "string" && texto
    ? texto.replace(CNPJ_NO_TEXTO, "[CNPJ]").replace(CPF_NO_TEXTO, "[CPF]").slice(0, 500)
    : null;

/**
 * Um campo do erro do motor. Ele responde em problem+json: o motivo e os códigos na raiz, e `detail` em texto
 * (tests/unit/contrato-do-motor.test.ts). Dentro de `detail` é o formato que ele usava antes.
 */
const doErro = (corpo: unknown, nome: string): unknown =>
  campo(corpo, nome) ?? campo(campo(corpo, "detail"), nome);

const DESFECHO_DO_MOTIVO: Record<string, [DesfechoDaNota["resposta"], MotivoDaNota]> = {
  tenant_sem_pre_requisito: ["falta_configurar", "falta_cadastro"],
  certificado_invalido: ["falta_configurar", "certificado"],
  CERTIFICADO_AUSENTE: ["falta_configurar", "certificado"],
  CERTIFICADO_VENCIDO: ["falta_configurar", "certificado"],
  CERTIFICADO_CADEIA_INVALIDA: ["falta_configurar", "certificado"],
  CERTIFICADO_REVOGADO: ["falta_configurar", "certificado"],
  autenticacao: ["falta_configurar", "certificado"],
  pedido_recusado: ["recusada", "dado_recusado"],
  validacao_local: ["recusada", "dado_recusado"],
  rejeicao: ["recusada", "orgao_recusou"],
  indisponivel: ["repetir", "sem_resposta"],
};

/** O que a resposta quer dizer para a nota. */
function interpretar(r: RespostaDoMotor | null, p: PedidoDeNota): DesfechoDaNota {
  const corpo = r ? jsonDoMotor(r) : null;
  const id = campo(corpo, "invoice_id") ?? campo(corpo, "id");
  const idNoEmissor = typeof id === "string" && UUID_DO_MOTOR.test(id) ? id : p.idNoEmissor;
  const desfecho = (
    resposta: DesfechoDaNota["resposta"],
    motivo: MotivoDaNota | null = null,
    detalhe: unknown = null,
  ): DesfechoDaNota => ({
    resposta,
    motivo,
    detalhe: textoDoEmissor(detalhe),
    idNoEmissor,
    esperaSegundos: r?.esperaSegundos ?? 0,
  });

  if (!r) return desfecho("incerta", "sem_resposta");
  if (r.status === 200 || r.status === 201) {
    const situacao = campo(corpo, "status");
    if (situacao === "authorized" && idNoEmissor) return desfecho("emitida");
    if (situacao === "cancelled") return desfecho("cancelada");
    if (situacao === "rejected") return desfecho("recusada", "orgao_recusou");
    if (situacao === "processing" || situacao === "pending" || situacao === "error")
      return desfecho("incerta");
    return desfecho("incerta", "resposta_estranha");
  }
  if (r.status === 401) return desfecho("falta_configurar", "chave_recusada");
  if (r.status === 403) return desfecho("falta_configurar", "conta_parada");
  // recusado antes de olhar o pedido: limite de uso, ou endereço que não é o do motor
  if (r.status === 429 || r.status === 404 || r.status === 405)
    return desfecho("repetir", "sem_resposta");
  if (r.status === 422) {
    const motivo = doErro(corpo, "motivo") ?? campo(corpo, "codigo");
    const conhecido =
      typeof motivo === "string" && Object.hasOwn(DESFECHO_DO_MOTIVO, motivo)
        ? DESFECHO_DO_MOTIVO[motivo]
        : undefined;
    // ao retomar o que já enviou, o motor responde "pedido_recusado" também quando não sabe o que houve com a nota
    if (conhecido && !(p.emDuvida && motivo === "pedido_recusado"))
      return desfecho(...conhecido, doErro(corpo, "mensagem") ?? campo(corpo, "detail"));
    // "ambiguo", "resposta_invalida" e o que não conhecemos: pode ter saído
    return desfecho("incerta", "resposta_estranha");
  }
  // 5xx, 408, 409 (a mesma referência com outro conteúdo) e o resto
  return desfecho("incerta", r.status >= 500 ? "sem_resposta" : "resposta_estranha");
}

/**
 * Emite a nota ou descobre o que foi feito dela. Com o id do motor em mãos, pergunta; parada no meio, pede que ele
 * confira com o órgão. Sem o id, manda o mesmo pedido outra vez.
 */
export async function emitirNoMotor(
  origem: string,
  chave: string,
  p: PedidoDeNota,
): Promise<DesfechoDaNota> {
  if (p.idNoEmissor && UUID_DO_MOTOR.test(p.idNoEmissor)) {
    const caminho = `/v1/emissoes/${p.idNoEmissor}`;
    const atual = await pedirAoMotor(origem, chave, caminho, { max: XML_MAX * 2 });
    if (atual?.status !== 200) return interpretar(atual, p);
    const situacao = campo(jsonDoMotor(atual), "status");
    if (situacao === "processing") {
      const r = await pedirAoMotor(origem, chave, `${caminho}/reconciliar`, {
        corpo: {},
        max: XML_MAX * 2,
      });
      return interpretar(r, p);
    }
    // "pending", "rejected" e "error": reenviar o mesmo pedido, abaixo, traz o motivo
    if (situacao !== "pending" && situacao !== "rejected" && situacao !== "error")
      return interpretar(atual, p);
  }
  const r = await pedirAoMotor(origem, chave, "/v1/integracoes/brizu/atendimentos", {
    corpo: {
      evento_id: p.id,
      // em texto: 0.1 + 0.2 não entra em nota
      valor: `${Math.floor(p.valorCentavos / 100)}.${String(p.valorCentavos % 100).padStart(2, "0")}`,
      servico: semControle(p.descricao),
      competencia: p.dia.slice(0, 7),
      data_competencia: p.dia,
      ...(p.documento && p.nome
        ? { cliente: { nome: semControle(p.nome), documento: p.documento } }
        : {}),
    },
  });
  return interpretar(r, p);
}

/** Só as marcas: tira comentário e CDATA, que podem trazer uma marca escrita como texto. Um que não fecha: vazio. */
function soAsMarcas(xml: string): string {
  let limpo = "";
  let daqui = 0;
  for (const abertura of xml.matchAll(/<!--|<!\[CDATA\[/g)) {
    if (abertura.index < daqui) continue;
    const fim = abertura[0] === "<!--" ? "-->" : "]]>";
    const fecha = xml.indexOf(fim, abertura.index + abertura[0].length);
    if (fecha < 0) return "";
    limpo += xml.slice(daqui, abertura.index);
    daqui = fecha + fim.length;
  }
  return limpo + xml.slice(daqui);
}

/**
 * O arquivo é uma nota, e inteira? O elemento de fora é NFSe (nacional) ou CompNfse (municipal), e o arquivo termina
 * fechando-o. Página de erro e arquivo cortado não passam.
 */
export function xmlEhDeNota(xml: string): boolean {
  const limpo = soAsMarcas(xml).trim();
  const raiz = /^(?:<\?[^>]{0,500}>\s*){0,5}<((?:[\w.-]{1,20}:)?(?:NFSe|CompNfse))[\s>]/.exec(
    limpo,
  )?.[1];
  return !!raiz && limpo.endsWith(`</${raiz}>`);
}

export async function baixarXmlDoMotor(
  origem: string,
  chave: string,
  idNoEmissor: string,
): Promise<string | null> {
  if (!UUID_DO_MOTOR.test(idNoEmissor)) return null;
  const r = await pedirAoMotor(origem, chave, `/v1/emissoes/${idNoEmissor}`, { max: XML_MAX * 2 });
  const xml = r?.status === 200 ? campo(jsonDoMotor(r), "xml_autorizado") : null;
  return typeof xml === "string" && xmlEhDeNota(xml) && Buffer.byteLength(xml) <= XML_MAX
    ? xml
    : null;
}

/**
 * O número da nota, lido do XML. O XML veio de fora: só vale se houver um número só, com cara de número. Com texto em
 * CDATA não dá para saber se a marca é da nota ou do texto: fica sem número.
 */
export function numeroDaNota(xml: string): string | null {
  if (xml.includes("<![CDATA[")) return null;
  const achados = [
    ...soAsMarcas(xml).matchAll(/<((?:[\w.-]{1,20}:)?nNFSe)>\s{0,20}(\d{1,15})\s{0,20}<\/\1>/g),
  ];
  return achados.length === 1 ? achados[0]![2]! : null;
}

/** Em base64, como o banco recebe. */
export async function baixarPdfDoMotor(
  origem: string,
  chave: string,
  idNoEmissor: string,
): Promise<string | null> {
  if (!UUID_DO_MOTOR.test(idNoEmissor)) return null;
  const r = await pedirAoMotor(origem, chave, `/v1/emissoes/${idNoEmissor}/danfse`, {
    max: PDF_MAX,
  });
  return r?.status === 200 && r.corpo.subarray(0, 5).toString("latin1") === "%PDF-"
    ? r.corpo.toString("base64")
    : null;
}

export type DesfechoDoCancelamento = {
  resposta: "cancelada" | "recusada" | "fora_do_prazo" | "incerta";
  motivo: MotivoDoCancelamento | null;
  detalhe: string | null;
  /** só para o registro do servidor */
  codigos: string[];
  esperaSegundos: number;
};

/** Os códigos do leiaute nacional. O que cada um cobre está na lista de perguntas ao contador. */
const CODIGO_DA_RAZAO: Record<RazaoDoCancelamento, string> = {
  erro: "1",
  nao_prestado: "2",
  outro: "9",
};
/** "O prazo para o cancelamento da NFS-e expirou, conforme parametrização do município emissor". */
const PRAZO_EXPIROU = "E0822";

/**
 * Cancela a nota ou descobre o que foi feito do pedido. Pergunta primeiro: a nota já cancelada não recebe outro pedido.
 * Repetir depois de uma resposta perdida é seguro porque o motor consulta o órgão antes de reenviar. Só o que o emissor
 * recusou com todas as letras vira recusa; o resto é "incerta".
 */
export async function cancelarNoMotor(
  origem: string,
  chave: string,
  p: { idNoEmissor: string; razao: RazaoDoCancelamento; explicacao: string },
): Promise<DesfechoDoCancelamento> {
  const desfecho = (
    r: RespostaDoMotor | null,
    resposta: DesfechoDoCancelamento["resposta"],
    motivo: MotivoDoCancelamento | null = null,
    texto: unknown = null,
    codigos: string[] = [],
  ): DesfechoDoCancelamento => ({
    resposta,
    motivo,
    detalhe: textoDoEmissor(texto),
    codigos,
    esperaSegundos: r?.esperaSegundos ?? 0,
  });
  const caminho = `/v1/emissoes/${p.idNoEmissor}`;
  const perguntar = async () => {
    const r = await pedirAoMotor(origem, chave, caminho, { max: XML_MAX * 2 });
    return { r, situacao: r?.status === 200 ? campo(jsonDoMotor(r), "status") : null };
  };
  if (!UUID_DO_MOTOR.test(p.idNoEmissor)) return desfecho(null, "incerta", "resposta_estranha");

  const antes = await perguntar();
  if (antes.situacao === "cancelled") return desfecho(antes.r, "cancelada");
  if (antes.r?.status === 401) return desfecho(antes.r, "incerta", "chave_recusada");
  if (antes.r?.status === 403) return desfecho(antes.r, "incerta", "conta_parada");
  if (antes.situacao !== "authorized")
    return desfecho(antes.r, "incerta", antes.situacao ? "resposta_estranha" : "sem_resposta");

  const r = await pedirAoMotor(origem, chave, `${caminho}/cancelamento`, {
    corpo: { c_motivo: CODIGO_DA_RAZAO[p.razao], x_motivo: semControle(p.explicacao) },
  });
  const corpo = r && jsonDoMotor(r);
  const detail = campo(corpo, "detail");
  switch (r?.status) {
    case 200:
      return campo(corpo, "status") === "cancelled"
        ? desfecho(r, "cancelada")
        : desfecho(r, "incerta", "resposta_estranha");
    case 401:
      return desfecho(r, "incerta", "chave_recusada");
    // recusados antes de qualquer envio ao órgão
    case 403:
      return desfecho(r, "recusada", "conta_parada");
    case 422:
      return desfecho(r, "recusada", "dado_recusado", detail);
    case 409: {
      // "outro pedido na rede" vem com código; já cancelada, sem certificado ou impedida, só em texto
      if (typeof detail !== "string" || campo(corpo, "codigo") !== undefined)
        return desfecho(r, "incerta");
      const depois = await perguntar();
      if (depois.situacao === "cancelled") return desfecho(depois.r, "cancelada");
      return depois.situacao === "authorized"
        ? desfecho(r, "recusada", "impedida", detail)
        : desfecho(r, "incerta", "sem_resposta");
    }
    case 502: {
      const lista = doErro(corpo, "mensagens");
      const mensagens = Array.isArray(lista) ? lista : [];
      const codigos = mensagens
        .map((m) => campo(m, "codigo"))
        .filter((c): c is string => typeof c === "string" && /^\w{1,12}$/.test(c));
      const texto =
        mensagens
          .map((m) => campo(m, "descricao"))
          .filter((d) => typeof d === "string" && d)
          .join(" ") || doErro(corpo, "resumo");
      const tipo = doErro(corpo, "tipo");
      if (doErro(corpo, "pode_ter_sido_processada") === false) {
        if (tipo === "rejeicao")
          return codigos.includes(PRAZO_EXPIROU)
            ? desfecho(r, "fora_do_prazo", null, texto, codigos)
            : desfecho(r, "recusada", "orgao_recusou", texto, codigos);
        if (tipo === "validacao_local")
          return desfecho(r, "recusada", "dado_recusado", texto, codigos);
        if (tipo === "autenticacao") return desfecho(r, "recusada", "certificado", texto, codigos);
      }
      return desfecho(r, "incerta", "sem_resposta", null, codigos);
    }
    default:
      return desfecho(r, "incerta", "sem_resposta");
  }
}

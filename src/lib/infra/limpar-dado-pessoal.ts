/**
 * A única limpeza do que vai para o registro. Tira e-mail, telefone, CPF, token e o valor que o Postgres
 * cita; mantém código, tabela, nome da regra, ids e horários. Limite: nome e frase de cliente não têm
 * formato reconhecível.
 */
// com limite de tamanho: sem ele, um texto longo sem "@" custa o quadrado do tamanho
const EMAIL = /[^\s@"'<>()=,;:]{1,64}@[^\s@"'<>()=,;:]{1,255}\.[^\s@"'<>()=,;:]{1,64}/g;

const TOKEN =
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+|\b(?:sk|rk|whsec|sb_secret)_[A-Za-z0-9_]{8,}|\bsk-[A-Za-z0-9_-]{16,}|(\bBearer\s+)[\w.~+/=-]+/g;
/**
 * o segredo que anda no endereço (consulta, fragmento como `/horario#t=`, ou o último pedaço do link das
 * rotas com token) e o `senha=` solto no meio de um texto
 */
const NO_ENDERECO =
  /([?&#](?:token|access_token|refresh_token|apikey|key|code|secret|client_secret|session|t|state|sig|signature)=|\b(?:password|senha|secret|api[_-]?key)=|\/(?:sair|convite|horario|ativar|checkin)\/)[\w.~%+/=-]{6,}/gi;
/** campo cujo nome já diz que o valor não se grava, tenha o formato que tiver */
const CHAVE_SECRETA =
  /^(authorization|cookie|cpf|cnpj|card|cvv|cvc|nome|(full|first|last|client|customer|user|display)_?name|birth_?date|mobile(_?number)?|(mobile_?)?phone(_?number)?|telephone|cellphone|credentials?|card(_?number)?|pwd|passwd|telefone|whatsapp|birthday|email)$|(secret|token|password|senha|api[_-]?key|service[_-]?role[_-]?key)$/i;
const QUALIFICADOR = /^(number|numero|address|titular|e164)$/;
const LIGACAO = /^(d[aeo]s?)$/;
/** endereço de gente sai oculto; o de máquina (`ip_address`) e o identificador (`endereco_id`) ficam */
const ENDERECO = /^(address|addresses|endereco|enderecos|logradouro)$/;
const ENDERECO_TECNICO = /^(ip|mac|remote|server|host|listen|bind|local|wallet|id)$/;
/** o que vem depois e não muda o que o campo é: `address_number`, `address_line_1` */
const SUFIXO_DE_ENDERECO = /^(number|numero|titular|e164|line\d*|linha\d*|\d+)$/;
const PARTE_PESSOAL =
  /^(email|phone|telefone|telephone|cellphone|celular|whatsapp|cpf|cnpj|surname|sobrenome|birthday|passwd|pwd|cvv|cvc|credentials?)$/;
/**
 * nomes que não são de gente. Campo composto de nome sai oculto por padrão: esquecer um aqui deixa o
 * registro menos claro, e esquecer um nome de pessoa numa lista de ocultos o deixaria vazar
 */
const NOME_TECNICO_DE_CAMPO =
  /^(instance|channel|host|step|etapa|tool|ferramenta|function|funcao|file|arquivo|table|tabela|column|constraint|schema|job|queue|fila|event|evento|error|erro|template|bucket|route|rota|provider|model|policy)$/;
/** o mesmo critério para quem mascara por conta própria (o que vai para error_logs) */
export function nomeDeCampoSensivel(nome: string): boolean {
  if (CHAVE_SECRETA.test(nome)) return true;
  // com prefixo ou sufixo (`customer_phone`, `clientPhone`, `cpf_titular`) vale a última parte que diz o que é
  const partes = nome
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((parte) => parte && !LIGACAO.test(parte));
  const base = [...partes];
  while (base.length > 1 && SUFIXO_DE_ENDERECO.test(base[base.length - 1])) base.pop();
  if (ENDERECO.test(base.at(-1) ?? "") && !ENDERECO_TECNICO.test(base.at(-2) ?? "")) return true;
  if (/^enderecos?$/.test(partes[0] ?? "") && !ENDERECO_TECNICO.test(partes[1] ?? "")) return true;
  while (partes.length > 1 && QUALIFICADOR.test(partes[partes.length - 1])) partes.pop();
  const ultima = partes[partes.length - 1] ?? "";
  if (PARTE_PESSOAL.test(ultima)) return true;
  if (partes.length < 2) return false;
  // `name` sozinho é o nome do erro; composto é nome de alguém até prova em contrário
  if (/^(name|nome)s?$/.test(ultima)) {
    const antes = partes[partes.length - 2];
    return antes === "birth" || !NOME_TECNICO_DE_CAMPO.test(antes);
  }
  if (partes[0] === "nome") return !NOME_TECNICO_DE_CAMPO.test(ultima);
  return partes.slice(-2).join("_") === "birth_date";
}
/** `Key (colunas)=(valores)` e `Failing row contains (valores)`: as colunas ficam */
const CITADO_PELO_BANCO = /(\)=|contains )\((?:[^()]|\([^()]*\))*\)/g;
/** id e data ou hora vêm primeiro na alternância para não serem lidos como número */
const ID_HORA_OU_NUMERO =
  /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\+?\(?\d[\d() .-]*[\d)](?:[\d() .-]*\d)?|\d/gi;

/** telefone com DDD, CPF e CNPJ têm dez dígitos ou mais; o celular sem DDD vem como 99999-9999 */
function ehDadoNumerico(trecho: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}|^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(trecho)) return false;
  return trecho.replace(/\D/g, "").length >= 10 || /^\d{4,5}-\d{4}$/.test(trecho);
}

export function limparTexto(texto: string): string {
  return texto
    .replace(EMAIL, "[e-mail]")
    .replace(TOKEN, (_m, bearer: string | undefined) => `${bearer ?? ""}[token]`)
    .replace(NO_ENDERECO, "$1[token]")
    .replace(CITADO_PELO_BANCO, "$1([valor])")
    .replace(ID_HORA_OU_NUMERO, (m) => (ehDadoNumerico(m) ? "[número]" : m));
}

/** Limpa todo texto de um valor a registrar, inclusive erro, lista, objeto e causa aninhada. */
export function limparRegistro(valor: unknown, comPilha = true): unknown {
  // registrar um erro nunca pode lançar outro (getter que falha, proxy revogado)
  try {
    return limpar(valor, new Set(), comPilha);
  } catch {
    return "[registro ilegível]";
  }
}

function limpar(valor: unknown, vistos: Set<unknown>, comPilha: boolean): unknown {
  // um `toJSON` do próprio objeto devolveria o dado cru na hora de escrever
  if (typeof valor === "function") return undefined;
  if (typeof valor === "string") return limparTexto(valor);
  if (typeof valor === "bigint") return limparTexto(String(valor));
  // cópia sem o `toJSON` que alguém tenha pendurado nesta data
  if (valor instanceof Date) return new Date(valor.getTime());
  if (!valor || typeof valor !== "object") return valor;
  if (vistos.has(valor)) return "[repetido]";
  vistos.add(valor);
  let limpo: unknown;
  if (Array.isArray(valor)) limpo = valor.map((v) => limpar(v, vistos, comPilha));
  else {
    // name, message, stack e cause do Error não são enumeráveis
    const doErro =
      valor instanceof Error
        ? { name: valor.name, message: valor.message, stack: valor.stack, cause: valor.cause }
        : {};
    limpo = Object.fromEntries(
      Object.entries({ ...doErro, ...valor })
        .filter(([k, v]) => v !== undefined && (comPilha || k !== "stack"))
        .map(([k, v]) => [
          limparTexto(k),
          nomeDeCampoSensivel(k) ? "[oculto]" : limpar(v, vistos, comPilha),
        ]),
    );
  }
  vistos.delete(valor);
  return limpo;
}

/**
 * Barreira da resposta da Sofia ao cliente final: o modelo pode ser levado a repetir ou
 * inventar um contato que não é do estabelecimento nem de quem está conversando. Telefone,
 * e-mail e código no formato UUID (chave Pix aleatória, identificador interno) só saem se
 * estiverem na lista de permitidos. Não detecta nome de pessoa: isso é garantido por não
 * entrar no que o modelo recebe (tests/unit/sofia-porta-de-dado.test.ts).
 */
export type TrocasDeContato = { telefone: number; email: number; codigo: number };

const UUID = String.raw`(?<![\p{L}\p{N}])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\p{L}\p{N}])`;
const EMAIL = String.raw`[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}`;
// forma de telefone brasileiro, com ou sem 55 e DDD. Os limites deixam de fora pedaço de
// número maior (CNPJ, valor, data) e o que vem depois de "R$"
const TELEFONE = String.raw`(?<![\p{L}\p{N}]|\p{N}[.,/:-]|R\$\s?)(?:\+?55[\s.-]?)?(?:\(?[1-9]\d\)?[\s.-]?)?(?:9[\s.]?\d{4}|[2-5]\d{3})[\s.-]?\d{4}(?![\p{N}]|[.,/:-]\p{N})`;
const CONTATO = new RegExp(`(${UUID})|(${EMAIL})|(${TELEFONE})`, "giu");

const semPais = (digitos: string): string =>
  digitos.length >= 12 && digitos.startsWith("55") ? digitos.slice(2) : digitos;
const soDigitos = (t: string): string => semPais(t.replace(/\D/g, ""));

/** Sem DDD só é telefone escrito com hífen; "2026-2027" e um código corrido não são. */
function pareceTelefone(achado: string): boolean {
  const digitos = soDigitos(achado);
  if (digitos.length >= 10) return true;
  const partes = /(\d{4,5})-(\d{4})$/.exec(achado.replace(/(?<=^9)[\s.]/, ""));
  if (!partes) return false;
  return !(/^(19|20)\d\d$/.test(partes[1]!) && /^(19|20)\d\d$/.test(partes[2]!));
}

/**
 * `permitidos`: textos do cadastro onde o contato liberado aparece (telefone, e-mail,
 * chave Pix, instruções do próprio estabelecimento); vazios são ignorados.
 */
export function soContatosPermitidos(
  texto: string,
  permitidos: ReadonlyArray<string | null | undefined>,
): { texto: string; trocas: TrocasDeContato } {
  const emails = new Set<string>();
  const codigos = new Set<string>();
  const telefones: string[] = [];
  for (const origem of permitidos) {
    if (!origem) continue;
    for (const [, uuid, email, telefone] of origem.matchAll(CONTATO)) {
      if (uuid) codigos.add(uuid.toLowerCase());
      if (email) emails.add(email.toLowerCase());
      if (telefone) telefones.push(soDigitos(telefone));
    }
    // o campo de telefone pode vir só com dígitos, com ou sem 55
    const corrido = soDigitos(origem);
    if (/^[\d\s()+.-]+$/.test(origem) && corrido.length >= 8) telefones.push(corrido);
  }
  const trocas: TrocasDeContato = { telefone: 0, email: 0, codigo: 0 };
  const saida = texto.replace(
    CONTATO,
    (achado, uuid: string | undefined, email: string | undefined) => {
      if (uuid) {
        if (codigos.has(uuid.toLowerCase())) return achado;
        trocas.codigo += 1;
        return "um código que não posso informar";
      }
      if (email) {
        if (emails.has(email.toLowerCase())) return achado;
        trocas.email += 1;
        return "um e-mail que não posso informar";
      }
      if (!pareceTelefone(achado)) return achado;
      const digitos = soDigitos(achado);
      // o mesmo número escrito sem o DDD continua sendo o permitido
      if (telefones.some((t) => t === digitos || (digitos.length >= 8 && t.endsWith(digitos))))
        return achado;
      trocas.telefone += 1;
      return "um telefone que não posso informar";
    },
  );
  return { texto: saida, trocas };
}

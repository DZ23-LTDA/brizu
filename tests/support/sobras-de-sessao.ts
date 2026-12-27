import { soComandos } from "./sql-sem-comentarios";

// O que uma migração deixa na conexão depois de terminar. O `supabase db push` aplica todas na MESMA conexão: a função
// temporária que uma não apaga faz a próxima, com o mesmo nome, falhar com "já existe"; o SET sem LOCAL muda a seguinte.
// O ensaio local abre uma conexão por arquivo e não mostra nada disso.
//
// Lê os comandos soltos e o corpo dos blocos DO. Corpo de função não conta (só roda quando chamada). NÃO enxerga SQL
// montado em texto (EXECUTE '...') nem confere se a limpeza dentro de um IF sempre roda. Na assinatura, vírgula dentro do tipo
// (numeric(10,2)) dá falso vermelho: apague pelo nome.

/** Tipos dos parâmetros, sem DEFAULT, em minúsculas e com um espaço só: "_de text DEFAULT 'x'" vira "_de text". */
const parametros = (lista: string) =>
  lista
    .split(",")
    .map((p) =>
      p
        .replace(/\s+default\b[\s\S]*|\s*=[\s\S]*/i, "")
        .trim()
        .replace(/\s+/g, " ")
        .toLowerCase(),
    )
    .filter(Boolean);

/** O DROP cita só os tipos; a criação costuma citar "nome tipo". */
const mesmaAssinatura = (criada: string[], apagada: string[]) =>
  criada.length === apagada.length &&
  criada.every((p, i) => p === apagada[i] || p.endsWith(` ${apagada[i]}`));

/** Os comandos em ordem, com o começo do bloco DO (BEGIN, THEN, ELSE, LOOP) tirado da frente. */
function comandos(sql: string): string[] {
  const codigo = soComandos(sql);
  const lista: string[] = [];
  let inicio = 0;
  for (let i = 0; i <= codigo.length; i++) {
    if (i < codigo.length && codigo[i] !== ";") continue;
    const comando = codigo.slice(inicio, i).trim();
    const corpo = /^do\b/i.test(comando)
      ? /\$([\p{L}_][\p{L}\p{N}_]*)?\$([\s\S]*)\$\1\$/u.exec(sql.slice(inicio, i))
      : null;
    if (corpo) lista.push(...comandos(corpo[2]));
    else
      lista.push(
        comando.replace(
          /^(?:[\s\S]*\b)?(?:begin|then|else|loop)\s+(?=(?:set|reset|create|drop|perform|select)\b)/i,
          "",
        ),
      );
    inicio = i + 1;
  }
  return lista.filter(Boolean);
}

type Sobra = { oQue: string; some: (depois: string) => boolean };

function criaSobra(comando: string): Sobra | null {
  const funcao =
    /^create\s+(?:or\s+replace\s+)?(?:function|procedure)\s+"?pg_temp"?\s*\.\s*"?(\w+)"?\s*\(([\s\S]*?)\)\s*(?:returns|language|as)\b/i.exec(
      comando,
    );
  if (funcao) {
    const criada = parametros(funcao[2]);
    return {
      oQue: `função pg_temp.${funcao[1]} sem DROP`,
      some: (depois) => {
        const drop =
          /^drop\s+(?:function|procedure|routine)\s+(?:if\s+exists\s+)?"?pg_temp"?\s*\.\s*"?(\w+)"?\s*(?:\(([\s\S]*?)\))?/i.exec(
            depois,
          );
        return (
          drop?.[1].toLowerCase() === funcao[1].toLowerCase() &&
          (drop[2] === undefined || mesmaAssinatura(criada, parametros(drop[2])))
        );
      },
    };
  }
  const objeto =
    /^create\s+(?:or\s+replace\s+)?(?:(?:local|global)\s+)?(?:temp(?:orary)?\s+(?:recursive\s+)?(table|view|sequence)\s+(?:if\s+not\s+exists\s+)?(?:"?pg_temp"?\s*\.\s*)?|(?:unlogged\s+)?(table|view|sequence|type|domain)\s+(?:if\s+not\s+exists\s+)?"?pg_temp"?\s*\.\s*)"?(\w+)"?/i.exec(
      comando,
    );
  if (objeto) {
    if (/\bon\s+commit\s+drop\b/i.test(comando)) return null;
    const nome = objeto[3];
    return {
      oQue: `${(objeto[1] ?? objeto[2]).toLowerCase()} temporária ${nome} sem ON COMMIT DROP`,
      some: (depois) =>
        new RegExp(
          `^drop\\s+\\w+\\s+(?:if\\s+exists\\s+)?(?:"?pg_temp"?\\s*\\.\\s*)?"?${nome}"?\\b`,
          "i",
        ).test(depois) || /^discard\s+(?:all|temp(?:orary)?)\b/i.test(depois),
    };
  }
  const set =
    /^set\s+(?!local\b|transaction\b|constraints\b)(?:session\s+(?!characteristics\b|authorization\b))?(time\s+zone|session\s+authorization|[\w.]+)/i.exec(
      comando,
    );
  if (set) {
    const nome = set[1].toLowerCase().replace(/\s+/g, " ");
    return {
      oQue: `SET ${nome} sem LOCAL`,
      some: (depois) => {
        const reset = /^reset\s+([\w. ]+)/i
          .exec(depois)?.[1]
          .toLowerCase()
          .replace(/\s+/g, " ")
          .trim();
        // RESET ALL não devolve o papel nem a autorização da sessão
        return (
          reset === nome || (reset === "all" && !["role", "session authorization"].includes(nome))
        );
      },
    };
  }
  if (
    /\bset_config\s*\([\s\S]*,\s*false\s*\)/i.test(comando) &&
    /^(select|perform)\b/i.test(comando)
  )
    return {
      oQue: "set_config(..., false) vale para a sessão",
      some: (depois) => /^reset\s+all\b/i.test(depois),
    };
  return null;
}

/** O que sobra na conexão, sem repetir. Lista vazia = a próxima migração encontra a conexão como estava. */
export function sobrasDeSessao(sql: string): string[] {
  const lista = comandos(sql);
  const sobras = lista.flatMap((comando, i) => {
    const sobra = criaSobra(comando);
    return sobra && !lista.slice(i + 1).some(sobra.some) ? [sobra.oQue] : [];
  });
  return [...new Set(sobras)];
}

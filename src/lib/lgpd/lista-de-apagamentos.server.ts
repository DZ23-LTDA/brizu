/**
 * A lista do que foi apagado, em arquivo no servidor (fora do banco, que um backup faz voltar no tempo).
 * Um arquivo de um dia nunca é regravado: a lista lida de um banco restaurado não apaga a boa.
 * A união dos arquivos, para reaplicar, está em scripts/db/unir-lista-de-apagamentos.mjs.
 */
import { randomUUID } from "node:crypto";
import { link, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

/** cobre o maior prazo de cópia de segurança do banco (30 dias) */
export const DIAS_DE_GUARDA = 35;
const NOME = /^apagamentos-(\d{4}-\d{2}-\d{2})(?:-\d{9})?\.json$/;

/** Grava a lista e devolve o nome do arquivo. A pasta não é criada: sem o volume, falha. */
export async function gravarLista(
  pasta: string,
  lista: Record<string, unknown>,
  agora = new Date(),
): Promise<string> {
  // um arquivo sem as três categorias pareceria uma gravação boa e não devolveria nada na restauração
  if (!["contas", "mensagens", "fichas"].every((tipo) => Array.isArray(lista[tipo])))
    throw new Error("lista de apagamentos fora do formato");
  const dia = agora.toISOString().slice(0, 10);
  const hora = agora.toISOString().slice(11, 23).replace(/\D/g, "");
  // antes de gravar: com o disco cheio, é a saída dos vencidos que abre espaço
  await apagarOsVencidos(pasta, agora).catch((e: unknown) =>
    logger.warn("[lista-de-apagamentos] vencidos não apagados", resumoDoErro(e)),
  );
  const rascunho = join(pasta, `.rascunho-${randomUUID()}`);
  try {
    const arquivo = await open(rascunho, "wx", 0o600);
    try {
      await arquivo.writeFile(JSON.stringify({ ...lista, gerado_em: agora.toISOString() }));
      await arquivo.sync();
    } finally {
      await arquivo.close();
    }
    // link não troca arquivo que já existe, e o nome só aparece com o conteúdo inteiro
    let nome = `apagamentos-${dia}.json`;
    try {
      await link(rascunho, join(pasta, nome));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      nome = `apagamentos-${dia}-${hora}.json`;
      await link(rascunho, join(pasta, nome));
    }
    return nome;
  } finally {
    await rm(rascunho, { force: true });
  }
}

async function apagarOsVencidos(pasta: string, agora: Date): Promise<void> {
  const limite = new Date(agora.getTime() - DIAS_DE_GUARDA * 86_400_000).toISOString().slice(0, 10);
  for (const nome of await readdir(pasta)) {
    const dia = NOME.exec(nome)?.[1];
    if (dia && dia < limite) await rm(join(pasta, nome), { force: true });
  }
}

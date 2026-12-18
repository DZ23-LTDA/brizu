/**
 * O cliente do Supabase sob demanda (hidratação do /agendar, fatia 3).
 *
 * Importar `./client` de forma estática põe o supabase-js (~44 KB comprimidos)
 * na carga inicial de toda página, disputando a banda com o JavaScript que
 * deixa a tela tocável. Quem usa o cliente na raiz, no carregamento das rotas
 * ou no /agendar pede por aqui: o pedaço baixa na primeira chamada, depois da
 * primeira tela.
 *
 * Todas as chamadas recebem a MESMA instância (o módulo `./client` é único e a
 * promessa fica guardada), então sessão, renovação do token e assinaturas de
 * `onAuthStateChange` continuam num cliente só. Se o pedaço não baixar (rede
 * caiu), a importação é esquecida e a próxima chamada tenta de novo; se só
 * demorar (download pendurado: `import()` não expira sozinho), quem espera
 * recebe erro no prazo e a mesma importação segue valendo.
 */
import type { supabase as ClienteSupabase } from "./client";

/** Quanto a importação do cliente pode demorar antes de valer como falha. */
export const PRAZO_DO_CLIENTE_MS = 15_000;

/**
 * Uma importação só (em voo ou concluída), compartilhada por todas as chamadas:
 * nunca há duas importações ao mesmo tempo, e só uma importação que FALHOU é
 * esquecida, para a próxima chamada tentar de novo. O prazo vale para cada
 * espera, não para a importação: quem passa do prazo recebe erro, e a mesma
 * importação continua valendo para as chamadas seguintes.
 */
export function carregadorSobDemanda<T>(
  importar: () => Promise<T>,
  prazoMs: number = PRAZO_DO_CLIENTE_MS,
): () => Promise<T> {
  let importacao: Promise<T> | null = null;
  return () => {
    importacao ??= importar().catch((erro: unknown) => {
      importacao = null;
      throw erro;
    });
    let prazo: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      importacao,
      new Promise<never>((_, recusar) => {
        prazo = setTimeout(() => recusar(new Error("cliente demorou demais")), prazoMs);
      }),
    ]).finally(() => clearTimeout(prazo));
  };
}

export const carregarSupabase: () => Promise<typeof ClienteSupabase> = carregadorSobDemanda(() =>
  import("./client").then((m) => m.supabase),
);

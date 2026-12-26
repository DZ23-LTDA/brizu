import type { SupabaseClient } from "@supabase/supabase-js";
import type { UIMessage } from "ai";
import { z } from "zod";

/** Pedido do chat: só a mensagem nova. Folga para o texto em UTF-8 e os campos da tela. */
export const CORPO_DO_CHAT_MAX_BYTES = 64 * 1024;
/** Uma pergunta escrita à mão; acima disso é texto colado para gastar modelo. */
const TEXTO_MAX = 4000;
/** 10 idas e voltas bastam para o assunto em curso; o resto só encarece cada resposta. */
const HISTORICO_MAX = 20;

const Mensagem = z.object({
  id: z.string().max(100).default("nova"),
  role: z.literal("user"),
  parts: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .max(10)
    .transform((partes) =>
      partes
        .flatMap((p) => (p.type === "text" && p.text ? [p.text] : []))
        .join("\n")
        .trim(),
    )
    .pipe(z.string().min(1).max(TEXTO_MAX)),
});

/**
 * A mensagem nova, a única coisa aproveitada do que o navegador manda: tem de ser
 * da pessoa e só texto. Histórico, resposta da Sofia, retorno de ferramenta e
 * instrução de sistema vindos dali são descartados. Null = pedido inválido.
 */
export function mensagemNova(messages: unknown): UIMessage | null {
  const lida = Mensagem.safeParse(Array.isArray(messages) ? messages.at(-1) : null);
  if (!lida.success) return null;
  const { id, parts: text } = lida.data;
  return { id, role: "user", parts: [{ type: "text", text }] };
}

/**
 * Últimas mensagens da conversa, do banco, da mais antiga para a mais nova. Chamar
 * depois de conferirEscopoDaThread. Erro de leitura lança.
 */
export async function historicoDaConversa(
  supabase: Pick<SupabaseClient, "from">,
  threadId: string,
): Promise<UIMessage[]> {
  const { data, error } = await supabase
    .from("sofia_messages")
    .select("id, role, parts, created_at")
    .eq("thread_id", threadId)
    .in("role", ["user", "assistant"])
    .order("created_at", { ascending: false })
    // pergunta e resposta são gravadas juntas, com a mesma hora: a pergunta vem antes
    .order("role", { ascending: true })
    .limit(HISTORICO_MAX);
  if (error) throw new Error(error.message);
  const linhas = (data ?? []) as Array<Pick<UIMessage, "id" | "role" | "parts">>;
  return linhas.map(({ id, role, parts }) => ({ id, role, parts })).reverse();
}

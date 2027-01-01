// Sobe o app em modo de desenvolvimento para uma prova de tela, no banco dito de propósito.
//
// O contêiner de teste traz no ambiente o endereço do banco compartilhado. Quem subia o app sem dizer o banco caía nele, e
// uma prova já gravou lá por engano (01/01/2027). Aqui, sem E2E_SUPABASE_URL o app não sobe.
//
//   E2E_SUPABASE_URL=http://127.0.0.1:54321 E2E_SUPABASE_PUBLISHABLE_KEY=... node scripts/e2e/subir-app.mjs --port 8080
//
// E2E_SUPABASE_SERVICE_ROLE_KEY só quando a prova precisa do servidor gravando.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** O ambiente do app. As chaves herdadas são de outro banco: só entram as que vieram junto com o endereço. */
export function ambienteDoApp(env) {
  const url = env.E2E_SUPABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "RECUSADO: diga o banco da prova em E2E_SUPABASE_URL. O endereço herdado do ambiente pode ser o do banco compartilhado. " +
        "Para usar um app que já está no ar, diga o endereço dele em E2E_BASE_URL.",
    );
  }
  const publica = env.E2E_SUPABASE_PUBLISHABLE_KEY ?? "";
  // vazia, e não ausente: assim o .env da pasta também não a traz de volta
  const herdadas = Object.keys(env).filter(
    (nome) => !nome.startsWith("E2E_") && /(^|_)(SUPABASE|SB|DATABASE|POSTGRES)_/.test(nome),
  );
  return {
    ...env,
    ...Object.fromEntries(herdadas.map((nome) => [nome, ""])),
    SUPABASE_URL: url,
    VITE_SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: publica,
    VITE_SUPABASE_PUBLISHABLE_KEY: publica,
    SUPABASE_SERVICE_ROLE_KEY: env.E2E_SUPABASE_SERVICE_ROLE_KEY ?? "",
    SB_SERVICE_ROLE_KEY: "",
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let env;
  try {
    env = ambienteDoApp(process.env);
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const app = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "dev", "--strictPort", ...process.argv.slice(2)],
    { env, stdio: "inherit" },
  );
  app.on("exit", (codigo) => process.exit(codigo ?? 1));
}

/**
 * Verificação pós-deploy da faxina de fotos: chama a rota com o MESMO segredo
 * que o pg_cron envia (o CRON_SECRET guardado no Vault) e exige 200. Se o
 * segredo do Vault e o do .env do site forem diferentes, a rota responde 401 e
 * esta verificação FALHA — o deploy não deve ser liberado.
 *
 * Uso (no servidor, depois do deploy):
 *   CRON_SECRET_DO_VAULT="$(psql "$DATABASE_URL" -Atc "select decrypted_secret from vault.decrypted_secrets where name='CRON_SECRET'")" \
 *   BASE_URL_DO_VAULT="$(psql "$DATABASE_URL" -Atc "select decrypted_secret from vault.decrypted_secrets where name='BARBER_HOOK_BASE_URL'")" \
 *   SITE_URL=https://brizu.com.br node scripts/verificar-faxina-deploy.mjs
 *
 * O segredo vem por variável de ambiente e nunca é impresso. O endereço que o
 * cron chama (BARBER_HOOK_BASE_URL do Vault) tem de ser o MESMO site testado.
 */
const site = (process.env.SITE_URL ?? "https://brizu.com.br").replace(/\/+$/, "");
const segredo = process.env.CRON_SECRET_DO_VAULT?.trim();
const baseDoVault = process.env.BASE_URL_DO_VAULT?.trim().replace(/\/+$/, "");
if (!baseDoVault) {
  console.error("Falta BASE_URL_DO_VAULT (o BARBER_HOOK_BASE_URL do Vault).");
  process.exit(2);
}
if (baseDoVault !== site) {
  console.error(`DEPLOY BLOQUEADO: o cron chama ${baseDoVault}, mas o site testado é ${site}.`);
  process.exit(1);
}
if (!segredo) {
  console.error("Falta CRON_SECRET_DO_VAULT (o valor do Vault).");
  process.exit(2);
}
const r = await fetch(`${site}/api/public/hooks/faxina-fotos`, {
  method: "POST",
  headers: { Authorization: `Bearer ${segredo}`, "Content-Type": "application/json" },
  body: "{}",
});
const corpo = await r.text();
if (r.status !== 200) {
  console.error(
    `DEPLOY BLOQUEADO: faxina respondeu ${r.status}. Confira se o CRON_SECRET do .env do site é o mesmo do Vault.`,
  );
  process.exit(1);
}
console.log(`Faxina OK: ${corpo}`);

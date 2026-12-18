// Run in the installed DSH runtime. Only the balance card owns its account request.
const { createRequire } = require("node:module");
const path = require("node:path");
const local = createRequire(process.argv[1]);
const home = process.argv[2];
const load = name => local("@deepseek-ai/" + name);
const card = local(path.join(home, "profiles/web/node_modules/dsh-plugin-balance-card"));
async function main() {
  const ctx = new (load("cordis").Context)();
  await ctx.plugin(load("cordis-plugin-timer").default);
  await ctx.plugin(load("dsh-credentials-local").default, { dshHome: home, watch: false });
  let snapshot;
  ctx.provide("webServer", {
    register(route) {
      if (route.path === "/ds-balance-card/snapshot") snapshot = route.handler;
      return () => {};
    },
  });
  await ctx.plugin(card);
  // Register the transport after activation to avoid the card's background poll.
  await ctx.plugin(load("dsh-subprocess-local").default);
  if (!snapshot) throw Error("missing snapshot");
  await snapshot({ url: "/ds-balance-card/snapshot" }, {
    writeHead() {},
    end(data) {
      const b = JSON.parse(data).balance;
      if (!b?.ok || !/^[A-Z]{3}$/.test(b.currency) ||
          typeof b.total !== "string" || !/^-?[0-9]+(?:[.][0-9]+)?$/.test(b.total)) throw Error("balance unavailable");
      process.stdout.write("VERRE_BALANCE " + JSON.stringify({
        currency: b.currency, total: b.total, fetchedAt: b.fetchedAt,
      }) + "\n", () => process.exit(0));
    },
  });
}
main().catch(() => process.exit(1));

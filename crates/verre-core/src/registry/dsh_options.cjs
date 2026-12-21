// Query DSH's installed API provider without booting the ACP app or opening a session.
const fs = require("node:fs");
const path = require("node:path");
const local = require("node:module").createRequire(process.argv.at(-2));
const home = process.argv.at(-1);
const load = name => local("@deepseek-ai/" + name);

async function catalog() {
  const yaml = local("yaml");
  const profile = path.dirname(local.resolve("@deepseek-ai/dsh-acp-app/package.json"));
  const layers = yaml.parse(fs.readFileSync(path.join(profile, "cordis.patch.yml"), "utf8"));
  const acp = layers.flatMap(layer => layer.insert ?? []).find(entry => entry.id === "acp");
  const patch = path.join(home, "profiles/acp/cordis.patch.yml");
  // Leave custom deployments to the real session. Never evaluate user YAML expressions.
  if (fs.existsSync(patch) && yaml.parse(fs.readFileSync(patch, "utf8"))?.length) return;
  const { provider, model } = acp.config;
  if (provider !== "deepseek-official" || !model) return;

  const ctx = new (load("cordis").Context)();
  await ctx.plugin(load("cordis-plugin-timer").default);
  await ctx.plugin(load("dsh-credentials-local").default, { dshHome: home, watch: false });
  await ctx.plugin(load("dsh-deepseek-auth").default);
  await ctx.plugin(load("dsh-llm").default);
  await ctx.plugin(load("dsh-llm-deepseek-api-key"));
  const models = [...await ctx.llm.listModels(provider)];
  const group = ctx.llm.listProviders().find(entry => entry.id === provider).name;
  // DSH ACP retains its default route even when the provider lists a newer Flash ID.
  if (!models.some(entry => entry.id === model)) models.unshift({ id: model, name: model });
  const route = id => JSON.stringify([provider, id]);
  const choices = models.map(({ id, name, description }) => ({ value: route(id), name, description, group }));
  const reasoning = {};
  for (const entry of models) {
    const { reasoning: levels } = await ctx.llm.resolveModelInfo(provider, entry.id);
    if (!levels?.efforts.length || !levels.defaultEffort) continue;
    reasoning[route(entry.id)] = {
      id: "reasoning_effort", name: "Reasoning effort", category: "thought_level",
      currentValue: levels.defaultEffort,
      choices: levels.efforts.map(({ id, name, description }) => ({ value: id, name, description })),
    };
  }
  return {
    model: { id: "model", name: "Model", category: "model", currentValue: route(model), choices },
    reasoning,
  };
}

catalog().then(result => {
  if (!result) return;
  process.stdout.write("VERRE_DSH_OPTIONS " + JSON.stringify(result) + "\n");
}).catch(() => { process.exitCode = 1; });

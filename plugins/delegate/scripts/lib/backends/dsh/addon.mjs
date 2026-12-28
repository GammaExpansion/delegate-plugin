// Runs inside DeepSeek Harness, as a plugin of it (patch.yml loads it), and adds the three
// things its SDK interface lacks:
//   - `delegate/hello`, sent once the harness is up: the model it uses by default and,
//     with DELEGATE_DSH_LIST=1, every model it knows of. An SDK client has to name a model
//     and has no way to ask for either.
//   - a message sent while a turn runs goes into that turn, at its next step. By itself the
//     SDK keeps it until the turn has ended.
//   - with DELEGATE_DSH_KEEP_MODEL=1 a resumed session goes on with the model it had. By
//     itself the SDK moves it to the one the client named. DELEGATE_DSH_EFFORT gives it
//     another reasoning effort all the same.
export const name = "delegate";
export const inject = ["agents", "llm", "agentDefaultModel"];

const ACCOUNT = "deepseek-account";
const API_KEY = "deepseek-official";

export function apply(ctx) {
  ctx.on("agent/created", async ({ agent, source }) => {
    agent.followup = (message) => agent.steer(message);
    if (source !== "resume" || process.env.DELEGATE_DSH_KEEP_MODEL !== "1") return;
    const wanted = process.env.DELEGATE_DSH_EFFORT;
    // A session stopped before its first request has none yet.
    const header = agent.session.requestHeader();
    if (!header && !wanted) return;
    const { provider, model, reasoningEffort } = header?.config ?? (await defaultModel());
    let effort = header?.adapterDefaults?.reasoningEffort ? undefined : reasoningEffort;
    if (wanted) {
      const efforts = await effortsOf(provider, model);
      if (!efforts.includes(wanted)) throw new Error(`${model} has no reasoning effort "${wanted}". Its efforts: ${efforts.join(", ") || "none"}`);
      effort = wanted;
    }
    agent.model.select({ provider, model, ...(effort === undefined ? {} : { reasoningEffort: effort }) });
  });

  const modelsOf = async (provider) => {
    try {
      return await ctx.llm.listModels(provider);
    } catch {
      return []; // Not signed in there, or out of reach.
    }
  };

  /** The model set as the default. Somebody signed in with an account has no API key for it. */
  const defaultModel = async () => {
    const set = ctx.agentDefaultModel.currentSelection();
    if (set.provider !== API_KEY || (await modelsOf(API_KEY)).length) return set;
    const [first, ...rest] = await modelsOf(ACCOUNT);
    if (!first) return set;
    return { provider: ACCOUNT, model: ([first, ...rest].find((model) => model.id === set.model) ?? first).id };
  };

  const effortsOf = async (provider, model) => {
    try {
      return ((await ctx.llm.resolveModelInfo(provider, model)).reasoning?.efforts ?? []).map((effort) => effort.id);
    } catch {
      return [];
    }
  };

  const catalogue = () =>
    Promise.all(
      ctx.llm.listProviders().map(async ({ id }) => {
        const models = await modelsOf(id);
        // A gateway can have hundreds, of every vendor. Of those only DeepSeek's are listed.
        const shown = models.length > 40 ? models.filter((model) => /deepseek/i.test(model.id)) : models;
        return {
          id,
          total: models.length,
          models: await Promise.all(shown.map(async (model) => ({ id: model.id, name: model.name, efforts: await effortsOf(id, model.id) })))
        };
      })
    );

  const hello = async () => {
    // Everything else the profile loads, the user's own providers among it, comes up first.
    await ctx.get("loader")?.await();
    const params = {
      default: await defaultModel(),
      providers: process.env.DELEGATE_DSH_LIST === "1" ? await catalogue() : ctx.llm.listProviders().map(({ id }) => ({ id }))
    };
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", method: "delegate/hello", params })}\n`);
  };
  hello().catch((error) => process.stderr.write(`delegate: ${error?.stack ?? error}\n`));
}

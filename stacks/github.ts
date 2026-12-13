/**
 * What CI needs to release, written into the GitHub repository: the `npm`
 * environment that npm's trusted publisher is bound to, and for the docs a
 * Cloudflare token scoped to the docs stack, the account it deploys to, and
 * the `prod` environment that holds both. Deploy it once, and again whenever
 * the token's permissions change or it needs rotating:
 *
 *   bun run deploy:github   (alchemy deploy -c stacks/github.ts --stage prod)
 *
 * The Alchemy profile must be allowed to create Cloudflare API tokens (the
 * Global API Key, or a token with `API Tokens Write`) in the account that
 * holds the `utopy.sh` zone. GitHub auth comes from `gh auth token` or
 * `GITHUB_TOKEN`.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const repo = { owner: "utopyin", repository: "effect-gpui" } as const;

/** The environment `.github/workflows/deploy-docs.yml` deploys from. */
export const ENVIRONMENT = "prod";

/**
 * The environment `.github/workflows/release.yml` publishes from. Bind the npm
 * trusted publisher to it, so only that job on `main` can publish.
 */
export const NPM_ENVIRONMENT = "npm";

export default Alchemy.Stack(
  "EffectGpuiGitHub",
  {
    providers: Cloudflare.providers().pipe(Layer.provideMerge(GitHub.providers())),
    state: Cloudflare.state(),
  },
  Effect.gen(function* () {
    const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;
    const account = `com.cloudflare.api.account.${accountId}`;

    // What `alchemy deploy` of alchemy.run.ts touches, and nothing else.
    const token = yield* Cloudflare.ApiToken.AccountApiToken("CIToken", {
      accountId,
      policies: [
        {
          effect: "allow",
          permissionGroups: [
            "Workers Scripts Write",
            "Account Settings Read",
            // `Cloudflare.state()` reads its bearer token from the Secrets Store
            // through a binding, which takes Write.
            "Secrets Store Write",
          ],
          resources: { [account]: "*" },
        },
        {
          // The docs' custom domain.
          effect: "allow",
          permissionGroups: ["Zone Read", "DNS Write", "Workers Routes Write"],
          resources: { [account]: { "com.cloudflare.api.account.zone.*": "*" } },
        },
      ],
    });

    yield* GitHub.Environment("NpmEnvironment", {
      ...repo,
      name: NPM_ENVIRONMENT,
      deploymentBranchPolicy: { customBranchPolicies: ["main"] },
    });

    // Only a job that names this environment sees its secrets. Releases deploy
    // from main (the release workflow) or from a release tag.
    const environment = yield* GitHub.Environment("ProdEnvironment", {
      ...repo,
      name: ENVIRONMENT,
      deploymentBranchPolicy: {
        customBranchPolicies: ["main"],
        customTagPolicies: ["effect-gpui@*"],
      },
    });

    yield* GitHub.Secret("CloudflareApiToken", {
      ...repo,
      environment,
      name: "CLOUDFLARE_API_TOKEN",
      value: token.value,
    });
    yield* GitHub.Secret("CloudflareAccountId", {
      ...repo,
      environment,
      name: "CLOUDFLARE_ACCOUNT_ID",
      value: Redacted.make(accountId),
    });
  }).pipe(Effect.orDie),
);

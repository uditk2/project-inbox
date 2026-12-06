# Releasing

## The Worker

Merging to main deploys the hosted Worker through `.github/workflows/deploy-cloudflare.yml`, once the repository variable `CLOUDFLARE_DEPLOY` is `true`. The workflow checks and tests the code, applies the D1 migrations, then deploys. Open a pull request, let the checks pass, and merge. Do not deploy by hand, and never commit `cloudflare/wrangler.jsonc` or any secret. The repository holds only the sample files. See [cloudflare/README.md](../cloudflare/README.md).

## The MCP package

`project-inbox-mcp` is the only package published to npm. Update its version in `packages/mcp/package.json` and its lockfile, commit to main, then publish the matching GitHub release, or run the `publish-mcp.yml` workflow by hand (it uses `scripts/publish-release.mjs`). It publishes with npm trusted publishing (OIDC and provenance), without a long-lived npm token. Complete security-key or OTP checks yourself, and never put tokens in chat or source code.

npm versions are immutable, so normal pushes run CI without publishing.

The root `project-inbox` package is private. Versions up to 0.3.0 on npm are the old local app. Deprecate them with `npm deprecate "project-inbox@<=0.3.0" "The local app was removed. Use the hosted Worker."` when you are ready, which needs your npm login.

[npm trusted publishing documentation](https://docs.npmjs.com/trusted-publishers/)

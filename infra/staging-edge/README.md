# Protected staging HTTPS

`staging.principle.tax` sends requests through Google-managed IAP to the
customer app. The [address root](../staging-edge-ip/) owns the static IP.
The [app root](../staging-app/) owns the service and private smoke caller.

This root manages the HTTPS frontend, backend, one reviewer grant, the
customer app endpoint and the IAP agent's individual invocation grant.
The [app checks](app.tf) reject a marker target, revision tag, URL mask,
missing unconditional IAP invocation or public service binding. Verify
approved membership and effective access separately.

**Only use this revision after verified adoption.** The [original import
declarations](https://github.com/stara-labs/principle/blob/f8eecf4667f487959d525e7b3f90769d0ac8b72a/infra/staging-edge/imports.tf)
are retained in history. A proposed creation of either app resource is a
stop. Use the [PRI-77 sequence](../../docs/decisions/pri-77-staging-edge-closeout.md)
to review the two legacy deletions. A merge does not apply this root.
Do not rerun historical apply jobs.

## Check the configuration locally

From this directory with OpenTofu 1.13.10, run the same offline checks as CI.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

All route and grant checks run on the complete root. With no imports the
mock provider no longer needs the temporary copy used during adoption.

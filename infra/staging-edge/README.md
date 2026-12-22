# Protected staging HTTPS

`staging.principle.tax` sends requests through Google-managed IAP to the
customer app. The [address root](../staging-edge-ip/) owns the static IP.
The [app root](../staging-app/) owns the service and private smoke caller.

This root manages the existing HTTPS frontend, backend and individual
reviewer grant. It **reads** the app endpoint group and Cloud Run policy.
It cannot create the app endpoint or grant anyone permission to invoke the
app. Planning stops for a marker target, revision tag, URL mask, missing
unconditional IAP invocation or public service binding. Verify the complete
approved membership and effective access separately.

The marker endpoint and its grant retain their existing state addresses.
Neither supplies the app route. **Do not apply this root.** Even a proposed
recreation of a missing legacy binding is a stop. A merge runs offline checks
and the normal customer release. The old edge apply workflow has been retired.
Do not rerun historical jobs.

## Check the configuration locally

Run here with OpenTofu 1.13.10. Tests use a mock provider and no cloud login.

```sh
tofu fmt -check -recursive
tofu init -backend=false -input=false -lockfile=readonly
tofu validate
tofu test
```

For live readback, ownership, state review and the separate retirement
decision, follow the [PRI-77 sequence](../../docs/decisions/pri-77-staging-edge-closeout.md).

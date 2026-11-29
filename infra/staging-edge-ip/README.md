# Staging DNS address

This independent OpenTofu root reserves one global external IPv4 address for
`staging.principle.tax`. It does not create HTTPS, IAP, or DNS. The subsequent
edge configuration references this address by name without replacing it.

Only a reviewed main merge runs the stateful CI apply. The plan must not
delete, replace, or update any resource. Add one Namecheap A record for
`staging` using the CI output. Leave the apex, www, and legacy host alone.

The address validation applies only to this root; it does not replace the
separate synthetic Cloud Run marker validation.

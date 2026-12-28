#!/usr/bin/env bash
# Installed only in staging-app-release.test.sh's temporary PATH. All commands are local fixtures.
set -euo pipefail

# The same execution structure appears under Job.spec.template and in the
# response from jobs execute --wait. Vary just one observed field per case.
migration_execution() {
  local target=$1 drift=$2
  jq -n --arg instance "$target" --arg image "$FIXTURE_JOB_IMAGE" \
    --arg action "${FIXTURE_ACTION:-migrate}" --arg project "${FIXTURE_SECRET_PROJECT:-principle-staging-202611}" '
    {
      image:$image, command:["sh","-c"], args:[("node src/migrate.ts " + $action + " && node src/migrate.ts seed")],
      env:[
        {name:"CLOUD_SQL_INSTANCE",value:$instance},
        {name:"DATABASE_URL",valueFrom:{secretKeyRef:{name:"fixture-alias",key:"27"}}}
      ]
    } as $container |
    {
      metadata:{labels:{
        "run.googleapis.com/job":"principle-staging-app-migration",
        "run.googleapis.com/jobUid":"fixture-uid",
        "run.googleapis.com/jobGeneration":"67"
      },annotations:{
        "run.googleapis.com/secrets":"fixture-alias:projects/\($project)/secrets/principle-staging-prisma-migration-database-url",
        "run.googleapis.com/network-interfaces":([{network:"principle-staging-app",subnetwork:"principle-staging-app-central"}] | tojson),
        "run.googleapis.com/vpc-access-egress":"private-ranges-only"
      }},
      status:{conditions:[{type:"Completed",status:"True"}],succeededCount:1},
      spec:{taskCount:1,parallelism:1,template:{spec:{
        maxRetries:0,timeoutSeconds:"300",
        serviceAccountName:"stage-app-migration@principle-staging-202611.iam.gserviceaccount.com",
        containers:[$container]
      }}}
    }
  ' | case "$drift" in
    none) cat;;
    account) jq '.spec.template.spec.serviceAccountName = "other@example.test"';;
    command) jq '.spec.template.spec.containers[0].command = ["node"]';;
    image) jq '.spec.template.spec.containers[0].image = "other"';;
    working-dir) jq '.spec.template.spec.containers[0].workingDir = "/other"';;
    volumes) jq '.spec.template.spec.volumes = [{name:"other"}]';;
    mount) jq '.spec.template.spec.containers[0].volumeMounts = [{name:"other",mountPath:"/other"}]';;
    extra-env) jq '.spec.template.spec.containers[0].env += [{name:"EXTRA",value:"unexpected"}]';;
    timeout) jq '.spec.template.spec.timeoutSeconds = "900"';;
    other-job) jq '.metadata.labels["run.googleapis.com/job"] = "other-job"';;
    replaced) jq '.metadata.labels["run.googleapis.com/jobUid"] = "other-uid"';;
    edited) jq '.metadata.labels["run.googleapis.com/jobGeneration"] = "68"';;
    unfinished) jq '.status.conditions[0].status = "Unknown"';;
    missing-result) jq 'del(.status.succeededCount)';;
    task-count) jq '.spec.taskCount = 2';;
    parallelism) jq '.spec.parallelism = 2';;
    retries) jq '.spec.template.spec.maxRetries = 1';;
    network) jq 'del(.metadata.annotations["run.googleapis.com/network-interfaces"])';;
    egress) jq '.metadata.annotations["run.googleapis.com/vpc-access-egress"] = "all-traffic"';;
    duplicate-target) jq '.spec.template.spec.containers[0].env |= . + [.[0]]';;
    missing-url) jq 'del(.spec.template.spec.containers[0].env[1])';;
    duplicate-url) jq '.spec.template.spec.containers[0].env |= . + [.[1]]';;
    alias) jq '.spec.template.spec.containers[0].env[1].valueFrom.secretKeyRef.name = "other"';;
    secret) jq '.metadata.annotations["run.googleapis.com/secrets"] = "fixture-alias:projects/principle-staging-202611/secrets/other"';;
    version) jq '.spec.template.spec.containers[0].env[1].valueFrom.secretKeyRef.key = "28"';;
    *) exit 99;;
  esac
}

printf '%s %s %s\n' "$2" "$3" "$4" >> "$FIXTURE/calls"
if [[ "${FIXTURE_NOISY:-}" == yes ]]; then
  echo 'sensitive-cloud-error https://example.invalid/ Authorization: Bearer private-token' >&2
  if [[ "$3" == execute && "$4" == *-smoke ]]; then echo 'sensitive-cloud-response'; fi
fi
case "$2 $3 $4" in
  "url-maps describe principle-staging-edge") printf '{"hostRules":[{"hosts":["staging.principle.tax"],"pathMatcher":"staging"}],"pathMatchers":[{"name":"staging","defaultService":"https://www.googleapis.com/compute/v1/projects/%s/global/backendServices/principle-staging-edge"}]}\n' "${FIXTURE_EDGE_PROJECT:-principle-staging-202611}" ;;
  "backend-services describe principle-staging-edge")
    [[ " $* " == *" --format=json(iap.enabled,backends[].group) "* ]] || exit 98
    [[ "${FIXTURE_EDGE_READ:-pass}" == pass ]] || exit 1
    printf '{"iap":{"enabled":%s},"backends":[{"group":"https://www.googleapis.com/compute/v1/projects/principle-staging-202611/regions/us-central1/networkEndpointGroups/principle-staging-app-neg"}]}\n' "${FIXTURE_IAP_ENABLED:-true}";;
  "network-endpoint-groups describe principle-staging-app-neg") printf '{"cloudRun":{"service":"%s","tag":"%s","urlMask":"%s"}}\n' "${FIXTURE_NEG_TARGET:-principle-staging-app}" "${FIXTURE_NEG_TAG:-}" "${FIXTURE_NEG_MASK:-}";;
  "services update-traffic principle-staging-app")
    [[ " $* " == *" --to-revisions=principle-staging-app-42-1=100 "* ]] || exit 99
    touch "$FIXTURE/promoted";;
  "docker images describe")
    [[ "$5" == "us-central1-docker.pkg.dev/principle-staging-202611/staging-app-images/app:$EXPECTED_SHA-42-1" ]] || exit 99
    [[ " $* " == *" --format=value(image_summary.digest) "* ]]
    printf '%s\n' "${FIXTURE_REGISTRY_DIGEST:-${DIGEST##*@}}";;
  "services describe principle-staging-app")
    if [[ -e "$FIXTURE/promoted" ]]; then
      printf '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"%s","percent":100}]}}\n' "${FIXTURE_ROUTED_REVISION:-principle-staging-app-42-1}"
    elif [[ -e "$FIXTURE/deployed" ]]; then
      pct="${FIXTURE_PERCENT:-100}"
      printf '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://app-hash-uc.a.run.app","traffic":[{"revisionName":"old","percent":%s},{"revisionName":"principle-staging-app-42-1","tag":"candidate","url":"https://candidate---app-hash-uc.a.run.app"}]}}\n' "$pct"
    else
      jq -n --arg target "${FIXTURE_SERVICE_TARGET-$MIGRATION_INSTANCE}" '
        {metadata:{annotations:{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},
          spec:{template:{spec:{containers:[{env:[{name:"CLOUD_SQL_INSTANCE",value:$target}]}]}}},
          status:{url:"https://app-hash-uc.a.run.app",traffic:[{revisionName:"old",percent:100}]}}'
    fi;;
  "jobs describe principle-staging-app-migration")
    if [[ " $* " == *" --format=json "* ]]; then
      [[ "${FIXTURE_READ:-ok}" == ok ]] || exit 1
      migration_execution "${FIXTURE_JOB_TARGET-$MIGRATION_INSTANCE}" "${FIXTURE_JOB_DRIFT:-none}" |
        jq '{metadata:{uid:"fixture-uid",generation:67},spec:{template:del(.metadata.labels,.status)}}'
    else echo "$4"; fi;;
  "jobs describe principle-staging-app-smoke")
    if [[ " $* " == *" --format=value(spec.template.spec.template.spec.containers[0].image) "* ]]; then
      echo "${FIXTURE_SMOKE_DIGEST:-$DIGEST}"
    else echo "$4"; fi;;
  "jobs update principle-staging-app-smoke") :;;
  "jobs execute principle-staging-app-migration")
    if [[ "${FIXTURE_EXECUTION_DRIFT:-none}" == empty ]]; then exit 0; fi
    [[ "${FIXTURE_MIGRATE:-pass}" == pass ]] || exit 1
    migration_execution "${FIXTURE_EXECUTION_TARGET-$MIGRATION_INSTANCE}" "${FIXTURE_EXECUTION_DRIFT:-none}";;
  "services update principle-staging-app")
    [[ " $* " == *" --no-traffic "* && " $* " == *" --tag candidate "* ]]
    touch "$FIXTURE/deployed";;
  "revisions describe principle-staging-app-42-1")
    if [[ " $* " == *" --format=json "* ]]; then
      jq -n --arg target "${FIXTURE_COLD_TARGET-$MIGRATION_INSTANCE}" --arg digest "${FIXTURE_DIGEST:-$DIGEST}" '
        {status:{imageDigest:$digest},spec:{containers:[{env:[{name:"CLOUD_SQL_INSTANCE",value:$target}]}]}}'
    else echo "${FIXTURE_DIGEST:-$DIGEST}"; fi;;
  "jobs execute principle-staging-app-smoke")
    if [[ -e "$FIXTURE/promoted" ]]; then
      [[ " $* " == *"APP_ORIGIN=https://app-hash-uc.a.run.app,APP_AUDIENCE=https://app-hash-uc.a.run.app,APP_TARGET=serving"* ]] || exit 99
      touch "$FIXTURE/serving-smoked"
      [[ "${FIXTURE_SERVING_SMOKE:-pass}" == pass ]]
    else
      if [[ "${FIXTURE_SMOKE:-pass}" == fail ]]; then exit 37; fi
      [[ " $* " == *" --wait "* && " $* " == *"APP_ORIGIN=https://candidate---app-hash-uc.a.run.app,"* ]]
    fi;;
  *) exit 99;;
esac

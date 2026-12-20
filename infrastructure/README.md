# ClearAir AI — AWS SAM Infrastructure & DynamoDB Foundation

> **Phase 5.2 Scope:** Local AWS SAM template, DynamoDB table schemas, least-privilege IAM policies, and cost-control configuration for `ap-south-1` (Mumbai).  
> **Do not deploy in Phase 5.2.** AWS Lambda handlers, EventBridge rules, API Gateway routes, Bedrock (Phase 6), and Amplify hosting (Phase 7) are staged in subsequent phases.

---

## 1. Directory Structure

```text
infrastructure/
  template.yaml                       # AWS SAM template (DynamoDB, Secrets placeholder, CloudWatch logs, IAM roles)
  samconfig.toml.example              # Parameterized SAM CLI template (copy to samconfig.toml locally when ready)
  README.md                           # Architecture, pagination, data integrity, security, and cost guide
  policies/
    ingest-lambda-policy.json         # Least-privilege policy for Phase 5.3 Ingestion Lambda
    read-lambda-policy.json           # Least-privilege policy for Phase 5.4 Read Lambdas
    eventbridge-invoke-policy.json    # Scoped EventBridge Scheduler invocation policy
  schemas/
    clearair-stations.schema.json     # Item contract for ClearAirStations
    clearair-measurements.schema.json # Item contract for ClearAirMeasurements
    openaq-secret.schema.json         # Expected Secrets Manager JSON structure (placeholder only)
```

---

## 2. DynamoDB Tables & Key Design

### Table 1: `ClearAirStations`
- **Billing Mode:** `PAY_PER_REQUEST` (On-Demand)
- **Primary Key:** `stationId` (`S`, Partition Key — e.g. `openaq-2860223`)
- **Global Secondary Indexes:**
  1. `CityObservedIndex` (`HASH`: `city`, `RANGE`: `lastObservedAtKey`)
  2. `CatalogPartitionIndex` (`HASH`: `countryCode`, `RANGE`: `lastObservedAtKey`)
- **Projection (`ProjectionType: INCLUDE`):** Both GSIs project only summary/list fields (`name`, `coordinates`, `latestPm25`, `latestPm10`, `pm25ObservedAt`, `pm10ObservedAt`, `lastObservedAt`, `lastIngestedAt`, `attribution`, etc.) and **omit** large nested `sensors[]` and `latestMeasurements[]` arrays. This keeps `GET /stations` and `GET /cities` queries lightweight and minimizes RCU consumption and 1 MB page overhead across all 788 Indian stations. Full sensor metadata is retrieved via `GetItem` on the base table for `GET /stations/{stationId}`.

### Table 2: `ClearAirMeasurements`
- **Billing Mode:** `PAY_PER_REQUEST` (On-Demand)
- **Partition Key:** `stationPollutantKey` (`S`) = `${stationId}#${pollutant}` (e.g. `openaq-2860223#pm25`)
- **Sort Key:** `observedAtSensorKey` (`S`) = `${observedAt}#${sensorId}#${measurementId}`
  - **Why composite instead of hour-only?** Multiple sensor observations (e.g., 15-minute intervals or multiple co-located sensors for the same pollutant) can occur within the same UTC hour. An hour-only sort key would silently overwrite sub-hourly readings. Appending `#${sensorId}#${measurementId}` preserves every distinct observation in strict chronological UTC order.
- **DynamoDB TTL:** Enabled on `expiresAtEpoch` (Number, Unix epoch seconds). Ingestion computes `Math.floor(Date.parse(observedAt) / 1000) + MeasurementTtlDays * 86400` (default **90 days**).

---

## 3. Data Integrity & Pagination Rules

### A. DynamoDB `Query` Pagination (`LastEvaluatedKey`)
DynamoDB `Query` responses return at most **1 MB** of data per call (or `Limit` items). Read and ingestion Lambdas must never assume a single `Query` returns all items:

```ts
let exclusiveStartKey: Record<string, unknown> | undefined;
const items: Record<string, unknown>[] = [];

do {
  const page = await ddb.send(
    new QueryCommand({
      TableName: tableName,
      IndexName: indexName,
      KeyConditionExpression: "countryCode = :cc",
      ExpressionAttributeValues: { ":cc": "IN" },
      ScanIndexForward: false, // newest lastObservedAtKey first
      ExclusiveStartKey: exclusiveStartKey,
    })
  );
  if (page.Items) items.push(...page.Items);
  exclusiveStartKey = page.LastEvaluatedKey;
} while (exclusiveStartKey);
```

Safety guardrails for production Lambdas:
- Use `Query` on `CatalogPartitionIndex` / `CityObservedIndex` / `stationPollutantKey` — **never** `dynamodb:Scan`.
- Pass bounded `observedAtSensorKey BETWEEN :start AND :end` ranges when querying `ClearAirMeasurements`.
- Apply an explicit safety page/item cap in API handlers to guard against runaway pagination loops.

### B. Duplicate Ingestion Protection (Idempotency)
EventBridge schedules deliver at-least-once invocations, and overlapping 30-minute telemetry windows can re-fetch recent hours.
- Each OpenAQ measurement maps deterministically to `observedAt` (UTC ISO-8601 `period.datetimeTo.utc ?? period.datetimeFrom.utc`), `sensorId` (`openaqSensorId`), and `measurementId` (deterministic `${openaqSensorId}-${Date.parse(observedAt)}`).
- Because `stationPollutantKey` + `observedAtSensorKey` uniquely identifies each sensor observation, `PutItem` / `BatchWriteItem` overwrites the identical key idempotently — **no duplicate rows** are created if ingestion runs twice for the same window.

### C. Stale, Missing, and Unavailable Measurements
- Missing readings (`value === null`) are **never** coerced to `0`.
- When OpenAQ reports `value: null`, or no reading exists for an hourly slot in the UI timeline, `value` remains `null` and `isMissing` is `true` (or omitted in raw storage and emitted as an explicit `null` gap when assembling `StationHistory.hourly`).
- Stale channels (e.g., GK1 PM10 observed 703 days ago) remain recorded with their true `pm10ObservedAt` timestamp so the freshness engine (`src/lib/freshness.ts`) classifies them as `Stale` and excludes them from current severity bands and live alerts.

### D. Separation of `observedAt` vs `ingestedAt`
- `observedAt` / `lastObservedAt` / `pm25ObservedAt` / `pm10ObservedAt` **always** store the environmental sensor's true UTC measurement timestamp reported by OpenAQ.
- `ingestedAt` / `lastIngestedAt` record when the ClearAir ingestion pipeline wrote the record to DynamoDB.
- Freshness (`Live`, `Delayed`, `Stale`, `Unavailable`) is evaluated strictly from `observedAt` — **never** from `ingestedAt`, ensuring delayed or offline stations are never falsely presented as live telemetry.

---

## 4. Secrets Manager Setup (`clearair/openaq-api-key`)

The SAM template provisions `OpenAQApiKeySecret` with a **non-functional placeholder**:

```json
{
  "OPENAQ_API_KEY": "PLACEHOLDER_ONLY",
  "OPENAQ_BASE_URL": "https://api.openaq.org/v3"
}
```

**Do not commit real API keys into Git or `samconfig.toml`.** After the stack is deployed in a later phase, populate the secret out-of-band using either:
1. **AWS Console (`ap-south-1`)**: Secrets Manager -> `clearair/openaq-api-key` -> *Retrieve secret value* -> *Edit* -> replace `PLACEHOLDER_ONLY` with the real key.
2. **AWS CLI (using a local non-committed JSON file or secure input, avoiding shell history)**:
   ```bash
   aws secretsmanager put-secret-value \
     --region ap-south-1 \
     --secret-id clearair/openaq-api-key \
     --secret-string file://openaq-secret.local.json
   ```
   Delete `openaq-secret.local.json` immediately after updating Secrets Manager.

---

## 5. Cost-Control Configuration & Billing Notes

Configured defaults in `infrastructure/template.yaml`:
- **DynamoDB `PAY_PER_REQUEST`**: Zero baseline hourly cost when idle (vs provisioned RCU/WCU charges).
- **DynamoDB TTL (`expiresAtEpoch`, 90 days)**: Automatic background expiration of old time-series records at **$0** deletion WCU cost.
- **CloudWatch Log Retention (`7 days`)**: Explicitly applied to all planned Lambda log groups so logs do not accumulate indefinitely.
- **No VPC / No NAT Gateway**: Lambdas execute in AWS-managed default networking with outbound HTTPS to OpenAQ and regional DynamoDB access, avoiding ~$32/month NAT Gateway charges.
- **No API Gateway Response Caching**: Disabled to avoid fixed hourly cache node charges (~$14.40/month minimum).
- **No X-Ray Active Tracing (`Tracing: PassThrough`)** and no custom paid CloudWatch alarms/dashboards beyond standard logs.
- **30-Station / 30-Minute Ingestion Cap**: Limits EventBridge telemetry polling to the top 30 active Indian stations every 30 minutes (`IngestionTargetStationCount = 30`).

### Possible AWS Charges & Free-Tier Eligibility Notes
*(Do not assume free credits are active on your AWS account; check AWS Billing & Cost Management in `ap-south-1`.)*
- **AWS Secrets Manager**: Charged per secret stored (~$0.40/secret/month) plus API call fees (~$0.05 per 10,000 `GetSecretValue` calls). Caching the secret in warm Lambda memory keeps API call charges negligible.
- **Amazon DynamoDB**: On-Demand charges per million write/read request units plus GB-month storage after any applicable AWS Free Tier limits (Always Free tier offers 25 GB storage + 25 WCUs/RCUs for *provisioned* mode, whereas On-Demand is billed per request unit once outside any promotional credits). Monitor RCU/WCU volume in Billing.
- **Amazon CloudWatch Logs**: Billed per GB ingested and stored after the monthly Always Free allowance (5 GB ingestion/archive). Keeping retention at 7 days and concise JSON logging controls this cost.
- **AWS Lambda / EventBridge / API Gateway (Future Phases 5.3–5.4)**: Billed per invocation/duration and per million API requests after any applicable Free Tier quotas.

---

## 6. Local Validation Commands (Non-Provisioning)

Run these offline checks without deploying any AWS resources:

```powershell
# Local validation steps (when AWS SAM CLI is installed)
sam validate -t infrastructure/template.yaml --region ap-south-1
sam validate -t infrastructure/template.yaml --lint

# Existing application TypeScript and test suite
npm run typecheck
npm test
```

---

## 7. API Gateway CORS & Future AWS Amplify Domain (Phase 7)

- API Gateway REST `Cors.AllowOrigin` and `GatewayResponses` (`DEFAULT_4XX`, `DEFAULT_5XX`) return a **single static origin** (`PrimaryCorsOrigin`, defaulting to `http://localhost:3000`). Mock `OPTIONS` preflight responses and gateway-level errors do not dynamically reflect multiple origins.
- Lambda handlers validate the incoming `Origin` header against the comma-separated `ALLOWED_ORIGINS` environment variable and only emit `Access-Control-Allow-Origin` for explicitly allowed origins.
- When deploying AWS Amplify Hosting in Phase 7, override parameters cleanly:
  - `PrimaryCorsOrigin=https://<branch>.<appId>.amplifyapp.com` (or custom domain)
  - `AllowedCorsOrigins=https://<branch>.<appId>.amplifyapp.com,http://localhost:3000`
  (If concurrent `OPTIONS` preflight support for both localhost and Amplify is needed simultaneously later, route `OPTIONS` to a lightweight Lambda handler instead of API Gateway's static mock integration.)


---

## 8. Phase 6.6 Hackathon Cost Protection, Passcode Auth & Safe Shutdown

### A. Assistant Protection Summary
- **Route-Specific API Gateway Throttle (`POST /~1assistant~1query`):** Throttled to `1` request/sec steady-state and `3` burst (`AssistantThrottleRateLimit=1`, `AssistantThrottleBurstLimit=3`), while read endpoints keep the stage setting (`10 req/s`, burst `20`).
- **Optional Reserved Concurrency:** `ClearAirAssistantFunction` sets `ReservedConcurrentExecutions: 3` by default (zero provisioned concurrency). Pass `AssistantReservedConcurrency=-1` if your AWS account unreserved concurrency headroom does not allow reserving `3`.
- **Server-Side Demo Passcode (`clearair/assistant-passcode`):**
  - Stored in its own Secrets Manager secret (`AssistantPasscodeSecret`), separate from `OpenAQApiKeySecret`, and cached in warm Lambda memory for 15 minutes.
  - Adding a second Secrets Manager secret adds a small monthly secret storage fee (~$0.40/month per secret plus ~$0.05/10,000 calls) while keeping `OPENAQ_API_KEY` isolated from the assistant role.
  - Populate post-deploy via AWS Console or CLI with `{"ASSISTANT_DEMO_PASSCODE":"<your-demo-passcode>"}` (never commit, never place in `NEXT_PUBLIC_*`, and never store in browser `localStorage`).
- **Truthfulness Note:** Neither API Gateway throttling, Lambda reserved concurrency, nor AWS Budgets acts as a guaranteed hard monthly spending cap against continuous automated traffic. Setting `ReservedConcurrentExecutions=0` or removing the route is the immediate shutoff control.

### B. Operational Shutoff & Post-Hackathon Cleanup
1. **Disable Live Assistant Immediately (Keep Dashboard Working):**
   ```powershell
   aws lambda put-function-concurrency --region ap-south-1 --function-name clearair-dev-assistant-query --reserved-concurrent-executions 0
   ```
2. **Disable Scheduled OpenAQ Ingestion:**
   ```powershell
   aws scheduler update-schedule --region ap-south-1 --name clearair-dev-openaq-ingest-30m --state DISABLED ...
   ```
   (Or disable `clearair-dev-openaq-ingest-30m` directly in AWS EventBridge Scheduler Console.)
3. **Remove Deployed CloudFormation / SAM Stack:**
   ```powershell
   sam delete --stack-name clearair-ai-foundation-dev --region ap-south-1
   ```
4. **Clean Up Retained Resources After `sam delete` (`DeletionPolicy: Retain`):**
   `ClearAirStations`, `ClearAirMeasurements`, `clearair/openaq-api-key`, and `clearair/assistant-passcode` have `DeletionPolicy: Retain` to protect data against accidental stack rollbacks. To stop all ongoing storage/secret billing after the hackathon, delete them manually in `ap-south-1`:
   - Delete DynamoDB tables `ClearAirStations` and `ClearAirMeasurements`.
   - Force-delete Secrets Manager secrets `clearair/openaq-api-key` and `clearair/assistant-passcode` (`aws secretsmanager delete-secret --force-delete-without-recovery`).
   - Delete any Amplify app if hosted in Phase 7.
5. **Monitor AWS Spending:** Configure AWS Budgets email alerts and review **AWS Cost Explorer** + **AWS Billing -> Bills** (`ap-south-1`) filtered by service (`Amazon Bedrock`, `Amazon DynamoDB`, `AWS Secrets Manager`, `Amazon API Gateway`, `AWS Lambda`, `Amazon CloudWatch`).

---

## 9. Phase 6.7 Bedrock-Independent Provider & AWS Free Plan Compatibility

### A. Configurable `ASSISTANT_PROVIDER`
- **Default (`analytics`):** `ClearAirAssistantFunction` routes `POST /assistant/query` to `AWS Analytics Engine` (`infrastructure/functions/lib/analytics-assistant.ts`), performing **zero** Bedrock calls while reusing `assistant-context.ts`, DynamoDB `ClearAirStations`/`ClearAirMeasurements` queries, intent classification, deterministic source attribution, statistical trend/moving-average/anomaly/short-term-estimate logic, and passcode verification.
- **Optional (`bedrock`):** Passing `AssistantProvider=bedrock` deploys `AssistantBedrockInvokePolicy` (`UseBedrockProvider` condition) and enables `BEDROCK_MODEL_ID`, `BEDROCK_REGION`, and `BEDROCK_MAX_TOKENS`.

### B. AWS Free Plan Compatibility Audit
1. **CloudFormation (`AWS::Serverless-2016-10-31`) & SAM CLI:** Free to orchestrate native `AWS::*` resources; only provisioned resources incur billing.
2. **S3 Deployment Artifacts (`sam deploy --resolve-s3`):** Uses an S3 bucket for Lambda bundles (7 esbuild zips < 10 MB total). Counts against S3 5 GB / request allowances or promotional credits.
3. **Lambda (`nodejs22.x`, `arm64`):** Covered by free-tier / account credits, **but** low new-account concurrency quotas (e.g. 10 total) may reject `ReservedConcurrentExecutions: 3`; override with `AssistantReservedConcurrency=-1` if needed.
4. **API Gateway REST & DynamoDB (`PAY_PER_REQUEST`) & CloudWatch Logs (`7-day retention`):** Supported on Free Plan via credits/allowances.
5. **EventBridge Scheduler (`ScheduleV2`):** Includes 14M Always-Free invocations/month; `rate(30 minutes)` uses ~1,440/month.
6. **Secrets Manager (`OpenAQApiKeySecret`, `AssistantPasscodeSecret`):** **No permanent free tier** (~$0.40/secret/month + API calls); consumes Free Plan promotional credits and stops/closes if credits expire.
7. **Amazon Bedrock:** **Blocked on this Free Plan account** (`ResourceNotFoundException` on Anthropic form and `ValidationException: Operation not allowed` on Nova 2 Lite). Keeping `AssistantProvider=analytics` avoids Bedrock blockers entirely.
8. **AWS Amplify Hosting (Phase 7):** Optional; if Free Plan restricts SSR compute or exceeds credits, run Next.js locally against API Gateway (`NEXT_PUBLIC_CLEARAIR_API_URL`) or host statically where appropriate.

### C. Local SAM Testing Alternative (Without Cloud Deployment)
When cloud deployment is unavailable or blocked:
```powershell
# 1. Validate and build locally
sam validate --lint --template infrastructure/template.yaml
sam build --template infrastructure/template.yaml

# 2. Local API simulation with Docker (when Docker Desktop is running)
sam local start-api --region ap-south-1 --env-vars local-env.json
# Or invoke a single function locally with an event fixture:
sam local invoke ClearAirAssistantFunction --event tests/fixtures/assistant-event.json
```
*(In `local-env.json`, supply local `ASSISTANT_PROVIDER=analytics`, `ASSISTANT_DEMO_PASSCODE`, and local/DynamoDB-Local endpoint without committing secrets.)*

---

## 10. Production Amplify & CORS Configuration

- **Production Frontend (AWS Amplify):** `https://clearair.amplify.app`
- **Backend API Gateway (`ap-south-1`):** `https://y37ii0c8t0.execute-api.ap-south-1.amazonaws.com/dev`
- **Required Public Amplify Environment Variables** *(no private credentials or passcodes)*:
  - `NEXT_PUBLIC_CLEARAIR_API_URL=https://y37ii0c8t0.execute-api.ap-south-1.amazonaws.com/dev`
  - `NEXT_PUBLIC_CLEARAIR_DATA_MODE=api`
- **CORS Stack Parameters (explicit allowlist, no wildcards):**
  - `PrimaryCorsOrigin`: `https://clearair.amplify.app` *(used by API Gateway mock `OPTIONS` preflight and `GatewayResponses` `DEFAULT_4XX`/`DEFAULT_5XX`)*
  - `AllowedCorsOrigins`: `https://clearair.amplify.app,http://localhost:3000` *(evaluated dynamically by Lambda runtime responses in `http-response.ts` with `Vary: Origin`)*
  - `X-ClearAir-Passcode` is permitted on `Access-Control-Allow-Headers` for authenticated `POST /assistant/query` calls (passcode stays ephemeral in browser memory only).
- **Important API Gateway Stage Note:** When updating `PrimaryCorsOrigin` on an existing SAM REST API stack, also refresh the stage deployment so mock `OPTIONS` preflight responses reflect the new origin:
  ```powershell
  aws apigateway create-deployment --rest-api-id <REST_API_ID> --stage-name dev --region ap-south-1 --description "Refresh dev stage for production CORS preflight"
  ```
- **Completed `dev` Stage Refresh (Phase 9.2.1):**
  - Previous deployment ID (rollback target): `sz0yh3` (`2026-12-19T20:15:57+05:30`)
  - Current deployment ID: `097r5z` (`2026-12-20T14:14:05+05:30`)
  - Drift note: Updating the `dev` stage's `deploymentId` outside CloudFormation points the stage at the latest reviewed OpenAPI `Body` (`PrimaryCorsOrigin=https://clearair.amplify.app`); stage throttling (`10/20` default, `1/3` on `POST /assistant/query`) and caching (`false`) are unchanged.
  - Rollback command (if needed):
    ```powershell
    aws apigateway update-stage --rest-api-id y37ii0c8t0 --stage-name dev --region ap-south-1 --patch-operations op=replace,path=/deploymentId,value=sz0yh3
    ```
- **Latest Controlled Ingestion & Coverage Limitations (Phase 9.3, `2026-12-20T08:48:52Z`):**
  - Single invocation status: `ok` (`28,363 ms`, `788` catalog stations, `30` enriched, `758` catalog-only updates, `7,262` measurements written, `0` HTTP `429` errors, `0` failed stations, `0` unprocessed DynamoDB writes).
  - Resulting coverage: `49` stations with PM2.5 (`15` fresh, `13` delayed, `21` stale, `739` unavailable) and `18` stations with PM10 (`0` fresh, `13` delayed, `5` stale, `770` unavailable). `All Cities` 24h aggregate samples up to `4` stations (`X-Sampled-Stations: 4`, `X-Pm25-Stations: 4`, `X-Pm10-Stations: 1`; not a nationwide average).
  - Metro gaps: Chennai (`12` catalog-only, `0` enriched), New Delhi (`1` enriched, stale), and Mumbai (`1` enriched, stale) remain outside the latest top-30 freshest OpenAQ window. Missing readings stay `null`/`Unavailable`.
- **Active Runtime Defaults:** `ASSISTANT_PROVIDER=analytics` (Bedrock-independent), `IngestionScheduleState=DISABLED`, `IngestionTargetStationCount=30`, `MeasurementTtlDays=90`, `CloudWatchLogRetentionDays=7`.

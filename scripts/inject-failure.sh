#!/usr/bin/env bash
# Inject a poison payment: no "amount", so the worker refuses to process it.
# After 3 failed receives SQS moves it to the DLQ and the pager chain fires.
set -euo pipefail

QUEUE_URL=$(pulumi stack output paymentQueueUrl)

aws sqs send-message \
    --queue-url "$QUEUE_URL" \
    --message-body '{"orderId":"4712","currency":"EUR"}'

echo "Poison payment injected. Within a few minutes the DLQ alarm fires and"
echo "PagerDuty opens an incident on: $(pulumi stack output pagerdutyServiceUrl)"

#!/usr/bin/env bash
# Send a valid payment message; the worker processes and deletes it.
set -euo pipefail

QUEUE_URL=$(pulumi stack output paymentQueueUrl)

aws sqs send-message \
    --queue-url "$QUEUE_URL" \
    --message-body '{"orderId":"4711","amount":"49.99","currency":"EUR"}'

echo "Sent a valid payment. Check the worker log:"
echo "  aws logs tail $(pulumi stack output logGroupName) --follow"

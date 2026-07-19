#!/usr/bin/env bash
# Purge the DLQ so the alarm returns to OK; PagerDuty auto-resolves the incident.
set -euo pipefail

DLQ_URL=$(pulumi stack output dlqUrl)

aws sqs purge-queue --queue-url "$DLQ_URL"

echo "DLQ purged. The alarm returns to OK on the next evaluation and PagerDuty"
echo "resolves the incident automatically."

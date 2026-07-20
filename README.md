# Incident Response as Code: a Fargate Payment Service That Pages You

Companion repository for the Pulumi blog post [Incident Response as Code: Managing PagerDuty with Pulumi](https://www.pulumi.com/blog/incident-response-as-code-pagerduty-pulumi/).

One Pulumi program deploys a payment worker on AWS Fargate **and** the PagerDuty side that watches it: the service, the escalation policy, and the CloudWatch integration. Then you inject a poison payment and watch the whole chain fire, from a failed message all the way to a phone buzzing, with no copy-pasted integration keys anywhere.

```mermaid
flowchart LR
    You([inject-failure.sh]) -->|"poison payment"| Q["SQS payment queue"]
    W["Fargate payment worker"] -->|"cannot process,<br/>3 receives"| Q
    Q -->|"redrive"| DLQ["Dead-letter queue"]
    DLQ --> Alarm["CloudWatch alarm"]
    Alarm --> SNS["SNS topic"]
    SNS -->|"integration key"| PD["PagerDuty: Payment Service"]
    PD --> OnCall([Your phone])
```

## What gets created

| Side | Resources |
|------|-----------|
| PagerDuty | Payment Service, escalation policy targeting you, Amazon CloudWatch integration |
| AWS | SQS payment queue + dead-letter queue (redrive after 3 failed receives), CloudWatch alarm on the DLQ, SNS topic + subscription to PagerDuty, ECS cluster + Fargate payment worker, IAM roles, log group |

The payment worker is intentionally simple: the plain AWS CLI container image running a shell loop. It receives payment messages, "processes" everything that has an `amount`, and leaves anything else for SQS to retry. After three failed receives, SQS moves the message to the dead-letter queue, and the pager chain takes over.

## Prerequisites

- [Pulumi CLI](https://www.pulumi.com/docs/iac/download-install/) and a [Pulumi Cloud account](https://app.pulumi.com/signup)
- AWS credentials with permissions for SQS, SNS, CloudWatch, ECS, IAM, and Logs
- A PagerDuty account and an account-level REST API key (**Integrations** > **API Access Keys**)

## Configuration

```bash
npm install
pulumi stack init dev
pulumi config set pagerduty:token --secret     # your REST API key
pulumi config set pagerduty-email you@example.com  # the PagerDuty user to page
pulumi config set aws:region eu-central-1      # any region you like
```

Or do it the way the blog post does and keep the token in a [Pulumi ESC](https://www.pulumi.com/docs/esc/) environment referenced from `Pulumi.dev.yaml`:

```yaml
environment:
  - your-project/your-auth-env
```

## Deploy

```bash
pulumi up
```

## Break it

Send a valid payment first and check the worker log; it processes fine:

```bash
./scripts/send-payment.sh
```

Now inject a payment the worker cannot process (no `amount`):

```bash
./scripts/inject-failure.sh
```

Within a few minutes: the message bounces three times, lands in the DLQ, the CloudWatch alarm flips to `ALARM`, SNS forwards it to PagerDuty, and an incident opens on **Payment Service**, paging whoever the escalation policy says. Watch it arrive at the URL in the `pagerdutyServiceUrl` stack output.

## Recover

```bash
./scripts/recover.sh
```

Purging the dead-letter queue lets the alarm return to `OK`, and because the alarm's OK action posts to the same SNS topic, PagerDuty resolves the incident on its own. No manual clicking, in either direction.

## Clean up

```bash
pulumi destroy
```

## Reusable component

The `OnCallService` bundle also ships as a Pulumi component package in [`oncall-component/`](./oncall-component/), published to the Pulumi IDP Private Registry. Consumers in the org add it with:

```bash
pulumi package add ediri/oncall-service
```

## License

Apache-2.0

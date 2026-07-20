# OnCallService

A PagerDuty-backed on-call service with its AWS alerting plumbing, packaged as a reusable Pulumi component. One resource gives you:

- a PagerDuty service wired to the escalation policy you pass in
- an Amazon CloudWatch integration on that service
- an SNS topic whose HTTPS subscription carries the PagerDuty integration key, auto-confirmed

Point your CloudWatch alarms (both `alarmActions` and `okActions`) at `alarmTopicArn`, and incidents open when an alarm fires and resolve when it clears. The integration key never touches a clipboard.

From the blog post [Incident Response as Code: Managing PagerDuty with Pulumi](https://www.pulumi.com/blog/incident-response-as-code-pagerduty-pulumi/).

## Usage

Add the component to your project:

```bash
pulumi package add oncall-service
```

Then give every service a pager by default:

```typescript
import * as oncall from "@pulumi/oncall-service";

const checkout = new oncall.OnCallService("checkout", {
    displayName: "Checkout API",
    escalationPolicy: escalation.id,
});

new aws.cloudwatch.MetricAlarm("checkout-5xx", {
    // ... your alarm ...
    alarmActions: [checkout.alarmTopicArn],
    okActions: [checkout.alarmTopicArn],
});
```

## Inputs

| Name | Type | Description |
|------|------|-------------|
| `displayName` | `string` | The human-readable name of the PagerDuty service |
| `escalationPolicy` | `string` | The ID of the escalation policy that decides who gets paged |

## Outputs

| Name | Description |
|------|-------------|
| `alarmTopicArn` | The ARN of the SNS topic to use in alarm and OK actions |
| `serviceId` | The ID of the PagerDuty service |
| `serviceUrl` | The URL of the PagerDuty service in the web UI |

## Configuration

The underlying providers need credentials: `pagerduty:token` for PagerDuty and standard AWS credentials for the SNS side.

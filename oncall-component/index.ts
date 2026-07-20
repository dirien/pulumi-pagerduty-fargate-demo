import * as aws from "@pulumi/aws";
import * as pagerduty from "@pulumi/pagerduty";
import * as pulumi from "@pulumi/pulumi";

export interface OnCallServiceArgs {
    /**
     * The human-readable name of the PagerDuty service, e.g. "Checkout API".
     */
    displayName: pulumi.Input<string>;
    /**
     * The ID of the PagerDuty escalation policy that decides who gets paged.
     */
    escalationPolicy: pulumi.Input<string>;
}

/**
 * A PagerDuty-backed on-call service with its AWS alerting plumbing: the
 * PagerDuty service, an Amazon CloudWatch integration, and an SNS topic whose
 * subscription carries the integration key. Point your CloudWatch alarms at
 * `alarmTopicArn` and incidents open and resolve themselves.
 */
export class OnCallService extends pulumi.ComponentResource {
    /**
     * The ARN of the SNS topic to use in CloudWatch alarm and OK actions.
     */
    public readonly alarmTopicArn: pulumi.Output<string>;
    /**
     * The ID of the PagerDuty service.
     */
    public readonly serviceId: pulumi.Output<string>;
    /**
     * The URL of the PagerDuty service in the web UI.
     */
    public readonly serviceUrl: pulumi.Output<string>;

    constructor(name: string, args: OnCallServiceArgs, opts?: pulumi.ComponentResourceOptions) {
        super("oncall-service:index:OnCallService", name, args, opts);

        const service = new pagerduty.Service(name, {
            name: args.displayName,
            escalationPolicy: args.escalationPolicy,
            autoResolveTimeout: "14400",
            acknowledgementTimeout: "600",
        }, { parent: this });

        const cloudwatch = pagerduty.getVendorOutput({ name: "Amazon CloudWatch" });

        const integration = new pagerduty.ServiceIntegration(name, {
            name: "Amazon CloudWatch",
            service: service.id,
            vendor: cloudwatch.id,
        }, { parent: this });

        const alarmTopic = new aws.sns.Topic(name, {}, { parent: this });

        new aws.sns.TopicSubscription(name, {
            topic: alarmTopic.arn,
            protocol: "https",
            endpoint: pulumi.interpolate`https://events.pagerduty.com/integration/${integration.integrationKey}/enqueue`,
            endpointAutoConfirms: true,
        }, { parent: this });

        this.alarmTopicArn = alarmTopic.arn;
        this.serviceId = service.id;
        this.serviceUrl = service.htmlUrl;

        this.registerOutputs({
            alarmTopicArn: this.alarmTopicArn,
            serviceId: this.serviceId,
            serviceUrl: this.serviceUrl,
        });
    }
}

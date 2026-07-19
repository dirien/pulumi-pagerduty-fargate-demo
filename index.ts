import * as aws from "@pulumi/aws";
import * as pagerduty from "@pulumi/pagerduty";
import * as pulumi from "@pulumi/pulumi";

const config = new pulumi.Config();
const onCallEmail = config.require("pagerduty-email");

// --- PagerDuty: who gets woken up, and for what ---

const me = pagerduty.getUserOutput({ email: onCallEmail });

const escalation = new pagerduty.EscalationPolicy("payments-escalation", {
    name: "Payments Escalation Policy",
    numLoops: 2,
    rules: [{
        escalationDelayInMinutes: 15,
        targets: [{
            type: "user_reference",
            id: me.id,
        }],
    }],
});

const paymentsService = new pagerduty.Service("payments", {
    name: "Payment Service",
    escalationPolicy: escalation.id,
    autoResolveTimeout: "14400",
    acknowledgementTimeout: "600",
});

const cloudwatchVendor = pagerduty.getVendorOutput({ name: "Amazon CloudWatch" });

const integration = new pagerduty.ServiceIntegration("payments-cloudwatch", {
    name: "Amazon CloudWatch",
    service: paymentsService.id,
    vendor: cloudwatchVendor.id,
});

// --- The seam: CloudWatch alarms flow to PagerDuty through SNS ---

const alarmTopic = new aws.sns.Topic("payments-alarms");

new aws.sns.TopicSubscription("payments-alarms-to-pagerduty", {
    topic: alarmTopic.arn,
    protocol: "https",
    endpoint: pulumi.interpolate`https://events.pagerduty.com/integration/${integration.integrationKey}/enqueue`,
    endpointAutoConfirms: true,
});

// --- The queues: work queue with a dead-letter queue after 3 failed receives ---

const dlq = new aws.sqs.Queue("payments-dlq");

const paymentQueue = new aws.sqs.Queue("payments", {
    visibilityTimeoutSeconds: 30,
    redrivePolicy: pulumi.jsonStringify({
        deadLetterTargetArn: dlq.arn,
        maxReceiveCount: 3,
    }),
});

new aws.cloudwatch.MetricAlarm("payments-dlq-alarm", {
    alarmDescription: "Payments are landing in the dead-letter queue",
    namespace: "AWS/SQS",
    metricName: "ApproximateNumberOfMessagesVisible",
    dimensions: {
        QueueName: dlq.name,
    },
    statistic: "Maximum",
    period: 60,
    evaluationPeriods: 1,
    threshold: 1,
    comparisonOperator: "GreaterThanOrEqualToThreshold",
    treatMissingData: "notBreaching",
    alarmActions: [alarmTopic.arn],
    okActions: [alarmTopic.arn],
});

// --- The payment worker on Fargate ---
// The container is the plain AWS CLI image running a small shell loop: receive a
// payment message, "process" it if it has an amount, delete it on success. A
// message it cannot process is left alone, so SQS retries it and, after
// maxReceiveCount attempts, moves it to the DLQ. That is the injected failure
// mode: a payment without an amount poisons the queue.

const region = aws.getRegionOutput().apply(r => r.region);

const vpc = aws.ec2.getVpcOutput({ default: true });

const subnets = aws.ec2.getSubnetsOutput({
    filters: [{
        name: "vpc-id",
        values: [vpc.id],
    }],
});

const workerSg = new aws.ec2.SecurityGroup("payment-worker", {
    vpcId: vpc.id,
    description: "Egress-only security group for the payment worker",
    egress: [{
        protocol: "-1",
        fromPort: 0,
        toPort: 0,
        cidrBlocks: ["0.0.0.0/0"],
    }],
});

const cluster = new aws.ecs.Cluster("payments");

const logGroup = new aws.cloudwatch.LogGroup("payment-worker", {
    retentionInDays: 1,
});

const executionRole = new aws.iam.Role("payment-worker-execution", {
    assumeRolePolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{
            Action: "sts:AssumeRole",
            Effect: "Allow",
            Principal: { Service: "ecs-tasks.amazonaws.com" },
        }],
    }),
});

new aws.iam.RolePolicyAttachment("payment-worker-execution", {
    role: executionRole.name,
    policyArn: "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy",
});

const taskRole = new aws.iam.Role("payment-worker-task", {
    assumeRolePolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [{
            Action: "sts:AssumeRole",
            Effect: "Allow",
            Principal: { Service: "ecs-tasks.amazonaws.com" },
        }],
    }),
});

new aws.iam.RolePolicy("payment-worker-task", {
    role: taskRole.id,
    policy: pulumi.jsonStringify({
        Version: "2012-10-17",
        Statement: [{
            Effect: "Allow",
            Action: [
                "sqs:ReceiveMessage",
                "sqs:DeleteMessage",
                "sqs:GetQueueAttributes",
                "sqs:GetQueueUrl",
            ],
            Resource: paymentQueue.arn,
        }],
    }),
});

const workerScript = `while true; do
  OUT=$(aws sqs receive-message --queue-url "$QUEUE_URL" --wait-time-seconds 20 --max-number-of-messages 1 --query 'Messages[0].[ReceiptHandle,Body]' --output text 2>/dev/null)
  if [ -n "$OUT" ] && [ "$OUT" != "None" ]; then
    RECEIPT=$(printf '%s' "$OUT" | cut -f1)
    BODY=$(printf '%s' "$OUT" | cut -f2-)
    if printf '%s' "$BODY" | grep -q '"amount"'; then
      echo "processed payment: $BODY"
      aws sqs delete-message --queue-url "$QUEUE_URL" --receipt-handle "$RECEIPT"
    else
      echo "ERROR: cannot process payment, leaving it for retry: $BODY" >&2
    fi
  fi
done`;

const taskDefinition = new aws.ecs.TaskDefinition("payment-worker", {
    family: "payment-worker",
    cpu: "256",
    memory: "512",
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    executionRoleArn: executionRole.arn,
    taskRoleArn: taskRole.arn,
    containerDefinitions: pulumi.jsonStringify([{
        name: "worker",
        image: "public.ecr.aws/aws-cli/aws-cli:latest",
        essential: true,
        entryPoint: ["/bin/sh", "-c"],
        command: [workerScript],
        environment: [
            { name: "QUEUE_URL", value: paymentQueue.url },
            { name: "AWS_DEFAULT_REGION", value: region },
        ],
        logConfiguration: {
            logDriver: "awslogs",
            options: {
                "awslogs-group": logGroup.name,
                "awslogs-region": region,
                "awslogs-stream-prefix": "worker",
            },
        },
    }]),
});

new aws.ecs.Service("payment-worker", {
    cluster: cluster.arn,
    desiredCount: 1,
    launchType: "FARGATE",
    taskDefinition: taskDefinition.arn,
    networkConfiguration: {
        assignPublicIp: true,
        subnets: subnets.ids,
        securityGroups: [workerSg.id],
    },
});

export const paymentQueueUrl = paymentQueue.url;
export const dlqUrl = dlq.url;
export const pagerdutyServiceUrl = paymentsService.htmlUrl;
export const logGroupName = logGroup.name;

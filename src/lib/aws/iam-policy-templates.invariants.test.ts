import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import fc from "fast-check";
import { describe, expect, it } from "vitest";

const directory = join(process.cwd(), "infra/aws");
type Values = string | string[];
type Statement = {
  Sid?: string;
  Effect: string;
  Action: Values;
  Resource: Values;
  Condition?: Record<string, Record<string, Values>>;
};
type Request = { action: string; resource: string; context: Record<string, Values> };

const list = (value: Values | undefined) =>
  value === undefined ? [] : Array.isArray(value) ? value : [value];

const policies = readdirSync(directory)
  .filter((name) => name.endsWith(".template.json"))
  .flatMap((name) => {
    const policy = JSON.parse(readFileSync(join(directory, name), "utf8"));
    // image-signing-trust-policy is a Notation trust policy, not an IAM one.
    return Array.isArray(policy.Statement)
      ? [{ name, statements: policy.Statement as Statement[] }]
      : [];
  });
const statementsOf = (name: string) => {
  const policy = policies.find((candidate) => candidate.name === `${name}-policy.template.json`);
  if (!policy) throw new Error(`No template for ${name}`);
  return policy.statements;
};

function matches(pattern: string, value: string) {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${source}$`, "s").test(value);
}

/** The IAM condition operators the templates use for these requests; any other one throws. */
function conditionHolds(operator: string, wanted: Values, actual: Values | undefined) {
  switch (operator) {
    case "StringEquals":
      return actual !== undefined && list(wanted).includes(String(actual));
    case "StringEqualsIfExists":
      return actual === undefined || list(wanted).includes(String(actual));
    case "ForAllValues:StringEquals":
      return list(actual).every((value) => list(wanted).includes(value));
    case "Null":
      return String(actual === undefined) === wanted;
    default:
      throw new Error(`Unmodelled IAM condition operator ${operator}`);
  }
}

/** IAM evaluation of an identity policy without Deny statements. */
function allows(statements: Statement[], { action, resource, context }: Request) {
  return statements.some((statement) => {
    if (statement.Effect !== "Allow") throw new Error(`Unmodelled effect ${statement.Effect}`);
    return (
      list(statement.Action).includes(action) &&
      list(statement.Resource).some((pattern) => matches(pattern, resource)) &&
      Object.entries(statement.Condition ?? {}).every(([operator, keys]) =>
        Object.entries(keys).every(([key, wanted]) =>
          conditionHolds(operator, wanted, context[key]),
        ),
      )
    );
  });
}

/** What AWS puts in every request by the account's own operator. */
const account = { "aws:PrincipalAccount": "<ACCOUNT_ID>", "aws:RequestedRegion": "<REGION>" };

describe("IAM policy templates", () => {
  // Fix: 50014cdc (#496)
  it("let every log group a template may create with tags be tagged under both forms of its ARN", () => {
    const groups = policies.flatMap(({ name, statements }) =>
      statements
        .filter((statement) => list(statement.Action).includes("logs:CreateLogGroup"))
        .flatMap((statement) =>
          list(statement.Resource).map((resource) => ({
            name,
            statements,
            arn: resource.replace(/:\*$/, ""),
            requiredTags: Object.entries(statement.Condition?.StringEquals ?? {})
              .filter(([key]) => key.startsWith("aws:RequestTag/"))
              .map(([key, value]) => [key.slice("aws:RequestTag/".length), String(value)]),
            tagKeys: list(statement.Condition?.["ForAllValues:StringEquals"]?.["aws:TagKeys"]),
          })),
        ),
    );
    expect(groups.length).toBeGreaterThan(0);

    for (const group of groups) {
      fc.assert(
        fc.property(
          fc.subarray(group.tagKeys),
          fc.string({ minLength: 1, maxLength: 20 }),
          (optionalKeys, value) => {
            const tags = Object.fromEntries([
              ...optionalKeys.map((key) => [key, value]),
              ...group.requiredTags,
            ]);
            const context: Request["context"] = {
              ...account,
              ...Object.fromEntries(
                Object.entries(tags).map(([key, tag]) => [`aws:RequestTag/${key}`, tag]),
              ),
              "aws:TagKeys": Object.keys(tags),
            };
            // CreateLogGroup is authorized against the `:*` form, and so is its tagging.
            const denied = [
              { action: "logs:CreateLogGroup", resource: `${group.arn}:*`, context },
              { action: "logs:TagResource", resource: `${group.arn}:*`, context },
              { action: "logs:TagResource", resource: group.arn, context },
            ].filter((request) => !allows(group.statements, request));
            expect(denied.map(({ action, resource }) => `${action} ${resource}`)).toEqual([]);
          },
        ),
        { numRuns: 60 },
      );
    }
  });

  // Fix: 924e28b8 (#494)
  it("let every service-linked role a template may create be looked up before and after it exists", () => {
    const roles = policies.flatMap(({ name, statements }) =>
      statements
        .filter((statement) => list(statement.Action).includes("iam:CreateServiceLinkedRole"))
        .flatMap((statement) => list(statement.Resource).map((arn) => ({ name, statements, arn }))),
    );
    expect(roles.length).toBeGreaterThan(0);

    const context = { "aws:PrincipalAccount": "<ACCOUNT_ID>" };
    for (const { arn, name, statements } of roles) {
      const [, prefix, role] = /^(arn:[^/]*:role)\/aws-service-role\/[^/]+\/([^/*]+)$/.exec(arn)!;
      // A missing role has no path, so AWS evaluates the lookup against the bare name.
      for (const resource of [`${prefix}/${role}`, arn]) {
        expect(
          allows(statements, { action: "iam:GetRole", resource, context }),
          `${name}: iam:GetRole on ${resource}`,
        ).toBe(true);
      }
    }
  });

  /**
   * Whether an action's request carries the resource's tags, per the AWS Service Authorization
   * Reference; `false` also where AWS denied a tag-conditioned grant in practice.
   */
  const suppliesResourceTags: Record<string, Record<string, boolean>> = {
    ec2: Object.fromEntries(
      (
        "AssociateRouteTable AttachInternetGateway AttachVolume AuthorizeSecurityGroupEgress " +
        "AuthorizeSecurityGroupIngress CreateNatGateway CreateNetworkAcl CreateRoute " +
        "CreateRouteTable CreateSecurityGroup CreateSubnet CreateTags CreateVpcEndpoint " +
        "DeleteInternetGateway DeleteNetworkAcl DeleteNetworkAclEntry DeleteRoute " +
        "DeleteRouteTable DeleteSubnet DeleteTags DeleteVpc DescribeVpcAttribute " +
        "DetachInternetGateway DisassociateRouteTable ModifyInstanceAttribute " +
        "ModifySecurityGroupRules ModifySubnetAttribute ModifyVpcAttribute ModifyVpcEndpoint " +
        "ReplaceNetworkAclAssociation ReplaceRoute ReplaceRouteTableAssociation " +
        "RevokeSecurityGroupEgress RevokeSecurityGroupIngress"
      )
        .split(" ")
        .map((action) => [action, true]),
    ),
    ecr: Object.fromEntries(
      (
        "BatchCheckLayerAvailability BatchGetImage BatchGetRepositoryScanningConfiguration " +
        "CompleteLayerUpload DescribeImageScanFindings DescribeImages DescribeRepositories " +
        "GetDownloadUrlForLayer InitiateLayerUpload ListTagsForResource PutImage " +
        "PutImageScanningConfiguration PutImageTagMutability TagResource UntagResource " +
        "UploadLayerPart"
      )
        .split(" ")
        .map((action) => [action, true]),
    ),
    ecs: {
      DescribeTasks: true,
      ListTagsForResource: true,
      StopTask: true,
      TagResource: true,
      UntagResource: true,
      UpdateCluster: true,
    },
    iam: { PutRolePolicy: true },
    logs: {
      PutLogGroupDeletionProtection: true,
      PutRetentionPolicy: true,
      TagResource: true,
      UntagResource: true,
    },
    secretsmanager: { GetResourcePolicy: true, ListSecretVersionIds: true },
    signer: {
      GetRevocationStatus: false,
      GetSigningProfile: true,
      ListTagsForResource: true,
      SignPayload: true,
      TagResource: true,
      UntagResource: true,
    },
  };

  const requiredResourceTags = (statement: Statement) =>
    Object.entries(statement.Condition ?? {})
      .filter(([operator]) => !operator.endsWith("IfExists"))
      .flatMap(([, keys]) => Object.keys(keys))
      .filter((key) => key.startsWith("aws:ResourceTag/"));

  // Fix: 9693e1f2 (#495)
  it("require resource tags only for actions known to supply them", () => {
    const wrong = policies.flatMap(({ name, statements }) =>
      statements
        .filter((statement) => requiredResourceTags(statement).length > 0)
        .flatMap((statement) =>
          list(statement.Action)
            .filter((action) => {
              const [service, operation] = action.split(":");
              return suppliesResourceTags[service]?.[operation] !== true;
            })
            .map((action) => `${name} ${statement.Sid}: ${action}`),
        ),
    );
    expect(wrong).toEqual([]);
  });

  // The reads the pinned AWS provider makes to refresh each type in staging-network.
  const refreshReads: Record<string, string[]> = {
    aws_availability_zones: ["DescribeAvailabilityZones"],
    aws_caller_identity: [], // sts:GetCallerIdentity needs no permission.
    aws_default_security_group: ["DescribeSecurityGroups"],
    aws_eip: ["DescribeAddresses", "DescribeAddressesAttribute"],
    aws_internet_gateway: ["DescribeInternetGateways"],
    aws_nat_gateway: ["DescribeNatGateways"],
    aws_network_acl: ["DescribeNetworkAcls"],
    aws_network_acl_association: ["DescribeNetworkAcls"],
    aws_route_table: ["DescribeRouteTables"],
    aws_route_table_association: ["DescribeRouteTables"],
    aws_security_group: ["DescribeSecurityGroups"],
    aws_subnet: ["DescribeSubnets"],
    aws_vpc: [
      "DescribeVpcs",
      "DescribeVpcAttribute",
      // The provider also reads the default ACL, main route table and default security group.
      "DescribeNetworkAcls",
      "DescribeRouteTables",
      "DescribeSecurityGroups",
    ],
    aws_vpc_endpoint: ["DescribeVpcEndpoints", "DescribePrefixLists"],
    aws_vpc_security_group_egress_rule: ["DescribeSecurityGroupRules"],
    aws_vpc_security_group_ingress_rule: ["DescribeSecurityGroupRules"],
  };

  // Fix: 4479c60e (#532)
  it("let the operator refresh every resource type the staging-network Terraform declares", () => {
    const root = join(directory, "staging-network");
    const types = new Set(
      readdirSync(root)
        .filter((name) => name.endsWith(".tf"))
        .flatMap((name) => [
          ...readFileSync(join(root, name), "utf8").matchAll(/^(?:resource|data) "(\w+)"/gm),
        ])
        .map((match) => match[1]),
    );
    expect(types.size).toBeGreaterThan(0);
    expect([...types].filter((type) => !refreshReads[type])).toEqual([]);

    // The base policy, plus the grant that adds the endpoints and their rules.
    const statements = [...statementsOf("network"), ...statementsOf("private-connectivity")];
    const context = { ...account, "aws:ResourceTag/WallieStack": "wallie-staging-network" };
    const denied = [...types].flatMap((type) =>
      refreshReads[type]
        .filter((operation) => {
          const resource =
            operation === "DescribeVpcAttribute"
              ? "arn:<PARTITION>:ec2:<REGION>:<ACCOUNT_ID>:vpc/vpc-1"
              : "*";
          return !allows(statements, { action: `ec2:${operation}`, resource, context });
        })
        .map((operation) => `${type}: ec2:${operation}`),
    );
    expect(denied).toEqual([]);
  });
});

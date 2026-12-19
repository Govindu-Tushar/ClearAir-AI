import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";

export interface AwsClientLike {
  send(command: unknown): Promise<unknown>;
}

let cachedDynamoDocClient: DynamoDBDocumentClient | null = null;
let cachedSecretsClient: SecretsManagerClient | null = null;

export function getAwsRegion(): string {
  return (
    process.env.AWS_REGION?.trim() ||
    process.env.DATA_REGION?.trim() ||
    "ap-south-1"
  );
}

export function getDynamoDocClient(): DynamoDBDocumentClient {
  if (!cachedDynamoDocClient) {
    const lowLevel = new DynamoDBClient({ region: getAwsRegion() });
    cachedDynamoDocClient = DynamoDBDocumentClient.from(lowLevel, {
      marshallOptions: {
        removeUndefinedValues: true,
        convertEmptyValues: false,
      },
    });
  }
  return cachedDynamoDocClient;
}

export function getSecretsClient(): SecretsManagerClient {
  if (!cachedSecretsClient) {
    cachedSecretsClient = new SecretsManagerClient({ region: getAwsRegion() });
  }
  return cachedSecretsClient;
}

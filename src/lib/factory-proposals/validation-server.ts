import "server-only";

import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { proposalArguments, type PublicationScope } from "./publication-server";
import {
  factoryImprovementValidationReceiptSchema,
  type FactoryImprovementValidationCommand,
  type FactoryImprovementValidationReceipt,
} from "./validation-contracts";

const startReceipt = z.object({
  validation: factoryImprovementValidationReceiptSchema,
  replay: z.boolean(),
});

function matchesScope(receipt: FactoryImprovementValidationReceipt, scope: PublicationScope) {
  return (
    receipt.proposalId === scope.proposalId &&
    receipt.proposalRevisionId === scope.proposalRevisionId
  );
}

export async function startFactoryImprovementValidation(
  scope: PublicationScope,
  command: FactoryImprovementValidationCommand,
) {
  const { data, error } = await scope.client
    .rpc("start_factory_improvement_validation", {
      ...proposalArguments(scope),
      p_request_id: command.requestId,
      p_targeted_suite_revision_id: command.targetedSuiteRevisionId,
      p_holdout_suite_revision_id: command.holdoutSuiteRevisionId,
      p_policy_revision_id: command.policyRevisionId,
      p_scorer_revision_id: command.scorerRevisionId,
      p_targeted_candidates: command.candidates,
      p_holdout_candidates: command.candidates,
      p_execution: command.execution,
      p_thresholds: command.thresholds,
    })
    .abortSignal(scope.signal);
  if (error) throw error;
  const result = startReceipt.parse(data);
  const { validation } = result;
  if (
    !matchesScope(validation, scope) ||
    validation.requestId !== command.requestId ||
    validation.targeted.suiteRevisionId !== command.targetedSuiteRevisionId ||
    validation.holdout.suiteRevisionId !== command.holdoutSuiteRevisionId ||
    validation.policyRevisionId !== command.policyRevisionId ||
    validation.scorerRevisionId !== command.scorerRevisionId ||
    !isDeepStrictEqual(validation.axes, command.candidates) ||
    !isDeepStrictEqual(validation.thresholds, command.thresholds) ||
    !isDeepStrictEqual(validation.execution, command.execution)
  ) {
    throw new Error("The validation receipt does not match the requested comparison.");
  }
  return result;
}

export async function readFactoryImprovementValidation(scope: PublicationScope) {
  const { data, error } = await scope.client
    .rpc("get_factory_improvement_validation", proposalArguments(scope))
    .abortSignal(scope.signal);
  if (error) throw error;
  if (data === null) return null;
  const receipt = factoryImprovementValidationReceiptSchema.parse(data);
  if (!matchesScope(receipt, scope)) {
    throw new Error("The validation receipt does not match the requested proposal revision.");
  }
  return receipt;
}

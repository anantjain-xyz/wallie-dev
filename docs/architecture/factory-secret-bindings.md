# Factory secret bindings

A workspace administrator can approve an encrypted workspace secret for a specific factory, execution grant, implementation agent, and provider. OpenCode bindings also identify the model's upstream provider. The factory definition stores the binding ID. The existing Workspace Secrets settings own credential storage and rotation.

A binding delivers one key to the agent CLI as its provider credential, or to an [MCP adapter](factory-mcp-manifests.md) as a bearer token, in that runtime's own format. Separately, every workspace secret whose name is not reserved reaches every run as an environment variable (see [Workspace run environment](agent-harness.md#workspace-run-environment)). Provider-key names such as `OPENAI_API_KEY` are reserved, so a provider key reaches an agent only through its binding.

| Record                 | What it identifies                                                                            |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| Workspace secret       | The encrypted value and its current material revision.                                        |
| Factory binding        | The stable reference, approved source, and scope.                                             |
| Run credential receipt | The exact binding version, material revision, and service principal resolved for one attempt. |

## Manage a binding

1. Save a provider API key through the existing Workspace Secrets settings.
2. In **Factory → Runtime & Releases**, set the approved `executionGrant` in the JSON source and select a versioned implementation agent. Save the draft, authorize the secret in **Service credentials**, then add that binding to the working definition.
3. Rotate the value under the same workspace secret key. The binding ID stays stable and new attempts use the new material revision.
4. Revoke a binding to prevent further resolution. The Run inspector keeps its historical receipt. Deleting a source makes the binding unavailable. Recreating the key creates a new source identity that requires fresh approval.

**Ready** means the current binding can resolve its saved source. Provider authentication takes place when a run starts.

Factory Overview and the execution profile in Runtime & Releases show this readiness as **Ready** or **Missing** next to "Runs as: Service credential". See [Effective credentials](factory-definition-activation.md#effective-credentials).

## Runtime

```mermaid
flowchart LR
  A[Verified factory definition] --> B[Exact claimed attempt]
  B --> C[Current grant and credential scope]
  C --> D[Resolve encrypted workspace secret in worker]
  C --> E[Record safe attempt receipt]
  D --> F[Decrypt and deliver to isolated provider runtime]
  F --> G[Clean temporary injection material]
```

The worker resolves the credential only for the current attempt and provider. The receipt records metadata for the version it actually resolved. The sandbox launch handles scoped credential injection and cleanup, and output safety redacts credential material before events or artifacts are persisted. Factory Definition and Run inspector responses contain binding and readiness metadata.

import * as vscode from "vscode";

/**
 * Provider id. Must match `contributes.mcpServerDefinitionProviders[].id`
 * in package.json, otherwise VS Code will not surface the provider.
 */
const PROVIDER_ID = "vscodeOperator.mcpBridge";

const SERVER_LABEL = "VSCode Operator (MCP Bridge)";

interface BridgeEndpoint {
  uri: vscode.Uri;
  version: string | undefined;
}

function normalizePath(raw: string | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) {
    return "/mcp";
  }
  return value.startsWith("/") ? value : `/${value}`;
}

/**
 * Resolves the HTTP MCP endpoint that `McpProxyServer` listens on.
 *
 * Returns `undefined` when the bridge is disabled in settings, so the server
 * disappears from Copilot sessions instead of pointing at a dead port.
 */
function resolveEndpoint(): BridgeEndpoint | undefined {
  const config = vscode.workspace.getConfiguration("vscodeOperator.mcpBridge");

  if (!config.get<boolean>("enabled", true)) {
    return undefined;
  }

  const host = config.get<string>("host", "127.0.0.1").trim() || "127.0.0.1";
  const port = config.get<number>("port", 19191);
  if (!Number.isInteger(port) || port <= 0) {
    return undefined;
  }

  const path = normalizePath(config.get<string>("path"));

  // The proxy routes requests to a per-window bridge. Passing workspacePath
  // up front makes routing deterministic in multi-window setups.
  const workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const query = workspacePath ? `?workspacePath=${encodeURIComponent(workspacePath)}` : "";

  return {
    uri: vscode.Uri.parse(`http://${host}:${port}${path}${query}`),
    version: undefined
  };
}

/**
 * Exposes the local MCP bridge to the Copilot harness (and any other consumer
 * of `vscode.lm.registerMcpServerDefinitionProvider`).
 *
 * The definition is re-published whenever the bridge configuration changes, so
 * toggling `vscodeOperator.mcpBridge.enabled` takes effect without a reload.
 */
export function registerBridgeMcpServer(context: vscode.ExtensionContext): void {
  const lm = vscode.lm as Partial<typeof vscode.lm>;
  if (typeof lm.registerMcpServerDefinitionProvider !== "function") {
    return;
  }

  const httpDefinition = (vscode as unknown as { McpHttpServerDefinition?: typeof vscode.McpHttpServerDefinition })
    .McpHttpServerDefinition;
  if (typeof httpDefinition !== "function") {
    return;
  }

  const version = (context.extension.packageJSON as { version?: string } | undefined)?.version;
  const changed = new vscode.EventEmitter<void>();

  const provider: vscode.McpServerDefinitionProvider<vscode.McpServerDefinition> = {
    onDidChangeMcpServerDefinitions: changed.event,
    provideMcpServerDefinitions(): vscode.McpServerDefinition[] {
      const endpoint = resolveEndpoint();
      if (!endpoint) {
        return [];
      }
      return [new httpDefinition(SERVER_LABEL, endpoint.uri, undefined, version)];
    }
  };

  context.subscriptions.push(
    changed,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("vscodeOperator.mcpBridge")) {
        changed.fire();
      }
    }),
    lm.registerMcpServerDefinitionProvider(PROVIDER_ID, provider) as vscode.Disposable
  );
}

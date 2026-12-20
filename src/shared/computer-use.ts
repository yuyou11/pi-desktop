/**
 * Windows Computer Use is a built-in MCP server: the UI only stores its on/off switch,
 * while the server and its tools are owned by Pi Desktop and cannot be edited or removed.
 */
export const COMPUTER_USE_MCP_NAME = 'computer-use';
export const COMPUTER_USE_MCP_NAMESPACE = 'mcp__computer_use';
export const COMPUTER_USE_REFERENCE_TOOL = 'cua_get_api_reference';
export const COMPUTER_USE_CALL_TOOL = 'cua';
export const COMPUTER_USE_RESET_TOOL = 'cua_reset';
export const COMPUTER_USE_DEFAULT_ENABLED = false;
/** Settings stored by the agent host in `computerUse.json`. */
export interface ComputerUseSettings {
  enabled: boolean;
}
/** Names the built-in owns; `-` and `_` are equivalent in pi's MCP namespaces. */
export const isBuiltinMcpName = (name: string): boolean =>
  name.replace(/-/g, '_').toLowerCase() === COMPUTER_USE_MCP_NAME.replace(/-/g, '_').toLowerCase();

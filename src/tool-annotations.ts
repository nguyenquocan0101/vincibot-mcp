import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/**
 * Behaviour hints for every tool, so MCP hosts can tell read-only tools from ones that change
 * or overwrite the user's program, files, account or robot, and warn before the latter.
 * All tools drive the vinci.matatastudio.com page in the user's browser, so all are open-world.
 */
export const TOOL_ANNOTATIONS = {
  // Reads editor state; opens the editor tab if none is open, which changes no user data.
  status: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  // Asking for an extension's blocks loads that extension into the editor.
  list_blocks: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  get_project: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  // Each call adds another script.
  add_script: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  replace_script: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  delete_script: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  clear_project: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  set_project: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // Can overwrite an existing file when asked to.
  save_sb3: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // Replaces the program open in the editor.
  open_sb3: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // "update" overwrites an account project; "new" creates one more project on every call.
  save_to_account: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  connect_robot: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  // Replaces the program stored on the robot.
  upload_program: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  // Pressing start again restarts the program.
  run_program: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  stop_program: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
} as const satisfies Record<string, Required<Pick<ToolAnnotations, "readOnlyHint" | "destructiveHint" | "idempotentHint" | "openWorldHint">>>;

export type ToolName = keyof typeof TOOL_ANNOTATIONS;

<p align="center">
  <img src="docs/assets/logo.svg" width="128" height="128" alt="vincibot-mcp logo">
</p>

<h1 align="center">vincibot-mcp</h1>

<p align="center">
  Let Claude, Codex and other AI agents write, check, save and upload <b>VinciBot</b> block programs, right in the browser you already have open.
</p>

[![M8ven Score](https://m8ven.ai/badge/mcp/nguyenquocan0101-vincibot-mcp-ujw4wu?v=290a3217cf6386e285d1d83a2b3fbd5e)](https://m8ven.ai/mcp/nguyenquocan0101-vincibot-mcp-ujw4wu?s=readme)

<p align="center">
  <img src="docs/assets/demo.gif" width="880" alt="Demo: Claude builds a VinciBot program through MCP tool calls">
  <br>
  <sub>Real MCP tool calls against the live editor. <a href="docs/assets/demo.mp4">Watch the full video (MP4, 43 s)</a></sub>
</p>

An MCP server that lets AI agents program the **VinciBot** robot on [vinci.matatastudio.com](https://vinci.matatastudio.com/). It can read and build block programs, save and open `.sb3` files, connect to the robot and upload programs to it. It speaks plain MCP over stdio, so it works with any MCP client: Claude Code, Claude Desktop, Codex, Cursor, VS Code (GitHub Copilot), Gemini CLI and others.

The server attaches to the browser **you already have open** (Chrome or Edge), works in its Vinci tab (opening one if needed) and drives the site's block editor. It never launches a browser of its own, so it uses the sign-in and devices you already have. It needs no private API and does not touch the robot's firmware.

## Install

```powershell
npm install
npm run build
```

## Allow the connection (once per browser)

Requires **Chrome 144+** (or a recent Edge).

1. In your browser open `chrome://inspect/#remote-debugging` (Edge: `edge://inspect/#remote-debugging`).
2. Turn on **Allow remote debugging for this browser instance**.
3. The first time the server attaches, the browser asks whether to allow it: click **Allow**.

The server finds the browser through the `DevToolsActivePort` file that the browser writes into its profile folder (Chrome, Chrome Beta/Canary, Edge, Brave, Cốc Cốc, Chromium), then tries port 9222. If nothing is reachable, every tool returns a message that says so and tells you which case it is: no browser open, or a browser open with remote debugging still off.

## Register with your agent

Every client starts the same command: `node <path-to>/vincibot-mcp/dist/index.js`.

**Claude Code**

```powershell
claude mcp add vincibot -- node <path-to>/vincibot-mcp/dist/index.js
```

**Codex CLI**

```powershell
codex mcp add vincibot -- node <path-to>/vincibot-mcp/dist/index.js
```

or in `~/.codex/config.toml`:

```toml
[mcp_servers.vincibot]
command = "node"
args = ["<path-to>/vincibot-mcp/dist/index.js"]
```

**Claude Desktop, Cursor, Gemini CLI** and other clients that use an `mcpServers` file (`claude_desktop_config.json`, `.cursor/mcp.json`, `~/.gemini/settings.json`):

```json
{
  "mcpServers": {
    "vincibot": { "command": "node", "args": ["<path-to>/vincibot-mcp/dist/index.js"] }
  }
}
```

**VS Code (GitHub Copilot)**: `.vscode/mcp.json`

```json
{
  "servers": {
    "vincibot": { "type": "stdio", "command": "node", "args": ["<path-to>/vincibot-mcp/dist/index.js"] }
  }
}
```

Every tool declares MCP behaviour hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can ask before running the ones that overwrite a program, a file, an account project or the robot. `connect_robot` and `upload_program` ask you whether to connect through MCP elicitation when the client supports it; with clients that do not, call `connect_robot` yourself first.

## First run

- The first tool call attaches to your browser and uses its Vinci tab, or opens a new tab at the editor. Stopping the server only detaches: your browser and tabs stay open.
- `connect_robot` asks you to confirm, then clicks the site's connect button and answers the browser's device chooser itself: over Bluetooth it picks the device named VinciBot; over USB it reuses the robot's port once you have allowed it for the site. The very first USB connect still needs **you to pick the port** in the chooser under the address bar, since the browser grants that permission only to a person.

## Tools

| Tool | What it does |
|---|---|
| `status` | Attaches to your browser, opens the editor tab if needed; reports browser, editor and robot state |
| `screenshot` | Screenshot of the editor window |
| `list_blocks` | No arguments: every block, grouped by category, plus the extensions that can be added. With `category`/`opcode`: argument details (an extension id such as `legoMotor` loads that extension) |
| `get_project` | Reads the open program (variables + scripts with ids) |
| `add_script` / `replace_script` / `delete_script` | Add / replace / delete one script |
| `set_project` | Replaces the whole program (validates everything before writing) |
| `clear_project` | Deletes every script |
| `save_sb3` / `open_sb3` | Save / open a `.sb3` or `.mc` project file on this computer (`.mc` is the site's own format, used by the official tutorial programs) |
| `save_to_account` | Saves the program to the signed-in user's account ("My Projects") through the editor's own Save. `mode: "new"` (default) always creates a new project; `"update"` overwrites the linked one (`status.accountProjectId`). Names: 1-30 characters, no symbols such as `- . , : /` (the site's rule) |
| `connect_robot` | Connects over `usb` or `ble`. Asks the user first (MCP elicitation, when the client supports it), then picks the robot in the browser's device chooser automatically: by name over Bluetooth, and over USB once the user has granted the robot's port to the site (the first USB connect still needs one pick) |
| `upload_program` | Uploads the program to the robot; if it is not connected, asks the user and connects first |
| `run_program` / `stop_program` | Presses the editor's start / stop button (`run_program` offers to connect the robot first, like `upload_program`) |

### Script format

A script is an array of blocks run top to bottom. Each block is `{ "op": "<opcode>", "args": { ... } }`. Value arguments take a literal or a reporter block. Statement arguments (`SUBSTACK`, `SUBSTACK2`) take a nested array of blocks. Omitted arguments use the editor's defaults. Variables are referenced by name and created if missing.

```json
[
  { "op": "matatacarEvents_whenRobotStart" },
  { "op": "control_repeat", "args": { "TIMES": 3, "SUBSTACK": [
    { "op": "matatacarMotion_movePosition", "args": { "DIRECTION": "forward", "VALUE": 20 } },
    { "op": "matatacarMotion_moveAngle", "args": { "DIRECTION": "left", "VALUE": 90 } },
    { "op": "matatacarLight_rgbLedAllSet", "args": { "COLOR": "#00ff00" } }
  ] } }
]
```

An invalid script (unknown opcode, invalid menu value, block in the wrong place...) is rejected **before** the editor is touched. The error points at the exact location, for example `script[0].args.DIRECTION: "up" is not one of [forward, backward]`. Menus the editor fills from its own state (trained TinyML models, recognition labels, IoT cities) accept any value, since their options are not known in advance.

Any block may carry `"comment": "..."`, shown as a note beside it in the editor and saved with the project; `get_project` returns it. Comments of one script are laid out in a column to its right.

### Extensions

Blocks of the editor's extensions (MOTOR `legoMotor`, IR Remote `irc`, TinyML `teachableMachine`, IoT `iot`, servos, sensors, Vision, the MWRC expansion boards...) exist only once the extension is added. A script that uses their opcodes loads them automatically, the same way the site's "Add extension" dialog does; `list_blocks` with `category: "legoMotor"` loads one and lists its blocks. Only the extension ids the dialog offers for VinciBot are ever passed to the editor.

### My Blocks

A script that starts with `procedures_definition` defines a custom block; `procedures_call` runs it. `PROCCODE` is the block's label with `%s` (text or number) or `%b` (boolean) per argument.

```json
[
  [
    { "op": "procedures_definition", "args": { "PROCCODE": "kick with power %s", "ARGUMENTS": ["power"] } },
    { "op": "legoMotor_legoMotorRun", "args": { "ROTATE": "clockwise", "SPEED": { "op": "argument_reporter_string_number", "args": { "VALUE": "power" } } } }
  ],
  [
    { "op": "irc_whenIrButtonPressed", "args": { "BUTTON_KEY": "play" } },
    { "op": "procedures_call", "args": { "PROCCODE": "kick with power %s", "INPUTS": [90] } }
  ]
]
```

Definitions and calls may sit in different scripts of one `set_project` call. Replacing a definition keeps its argument ids, so calls elsewhere stay bound. A change that would break existing calls is refused: renaming the procedure or its arguments, or deleting the definition while other scripts still call it.

What the editor looks like after the demo's two calls (`set_project` with a square-driving script, then `add_script` with an obstacle handler). Every menu and input is filled in:

<p align="center"><img src="docs/assets/editor.png" width="880" alt="Two scripts written by an AI agent in the Vinci editor"></p>

## Example

[`docs/examples/line-following.vi.json`](docs/examples/line-following.vi.json) is the official Track and Field 3 line-following program in this server's script format, with a Vietnamese comment on every block. Pass its `scripts` to `set_project`. The other official tutorial programs open straight from the site's **Tutorials** `.mc` files with `open_sb3`.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `VINCI_CDP_URL` | — | Use this one DevTools endpoint instead of auto-discovery, e.g. `http://127.0.0.1:9222` |
| `VINCI_BROWSER_DATA_DIRS` | — | Browser profile folders to search for `DevToolsActivePort` (separated by `;` on Windows, `:` elsewhere), for non-standard installs |
| `VINCI_URL` | `https://vinci.matatastudio.com/` | Editor address |

## Status

Verified against the live site: reading and writing blocks, the `.sb3` save/open round trip, validation errors, and the connect button reaching the browser's device chooser. All 13 official Smart Sports tutorial programs (Football, Basketball, Track and Field: My Blocks, MOTOR, IR Remote, TinyML, IoT) survive open → `get_project` → `set_project` into a blank project → save with the same blocks and values (`npm run roundtrip`); on a freshly reloaded editor, scripts using MOTOR and IR Remote blocks load those extensions by themselves. With a physical robot (firmware 1.2.4): connecting over Bluetooth and uploading a program work; starting and stopping from the editor are not yet checked on the robot.

## Development

```powershell
npm test          # script <-> block conversion and MCP tool contract tests
npm run smoke     # end-to-end check against the live site over MCP stdio (needs a reachable browser, see above)
npm run fixtures  # re-capture the block catalog (and every extension's blocks) from the live site into test/fixtures; run it on a fresh editor tab
npm run roundtrip -- <files.mc|sb3>  # open each file, rewrite it through get_project/set_project into a blank project, and compare the blocks
node scripts/make-logo.mjs  # regenerate docs/assets/logo.svg
npm run demo      # re-record docs/assets/demo.mp4, demo.gif and editor.png (uses a throwaway headless Chrome profile; needs ffmpeg)
```

Everything that touches the site's internals (Redux store, Scratch VM, ScratchBlocks) lives in `src/page-helper.ts`. If a site update breaks the server, start there.

## License

[MIT](LICENSE)

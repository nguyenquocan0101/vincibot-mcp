<p align="center">
  <img src="docs/assets/logo.svg" width="128" height="128" alt="vincibot-mcp logo">
</p>

<h1 align="center">vincibot-mcp</h1>

<p align="center">
  Let Claude write, check, save and upload <b>VinciBot</b> block programs, right in the browser you already have open.
</p>

<p align="center">
  <img src="docs/assets/demo.gif" width="880" alt="Demo: Claude builds a VinciBot program through MCP tool calls">
  <br>
  <sub>Real MCP tool calls against the live editor. <a href="docs/assets/demo.mp4">Watch the full video (MP4, 43 s)</a></sub>
</p>

An MCP server that lets Claude (Claude Code / Claude Desktop) program the **VinciBot** robot on [vinci.matatastudio.com](https://vinci.matatastudio.com/). It can read and build block programs, save and open `.sb3` files, connect to the robot and upload programs to it.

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

## Register with Claude

**Claude Code**

```powershell
claude mcp add vincibot -- node <path-to>/vincibot-mcp/dist/index.js
```

**Claude Desktop**: add to `claude_desktop_config.json` (`%APPDATA%\Claude\` on Windows)

```json
{
  "mcpServers": {
    "vincibot": { "command": "node", "args": ["<path-to>/vincibot-mcp/dist/index.js"] }
  }
}
```

## First run

- The first tool call attaches to your browser and uses its Vinci tab, or opens a new tab at the editor. Stopping the server only detaches: your browser and tabs stay open.
- `connect_robot` clicks the site's connect button. **You pick the robot** in the device chooser that appears under the address bar. The browser requires a person to make this choice.

## Tools

| Tool | What it does |
|---|---|
| `status` | Attaches to your browser, opens the editor tab if needed; reports browser, editor and robot state |
| `screenshot` | Screenshot of the editor window |
| `list_blocks` | No arguments: every block, grouped by category. With `category`/`opcode`: argument details |
| `get_project` | Reads the open program (variables + scripts with ids) |
| `add_script` / `replace_script` / `delete_script` | Add / replace / delete one script |
| `set_project` | Replaces the whole program (validates everything before writing) |
| `clear_project` | Deletes every script |
| `save_sb3` / `open_sb3` | Save / open a `.sb3` file on this computer |
| `connect_robot` | Connects over `ble` or `usb` |
| `upload_program` | Uploads the program to the connected robot |
| `run_program` / `stop_program` | Presses the editor's start / stop button |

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

An invalid script (unknown opcode, invalid menu value, block in the wrong place...) is rejected **before** the editor is touched. The error points at the exact location, for example `script[0].args.DIRECTION: "up" is not one of [forward, backward]`.

What the editor looks like after the demo's two calls (`set_project` with a square-driving script, then `add_script` with an obstacle handler). Every menu and input is filled in:

<p align="center"><img src="docs/assets/editor.png" width="880" alt="Two scripts written by Claude in the Vinci editor"></p>

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `VINCI_CDP_URL` | — | Use this one DevTools endpoint instead of auto-discovery, e.g. `http://127.0.0.1:9222` |
| `VINCI_BROWSER_DATA_DIRS` | — | Browser profile folders to search for `DevToolsActivePort` (separated by `;` on Windows, `:` elsewhere), for non-standard installs |
| `VINCI_URL` | `https://vinci.matatastudio.com/` | Editor address |

## Status

Verified against the live site: reading and writing blocks, the `.sb3` save/open round trip, validation errors, and the connect button reaching the browser's device chooser. Not yet verified with a physical robot: completing the connection, uploading, and running.

## Development

```powershell
npm test          # unit tests for script <-> block conversion
npm run smoke     # end-to-end check against the live site over MCP stdio (needs a reachable browser, see above)
npm run fixtures  # re-capture the block catalog from the live site into test/fixtures
npm run demo      # re-record docs/assets/demo.mp4, demo.gif and editor.png (uses a throwaway headless Chrome profile; needs ffmpeg)
```

Everything that touches the site's internals (Redux store, Scratch VM, ScratchBlocks) lives in `src/page-helper.ts`. If a site update breaks the server, start there.

# vincibot-mcp

An MCP server that lets Claude (Claude Code / Claude Desktop) program the **VinciBot** robot on [vinci.matatastudio.com](https://vinci.matatastudio.com/). It can read and build block programs, save and open `.sb3` files, connect to the robot and upload programs to it.

The server opens the Vinci editor in its own Chrome window (Playwright) and drives the site's block editor. It needs no private API and does not touch the robot's firmware.

## Install

```powershell
npm install
npx playwright install chromium
npm run build
```

The server prefers an installed Google Chrome, whose Bluetooth/USB device chooser is the most reliable. Without Chrome it falls back to Playwright's Chromium.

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

Run the server from only **one** client at a time: two browser windows cannot share the same profile directory.

## First run

- The first tool call opens a Chrome window showing the Vinci editor. Sign in there if needed. The profile is kept in `%LOCALAPPDATA%\vincibot-mcp\profile`, so the sign-in persists.
- `connect_robot` clicks the site's connect button. **You pick the robot** in the device chooser that appears under the address bar. The browser requires a person to make this choice.

## Tools

| Tool | What it does |
|---|---|
| `status` | Opens the editor if needed; reports editor and robot state |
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

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `VINCI_PROFILE_DIR` | `%LOCALAPPDATA%\vincibot-mcp\profile` | Browser profile directory |
| `VINCI_CDP_URL` | — | Attach to your own Chrome instead of launching one, e.g. `http://127.0.0.1:9222` when Chrome runs with `--remote-debugging-port=9222 --user-data-dir=<separate dir>` |
| `VINCI_URL` | `https://vinci.matatastudio.com/` | Editor address |

## Status

Verified against the live site: reading and writing blocks, the `.sb3` save/open round trip, validation errors, and the connect button reaching the browser's device chooser. Not yet verified with a physical robot: completing the connection, uploading, and running.

## Development

```powershell
npm test          # unit tests for script <-> block conversion
npm run smoke     # end-to-end check against the live site over MCP stdio
npm run fixtures  # re-capture the block catalog from the live site into test/fixtures
```

Everything that touches the site's internals (Redux store, Scratch VM, ScratchBlocks) lives in `src/page-helper.ts`. If a site update breaks the server, start there.

// Generates docs/assets/logo.svg: a front view of a VinciBot-style robot (orange shell over a
// white body, dark 16x8 LED matrix with two dot eyes, LEGO studs on top, wheels below).
// Run: node scripts/make-logo.mjs
import { writeFileSync } from "node:fs";

const C = { bg: "#1E2A44", body: "#FFFFFF", shell: "#F7941D", shellDark: "#D9770A", screen: "#3A3A3C", off: "#505053", on: "#FFFFFF", wheel: "#26262A", hub: "#8A8F98", block: "#FFC94D", ink: "#1E2A44" };

// LED matrix: 16 columns x 8 rows, like the robot's display.
const COLS = 16, ROWS = 8, PITCH = 7.4, R = 2.5;
const SX = 62, SY = 96, SW = 132, SH = 66;
const x0 = SX + (SW - (COLS - 1) * PITCH) / 2, y0 = SY + (SH - (ROWS - 1) * PITCH) / 2;
// Two rounded "0" eyes, as the robot shows by default.
const eye = (c0) => {
  const cells = [];
  for (let r = 1; r <= 6; r++) for (let c = c0; c <= c0 + 4; c++) {
    const edgeRow = r === 1 || r === 6, edgeCol = c === c0 || c === c0 + 4;
    const corner = edgeRow && edgeCol;
    if ((edgeRow || edgeCol) && !corner) cells.push(`${c},${r}`);
  }
  return cells;
};
const lit = new Set([...eye(2), ...eye(9)]);
let dots = "";
for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
  const on = lit.has(`${c},${r}`);
  dots += `<circle cx="${(x0 + c * PITCH).toFixed(1)}" cy="${(y0 + r * PITCH).toFixed(1)}" r="${on ? R + 0.4 : R - 0.6}" fill="${on ? C.on : C.off}"/>`;
}

const studs = [70, 104, 138, 172].map((x) => `<rect x="${x}" y="61" width="14" height="13" rx="4" fill="${C.shellDark}"/>`).join("");
const wheel = (x) => `<rect x="${x}" y="178" width="34" height="34" rx="12" fill="${C.wheel}"/><circle cx="${x + 17}" cy="195" r="6" fill="${C.hub}"/>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256" role="img" aria-labelledby="t">
  <title id="t">vincibot-mcp logo</title>
  <rect x="8" y="8" width="240" height="240" rx="56" fill="${C.bg}"/>
  ${wheel(58)}${wheel(164)}
  ${studs}
  <rect x="40" y="68" width="176" height="128" rx="28" fill="${C.body}"/>
  <rect x="40" y="68" width="176" height="112" rx="28" fill="${C.shell}"/>
  <rect x="${SX}" y="${SY}" width="${SW}" height="${SH}" rx="12" fill="${C.screen}"/>
  ${dots}
  <path d="M150 206 h14 l5 5 h12 l5 -5 h28 a7 7 0 0 1 7 7 v14 a7 7 0 0 1 -7 7 H150 a7 7 0 0 1 -7 -7 v-14 a7 7 0 0 1 7 -7 z" fill="${C.block}" stroke="${C.bg}" stroke-width="4"/>
  <path d="M165 216 l-6 5 l6 5 M184 216 l6 5 l-6 5" fill="none" stroke="${C.ink}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
writeFileSync(new URL("../docs/assets/logo.svg", import.meta.url), svg);
console.log("wrote docs/assets/logo.svg");

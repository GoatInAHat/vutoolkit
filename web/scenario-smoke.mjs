import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { chromium } from "playwright";

const fixture = await readFile(new URL("../docs/examples/degree-compare.json", import.meta.url), "utf8");
const token = `scenario-fixture-${Math.random().toString(36).slice(2)}`;
const kernel = spawn("node", ["--import", "tsx", "src/toolfactory/mcp.ts", "--http", "0"], {
  cwd: new URL("../", import.meta.url), env: { ...process.env, VUTOOLKIT_MCP_TOKEN: token },
  stdio: ["ignore", "ignore", "pipe"],
});
let browser;
try {
  const origin = await new Promise((resolve, reject) => {
    let text = "";
    const timeout = setTimeout(() => reject(new Error("Local kernel startup timed out.")), 15_000);
    kernel.stderr.on("data", (chunk) => {
      text += chunk;
      const match = /Serving MCP streamable HTTP on (\S+)/.exec(text);
      if (match) { clearTimeout(timeout); resolve(new URL("/", match[1]).href); }
    });
    kernel.once("error", (error) => { clearTimeout(timeout); reject(error); });
    kernel.once("exit", (code) => { clearTimeout(timeout); reject(new Error(`Local kernel exited: ${code}`)); });
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${origin}#${token}`);
  await page.getByText("Degree planner", { exact: true }).click();
  await page.getByRole("textbox", { name: "Scenario model (JSON)" }).fill(fixture);
  await page.getByRole("button", { name: "Compare plans" }).click();
  await page.getByRole("heading", { name: /Campus first.*consistent/ }).waitFor();
  await page.getByRole("heading", { name: /Study away first.*blocked/ }).waitFor();
  await page.getByText(/only 6 modeled credits versus the 12 required abroad/).waitFor();
  await page.getByRole("button", { name: "Show progression graph" }).first().click();
  await page.getByRole("heading", { name: "Campus first progression graph" }).waitFor();
  await page.getByRole("button", { name: "CS 3251, projected" }).click();
  await page.getByText("CS 3251 · projected · 2027-spring").waitFor();
  if (errors.length) throw new Error(errors.join("; "));
  console.log("PASS: degree planner web → HTTP MCP → scenario engine → timeline and interactive progression graph");
} finally {
  await browser?.close();
  if (kernel.exitCode === null && kernel.signalCode === null) {
    const exited = once(kernel, "exit");
    kernel.kill();
    await exited;
  }
}

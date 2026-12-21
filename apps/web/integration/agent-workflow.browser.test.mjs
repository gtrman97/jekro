import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { getContrastRatio } from "@mui/material/styles";
import { Pool } from "pg";
import { launchBrowser } from "./browser.mjs";

const screenshotDirectory = process.env.JEKRO_WORKFLOW_SCREENSHOTS;
const workerDatabase = process.env.JEKRO_BROWSER_WORKER_DATABASE_URL;

test("scripted proposals, human review, worker execution and stale proposals", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, colorScheme: "light" });
  page.setDefaultTimeout(8000);
  const base = process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173";
  const navigate = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
  const column = (status) => page.getByRole("region", { name: status, exact: true });
  const card = (status, title) => column(status).getByRole("article").filter({ hasText: title });
  const openTicket = (status, title) => card(status, title).getByRole("link", { name: title, exact: true }).click();
  const approval = page.getByRole("button", { name: "Approve proposal" });
  const run = page.getByRole("button", { name: "Run Agent", exact: true });
  const detail = page.locator(".ticket-detail dd");
  const history = page.getByRole("region", { name: "Action history" });
  const preview = page.getByRole("article", { name: "Status change proposal" });
  const ready = page.getByRole("heading", { name: "Agent workflow" });
  const firstTitle = "Add a retry budget to webhook delivery";
  const staleTitle = "Document the database restore runbook";

  async function screenshot(name) {
    if (!screenshotDirectory) return;
    await mkdir(screenshotDirectory, { recursive: true });
    await page.screenshot({ path: join(screenshotDirectory, `${name}.png`), fullPage: true, animations: "disabled" });
  }

  await page.goto(base);
  await page.getByRole("button", { name: "Try Demo" }).click();
  await navigate("Board");

  const workflowPath = "**/api/projects/*/tickets/*/agent-workflow";
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(workflowPath, async (route) => {
    requested.resolve();
    await release.promise;
    await route.abort("failed");
  }, { times: 1 });
  try {
    await openTicket("Open", firstTitle);
    await requested.promise;
    await page.getByText("Loading ticket", { exact: true }).waitFor();
  } finally {
    release.resolve();
  }
  await page.getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await ready.waitFor();
  await page.getByText("Scripted demo agent", { exact: true }).waitFor();
  assert.deepEqual(await detail.allTextContents(), ["Open", "Normal", "1"]);
  await screenshot("01-before-invocation-light");

  const proposed = page.waitForResponse(response => response.url().endsWith("/run-demo-agent"));
  await run.focus();
  await page.keyboard.press("Enter");
  await preview.getByText("Awaiting approval", { exact: true }).waitFor();
  assert.deepEqual(await preview.locator("dd").allTextContents(), ["Open", "In Progress"]);
  assert.deepEqual(await detail.allTextContents(), ["Open", "Normal", "1"]);
  await history.getByText("Agent proposed a status change", { exact: true }).waitFor();
  await screenshot("02-pending-proposal-light");

  await navigate("Overview");
  assert.equal(await page.locator(".approval b").textContent(), "1");
  await navigate("Board");
  await card("Open", firstTitle).getByText("Pending approval", { exact: true }).waitFor();
  await screenshot("03-kanban-pending-light");
  await openTicket("Open", firstTitle);
  const approvals = [];
  const gate = Promise.withResolvers();
  await page.route("**/actions/*/approve", async (route) => {
    approvals.push(route.request().postDataJSON());
    await gate.promise;
    await route.continue();
  });
  try {
    await approval.focus();
    await page.keyboard.press("Enter");
    const busy = page.getByRole("button", { name: "Approving…" });
    await busy.waitFor();
    assert.equal(await busy.isDisabled(), true);
    await busy.evaluate(button => button.click());
    assert.deepEqual(await detail.allTextContents(), ["Open", "Normal", "1"]);
  } finally {
    gate.resolve();
  }

  await preview.getByText(/^(Queued|Approved|Executing|Executed)$/).waitFor();
  await page.unroute("**/actions/*/approve");
  const original = await (await proposed).json();
  assert.deepEqual(approvals, [{ payloadHash: original.payloadHash }]);
  if (workerDatabase) {
    await preview.getByText("Queued", { exact: true }).waitFor();
    await preview.getByText("Approved. Waiting for the background worker.", { exact: true }).waitFor();
    assert.deepEqual(await detail.allTextContents(), ["Open", "Normal", "1"]);
    await history.getByText("Reviewer approved the change and queued execution", { exact: true }).waitFor();
    assert.equal(await history.getByText("Worker changed the ticket status").count(), 0);
    // Commit a human edit while a second strict action is still queued.
    await navigate("Board");
    await openTicket("In Progress", "Instrument background job latency");
    await page.getByRole("button", { name: "Propose higher priority" }).click();
    await approval.click();
    const queued = page.getByRole("article", { name: "Priority change proposal" });
    await queued.getByText("Queued", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Edit ticket" }).click();
    await page.getByRole("dialog").getByLabel("Acceptance criteria").fill("Report p99 latency");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    const worker = spawn(process.execPath, ["src/index.ts"], {
      cwd: new URL("../../worker/", import.meta.url),
      env: { ...process.env, DATABASE_URL: workerDatabase }, stdio: "inherit",
    });
    const exit = once(worker, "exit");
    t.after(async () => {
      if (worker.exitCode === null) worker.kill("SIGTERM");
      await exit;
    });
    await queued.getByText("Failed", { exact: true }).waitFor();
    await history.getByText(/worker preserved the newer ticket version/).waitFor();
    assert.deepEqual(await detail.allTextContents(), ["In Progress", "Normal", "2"]);
    await navigate("Board");
    await openTicket("In Progress", firstTitle);
  }

  await preview.getByText("Executed", { exact: true }).waitFor();
  assert.deepEqual(await detail.allTextContents(), ["In Progress", "Normal", "2"]);
  await history.getByText("Worker changed the ticket status", { exact: true }).waitFor();
  assert.equal(await history.getByText("Status set to In Progress.", { exact: true }).count(), 1);
  await history.getByText("Worker started execution", { exact: true }).waitFor();
  assert.equal(await history.getByText("Worker changed the ticket status", { exact: true }).count(), 1);
  await screenshot("04-executed-with-history-light");
  await page.reload();
  await preview.getByText("Executed", { exact: true }).waitFor();
  assert.deepEqual(await detail.allTextContents(), ["In Progress", "Normal", "2"]);
  await navigate("Overview");
  await page.waitForFunction(() => [...document.querySelectorAll(".metric strong")].map((node) =>
    node.textContent).join(",") === "2,3,2,1");
  assert.equal(await page.locator(".approval b").textContent(), "0");

  await navigate("Board");
  await card("In Progress", firstTitle).waitFor();
  await openTicket("In Progress", firstTitle);
  const appearance = page.getByRole("button", { name: "Dark mode" });
  await appearance.click();
  await page.locator('html[data-jekro-appearance="dark"]').waitFor();
  await page.getByRole("button", { name: "Propose triage comment" }).click();
  const comment = page.getByRole("article", { name: "Comment proposal" });
  await comment.getByText(/Triage checklist: confirm the impact/).waitFor();
  await page.getByRole("button", { name: "Propose higher priority" }).click();
  const priority = page.getByRole("article", { name: "Priority change proposal" });
  await priority.getByText("Awaiting approval").waitFor();
  assert.deepEqual(await priority.locator("dd").allTextContents(), ["normal", "high"]);
  await priority.getByRole("button", { name: "Approve proposal" }).click();
  await priority.getByText("Executed").waitFor();
  assert.deepEqual(await detail.allTextContents(), ["In Progress", "High", "3"]);
  await comment.getByText("Awaiting approval").waitFor();
  await comment.getByRole("button", { name: "Approve proposal" }).click();
  await comment.getByText("Executed").waitFor();
  await history.getByText("Worker posted the triage comment", { exact: true }).waitFor();
  await history.getByText("Priority set to high.", { exact: true }).waitFor();
  assert.deepEqual(await detail.allTextContents(), ["In Progress", "High", "3"]);
  await page.reload();
  await page.locator('html[data-jekro-appearance="dark"]').waitFor();
  await comment.getByText("Executed", { exact: true }).waitFor();
  await priority.getByText("Executed", { exact: true }).waitFor();
  await history.getByText("Worker posted the triage comment", { exact: true }).waitFor();
  assert.equal(await history.getByText(/Triage checklist: confirm the impact/).count(), 1);
  assert.deepEqual(await detail.allTextContents(), ["In Progress", "High", "3"]);
  await appearance.click();
  await page.locator('html[data-jekro-appearance="light"]').waitFor();
  await navigate("Board");
  await openTicket("Open", staleTitle);
  await run.click();
  await preview.getByText("Awaiting approval", { exact: true }).waitFor();
  await navigate("Board");
  await card("Open", staleTitle).getByText("Pending approval").waitFor();
  await page.getByRole("button", { name: `Move ${staleTitle}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "In Review", exact: true }).click();
  await card("In Review", staleTitle).waitFor();
  assert.equal(await card("In Review", staleTitle).getByText("Pending approval").count(), 0);
  await openTicket("In Review", staleTitle);
  await preview.getByText("Stale", { exact: true }).waitFor();
  await preview.getByRole("alert").getByText(/ticket changed/).waitFor();
  assert.equal(await approval.isDisabled(), true);
  assert.deepEqual(await detail.allTextContents(), ["In Review", "Normal", "2"]);
  assert.equal(await history.locator("li").count(), 1);
  await page.getByRole("button", { name: "Dark mode" }).click();
  await screenshot("05-stale-proposal-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.equal(await approval.isDisabled(), true);
  await screenshot("06-stale-proposal-dark-mobile");

  await navigate("Overview");
  assert.equal(await page.locator(".approval b").textContent(), "0");
  await screenshot("07-overview-stale-dark-mobile");
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.getByRole("button", { name: "Dark mode", pressed: true }).click();
  await screenshot("08-overview-stale-light");

  // Simulate another tab committing an edit after the approval screen's last read.
  const raceTitle = "Expose queue depth on the health dashboard";
  await navigate("Board");
  await openTicket("Open", raceTitle);
  const raceProposal = page.waitForResponse(response => response.url().endsWith("/run-demo-agent"));
  await run.click();
  await preview.getByText("Awaiting approval", { exact: true }).waitFor();
  const session = await page.evaluate(() => JSON.parse(sessionStorage.getItem("jekro-demo-session")));
  const ticketPath = new URL(page.url()).pathname.replace("/workspace", "");
  const humanEdit = await page.request.patch(`${base}/api/projects/${session.projectId}${ticketPath}/status`, {
    headers: { Authorization: `Bearer ${session.token}` }, data: { expectedVersion: 1, status: "in_review" },
  });
  assert.equal(humanEdit.status(), 200);
  const rejected = page.waitForResponse((response) => response.url().endsWith("/approve"));
  await approval.click();
  assert.equal((await rejected).status(), 409);
  assert.equal((await (await rejected).json()).code, "stale_proposal");
  await preview.getByText("Stale", { exact: true }).waitFor();
  await page.locator(".ticket-detail").getByText("In Review", { exact: true }).waitFor();
  assert.equal(await history.locator("li").count(), 1);

  if (workerDatabase) {
    // Advance only this demo proposal past its deadline without waiting seven days.
    const url = new URL(workerDatabase);
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
    assert.ok(["/jekro", "/jekro_browser", "/jekro_test"].includes(url.pathname));
    const { id, payloadHash } = await (await raceProposal).json();
    const pool = new Pool({ connectionString: workerDatabase });
    try {
      const expired = await pool.query(
        "UPDATE actions SET expires_at = now() WHERE project_id = $1 AND id = $2 AND state = 'proposed'",
        [session.projectId, id],
      );
      assert.equal(expired.rowCount, 1);
      const response = await page.request.post(`${base}/api/projects/${session.projectId}/actions/${id}/approve`, {
        headers: { Authorization: `Bearer ${session.token}` }, data: { payloadHash },
      });
      assert.equal(response.status(), 409);
      assert.equal((await response.json()).code, "proposal_expired");
      await page.reload();
      await preview.getByText("Expired", { exact: true }).waitFor();
      await history.getByText("Proposal expired", { exact: true }).waitFor();
      assert.equal(await approval.count(), 0);
      assert.deepEqual(await detail.allTextContents(), ["In Review", "Normal", "2"]);
      assert.equal((await pool.query("SELECT 1 FROM jobs WHERE action_id = $1", [id])).rowCount, 0);
    } finally {
      await pool.end();
    }
  }

  await navigate("Overview");
  await page.getByRole("button", { name: "Reset demo" }).click();
  const reset = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/demo/reset" && response.request().method() === "POST");
  await page.getByRole("dialog").getByRole("button", { name: "Reset demo" }).click();
  const resetResponse = await reset;
  assert.equal(resetResponse.status(), 201);
  const { projectId: replacementId } = await resetResponse.json();
  assert.notEqual(replacementId, session.projectId);
  await page.waitForFunction((projectId) =>
    JSON.parse(sessionStorage.getItem("jekro-demo-session") ?? "null")?.projectId === projectId, replacementId);
  await page.waitForFunction(() => document.querySelector(".approval b")?.textContent === "0");
  await navigate("Board");
  await openTicket("Open", staleTitle);
  await history.getByText("No action events have been recorded.", { exact: true }).waitFor();

  const coding = page.getByRole("region", { name: "Coding agent" });
  const start = coding.getByRole("button", { name: "Start simulated task" });
  await start.click();
  await coding.getByText("Completed", { exact: true }).waitFor();
  await coding.getByText(/Simulated pass · No repository tests were run/).waitFor();
  const warning = coding.getByRole("alert");
  assert.equal(await warning.count(), 0);
  const snapshot = await coding.locator("details").textContent();
  const diff = await coding.locator("pre").textContent();
  assert.ok(diff.includes(staleTitle));
  await page.reload();
  assert.equal(await coding.locator("pre").textContent(), diff);
  await page.getByRole("button", { name: "Edit ticket" }).click();
  await page.getByRole("dialog").getByLabel("Acceptance criteria").fill("Verify the restored database");
  await page.getByRole("button", { name: "Save changes" }).click();
  await warning.getByText("Ticket updated since execution", { exact: true }).waitFor();
  await warning.getByText("This implementation was generated using version 1 of the ticket. " +
    "Review it against the current requirements (version 2) before proceeding.", { exact: true }).waitFor();
  assert.equal(await coding.locator("pre").textContent(), diff);
  const previous = coding.getByRole("article").filter({ hasText: "Version 1 · Queued" });
  await previous.getByRole("status").getByText("Completed", { exact: true }).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  for (const mode of ["light", "dark"]) {
    if (mode === "dark") await page.getByRole("button", { name: "Dark mode" }).click();
    await page.locator(`html[data-jekro-appearance="${mode}"]`).waitFor();
    const icon = warning.locator("svg");
    await icon.waitFor();
    const colors = await icon.evaluate((svg) => {
      const alert = svg.closest('[role="alert"]');
      const style = getComputedStyle(alert);
      return {
        text: style.color, border: style.borderTopColor, icon: getComputedStyle(svg).color,
        background: getComputedStyle(alert.closest("section")).backgroundColor,
        outlined: style.borderTopStyle === "solid" && parseFloat(style.borderTopWidth) > 0,
        fits: alert.scrollWidth <= alert.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      };
    });
    assert.ok(colors.outlined && colors.fits, mode);
    assert.match(colors.border, /^rgb\(\d+, \d+, \d+\)$/);
    const [red, green, blue] = colors.border.match(/\d+/g).map(Number);
    assert.ok(red >= green && green > blue * 2, `${mode} amber outline`);
    assert.equal(colors.icon, colors.border);
    assert.ok(getContrastRatio(colors.border, colors.background) >= 3, mode);
    assert.ok(getContrastRatio(colors.text, colors.background) >= 4.5, mode);
  }

  await start.click();
  const current = coding.getByRole("article").filter({ hasText: "Version 2 · Queued" });
  await current.getByText("Completed", { exact: true }).waitFor();
  assert.equal(await current.getByRole("alert").count(), 0);
  assert.ok((await current.locator("pre").textContent()).includes("Verify the restored database"));
  await previous.getByRole("alert").waitFor();
  assert.equal(await previous.locator("pre").textContent(), diff);
  assert.equal(await previous.locator("details").textContent(), snapshot);
});

test("review inbox rejects the exact proposal without changing the ticket", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const title = "Add a retry budget to webhook delivery";
  await page.goto(process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173");
  await page.getByRole("button", { name: "Try Demo" }).click();
  await page.getByRole("link", { name: title }).click();
  const proposed = page.waitForResponse((r) => r.url().endsWith("/run-demo-agent"));
  await page.getByRole("button", { name: "Run Agent" }).click();
  await page.getByText("Awaiting approval", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Approvals" }).click();
  const proposal = await (await proposed).json();
  const review = page.getByRole("article").filter({ hasText: title });
  await review.waitFor();
  assert.deepEqual(await review.locator("dd").allTextContents(), ["Open", "In Progress"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  const rejected = page.waitForResponse((r) => r.url().endsWith("/" + proposal.id + "/reject"));
  await review.getByRole("button", { name: "Reject proposal" }).click();
  const result = await rejected;
  assert.equal(result.status(), 200);
  assert.deepEqual(result.request().postDataJSON(), { payloadHash: proposal.payloadHash });
  await page.getByText("Proposal rejected.", { exact: true }).waitFor();
  await review.waitFor({ state: "detached" });
  await page.getByRole("navigation").getByRole("link", { name: "Tickets" }).click();
  await page.getByRole("link", { name: title }).click();
  await page.reload();
  await page.getByText("Rejected", { exact: true }).waitFor();
  await page.getByText("Proposal rejected", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".ticket-detail dd").allTextContents(), ["Open", "Normal", "1"]);
  assert.equal(await page.getByRole("button", { name: "Approve proposal" }).count(), 0);
});

test("Scenario A from sign-in through policy execution and a human close", async (t) => {
  const { randomBytes, randomUUID } = await import("node:crypto");
  const { prepareTriage } = await import("../../../scripts/triage-demo.mjs");
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  const base = process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173";
  const username = randomUUID();
  const password = randomBytes(20).toString("hex");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const fill = async () => {
    await dialog.getByLabel("Username").fill(username);
    await dialog.getByLabel("Password").fill(password);
  };
  await page.goto(base);
  await button("Sign in").click();
  await button("Create account").click();
  await fill();
  await button("Create account").click();
  await dialog.getByLabel("New project name").fill("Safari triage");
  const project = page.waitForResponse((r) => r.url().endsWith("/api/projects") && r.request().method() === "POST");
  await button("Create project").click();
  const { id } = await (await project).json();
  await button("Sign out").click();
  if (workerDatabase) {
    const worker = spawn(process.execPath, ["src/index.ts"], {
      cwd: new URL("../../worker/", import.meta.url),
      env: { ...process.env, DATABASE_URL: workerDatabase }, stdio: "inherit",
    });
    const exit = once(worker, "exit");
    t.after(async () => {
      if (worker.exitCode === null) worker.kill("SIGTERM");
      await exit;
    });
  }
  await prepareTriage(base + "/api", username, password, id);
  await button("Sign in").click();
  await fill();
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await button("Safari triage").click();
  await page.getByRole("link", { name: "Approvals" }).click();
  const card = page.getByRole("article").filter({ hasText: "Login button unresponsive on Safari" });
  await card.getByText(/Suspected duplicate/).waitFor();
  assert.deepEqual(await card.locator("dd").allTextContents(), ["Open", "Done"]);
  await card.getByRole("button", { name: "Approve proposal" }).click();
  await page.getByText("Approved and queued for execution.").waitFor();
  await page.getByRole("navigation").getByRole("link", { name: "Tickets" }).click();
  await page.getByRole("link", { name: /Login button unresponsive/ }).click();
  await page.getByText("Worker closed the ticket", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("Worker closed the ticket", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".ticket-detail dd").allTextContents(), ["Done", "High", "3"]);
  assert.equal(await page.getByText("Policy approved the change and queued execution", { exact: true }).count(), 2);
  assert.equal(await page.locator(".workflow-history li").filter({ hasText: "m1-low-risk v1" }).count(), 2);
  assert.equal(await page.locator(".workflow-history li").count(), 12);

  await button("Create ticket").click();
  await dialog.getByLabel("Title").fill("Verify reassignment");
  await dialog.getByLabel("Assignee").selectOption({ label: username });
  await dialog.getByRole("button", { name: "Create ticket" }).click();
  await page.getByText(/Assigned to user/).waitFor();
  await button("Edit ticket").click();
  await dialog.getByLabel("Assignee").selectOption({ label: "Triage Agent (agent)" });
  await button("Save changes").click();
  await page.getByText(/Assigned to agent/).waitFor();
  assert.deepEqual(await page.locator(".ticket-detail dd").allTextContents(), ["Open", "Normal", "2"]);
  await button("Delete ticket").click();
  await button("Cancel").click();
  await button("Delete ticket").click();
  await button("Confirm deletion").click();
  await page.getByRole("heading", { name: "Tickets", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("link", { name: /Login button unresponsive/ }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Verify reassignment" }).count(), 0);
});

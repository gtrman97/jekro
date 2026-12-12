import assert from "node:assert/strict";
import test from "node:test";
import { launchBrowser } from "./browser.mjs";

test("board movement, version conflicts, request failures and demo reset", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 880 }, colorScheme: "light" });
  page.setDefaultTimeout(6000);
  const base = process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173";
  const column = (name) => page.getByRole("region", { name, exact: true });
  const card = (name) => page.getByRole("article").filter({ has: page.getByRole("link", { name, exact: true }) });
  const handle = (name) => page.getByRole("button", { name: `Drag ${name}`, exact: true });
  const navigate = (name) => page.getByRole("navigation").getByRole("link", { name, exact: true }).click();
  const inColumn = (status, title) => column(status).getByRole("link", { name: title, exact: true }).waitFor();
  const statusButton = (title) => page.getByRole("button", { name: `Move ${title}`, exact: true });
  async function menuMove(title, status) {
    await statusButton(title).click();
    await page.getByRole("menuitem", { name: status, exact: true }).click();
  }
  async function drag(title, status) {
    const source = await handle(title).boundingBox();
    const dest = await column(status).boundingBox();
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(dest.x + dest.width / 2, dest.y + dest.height - 35, { steps: 24 });
    if ((await card(title).getAttribute("data-dragging")) !== "true") throw new Error("Pointer drag did not start");
    await page.mouse.up();
  }
  const open = "Add a retry budget to webhook delivery";
  const finished = "Standardize error responses across the API";
  await page.goto(base);
  await page.getByRole("button", { name: "Try Demo" }).click();
  await navigate("Board");
  await inColumn("Open", open);
  assert.equal(await page.locator(".board-card").count(), 8);
  await page.getByRole("button", { name: "Dark mode" }).click();
  assert.equal(await page.getByRole("button", { name: "Dark mode" }).getAttribute("aria-pressed"), "true");

  await drag(open, "Open");
  await inColumn("Open", open);
  await drag(open, "In Review");
  await inColumn("In Review", open);
  await page.reload();
  await inColumn("In Review", open);
  await navigate("Overview");
  await page.getByRole("region", { name: "Ticket status summary" }).waitFor();
  assert.deepEqual(await page.locator(".metric strong").allTextContents(), ["2", "2", "3", "1"]);
  await navigate("Board");
  await card(open).getByRole("link").click();
  await page.getByRole("heading", { name: open }).waitFor();
  assert.deepEqual(await page.locator(".ticket-detail dd").allTextContents(), ["In Review", "Normal", "2"]);
  await navigate("Tickets");
  await page.getByRole("link", { name: new RegExp(open) }).waitFor();
  await navigate("Board");

  await menuMove(finished, "In Review");
  await inColumn("In Review", finished);
  await column("Done").getByText("No tickets").waitFor();
  await drag(open, "Done");
  await inColumn("Done", open);
  async function moveKeyboardDragToReview() {
    await handle(open).and(page.locator("button:enabled")).waitFor();
    await handle(open).focus();
    await page.keyboard.press("Space");
    // The card can render as dragged before the keyboard sensor resolves its starting column.
    await page.waitForFunction(() =>
      document.querySelector('[aria-live="assertive"]')?.textContent === "Done",
    );
    // dnd-kit schedules keydown registration with a zero-delay timer during pickup.
    // Queue behind that task even when the live region already reflects the column.
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
    await page.keyboard.press("ArrowLeft");
    await page.locator(".board-column.in_review[data-drop-target=true]").waitFor();
  }
  await moveKeyboardDragToReview();
  await page.keyboard.press("Escape");
  await page.locator(".board-card[data-dragging=true]").waitFor({ state: "detached" });
  await inColumn("Done", open);
  await moveKeyboardDragToReview();
  await page.keyboard.press("Space");
  await inColumn("In Review", open);

  const session = await page.evaluate(() => JSON.parse(sessionStorage.getItem("jekro-demo-session")));
  const detailPath = await card(open).getByRole("link").getAttribute("href");
  const ticketPath = `/api/projects/${session.projectId}${detailPath.replace("/workspace", "")}`;
  const headers = { Authorization: "Bearer " + session.token };
  const ticket = await page.request.get(base + ticketPath, { headers }).then((res) => res.json());
  const external = await page.request.patch(base + ticketPath + "/status", {
    headers, data: { expectedVersion: ticket.version, status: "open" },
  });
  assert.equal(external.status(), 200);
  await menuMove(open, "Done");
  await page.getByRole("alert").filter({ hasText: "This ticket changed" }).waitFor();
  await inColumn("Open", open);

  const patchPattern = "**/api/projects/*/tickets/*/status";
  const gated = Promise.withResolvers();
  let patchCount = 0;
  await page.route(patchPattern, async (route) => {
    patchCount++;
    await gated.promise;
    await route.fulfill({ status: 500, json: { error: "Internal server error" } });
  });
  await menuMove(open, "Done");
  await page.getByText("Updating ticket status…").waitFor();
  assert.equal(await statusButton(open).isDisabled(), true);
  assert.equal(await statusButton(finished).isDisabled(), true);
  await inColumn("Open", open);
  gated.resolve();
  await page.getByRole("alert").filter({ hasText: "The workspace could not be reached" }).waitFor();
  await page.unroute(patchPattern);
  assert.equal(patchCount, 1);
  await menuMove(open, "Done");
  await inColumn("Done", open);

  await page.setViewportSize({ width: 390, height: 844 });
  const size = await page.evaluate(() => ({
    width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth,
    boardWidth: document.querySelector(".board-scroll").clientWidth,
    boardScroll: document.querySelector(".board-scroll").scrollWidth,
  }));
  assert.equal(size.scroll, size.width);
  assert.ok(size.boardScroll > size.boardWidth);
  await column("Done").scrollIntoViewIfNeeded();
  await inColumn("Done", open);
  await page.getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset demo" }).click();
  await page.getByRole("heading", { name: "Platform Engineering", exact: true }).waitFor();
  await navigate("Board");
  await inColumn("Open", open);
  const replaced = await page.evaluate(() => JSON.parse(sessionStorage.getItem("jekro-demo-session")).projectId);
  assert.notEqual(replaced, session.projectId);
  assert.deepEqual(await page.locator(".board-column .MuiChip-label").allTextContents(), ["3", "2", "2", "1"]);
});

test("create, edit and resolve stale requirements from the workspace", async (t) => {
  const browser = await launchBrowser();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const navigate = (name) => page.getByRole("navigation").getByRole("link", { name }).click();
  const form = page.getByRole("dialog");
  await page.goto(process.env.JEKRO_BROWSER_URL ?? "http://127.0.0.1:5173");
  await button("Try Demo").click();
  await button("Create ticket").click();
  const create = form.getByRole("button", { name: "Create ticket" });
  await create.click();
  await form.getByText("Check the highlighted fields.").waitFor();
  await form.getByLabel("Title").fill("Restore access");
  await form.getByLabel("Description").fill("Fix sign-in");
  await form.getByLabel("Acceptance criteria").fill("Login succeeds");
  await form.getByLabel("Priority").selectOption("high");
  await create.click();
  await page.getByRole("heading", { name: "Restore access" }).waitFor();
  await navigate("Board");
  await page.getByRole("region", { name: "Open", exact: true }).getByRole("link", { name: "Restore access" }).click();
  await button("Edit ticket").click();
  await form.getByLabel("Title").fill("Verify access");
  await form.getByLabel("Description").fill("Check Safari");
  await form.getByLabel("Acceptance criteria").fill("Session persists");
  await form.getByLabel("Status").selectOption("done");
  await form.getByLabel("Priority").selectOption("urgent");
  await button("Save changes").click();
  await page.getByText("Ticket updated").waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Verify access" }).waitFor();
  await page.getByText("Check Safari").waitFor();
  await page.getByText("Session persists").waitFor();
  assert.deepEqual(await page.locator(".ticket-detail dd").allTextContents(), ["Done", "Urgent", "2"]);
  await navigate("Overview");
  await page.getByRole("link", { name: /Verify access/ }).waitFor();
  assert.deepEqual(await page.locator(".metric strong").allTextContents(), ["3", "2", "2", "2"]);
  await navigate("Board");
  await page.getByRole("region", { name: "Done", exact: true }).getByRole("link", { name: "Verify access" }).click();
  await button("Edit ticket").click();
  await form.getByLabel("Title").fill("Unsent draft");
  assert.equal(await page.evaluate(async () => {
    const { token, projectId } = JSON.parse(sessionStorage.getItem("jekro-demo-session"));
    const id = location.pathname.split("/").pop();
    const response = await fetch(`/api/projects/${projectId}/tickets/${id}/status`, {
      method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "open", expectedVersion: 2 }),
    });
    return response.status;
  }), 200);
  await button("Save changes").click();
  await form.getByText(/This ticket changed/).waitFor();
  assert.equal(await form.getByLabel("Title").inputValue(), "Unsent draft");
  await button("Cancel").click();
  await button("Edit ticket").click();
  assert.equal(await form.getByLabel("Status").inputValue(), "open");
});

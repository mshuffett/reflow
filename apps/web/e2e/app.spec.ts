import { expect, test, type Page } from "@playwright/test";

const HUB = "http://localhost:5200";

/** Add a cell and type code into it — waits for the hub round-trip before filling. */
async function addCell(page: Page, text: string): Promise<void> {
  const count = await page.getByTestId("cell").count();
  await page.getByTestId("add-cell").click();
  await expect(page.getByTestId("cell")).toHaveCount(count + 1);
  const input = page.getByTestId("cell-input").last();
  await input.fill(text);
  await input.blur();
}

test.beforeEach(async ({ page, request }) => {
  await request.post(`${HUB}/api/op`, { data: { op: "reset" } });
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  (page as Page & { __errors?: string[] }).__errors = errors;
  await page.goto("/");
  await expect(page.getByTestId("notebook")).toBeVisible();
  await expect(page.getByTestId("count-text")).toBeVisible(); // hub state arrived
});

test.afterEach(async ({ page }) => {
  const errors = (page as Page & { __errors?: string[] }).__errors ?? [];
  expect(errors, "no uncaught page errors").toEqual([]);
});

test("seeded notebook: live values, and UI-bearing cells render their UI inline", async ({ page }) => {
  await expect(page.getByTestId("cell-value").nth(0)).toHaveText("0"); // count
  await expect(page.getByTestId("count-text")).toHaveText("Count: 0");
  await expect(page.getByTestId("doubled-text")).toHaveText("Doubled: 0");
  await expect(page.getByRole("heading", { name: "Counter" })).toBeVisible();
  // the chat app (also just cells) renders too
  await expect(page.getByTestId("chat-empty")).toBeVisible();
});

test("view interaction: buttons dispatch actions through the hub reactively", async ({ page }) => {
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await expect(page.getByTestId("count-text")).toHaveText("Count: 3");
  await expect(page.getByTestId("doubled-text")).toHaveText("Doubled: 6");
  await page.getByTestId("dec").click();
  await expect(page.getByTestId("count-text")).toHaveText("Count: 2");
  await expect(page.getByTestId("cell-value").nth(0)).toHaveText("2");
});

test("cells with UI specs toggle between rendered UI and raw value", async ({ page }) => {
  const viewCell = page.getByTestId("cell").filter({ hasText: "view = ui.column" });
  await expect(viewCell.getByTestId("cell-ui")).toBeVisible();
  await viewCell.getByTestId("cell-toggle").click();
  await expect(viewCell.getByTestId("cell-ui")).toHaveCount(0);
  await expect(viewCell.getByTestId("cell-value")).toContainText('"__ui":"column"');
  await viewCell.getByTestId("cell-toggle").click();
  await expect(viewCell.getByTestId("cell-ui")).toBeVisible();
});

test("notebook editing: add, edit, error recovery, delete", async ({ page }) => {
  const cellCount = await page.getByTestId("cell").count();
  await page.getByTestId("add-cell").click();
  await expect(page.getByTestId("cell")).toHaveCount(cellCount + 1);

  const newCell = page.getByTestId("cell-input").last();
  await newCell.fill("z = count + 40");
  await newCell.blur();
  await expect(page.getByTestId("cell-value").last()).toHaveText("40");

  await page.getByTestId("inc").click();
  await expect(page.getByTestId("cell-value").last()).toHaveText("41");

  await newCell.fill("z = count *");
  await newCell.blur();
  await expect(page.getByTestId("cell-error")).toBeVisible();
  await newCell.fill("z = 1");
  await newCell.blur();
  await expect(page.getByTestId("cell-error")).toHaveCount(0);

  await page.getByTestId("cell-delete").last().click();
  await expect(page.getByTestId("cell")).toHaveCount(cellCount);
});

test("undefined references show a clear error", async ({ page }) => {
  await addCell(page, "bad = nosuchthing + 1");
  await expect(page.getByTestId("cell-error")).toHaveText(/'nosuchthing' is not defined/);
});

test("a non-trivial program runs in the notebook (fibonacci via recursion)", async ({ page }) => {
  await addCell(page, "fib = n => n < 2 ? n : fib(n - 1) + fib(n - 2)");
  await addCell(page, "fibs = map(range(10), i => fib(i))");
  await expect(page.getByTestId("cell-value").last()).toHaveText("[0,1,1,2,3,5,8,13,21,34]");
});

test("llm() cells resolve asynchronously through the hub", async ({ page }) => {
  await addCell(page, "haiku = llm('hello') ?? '…thinking'");
  await expect(page.getByTestId("cell-value").last()).toHaveText('"Mock reply to: hello"', {
    timeout: 10_000,
  });
});

test("chat (built from cells): converses, persists, and creates nodes via the agent", async ({ page }) => {
  // 1. chat with the agent
  await page.getByTestId("chat-input").fill("hi there");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("chat-msg").last()).toHaveText("user: hi there");
  await expect(page.getByTestId("chat-reply")).toHaveText(/Mock chat reply to: hi there/, {
    timeout: 10_000,
  });

  // 2. ask it to create a cell — the reply's edits land in the live graph
  const cellCount = await page.getByTestId("cell").count();
  await page.getByTestId("chat-input").fill("please add a cell");
  await page.getByTestId("chat-send").click();
  await expect(page.getByTestId("cell")).toHaveCount(cellCount + 1, { timeout: 10_000 });
  await expect(page.getByTestId("cell-input").last()).toHaveValue("aiCell = 42");
  await expect(page.getByTestId("cell-value").last()).toHaveText("42");
  // previous assistant reply was folded into the persistent transcript
  await expect(page.getByTestId("chat-msg").nth(1)).toContainText("assistant: Mock chat reply");

  // 3. conversation state is persistent (pvar) — survives an engine restart
  await page.waitForTimeout(300);
  await page.request.post(`${HUB}/api/op`, { data: { op: "reloadEngine" } });
  await page.reload();
  await expect(page.getByTestId("chat-msg").first()).toHaveText("user: hi there");
});

test("persistence: pvar survives engine restart, var resets", async ({ page }) => {
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("save-best").click();
  await expect(page.getByTestId("best-text")).toHaveText("Best: 3");

  await page.waitForTimeout(300); // debounced saves
  await page.request.post(`${HUB}/api/op`, { data: { op: "reloadEngine" } });
  await page.reload();
  await expect(page.getByTestId("notebook")).toBeVisible();
  await expect(page.getByTestId("count-text")).toHaveText("Count: 0"); // ephemeral reset
  await expect(page.getByTestId("best-text")).toHaveText("Best: 3"); // persistent restored
});

test("canvas mode: same graph as nodes, live values, palette + inspector editing", async ({ page }) => {
  await page.getByTestId("mode-canvas").click();
  await expect(page.getByTestId("canvas")).toBeVisible();
  await expect(page.getByTestId("node-c_count")).toBeVisible();
  await expect(page.getByTestId("node-value-c_doubled")).toHaveText("0");

  // the view node renders its UI inline on the canvas; interact with it there
  await page.getByTestId("node-ui-c_view").getByTestId("inc").click();
  await expect(page.getByTestId("node-value-c_doubled")).toHaveText("2");

  // toggle the view node to raw value and back
  await page.getByTestId("node-toggle-c_view").click();
  await expect(page.getByTestId("node-value-c_view")).toContainText('"__ui"');
  await page.getByTestId("node-toggle-c_view").click();
  await expect(page.getByTestId("node-ui-c_view")).toBeVisible();

  // add an expr node from the palette and edit it via the inspector
  const initial = await page.locator(".rfnode").count();
  await page.getByTestId("palette-select").selectOption("expr");
  await page.getByTestId("add-node").click();
  await expect(page.locator(".rfnode")).toHaveCount(initial + 1);
  await expect(page.getByTestId("inspector")).toBeVisible();
  await expect(page.locator(".rfnode").last()).toContainText("2"); // 1 + 1

  const code = page.getByTestId("inspector-code");
  await code.fill("count * 100");
  await code.blur();
  await expect(page.locator(".rfnode").last()).toContainText("100"); // count is 1
});

test("canvas: connect nodes by dragging an edge between ports", async ({ page }) => {
  await page.getByTestId("mode-canvas").click();
  const initialCount = await page.locator(".rfnode").count();

  await page.getByTestId("palette-select").selectOption("expr");
  await page.getByTestId("add-node").click();
  await expect(page.locator(".rfnode")).toHaveCount(initialCount + 1);
  const codeField = page.getByTestId("inspector-code");
  await codeField.fill("5");
  await codeField.blur();
  const nodeAId = await page.locator(".rfnode").last().getAttribute("data-testid");
  const nodeA = page.getByTestId(nodeAId!);
  await expect(nodeA).toContainText("5");

  await page.getByTestId("palette-select").selectOption("add");
  await page.getByTestId("add-node").click();
  await expect(page.locator(".rfnode")).toHaveCount(initialCount + 2);
  const params = page.getByTestId("inspector-params");
  await params.fill('{"b": 37}');
  await params.blur();
  const nodeBId = await page.locator(".rfnode").last().getAttribute("data-testid");
  expect(nodeBId).not.toBe(nodeAId);
  const nodeB = page.getByTestId(nodeBId!);
  await expect(nodeB).toContainText(/input 'a'|must be a number/);

  const src = await nodeA.locator(".react-flow__handle-right").first().boundingBox();
  const dst = await nodeB.locator(".react-flow__handle-left").first().boundingBox();
  expect(src && dst).toBeTruthy();
  await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
  await page.mouse.down();
  await page.mouse.move(dst!.x + dst!.width / 2, dst!.y + dst!.height / 2, { steps: 12 });
  await page.mouse.up();

  await expect(nodeB).toContainText("42"); // 5 + 37
});

test("one graph, two views: notebook cells and canvas nodes stay in sync", async ({ page }) => {
  await addCell(page, "tripled = count * 3");

  await page.getByTestId("mode-canvas").click();
  const node = page.locator(".rfnode", { hasText: "tripled" });
  await expect(node).toBeVisible();
  await page.getByTestId("node-ui-c_view").getByTestId("inc").click();
  await expect(node).toContainText("3");

  await node.click();
  const code = page.getByTestId("inspector-code");
  await code.fill("count * 30");
  await code.blur();
  await page.getByTestId("mode-notebook").click();
  await expect(page.getByTestId("cell-input").last()).toHaveValue("tripled = count * 30");
  await expect(page.getByTestId("cell-value").last()).toHaveText("30");
});

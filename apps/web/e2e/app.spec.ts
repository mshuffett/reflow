import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  (page as Page & { __errors?: string[] }).__errors = errors;
  await page.goto("/");
  await expect(page.getByTestId("notebook")).toBeVisible();
});

test.afterEach(async ({ page }) => {
  const errors = (page as Page & { __errors?: string[] }).__errors ?? [];
  expect(errors, "no uncaught page errors").toEqual([]);
});

test("seeded notebook shows live cell values and the rendered view", async ({ page }) => {
  const values = page.getByTestId("cell-value");
  await expect(values.nth(0)).toHaveText("0"); // count = var(0)
  await expect(values.nth(2)).toHaveText("0"); // doubled

  // the view panel renders the ui.* spec as real React elements
  await expect(page.getByTestId("count-text")).toHaveText("Count: 0");
  await expect(page.getByTestId("doubled-text")).toHaveText("Doubled: 0");
  await expect(page.getByRole("heading", { name: "Counter" })).toBeVisible();
});

test("view interaction: buttons dispatch actions and everything updates reactively", async ({ page }) => {
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await expect(page.getByTestId("count-text")).toHaveText("Count: 3");
  await expect(page.getByTestId("doubled-text")).toHaveText("Doubled: 6");

  await page.getByTestId("dec").click();
  await expect(page.getByTestId("count-text")).toHaveText("Count: 2");

  // notebook cells reflect the same state (same graph)
  await expect(page.getByTestId("cell-value").nth(0)).toHaveText("2");
  await expect(page.getByTestId("cell-value").nth(2)).toHaveText("4");
});

test("notebook editing: add a cell, reference existing state, edit and delete it", async ({ page }) => {
  await page.getByTestId("add-cell").click();
  const newCell = page.getByTestId("cell-input").last();
  await newCell.fill("z = count + 40");
  await newCell.blur();
  await expect(page.getByTestId("cell-value").last()).toHaveText("40");

  // reactive: bump count via the view
  await page.getByTestId("inc").click();
  await expect(page.getByTestId("cell-value").last()).toHaveText("41");

  // edit the same cell
  await newCell.fill("z = count * 1000");
  await newCell.blur();
  await expect(page.getByTestId("cell-value").last()).toHaveText("1000");

  // parse errors surface inline and recover
  await newCell.fill("z = count *");
  await newCell.blur();
  await expect(page.getByTestId("cell-error")).toBeVisible();
  await newCell.fill("z = 1");
  await newCell.blur();
  await expect(page.getByTestId("cell-error")).toHaveCount(0);

  // delete the cell
  const cellCount = await page.getByTestId("cell").count();
  await page.getByTestId("cell-delete").last().click();
  await expect(page.getByTestId("cell")).toHaveCount(cellCount - 1);
});

test("undefined references show a clear error", async ({ page }) => {
  await page.getByTestId("add-cell").click();
  const cell = page.getByTestId("cell-input").last();
  await cell.fill("bad = nosuchthing + 1");
  await cell.blur();
  await expect(page.getByTestId("cell-error")).toHaveText(/'nosuchthing' is not defined/);
});

test("a non-trivial program runs in the notebook (fibonacci via recursion)", async ({ page }) => {
  await page.getByTestId("add-cell").click();
  const f = page.getByTestId("cell-input").last();
  await f.fill("fib = n => n < 2 ? n : fib(n - 1) + fib(n - 2)");
  await f.blur();
  await page.getByTestId("add-cell").click();
  const g = page.getByTestId("cell-input").last();
  await g.fill("fibs = map(range(10), i => fib(i))");
  await g.blur();
  await expect(page.getByTestId("cell-value").last()).toHaveText("[0,1,1,2,3,5,8,13,21,34]");
});

test("persistence: pvar survives reload, var resets", async ({ page }) => {
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("inc").click();
  await page.getByTestId("save-best").click();
  await expect(page.getByTestId("best-text")).toHaveText("Best: 3");
  await expect(page.getByTestId("count-text")).toHaveText("Count: 3");

  await page.waitForTimeout(300); // let debounced saves land
  await page.reload();
  await expect(page.getByTestId("notebook")).toBeVisible();

  // ephemeral count reset to its initial; persistent best came back automatically
  await expect(page.getByTestId("count-text")).toHaveText("Count: 0");
  await expect(page.getByTestId("best-text")).toHaveText("Best: 3");
});

test("canvas mode: same graph as nodes, live values, palette + inspector editing", async ({ page }) => {
  await page.getByTestId("mode-canvas").click();
  await expect(page.getByTestId("canvas")).toBeVisible();

  // seeded cells appear as nodes with live values
  await expect(page.getByTestId("node-c_count")).toBeVisible();
  await expect(page.getByTestId("node-value-c_doubled")).toHaveText("0");

  // interactions in the view update canvas node values live
  await page.getByTestId("inc").click();
  await expect(page.getByTestId("node-value-c_doubled")).toHaveText("2");

  // add an expr node from the palette
  await page.getByTestId("palette-select").selectOption("expr");
  await page.getByTestId("add-node").click();
  await expect(page.getByTestId("inspector")).toBeVisible();
  await expect(page.locator(".rfnode").last()).toContainText("2"); // default 1 + 1

  // edit its code through the inspector — it can reference notebook cells
  const code = page.getByTestId("inspector-code");
  await code.fill("count * 100");
  await code.blur();
  await expect(page.locator(".rfnode").last()).toContainText("100"); // count is 1

  await page.getByTestId("inc").click();
  await expect(page.locator(".rfnode").last()).toContainText("200");
});

test("canvas: connect nodes by dragging an edge between ports", async ({ page }) => {
  await page.getByTestId("mode-canvas").click();

  const initialCount = await page.locator(".rfnode").count();

  // node A: expression producing 5 — pin its id (locators are live, and another
  // node will be added after this one)
  await page.getByTestId("palette-select").selectOption("expr");
  await page.getByTestId("add-node").click();
  await expect(page.locator(".rfnode")).toHaveCount(initialCount + 1);
  const codeField = page.getByTestId("inspector-code");
  await codeField.fill("5");
  await codeField.blur();
  const nodeAId = await page.locator(".rfnode").last().getAttribute("data-testid");
  const nodeA = page.getByTestId(nodeAId!);
  await expect(nodeA).toContainText("5");

  // node B: add with b=37 preset via inspector params JSON
  await page.getByTestId("palette-select").selectOption("add");
  await page.getByTestId("add-node").click();
  await expect(page.locator(".rfnode")).toHaveCount(initialCount + 2);
  const params = page.getByTestId("inspector-params");
  await params.fill('{"b": 37}');
  await params.blur();
  const nodeBId = await page.locator(".rfnode").last().getAttribute("data-testid");
  expect(nodeBId).not.toBe(nodeAId);
  const nodeB = page.getByTestId(nodeBId!);
  await expect(nodeB).toContainText(/input 'a'|must be a number/); // no input yet

  // drag from A's output handle to B's 'a' input handle
  const sourceHandle = nodeA.locator(".react-flow__handle-right").first();
  const targetHandle = nodeB.locator(".react-flow__handle-left").first();
  const src = await sourceHandle.boundingBox();
  const dst = await targetHandle.boundingBox();
  expect(src && dst).toBeTruthy();
  await page.mouse.move(src!.x + src!.width / 2, src!.y + src!.height / 2);
  await page.mouse.down();
  await page.mouse.move(dst!.x + dst!.width / 2, dst!.y + dst!.height / 2, { steps: 12 });
  await page.mouse.up();

  await expect(nodeB).toContainText("42"); // 5 + 37 flows through the new edge
});

test("one graph, two views: notebook cells and canvas nodes stay in sync", async ({ page }) => {
  // add a cell in notebook mode
  await page.getByTestId("add-cell").click();
  const cell = page.getByTestId("cell-input").last();
  await cell.fill("tripled = count * 3");
  await cell.blur();

  // it exists in canvas mode with the same live value
  await page.getByTestId("mode-canvas").click();
  const node = page.locator(".rfnode", { hasText: "tripled" });
  await expect(node).toBeVisible();
  await page.getByTestId("inc").click();
  await expect(node).toContainText("3");

  // edit it in the canvas inspector, verify back in the notebook
  await node.click();
  const code = page.getByTestId("inspector-code");
  await code.fill("count * 30");
  await code.blur();
  await page.getByTestId("mode-notebook").click();
  await expect(page.getByTestId("cell-input").last()).toHaveValue("tripled = count * 30");
  await expect(page.getByTestId("cell-value").last()).toHaveText("30");
});

import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createOutboxSender } from "./sender";

/*
 * The dev/E2E outbox (no RESEND_API_KEY). The browser tests poll this folder for `.html` files and read them, so an
 * email must never be visible half-written. A CI run (after Day 40) read the guest's "moved" email as "": writeFile
 * creates the file, then fills it, and the test read it in between.
 */

const message = (html: string) => ({
  to: "ada@example.com",
  subject: "Rescheduled",
  html,
  text: "",
  ics: { filename: "invite.ics", content: "BEGIN:VCALENDAR", method: "REQUEST" as const },
});

describe("createOutboxSender", () => {
  it("saves the html and the .ics, and leaves nothing else behind", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "outbox-"));
    await createOutboxSender(dir).send(message("<p>Sakif moved your meeting</p>"));
    const files = (await readdir(dir)).sort();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/-ada_example_com\.html$/);
    expect(files[1]).toMatch(/-ada_example_com\.ics$/);
    expect(await readFile(path.join(dir, files[0]!), "utf8")).toBe("<p>Sakif moved your meeting</p>");
  });

  it("never shows a reader a half-written .html", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "outbox-"));
    const html = `<p>${"x".repeat(8 * 1024 * 1024)}</p>`; // big enough that writing it takes a while
    const sending = createOutboxSender(dir).send(message(html));
    // Read like the E2E helper does (readdirSync + readFileSync) while the write is in progress.
    const seen = new Set<number>();
    let done = false;
    void sending.then(() => (done = true));
    while (!done) {
      for (const f of existsSync(dir) ? readdirSync(dir) : []) {
        if (f.endsWith(".html")) seen.add(readFileSync(path.join(dir, f), "utf8").length);
      }
      await new Promise((r) => setImmediate(r));
    }
    await sending;
    expect([...seen].filter((n) => n !== html.length)).toEqual([]);
  });
});

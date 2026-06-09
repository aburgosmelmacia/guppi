import { execFileSync } from "child_process";

export default function (pi) {
  pi.on("agent_end", async (event) => {
    try {
      let text = "";
      const msgs = event.messages;
      if (msgs?.length) {
        const last = msgs[msgs.length - 1];
        if (typeof last.content === "string") text = last.content;
        else if (Array.isArray(last.content))
          text = last.content.filter(c => c?.type === "text").map(c => c.text).join("\n");
      }
      const clean = text.replace(/\n{3,}/g, "\n\n").trim();
      const preview = clean.length > 80 ? "…" + clean.slice(-77) : (clean || "Task completed");
      execFileSync("/usr/local/bin/guppi", ["notify", "-t", "pi", "-s", "completed", "-m", preview],
        { timeout: 2000, stdio: "ignore" });
    } catch {}
  });
}

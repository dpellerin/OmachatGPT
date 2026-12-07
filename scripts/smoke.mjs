import {ChatClient} from "../dist/client.js";

const client = new ChatClient();
let output = "";
let webSearchSeen = false;

client.on("delta", (delta) => {
  output += String(delta || "");
});
client.on("message", (_id, text) => {
  output = String(text || "");
});
client.on("searching", () => {
  webSearchSeen = true;
});

let finish;
const finished = new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error("Smoke response timed out.")), 60_000);
  finish = (error) => {
    clearTimeout(timeout);
    if (error) reject(error);
    else resolve();
  };
});

client.on("done", () => finish(null));
client.on("error", (error) => finish(error));

try {
  const ready = await client.connect();
  if (!ready.openRouterConfigured || !ready.model) {
    throw new Error("OpenRouter API key is not configured. Add a key in Settings or set OMACHATGPT_OPENROUTER_KEY.");
  }
  await client.newChat();
  await client.send(
    "Search the web for the current OpenRouter homepage title, then reply with the title and a Markdown source link.",
  );
  await finished;
  if (!webSearchSeen) throw new Error("The model did not use web search.");
  if (!/https?:\/\//i.test(output)) throw new Error(`Response did not include a source link: ${output}`);
  process.stdout.write(`Live response: ${output.trim()}\n`);
} finally {
  await client.close();
}

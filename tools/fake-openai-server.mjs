// A made-up model server for Pi captures on a throwaway runner. It speaks
// just enough of the OpenAI chat-completions API for Pi's openai-completions
// provider: every request gets the same made-up reply, streamed. It binds to
// 127.0.0.1 only, keeps no request content, prints "listening" once bound and
// one fixed label per request ("chat", "models" or "other"), never a path.
//
//   node tools/fake-openai-server.mjs <port>
import http from "node:http";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("usage: fake-openai-server.mjs <port 1024-65535>");
  process.exit(2);
}
const REPLY = "This is a made up reply from a local test server.";

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/v1/models") {
    console.log("models");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "made-up-model", object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    console.log("other");
    res.writeHead(404).end();
    return;
  }
  console.log("chat");
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 4 * 1024 * 1024) req.destroy();
  });
  req.on("end", () => {
    let stream = false;
    try {
      stream = JSON.parse(body).stream === true;
    } catch {
      res.writeHead(400).end();
      return;
    }
    const base = { id: "made-up", created: 0, model: "made-up-model" };
    const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
    if (!stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...base, object: "chat.completion", usage,
        choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: REPLY }, finish_reason: null }] });
    send({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage });
    res.end("data: [DONE]\n\n");
  });
});
server.on("error", (err) => {
  console.error(`server error: ${err.code ?? "unknown"}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => console.log("listening"));

/*
 * A fake Groq for the E2E tests (Day 20), so CI never calls a real model. The
 * app talks to it through GROQ_BASE_URL (set in playwright.config.ts). It
 * speaks the part of Groq's OpenAI-style API the AI SDK uses:
 * POST /openai/v1/chat/completions, no streaming. Plain Node, no dependencies.
 *
 * It plays a script, like mockModelSteps in the unit tests, but over HTTP:
 *   POST /__fake/groq/script  { marker, search, reply, fail, delayMs }
 *     marker: a unique string the test puts in the guest's message. Tests run in
 *             parallel, so scripts are found by marker (like the fake Google's tokens).
 *     search: the findTimes arguments the "model" sends first ({from, to, earliest,
 *             latest, timeZone}), or null for no search.
 *     reply:  the text it answers with once the tool's result comes back.
 *     fail:   answer every request with a 500, like an outage.
 *     delayMs: wait this long before each answer, like a slow model (Day 20: Clear while waiting).
 *   GET  /__fake/groq/calls?marker=…   how many requests carried that marker
 *
 * The tool itself is NOT faked: the app runs findTimes over its real slot
 * function and real database. Only the model's words are scripted.
 *
 *     calls:  Day 40, instead of `search`: several tool calls in order, [{ name, arguments }],
 *             one per model request until all are made (the voice planner lists, then proposes).
 *     transcript: Day 40, what the fake Whisper "hears" (POST /openai/v1/audio/transcriptions).
 *             The audio is a real recording of Chrome's fake microphone (a beep); the script is
 *             found by its marker in the request's `prompt` field, where the app lists the host's
 *             upcoming guests (a test names its guest with the marker). `silence: true` answers
 *             like Whisper does to silence: "Thank you." with a high no_speech_prob.
 *
 * Requests with a JSON schema (the meeting brief, Day 18) get a fixed, valid
 * brief, so every booking with notes in any test goes through the real brief
 * job too. An assistant request with no script gets a 500: a test that forgot
 * its script fails loudly instead of passing on a default.
 */
import http from "node:http";

const port = Number(process.env.FAKE_GROQ_PORT ?? 3102);
const scripts = new Map(); // marker -> { steps, reply, fail, delayMs, transcript, silence }
const calls = new Map(); // marker -> number of requests

// e2e/brief.spec.ts looks for this summary on the Bookings page.
const FAKE_BRIEF = {
  summary: "The guest wants a short intro call to talk about working together.",
  agenda: ["Introductions", "What the guest needs", "Next steps"],
  prepare: [],
};

const body = (req) =>
  new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
  });

const send = (res, status, json) => {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(json));
};

/** A chat completion as Groq returns it: one choice, with usage so ai_calls gets token counts. */
const completion = (message, finishReason) => ({
  id: `chatcmpl-fake-${Date.now()}`,
  object: "chat.completion",
  created: Math.floor(Date.now() / 1000),
  model: "fake-groq",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finishReason }],
  usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
});

const outage = { error: { message: "Fake outage", type: "internal_server_error" } };

http
  .createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://localhost:${port}`);

    if (url.pathname === "/__fake/health") return send(res, 200, { ok: true });
    if (req.method === "POST" && url.pathname === "/__fake/groq/script") {
      const {
        marker,
        search = null,
        calls: toolCalls = null,
        reply = "",
        fail = false,
        delayMs = 0,
        transcript = null,
        silence = false,
      } = JSON.parse(await body(req));
      // Day 19's single search is a one-call script.
      const steps = toolCalls ?? (search ? [{ name: "findTimes", arguments: search }] : []);
      scripts.set(marker, { steps, reply, fail, delayMs, transcript, silence });
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/__fake/groq/calls") {
      return send(res, 200, { calls: calls.get(url.searchParams.get("marker")) ?? 0 });
    }

    // Day 40: Whisper. Multipart, so the marker is searched in the raw body (it's in the `prompt` part).
    if (req.method === "POST" && url.pathname === "/openai/v1/audio/transcriptions") {
      const raw = await body(req);
      const marker = [...scripts.keys()].find((m) => raw.includes(m));
      const script = marker && scripts.get(marker);
      if (!script || script.transcript === null) {
        return send(res, 500, { error: { message: "No transcript scripted", type: "server_error" } });
      }
      calls.set(marker, (calls.get(marker) ?? 0) + 1);
      if (script.fail) return send(res, 500, outage);
      const text = script.silence ? " Thank you." : ` ${script.transcript}`;
      return send(res, 200, {
        text,
        task: "transcribe",
        language: "english",
        duration: 2.4,
        segments: [
          {
            id: 0,
            seek: 0,
            start: 0,
            end: 2.4,
            text,
            tokens: [1, 2, 3],
            temperature: 0,
            avg_logprob: -0.2,
            compression_ratio: 1.1,
            no_speech_prob: script.silence ? 0.94 : 0.01,
          },
        ],
        x_groq: { id: `req_fake_${Date.now()}` },
      });
    }

    if (req.method === "POST" && url.pathname === "/openai/v1/chat/completions") {
      if (!(req.headers.authorization ?? "").startsWith("Bearer ")) {
        return send(res, 401, { error: { message: "No API key", type: "invalid_api_key" } });
      }
      const raw = await body(req);
      const request = JSON.parse(raw);

      // The meeting brief: structured output, no tools.
      if (request.response_format?.type === "json_schema") {
        return send(res, 200, completion({ content: JSON.stringify(FAKE_BRIEF) }, "stop"));
      }

      // The booking assistant: find this test's script by its marker anywhere in the request.
      const marker = [...scripts.keys()].find((m) => raw.includes(m));
      if (!marker)
        return send(res, 500, { error: { message: "No script for this request", type: "server_error" } });
      calls.set(marker, (calls.get(marker) ?? 0) + 1);
      const script = scripts.get(marker);
      if (script.delayMs) await new Promise((resolve) => setTimeout(resolve, script.delayMs));
      if (script.fail) return send(res, 500, outage);

      // The tool calls in order (one per request, counted by the tool answers already in the
      // conversation); once they've all been answered, the reply.
      const answered = request.messages.filter((m) => m.role === "tool").length;
      const next = script.steps[answered];
      if (next) {
        return send(
          res,
          200,
          completion(
            {
              content: null,
              tool_calls: [
                {
                  id: `call_${calls.get(marker)}`,
                  type: "function",
                  function: { name: next.name, arguments: JSON.stringify(next.arguments) },
                },
              ],
            },
            "tool_calls",
          ),
        );
      }
      return send(res, 200, completion({ content: script.reply }, "stop"));
    }

    send(res, 404, { error: { message: "not found", type: "not_found_error" } });
  })
  .listen(port);
